// What you see when you surface: a low island with a white beach and a dark band of palms, water villas
// on stilts along a jetty, a dhoni riding at anchor and terns overhead.
import * as THREE from 'three/webgpu';
import { VIEW_ANGULAR } from '../core/visibility.js';
import {
  Fn, vec2, vec3, color, attribute, uv, fract, positionWorld, positionLocal, mix, smoothstep, sin, cos, texture, uniform, float, abs,
} from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Mesher } from './mesher.js';
import { insectLibrary as animalLibrary } from '../vendor/animajs/catalog.js';
import { makeBird } from '../vendor/animajs/birds.js';
import { makeSurface } from '../vendor/animajs/frame.js';
import { rng, fbm2, smooth } from '../core/noise.js';
import { uniforms } from '../render/optics.js';
import { detailTexture } from '../render/surface-detail.js';
import { ISLAND } from './layout.js';

// Wave phase for the shoreline swash painted on the island sand, and its on/off switch.
const swashTime = uniform(0);
const swashOn = uniform(1);
export function setSwashEnabled(on) { swashOn.value = on ? 1 : 0; }
import { waveHeight } from './waves.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** Far islets that give the horizon something in every direction. */
const ISLETS = [
  { x: -270, z: -190, r: 34, seed: 9 },
  { x: -150, z: 260, r: 46, seed: 23 },
  // (the islet at 285, 120 is replaced by the island-project island, see world/project-island.js)
];

function coastline(a, isle = ISLAND) {
  return isle.r * (1 + fbm2(Math.cos(a) * 1.7 + 5 + (isle.seed ?? 0), Math.sin(a) * 1.7, 3) * 0.42);
}

/** Distance from the island's centre to its waterline along angle a (radians). */
export function islandShore(angle, isle = ISLAND) {
  return coastline(angle, isle);
}

/** Ground height of the island at distance d from its centre, along angle a. */
function ground(d, a, isle = ISLAND) {
  const edge = coastline(a, isle);
  const t = (edge - d) / edge; // 0 at the waterline, 1 in the middle
  if (t < 0) return t * 14;
  // Sample the detail noise in island-local cartesian coordinates, not polar (d, a):
  // fbm2(d * 0.07, a * 6) is not 2*pi-periodic in a, so the a=0 / a=2*pi seam (and the
  // d=0 centre where all angles meet) used to tear into a visible crack once the shrubs were gone.
  const lx = Math.cos(a) * d, lz = Math.sin(a) * d;
  return Math.min(1.9, t * 14) + smooth(0.15, 0.6, t) * fbm2(lx * 0.07, lz * 0.07, 3) * 1.2;
}

export function islandGroundAt(x, z, isle = ISLAND) {
  const dx = x - isle.x, dz = z - isle.z;
  return ground(Math.hypot(dx, dz), Math.atan2(dz, dx), isle);
}

/** True on the coral island's sandy beach (outer 13.5% of the coast radius, matching the terrain shader's sand/soil mix). */
export function islandSandAt(x, z, isle = ISLAND) {
  const dx = x - isle.x, dz = z - isle.z;
  const d = Math.hypot(dx, dz);
  const edge = coastline(Math.atan2(dz, dx), isle);
  const t = (edge - d) / edge;
  return t > 0 && t < 0.135;
}

/** Where the two blue sun loungers stand on the reef-facing beach. */
export function beachLoungerSpot() {
  const a = Math.atan2(-14 - ISLAND.z, -6 - ISLAND.x) + 0.16;
  const d = coastline(a, ISLAND) - 2.4;
  return { x: ISLAND.x + Math.cos(a) * d, z: ISLAND.z + Math.sin(a) * d, a };
}

function islandPalmSpot(angle, inner) {
  const d = coastline(angle, ISLAND) * inner;
  return { x: ISLAND.x + Math.cos(angle) * d, z: ISLAND.z + Math.sin(angle) * d, y: ground(d, angle, ISLAND) };
}

/** Four imported HD date palms: two fairly straight, two leaning, near the beach and the villas. */
export const IMPORTED_PALM_SPOTS = (() => {
  const reef = Math.atan2(-14 - ISLAND.z, -6 - ISLAND.x) + 0.16;
  const jetty = Math.atan2(ISLAND.r * 0.78, ISLAND.r * 0.4);
  return [
    { ...islandPalmSpot(reef + 0.46, 0.80), yaw: 0.4, lean: 0.2, height: 8.0 },
    { ...islandPalmSpot(reef - 0.38, 0.86), yaw: 1.3, lean: 0.04, height: 7.2 },
    { ...islandPalmSpot(jetty + 0.22, 0.80), yaw: 2.2, lean: 0.24, height: 8.6 },
    { ...islandPalmSpot(jetty - 0.28, 0.86), yaw: 0.2, lean: 0.05, height: 7.4 },
  ];
})();

function islandGround(isle = ISLAND) {
  const rings = 56, segments = 160;
  const position = [], index = [], inland = [], shore = [];
  for (let j = 0; j <= rings; j++) {
    const k = j / rings;
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const edge = coastline(a, isle);
      const d = edge * 1.12 * k;
      position.push(isle.x + Math.cos(a) * d, ground(d, a, isle), isle.z + Math.sin(a) * d);
      inland.push(1 - d / edge);
      shore.push(d - edge); // metres seaward of the waterline (negative inland)
    }
  }
  const w = segments + 1;
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * w + i, b = a + 1, c = a + w, e = c + 1;
      index.push(a, b, c, b, e, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aInland', new THREE.Float32BufferAttribute(inland, 1));
  g.setAttribute('aShore', new THREE.Float32BufferAttribute(shore, 1));
  g.setIndex(index);
  g.computeVertexNormals();
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, side: THREE.DoubleSide });
  m.colorNode = Fn(() => {
    const wp = positionWorld;
    const det = detailTexture();
    const grain = texture(det, wp.xz.mul(0.35)).a;
    const patch = texture(det, wp.xz.mul(0.06)).b;
    const sand = mix(color('#e9ddbd'), color('#fbf3dc'), patch).mul(grain.mul(0.14).add(0.93));
    const wet = mix(color('#c8b48c'), sand, smoothstep(0.05, 0.55, wp.y));
    const soil = mix(color('#3e5a26'), color('#6d7a35'), patch);
    const dry = mix(wet, soil, smoothstep(0.13, 0.2, attribute('aInland', 'float').add(patch.sub(0.5).mul(0.1))));

    // ---- shoreline swash and retreat (after glsl-studies liquids/08) ----
    // metres inland from the waterline (negative out at sea)
    const inland = attribute('aShore', 'float').negate();
    const fine = texture(det, wp.xz.mul(0.9)).a;
    const bubble = texture(det, wp.xz.mul(2.8)).b;
    const streak = texture(det, wp.xz.mul(0.23)).b;
    const phase = swashTime.mul(1.12).add(patch.mul(1.6)).add(wp.x.mul(0.045)).add(wp.z.mul(0.03));
    const run = float(2.05).add(sin(phase).mul(1.05)).add(sin(phase.mul(2.0)).mul(0.18));
    const edgeWobble = fine.sub(0.5).mul(0.38).add(streak.sub(0.5)).mul(0.5);
    const u = inland.add(edgeWobble);
    const sheet = smoothstep(run.add(0.1), run.sub(0.32), u);
    const lip = smoothstep(0.42, 0.0, abs(u.sub(run)));
    const bubbleMask = smoothstep(0.32, 0.82, bubble.mul(0.55).add(fine.mul(0.45)));
    const foam = lip.mul(bubbleMask.mul(0.75).add(0.25));
    // Only paint on the beach: the underwater skirt (u < 0) keeps its plain sand
    // so the shallow ring around the island still reads like the rest of the sea floor.
    const beachMask = smoothstep(-0.45, 0.25, u);
    const wetness = float(1.0).sub(smoothstep(0.0, 5.2, u.max(0.0))).mul(beachMask).mul(swashOn);
    const darkSand = mix(dry, dry.mul(0.58), wetness);
    const sheetOn = sheet.mul(beachMask).mul(swashOn);
    // the advancing sheet is clear water: wet sand stays visible underneath, with a pale cool sheen
    // (specular glint comes from roughnessNode) instead of a solid teal film
    const film = mix(darkSand.mul(0.94), color('#e2eff2'), float(0.22));
    const flooded = mix(darkSand, film, sheetOn);
    const relic = smoothstep(0.55, 0.85, bubble).mul(lip).mul(cos(phase).negate().clamp(0, 1).mul(0.55).add(0.15)).mul(beachMask).mul(swashOn);
    const foamOn = foam.mul(beachMask).mul(swashOn);
    return mix(flooded, color('#f6f8f4'), foamOn.add(relic).min(1.0));
  })();
  // wet sand and the flooding swash sheet are glossy: lower roughness gives the clear film its water glint
  m.roughnessNode = Fn(() => {
    const wp = positionWorld;
    const det = detailTexture();
    const patch = texture(det, wp.xz.mul(0.06)).b;
    const inland = attribute('aShore', 'float').negate();
    const fine = texture(det, wp.xz.mul(0.9)).a;
    const streak = texture(det, wp.xz.mul(0.23)).b;
    const phase = swashTime.mul(1.12).add(patch.mul(1.6)).add(wp.x.mul(0.045)).add(wp.z.mul(0.03));
    const u = inland.add(fine.sub(0.5).mul(0.38).add(streak.sub(0.5)).mul(0.5));
    const beachMask = smoothstep(-0.45, 0.25, u);
    const wetness = float(1.0).sub(smoothstep(0.0, 5.2, u.max(0.0))).mul(beachMask).mul(swashOn);
    return mix(float(0.95), float(0.24), wetness.mul(0.85));
  })();
  return new THREE.Mesh(g, m);
}

/** A coconut palm: leaning ringed trunk and a crown of arching, slit fronds. */
function palmGeometry(seed) {
  const r = rng(seed);
  const trunk = new Mesher();
  const H = r.range(6.5, 9.5);
  const lean = r.range(0.5, 2.2), la = r() * Math.PI * 2;
  const pts = [];
  for (let i = 0; i <= 7; i++) {
    const t = i / 7;
    pts.push(V(Math.cos(la) * lean * t * t, H * t, Math.sin(la) * lean * t * t));
  }
  trunk.tube(pts, (i, t) => (0.2 - t * 0.09) * (1 + (i % 2) * 0.08), 6, (t) => [0, 0.6 + t * 0.4], { cap: false });
  const crown = pts[pts.length - 1];
  const leaves = new Mesher();
  const fronds = 13;
  for (let f = 0; f < fronds; f++) {
    const a = (f / fronds) * Math.PI * 2 + r.range(-0.25, 0.25);
    const rise = r.range(-0.15, 1.0);
    const len = r.range(2.8, 3.9);
    const out = V(Math.cos(a), 0, Math.sin(a));
    const side = V(-out.z, 0, out.x);
    const at = (t) => crown.clone().addScaledVector(out, len * t * (1 - t * 0.12)).add(V(0, len * (rise * t * 0.75 - t * t * 0.78), 0));
    const n = 16;
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 0.8) / n;
      const p0 = at(t0), p1 = at(t1);
      const w = len * 0.22 * Math.sin(Math.min(1, t0 * 1.1 + 0.08) * Math.PI) + 0.1;
      for (const s of [-1, 1]) {
        const tipPoint = at(Math.min(1.08, t0 + 0.16)).addScaledVector(side, s * w).add(V(0, -w * 0.38, 0));
        const shade = [t0, 0.65 + r() * 0.35];
        if (s > 0) leaves.triangle(p0, tipPoint, p1, shade, [1, shade[1]], shade);
        else leaves.triangle(p0, p1, tipPoint, shade, shade, [1, shade[1]]);
      }
    }
  }
  return { trunk: trunk.build(), leaves: leaves.build() };
}

let plantKit = null;
function plants() {
  if (plantKit) return plantKit;
  const wp = positionWorld;
  const leafMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.75, side: THREE.DoubleSide });
  const shade = attribute('aShade', 'vec2');
  leafMat.colorNode = mix(color('#24501c'), color('#7fa238'), shade.x.mul(0.5).add(texture(detailTexture(), wp.xz.mul(0.11)).b.mul(0.5))).mul(shade.y);
  leafMat.emissiveNode = color('#2c4a12').mul(0.12);
  leafMat.positionNode = Fn(() => {
    const t = uniforms.time;
    const sway = sin(t.mul(1.3).add(positionLocal.x.mul(0.31)).add(positionLocal.z.mul(0.23)));
    const flutter = sin(t.mul(3.7).add(positionLocal.x.mul(2.1)));
    return positionLocal.add(vec3(sway.mul(0.14), flutter.mul(0.05), sway.mul(0.09)).mul(shade.x));
  })();
  const trunkMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 });
  trunkMat.colorNode = mix(color('#6d5a44'), color('#a08c6c'), shade.y);

  plantKit = {
    leafMat, trunkMat,
    palms: [palmGeometry(1), palmGeometry(2), palmGeometry(3)],
  };
  return plantKit;
}

function vegetation(isle = ISLAND, { palmCount = 120 } = {}) {
  const group = new THREE.Group();
  const r = rng(2024 + (isle.seed ?? 0));
  const { leafMat, trunkMat, palms } = plants();
  const spot = (minIn, maxIn) => {
    const a = r() * Math.PI * 2;
    const edge = coastline(a, isle);
    const d = edge * (1 - (minIn + (maxIn - minIn) * Math.sqrt(r())));
    return [isle.x + Math.cos(a) * d, ground(d, a, isle), isle.z + Math.sin(a) * d, a];
  };
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();

  for (const [v, p] of palms.entries()) {
    const n = palmCount;
    const trunk = new THREE.InstancedMesh(p.trunk, trunkMat, n);
    const leaves = new THREE.InstancedMesh(p.leaves, leafMat, n);
    for (let i = 0; i < n; i++) {
      const edge = i < n * 0.28;
      const [x, y, z] = spot(edge ? 0.12 : 0.18, edge ? 0.2 : 0.95);
      q.setFromEuler(e.set(0, r() * 7, 0));
      const s = r.range(0.65, 1.25);
      m.compose(V(x, y - 0.2, z), q, V(s, s * r.range(0.9, 1.2), s));
      // clear a few of the procedural palms where the imported GLB palms stand
      if (IMPORTED_PALM_SPOTS.some((p) => (x - p.x) ** 2 + (z - p.z) ** 2 < 5.5 * 5.5)) m.makeScale(0, 0, 0);
      trunk.setMatrixAt(i, m);
      leaves.setMatrixAt(i, m);
    }
    trunk.name = `palm-trunks-${v}`;
    group.add(trunk, leaves);
  }
  return group;
}

/** A hip roof: broad eaves, short ridge, a gentle sag, and a ragged fringe of thatch hanging off the edge. */
function roofGeometry(hx, hz, ridge, rise, seed) {
  const r = rng(seed);
  const position = [], uvs = [], index = [];
  const sides = [
    [[-1, 1], [1, 1]], [[1, 1], [1, -1]], [[1, -1], [-1, -1]], [[-1, -1], [-1, 1]],
  ];
  const rows = 6, cols = 12;
  const at = (sx, sz, t) => [sx * (hx + (ridge - hx) * t), rise * Math.pow(t, 1.18), sz * (hz + (0.02 - hz) * t)];
  const push = (p, u, v) => { position.push(...p); uvs.push(u, v); return position.length / 3 - 1; };
  for (const [[ax, az], [bx, bz]] of sides) {
    const base = position.length / 3;
    const width = Math.hypot((bx - ax) * hx, (bz - az) * hz);
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const p0 = at(ax, az, t), p1 = at(bx, bz, t);
      for (let i = 0; i <= cols; i++) {
        const k = i / cols;
        push([p0[0] + (p1[0] - p0[0]) * k, p0[1] + (p1[1] - p0[1]) * k, p0[2] + (p1[2] - p0[2]) * k], k * width, t * 3);
      }
    }
    const w = cols + 1;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const q = base + j * w + i;
      index.push(q, q + 1, q + w, q + 1, q + w + 1, q + w);
    }
    // fringe
    const n = Math.round(width * 7);
    const e0 = at(ax, az, 0), e1 = at(bx, bz, 0);
    const lerp = (k, drop) => [e0[0] + (e1[0] - e0[0]) * k, -drop, e0[2] + (e1[2] - e0[2]) * k];
    for (let i = 0; i < n; i++) {
      const k0 = i / n, k1 = (i + 1) / n;
      const q0 = push(lerp(k0, 0), k0 * width, 0.1), q1 = push(lerp(k1, 0), k1 * width, 0.1);
      const q2 = push(lerp((k0 + k1) / 2, 0.14 + r() * 0.24), ((k0 + k1) / 2) * width, -0.2);
      index.push(q0, q2, q1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** Join indexed position/normal/uv geometries. (Three's helper imports a second copy of the library.) */
function mergeGeometries(list) {
  const names = ['position', 'normal', 'uv'];
  const parts = { position: [], normal: [], uv: [] };
  const index = [];
  let base = 0;
  for (const g of list) {
    for (const name of names) for (const v of g.attributes[name].array) parts[name].push(v);
    for (const i of g.index.array) index.push(i + base);
    base += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  for (const name of names) out.setAttribute(name, new THREE.Float32BufferAttribute(parts[name], name === 'uv' ? 2 : 3));
  out.setIndex(index);
  return out;
}

/** Shared layout of the palm-shaped jetty and water villas, so collision and render geometry never drift apart. */
const VILLA_DECK_Y = 4.0;
const VILLA_DECK_LIFT = VILLA_DECK_Y - 1.23;

function villaLayout() {
  // Palm-island layout south of the coral island: a trunk from the beach, four pairs of backward-curving
  // (reverse-bow) fronds and a circular breakwater ring around them; villas line both sides of the trunk and
  // every frond.
  const start = V(ISLAND.x + 4, 0, ISLAND.z + 52);
  // Extend the straight trunk toward the breakwater ring (ring south edge at z = ISLAND.z + 203).
  const end = V(ISLAND.x + 8, 0, ISLAND.z + 194);
  const trunk = new THREE.LineCurve3(start, end);
  const planks = [], bridges = [], decks = [];
  const deckY = VILLA_DECK_Y;
  const bridgeY = deckY - 0.01;

  const addPath = (curve, n, halfW = 0.9, postEvery = 2, skipPost = null) => {
    for (let i = 0; i < n; i++) {
      const a = curve.getPoint(i / n), b = curve.getPoint((i + 1) / n);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const ry = Math.atan2(b.x - a.x, b.z - a.z);
      planks.push({ x: mid.x, z: mid.z, ry, halfW, halfL: a.distanceTo(b) * 0.54, y: deckY });
      if (i % postEvery === 0 && !(skipPost && skipPost(mid))) for (const s of [-0.75, 0.75]) {
        const px = mid.x + Math.cos(ry) * s, pz = mid.z - Math.sin(ry) * s;
        planks.push({ post: true, x: px, z: pz, ry, halfW: 0.085, halfL: 0.085, y: 0.65, deckY });
      }
    }
  };

  // The whole boardwalk is flat at deckY (no hump); keep the yacht channel (z ≈ -4.65..-1.57) free of piles.
  addPath(trunk, 60, 0.9, 2, (p) => p.z > -8.5 && p.z < 1.0);

  // A long sloping board from the inland sand up to the raised deck so the entrance stays walkable.
  const rampT = 0.02;
  const rampAt = trunk.getPoint(rampT);
  const tan0 = trunk.getTangent(rampT);
  const rampRy = Math.atan2(tan0.x, tan0.z);
  const rampLen = 18;
  const backX = rampAt.x - Math.sin(rampRy) * rampLen;
  const backZ = rampAt.z - Math.cos(rampRy) * rampLen;
  const startD = Math.hypot(backX - ISLAND.x, backZ - ISLAND.z);
  const startA = Math.atan2(backZ - ISLAND.z, backX - ISLAND.x);
  const startY = ground(startD, startA, ISLAND) + 0.06;
  const rampEndY = deckY;
  const s0 = Math.sin(rampRy), c0 = Math.cos(rampRy);
  const rampX = rampAt.x - s0 * rampLen * 0.5, rampZ = rampAt.z - c0 * rampLen * 0.5;
  planks.push({ ramp: true, x: rampX, z: rampZ, ry: rampRy,
    halfW: 0.9, halfL: rampLen * 0.5, y: rampEndY, startY });

  // Fronds are reverse-bow shaped: they leave the trunk outward-forward, then curl back toward the
  // mainland/trunk base (concave side toward the trunk base), like Palm Jumeirah's fronds.
  // Four rows per side spread along the straight trunk (roots near z = 11, 29, 47, 63; ~18 m gaps).
  const fronds = [
    { t: 0.5423, L: 36 },
    { t: 0.6690, L: 42 },
    { t: 0.7958, L: 44 },
    { t: 0.9085, L: 34 },
  ];
  fronds.forEach(({ t, L }) => {
    const p = trunk.getPoint(t), tan = trunk.getTangent(t).normalize();
    for (const side of [-1, 1]) {
      const nx = tan.z * side, nz = -tan.x * side;
      const ctrl = V(p.x + nx * L * 0.78 + tan.x * L * 0.10, 0, p.z + nz * L * 0.78 + tan.z * L * 0.10);
      const tip = V(p.x + nx * L * 0.68 + tan.x * L * -0.26, 0, p.z + nz * L * 0.68 + tan.z * L * -0.26);
      const frond = new THREE.QuadraticBezierCurve3(p, ctrl, tip);
      addPath(frond, Math.max(8, Math.round(L / 3)), 0.82, 2);
      for (const u of [0.35, 0.80]) {
        const hp = frond.getPointAt(u), ht = frond.getTangentAt(u).normalize();
        const hnx = ht.z, hnz = -ht.x;
        for (const hs of [-1, 1]) {
          const inner = side * hs < 0;
          // inner side has one villa at the tip so neighbouring fronds' villas never overlap
          if (inner && u !== 0.80) continue;
          const ry = Math.atan2(hnx * hs, hnz * hs);
          bridges.push({ x: hp.x + hnx * hs * 2.35, z: hp.z + hnz * hs * 2.35, ry, halfW: 0.55, halfL: 1.8, y: bridgeY });
          decks.push({ x: hp.x + hnx * hs * 5.6, z: hp.z + hnz * hs * 5.6, ry, size: 1 });
        }
      }
    }
  });

  // a pair of villas on each side of the trunk near the beach
  for (const t of [0.134, 0.218]) {
    const p = trunk.getPoint(t), tan = trunk.getTangent(t).normalize();
    const nx = tan.z, nz = -tan.x;
    for (const side of [-1, 1]) {
      const ry = Math.atan2(nx * side, nz * side);
      bridges.push({ x: p.x + nx * side * 2.35, z: p.z + nz * side * 2.35, ry, halfW: 0.55, halfL: 1.8, y: bridgeY });
      decks.push({ x: p.x + nx * side * 5.6, z: p.z + nz * side * 5.6, ry, size: 1 });
    }
  }
  // the larger pavilion at the head of the trunk
  {
    const p = trunk.getPoint(1), tan = trunk.getTangent(1).normalize();
    decks.push({ x: p.x, z: p.z, ry: Math.atan2(tan.x, tan.z), size: 1.65 });
  }
  // circular breakwater ring outside the fronds (boardwalk only), open on the mainland/trunk side
  const arcPts = [];
  const C = { x: ISLAND.x + 7, z: ISLAND.z + 153 };
  const R = 50;
  for (let i = 0; i <= 72; i++) {
    const th = (-60 + (300 * i) / 72) * Math.PI / 180;
    arcPts.push(V(C.x + Math.cos(th) * R, 0, C.z + Math.sin(th) * R));
  }
  addPath(new THREE.CatmullRomCurve3(arcPts), 90, 0.8, 3);

  return { curve: trunk, planks, bridges, decks };
}

let deckLayout = null;
/** Top height of a jetty plank, connecting bridge or villa deck at (x, z); -Infinity off the decks. */
export function islandDeckAt(x, z) {
  if (!deckLayout) deckLayout = villaLayout();
  // Bounding box of the whole jetty/villa complex (including the 1.65x end pavilion)
  if (x < 35 || x > 170 || z < -100 || z > 100) return -Infinity;
  const margin = 0.18; // lets the walker step cleanly across plank seams
  const inside = (p, dx, dz) => {
    const c = Math.cos(p.ry), s = Math.sin(p.ry);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    return Math.abs(lx) <= p.halfW + margin && Math.abs(lz) <= p.halfL + margin;
  };
  let top = -Infinity;
  for (const p of deckLayout.planks) {
    if (p.post || !inside(p, x - p.x, z - p.z)) continue;
    if (p.ramp) {
      // slope from the sand at t=0 up to the first plank, interpolated along the ramp
      const c = Math.cos(p.ry), s = Math.sin(p.ry);
      // the ramp is rotated around x to climb, so its forward axis projects by cos(rx)
      const rx = Math.atan2(p.y - p.startY, 2 * p.halfL);
      const along = ((x - p.x) * s + (z - p.z) * c) / Math.cos(rx);
      const u = THREE.MathUtils.clamp((along + p.halfL) / (2 * p.halfL), 0, 1);
      top = Math.max(top, THREE.MathUtils.lerp(p.startY, p.y, u));
    } else top = Math.max(top, p.y);
  }
  for (const b of deckLayout.bridges) {
    if (inside(b, x - b.x, z - b.z)) top = Math.max(top, b.y);
  }
  for (const d of deckLayout.decks) {
    const c = Math.cos(d.ry), s = Math.sin(d.ry);
    // the villa's deck slab sits 0.45 * size along the frame's local +z (the side direction)
    const cx = d.x + s * 0.45 * d.size, cz = d.z + c * 0.45 * d.size;
    const dx = x - cx, dz = z - cz;
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    if (Math.abs(lx) <= 2.9 * d.size + margin && Math.abs(lz) <= 3.15 * d.size + margin) {
      top = Math.max(top, 1.43 * d.size + VILLA_DECK_LIFT);
    }
  }
  return top;
}

/** Distance (m) from (x, z) to the nearest jetty plank, bridge or villa deck footprint; 0 inside one. */
export function villaFootprintDistance(x, z) {
  if (!deckLayout) deckLayout = villaLayout();
  if (x < 30 || x > 190 || z < -175 || z > 110) return Infinity;
  let best = Infinity;
  const rectDist = (cx, cz, ry, hx, hz) => {
    const c = Math.cos(ry), s = Math.sin(ry);
    const dx = x - cx, dz = z - cz;
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const ox = Math.max(Math.abs(lx) - hx, 0), oz = Math.max(Math.abs(lz) - hz, 0);
    return Math.hypot(ox, oz);
  };
  for (const p of deckLayout.planks) {
    if (p.post) continue;
    best = Math.min(best, rectDist(p.x, p.z, p.ry, p.halfW, p.halfL));
  }
  for (const b of deckLayout.bridges) best = Math.min(best, rectDist(b.x, b.z, b.ry, b.halfW, b.halfL));
  for (const d of deckLayout.decks) {
    const c = Math.cos(d.ry), s = Math.sin(d.ry);
    best = Math.min(best, rectDist(d.x + s * 0.45 * d.size, d.z + c * 0.45 * d.size, d.ry, 2.9 * d.size, 3.15 * d.size));
  }
  return best;
}

/** Water villas on a curving jetty, with one larger pavilion at the end. Merged into one mesh per material. */
function villas() {
  const grain = texture(detailTexture(), positionWorld.xz.mul(0.9).add(positionWorld.y.mul(0.6))).a;
  const mat = (hex, rough = 0.85, lift = 0.1) => {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: rough });
    m.colorNode = color(hex).mul(grain.mul(0.4).add(0.8));
    m.emissiveNode = color(hex).mul(lift);
    return m;
  };
  const thatch = new THREE.MeshStandardNodeMaterial({ roughness: 1, side: THREE.DoubleSide });
  const straw = texture(detailTexture(), uv().mul(vec2(2.4, 0.16))).a;
  const courses = fract(uv().y.mul(2.6).add(straw.mul(0.5)));
  const weather = texture(detailTexture(), uv().mul(vec2(0.09, 0.13))).b;
  thatch.colorNode = mix(color('#4c3222'), color('#a8805a'), smoothstep(0.25, 0.8, straw))
    .mul(courses.mul(0.34).add(0.78)).mul(weather.mul(0.5).add(0.74));
  thatch.emissiveNode = color('#3a2415').mul(0.12);
  const timber = mat('#b8916a', 0.8, 0.16);
  const deck = mat('#9c7a58');
  const post = mat('#5f4a38');
  const white = mat('#efe7d6', 0.7, 0.14);
  const glass = new THREE.MeshStandardNodeMaterial({ roughness: 0.06, metalness: 0.35 });
  glass.colorNode = color('#2b4c5c');
  glass.emissiveNode = color('#6fa8c8').mul(0.22);

  const bins = new Map();
  const frame = new THREE.Matrix4();
  const local = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const put = (material, geometry, x, y, z, { sx = 1, sy = 1, sz = 1, ry = 0, rx = 0 } = {}) => {
    local.compose(V(x, y, z), q.setFromEuler(e.set(rx, ry, 0)), V(sx, sy, sz));
    const g = geometry.clone().applyMatrix4(local).applyMatrix4(frame);
    if (!bins.has(material)) bins.set(material, []);
    bins.get(material).push(g);
  };
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const box = (material, x, y, z, sx, sy, sz, ry = 0, rx = 0) => put(material, cube, x, y, z, { sx, sy, sz, ry, rx });

  const { planks, bridges, decks } = villaLayout();
  const lift = VILLA_DECK_LIFT;
  for (const p of planks) {
    if (p.post) {
      const topY = (p.deckY ?? VILLA_DECK_Y) - 0.08;
      const bottomY = -1.55;
      box(post, p.x, (topY + bottomY) / 2, p.z, 0.17, topY - bottomY, 0.17, p.ry);
    } else if (p.ramp) {
      // sloping board between the beach and the first level plank
      const c = Math.cos(p.ry), s = Math.sin(p.ry);
      const length = p.halfL * 2;
      const rx = Math.atan2(p.y - p.startY, length);
      box(deck, p.x, (p.startY + p.y) / 2 - 0.08, p.z, 1.8, 0.16, Math.hypot(length, p.y - p.startY), p.ry, -rx);
    } else box(deck, p.x, VILLA_DECK_Y - 0.08, p.z, 1.8, 0.16, p.halfL * 2 / 1.08, p.ry);
  }

  const roof = roofGeometry(3.5, 3.4, 1.05, 2.5, 5);
  const villa = (at, ry, size = 1) => {
    frame.compose(at, new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), ry), V(size, size, size));
    const postTop = 1.3;
    const postBottom = (-2.2 - lift) / size;
    for (const x of [-2.5, 0, 2.5]) for (const z of [-2.2, 0.4, 3.1])
      box(post, x, (postTop + postBottom) / 2, z, 0.2, postTop - postBottom, 0.2);
    box(deck, 0, 1.34, 0.45, 5.8, 0.18, 6.3);
    box(white, 0, 1.2, 0.45, 5.86, 0.12, 6.36);
    box(timber, 0, 2.52, -0.75, 4.5, 2.2, 3.4);
    // sliding glass doors looking out to sea, with pale frames
    box(glass, 0, 2.4, 0.97, 3.5, 1.85, 0.05);
    for (const x of [-1.75, -0.875, 0, 0.875, 1.75]) box(white, x, 2.4, 1.0, 0.07, 1.95, 0.05);
    box(white, 0, 3.36, 1.0, 3.6, 0.1, 0.06);
    for (const side of [-1, 1]) {
      for (const z of [-1.6, -0.2]) {
        box(glass, side * 2.265, 2.55, z, 0.04, 1.0, 0.75);
        box(white, side * 2.28, 3.09, z, 0.04, 0.09, 0.9);
        box(white, side * 2.28, 2.01, z, 0.04, 0.09, 0.9);
      }
    }
    // veranda posts carry the deep eaves
    for (const x of [-2.7, -0.95, 0.95, 2.7]) box(post, x, 2.55, 2.95, 0.12, 2.3, 0.12);
    for (const x of [-2.7, 2.7]) for (const z of [0.6, -2.3]) box(post, x, 2.55, z, 0.12, 2.3, 0.12);
    box(post, 0, 3.66, 2.95, 5.6, 0.12, 0.14);
    put(thatch, roof, 0, 3.62, 0.05);
    box(post, 0, 6.12, 0.05, 2.3, 0.14, 0.16);
    // rail and a ladder down into the lagoon
    for (let x = -2.7; x <= 2.71; x += 0.45) if (Math.abs(x) > 0.5) box(post, x, 1.8, 3.5, 0.05, 0.75, 0.05);
    for (const x of [-1.65, 1.65]) box(deck, x, 2.18, 3.5, 2.2, 0.08, 0.1);
    const ladderTop = 1.3;
    const ladderBottom = (-1.5 - lift) / size;
    for (const x of [-0.32, 0.32]) box(post, x, (ladderTop + ladderBottom) / 2, 3.75, 0.06, ladderTop - ladderBottom, 0.06, 0, -0.18);
    for (let y = ladderBottom; y < 1.25; y += 0.27) box(deck, 0, y, 3.75 - (y - 0.55) * 0.18, 0.62, 0.05, 0.12);
  };

  frame.identity();
  for (const b of bridges) box(deck, b.x, b.y - 0.07, b.z, 1.1, 0.14, 3.6, b.ry);
  for (const d of decks) {
    const at = V(d.x, lift, d.z), ry = d.ry, size = d.size;
    villa(at, ry, size);
  }

  const group = new THREE.Group();
  group.name = 'villas';
  for (const [material, list] of bins) {
    const mesh = new THREE.Mesh(mergeGeometries(list), material);
    group.add(mesh);
    list.forEach((g) => g.dispose());
  }
  return group;
}

/** A small Maldivian dhoni: curved stem, white hull, blue stripe, a thatched shade. */
function dhoni() {
  const group = new THREE.Group();
  const hullGeo = (() => {
    const m = new THREE.BufferGeometry();
    const rows = 20, cols = 10;
    const position = [], index = [], band = [];
    for (let i = 0; i <= rows; i++) {
      const t = i / rows, x = -3 + t * 6;
      const beam = 0.95 * Math.pow(Math.sin(Math.min(0.97, t * 0.9 + 0.07) * Math.PI), 0.55);
      const sheer = 0.55 + 0.35 * Math.pow(Math.abs(t - 0.45) * 2, 3);
      for (let j = 0; j <= cols; j++) {
        const a = (j / cols) * Math.PI - Math.PI / 2;
        const z = Math.sin(a) * beam;
        const y = sheer - Math.cos(a) * (sheer + 0.32) * (1 - 0.25 * Math.pow(t - 0.5, 2) * 4);
        position.push(x, y, z);
        band.push((y + 0.32) / (sheer + 0.32));
      }
    }
    const w = cols + 1;
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const a = i * w + j, b = a + 1, c = a + w, d = c + 1;
      index.push(a, b, c, b, d, c);
    }
    m.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    m.setAttribute('aBand', new THREE.Float32BufferAttribute(band, 1));
    m.setIndex(index);
    m.computeVertexNormals();
    return m;
  })();
  const hull = new THREE.MeshStandardNodeMaterial({ roughness: 0.45, side: THREE.DoubleSide });
  const band = attribute('aBand', 'float');
  hull.colorNode = mix(mix(color('#7a3b28'), color('#f2efe4'), smoothstep(0.32, 0.36, band)), color('#1c6fb8'), smoothstep(0.78, 0.8, band).mul(smoothstep(0.93, 0.91, band)));
  group.add(new THREE.Mesh(hullGeo, hull));
  const wood = new THREE.MeshStandardNodeMaterial({ color: '#a97c4e', roughness: 0.8 });
  const canvas = new THREE.MeshStandardNodeMaterial({ color: '#d8c294', roughness: 0.95, side: THREE.DoubleSide });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const add = (material, x, y, z, sx, sy, sz, rz = 0) => {
    const mesh = new THREE.Mesh(box, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    mesh.rotation.z = rz;
    group.add(mesh);
  };
  add(wood, -0.2, 0.46, 0, 4.6, 0.07, 1.4);
  for (const x of [-1.7, 0.7]) for (const z of [-0.7, 0.7]) add(wood, x, 1.05, z, 0.07, 1.25, 0.07);
  add(canvas, -0.5, 1.72, 0, 2.8, 0.08, 1.75);
  // the high curved stem
  const stem = new THREE.Mesh(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(V(2.75, 0.4, 0), V(3.55, 0.9, 0), V(3.15, 2.0, 0)), 14, 0.08, 7), wood);
  group.add(stem);
  return group;
}

function terns(count = 7) {
  const r = rng(77);
  const wing = new THREE.BufferGeometry();
  wing.setAttribute('position', new THREE.Float32BufferAttribute([
    0.12, 0, 0, -0.1, 0, 0, 0.04, 0, 0.3, -0.07, 0, 0.3, -0.12, 0, 0.62,
  ], 3));
  wing.setIndex([0, 2, 1, 1, 2, 3, 2, 4, 3]);
  wing.computeVertexNormals();
  const white = new THREE.MeshStandardNodeMaterial({ color: '#f4f6f8', roughness: 0.7, side: THREE.DoubleSide });
  white.emissiveNode = color('#8fa4bc').mul(0.35);
  const body = new THREE.SphereGeometry(1, 10, 8);
  body.scale(0.2, 0.05, 0.055);
  const flock = new THREE.Group();
  const birds = Array.from({ length: count }, (_, i) => {
    const bird = new THREE.Group();
    bird.add(new THREE.Mesh(body, white));
    const left = new THREE.Mesh(wing, white), right = new THREE.Mesh(wing, white);
    right.scale.z = -1;
    bird.add(left, right);
    flock.add(bird);
    return {
      bird, left, right,
      centre: i < 3 ? V(r.range(-14, 10), 0, r.range(-26, 4)) : V(ISLAND.x + r.range(-40, 10), 0, ISLAND.z + r.range(10, 55)),
      radius: r.range(7, 20), height: r.range(7, 17), speed: r.range(3.5, 6) * r.sign(), phase: r() * 6,
    };
  });
  return {
    group: flock,
    update(time) {
      for (const b of birds) {
        const a = b.phase + (time * b.speed) / b.radius;
        b.bird.position.set(b.centre.x + Math.cos(a) * b.radius, b.height + Math.sin(a * 2.3) * 1.2, b.centre.z + Math.sin(a) * b.radius);
        b.bird.rotation.set(-0.25 * Math.sign(b.speed), -a - (b.speed > 0 ? Math.PI / 2 : -Math.PI / 2), 0, 'YXZ');
        const beat = Math.sin(time * 7 + b.phase * 3);
        const gliding = Math.sin(time * 0.6 + b.phase) > 0.2;
        const lift = gliding ? 0.14 : beat * 0.65;
        b.left.rotation.x = -lift;
        b.right.rotation.x = lift;
      }
    },
  };
}

/** Two blue sun loungers with one round blue parasol between them, on the island's beach facing the lagoon. */
function beachLounger() {
  const group = new THREE.Group();
  group.name = 'beach-loungers';

  // Transparent with an explicit render order so these draw after the sea
  // surface: the surface's refraction samples the frame behind it, and an
  // opaque blue lounger would otherwise bleed a blue tint into the water.
  const fab = (hex, rough = 0.9) => {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: rough });
    m.colorNode = color(hex);
    m.transparent = true;
    m.opacity = 1;
    m.depthWrite = true;
    return m;
  };
  const blue = fab('#1d6fbf', 0.86);
  const blueLight = fab('#3d8fd8', 0.86);
  const frame = fab('#efece2', 0.6);
  const wood = fab('#b8916a', 0.8);
  const baseMat = fab('#3c4146', 0.7);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const part = (mat, sx, sy, sz, x, y, z, rx = 0) => {
    const m = new THREE.Mesh(box, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.rotation.set(rx, 0, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    m.renderOrder = 10;
    group.add(m);
    return m;
  };

  // A pair of loungers side by side, one parasol shared between them.
  for (const side of [-0.64, 0.64]) {
    // frame rails and legs (local +Z points to the water, -Z to the palms)
    for (const dx of [-0.31, 0.31]) part(frame, 0.06, 0.08, 1.95, side + dx, 0.26, 0.08);
    for (const dx of [-0.31, 0.31]) for (const z of [-0.74, 0.9]) part(frame, 0.07, 0.24, 0.07, side + dx, 0.12, z);
    part(frame, 0.68, 0.05, 0.07, side, 0.34, -0.82);
    part(frame, 0.68, 0.05, 0.07, side, 0.34, 0.98);

    // seat cushion and reclined back rest in a bright beach blue
    part(blue, 0.6, 0.07, 1.16, side, 0.36, 0.36);
    part(blue, 0.6, 0.07, 0.86, side, 0.57, -0.34, 0.62);
    part(blueLight, 0.44, 0.09, 0.3, side, 0.83, -0.62, 0.62);
  }

  // parasol in the middle: pole, base and a round canopy with a pale rim
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 2.35, 10), wood);
  pole.position.set(0, 1.2, -0.72);
  pole.castShadow = true;
  pole.renderOrder = 10;
  group.add(pole);
  const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.07, 18), baseMat);
  stand.position.set(0, 0.05, -0.72);
  stand.castShadow = true;
  stand.renderOrder = 10;
  group.add(stand);
  const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.42, 0.46, 28, 1, true), new THREE.MeshStandardNodeMaterial({
    roughness: 0.92, side: THREE.DoubleSide,
  }));
  canopy.material.transparent = true;
  canopy.material.opacity = 1;
  canopy.material.depthWrite = true;
  canopy.material.colorNode = color('#1a66b6');
  canopy.material.emissiveNode = color('#0b2c52').mul(0.25);
  canopy.position.set(0, 2.38, -0.72);
  canopy.castShadow = true;
  canopy.renderOrder = 10;
  group.add(canopy);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.025, 6, 28), fab('#e9e6db', 0.8));
  rim.rotation.x = Math.PI / 2;
  rim.position.set(0, 2.16, -0.72);
  rim.renderOrder = 10;
  group.add(rim);

  // Sit on the beach facing the reef: pick the spot where the swimmer comes ashore.
  const { x, z, a } = beachLoungerSpot();
  const heightAt = (px, pz) => islandGroundAt(px, pz);
  const y = heightAt(x, z);
  const e = 0.35;
  const nx = heightAt(x - e, z) - heightAt(x + e, z);
  const nz = heightAt(x, z - e) - heightAt(x, z + e);
  const normal = V(nx, 2 * e, nz).normalize();
  const out = V(Math.cos(a), 0, Math.sin(a));
  const forward = out.clone().addScaledVector(normal, -out.dot(normal)).normalize();
  const right = normal.clone().cross(forward).normalize();
  const basis = new THREE.Matrix4().makeBasis(right, normal, forward);
  group.position.set(x, y, z);
  group.quaternion.setFromRotationMatrix(basis);
  group.traverse((o) => { o.matrixAutoUpdate = true; });
  return group;
}

/** Great egret (animaJS great-egret GLB + its wade/walk motion) strolling the sand behind the loungers. */
async function beachEgret() {
  const group = new THREE.Group();
  group.name = 'egret';
  const gltf = await new GLTFLoader().loadAsync('/model/great-egret.glb');
  const library = animalLibrary(gltf);
  const model = library.get('great-egret');
  if (!model) throw new Error('Missing great-egret model');

  // Scale the rig and its anchors to a ~1.3 m standing height so the gait solver,
  // stride speed and planted toes all work in the same scaled metres.
  let top = -Infinity, bottom = Infinity;
  for (const part of model.parts) {
    part.geo.computeBoundingBox();
    const box = part.geo.boundingBox;
    top = Math.max(top, box.max.y + part.pivot.y);
    bottom = Math.min(bottom, box.min.y + part.pivot.y);
  }
  const scale = 1.3 / (top - bottom);
  for (const part of model.parts) {
    part.geo.scale(scale, scale, scale);
    part.geo.computeBoundingSphere();
    part.pivot.multiplyScalar(scale);
  }
  model.foot *= scale;
  model.fit *= scale;
  model.radius *= scale;
  model.span *= scale;
  for (const value of Object.values(model.anchors)) {
    if (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)) {
      value[0] *= scale; value[1] *= scale; value[2] *= scale;
    }
  }

  // Same ellipse as the old crane, walked at the stride speed of the animaJS
  // wading gait so the planted toes do not slide.
  const A = 4.5, B = 1.8, CENTRE_IN = 6.0;
  const { x: sx, z: sz, a: shoreA } = beachLoungerSpot();
  const outX = Math.cos(shoreA), outZ = Math.sin(shoreA);
  const tanX = -Math.sin(shoreA), tanZ = Math.cos(shoreA);
  const cx = sx - outX * (CENTRE_IN - 2.4);
  const cz = sz - outZ * (CENTRE_IN - 2.4);

  const N = 256;
  const xs = new Float32Array(N + 1), zs = new Float32Array(N + 1), cum = new Float32Array(N + 1);
  const pointAt = (i => {
    const th = (i / N) * Math.PI * 2;
    return [cx + tanX * Math.cos(th) * A + outX * Math.sin(th) * B,
      cz + tanZ * Math.cos(th) * A + outZ * Math.sin(th) * B];
  });
  for (let i = 0; i < N; i++) {
    [xs[i], zs[i]] = pointAt(i);
    if (i > 0) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  }
  xs[N] = xs[0]; zs[N] = zs[0];
  const perimeter = cum[N - 1] + Math.hypot(xs[N] - xs[N - 1], zs[N] - zs[N - 1]);
  cum[N] = perimeter;

  // Parasol sits at local z = -0.72 in the lounger group, on the terrain's tangent plane.
  const e = 0.35;
  const nx = islandGroundAt(sx - e, sz) - islandGroundAt(sx + e, sz);
  const nz = islandGroundAt(sx, sz - e) - islandGroundAt(sx, sz + e);
  const normal = V(nx, 2 * e, nz).normalize();
  const out = V(outX, 0, outZ);
  const forward = out.clone().addScaledVector(normal, -out.dot(normal)).normalize();
  const umbrellaX = sx - forward.x * 0.72, umbrellaZ = sz - forward.z * 0.72;
  let nearest = 0, nearestDist = Infinity;
  for (let i = 0; i < N; i++) {
    const d = Math.hypot(xs[i] - umbrellaX, zs[i] - umbrellaZ);
    if (d < nearestDist) { nearestDist = d; nearest = cum[i]; }
  }

  const length = model.anchors.feet[1] - model.foot;
  const stride = length * 0.923;
  const rate = Math.round((Math.PI * 2 * 0.39) / stride) * 0.7 / (Math.PI * 2);
  const speed = stride * rate;

  // Start a short stroll before the parasol so the first wing display arrives soon.
  const pathStart = (nearest - 3.5 + perimeter) % perimeter;
  const path = (seconds, out) => {
    const d = ((pathStart + speed * seconds) % perimeter + perimeter) % perimeter;
    let lo = 0, hi = N;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid; else hi = mid;
    }
    const span = cum[lo + 1] - cum[lo] || 1;
    const k = (d - cum[lo]) / span;
    out.set(xs[lo] + (xs[lo + 1] - xs[lo]) * k, zs[lo] + (zs[lo + 1] - zs[lo]) * k);
    return out;
  };

  // makeSurface uses world x/z when origin is zero and forward is +X.
  const ground = makeSurface({ height: (x, z) => islandGroundAt(x, z) });
  const walk = makeBird({
    model, ground, water: ground, bed: ground, activity: 'wade', path, phase: 0,
  });

  const meshes = new Map();
  for (const part of model.parts) {
    const list = [];
    for (let i = 0; i < (part.copies ?? 1); i++) {
      const mesh = new THREE.Mesh(part.geo, part.mat);
      mesh.frustumCulled = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      list.push(mesh);
    }
    meshes.set(part.part, list);
  }

  const basis = new THREE.Matrix4(), local = new THREE.Matrix4(), result = new THREE.Matrix4();
  const wingRot = new THREE.Matrix4(), wingPos = new THREE.Vector3();
  const wingParts = {};
  for (const name of ['armL', 'handL', 'armR', 'handR']) {
    wingParts[name] = model.parts.find((p) => p.part === name);
  }
  const wingTransforms = {
    armL: new THREE.Matrix4(), handL: new THREE.Matrix4(),
    armR: new THREE.Matrix4(), handR: new THREE.Matrix4(),
  };
  function computeWing(side, id, angle, sweep, handAngle, handSweep) {
    const shoulder = wingParts['arm' + id].pivot;
    const wrist = wingParts['hand' + id].pivot;
    const arm = wingTransforms['arm' + id], hand = wingTransforms['hand' + id];
    arm.makeRotationX(-side * angle).multiply(wingRot.makeRotationY(-side * sweep));
    arm.setPosition(shoulder.x, shoulder.y, shoulder.z);
    wingPos.set(wrist.x - shoulder.x, wrist.y - shoulder.y, wrist.z - shoulder.z).applyMatrix4(arm);
    hand.copy(arm)
      .multiply(wingRot.makeRotationX(-side * handAngle))
      .multiply(wingRot.makeRotationY(-side * handSweep));
    hand.setPosition(wingPos.x, wingPos.y, wingPos.z);
  }
  const ease = (a, b, x) => {
    const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };

  const DISPLAY = 4.4;
  let walkTime = 0, state = 'walk', displayT = 0, lastT = null, armed = true;

  function update(t) {
    const dt = lastT == null ? 0 : Math.min(Math.max(t - lastT, 0), 0.1);
    lastT = t;
    if (state === 'walk') {
      walkTime += dt;
    }
    const pose = walk({ seconds: walkTime });
    if (!pose) return;

    if (state === 'walk') {
      const d = (pathStart + speed * walkTime) % perimeter;
      const gap = Math.min(Math.abs(d - nearest), perimeter - Math.abs(d - nearest));
      if (!armed && gap > 2.2) armed = true;
      const planted = !pose.support || (pose.support[0] && pose.support[1]);
      if (armed && gap < 1.0 && planted) {
        state = 'display';
        displayT = 0;
        armed = false;
      }
    } else {
      displayT += dt;
      if (displayT >= DISPLAY) {
        state = 'walk';
        displayT = 0;
      }
    }

    const winging = state === 'display';
    if (winging) {
      const open = Math.min(ease(0, 0.8, displayT), 1 - ease(DISPLAY - 0.8, DISPLAY, displayT));
      const phase = Math.max(0, displayT - 0.8) * Math.PI * 2 * 1.6;
      const beat = Math.sin(phase) * open;
      const angle = -1.15 * (1 - open) + open * (0.08 + 0.70 * beat);
      const sweep = 1.15 * (1 - open) + open * (-0.10 * Math.sin(phase + 0.4));
      const handAngle = -0.85 * (1 - open) + open * (0.05 + 0.34 * Math.sin(phase - 0.65));
      const handSweep = 0.65 * (1 - open) + open * (0.06 * Math.sin(phase + 0.2));
      computeWing(-1, 'L', angle, sweep, handAngle, handSweep);
      computeWing(1, 'R', angle, sweep, handAngle, handSweep);
    }

    basis.makeBasis(pose.forward, pose.up, pose.across);
    basis.setPosition(pose.position);
    for (const [name, list] of meshes) {
      const tr = winging && wingTransforms[name] ? wingTransforms[name] : pose.transforms[name];
      const arr = tr == null ? null : (Array.isArray(tr) ? tr : [tr]);
      for (let i = 0; i < list.length; i++) {
        const mesh = list[i];
        if (!arr || i >= arr.length) { mesh.visible = false; continue; }
        mesh.visible = true;
        local.fromArray(arr[i].elements);
        result.multiplyMatrices(basis, local);
        result.decompose(mesh.position, mesh.quaternion, mesh.scale);
      }
    }
  }

  update(0);
  return { group, update, center: V(cx, islandGroundAt(cx, cz), cz) };
}

export async function createIsland() {
  const group = new THREE.Group();
  group.name = 'island';
  group.add(islandGround(), vegetation(), villas(), beachLounger());
  for (const isle of ISLETS) group.add(islandGround(isle), vegetation(isle, { palmCount: Math.round(isle.r * 1.1) }));

  const boat = dhoni();
  const mooring = V(34, 0, -45);
  group.add(boat);
  const birds = terns();
  group.add(birds.group);
  let egret = null, egretAcc = 0;
  try {
    egret = await beachEgret();
    group.add(egret.group);
  } catch (error) {
    console.warn('[glb] great-egret load failed', error);
  }
  group.traverse((o) => { o.matrixAutoUpdate = true; });

  return {
    group,
    boat,
    update(dt, time, camera, view) {
      const t = time;
      swashTime.value = t;
      group.visible = view ? view.aboveWater : camera.position.y > -1.6;
      if (!group.visible) return;
      const x = mooring.x + Math.sin(t * 0.05) * 0.8, z = mooring.z + Math.cos(t * 0.043) * 0.8;
      const h = waveHeight(x, z, t);
      boat.position.set(x, h + 0.02, z);
      boat.rotation.set(
        (waveHeight(x, z + 0.8, t) - waveHeight(x, z - 0.8, t)) * 0.45,
        2.4 + Math.sin(t * 0.07) * 0.2,
        (waveHeight(x + 2, z, t) - waveHeight(x - 2, z, t)) * 0.22,
      );
      birds.update(t);
      if (egret) {
        const d2 = camera.position.distanceToSquared(egret.center);
        const far = view
          ? !view.visibleSize(egret.center, 1.3, { radius: 1.5 })
          : d2 > 85 * 85;
        egret.group.visible = !far;
        if (far) {
          egretAcc = 0;
        } else if (view ? view.apparent(egret.center, 1.3) >= VIEW_ANGULAR.near : d2 <= 30 * 30) {
          egret.update(t);
          egretAcc = 0;
        } else {
          egretAcc += dt;
          if (egretAcc >= 0.1) { egret.update(t); egretAcc = 0; }
        }
      }
    },
  };
}
