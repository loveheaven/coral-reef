// Two GLB crabs on the beach next to the loungers (model/), both playing their clips.
import * as THREE from 'three/webgpu';
import { VIEW_ANGULAR } from '../core/visibility.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { texture, uv } from 'three/tsl';
import { beachLoungerSpot, islandGroundAt } from './island.js';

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

function prepareCrab(gltf, width) {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const s = width / Math.max(size.x, size.z, 0.001);
  scene.position.set(-center.x, -box.min.y, -center.z);
  const holder = new THREE.Group();
  holder.scale.setScalar(s);
  holder.add(scene);
  let mixer = null, action = null;
  if (gltf.animations?.length) {
    mixer = new THREE.AnimationMixer(scene);
    action = mixer.clipAction(gltf.animations[0]);
    action.timeScale = 1;
    action.play();
  }
  scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
  return { holder, mixer, action, duration: action?.getClip().duration ?? 0 };
}

export async function createGlbCrabs() {
  const group = new THREE.Group();
  group.name = 'glb-crabs';
  const parts = [];
  const loader = new GLTFLoader();
  const spot = beachLoungerSpot();
  const outX = Math.cos(spot.a), outZ = Math.sin(spot.a);       // seaward
  const tanX = -Math.sin(spot.a), tanZ = Math.cos(spot.a);      // along the beach

  // places relative to the lounger spot: (along, inward from lounger line)
  const places = [
    { url: '/model/dancing_crab_-_uca_mjoebergi.glb', width: 0.6, along: 2.3, inland: 0.4, yaw: 0.8,
      patch: true, hideFloor: true, timeScale: 1 },
    { url: '/model/japanese_freshwater_crab.glb', width: 0.5, along: -2.1, inland: -1.0, yaw: 2.4,
      patch: false, hideFloor: false, timeScale: 0.8 },
  ];

  for (const place of places) {
    try {
      const gltf = await loader.loadAsync(place.url);
      if (place.patch) await patchSpecGloss(gltf);
      if (place.hideFloor) {
        const floor = [];
        gltf.scene.traverse((o) => {
          if (!o.isMesh) return;
          const nm = o.material?.name || '';
          if (/AOF/i.test(nm)) floor.push(o);
          else if (o.material) o.material.side = THREE.DoubleSide;
        });
        for (const o of floor) o.removeFromParent();
      }
      if (!place.patch) {
        // KHR_materials_unlit loads as MeshBasicMaterial: rebuild as a lit node material
        gltf.scene.traverse((o) => {
          if (!o.isMesh) return;
          const old = o.material;
          const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.72 });
          if (old?.map) m.colorNode = texture(old.map, uv());
          else m.colorNode = old?.color ?? 0x8a6a4a;
          o.material = m;
        });
      }
      const crab = prepareCrab(gltf, place.width);
      const x = spot.x + tanX * place.along + outX * place.inland;
      const z = spot.z + tanZ * place.along + outZ * place.inland;
      const y = islandGroundAt(x, z);
      crab.holder.position.set(x, y, z);
      crab.holder.rotation.y = place.yaw;
      crab.x = x; crab.y = y; crab.z = z; crab.size = place.width;
      if (crab.action) crab.action.timeScale = place.timeScale;
      group.add(crab.holder);
      parts.push(crab);
    } catch (error) {
      console.warn('[glb] crab load failed', place.url, error);
    }
  }

  return {
    group,
    update(dt, time, camera, view) {
      const above = view ? view.aboveWater : (!camera || camera.position.y > -1.6);
      if (!above) { group.visible = false; return; }
      group.visible = true;
      const cam = view?.camera?.position ?? camera?.position;
      for (const p of parts) {
        const dx = cam ? p.x - cam.x : 0, dy = cam ? p.y - cam.y : 0, dz = cam ? p.z - cam.z : 0;
        const d2 = dx * dx + dy * dy + dz * dz;
        const visible = view
          ? view.visibleSize(p.holder.position, p.size, { radius: p.size })
          : true;
        p.holder.visible = visible;
        if (!visible) { p.shown = false; continue; }
        if (!p.mixer) continue;
        if (!p.shown) {
          p.shown = true;
          p.acc = 0;
          if (p.action) p.mixer.setTime(time % p.duration);
        } else if (view ? view.apparent(p.holder.position, p.size) >= VIEW_ANGULAR.near : d2 <= 30 * 30) {
          p.mixer.update(dt);
        } else {
          p.acc = (p.acc ?? 0) + dt;
          if (p.acc >= 1 / 12) { p.mixer.update(p.acc); p.acc = 0; }
        }
      }
    },
  };
}
