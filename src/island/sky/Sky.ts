/**
 * The sky as seen and as lit: the atmosphere (Atmosphere.ts), a field of tropical cumulus (flat bases at a common
 * height, towers whose height follows each cell, lit tops and grey bases, ray-marched through a slab), drifting
 * with the trade wind; at full cover a lumpy rain deck. One cloud map feeds the sky, the cloud shadows on land and
 * sea, and the ocean's reflections. Sun and moon discs, stars and the Milky Way at night, and the image-based light
 * refreshed from the same sky as the time of day moves.
 */
import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, clamp, dot, exp, float, floor, fract, hash, max, min, mix, mx_noise_float,
  mx_fractal_noise_float, normalize, positionWorldDirection, pow, select, sin, smoothstep, sqrt, texture, uniform,
  uv, vec2, vec3, vec4, length, type N,
} from '../core/tsl';
import { SUN_E, atmo, renderAtmosphereLUTs, skyRadiance, transmittanceAt, R_GROUND } from './Atmosphere';
import { detailTexture } from '../../render/surface-detail.js';
import { updateGradeLook, updateViewExposure } from '../core/grade';
import { terrainShadowAt, updateTerrainShadow } from './TerrainShadow';
import { initSunProbe, updateSunProbe } from './SunProbe';

/**
 * The camera the visible sky is drawn for, captured while the sky renders (the post chain draws with a camera of its
 * own, and the environment map's cube faces are square): the grade's exposure for shooting into a low sun needs its
 * direction. The probe is a zero added to the sky so that it updates with it.
 */
let viewCamera: THREE.PerspectiveCamera | null = null;
const viewProbe = uniform(0).onRenderUpdate((frame: { camera?: THREE.Camera | null }) => {
  const c = frame.camera as THREE.PerspectiveCamera | null | undefined;
  if (c && c.isPerspectiveCamera && Math.abs(c.aspect - 1) > 0.01) viewCamera = c;
  return 0;
});
const viewDir = new THREE.Vector3();

/** cloud layer */
export const clouds = {
  /** 0..1 share of the sky covered */
  coverage: uniform(0.42),
  /** 0 fair-weather cumulus .. 1 thick rain clouds */
  thickness: uniform(0.2),
  /** cloud base and the tallest towers above it (m) */
  base: uniform(1150),
  depth: uniform(1500),
  /** cloud-space drift (the wind carries the field) and the origin of the cloud map in cloud space */
  drift: uniform(new THREE.Vector2(0, 0)),
  origin: uniform(new THREE.Vector2(0, 0)),
  /** the light the clouds are lit by: the sun by day, the moon by night (direction, radiance scale) */
  lightDir: uniform(new THREE.Vector3(0, 1, 0)),
  lightColor: uniform(new THREE.Color(1, 1, 1)),
  /** frame counter (mod 64) for the march jitter, so temporal AA resolves it even with the world clock frozen */
  frame: uniform(0),
  /** 0..1 rain falling from the thick cells (the shafts under the cloud base) */
  rain: uniform(0),
  /** extent of the cloud map (m) */
  extent: 40000,
};

const CLOUD_RES = 1024;
export const cloudRT = new THREE.RenderTarget(CLOUD_RES, CLOUD_RES, { type: THREE.HalfFloatType, depthBuffer: false });
cloudRT.texture.minFilter = THREE.LinearFilter;
cloudRT.texture.magFilter = THREE.LinearFilter;
cloudRT.texture.wrapS = cloudRT.texture.wrapT = THREE.ClampToEdgeWrapping;
cloudRT.texture.generateMipmaps = false;

/** a small tileable noise for eroding the cloud towers into puffs: R fbm, G billows, B fine fbm */
function erosionTexture() {
  const S = 128;
  const lattice = (period: number, seed: number) => {
    const g = new Float32Array(period * period);
    let s = seed;
    for (let i = 0; i < g.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      g[i] = s / 4294967296;
    }
    return (x: number, y: number) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
      const at = (a: number, b: number) => g[(((b % period) + period) % period) * period + (((a % period) + period) % period)];
      return (at(xi, yi) * (1 - ux) + at(xi + 1, yi) * ux) * (1 - uy) + (at(xi, yi + 1) * (1 - ux) + at(xi + 1, yi + 1) * ux) * uy;
    };
  };
  const oct = [4, 8, 16, 32].map((p, i) => ({ p, f: lattice(p, 17 + i * 101) }));
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let fbm = 0, bill = 0, fine = 0, w = 0.5;
    for (const { p, f } of oct) {
      const v = f((x / S) * p, (y / S) * p);
      fbm += v * w;
      bill += (1 - Math.abs(v * 2 - 1)) * w;
      w *= 0.5;
    }
    for (const { p, f } of oct.slice(2)) fine += f((x / S) * p * 2 + 0.37, (y / S) * p * 2 + 0.61) * (p === 16 ? 0.6 : 0.4);
    const o = (y * S + x) * 4;
    data[o] = Math.round(Math.min(1, fbm / 0.9375) * 255);
    data[o + 1] = Math.round(Math.min(1, bill / 0.9375) * 255);
    data[o + 2] = Math.round(Math.min(1, fine) * 255);
    data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, S, S);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
const erosion = erosionTexture();

const cloudMapMaterial = (() => {
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = Fn(() => {
    const q = uv().sub(0.5).mul(clouds.extent).add(clouds.origin);
    // weather systems, then cumulus cells (~1-2 km), then their lumpy outlines
    const weather = mx_fractal_noise_float(vec3(q.mul(1 / 15000), 0.3), 3, 2.0, 0.5).mul(0.5).add(0.5);
    const cells = mx_fractal_noise_float(vec3(q.mul(1 / 2300), 1.7), 5, 2.05, 0.5).mul(0.5).add(0.5);
    const detail = mx_fractal_noise_float(vec3(q.mul(1 / 560), 4.1), 3, 2.1, 0.5).mul(0.5).add(0.5);
    const cov = clouds.coverage.add(weather.sub(0.5).mul(0.4));
    const v = cells.mul(0.78).add(detail.mul(0.22));
    const th = float(1).sub(cov);
    // footprint (where there is cloud at all) and tower height (rising toward the centre of each cell)
    const foot = smoothstep(th, th.add(0.07), v);
    const height = smoothstep(th, th.add(0.3), v);
    return vec4(foot, height, 0, 1);
  })();
  return m;
})();

const cloudQuad = new THREE.QuadMesh(cloudMapMaterial);

/** cloud map (footprint, tower height) at a world xz position; fades out before the map's edge (sampling past it
 *  would smear the edge texels into streaks fanning out to the horizon) */
export const cloudAt = Fn(([xz]: N[]) => {
  const q = xz.add(clouds.drift);
  const uvc = q.sub(clouds.origin).div(clouds.extent).add(0.5);
  const edge = max(abs(uvc.x.sub(0.5)), abs(uvc.y.sub(0.5)));
  return texture(cloudRT.texture, uvc).xy.mul(float(1).sub(smoothstep(0.36, 0.47, edge)));
});

/**
 * Cloud density at a world point inside the slab (h: 0 at the base .. 1 at the tallest tops). Each cell of the map is
 * a dome (steep sides, a rounded top) whose height the large fbm varies; billows heap its upper part into cauliflower
 * and rag its lower sides into wisps; the base is flat and crisp, but a rain deck's base hangs in lumps.
 */
function cloudDensity(p: N, h: N, detail = true) {
  const m = cloudAt(p.xz);
  const out = float(0).toVar();
  // most samples of a fair-weather sky fall where the map has no cloud: no noise there
  If(m.x.greaterThan(0.001), () => {
    const q = p.xz.add(clouds.drift);
    const deck = clouds.thickness;
    // billows from true 3D gradient noise (2D noise shifted with height extrudes into tall sheets that read as
    // streaks): |noise| has rounded crowns and sharp creases between them
    const P3 = vec3(q.x, p.y.mul(1.4), q.y);
    const b1 = abs(mx_noise_float(P3.div(430)));
    const b2 = detail ? abs(mx_noise_float(P3.div(150).add(7.1))) : float(0.32);
    const f1 = texture(erosion, q.div(2600).add(0.71)).level(0).r;
    const top = pow(m.y, 0.7).mul(mix(float(0.8), float(1.0), deck)).mul(f1.mul(0.5).add(0.75));
    const bulge = b1.mul(0.65).add(b2.mul(0.35)).sub(0.3).mul(1.6);
    const up = smoothstep(0.12, 0.6, h);
    const inside = top.sub(h).add(bulge.mul(mix(float(0.46), float(0.22), deck)).mul(mix(float(0.55), float(1.0), up)));
    const baseEdge = smoothstep(0.0, mix(float(0.02), float(0.08), deck), h.add(bulge.mul(mix(float(0.012), float(0.09), deck))));
    out.assign(smoothstep(0.0, 0.06, inside).mul(baseEdge).mul(mix(float(0.55), float(1.0), m.x)));
  });
  return out;
}

/**
 * Direct light let through at a world point (1 = clear sky) beyond what the cascades see: the clouds' shadow (the
 * cloud map sampled where the light ray crosses the lower half of the slab) times the island's own shadow at a low
 * sun or moon (TerrainShadow.ts).
 */
export const cloudShadow = Fn(([worldPos]: N[]) => {
  const l = normalize(clouds.lightDir);
  const y = clouds.base.add(clouds.depth.mul(0.2));
  const t = y.sub(worldPos.y).div(max(l.y, 0.06));
  const c = cloudAt(worldPos.xz.add(l.xz.mul(t)));
  const opacity = c.x.mul(smoothstep(0.02, 0.3, c.y)).mul(mix(float(0.86), float(0.96), clouds.thickness));
  return float(1).sub(opacity).mul(terrainShadowAt(worldPos));
});

// ---------------------------------------------------------------- the sky dome node
const sunCos = Math.cos((0.53 * Math.PI) / 360);
const moonCos = Math.cos((0.55 * Math.PI) / 360);

function stars(dir: N) {
  const p = dir.mul(240);
  // (TSL's hash takes the seed as an unsigned int: a negative seed clamps to 0, so the cells are kept positive)
  const cell = floor(p).add(256);
  const h = hash(cell.x.mul(157).add(cell.y.mul(311)).add(cell.z.mul(523)));
  const f = fract(p).sub(0.5);
  const off = vec3(hash(cell.x.add(13.1)), hash(cell.y.add(7.7)), hash(cell.z.add(3.3))).sub(0.5).mul(0.6);
  const dd = length(f.sub(off));
  // a cell is ~5 px at 1080p: a star covers about one pixel (a smaller dot falls between the samples and
  // flickers out under the temporal AA)
  const star = smoothstep(0.17, 0.03, dd).mul(smoothstep(0.962, 1.0, h)).mul(0.6);
  const tw = sin(atmo.time.mul(h.mul(9).add(2)).add(h.mul(40))).mul(0.3).add(0.7);
  const tint = mix(vec3(1.0, 0.85, 0.7), vec3(0.75, 0.85, 1.0), hash(cell.x.add(cell.z)));
  // the Milky Way: a broad, mottled band across the sky, faint (no brighter than the airglow: under the moon it is all
  // but washed out; brighter, it turned the whole night sky lavender and, reddened near the horizon, pink)
  const bandD = abs(dot(dir, normalize(vec3(0.3, 0.55, -0.78))));
  const band = exp(bandD.mul(bandD).mul(-26)).mul(mx_fractal_noise_float(dir.mul(7), 4, 2, 0.55).mul(0.6).add(0.55));
  return tint.mul(star.mul(tw).mul(pow(h, 40).mul(7).add(0.6))).add(vec3(0.55, 0.62, 0.8).mul(band.mul(0.022)));
}

/** full sky radiance: atmosphere, clouds, sun and moon discs, stars. `withSun` false for the environment map */
export function skyColorNode(withSun: boolean) {
  return Fn(() => {
    const dir = normalize(positionWorldDirection);
    const sun = normalize(atmo.sunDir);
    const moon = normalize(atmo.moonDir);
    const above = vec3(dir.x, max(dir.y, 0.0), dir.z).normalize();
    const col = skyRadiance(above).toVar();
    // overcast: the clear sky gives way to a grey dome brightest overhead, its horizon a third as bright (the CIE
    // overcast sky; a clear sky's bright hazy horizon would glow as a white band under the rain). Its brightness is
    // the clear sky's at 15 degrees up in this direction (the blue zenith is the darkest part of a clear sky), so the
    // cloud is lighter toward the hidden sun.
    const zen = skyRadiance(vec3(0, 1, 0));
    const lumRef = dot(skyRadiance(normalize(vec3(dir.x, 0.27, dir.z))), vec3(0.2126, 0.7152, 0.0722));
    // (darker still in the last ten degrees, where the deck pales into it: brighter, the dome showed below the deck as
    // a white band over the sea with a hard top edge; Atmosphere.ts's rain haze matches this horizon)
    const cie = float(1).add(above.y.mul(2)).div(3).mul(mix(float(0.65), float(1), smoothstep(0.0, 0.25, above.y)));
    const overcastCol = vec3(0.95, 0.97, 1.0).mul(lumRef.mul(2.0).mul(cie).mul(atmo.deck));
    col.assign(mix(col, overcastCol, atmo.overcast));
    // night sky glow (moonlight scattered by the air, airglow, starlight) so the darkest sky is deep blue, not black,
    // and the image-based light keeps shadowed ground readable under the moon
    col.addAssign(vec3(0.0013, 0.0024, 0.0058).mul(atmo.night));
    // stars and moon (behind the clouds)
    const tr = transmittanceAt(float(R_GROUND).add(atmo.camHeight), max(dir.y, 0.02));
    const starL = stars(dir).mul(atmo.night).mul(float(1).sub(atmo.overcast)).mul(tr).mul(0.14);
    col.addAssign(starL);
    const md = dot(dir, moon);
    const moonDisc = smoothstep(moonCos - 0.000015, moonCos + 0.000015, md);
    const moonTex = mx_fractal_noise_float(dir.mul(900), 4, 2, 0.5).mul(0.25).add(0.82);
    const moonL = vec3(0.9, 0.92, 0.98).mul(moonDisc).mul(moonTex).mul(withSun ? 2.4 : 0.6).mul(atmo.moonPhaseLight).mul(tr);
    col.addAssign(moonL.mul(float(1).sub(atmo.overcast.mul(0.9))));
    // moon halo in the haze
    col.addAssign(vec3(0.5, 0.55, 0.65).mul(pow(max(md, 0), 700).mul(0.03).add(pow(max(md, 0), 30).mul(0.0015))).mul(atmo.night));
    if (withSun) {
      const sd = dot(dir, sun);
      const disc = smoothstep(sunCos - 0.000006, sunCos + 0.000006, sd);
      // limb darkening
      const mu = sqrt(max(float(1).sub(float(1).sub(sd).div(1 - sunCos)), 0));
      const limb = float(1).sub(float(0.6).mul(float(1).sub(mu)));
      const sunL = transmittanceAt(float(R_GROUND).add(atmo.camHeight), sun.y).mul(disc).mul(limb).mul(SUN_E * 220);
      // scaled down as a whole below the post chain's per-channel clamp (64), so a low sun keeps its colour into the
      // tone curve and the bloom (clamped channel by channel it turned into a white dot with a white glare)
      const peak = max(sunL.x, max(sunL.y, sunL.z));
      const sunC = sunL.mul(min(float(1), float(60).div(max(peak, 1e-4))));
      // a thick overcast hides the disc completely (5 % of it would still bloom into a glare)
      col.addAssign(sunC.mul(float(1).sub(smoothstep(0.25, 0.85, atmo.overcast))));
      col.addAssign(vec3(viewProbe));
    }
    // ---- painted cumulus: the original coral-reef sky's cheap 2-D cloud layer (three detail-texture lookups on a
    // flat plane overhead + horizon towers), driven by the island weather so it still darkens into a grey deck under
    // rain and storm, dims at night and drifts with the wind. Replaces the previous volumetric ray-march.
    const tex = detailTexture();
    const drift = clouds.drift.mul(0.0018);
    const coverK = smoothstep(0.42, 0.98, clouds.coverage);
    const cloudDensity = (p: N) =>
      texture(tex, p.mul(0.055).add(drift).add(vec2(0, 0.31))).b.mul(0.62)
        .add(texture(tex, p.mul(0.19).add(drift.mul(2)).add(vec2(0.47, 0))).b.mul(0.27))
        .add(texture(tex, p.mul(0.67).add(drift.mul(3)).add(vec2(0, 0.11))).b.mul(0.11));
    const hUp = max(dir.y, 0.0);
    const plane = dir.xz.div(hUp.add(0.12)).mul(1.9);
    const d = cloudDensity(plane);
    const toward = cloudDensity(plane.add(vec2(sun.x, sun.z).mul(0.22)));
    const lit = float(1).sub(smoothstep(0.56, 0.72, toward).mul(0.75));
    const sunT = transmittanceAt(float(R_GROUND).add(atmo.camHeight), max(sun.y, 0.02));
    const sunTint = sunT.div(max(dot(sunT, vec3(0.333333)), 1e-3));
    const dayLit = vec3(0.97, 0.97, 0.95).mul(lumRef.mul(2.6)).mul(mix(vec3(1.0), sunTint, 0.45));
    const dayShade = vec3(0.58, 0.65, 0.76).mul(lumRef.mul(2.0)).mul(mix(vec3(1.0), sunTint, 0.3));
    const nightLift = vec3(0.005, 0.007, 0.011).mul(atmo.night);
    const litWhite = mix(dayShade, dayLit, lit).add(nightLift);
    const greyCloud = overcastCol.mul(mix(float(0.72), float(1.14), lit)).mul(mix(float(1.0), float(0.82), clouds.thickness));
    const cloudCol = mix(litWhite, greyCloud, smoothstep(0.2, 0.75, atmo.overcast));
    const th = mix(float(0.585), float(0.34), coverK);
    const span = mix(float(0.08), float(0.10), coverK);
    const mask = smoothstep(th, th.add(span), d);
    const lowFade = smoothstep(0.015, 0.1, dir.y);
    const zenithThin = float(1).sub(smoothstep(0.55, 0.95, dir.y).mul(mix(float(0.8), float(0.1), coverK)));
    const cover = mask.mul(lowFade).mul(zenithThin);
    col.assign(mix(col, cloudCol, cover.mul(0.96)));
    // distant towers sitting on the horizon
    const around = dir.xz.div(max(length(dir.xz), 1e-4));
    const bank = texture(tex, around.mul(0.43).add(vec2(0.2, 0.7))).b;
    const bankFine = texture(tex, vec2(around.x.mul(2.1).add(dir.y.mul(9)), around.y.mul(2.1).sub(dir.y.mul(7)))).b;
    const top = smoothstep(0.42, 0.75, bank).mul(0.085).add(bankFine.sub(0.5).mul(0.06));
    const tower = smoothstep(0.0, 0.012, top.sub(dir.y)).mul(smoothstep(-0.005, 0.02, dir.y));
    const towerLit = mix(dayShade, dayLit, smoothstep(0.0, 0.07, dir.y)).add(nightLift);
    const towerCol = mix(towerLit, greyCloud.mul(0.92), smoothstep(0.35, 0.9, atmo.overcast));
    col.assign(mix(col, towerCol, tower.mul(0.9).mul(float(1).sub(atmo.overcast.mul(0.35)))));

    // below the horizon (the environment map's lower half): light bounced off the ground (sand, leaves, sea) under
    // the sun and the sky, so undersides and trunks get a neutral bounce instead of a colour of their own; it fades
    // at a low sun so shade stays cool (sky-lit) against the warm light
    const horizon = mix(skyRadiance(normalize(vec3(dir.x, 0.02, dir.z))), vec3(0.95, 0.97, 1.0).mul(lumRef.mul(0.44).mul(atmo.deck)), atmo.overcast);
    const sunIrr = transmittanceAt(float(R_GROUND).add(atmo.camHeight), max(sun.y, 0.0)).mul(SUN_E).mul(max(sun.y, 0)).mul(float(1).sub(atmo.overcast.mul(0.88)));
    const skyIrr = mix(zen, horizon, 0.5).mul(Math.PI);
    const ground = vec3(0.13, 0.12, 0.095).mul(sunIrr.add(skyIrr)).div(Math.PI);
    const sea = vec3(0.012, 0.035, 0.05).mul(horizon.dot(vec3(0.33)).mul(8).add(0.05));
    const below = mix(horizon.mul(0.5), withSun ? sea : ground, smoothstep(0.0, -0.25, dir.y));
    col.assign(select(dir.y.lessThan(0), mix(col, below, smoothstep(0.0, -0.06, dir.y)), col));
    return col;
  })();
}

export class Sky {
  readonly envScene = new THREE.Scene();
  private pmrem: THREE.PMREMGenerator;
  envRT: THREE.RenderTarget | null = null;
  private envAge = 1e9;
  private lutSun = new THREE.Vector3();
  private n = 0;
  private lastSun = new THREE.Vector3();
  private lastLook = [-1, -1, -1];
  private mapState = { cov: -1, thick: -1, ox: 1e9, oz: 1e9 };

  constructor(private renderer: THREE.WebGPURenderer, scene: THREE.Scene) {
    scene.backgroundNode = skyColorNode(true);
    this.envScene.backgroundNode = skyColorNode(false);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    initSunProbe(scene);
  }

  /**
   * Move the cloud field: drift with the wind over real time and over the clock (so captures frozen at different
   * hours see different skies); the map is re-rendered only when the drift has carried it far or the cover changed.
   */
  setDrift(windX: number, windZ: number, seconds: number, hour: number) {
    const speed = 9;
    const s = seconds + hour * 75;
    const dx = windX * speed * s, dz = windZ * speed * s;
    (clouds.drift.value as THREE.Vector2).set(dx, dz);
  }

  /** per frame: atmosphere LUTs and the cloud map; the environment map when the light has changed */
  update(dt: number, scene: THREE.Scene, force = false) {
    // the sun and the haze change slowly: the LUTs every third frame
    this.n++;
    clouds.frame.value = this.n % 64;
    if (viewCamera) {
      const sun = atmo.sunDir.value as THREE.Vector3;
      viewCamera.getWorldDirection(viewDir);
      updateViewExposure(viewDir, sun, atmo.overcast.value as number, dt, updateSunProbe(viewCamera, sun, dt));
    }
    updateGradeLook(atmo.night.value as number, atmo.overcast.value as number, (atmo.sunDir.value as THREE.Vector3).y);
    updateTerrainShadow(this.renderer, clouds.lightDir.value as THREE.Vector3, dt, force);
    // (and whenever the sun has moved a little since: a time-lapse clock otherwise stepped the twilight sky every
    // third frame)
    const sunNow = atmo.sunDir.value as THREE.Vector3;
    if (force || this.n % 3 === 0 || sunNow.angleTo(this.lutSun) > 0.002) {
      renderAtmosphereLUTs(this.renderer);
      this.lutSun.copy(sunNow);
    }
    const st = this.mapState;
    const drift = clouds.drift.value as THREE.Vector2;
    const cov = clouds.coverage.value as number, thick = clouds.thickness.value as number;
    const far = Math.hypot(drift.x - st.ox, drift.y - st.oz) > 6000;
    if (force || far || Math.abs(cov - st.cov) > 0.004 || Math.abs(thick - st.thick) > 0.004) {
      if (force || far) {
        st.ox = Math.round(drift.x / 500) * 500;
        st.oz = Math.round(drift.y / 500) * 500;
        (clouds.origin.value as THREE.Vector2).set(st.ox, st.oz);
      }
      st.cov = cov;
      st.thick = thick;
      const prev = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(cloudRT);
      cloudQuad.render(this.renderer);
      this.renderer.setRenderTarget(prev);
    }
    this.envAge += dt;
    // the image-based light is re-rendered (a frame's worth of GPU work at once) only when what it shows has changed:
    // the sun or moon has moved, the weather or the night has turned; otherwise every 20 s for the drifting clouds
    const sun = atmo.sunDir.value as THREE.Vector3;
    const moved = sun.angleTo(this.lastSun) > 0.008;
    const look = [atmo.overcast.value as number, cov, atmo.night.value as number, (atmo.deck.value as number) * 1.5];
    const turned = look.some((v, i) => Math.abs(v - this.lastLook[i]) > 0.02);
    // (and at once when the sun has gone more than a couple of degrees: under a time-lapse clock the 0.6 s wait was
    // half an hour of twilight lit by a stale sky, then a jump of the whole frame when it caught up)
    const swept = sun.angleTo(this.lastSun) > 0.03 || look.some((v, i) => Math.abs(v - this.lastLook[i]) > 0.06);
    if (force || this.envAge > 20 || swept || ((moved || turned) && this.envAge > 0.6)) {
      this.envAge = 0;
      this.lastSun.copy(sun);
      this.lastLook = look;
      this.envRT = this.pmrem.fromScene(this.envScene as unknown as THREE.Scene, 0, 0.1, 100, { size: 128, renderTarget: this.envRT ?? undefined } as never);
      scene.environment = this.envRT.texture;
    }
  }
}

export { clamp, vec2, uniform, abs };
