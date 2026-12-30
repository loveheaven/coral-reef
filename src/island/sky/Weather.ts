/**
 * Weather: fair trade-wind days broken by passing squalls. A state machine (clear -> gathering -> rain -> clearing)
 * drives every weather input smoothly: cloud cover and thickness, an overcast flattening of the light, wind,
 * haze, sea state, surface wetness (soaks in during rain, dries afterwards), rain streaks and splashes around the
 * camera, ripples on the water, and lightning with thunder in heavy rain.
 */
import { effectMRT } from '../core/fx';
import * as THREE from 'three/webgpu';
import {
  Fn, float, fract, hash, instanceIndex, length, smoothstep, texture, uniform, uv, vec2, vec3, vec4, cameraPosition,
  cameraViewMatrix, max, abs, atan, dot, normalize, varying, select, type N,
} from '../core/tsl';
import { clouds } from './Sky';
import { atmo, skyRadiance } from './Atmosphere';
import { initTerrainShadow } from './TerrainShadow';
import { wetness } from '../world/weatherUniforms';
import { oceanU } from '../water/Ocean';
import { Rng } from '../core/noise';
import { Q } from '../core/quality';
import type { Heightfield } from '../world/Heightfield';
import { HALF_WORLD, WORLD_SIZE } from '../world/layout';
import { islandXZ } from '../world/placement';
import { ISLAND } from '../../world/layout.js';
import { islandGroundAt } from '../../world/island.js';

export type WeatherKind = 'clear' | 'gathering' | 'rain' | 'clearing';
export type WeatherPreset = 'clear' | 'cloudy' | 'rain' | 'storm';
const PRESETS = {
  clear: { cover: 0, rain: 0, wind: 0.3, deck: 1 },
  cloudy: { cover: 0.72, rain: 0, wind: 0.45, deck: 0.85 },
  rain: { cover: 0.92, rain: 0.55, wind: 0.65, deck: 1 },
  storm: { cover: 1, rain: 0.95, wind: 0.9, deck: 1.25 },
};

const rainU = {
  intensity: uniform(0),
  time: uniform(0),
  wind: uniform(new THREE.Vector2(0, 0)),
  flash: uniform(0),
};

export class Weather {
  preset: WeatherPreset = 'clear';
  kind: WeatherKind = 'clear';
  /** frames left in which the rain is drawn even when dry, so its pipelines compile up front */
  prime = 0;
  /** 0..1 progress through the current phase */
  private t = 0;
  private dur = 300;
  /** smoothed outputs */
  rain = 0;
  cover = 0;
  wet = 0;
  wind = 0.3;
  deck = 1;
  auto = true;
  /** how fast the weather runs (time-lapses); 1 = real time */
  speed = 1;
  /** a scripted squall (time-lapses): fixed phase lengths instead of random ones */
  private scripted = false;
  private rng = new Rng(4711);
  readonly group = new THREE.Group();
  /** lightning: next strike time, current flash */
  private nextStrike = 0;
  flash = 0;
  onThunder: ((delay: number, strength: number) => void) | null = null;
  private time = 0;

  constructor(private hf: Heightfield) {
    this.group.name = 'weather';
    this.dur = this.durationFor('clear');
    this.buildRain();
    this.buildSplashes();
    // the island's shadow at a low light is baked from the same heightfield (the sky re-bakes it as the light moves)
    initTerrainShadow(hf.heightTex, hf.mask0Tex);
  }

  private durationFor(k: WeatherKind) {
    if (this.scripted) return k === 'clear' ? 1e9 : k === 'gathering' ? 70 : k === 'rain' ? 150 : 80;
    const r = this.rng;
    // shorter phases than the walking island so the weather visibly rotates on a short visit
    return k === 'clear' ? r.range(45, 90) : k === 'gathering' ? r.range(25, 40) : k === 'rain' ? r.range(45, 80) : r.range(25, 40);
  }

  /**
   * One squall from a clear sky, `speed` times faster than life (for a time-lapse): the cloud gathers (70 s), rains
   * (150 s), clears (80 s), and stays clear. speed 0 ends it and returns to real time.
   */
  squall(speed: number) {
    if (speed <= 0) {
      this.scripted = false;
      this.speed = 1;
      return this.state();
    }
    this.set('clear', true);
    this.auto = true;
    this.scripted = true;
    this.speed = speed;
    this.kind = 'gathering';
    this.t = 0;
    this.dur = this.durationFor('gathering');
    return this.state();
  }

  /** force a state; immediate jumps straight to it (for captures) */
  set(w: WeatherPreset | 'auto', immediate = true) {
    this.scripted = false;
    this.speed = 1;
    if (w === 'auto') {
      this.auto = true;
      return this.state();
    }
    this.auto = false;
    this.preset = w;
    this.kind = w === 'rain' || w === 'storm' ? 'rain' : w === 'cloudy' ? 'gathering' : 'clear';
    this.flash = 0;
    this.nextStrike = this.time + this.rng.range(9, 26);
    this.t = 0;
    this.dur = 1e9;
    if (immediate) {
      const target = this.targets();
      this.cover = target.cover;
      this.rain = target.rain;
      this.wet = target.rain > 0 ? 1 : 0;
      this.wind = target.wind;
      this.deck = target.deck;
    }
    this.apply();
    return this.state();
  }

  state() {
    return { kind: this.kind, preset: this.preset, auto: this.auto, progress: +this.t.toFixed(3), rain: +this.rain.toFixed(3), cover: +this.cover.toFixed(3), wet: +this.wet.toFixed(3), wind: +this.wind.toFixed(3) };
  }

  private targets() {
    if (!this.auto) return PRESETS[this.preset];
    const p = this.t;
    switch (this.kind) {
      case 'clear': return { cover: 0, rain: 0, wind: 0.3, deck: 1 };
      // (the front comes in dark; the clearing has sun breaks in the thinning deck)
      case 'gathering': return { cover: THREE.MathUtils.smoothstep(p, 0, 1), rain: THREE.MathUtils.smoothstep(p, 0.75, 1) * 0.3, wind: 0.3 + 0.5 * p, deck: 1 - 0.3 * THREE.MathUtils.smoothstep(p, 0.4, 1) };
      // rain cells pass: heavier bursts and lulls (a few in a squall), the deck a little lighter between them
      case 'rain': {
        const cell = 0.5 + 0.5 * Math.sin(p * 29 + 1.3) * Math.sin(p * 11.7 + 0.4);
        return { cover: 0.93 + 0.07 * cell, rain: 0.42 + 0.28 * Math.sin(p * Math.PI) + 0.3 * cell, wind: 0.72 + 0.16 * cell, deck: 1.35 - 0.7 * cell };
      }
      case 'clearing': return { cover: 1 - THREE.MathUtils.smoothstep(p, 0.1, 1), rain: (1 - THREE.MathUtils.smoothstep(p, 0, 0.4)) * 0.6, wind: 0.8 - 0.5 * p, deck: 0.85 + 0.4 * Math.sin(Math.min(p * 1.6, 1) * Math.PI) };
    }
  }

  update(dtReal: number) {
    const dt = dtReal * this.speed;
    this.time += dtReal;
    if (this.auto) {
      this.t += dt / this.dur;
      if (this.t >= 1) {
        this.t = 0;
        this.kind = this.kind === 'clear' ? 'gathering' : this.kind === 'gathering' ? 'rain' : this.kind === 'rain' ? 'clearing' : 'clear';
        this.dur = this.durationFor(this.kind);
      }
    }
    const tg = this.targets();
    const k = 1 - Math.exp(-dt * 0.5);
    this.cover += (tg.cover - this.cover) * k;
    this.rain += (tg.rain - this.rain) * (1 - Math.exp(-dt * 0.8));
    this.wind += (tg.wind - this.wind) * k;
    this.deck += (tg.deck - this.deck) * (1 - Math.exp(-dt * 0.35));
    // surfaces soak quickly in rain and dry over a few minutes
    if (this.rain > 0.05) this.wet = Math.min(1, this.wet + dt * this.rain * 0.08);
    else this.wet = Math.max(0, this.wet - dt / 240);
    // lightning in heavy rain
    if (this.rain > 0.7 && this.time > this.nextStrike) {
      this.nextStrike = this.time + this.rng.range(9, 26);
      this.flash = 1;
      this.onThunder?.(this.rng.range(0.8, 4.5), this.rng.range(0.5, 1));
    }
    this.flash = Math.max(0, this.flash - dtReal * (this.flash > 0.6 ? 6 : 2.2));
    this.apply();
    rainU.time.value = this.time;
  }

  private apply() {
    const c = this.cover;
    clouds.coverage.value = THREE.MathUtils.lerp(0.42, 0.98, c);
    clouds.thickness.value = THREE.MathUtils.lerp(0.2, 1.0, c);
    atmo.overcast.value = THREE.MathUtils.smoothstep(c, 0.3, 1.0) * 0.95;
    // (the aerosol, rain droplets included, is set by TimeOfDay from the hour and the cover)
    // a tropical downpour: visibility down to about two kilometres, every layer of distance paler
    atmo.mist.value = this.rain * 1.9e-3;
    clouds.rain.value = this.rain;
    wetness.rain.value = this.wet;
    wetness.intensity.value = this.rain;
    wetness.wind.value = this.wind;
    atmo.deck.value = this.deck;
    oceanU.rain.value = this.rain;
    oceanU.storm.value = THREE.MathUtils.smoothstep(this.wind, 0.4, 0.9);
    rainU.intensity.value = this.rain;
    // drawn in the first frames even when dry (prime), so the rain's pipelines compile behind the loading screen
    this.group.visible = this.rain > 0.004 || this.prime > 0;
    if (this.prime > 0) this.prime--;
    rainU.flash.value = this.flash;
    const wd = wetness.windDir.value as THREE.Vector2;
    // a squall's wind drives the rain at 30-40 degrees
    rainU.wind.value.set(wd.x * this.wind * 8, wd.y * this.wind * 8);
  }

  /**
   * Rain: drops falling with the wind in a box that follows the camera, each drawn as the streak a camera sees in a
   * 1/50 s exposure: along its own motion on screen (slanted downwind, short when it falls toward the lens), about a
   * pixel and a half wide at any distance, a little darker than the overcast sky behind it, so streaks show against
   * dark trees and rock and vanish against the bright sky.
   */
  private buildRain() {
    // slightly fewer streaks than the original island count: cleaner, less "wall of rain"
    const count = Math.round(Q.rainParticles * 0.7);
    const m = new THREE.SpriteNodeMaterial();
    m.transparent = true;
    m.mrtNode = effectMRT();
    m.depthWrite = false;
    m.blending = THREE.NormalBlending;
    // Sprite positionNode is not reflected in positionWorld, so coral-reef's water fog node
    // would treat every drop as if it sat at the world origin. Rain is not fogged anyway.
    m.fog = false;
    const id = float(instanceIndex);
    const box = vec3(40, 24, 40);
    const seed = vec3(hash(id.mul(1.31)), hash(id.mul(7.77)), hash(id.mul(3.19)));
    const speed = float(8).add(seed.x.mul(3.5));
    // gusts: each drop rides its own share of the wind plus a little turbulence, so the streaks are not ruled lines
    const g1 = hash(id.mul(2.17)), g2 = hash(id.mul(5.03)), g3 = hash(id.mul(9.41));
    const share = g1.mul(0.7).add(0.65);
    const vel = vec3(rainU.wind.x.mul(share).add(g2.sub(0.5).mul(3)), speed.negate(), rainU.wind.y.mul(share).add(g3.sub(0.5).mul(3)));
    const t = rainU.time;
    // positions wrap inside a camera-centred box
    const base = seed.mul(box);
    const p = vec3(
      fract(base.x.add(vel.x.mul(t)).sub(cameraPosition.x).div(box.x)).sub(0.5).mul(box.x).add(cameraPosition.x),
      fract(base.y.add(vel.y.mul(t)).sub(cameraPosition.y).div(box.y)).sub(0.5).mul(box.y).add(cameraPosition.y),
      fract(base.z.add(vel.z.mul(t)).sub(cameraPosition.z).div(box.z)).sub(0.5).mul(box.z).add(cameraPosition.z),
    );
    m.positionNode = p;
    const vv = cameraViewMatrix.mul(vec4(vel, 0)).xy;
    const dist = length(p.sub(cameraPosition));
    m.rotationNode = atan(vv.x.negate(), vv.y);
    // long, thin streaks rather than short flecks (which read as snow)
    m.scaleNode = vec2(max(float(0.0045), dist.mul(0.0013)), length(vv).mul(g2.mul(0.6).add(0.7).mul(1 / 66)).max(0.028));
    const fade = smoothstep(0.7, 2.5, dist).mul(smoothstep(30, 16, dist));
    const keep = smoothstep(seed.z.sub(0.02), seed.z, rainU.intensity);
    const a = fade.mul(keep).mul(g3.mul(0.5).add(0.6)).mul(0.46).mul(smoothstep(0.0, 0.15, rainU.intensity));
    // pale translucent drops: use the same soft ambient light as the ground splashes instead of an almost black
    // clear-sky-LUT colour, so they read as light rain against the overcast sky rather than black flecks
    const v = normalize(p.sub(cameraPosition));
    const lumRef = varying(dot(skyRadiance(normalize(vec3(v.x, 0.27, v.z))), vec3(0.2126, 0.7152, 0.0722)));
    const dropLight = float(atmo.lightE).mul(1 / Math.PI).mul(0.55).max(lumRef.mul(0.45)).max(0.06);
    const lit = dropLight.mul(float(1).add(rainU.flash.mul(3)));
    m.colorNode = vec4(vec3(0.88, 0.93, 1.0).mul(lit), a);
    const across = abs(uv().x.sub(0.5)), along = uv().y;
    // colorNode.a already carries the rain alpha; opacityNode must only shape the streak, not multiply alpha twice
    m.opacityNode = smoothstep(0.5, 0.1, across).mul(smoothstep(0.0, 0.25, along)).mul(smoothstep(1.0, 0.7, along));
    const sprite = new THREE.Sprite(m);
    (sprite as unknown as { count: number }).count = count;
    sprite.frustumCulled = false;
    sprite.renderOrder = 30;
    sprite.name = 'rain';
    this.group.add(sprite);
  }

  /** CPU-baked height texture for the coral island's sandy beach (splashes land on its sand, not waterline) */
  private coralSplashTex = (() => {
    const S = 128, BOX = 150;
    const data = new Uint8Array(S * S * 4);
    const x0 = ISLAND.x - BOX / 2, z0 = ISLAND.z - BOX / 2;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const x = x0 + (i + 0.5) / S * BOX, z = z0 + (j + 0.5) / S * BOX;
      const h = Math.max(0, islandGroundAt(x, z));
      const v = Math.round(Math.min(1, h / 4) * 255);
      const o = (j * S + i) * 4;
      data[o] = v; data[o + 1] = v; data[o + 2] = v; data[o + 3] = 255;
    }
    const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return { tex: t, x0, z0, box: BOX };
  })();

  /** splashes: brief bright rings on the ground or the sea near the camera */
  private buildSplashes() {
    const count = Math.round(Q.rainParticles * 0.25);
    const m = new THREE.SpriteNodeMaterial();
    m.transparent = true;
    m.mrtNode = effectMRT();
    m.depthWrite = false;
    m.fog = false;
    const id = float(instanceIndex);
    const life = fract(rainU.time.mul(2.3).add(hash(id.mul(5.3))));
    const cycle = rainU.time.mul(2.3).add(hash(id.mul(5.3))).floor();
    const rx = hash(id.mul(11.1).add(cycle.mul(0.37))).sub(0.5).mul(26);
    const rz = hash(id.mul(17.3).add(cycle.mul(0.91))).sub(0.5).mul(26);
    const xz = vec2(cameraPosition.x.add(rx), cameraPosition.z.add(rz));
    // Land on either island's ground where there is land, else the sea waterline.
    const lxz = islandXZ(xz);
    const portedGround = texture(this.hf.heightTex, lxz.add(HALF_WORLD).div(WORLD_SIZE)).level(0).r;
    const cb = this.coralSplashTex;
    const cu = xz.sub(vec2(cb.x0, cb.z0)).div(cb.box);
    const inCoral = cu.x.greaterThan(0).and(cu.x.lessThan(1)).and(cu.y.greaterThan(0)).and(cu.y.lessThan(1));
    const coralGround = texture(cb.tex, cu).level(0).r.mul(4.0);
    const ground = select(inCoral, max(portedGround, coralGround), portedGround);
    const y = max(ground, float(0.05));
    m.positionNode = vec3(xz.x, y.add(0.03), xz.y);
    const s = life.mul(0.12).add(0.012);
    m.scaleNode = vec2(s, s.mul(0.4));
    const ring = smoothstep(0.5, 0.35, length(uv().sub(0.5))).mul(smoothstep(0.15, 0.32, length(uv().sub(0.5))));
    const a = ring.mul(float(1).sub(life)).mul(rainU.intensity).mul(0.5).mul(smoothstep(hash(id.mul(2.2)).sub(0.05), hash(id.mul(2.2)), rainU.intensity));
    // opacityNode carries the splash alpha; keep colorNode alpha at 1 so it is not squared twice
    m.colorNode = vec4(vec3(0.9, 0.92, 0.95).mul(float(atmo.lightE).mul(1 / Math.PI)), 1.0);
    m.opacityNode = a;
    const sprite = new THREE.Sprite(m);
    (sprite as unknown as { count: number }).count = count;
    sprite.frustumCulled = false;
    sprite.renderOrder = 31;
    sprite.name = 'splashes';
    this.group.add(sprite);
  }

  get flashU() {
    return rainU.flash;
  }
}

export { rainU, Fn, type N };
