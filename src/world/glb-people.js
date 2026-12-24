// The artist's GLB people: the two seated ones on the yacht's sunpad, the rest
// standing/walking on the sand around the beach loungers.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beachLoungerSpot, islandGroundAt, islandShore } from './island.js';
import { ISLAND } from './layout.js';

const V3 = () => new THREE.Vector3();

async function patchSpecGloss(gltf) {
  const json = gltf.parser.json;
  for (let i = 0; i < (json.materials?.length ?? 0); i++) {
    const def = json.materials[i];
    const ext = def.extensions?.KHR_materials_pbrSpecularGlossiness;
    if (!ext) continue;
    const diffuseIndex = ext.diffuseTexture?.index;
    const gloss = ext.glossinessFactor ?? 0.5;
    let tex = null;
    if (diffuseIndex !== undefined) {
      tex = await gltf.parser.getDependency('texture', diffuseIndex);
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m.name !== def.name) continue;
        m.roughness = Math.max(0.05, 1 - gloss);
        m.metalness = 0;
        if (tex) { m.map = tex; m.color?.set?.(0xffffff); }
        m.needsUpdate = true;
      }
    });
  }
}

function prepare(gltf, height, { patch = false, rotate = false, flip = false, upright = false } = {}) {
  const scene = gltf.scene;
  if (flip) scene.rotation.x += Math.PI / 2;
  scene.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(scene);
  let size = box.getSize(V3());
  // some Sketchfab exports lie along Z or X: stand the model up before fitting
  if (!flip && !upright && size.y < size.z * 1.1) {
    scene.rotation.x = -Math.PI / 2;
    scene.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(scene);
    size = box.getSize(V3());
  }
  if (!flip && !upright && size.y < size.x * 0.8) {
    scene.rotation.z = Math.PI / 2;
    scene.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(scene);
    size = box.getSize(V3());
  }
  const center = box.getCenter(V3());
  const scale = height / Math.max(size.y, 1e-4);
  const inner = new THREE.Group();
  inner.add(scene);
  inner.position.set(-center.x, -box.min.y, -center.z);
  const holder = new THREE.Group();
  holder.scale.setScalar(scale);
  holder.add(inner);

  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.transparent) m.depthWrite = false;
    }
  });

  const mixer = new THREE.AnimationMixer(scene);
  if (gltf.animations?.length) {
    const action = mixer.clipAction(gltf.animations[0]);
    action.play();
  }
  return { holder, mixer, scale };
}

export async function createGlbPeople(yacht) {
  const group = new THREE.Group();
  group.name = 'glb-people';
  const parts = [];
  const loader = new GLTFLoader();
  const spot = beachLoungerSpot();
  const outX = Math.cos(spot.a), outZ = Math.sin(spot.a);
  const tanX = -Math.sin(spot.a), tanZ = Math.cos(spot.a);

  // --- seated on the yacht's aft sunpad ---
  const seated = [
    // Loaded orientation is already upright sitting with legs spread; skip the auto-stand-up rotation.
    { url: '/model/bikini_woman_seated.glb', height: 0.85, x: -2.7, y: 2.06, z: 0.04, ry: -Math.PI / 2, upright: true },
    // stern cockpit bench/sofa, facing the yacht's left side (model +Z), moved 1m toward the bow
    { url: '/model/floral_bikini_seated.glb', height: 0.95, x: 2.9, y: 0.97, z: -0.6, ry: 0 },
  ];
  if (yacht) {
    for (const p of seated) {
      try {
        const gltf = await loader.loadAsync(p.url);
        await patchSpecGloss(gltf);
        const person = prepare(gltf, p.height, { flip: p.flip, upright: p.upright });
        person.holder.position.set(0, 0, 0);
        const wrap = yacht.attach(person.holder, p.x, p.y, p.z, p.ry);
        wrap.rotation.order = 'YXZ';
        parts.push(person);
      } catch (error) {
        console.warn('[glb] seated person failed', p.url, error);
      }
    }
  }

  // --- Nathan walks a continuous loop around the island's beach ---
  let walker = null;
  try {
    const gltf = await loader.loadAsync('/model/nathan_animated_003_-_walking_3d_man.glb');
    walker = prepare(gltf, 1.78);
    group.add(walker.holder);
    parts.push(walker);
  } catch (error) {
    console.warn('[glb] walker failed', error);
  }

  // --- around the beach loungers ---
  const beach = [
    { url: '/model/emerald_green_bikini.glb', height: 1.66, along: -1.4, sea: -0.7, yaw: 2.3, patch: true },
    { url: '/model/teal_bikini_model.glb', height: 1.9, along: 1.1, sea: -0.9, yaw: 0.4, patch: false },
    { url: '/model/realistic_old_russian_guy_animated.glb', height: 1.85, along: 2.6, sea: -1.1, yaw: -0.3, patch: false }, // 1.85: a little shorter than the 1.9 m woman beside him
  ];
  for (const p of beach) {
    try {
      const gltf = await loader.loadAsync(p.url);
      if (p.patch) await patchSpecGloss(gltf);
      const person = prepare(gltf, p.height);
      const x = spot.x + tanX * p.along + outX * p.sea;
      const z = spot.z + tanZ * p.along + outZ * p.sea;
      const y = islandGroundAt(x, z);
      person.holder.position.set(x, y, z);
      person.holder.rotation.y = p.yaw;
      group.add(person.holder);
      parts.push(person);
    } catch (error) {
      console.warn('[glb] beach person failed', p.url, error);
    }
  }

  const WALK_INLAND = 2.8;
  const WALK_SPEED = 1.05;
  const WALK_START = 2.2;
  let walkRadius = 50;
  return {
    group,
    update(dt, time) {
      for (const p of parts) p.mixer.update(dt);
      if (!walker) return;
      // keep a steady walking pace around the shoreline
      let a = WALK_START;
      let x = 0, z = 0, r = 50;
      // advance the angle by arc length: ~speed * time along the beach
      const meanR = 50;
      const omega = WALK_SPEED / meanR;
      a = WALK_START + time * omega;
      r = Math.max(10, islandShore(a) - WALK_INLAND);
      x = ISLAND.x + Math.cos(a) * r;
      z = ISLAND.z + Math.sin(a) * r;
      const dirX = -Math.sin(a) * r - Math.cos(a) * 0; // tangent of the circle
      const dirZ = Math.cos(a) * r;
      walker.holder.position.set(x, islandGroundAt(x, z) - 0.01, z);
      walker.holder.rotation.y = Math.atan2(dirX, dirZ); // model faces +Z
      walkRadius = r;
    },
  };
}