// Imported coconut palms (palm.glb, extracted from the maldives-resort island) placed
// where a few procedural palms were cleared: some straight, some leaning.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { IMPORTED_PALM_SPOTS } from './island.js';
import palmAsset from '../../model/runtime/palm-report.json';

export async function createGlbPalms() {
  const group = new THREE.Group();
  group.name = 'glb-palms';
  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(palmAsset.url);
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
    });
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    // Base of the trunk at y=0, centred on x/z, so each spot can scale by height.
    gltf.scene.position.set(-center.x, -box.min.y, -center.z);
    const template = new THREE.Group();
    template.add(gltf.scene);
    template.updateMatrixWorld(true);
    const unitHeight = Math.max(size.y, 0.001);
    for (const spot of IMPORTED_PALM_SPOTS) {
      const inst = template.clone(true);
      const holder = new THREE.Group();
      holder.position.set(spot.x, spot.y - 0.1, spot.z);
      holder.scale.setScalar(spot.height / unitHeight);
      holder.rotation.order = 'YXZ';
      holder.rotation.set(spot.lean, spot.yaw, spot.lean * 0.45);
      holder.add(inst);
      group.add(holder);
    }
  } catch (error) {
    console.warn('[glb] palm load failed', error);
  }
  return { group };
}
