// Procedural manta rays and a GLB yacht: one manta
// cruises beside the shallow blacktips by the island, the other near the turtle's
// deep loop off the reef, and the yacht steams a slow loop around the island with a
// Kelvin wake trailing behind it.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createMantaModel } from './manta-model.js';
import { waveHeight } from '../world/waves.js';
import { seabed, ISLAND } from '../world/layout.js';
import { islandShore } from '../world/island.js';
import { wakePos, wakeDir } from '../world/surface.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function makeManta({ center, radius, speed, phase, bob, wingspan }) {
  const model = createMantaModel();
  const holder = model.root;
  holder.scale.setScalar(wingspan / 4.4);
  holder.rotation.order = 'YXZ';
  holder.position.copy(center);
  let animationTime = phase;
  model.pose(animationTime);
  return {
    holder,
    update(dt, time) {
      animationTime += dt;
      if (dt > 0) model.pose(animationTime);
      const a = phase + time * speed;
      const x = center.x + Math.cos(a) * radius;
      const z = center.z + Math.sin(a) * radius;
      const y = Math.max(seabed(x, z) + 1.0, Math.min(-0.9, center.y + Math.sin(time * 0.5 + phase) * bob));
      holder.position.set(x, y, z);
      holder.rotation.set(0, Math.atan2(-Math.sin(a), Math.cos(a)), Math.sin(time * 0.55 + phase) * 0.12);
    },
  };
}

function makeYacht(source, { islandX, islandZ, radius, speed, angle0, length }) {
  const holder = new THREE.Group();
  const inner = source;
  let box = new THREE.Box3().setFromObject(inner);
  let size = box.getSize(V());
  // long axis to +X
  if (size.z > size.x) {
    inner.rotation.y = Math.PI / 2;
    inner.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(inner);
    size = box.getSize(V());
  }
  const mid = box.getCenter(V());
  const s = length / Math.max(size.x, 0.001);
  inner.position.set(-mid.x, -box.min.y, -mid.z);
  holder.scale.setScalar(s);
  holder.add(inner);
  inner.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const m = o.material;
    if (m) {
      m.side = THREE.FrontSide;
      if (m.transparent) m.depthWrite = false;
    }
  });
  // Draft: keel sits 0.35m under the waterline, leaving the stern and swim
  // platform clear of the water (it used to sink with a 0.8m draft).
  const draft = 0.35;
  holder.position.set(islandX + Math.cos(angle0) * radius, -draft, islandZ + Math.sin(angle0) * radius);
  const base = new THREE.Quaternion();
  const yAxis = V(0, 1, 0);
  const tilt = new THREE.Quaternion();
  const euler = new THREE.Euler();
  return {
    holder,
    /** Place a metre-scaled object on the deck: (x, y, z) in metres from the boat's origin. */
    attach(object, x, y, z, ry = 0) {
      const wrap = new THREE.Group();
      wrap.scale.setScalar(1 / s);
      wrap.position.set(x / s, y / s, z / s);
      wrap.rotation.y = ry;
      wrap.add(object);
      holder.add(wrap);
      return wrap;
    },
    update(dt, time) {
      // a steady counter-clockwise lap around the island
      const a = angle0 + (time * speed) / radius;
      const x = islandX + Math.cos(a) * radius;
      const z = islandZ + Math.sin(a) * radius;
      const dirX = -Math.sin(a), dirZ = Math.cos(a);
      const h = waveHeight(x, z, time);
      holder.position.set(x, -draft + h * 0.8, z);
      const sx = (waveHeight(x + 2, z, time) - waveHeight(x - 2, z, time)) / 4;
      const sz = (waveHeight(x, z + 2, time) - waveHeight(x, z - 2, time)) / 4;
      euler.set(sz * 0.45, 0, -sx * 0.45);
      tilt.setFromEuler(euler);
      // the model's bow points along -X, so face it the other way along the tangent
      base.setFromAxisAngle(yAxis, Math.atan2(-dirZ, dirX) + Math.PI);
      holder.quaternion.copy(tilt).multiply(base);
      wakePos.value.set(x, z);
      wakeDir.value.set(dirX, dirZ);
    },
  };
}

export async function createGlbFauna() {
  const group = new THREE.Group();
  group.name = 'glb-fauna';
  const loader = new GLTFLoader();
  const parts = [];

  // 1) beside the shallow blacktips off the island's reef-facing beach
  const beachAngle = Math.atan2(-14 - ISLAND.z, -6 - ISLAND.x) + 0.16;
  const shore = islandShore(beachAngle);
  const nearSharkCentre = V(
    ISLAND.x + Math.cos(beachAngle) * (shore + 22),
    -2.3,
    ISLAND.z + Math.sin(beachAngle) * (shore + 22),
  );
  const mantaShallow = makeManta({
    center: nearSharkCentre, radius: 8, speed: 0.34, phase: 0.4, bob: 0.35, wingspan: 4.4,
  });
  group.add(mantaShallow.holder);
  parts.push(mantaShallow);

  // 2) near the turtle's deeper loop on the west side of the reef
  const mantaDeep = makeManta({
    center: V(-18, -3.6, -30), radius: 10, speed: 0.28, phase: 2.4, bob: 0.4, wingspan: 4.6,
  });
  group.add(mantaDeep.holder);
  parts.push(mantaDeep);

  try {
    const yachtGltf = await loader.loadAsync('/model/small_yacht.glb');
    // moored off the water-villa jetty on the island's east side
    // Steams a slow loop around the island, outside the water-villa jetty (radius 115m).
    const yacht = makeYacht(yachtGltf.scene, {
      islandX: ISLAND.x, islandZ: ISLAND.z, radius: 115, speed: 5.2, angle0: 0.844, length: 12,
    });
    group.add(yacht.holder);
    parts.push(yacht);
  } catch (error) {
    console.warn('[glb] yacht load failed', error);
  }

  return {
    group,
    yacht: parts.find((p) => p.attach) ?? null,
    update(dt, time) {
      for (const p of parts) p.update(dt, time);
    },
  };
}
