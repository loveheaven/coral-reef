// Soft-body medusae after "particulate-medusae" by Ash Weeks (Artistic License 2.0):
// a deeply lobed hood with a living reticulated glow, a tapered inner belly, ruffled
// oral arms, long trailing tentacles and a slow swimming pulse. Geometry is animated
// procedurally here (no audio, no particle-system dependency) and shaded with the
// original hood/belly/tentacle formulas as TSL node materials.
import * as THREE from 'three/webgpu';
import { VIEW_RANGE } from '../core/visibility.js';
import {
  float, vec2, vec3, color, uv, uniform, positionLocal, normalView,
  sin, cos, abs, max, mix, smoothstep, length,
} from 'three/tsl';

const SEGMENTS = 36;
const RIBS = 20;
const RIB_RADIUS = 15;
const SIZE = 40;
const Y_OFFSET = 20;
const TAIL_RIBS = 15;
const HOOD_BOTTOM_Y = SIZE + Y_OFFSET - ((RIBS - 1) / RIBS) * SIZE; // 22
const TAIL_LENGTH = SIZE * 0.8;
const TENT_SEGMENT_LENGTH = 1.5;
const TENT_STRANDS = 20;
const TENT_GROUPS = [
  { rib: 6, segments: 90 },
  { rib: 10, segments: 82 },
  { rib: 14, segments: 74 },
];
const ARM_GROUPS = [
  { scale: 1.0, count: 4, segments: 82, span: 14.0 },
  { scale: 0.8, count: 8, segments: 62, span: 11.5 },
  { scale: 0.5, count: 6, segments: 42, span: 7.5 },
];

const PI = Math.PI;
// Medusae pulse slowly; 10 Hz vertex updates up close and 4 Hz far away are
// visually indistinguishable from per-frame, and normals only need half that.
const UPDATE_INTERVAL = 1 / 10;
const FAR_UPDATE_INTERVAL = 0.25;

function hoodRadius(t) {
  return Math.sin(PI - PI * 0.55 * t * 1.8) + Math.log(t * 100 + 2) / 3;
}
function tailRadius(t) {
  return Math.sin(0.25 * t * PI + 0.5 * PI) * (1 - 0.9 * t);
}
const lastHoodRadius = hoodRadius((RIBS - 1) / RIBS) * RIB_RADIUS;

// ---------- shader helpers, ported from the hood/belly/tentacle shaders ----------

function oscillate(vMin, vMax, t) {
  const half = ((vMax - vMin) / vMax) * 0.5;
  return sin(t).mul(half).add(1 - half).mul(vMax);
}

function bulbAccumulate(x, y, saturation, scale) {
  let s = float(saturation);
  s = s.sub(sin(x.mul(60)).mul(0.25).add(sin(x.mul(50).mul(scale)).mul(0.25)).add(0.75));
  s = s.sub(sin(y.mul(sin(x.mul(5))).mul(5).mul(scale)).mul(0.05));
  s = s.sub(sin(y.mul(sin(float(1).sub(x).mul(5))).mul(5).mul(scale)).mul(0.05));
  s = s.sub(sin(y.mul(sin(y.add(cos(x).mul(2)))).mul(3).mul(scale)).mul(0.15));
  s = s.sub(sin(y.mul(sin(y.add(cos(float(1).sub(x)).mul(2)))).mul(3).mul(scale)).mul(0.15));
  s = s.sub(sin(y.sub(1.5).mul(sin(y.add(cos(x.sub(1)).mul(2)))).mul(4).mul(scale)).mul(0.15));
  s = s.sub(sin(y.sub(1.5).mul(sin(y.add(cos(x).mul(2)))).mul(3).mul(scale)).mul(0.15));
  s = s.sub(sin(y.mul(5)).mul(0.15).add(sin(y.mul(2.5)).mul(1.25)));
  return s;
}

function tailAccumulate(x, y, saturation, scale) {
  let s = float(saturation);
  s = s.sub(sin(y.mul(12).mul(scale)).mul(0.8).add(y.mul(1.5)).add(sin(x.mul(20).mul(scale)).mul(0.1)).add(0.85));
  s = s.sub(sin(y.mul(sin(x.mul(5))).mul(5).mul(scale)).mul(0.05));
  s = s.sub(sin(y.mul(sin(float(1).sub(x).mul(5))).mul(5).mul(scale)).mul(0.05));
  s = s.sub(sin(y.mul(sin(y.add(cos(x).mul(2)))).mul(10).mul(scale)).mul(0.15));
  s = s.sub(sin(y.mul(sin(y.add(cos(float(1).sub(x)).mul(2)))).mul(10).mul(scale)).mul(0.15));
  return s;
}

function buildMaterials() {
  const time = uniform(0);

  const bulb = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  {
    const u = uv();
    const rim = float(1).sub(abs(normalView.z).clamp(0, 1));
    const scale0 = oscillate(8, 15, time.mul(0.25).add(0.5));
    const scale1 = oscillate(12, 20, time.mul(0.125));
    const uv1 = vec2(u.x.add(rim), u.y.add(rim));
    const uv2 = vec2(rim.mul(-0.25), rim.mul(-0.25));
    const uv3 = vec2(rim, u.y);
    const sat = max(bulbAccumulate(u.x, u.y, 2.0, scale0), -0.5)
      .add(max(bulbAccumulate(uv1.x, uv1.y, 2.0, scale1), 0.25))
      .add(max(bulbAccumulate(uv2.x, uv2.y, 1.0, 1.0), -0.25))
      .add(max(bulbAccumulate(uv3.x, uv3.y, 1.0, 1.0), -0.25));
    bulb.colorNode = mix(color('#FFA9D2'), color('#70256C'), smoothstep(-0.5, 0.5, sat));
    bulb.opacityNode = float(1).sub(smoothstep(-0.5, 2.5, sat)).mul(0.75);
  }

  const gel = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  {
    const rim = float(1).sub(abs(normalView.z).clamp(0, 1));
    const rimLight = float(0.25)
      .add(smoothstep(0.25, 1.0, rim).mul(0.5))
      .add(smoothstep(0.90, 1.0, rim).mul(0.8));
    gel.colorNode = color('#415AB5').mul(rimLight);
    gel.opacityNode = float(0.25);
  }

  const makeTail = ({ diffuse, diffuseB, opacity, scale }) => {
    const m = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    const u = uv();
    const rim = float(1).sub(abs(normalView.z).clamp(0, 1));
    const sat = tailAccumulate(u.x, u.y, 2.0, float(scale))
      .add(max(tailAccumulate(rim, rim, 0.75, float(scale * 0.25)), -0.25));
    m.colorNode = mix(color(diffuseB), color(diffuse), sat).mul(opacity);
    m.opacityNode = sat.clamp(0.2, 1.0).mul(opacity);
    return m;
  };
  const tail = makeTail({ diffuse: '#E4BBEE', diffuseB: '#241138', opacity: 0.75, scale: 20 });
  const mouth = makeTail({ diffuse: '#EFA6F0', diffuseB: '#4A67CE', opacity: 0.65, scale: 3 });

  const makeLine = ({ diffuse, opacity, area, additive = false }) => {
    const m = new THREE.LineBasicNodeMaterial({
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const dist = length(positionLocal);
    const illumination = float(area * 2).div(dist.mul(dist)).clamp(0, 1.25);
    m.colorNode = mix(vec3(1, 1, 1), color(diffuse), illumination);
    m.opacityNode = float(opacity).mul(illumination).mul(illumination).clamp(0, opacity);
    return m;
  };
  const hoodLine = makeLine({ diffuse: '#FFDDE9', opacity: 0.35, area: 1200, additive: true });
  const tentacle = makeLine({ diffuse: '#997299', opacity: 0.25, area: 2000 });

  return { time, bulb, gel, tail, mouth, hoodLine, tentacle };
}

// ---------- geometry builders ----------

const COS = Float32Array.from({ length: SEGMENTS }, (_, i) => Math.cos((i / SEGMENTS) * PI * 2));
const SIN = Float32Array.from({ length: SEGMENTS }, (_, i) => Math.sin((i / SEGMENTS) * PI * 2));
const STRAND_COS = Float32Array.from({ length: TENT_STRANDS }, (_, i) => Math.cos((i / TENT_STRANDS) * PI * 2));
const STRAND_SIN = Float32Array.from({ length: TENT_STRANDS }, (_, i) => Math.sin((i / TENT_STRANDS) * PI * 2));

function suAt(i) {
  const s = (i % SEGMENTS) / SEGMENTS;
  return (s <= 0.5 ? s : 1 - s) * 2;
}

function buildHood(materials) {
  const total = 1 + RIBS * SEGMENTS;
  const pos = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const ringT = new Float32Array(RIBS);
  const ringY = new Float32Array(RIBS);
  const ringR = new Float32Array(RIBS);

  for (let r = 0; r < RIBS; r++) {
    const t = r / RIBS;
    ringT[r] = t;
    ringY[r] = SIZE + Y_OFFSET - t * SIZE;
    ringR[r] = hoodRadius(t) * RIB_RADIUS;
    for (let i = 0; i < SEGMENTS; i++) {
      const v = 1 + r * SEGMENTS + i;
      uvs[v * 2] = suAt(i);
      uvs[v * 2 + 1] = t;
    }
  }

  const index = [];
  for (let i = 0; i < SEGMENTS; i++) index.push(0, 1 + i, 1 + ((i + 1) % SEGMENTS));
  for (let r = 0; r < RIBS - 1; r++) {
    const a0 = 1 + r * SEGMENTS, b0 = 1 + (r + 1) * SEGMENTS;
    for (let i = 0; i < SEGMENTS; i++) {
      const j = (i + 1) % SEGMENTS;
      const a = a0 + i, b = a0 + j, c = b0 + j, d = b0 + i;
      index.push(a, b, c, c, d, a);
    }
  }

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', posAttr);
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(index);

  const lineIndex = [];
  for (let i = 0; i < SEGMENTS; i++) lineIndex.push(0, 1 + i);
  for (let r = 0; r < RIBS - 1; r++) {
    const a0 = 1 + r * SEGMENTS, b0 = 1 + (r + 1) * SEGMENTS;
    for (let i = 0; i < SEGMENTS; i++) lineIndex.push(a0 + i, b0 + i);
  }
  const lineGeom = new THREE.BufferGeometry();
  lineGeom.setAttribute('position', posAttr);
  lineGeom.setIndex(lineIndex);
  const lines = new THREE.LineSegments(lineGeom, materials.hoodLine);
  lines.frustumCulled = false;
  lines.renderOrder = 4;

  const mesh = new THREE.Mesh(geom, materials.bulb);
  mesh.scale.setScalar(0.95);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  const glow = new THREE.Mesh(geom, materials.gel);
  glow.scale.setScalar(1.05);
  glow.frustumCulled = false;
  glow.renderOrder = 6;

  function update(time, phase, normals = true) {
    pos[0] = 0; pos[1] = SIZE + Y_OFFSET; pos[2] = 0;
    for (let r = 0; r < RIBS; r++) {
      const t = ringT[r];
      const breathe = Math.sin(time * 0.8 + t * 2.6) * 0.8 * t;
      const radius = ringR[r] + t * phase * 15 + breathe;
      const y = ringY[r] + Math.sin(time * 0.55 + t * 2.1) * 0.15 * t;
      const base = (1 + r * SEGMENTS) * 3;
      for (let i = 0; i < SEGMENTS; i++) {
        const k = base + i * 3;
        pos[k] = COS[i] * radius;
        pos[k + 1] = y;
        pos[k + 2] = SIN[i] * radius;
      }
    }
    posAttr.needsUpdate = true;
    if (normals) geom.computeVertexNormals();
  }

  return { mesh, glow, lines, geom, posAttr, update };
}

function buildTail(materials) {
  const total = TAIL_RIBS * SEGMENTS;
  const pos = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const ringT = new Float32Array(TAIL_RIBS);
  const ringY = new Float32Array(TAIL_RIBS);
  const ringR = new Float32Array(TAIL_RIBS);

  for (let r = 0; r < TAIL_RIBS; r++) {
    const t = r / TAIL_RIBS;
    ringT[r] = t;
    ringY[r] = HOOD_BOTTOM_Y - t * TAIL_LENGTH;
    ringR[r] = tailRadius(t) * lastHoodRadius;
    for (let i = 0; i < SEGMENTS; i++) {
      const v = r * SEGMENTS + i;
      uvs[v * 2] = suAt(i);
      uvs[v * 2 + 1] = t;
    }
  }

  const index = [];
  for (let r = 0; r < TAIL_RIBS - 1; r++) {
    const a0 = r * SEGMENTS, b0 = (r + 1) * SEGMENTS;
    for (let i = 0; i < SEGMENTS; i++) {
      const j = (i + 1) % SEGMENTS;
      const a = a0 + i, b = a0 + j, c = b0 + j, d = b0 + i;
      index.push(a, b, c, c, d, a);
    }
  }

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', posAttr);
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(index);

  const mesh = new THREE.Mesh(geom, materials.tail);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;

  function update(time, phase, normals = true) {
    for (let r = 0; r < TAIL_RIBS; r++) {
      const t = ringT[r];
      const radius = ringR[r] + (1 - t) * phase * 15 + Math.sin(time * 0.75 + t * 3.1) * 0.45 * (1 - t);
      const y = ringY[r] + Math.sin(time * 0.6 + t * 2.4) * 0.2 * t;
      const base = r * SEGMENTS * 3;
      for (let i = 0; i < SEGMENTS; i++) {
        const k = base + i * 3;
        pos[k] = COS[i] * radius;
        pos[k + 1] = y;
        pos[k + 2] = SIN[i] * radius;
      }
    }
    posAttr.needsUpdate = true;
    if (normals) geom.computeVertexNormals();
  }

  return { mesh, geom, posAttr, update };
}

function buildArms(materials) {
  const arms = [];
  let total = 0;
  for (const group of ARM_GROUPS) {
    for (let k = 0; k < group.count; k++) {
      const angle = (k / group.count) * PI * 2;
      const segments = group.segments;
      const arm = {
        angle, cos: Math.cos(angle), sin: Math.sin(angle),
        segments, span: group.span,
        innerStart: total, outerStart: total + segments,
      };
      total += segments * 2;
      arms.push(arm);
    }
  }

  const pos = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const index = [];
  const lineIndex = [];

  for (const arm of arms) {
    const n = arm.segments;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const vi = arm.innerStart + i;
      const vo = arm.outerStart + i;
      uvs[vi * 2] = t; uvs[vi * 2 + 1] = 0;
      uvs[vo * 2] = t; uvs[vo * 2 + 1] = 1;
      if (i < n - 1) {
        const a = vi, b = vi + 1, c = vo + 1, d = vo;
        index.push(a, b, c, c, d, a);
        lineIndex.push(a, b, d, c);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', posAttr);
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(index);

  const mesh = new THREE.Mesh(geom, materials.mouth);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;

  const lineGeom = new THREE.BufferGeometry();
  lineGeom.setAttribute('position', posAttr);
  lineGeom.setIndex(lineIndex);
  const lines = new THREE.LineSegments(lineGeom, materials.hoodLine);
  lines.frustumCulled = false;
  lines.renderOrder = 4;

  function update(time, phase, phaseAt, normals = true) {
    for (const arm of arms) {
      const n = arm.segments;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const lag = phaseAt(t * 0.7);
        const y = Y_OFFSET - i - (lag - 0.5) * 1.6 * t + Math.sin(time * 0.9 + t * 3.2 + arm.angle) * 0.6 * t;
        const sway = Math.pow(t, 1.35) * 6.5;
        const sx = Math.sin(time * 0.68 + arm.angle + t * 5.0) * sway + Math.sin(time * 0.31 + arm.angle * 1.7 + t * 2.0) * sway * 0.4;
        const sz = Math.cos(time * 0.59 + arm.angle * 0.8 + t * 4.3) * sway + Math.cos(time * 0.27 + arm.angle * 1.3 + t * 1.7) * sway * 0.4;
        const link = arm.span
          * (Math.sin(PI * 0.5 + 10 * t) * 0.25 + 0.75)
          * (Math.sin(PI * 0.5 + 20 * t) * 0.25 + 0.75)
          * (Math.sin(PI * 0.5 + 26 * t) * 0.15 + 0.85)
          * Math.sin(PI * 0.5 + PI * 0.45 * t)
          * (0.86 + 0.14 * (lag - 0.5) * 2);
        const vi = (arm.innerStart + i) * 3;
        const vo = (arm.outerStart + i) * 3;
        pos[vi] = sx; pos[vi + 1] = y; pos[vi + 2] = sz;
        pos[vo] = sx + arm.cos * link; pos[vo + 1] = y + Math.sin(t * 5.5 + time * 0.7 + arm.angle) * 0.35 * t; pos[vo + 2] = sz + arm.sin * link;
      }
    }
    posAttr.needsUpdate = true;
    if (normals) geom.computeVertexNormals();
  }

  return { mesh, lines, geom, posAttr, update };
}

function buildTentacles(materials) {
  const groups = TENT_GROUPS.map((g) => {
    const yParam = g.rib / RIBS;
    return {
      ...g,
      yParam,
      baseRadius: hoodRadius(yParam) * RIB_RADIUS,
    };
  });
  let total = 0;
  for (const g of groups) { g.offset = total; total += g.segments * TENT_STRANDS; }

  const pos = new Float32Array(total * 3);
  const lineIndex = [];
  for (const g of groups) {
    for (let j = 0; j < g.segments - 1; j++) {
      const a0 = g.offset + j * TENT_STRANDS;
      const b0 = g.offset + (j + 1) * TENT_STRANDS;
      for (let k = 0; k < TENT_STRANDS; k++) lineIndex.push(a0 + k, b0 + k);
    }
  }

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', posAttr);
  geom.setIndex(lineIndex);

  const lines = new THREE.LineSegments(geom, materials.tentacle);
  lines.frustumCulled = false;
  lines.renderOrder = 1;

  function update(time, _phase, phaseAt) {
    for (const g of groups) {
      for (let j = 0; j < g.segments; j++) {
        const y0 = Y_OFFSET - j * TENT_SEGMENT_LENGTH;
        const mod = 0.25 * Math.sin(j * 0.25) + 0.5;
        const lag = phaseAt(j * 0.012);
        const radius = (g.baseRadius + g.yParam * lag * 15) * mod;
        const amp = j * 0.095;
        const sx = Math.sin(time * 0.5 + j * 0.075 + g.rib) * amp + Math.sin(time * 0.21 + j * 0.04 + g.rib * 1.3) * amp * 0.55;
        const sz = Math.cos(time * 0.43 + j * 0.068 + g.rib * 0.7) * amp + Math.cos(time * 0.19 + j * 0.037 + g.rib * 1.6) * amp * 0.55;
        const y = y0 + Math.sin(time * 0.55 + j * 0.08 + g.rib) * (j / g.segments) * 0.8;
        const base = (g.offset + j * TENT_STRANDS) * 3;
        for (let k = 0; k < TENT_STRANDS; k++) {
          const v = base + k * 3;
          pos[v] = STRAND_COS[k] * radius + sx;
          pos[v + 1] = y;
          pos[v + 2] = STRAND_SIN[k] * radius + sz;
        }
      }
    }
    posAttr.needsUpdate = true;
  }

  return { lines, geom, posAttr, update };
}

export function createJellyfish() {
  const group = new THREE.Group();
  group.name = 'jellyfish';
  const materials = buildMaterials();
  const spots = [
    // [x, y, z, size, upward tilt]. Max remains the previous 1.25 * 0.016 scale.
    [-22.0, -3.4, -32.0, 1.15, 0],
    [-16.5, -3.9, -36.0, 0.45, 0],
    [-25.5, -3.2, -26.0, 0.95, 0],
    [-13.5, -3.6, -29.5, 0.60, 0],
    [-20.0, -4.0, -23.0, 1.25, Math.PI / 4],
  ];
  const jellies = spots.map(([x, y, z, s, tilt], i) => {
    const scale = 0.016 * s;
    const root = new THREE.Group();
    const hood = buildHood(materials);
    const tail = buildTail(materials);
    const arms = buildArms(materials);
    const tentacles = buildTentacles(materials);
    root.add(tentacles.lines, tail.mesh, arms.mesh, arms.lines, hood.lines, hood.glow, hood.mesh);
    root.scale.setScalar(scale);
    const j = {
      root, hood, tail, arms, tentacles,
      x, y, z, scale, tilt,
      phaseOffset: i * 0.9 + 0.4,
      rate: 0.72 + (i % 3) * 0.06,
      acc: (i / spots.length) * UPDATE_INTERVAL,
      stagger: (i / spots.length) * UPDATE_INTERVAL,
      wasVisible: false,
      normals: false,
    };
    j.root.position.set(x, y - 40 * scale, z);
    group.add(root);
    return j;
  });

  function update(dt, time, camera, view) {
    materials.time.value = time;
    const cam = view?.camera ?? camera;
    const overview = view ? view.overviewMix > 0.5 : false;
    const above = view ? view.aboveWater : (cam ? cam.position.y > -1.6 : false);

    // From above the surface the medusae are not visible, so skip all CPU work
    // (same policy as individual fish, which stop updating when hidden).
    if (above) {
      group.visible = false;
      for (const j of jellies) {
        j.root.visible = false;
        j.acc = 0;
        j.wasVisible = false;
        j.normals = false;
      }
      return;
    }
    group.visible = true;

    for (const j of jellies) {
      const t0 = time * j.rate + j.phaseOffset;
      const phase = (1 - Math.cos(t0 * PI)) * 0.5;
      const phaseAt = (delay) => (1 - Math.cos((t0 - delay * j.rate) * PI)) * 0.5;
      j.root.position.set(
        j.x + Math.sin(time * 0.11 + j.phaseOffset) * 0.7,
        j.y - 40 * j.scale + Math.sin(time * 0.5 + j.phaseOffset) * 0.16 + (phase - 0.5) * 0.12,
        j.z + Math.cos(time * 0.09 + j.phaseOffset) * 0.7,
      );
      j.root.rotation.set(
        j.tilt + Math.sin(time * 0.24 + j.phaseOffset) * 0.09,
        time * 0.05 + j.phaseOffset * 0.6,
        Math.cos(time * 0.2 + j.phaseOffset) * 0.09,
      );

      const range = VIEW_RANGE.underwater;
      const visible = !overview && (view
        ? view.visible(j.root.position, range, { radius: 4 })
        : (!cam || j.root.position.distanceToSquared(cam.position) <= range ** 2));
      j.root.visible = visible;
      if (!visible) { j.acc = 0; j.wasVisible = false; j.normals = false; continue; }

      const near = !view || !view.camera || view.distanceSq(j.root.position) <= 40 * 40;
      if (!j.wasVisible) {
        j.wasVisible = true;
        j.acc = j.stagger;
      } else {
        j.acc += dt;
        const interval = near ? UPDATE_INTERVAL : FAR_UPDATE_INTERVAL;
        if (j.acc < interval) continue;
        j.acc -= interval;
      }

      // Normals are recomputed on every other vertex update; the soft translucent
      // shading does not need them at the full update rate.
      const recomputeNormals = !j.normals;
      j.normals = recomputeNormals;
      j.hood.update(time, phase, recomputeNormals);
      j.tail.update(time, phase, recomputeNormals);
      j.arms.update(time, phase, phaseAt, recomputeNormals);
      j.tentacles.update(time, phase, phaseAt);
    }
  }

  update(0, 0);
  return { group, update };
}
