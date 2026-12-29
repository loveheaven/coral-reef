// Imported coconut palms from the ported island's own coconut.glb (meshopt + KTX2),
// placed where a few procedural palms were cleared: some straight, some leaning.
import * as THREE from 'three/webgpu';
import { IMPORTED_PALM_SPOTS } from './island.js';
import { loadGLTF } from '../island/core/Assets.ts';

const VARIANTS = ['coconut_a_lod0', 'coconut_b_lod0', 'coconut_c_lod0', 'coconut_d_lod0'];

export async function createGlbPalms() {
  const group = new THREE.Group();
  group.name = 'glb-palms';
  try {
    const gltf = await loadGLTF('assets/veg/palms/coconut.glb');
    gltf.scene.updateMatrixWorld(true);
    const templates = new Map();
    const templateFor = (name) => {
      let entry = templates.get(name);
      if (entry) return entry;
      const src = gltf.scene.getObjectByName(name);
      if (!src) return null;
      const node = src.clone(true);
      node.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
      });
      const template = new THREE.Group();
      template.add(node);
      template.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(template);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      // Base of the trunk at y=0, centred on x/z, so each spot can scale by height.
      node.position.x -= center.x;
      node.position.y -= box.min.y;
      node.position.z -= center.z;
      template.updateMatrixWorld(true);
      entry = { template, height: Math.max(size.y, 0.001) };
      templates.set(name, entry);
      return entry;
    };
    IMPORTED_PALM_SPOTS.forEach((spot, index) => {
      const tpl = templateFor(VARIANTS[index % VARIANTS.length]);
      if (!tpl) return;
      const holder = new THREE.Group();
      holder.position.set(spot.x, spot.y - 0.1, spot.z);
      holder.scale.setScalar(spot.height / tpl.height);
      holder.rotation.order = 'YXZ';
      holder.rotation.set(spot.lean, spot.yaw, spot.lean * 0.45);
      holder.add(tpl.template.clone(true));
      group.add(holder);
    });
  } catch (error) {
    console.warn('[glb] palm load failed', error);
  }
  return { group };
}
