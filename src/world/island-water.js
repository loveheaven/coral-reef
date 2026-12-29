// The sea around the ported island, drawn with the island's own surf model (island/water/surf.ts): sets that shoal
// and break off the beach, a bore running up the beach face, the swash sheet climbing and draining, foam as a lace
// of bubbles, and the lagoon's turquoise-to-navy body over the sand, absorbed along the refracted view path exactly
// as island/water/Ocean.ts does it.
//
// The reef's own surface gives up this disc (surface.js): its camera-centred polar grid is many metres per quad out
// there, and its flat open-water colour is not the island's.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, cameraFar, cameraNear, cameraPosition, clamp, color, Discard, dot, exp, float, length, max, min, mix,
  normalize, perspectiveDepthToViewZ, positionLocal, positionView, positionWorld, pow, reflect, screenUV, select,
  smoothstep, sqrt, texture, vec2, vec3, vec4, viewportDepthTexture, viewportSharedTexture,
} from 'three/tsl';
import { coastAt, waves, swash, laceMask, bubbleMask } from '../island/water/surf.ts';
import { heightLookup } from '../island/world/Terrain.ts';
import { ISLAND_PLACEMENT } from '../island/world/placement.ts';
import { oceanU } from '../island/water/Ocean.ts';
import { uniforms } from '../render/optics.js';
import { makeRippleTexture } from '../render/textures.js';
import { skyColor } from './sky.js';
import { waveHeightNode } from './waves.js';
import { ISLAND_WATER_INNER, ISLAND_WATER_RADIUS, ISLAND_SHALLOW_DEPTH } from './island-approach.js';

/**
 * Ring radii in island-local metres. The rings crowd across the shoreline band (~700-960 m out), so the breakers
 * and the swash sheet keep their shape; the inner rings only exist to be discarded over dry land.
 */
function ringRadii(low) {
  const radii = [];
  const push = (from, to, step) => { for (let r = from; r < to; r += step) radii.push(r); };
  push(ISLAND_WATER_INNER, 700, low ? 22 : 10);
  const denseEnd = Math.min(960, ISLAND_WATER_RADIUS);
  push(700, denseEnd, low ? 7 : 3.5);
  push(denseEnd, ISLAND_WATER_RADIUS, low ? 16 : 10);
  radii.push(ISLAND_WATER_RADIUS);
  return radii;
}

function ringGrid(low) {
  const radii = ringRadii(low);
  const angular = low ? 512 : 1024;
  const position = new Float32Array(radii.length * angular * 3);
  const index = [];
  radii.forEach((radius, r) => {
    for (let s = 0; s < angular; s++) {
      const a = (s / angular) * Math.PI * 2;
      position.set([Math.cos(a) * radius, 0, Math.sin(a) * radius], (r * angular + s) * 3);
    }
  });
  for (let r = 0; r < radii.length - 1; r++) {
    for (let s = 0; s < angular; s++) {
      const a = r * angular + s, b = r * angular + ((s + 1) % angular);
      const c = a + angular, d = b + angular;
      index.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

/** diagnostics: 1 foam cover, 2 distance offshore over 100 m, 3 water column over 30 m */
export const islandWaterDebug = uniform(0);

export function createIslandWater({ hf, lowQuality = false }) {
  const heightAt = heightLookup(hf);
  const storm = oceanU.storm;
  const rain = oceanU.rain;
  const day = uniforms.waterDay;
  const sunDir = uniforms.sunDir;
  const ripples = makeRippleTexture(512);

  // ---- vertex: the island's swell, surf and swash sheet
  const positionNode = Fn(() => {
    const xz = positionLocal.xz;
    const ground = heightAt(xz);
    const c = coastAt(hf, xz);
    const w = waves(c);
    const sw = swash(c, w);
    const depth = max(ground.negate(), 0);
    // the island's own damping (Ocean.ts): calmer in the lagoons, nothing over the sand
    const damp = smoothstep(0, 5, depth).mul(storm.mul(0.4).add(1)).mul(float(1).sub(c.shelter.mul(0.85)));
    const worldXZ = vec2(ISLAND_PLACEMENT.x, ISLAND_PLACEMENT.z).sub(xz);
    // the swell fades out at the ring's edge, where the reef's own flat surface takes over
    const edge = float(1).sub(smoothstep(ISLAND_WATER_RADIUS - 170, ISLAND_WATER_RADIUS - 20, length(xz)));
    const swell = waveHeightNode(worldXZ, uniforms.time).mul(0.55).mul(damp).mul(edge);
    const seaY = swell.add(w.eta);
    // up a beach face the sheet takes over from the sea; only on low, gentle shores, never up a rock face
    const faceW = smoothstep(-2.5, 0.5, c.s).mul(smoothstep(1.6, 0.9, ground)).mul(smoothstep(0.05, 0.3, c.wb.add(c.wr.mul(0.45)).mul(float(1).sub(c.wc))));
    const y = max(seaY, mix(seaY, ground.add(sw.sheet), faceW));
    return vec3(xz.x, y, xz.y);
  })();

  // ---- fragment: the island's water optics
  const colorNode = Fn(() => {
    const xz = positionLocal.xz;
    const ground = heightAt(xz);
    // the island's own surface draws only its shallow band inside the 950 m circle; deeper water is drawn by
    // the island Ocean shader (all deep water, inside and outside the circle).
    Discard(ground.lessThanEqual(-ISLAND_SHALLOW_DEPTH));
    Discard(length(xz).greaterThan(ISLAND_WATER_RADIUS));
    const c = coastAt(hf, xz);
    const w = waves(c);
    const sw = swash(c, w);
    const onSheet = smoothstep(-1.5, 0.5, c.s).mul(smoothstep(0.0, 0.01, sw.sheet));
    // dry sand carries no water: the ring runs inland behind the beach
    Discard(ground.greaterThan(0.35).and(onSheet.lessThan(0.008)));

    const P = positionWorld;
    const viewVec = cameraPosition.sub(P);
    const camDist = max(length(viewVec), 1e-4);
    const V = viewVec.div(camDist);
    const column = max(P.y.sub(ground), 0);

    // ---- normal: the surf's slope toward land, the swash sheet lying on the sand, the bed's own slope
    const gx = heightAt(xz.add(vec2(0.5, 0))).sub(ground).div(0.5);
    const gz = heightAt(xz.add(vec2(0, 0.5))).sub(ground).div(0.5);
    const breaker = exp(w.age.div(-3)).mul(w.broken).mul(float(1).sub(smoothstep(25, 75, camDist)));
    const chop = vec2(breaker.mul(0.05), breaker.mul(-0.04));
    // wind ripples on the open water (not on the swash sheet), fading with distance like the reef's own surface
    const layer = (scale, vx, vy, strength) => texture(ripples, xz.div(scale).add(vec2(uniforms.time.mul(vx), uniforms.time.mul(vy)))).rg.mul(2).sub(1).mul(strength);
    const wind = layer(9.5, 0.011, 0.007, 0.16)
      .add(layer(3.7, -0.019, 0.016, 0.13))
      .add(layer(1.25, 0.043, -0.028, 0.09))
      .mul(smoothstep(0.6, 5, column))
      .mul(float(1).sub(onSheet.mul(0.8)))
      .mul(float(1).sub(smoothstep(45, 140, camDist).mul(0.75)));
    const slope = mix(c.nrm.mul(w.slope).add(chop), vec2(gx, gz).mul(0.85), onSheet).add(wind);
    const N0 = normalize(vec3(slope.x.negate(), 1, slope.y.negate()));
    const NdotV = clamp(dot(N0, V), 0.001, 1);

    // ---- foam: the breaker's roller and its ageing residue, the swash lip and sheet
    const drift = float(1).sub(exp(w.age.div(-1.3))).mul(1.4);
    const surfFoam = laceMask(w.foam, xz, w.n, c.nrm, drift);
    const lip = bubbleMask(sw.lip, xz);
    const sheetFoam = laceMask(sw.sheetFoam, xz, w.n0, c.nrm, float(1.6), sw.back).mul(onSheet);
    const foam = max(max(surfFoam, lip), sheetFoam).clamp(0, 1);

    // ---- refraction: the sand along the refracted ray, absorbed over the in-water path
    const cosT = sqrt(max(float(1).sub(float(1).sub(NdotV.mul(NdotV)).div(1.777)), 0.05));
    const lightY = max(normalize(sunDir).y, 0.05);
    const cosS = sqrt(max(float(1).sub(float(1).sub(lightY.mul(lightY)).div(1.777)), 0.05));
    const path = column.div(cosT).add(column.div(cosS)).min(200);
    const viewZ = positionView.z.negate();
    const offs = N0.xz.mul(0.03).mul(clamp(column.mul(0.6), 0, 1)).div(max(viewZ.mul(0.03), 1));
    const uvR0 = screenUV.add(offs);
    // a refracted sample in front of the water is invalid: fall back to the straight one
    const uvR = select(perspectiveDepthToViewZ(viewportDepthTexture(uvR0).x, cameraNear, cameraFar).lessThan(viewZ), screenUV, uvR0);
    const behind = viewportSharedTexture(uvR).rgb;
    // sand stirred up in the surf zone and by rain
    const turbid = w.broken.mul(exp(w.age.div(-4))).mul(smoothstep(1.6, 0.2, column)).mul(0.6).add(rain.mul(0.3));
    const sigma = vec3(0.4, 0.068, 0.034).mul(turbid.mul(1.5).add(1));
    const trans = exp(sigma.negate().mul(path));
    const aer = w.aerated.mul(float(1).sub(foam)).mul(smoothstep(0.02, 0.25, column));
    const bed = mix(behind.mul(trans), behind.mul(trans).mul(vec3(0.85, 0.82, 0.66)), turbid.mul(0.5)).mul(float(1).sub(aer.mul(0.55)));

    // ---- light scattered by the water itself: turquoise over the lagoon silt, navy past the drop-off
    const lagoon = smoothstep(14, 4, column);
    // deep water scatters the same brighter blue as the coral reef's deep sea (#06439b in linear) instead of the
    // old dark navy, so the shallow band's outer edge meets surface.js deep water without a dark band
    const deep = mix(mix(vec3(0.0018, 0.0561, 0.3278), vec3(0.008, 0.075, 0.085), lagoon), vec3(0.011, 0.017, 0.014), storm.mul(0.85));
    const inscat = deep.mul(float(1).sub(exp(path.mul(mix(-0.12, -0.3, lagoon))))).mul(day);
    const body = mix(bed.add(inscat), vec3(0.22, 0.33, 0.32).mul(day), aer.mul(0.55));

    // ---- sky reflection at Fresnel incidence, sun glitter on the facets
    const refl = reflect(V.negate(), N0);
    const sky = skyColor(normalize(vec3(refl.x, refl.y.abs(), refl.z)));
    const F = min(float(0.02).add(pow(float(1).sub(NdotV), 5).mul(0.98)), 0.82);
    const H = normalize(sunDir.add(V));
    const sparkle = pow(max(dot(N0, H), 0), 700).mul(24).mul(float(1).sub(foam));
    const foamCol = vec3(0.86, 0.88, 0.88).mul(day);
    let outCol = mix(body, sky, F).add(uniforms.sunDisc.mul(sparkle));
    outCol = mix(outCol, foamCol, foam);
    // Converge to the reef's own deep-sea shading (surface.js fromAboveBase) before the shallow band ends,
    // so the handoff to surface.js has no visible seam.
    const rough = smoothstep(18, 320, camDist);
    const Fr = min(float(0.02).add(pow(float(1).sub(NdotV), 5).mul(0.98)), mix(float(1), float(0.42), rough));
    const skyR = skyColor(normalize(vec3(refl.x, refl.y.abs().add(rough.mul(0.16)), refl.z)));
    const sparkR = pow(max(dot(N0, H), 0), 900).mul(60).add(pow(max(dot(N0, H), 0), 120).mul(0.5));
    const reefOver = mix(color('#06439b').mul(day), skyR, Fr).add(uniforms.sunDisc.mul(sparkR));
    const aerial = float(1).sub(exp(camDist.mul(-0.00048)));
    const reefDeep = mix(reefOver, color('#b9d6ee').mul(day), aerial);
    // Converge to reefDeep only in the outer 50 m ring (900-948 m) so the island-water edge matches
    // surface.js deep water across the 950 m ownership boundary.
    const radialMix = smoothstep(ISLAND_WATER_RADIUS - 50, ISLAND_WATER_RADIUS - 2, length(xz));
    outCol = mix(outCol, reefDeep, radialMix);
    const dbg = select(islandWaterDebug.equal(2), vec3(c.d.div(100)), select(islandWaterDebug.equal(3), vec3(column.div(30)), vec3(foam)));
    outCol = mix(outCol, dbg, select(islandWaterDebug.greaterThan(0.5), float(1), float(0)));
    return vec4(outCol, 1);
  })();

  const material = new THREE.MeshBasicNodeMaterial();
  material.side = THREE.DoubleSide;
  material.transparent = false;
  material.depthWrite = true;
  material.fog = false;
  material.positionNode = positionNode;
  material.colorNode = colorNode;

  const mesh = new THREE.Mesh(ringGrid(lowQuality), material);
  mesh.name = 'island-water';
  mesh.position.set(ISLAND_PLACEMENT.x, 0, ISLAND_PLACEMENT.z);
  mesh.rotation.y = Math.PI;
  mesh.renderOrder = 6;
  mesh.frustumCulled = false;

  return { mesh, material, debug: islandWaterDebug };
}
