// Translucent moon jellyfish (after glsl-studies fungi_marine/06): a pulsing
// see-through bell with eight radial canals, a bright rim ring, four horseshoe
// gonads and fine trailing tentacles, drifting near the turtle's deep loop.
import * as THREE from 'three/webgpu';
import { Fn, float, vec3, color, positionLocal, atan, length, pow, max, mix, smoothstep, clamp, sin, cos, dot, abs, normalView, positionViewDirection } from 'three/tsl';

const R = 0.32, H = 0.18;
const DEBUG_SCALE = 0.8;

function bellGeometry() {
  const pts = [];
  for (let i = 0; i <= 14; i++) {
    const t = (i / 14) * Math.PI * 0.5;
    pts.push(new THREE.Vector2(Math.max(0.0005, R * Math.sin(t)), H * Math.cos(t)));
  }
  for (let i = 1; i <= 6; i++) {
    const t = i / 6;
    pts.push(new THREE.Vector2(Math.max(0.0005, R * (1 - t * 0.55)), -0.015 - 0.05 * Math.sin(t * Math.PI)));
  }
  const g = new THREE.LatheGeometry(pts, 40);
  g.computeVertexNormals();
  return g;
}

function bellMaterial() {
  const m = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NormalBlending,
  });
  const p = positionLocal;
  const a = atan(p.z, p.x.add(1e-5));
  const h = clamp(p.y.div(H), 0.0, 1.0);
  const canal = pow(max(cos(a.mul(4.0)), 0.0), 36.0);
  const rim = smoothstep(0.10, 0.0, h);
  const apex = smoothstep(0.72, 1.0, h);
  // glassy, view-dependent translucency: clear in the middle, bright glancing edge
  const facing = abs(dot(normalView, positionViewDirection)).clamp(0.0, 1.0);
  const fres = pow(float(1.0).sub(facing), 2.2);
  const base = mix(color('#6fc2ff'), color('#c39bff'), smoothstep(0.05, 0.85, h));
  m.colorNode = base.mul(0.34)
    .add(vec3(0.42, 0.8, 1.0).mul(canal.mul(0.5).add(rim.mul(0.65)).add(fres.mul(0.8))))
    .add(vec3(0.65, 0.45, 0.78).mul(apex.mul(0.2)));
  m.opacityNode = float(0.07).add(canal.mul(0.32)).add(rim.mul(0.32)).add(fres.mul(0.55)).add(apex.mul(0.04)).clamp(0, 0.9);
  return m;
}

const bellGeo = bellGeometry();
const bellMat = bellMaterial();

function tentacleMaterial(hex, opacity) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.colorNode = color(hex);
  m.opacityNode = float(opacity);
  return m;
}
const tentacleMat = tentacleMaterial('#c9ecff', 0.32);
const armMat = tentacleMaterial('#e8d8ff', 0.22);

function makeJelly(hexPhase, scale) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  body.add(new THREE.Mesh(bellGeo, bellMat));

  // rim ring canal
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R * 0.975, 0.007, 6, 40), tentacleMaterial('#d6f1ff', 0.55));
  rim.rotation.x = Math.PI / 2;
  body.add(rim);

  // four horseshoe gonads under the bell
  const gonadMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  gonadMat.colorNode = color('#f3a6d2');
  gonadMat.opacityNode = float(0.62);
  const gonadGeo = new THREE.TorusGeometry(0.055, 0.011, 6, 14, Math.PI * 1.55);
  for (let k = 0; k < 4; k++) {
    const g = new THREE.Mesh(gonadGeo, gonadMat);
    const a = Math.PI / 4 + k * Math.PI / 2;
    g.position.set(Math.cos(a) * 0.07, H * 0.5, Math.sin(a) * 0.07);
    g.rotation.x = Math.PI / 2;
    g.rotation.z = a + 0.4;
    body.add(g);
  }

  // trailing marginal tentacles + four short oral arms
  const skirt = new THREE.Group();
  root.add(skirt);
  const n = 14;
  const tentacleGeo = new THREE.CylinderGeometry(0.0016, 0.0032, 0.26, 4, 1, true);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const len = 0.2 + 0.1 * ((i * 7) % 5) / 5;
    const t = new THREE.Mesh(tentacleGeo, tentacleMat);
    t.position.set(Math.cos(a) * R * 0.94, -len * 0.5, Math.sin(a) * R * 0.94);
    t.scale.y = len / 0.26;
    skirt.add(t);
  }
  const armGeo = new THREE.ConeGeometry(0.022, 0.3, 6, 1, true);
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + k * Math.PI / 2;
    const arm = new THREE.Mesh(armGeo, armMat);
    arm.position.set(Math.cos(a) * 0.035, -0.17, Math.sin(a) * 0.035);
    arm.rotation.z = Math.PI;
    skirt.add(arm);
  }

  root.scale.setScalar(scale * DEBUG_SCALE);
  root.rotation.y = hexPhase;
  return { root, body, skirt, phase: hexPhase * 3.1 };
}

export function createJellyfish() {
  const group = new THREE.Group();
  group.name = 'jellyfish';
  const spots = [
    [-22.0, -3.4, -32.0, 1.1], [-16.5, -3.9, -36.0, 0.85], [-25.5, -3.2, -26.0, 1.2],
    [-13.5, -3.6, -29.5, 0.95], [-20.0, -4.0, -23.0, 1.25], [-27.0, -3.7, -19.5, 0.9],
  ];
  const jellies = spots.map(([x, y, z, s], i) => {
    const j = makeJelly(i * 0.9, s);
    j.x = x; j.y = y; j.z = z;
    j.root.position.set(x, y, z);
    group.add(j.root);
    return j;
  });
  return {
    group,
    update(dt, time) {
      for (const j of jellies) {
        const ph = j.phase;
        j.root.position.set(
          j.x + Math.sin(time * 0.11 + ph) * 0.7,
          j.y + Math.sin(time * 0.5 + ph) * 0.16,
          j.z + Math.cos(time * 0.09 + ph) * 0.7,
        );
        const pulse = Math.sin(time * 1.55 + ph);
        j.body.scale.set(1 - 0.14 * pulse, 1 + 0.26 * pulse, 1 - 0.14 * pulse);
        const lag = Math.sin(time * 1.55 + ph - 0.9);
        j.skirt.scale.set(1 - 0.11 * lag, 1 + 0.07 * lag, 1 - 0.11 * lag);
        j.skirt.rotation.x = Math.sin(time * 0.8 + ph) * 0.07;
        j.skirt.rotation.z = Math.cos(time * 0.7 + ph) * 0.07;
        j.root.rotation.y = time * 0.05 + ph;
      }
    },
  };
}