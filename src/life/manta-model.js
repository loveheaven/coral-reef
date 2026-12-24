// Procedural manta: +Z forward, +Y up, 4.4 m across. No external mesh or texture.
// A continuous thick disc (rather than two hinged triangles) carries a travelling wing wave.
import * as THREE from 'three/webgpu';
import { rng, noise2, fbm2 } from '../core/noise.js';

const SPAN = 2.2;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Smooth, measured-style stations: span fraction, leading edge, trailing edge.
const outline = [[0, 0.83, -0.99], [0.12, 0.82, -1.02], [0.23, 0.66, -0.91],
  [0.43, 0.35, -0.82], [0.66, 0.04, -0.80], [0.85, -0.23, -0.72], [1, -0.58, -0.59]];
function edge(s, column) {
  let i = 1;
  while (i < outline.length - 1 && s > outline[i][0]) i++;
  const a = outline[i - 1], b = outline[i], prev = outline[Math.max(0, i - 2)], next = outline[Math.min(outline.length - 1, i + 1)];
  const d = b[0] - a[0], t = clamp((s - a[0]) / d), t2 = t * t, t3 = t2 * t;
  const ma = (b[column] - prev[column]) / (b[0] - prev[0]);
  const mb = (next[column] - a[column]) / (next[0] - a[0]);
  return (2 * t3 - 3 * t2 + 1) * a[column] + (t3 - 2 * t2 + t) * d * ma
    + (-2 * t3 + 3 * t2) * b[column] + (t3 - t2) * d * mb;
}

function painting(belly) {
  const canvas = document.createElement('canvas');
  canvas.width = 768; canvas.height = 512;
  const ctx = canvas.getContext('2d'), image = ctx.createImageData(canvas.width, canvas.height);
  const r = rng(belly ? 401 : 402), spots = [];
  for (let i = 0; i < 30; i++) spots.push([(r() - 0.5) * 0.85, 0.28 + r() * 0.64, 0.012 + r() * 0.025]);
  for (let j = 0; j < canvas.height; j++) for (let i = 0; i < canvas.width; i++) {
    const x = (i / (canvas.width - 1) * 2 - 1) * SPAN, s = Math.abs(x) / SPAN;
    const u = j / (canvas.height - 1), n = fbm2(x * 8, u * 12, 3), grain = noise2(x * 160, u * 220);
    let col;
    if (belly) {
      // Pale belly, charcoal fin margins, individual identification spots and five pairs of gills.
      const margin = Math.max(1 - smooth(0.01, 0.075, u), smooth(0.83, 0.99, u), smooth(0.83, 1, s));
      let ink = margin * 0.9;
      for (const [px, py, radius] of spots) {
        const d = Math.hypot((x - px) * 0.8, (u - py) * 1.7);
        ink = Math.max(ink, (1 - smooth(radius * 0.6, radius * 1.4, d)) * 0.85);
      }
      for (let g = 0; g < 5; g++) {
        const line = 0.20 + g * 0.092 + Math.pow((Math.abs(x) - 0.29) * 1.1, 2);
        const slit = (1 - smooth(0.002, 0.012, Math.abs(u - line))) * smooth(0.09, 0.16, Math.abs(x)) * (1 - smooth(0.47 - g * 0.025, 0.54 - g * 0.025, Math.abs(x)));
        ink = Math.max(ink, slit * 0.95);
      }
      col = [222 - ink * 197, 226 - ink * 196, 216 - ink * 182];
    } else {
      // Broken pale shoulders and fin-tip highlights on a blue-charcoal back; no hard painted outline.
      const shoulder = Math.exp(-Math.pow((s - 0.25) / 0.10, 2) - Math.pow((u - 0.18 - s * 0.12) / 0.14, 2));
      const tip = smooth(0.85, 0.97, s) * (1 - smooth(0.18, 0.66, u));
      const mark = clamp(Math.max(shoulder * 0.9, tip * 0.65) + n * 0.15 - 0.12);
      col = [20 + mark * 155, 29 + mark * 155, 35 + mark * 149];
    }
    const k = (j * canvas.width + i) * 4;
    for (let c = 0; c < 3; c++) image.data[k + c] = clamp(col[c] + n * 12 + grain * 3, 0, 255);
    image.data[k + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  // v=0 is the leading edge in both the geometry and this canvas.
  tex.flipY = false;
  return tex;
}

function discGeometry() {
  const position = [], uv = [], index = [];
  const nx = 72, nz = 22, stride = nz + 1, faceCount = (nx + 1) * stride;
  for (const face of [1, -1]) {
    const base = position.length / 3;
    for (let j = 0; j <= nx; j++) {
      const x = (j / nx * 2 - 1) * SPAN, s = Math.abs(x) / SPAN;
      for (let i = 0; i <= nz; i++) {
        const u = i / nz, front = edge(s, 1), back = edge(s, 2), z = front + (back - front) * u;
        const foil = Math.pow(Math.sin(Math.PI * u), 0.65);
        const thickness = (0.205 * Math.exp(-Math.pow(x / 0.49, 4)) + 0.046 * (1 - s)) * foil;
        const camber = 0.045 * Math.sin(Math.PI * u) * (1 - s);
        position.push(x, face * thickness + camber, z); uv.push(j / nx, u);
      }
    }
    for (let j = 0; j < nx; j++) for (let i = 0; i < nz; i++) {
      const a = base + j * stride + i, b = a + stride, c = a + 1, d = b + 1;
      if (face > 0) index.push(a, b, c, b, d, c);
      else index.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(index);
  const half = index.length / 2;
  geo.addGroup(0, half, 0); geo.addGroup(half, half, 1);
  geo.computeVertexNormals();
  return { geo, rest: new Float32Array(position), faceCount };
}

// The leading edge leads the stroke and the trailing edge follows; tips bend more than roots.
function wingY(x, z, phase) {
  const s = Math.abs(x) / SPAN, reach = Math.max(0, (s - 0.14) / 0.86);
  const chord = clamp((edge(s, 1) - z) / Math.max(0.02, edge(s, 1) - edge(s, 2)));
  return Math.pow(reach, 1.55) * (0.58 * Math.sin(phase - reach * 1.3 - chord * 0.48)
    + 0.07 * Math.sin(phase * 2 - reach * 1.8)) + 0.04 * reach;
}

function headFin(side) {
  const points = [], uv = [], indices = [], rows = 24, cols = 10;
  for (let j = 0; j <= rows; j++) {
    const t = j / rows, width = 0.12 * Math.pow(1 - t, 0.45) + 0.009;
    for (let i = 0; i <= cols; i++) {
      const v = i / cols * 2 - 1;
      points.push(side * (0.39 - 0.08 * t + v * width), -0.015 + 0.12 * t * t + v * v * 0.075 * (1 - t), 0.68 + t * 0.53);
      uv.push(t, i / cols);
    }
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i, b = a + cols + 1;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(indices); geo.computeVertexNormals(); return geo;
}

export function createMantaModel() {
  const root = new THREE.Group(); root.name = 'procedural-manta';
  const top = new THREE.MeshStandardNodeMaterial({ map: painting(false), roughness: 0.76, metalness: 0 });
  const underside = new THREE.MeshStandardNodeMaterial({ map: painting(true), roughness: 0.72, metalness: 0 });
  const dark = new THREE.MeshStandardNodeMaterial({ color: '#202e35', roughness: 0.55, side: THREE.DoubleSide });
  const pale = new THREE.MeshStandardNodeMaterial({ color: '#b4c4c0', roughness: 0.62, side: THREE.DoubleSide });
  const black = new THREE.MeshStandardNodeMaterial({ color: '#070c10', roughness: 0.28 });
  const add = (geo, mat, name) => { const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.frustumCulled = false; mesh.receiveShadow = true; root.add(mesh); return mesh; };
  const { geo, rest } = discGeometry(); add(geo, [top, underside], 'manta-disc');
  // A terminal open mouth with a raised lip, rather than a line on the underside.
  const mouth = add(new THREE.SphereGeometry(1, 32, 16), black, 'manta-mouth');
  mouth.position.set(0, -0.028, 0.813); mouth.scale.set(0.285, 0.057, 0.032);
  const lipPoints = [];
  for (let i = 0; i < 40; i++) { const a = i / 40 * Math.PI * 2; lipPoints.push(new THREE.Vector3(Math.cos(a) * 0.294, -0.028 + Math.sin(a) * 0.064, 0.816)); }
  add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lipPoints, true), 64, 0.012, 6, true), pale, 'manta-lips');
  for (const side of [-1, 1]) {
    add(headFin(side), dark, 'manta-cephalic-fin');
    // Actual shallow gill grooves under the head supplement the painted slits.
    for (let g = 0; g < 5; g++) {
      const points = [];
      for (let j = 0; j <= 12; j++) {
        const x = side * (0.145 + j / 12 * (0.34 - g * 0.025)), s = Math.abs(x) / SPAN;
        const u = 0.20 + g * 0.092 + Math.pow((Math.abs(x) - 0.29) * 1.1, 2);
        const z = edge(s, 1) + (edge(s, 2) - edge(s, 1)) * u;
        const y = -(0.205 * Math.exp(-Math.pow(x / 0.49, 4)) + 0.046 * (1 - s)) * Math.pow(Math.sin(Math.PI * u), 0.65)
          + 0.045 * Math.sin(Math.PI * u) * (1 - s) - 0.002;
        points.push(new THREE.Vector3(x, y, z));
      }
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 16, 0.008, 5, false), black, 'manta-gill');
    }
    const eyeMount = add(new THREE.SphereGeometry(1, 16, 12), dark, 'manta-eye-lid');
    eyeMount.position.set(side * 0.44, 0.018, 0.62); eyeMount.scale.set(0.068, 0.051, 0.063);
    const eye = add(new THREE.SphereGeometry(0.032, 16, 12), black, 'manta-eye'); eye.position.set(side * 0.493, 0.027, 0.643);
  }
  const tailCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, -0.91), new THREE.Vector3(0, -0.01, -1.35), new THREE.Vector3(0.025, -0.07, -2), new THREE.Vector3(0.06, -0.12, -2.8)]);
  const tailRoot = add(new THREE.SphereGeometry(1, 16, 12), dark, 'manta-tail-root');
  tailRoot.position.set(0, 0, -0.96); tailRoot.scale.set(0.085, 0.048, 0.23);
  const tailGeo = new THREE.TubeGeometry(tailCurve, 56, 0.033, 8, false);
  const ta = tailGeo.attributes.position;
  for (let i = 0; i < ta.count; i++) { const t = Math.floor(i / 9) / 56, center = tailCurve.getPointAt(t), taper = 1 - t * 0.96; ta.setXYZ(i, center.x + (ta.getX(i) - center.x) * taper, center.y + (ta.getY(i) - center.y) * taper, ta.getZ(i)); }
  tailGeo.computeVertexNormals(); const tailRest = ta.array.slice(); add(tailGeo, dark, 'manta-tail');
  // Small dorsal fin at the tail root, not a shark-sized sail.
  const finGeo = new THREE.BufferGeometry(); finGeo.setAttribute('position', new THREE.Float32BufferAttribute([0,0.025,-0.78, 0,0.22,-0.96, 0,0.01,-1.16],3)); finGeo.setIndex([0,1,2]); finGeo.computeVertexNormals(); add(finGeo,dark,'manta-dorsal-fin');
  return {
    root,
    pose(time) {
      const phase = time * Math.PI * 2 / 4.8;
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) { const k = i * 3, x = rest[k], z = rest[k + 2]; p.setXYZ(i, x, rest[k + 1] + wingY(x, z, phase), z); }
      p.needsUpdate = true; geo.computeVertexNormals();
      for (let i = 0; i < ta.count; i++) { const k = i * 3, t = clamp((-tailRest[k + 2] - 0.91) / 1.89); ta.setXYZ(i, tailRest[k] + Math.sin(time * 1.05 - t * 2.2) * t * t * 0.11, tailRest[k + 1] + Math.sin(phase - t) * t * 0.018, tailRest[k + 2]); }
      ta.needsUpdate = true; tailGeo.computeVertexNormals();
    },
  };
}
