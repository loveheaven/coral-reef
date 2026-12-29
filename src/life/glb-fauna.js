// Two GLB models (a manta ray and a small yacht) dropped into the reef: one manta
// cruises beside the shallow blacktips by the island, the other near the turtle's
// deep loop off the reef, and the yacht steams a slow loop around the island with a
// Kelvin wake trailing behind it.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { waveHeight } from '../world/waves.js';
import { seabed, ISLAND } from '../world/layout.js';
import { islandShore } from '../world/island.js';
import { wakePos, wakeDir } from '../world/surface.js';
import { VIEW_RANGE } from '../core/visibility.js';
import yachtAsset from '../../model/runtime/yacht-report.json';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function makeManta(source, animations, { center, radius, speed, phase, bob, wingspan }) {
  const holder = new THREE.Group();
  const inner = cloneSkeleton(source);
  const box = new THREE.Box3().setFromObject(source);
  const size = box.getSize(V()), mid = box.getCenter(V());
  const s = wingspan / Math.max(size.x, size.z);
  inner.position.set(-mid.x, -mid.y, -mid.z);
  holder.scale.setScalar(s);
  holder.add(inner);
  holder.rotation.order = 'YXZ';
  inner.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });

  const mixer = new THREE.AnimationMixer(inner);
  let action = null;
  if (animations?.length) {
    action = mixer.clipAction(animations[0]);
    action.timeScale = 0.7;
    action.play();
  }
  const pos = V(center.x, center.y, center.z);
  holder.position.copy(pos);
  return {
    holder, mixer, action, wasVisible: true,
    duration: action?.getClip().duration ?? 0,
    update(dt, time) {
      mixer.update(dt);
      const a = phase + time * speed;
      const x = center.x + Math.cos(a) * radius;
      const z = center.z + Math.sin(a) * radius;
      const y = Math.max(seabed(x, z) + 1.0, Math.min(-0.9, center.y + Math.sin(time * 0.5 + phase) * bob));
      holder.position.set(x, y, z);
      // model forward is +Z (tail at -Z)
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
    o.frustumCulled = true;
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
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const parts = [];

  try {
    const mantaGltf = await loader.loadAsync('/model/manta_ray_birostris_animated.glb');
    const anim = mantaGltf.animations;

    // The manta uses KHR_materials_pbrSpecularGlossiness, which GLTFLoader no
    // longer maps automatically; wire its diffuse texture in by hand.
    const json = mantaGltf.parser.json;
    for (let i = 0; i < (json.materials?.length ?? 0); i++) {
      const def = json.materials[i];
      const ext = def.extensions?.KHR_materials_pbrSpecularGlossiness;
      if (!ext) continue;
      const diffuseIndex = ext.diffuseTexture?.index;
      const gloss = ext.glossinessFactor ?? 0.5;
      mantaGltf.scene.traverse((o) => {
        if (!o.isMesh || o.material?.name !== def.name) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          m.roughness = Math.max(0.05, 1 - gloss);
          m.metalness = 0;
          m.side = THREE.DoubleSide;
          m.needsUpdate = true;
        }
      });
      if (diffuseIndex !== undefined) {
        const tex = await mantaGltf.parser.getDependency('texture', diffuseIndex);
        tex.colorSpace = THREE.SRGBColorSpace;
        mantaGltf.scene.traverse((o) => {
          if (!o.isMesh || o.material?.name !== def.name) return;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            m.map = tex;
            m.color?.set?.(0xffffff);
            m.needsUpdate = true;
          }
        });
      }
    }

    // 1) beside the shallow blacktips off the island's reef-facing beach
    const beachAngle = Math.atan2(-14 - ISLAND.z, -6 - ISLAND.x) + 0.16;
    const shore = islandShore(beachAngle);
    const nearSharkCentre = V(
      ISLAND.x + Math.cos(beachAngle) * (shore + 22),
      -2.3,
      ISLAND.z + Math.sin(beachAngle) * (shore + 22),
    );
    const mantaShallow = makeManta(mantaGltf.scene, anim, {
      center: nearSharkCentre, radius: 8, speed: 0.34, phase: 0.4, bob: 0.35, wingspan: 4.4,
    });
    group.add(mantaShallow.holder);
    parts.push(mantaShallow);

    // 2) near the turtle's deeper loop on the west side of the reef
    const mantaDeep = makeManta(mantaGltf.scene, anim, {
      center: V(-18, -3.6, -30), radius: 10, speed: 0.28, phase: 2.4, bob: 0.4, wingspan: 4.6,
    });
    group.add(mantaDeep.holder);
    parts.push(mantaDeep);
  } catch (error) {
    console.warn('[glb] manta load failed', error);
  }

  try {
    const yachtGltf = await loader.loadAsync(yachtAsset.url);
    // Steams a slow loop around the island (radius 115m). At the southmost pass it crosses under the
    // uniformly raised straight water-villa jetty (clear of the piles in the channel).
    const yacht = makeYacht(yachtGltf.scene, {
      islandX: ISLAND.x, islandZ: ISLAND.z, radius: 115, speed: 5.2, angle0: 0.844, length: 12,
    });
    group.add(yacht.holder);
    parts.push(yacht);
  } catch (error) {
    console.warn('[glb] yacht load failed', error);
  }

  const yacht = parts.find((p) => p.attach) ?? null;
  return {
    group,
    yacht,
    update(dt, time, camera, view) {
      const cam = view?.camera ?? camera;
      const above = view ? view.aboveWater : (!cam || cam.position.y > -1.6);
      for (const p of parts) {
        if (p === yacht) {
          const visible = above && (view ? view.visibleSize(p.holder.position, 12, { radius: 6 }) : true);
          p.holder.visible = visible;
          if (visible) p.update(dt, time);
          continue;
        }
        const range = above ? VIEW_RANGE.mantaAbove : VIEW_RANGE.manta;
        const visible = view
          ? view.visible(p.holder.position, range, { radius: 6 })
          : (!cam || p.holder.position.distanceToSquared(cam.position) <= range * range);
        p.holder.visible = visible;
        if (!visible) { p.wasVisible = false; continue; }
        if (!p.wasVisible) {
          p.wasVisible = true;
          if (p.action) p.mixer.setTime((time * 0.7) % p.duration);
          p.update(0, time);
        } else p.update(dt, time);
      }
    },
  };
}