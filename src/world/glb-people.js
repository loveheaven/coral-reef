// The artist's GLB people: the two seated ones on the yacht's sunpad, the rest
// standing/walking on the sand, and the Russian swimmer's offshore circuit.
import * as THREE from 'three/webgpu';
import { VIEW_ANGULAR } from '../core/visibility.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { beachLoungerSpot, islandDeckAt, islandGroundAt, islandShore } from './island.js';
import { ISLAND } from './layout.js';
import { createSwimRoute } from './swim-route.js';
import { waveHeight } from './waves.js';
import { createSashaChoreography } from './sasha-choreography.js';
import swimmerAsset from '../../model/runtime/report.json';
import seatedAsset from '../../model/runtime/seated-report.json';
import beachAssets from '../../model/runtime/beach-report.json';
import nathanMobileAsset from '../../model/runtime/nathan-report.json';
import { IS_TOUCH } from '../core/config.js';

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

function prepare(gltf, height, { patch = false, rotate = false, flip = false, upright = false, animation } = {}) {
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

  const animated = !!gltf.animations?.length;
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = !animated;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.transparent) m.depthWrite = false;
    }
  });

  let mixer = null, action = null;
  if (gltf.animations?.length) {
    mixer = new THREE.AnimationMixer(scene);
    const clip = animation ? THREE.AnimationClip.findByName(gltf.animations, animation) : gltf.animations[0];
    if (!clip) throw new Error('Missing animation: ' + animation);
    action = mixer.clipAction(clip);
    action.play();
  }
  return { holder, mixer, scale, inner, action, height };
}

export async function createGlbPeople(yacht) {
  const group = new THREE.Group();
  group.name = 'glb-people';
  const parts = [];
  const surfaceParts = [], surfaceHolders = [];
  const farScratch = new THREE.Vector3();
  const addSurface = (person, holder, size) => {
    surfaceParts.push(person);
    surfaceHolders.push({ holder, size });
  };
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const spot = beachLoungerSpot();
  const outX = Math.cos(spot.a), outZ = Math.sin(spot.a);
  const tanX = -Math.sin(spot.a), tanZ = Math.cos(spot.a);

  // --- seated on the yacht's aft sunpad ---
  const seated = [
    // Loaded orientation is already upright sitting with legs spread; skip the auto-stand-up rotation.
    { url: seatedAsset.url, height: 0.85, x: -2.7, y: 2.06, z: 0.04, ry: -Math.PI / 2, upright: true },
    // stern cockpit bench/sofa, facing the yacht's left side (model +Z), moved 1m toward the bow
    { url: beachAssets.floral_bikini_seated.url, height: 0.95, x: 2.9, y: 0.97, z: -0.6, ry: 0 },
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
        addSurface(person, person.holder, person.height);
      } catch (error) {
        console.warn('[glb] seated person failed', p.url, error);
      }
    }
  }

  // --- Nathan walks a continuous loop around the island's beach ---
  let walker = null;
  try {
    const gltf = await loader.loadAsync(IS_TOUCH ? nathanMobileAsset.url : '/model/nathan_animated_003_-_walking_3d_man.glb');
    walker = prepare(gltf, 1.78);
    group.add(walker.holder);
    parts.push(walker);
    addSurface(walker, walker.holder, walker.height);
  } catch (error) {
    console.warn('[glb] walker failed', error);
  }

  // --- around the beach loungers ---
  const beach = [
    { url: beachAssets.teal_bikini_model.url, height: 1.67, along: 1.1, sea: -0.9, yaw: 0.4, patch: false },
    // Sasha faces local +Z: rotate her toward the same sea direction as the loungers.
    { name: 'sasha', url: beachAssets.sasha.url, height: 1.64, along: 2.5, sea: 0.2, yaw: Math.atan2(outX, outZ), upright: true },
  ];
  let sasha = null;
  for (const p of beach) {
    try {
      const gltf = await loader.loadAsync(p.url);
      if (p.patch) await patchSpecGloss(gltf);
      const person = prepare(gltf, p.height, { upright: p.upright });
      if (p.name) person.holder.name = p.name;
      const x = spot.x + tanX * p.along + outX * p.sea;
      const z = spot.z + tanZ * p.along + outZ * p.sea;
      const y = islandGroundAt(x, z);
      person.holder.position.set(x, y, z);
      person.holder.rotation.y = p.yaw;
      group.add(person.holder);
      parts.push(person);
      if (p.name === 'sasha') {
        // Her 18 clips are a timed timetable, not one looping action.
        sasha = createSashaChoreography(gltf, person);
        surfaceHolders.push({ holder: person.holder, size: person.height });
      } else {
        addSurface(person, person.holder, person.height);
      }
    } catch (error) {
      console.warn('[glb] beach person failed', p.url, error);
    }
  }

  // --- standing on the straight villa boardwalk near the breakwater ring centre ---
  try {
    const gltf = await loader.loadAsync(beachAssets.emerald_green_bikini.url);
    await patchSpecGloss(gltf);
    const person = prepare(gltf, 1.66);
    const x = ISLAND.x + 7, z = ISLAND.z + 153; // breakwater ring centre (trunk runs through it)
    const y = islandDeckAt(x, z);
    if (!Number.isFinite(y)) throw new Error('No boardwalk deck at ring centre');
    person.holder.position.set(x, y, z);
    person.holder.rotation.y = 0; // face +Z along the straight boardwalk toward the breakwater
    group.add(person.holder);
    parts.push(person);
    addSurface(person, person.holder, person.height);
  } catch (error) {
    console.warn('[glb] boardwalk person failed', error);
  }

  // Root motion belongs to the route, not the clip (which also advances its hips).
  // Re-anchor at the pelvis each frame to avoid double travel and loop snapping.
  let russian = null;
  const swimRoute = createSwimRoute(), swimPosition = V3(), swimTangent = V3(), hipOffset = V3(), headPosition = V3();
  try {
    const gltf = await loader.loadAsync(swimmerAsset.url);
    russian = prepare(gltf, 1.76, { animation: 'Swim', upright: true });
    russian.holder.name = 'russian-swimmer';
    russian.holder.rotation.order = 'YXZ';
    russian.hip = gltf.scene.getObjectByName('CC_Base_Hip_02');
    russian.head = gltf.scene.getObjectByName('CC_Base_Head_038');
    if (!russian.hip || !russian.head) throw new Error('Missing Russian hip/head bone');
    russian.holder.userData.routeDuration = swimRoute.duration;
    russian.holder.userData.animation = 'Swim';
    group.add(russian.holder);
    parts.push(russian);
  } catch (error) {
    russian = null;
    console.warn('[glb] Russian swimmer failed', error);
  }
  const updateSwimmer = (time) => {
    if (!russian) return;
    const { holder, inner, hip } = russian;
    holder.updateMatrixWorld(true);
    holder.worldToLocal(hip.getWorldPosition(hipOffset));
    inner.position.sub(hipOffset);
    swimRoute.sample(time, swimPosition, swimTangent);
    holder.position.copy(swimPosition);
    holder.rotation.set(-Math.asin(swimTangent.y), Math.atan2(swimTangent.x, swimTangent.z), 0);
    holder.updateMatrixWorld(true);
    // Float at the head rather than holding the pelvis at a fixed depth.
    // The head joint sits just under the surface; the skull/back of head emerges.
    russian.head.getWorldPosition(headPosition);
    holder.position.y += waveHeight(headPosition.x, headPosition.z, time) - 0.035 - headPosition.y;
    holder.updateMatrixWorld(true);
  };
  if (russian) { russian.mixer.update(0); updateSwimmer(0); }

  const WALK_INLAND = 2.8;
  const WALK_SPEED = 1.05;
  const WALK_START = 2.2;
  let walkRadius = 50;
  let walkerShown = false, walkerAcc = 0, russianShown = false, russianAcc = 0;
  return {
    group,
    update(dt, time, camera, view) {
      const cam = view?.camera?.position ?? camera?.position;
      const above = view ? view.aboveWater : (!cam || cam.y > -1.6);
      if (above) {
        for (const record of surfaceHolders) {
          record.holder.getWorldPosition(farScratch);
          record.holder.visible = view
            ? view.visibleSize(farScratch, record.size, { radius: Math.max(record.size * 0.5, 0.6) })
            : true;
        }
        if (walker) {
          updateWalker(time);
          const dist2 = cam ? walker.holder.position.distanceToSquared(cam) : 0;
          const visible = view
            ? view.visibleSize(walker.holder.position, walker.height, { radius: 1.2 })
            : true;
          walker.holder.visible = visible;
          if (visible) {
            if (!walkerShown) {
              walkerShown = true;
              walkerAcc = 0;
              if (walker.action) walker.mixer.setTime(time % walker.action.getClip().duration);
            } else if (view ? view.apparent(walker.holder.position, walker.height) >= VIEW_ANGULAR.near : dist2 <= 45 * 45) {
              walker.mixer.update(dt);
            } else {
              walkerAcc += dt;
              if (walkerAcc >= 1 / 12) { walker.mixer.update(walkerAcc); walkerAcc = 0; }
            }
          } else walkerShown = false;
        }
        for (const p of surfaceParts) {
          if (p.action && p.holder.visible && p.holder !== walker?.holder) p.mixer.update(dt);
        }
        if (sasha) sasha.update(time);
      } else {
        for (const { holder } of surfaceHolders) holder.visible = false;
        walkerShown = false;
      }
      if (russian) {
        swimRoute.sample(time, swimPosition, swimTangent);
        const dist2 = cam ? swimPosition.distanceToSquared(cam) : 0;
        const visible = view
          ? view.visibleSize(swimPosition, russian.height, { radius: 1.5 })
          : true;
        russian.holder.visible = visible;
        if (visible) {
          if (!russianShown) {
            russianShown = true;
            russianAcc = 0;
            if (russian.action) russian.mixer.setTime(time % russian.action.getClip().duration);
            updateSwimmer(time);
          } else if (view ? view.apparent(swimPosition, russian.height) >= VIEW_ANGULAR.near : dist2 <= 45 * 45) {
            russian.mixer.update(dt);
            updateSwimmer(time);
          } else {
            russianAcc += dt;
            if (russianAcc >= 1 / 12) {
              russian.mixer.update(russianAcc);
              updateSwimmer(time);
              russianAcc = 0;
            }
          }
        } else russianShown = false;
      }
    },
  };

  function updateWalker(time) {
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
  }
}
