// The sea surface, one mesh for both sides.
//  From below: Snell's window onto the sky, and outside it a wavy mirror that reflects the reef.
//  From above: sky reflection by Fresnel over the refracted reef, sun glitter, turquoise lagoon, deep blue off
//  the drop.
import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, texture, uniform, positionLocal, positionWorld, cameraPosition, screenUV,
  viewportSharedTexture, viewportDepthTexture, perspectiveDepthToViewZ, positionView, cameraNear, cameraFar,
  normalize, dot, max, min, mix, smoothstep, pow, reflect, refract, length, exp, select, color, clamp, fract,
  floor, hash, sin, abs, Discard,
} from 'three/tsl';
import { uniforms, waterColor } from '../render/optics.js';
import { makeRippleTexture } from '../render/textures.js';
import { waveNode, waveHeightNode } from './waves.js';
import { skyColor } from './sky.js';
import { seabed, reefness, ISLAND } from './layout.js';
import { fbm2 } from '../core/noise.js';
import { detailTexture } from '../render/surface-detail.js';
import { oceanU } from '../island/water/Ocean.ts';
import { ISLAND_SHALLOW_DEPTH, ISLAND_WATER_RADIUS } from './island-approach.js';
import { heightLookup } from '../island/world/Terrain.ts';
import { ISLAND_PLACEMENT, islandXZ } from '../island/world/placement.ts';
import { villaFootprintDistance } from './island.js';

// The baked reef map covers the reef, the island and a wide deep-water rim.
// Past the map edge the sampler clamps, so the rim is baked as uniform deep
// water; its inner boundary is a noisy circle (not an axis-aligned box) so no
// straight line shows in the distant water.
export const MAP = { x0: -260, z0: -360, size: 600, res: 768 };

/**
 * Rain on the sea surface: rings spreading from drops landing in ~0.4 m cells (two layers), as a surface slope (xz).
 * (same pattern as the island's river/pool rain rings, so rain falling in the water reads the same everywhere)
 */
function rainRings(q, t) {
  let s = vec2(0);
  for (const [scale, off, speed] of [[2.4, 0.0, 1.35], [3.1, 0.53, 1.8]]) {
    const g = q.mul(scale).add(off + 4096);
    const cell = floor(g);
    const h1 = hash(cell.x.add(cell.y.mul(131.7)));
    const h2 = hash(cell.x.mul(17.3).add(cell.y.mul(3.1)).add(911));
    const c = fract(g).sub(0.5).sub(vec2(h1, h2).sub(0.5).mul(0.5));
    const r = length(c);
    const age = fract(t.mul(speed).add(h1.mul(9.7)));
    const front = r.sub(age.mul(0.42));
    const k = sin(front.mul(46)).mul(smoothstep(0.09, 0.0, abs(front))).mul(float(1).sub(age).pow(2));
    s = s.add(c.div(max(r, 1e-3)).mul(k));
  }
  return s;
}

// Position and forward direction (xz) of the yacht, updated every frame for its stern wake.
export const wakePos = uniform(new THREE.Vector2(164, -32));
export const wakeDir = uniform(new THREE.Vector2(0.5, 0.86));

/** A top-down painting of the floor: colour in RGB, depth in A. The mirror under the surface reads it. */
export function makeReefMap() {
  const { x0, z0, size, res } = MAP;
  const data = new Uint8Array(res * res * 4);
  const sand = new THREE.Color('#d8d2ba');
  const deep = new THREE.Color('#06439b');
  const reef = [new THREE.Color('#6f7552'), new THREE.Color('#9a8754'), new THREE.Color('#7d6a68'), new THREE.Color('#5c6d4c'), new THREE.Color('#a59a76')];
  const c = new THREE.Color();
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = x0 + (i / res) * size, z = z0 + (j / res) * size;
      const y = seabed(x, z);
      const r = reefness(x, z);
      const k = Math.abs(Math.floor(Math.sin(Math.floor(x * 1.3) * 12.9 + Math.floor(z * 1.3) * 78.2) * 4375.8)) % reef.length;
      c.copy(sand).lerp(reef[k], THREE.MathUtils.smoothstep(r, 0.3, 0.65));
      // Noisy circular rim fading into uniform deep water. The Chebyshev
      // (square) rim showed up as straight lines in the far water; a radial
      // falloff broken up by low-frequency noise reads as open ocean instead.
      const du = (i / res - 0.5) * 2, dv = (j / res - 0.5) * 2;
      const wobble = fbm2(x * 0.011 + 3.7, z * 0.011 - 8.1, 3) * 0.18;
      let rim = THREE.MathUtils.smoothstep(Math.hypot(du, dv) + wobble, 0.74, 0.99);
      // The island's 950 m ownership circle meets the reef's shallow flat: instead of a clean circular cut,
      // let deep water reach out in a noise-warped edge (950 .. ~1035 m from the island centre).
      // r <= 950 is always deep so it stays aligned with island-water.js's deep outer ring.
      const rIsland = Math.hypot(ISLAND_PLACEMENT.x - x, ISLAND_PLACEMENT.z - z);
      if (rIsland < ISLAND_WATER_RADIUS + 140) {
        const wav = fbm2(x * 0.014 + 11.3, z * 0.014 - 4.7, 3) * 0.5 + 0.5;
        const edge = ISLAND_WATER_RADIUS + wav * 90;
        let islandDeep = 1 - THREE.MathUtils.smoothstep(rIsland, edge, edge + 45);
        // Keep the very shallow turquoise collar around the coral island itself: it sits just outside the
        // 950 m circle, so the deep reach must not swallow it. The protection edge is noise-warped too.
        const dCoral = Math.hypot(x - ISLAND.x, z - ISLAND.z);
        const coralEdge = ISLAND.r + 34; // outer edge of the coral island's shoal ring (~84 m)
        if (dCoral < coralEdge + 30) {
          const wob = fbm2(x * 0.05 + 7.1, z * 0.05 - 3.3, 2) * 8;
          islandDeep *= THREE.MathUtils.smoothstep(dCoral, coralEdge + wob - 6, coralEdge + wob + 12);
        }
        // Keep the reef map around the water villas/jetty unchanged too: the houses stand on stilts over
        // the shallow shelf and must not end up over deep water. Fade the deep reach out near their decks.
        if (islandDeep > 0.001) {
          const dv = villaFootprintDistance(x, z);
          if (dv < 40) {
            const wobV = fbm2(x * 0.06 + 2.1, z * 0.06 - 5.5, 2) * 5;
            islandDeep *= THREE.MathUtils.smoothstep(dv + wobV, 4, 18);
          }
        }
        rim = Math.max(rim, islandDeep);
      }
      c.lerp(deep, rim);
      c.convertLinearToSRGB();
      const depth = THREE.MathUtils.clamp(-y / 30, 0, 1);
      data.set([c.r * 255, c.g * 255, c.b * 255, (depth + (1 - depth) * rim) * 255], (j * res + i) * 4);
    }
  }
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

function polarGrid(rings = 150, segments = 220, inner = 0.04, outer = 2600) {
  const position = new Float32Array((rings + 1) * segments * 3 + 3);
  const index = [];
  for (let r = 0; r <= rings; r++) {
    const radius = inner * Math.pow(outer / inner, r / rings);
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      position.set([Math.cos(a) * radius, 0, Math.sin(a) * radius], (r * segments + s) * 3);
    }
  }
  const centre = (rings + 1) * segments;
  for (let s = 0; s < segments; s++) index.push(centre, (s + 1) % segments, s);
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * segments + s, b = r * segments + ((s + 1) % segments);
      const c = a + segments, d = b + segments;
      index.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setIndex(index);
  return g;
}

export function createSurface(islandHf = null, reefMapTex = null) {
  const islandGroundAt = islandHf ? heightLookup(islandHf) : null;
  const ripples = makeRippleTexture(512);
  const reefMap = reefMapTex ?? makeReefMap();
  const offset = uniform(new THREE.Vector2());
  const t = uniforms.time;

  const worldXZ = positionLocal.xz.add(offset);
  const calm = float(1).sub(smoothstep(60, 220, length(positionLocal.xz)));
  const displaced = vec3(positionLocal.x, waveHeightNode(worldXZ, t).mul(calm), positionLocal.z);

  // Slopes: the swell plus three layers of wind ripples moving their own ways; a squall steepens the chop and
  // raises whitecaps, and rain rings spread from drops landing near the camera.
  const storm = oceanU.storm;
  const rain = oceanU.rain;
  const slopes = Fn(([p, dist]) => {
    const w = waveNode(p, t);
    const layer = (scale, vx, vy, strength) => {
      const uvw = p.div(scale).add(vec2(t.mul(vx), t.mul(vy)));
      return texture(ripples, uvw).rg.mul(2).sub(1).mul(strength);
    };
    const fadeFine = float(1).sub(smoothstep(12, 60, dist));
    const s = layer(9.5, 0.011, 0.007, 0.2)
      .add(layer(3.7, -0.019, 0.016, 0.17))
      .add(layer(1.25, 0.043, -0.028, 0.12).mul(fadeFine));
    const nearRain = float(1).sub(smoothstep(6, 42, dist));
    const rings = rainRings(p, t).mul(rain).mul(nearRain).mul(0.4);
    const chop = s.mul(float(1).add(storm.mul(1.6))).add(rings);
    return w.yz.add(chop.mul(mix(float(1), float(0.45), smoothstep(80, 600, dist))));
  });

  const mapUV = (xz) => xz.sub(vec2(MAP.x0, MAP.z0)).div(MAP.size);

  const surfaceColor = (bothSides) => Fn(() => {
    const P = positionWorld;
    // Inside the 950 m island circle, island-water.js draws the shallow band; the coral reef surface
    // draws the deep water both inside and outside the circle (same mesh, waves, normals, colour).
    const islandLocal = islandXZ(P.xz);
    const inIslandCircle = length(islandLocal).lessThanEqual(ISLAND_WATER_RADIUS);
    let islandDepth = null;
    if (islandGroundAt) {
      const g = islandGroundAt(islandLocal);
      // the island's shallow band (< ISLAND_SHALLOW_DEPTH) is drawn by island-water.js with its own surf shader
      Discard(g.greaterThan(-ISLAND_SHALLOW_DEPTH).and(inIslandCircle));
      islandDepth = g.negate();
    }
    const toP = P.sub(cameraPosition);
    const dist = length(toP);
    const I = toP.div(max(dist, 1e-3));
    const s = slopes(P.xz, dist);
    const n = normalize(vec3(s.x.negate(), 1, s.y.negate()));
    const near = cameraPosition.add(I.mul(0.22));
    const below = near.y.lessThan(waveHeightNode(near.xz, t));

    // from underneath, the smallest ripples break the window's rim and the mirror into glitter
    const chop = texture(ripples, P.xz.div(0.62).add(vec2(t.mul(-0.07), t.mul(0.055)))).rg.mul(2).sub(1)
      .mul(0.1).mul(float(1).sub(smoothstep(4, 15, dist)));
    const sd = s.add(chop);
    const nBelow = normalize(vec3(sd.x.negate(), 1, sd.y.negate()));

    // ---------- seen from below ----------
    const nDown = nBelow.negate();
    const cosI = max(dot(I.negate(), nDown), 0);
    const T = refract(I, nDown, float(1.333));
    const tir = float(1).sub(float(1.777).mul(float(1).sub(cosI.mul(cosI))));
    // Fresnel from the water side, reaching total reflection at the critical angle
    const cosT = max(tir, 0).sqrt();
    const fres = select(tir.lessThanEqual(0), float(1), float(0.02).add(pow(float(1).sub(cosT), 5).mul(0.98)));
    const sky = skyColor(normalize(select(tir.lessThanEqual(0), vec3(0, 1, 0), T)));
    // the window is bright: the whole sky squeezed into a cone, tinted by the water it passes
    const window = sky.mul(vec3(0.8, 0.9, 0.96));

    // the mirror: follow the reflected ray down to the floor
    const R = reflect(I, nDown);
    const run = float(-5.1).sub(P.y).div(min(R.y, -0.03));
    const hit = P.xz.add(R.xz.mul(run));
    const floor = texture(reefMap, mapUV(hit)).level(clamp(run.mul(0.12), 0, 6));
    const day = uniforms.waterDay;
    const lit = floor.rgb.mul(vec3(0.34, 0.74, 0.86)).mul(0.7).mul(day);
    const veil = float(1).sub(exp(run.mul(-0.12)));
    const mirror = mix(lit, waterColor(vec3(R.x, R.y.negate().mul(0.35), R.z)), veil);

    // facets tipped one way mirror bright sand, the other way open water: the waves show in the mirror
    const band = clamp(dot(sd, vec2(0.62, 0.78)).mul(1.15), -0.24, 0.34).mul(float(1).sub(smoothstep(7, 22, dist).mul(0.85)));
    const under = mix(window, mirror.mul(band.add(0.82)), fres).toVar();
    // glints: facets that happen to throw the sun straight at the eye
    const mu = max(dot(normalize(T), uniforms.sunDir), 0);
    const glint = pow(mu, 320).mul(14).add(pow(mu, 40).mul(0.5)).mul(float(1).sub(fres));
    under.addAssign(uniforms.sunDisc.mul(glint));
    // water between the eye and the surface
    const transmit = exp(uniforms.absorb.mul(dist).negate());
    const haze = float(1).sub(exp(dist.mul(uniforms.haze).negate()));
    const fromBelow = mix(under.mul(transmit), waterColor(I), haze);

    // deep under, the view from above can never be asked for: skip it, and the framebuffer copy it needs
    if (!bothSides) return vec4(fromBelow, 1);

    // ---------- seen from above ----------
    const V = I.negate();
    const nUp = n;
    const cosV = max(dot(V, nUp), 0.001);
    // far off, the waves turn their faces to the eye: less mirror, and what they mirror is higher, bluer sky
    const rough = smoothstep(18, 320, dist);
    const F = min(float(0.02).add(pow(float(1).sub(cosV), 5).mul(0.98)), mix(float(1), float(0.42), rough));
    const refl = reflect(I, nUp).toVar();
    const reflected = skyColor(normalize(vec3(refl.x, refl.y.abs().add(rough.mul(0.16)), refl.z)));

    // the reef through the surface, wobbling with the ripples
    const wobble = s.mul(0.028).div(dist.mul(0.12).add(1));
    const sceneZ = perspectiveDepthToViewZ(viewportDepthTexture(screenUV.add(wobble)).x, cameraNear, cameraFar);
    const valid = sceneZ.lessThan(positionView.z); // something really lies behind the surface
    const st = screenUV.add(select(valid, wobble, vec2(0)));
    const behindZ = perspectiveDepthToViewZ(viewportDepthTexture(st).x, cameraNear, cameraFar);
    const through = positionView.z.sub(behindZ).max(0).mul(dist.div(positionView.z.negate().max(0.05)));
    const seen = viewportSharedTexture(st).rgb;

    // column colour: what the water itself sends up, deeper and bluer off the reef
    const reefDepthHere = texture(reefMap, mapUV(P.xz)).a.mul(30);
    // Inside the island circle only the island's deep water (heightmap depth >= ISLAND_SHALLOW_DEPTH) reaches
    // here, and it keeps its real heightmap depth instead of reefMap (whose far field is shallow reef sand).
    // Inside the circle the island's shallow band ends at 14 m; go straight to full deep there (no 14-19 m tint mix).
    const islandDeepDepth = islandDepth ? max(islandDepth, float(19)) : null;
    const depthHere = islandDeepDepth ? select(inIslandCircle, islandDeepDepth, reefDepthHere) : reefDepthHere;
    const lagoon = mix(color('#35d6d2'), color('#13a8c9'), smoothstep(2.5, 7, depthHere));
    const patches = texture(reefMap, mapUV(P.xz)).rgb;
    const reefShade = smoothstep(0.62, 0.3, dot(patches, vec3(0.33))).mul(smoothstep(9, 6, depthHere));
    const tinted = mix(lagoon, color('#157f86'), reefShade.mul(0.75));
    // past the reef flat the floor falls away and the sea turns navy
    const offshore = max(smoothstep(8, 19, depthHere), smoothstep(110, 330, dist));
    const body = mix(tinted, color('#06439b'), offshore).mul(day);
    const clear = exp(through.mul(-0.07));
    const refracted = mix(body, seen, clear.mul(float(1).sub(smoothstep(9, 18, depthHere))).mul(float(1).sub(smoothstep(25, 90, dist))));

    const H = normalize(uniforms.sunDir.add(V));
    const sparkle = pow(max(dot(nUp, H), 0), 900).mul(60).add(pow(max(dot(nUp, H), 0), 120).mul(0.5));
    const over = mix(refracted, reflected, F).add(uniforms.sunDisc.mul(sparkle));
    const aerial = float(1).sub(exp(dist.mul(-0.00048)));
    const fromAboveBase = mix(over, color('#b9d6ee').mul(day), aerial);

    // ---- Stern wake of the yacht ----
    // A central turbulent trail and the two arms of the Kelvin V, in boat coordinates.
    // The foam pattern is sampled in world space (so the water stands still and the
    // boat runs past it) with a slow drift to make it churn.
    const wRel = P.xz.sub(wakePos);
    const wAft = wRel.x.mul(wakeDir.x).add(wRel.y.mul(wakeDir.y)).negate();
    const wLat = wRel.x.mul(wakeDir.y).sub(wRel.y.mul(wakeDir.x));
    const aft = wAft.max(0.0);
    const latAbs = wLat.abs();
    const trailW = float(1.5).add(aft.mul(0.055));
    const trailT = latAbs.div(trailW);
    const trail = exp(trailT.mul(trailT).negate()).mul(exp(aft.mul(-0.028)));
    const armDist = latAbs.sub(aft.mul(0.34));
    const armW = float(0.65).add(aft.mul(0.032));
    const armT = armDist.div(armW);
    const armFoam = exp(armT.mul(armT).negate()).mul(exp(aft.mul(-0.020))).mul(smoothstep(2.0, 9.0, aft));
    const behind = smoothstep(-2.0, 5.0, wAft).mul(smoothstep(75.0, 38.0, aft));
    const wn1 = texture(detailTexture(), P.xz.mul(0.55).add(vec2(uniforms.time.mul(0.03), uniforms.time.mul(-0.02)))).g;
    const wn2 = texture(detailTexture(), P.xz.mul(1.25).add(vec2(0.31, 0.7))).r;
    const foamTex = smoothstep(0.24, 0.86, wn1.mul(0.55).add(wn2.mul(0.45)));
    const wakeFoam = trail.mul(1.35).add(armFoam.mul(0.85)).mul(foamTex).mul(behind).clamp(0, 1);
    // ---- whitecaps in a squall: breaking crests near the camera
    const capA = texture(detailTexture(), P.xz.mul(0.34).add(vec2(uniforms.time.mul(0.018), uniforms.time.mul(-0.012)))).g;
    const capB = texture(detailTexture(), P.xz.mul(0.91).add(vec2(0.3, 0.7))).r;
    const capMask = smoothstep(0.62, 0.86, capA.mul(0.55).add(capB.mul(0.45)));
    const caps = capMask.mul(smoothstep(0.35, 0.9, storm)).mul(float(1).sub(smoothstep(70, 320, dist))).mul(0.6);
    const foam = max(wakeFoam.mul(0.86), caps);
    const fromAbove = mix(fromAboveBase, color('#eef8f5').mul(day), foam);

    return vec4(select(below, fromBelow, fromAbove), 1);
  })();

  const make = (bothSides) => {
    const m = new THREE.MeshBasicNodeMaterial();
    m.side = THREE.DoubleSide;
    m.transparent = bothSides; // drawn after the reef so it can look through itself
    m.depthWrite = true;
    m.fog = false;
    m.positionNode = displaced;
    m.colorNode = surfaceColor(bothSides);
    return m;
  };
  const full = make(true), deep = make(false);

  const mesh = new THREE.Mesh(polarGrid(), full);
  mesh.name = 'surface';
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;

  return {
    mesh,
    reefMap,
    materials: [full, deep],
    update(dt, time, camera) {
      offset.value.set(camera.position.x, camera.position.z);
      mesh.position.set(camera.position.x, 0, camera.position.z);
      // swap well below any wave trough, so the two never disagree on screen
      mesh.material = camera.position.y < -0.9 ? deep : full;
    },
  };
}
