// A thin red ring drawn on the sea surface around the coral-reef life zone (corals, turtle, jellyfish; away
// from the beach sharks and manta). Its width stays ~2 screen pixels at any zoom: the fragment shader measures
// the distance to the circle and compares it with the screen-space derivative (fwidth) of that distance.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, vec3, vec2, float, length, fwidth, abs, max, smoothstep, Discard, positionLocal, positionWorld,
} from 'three/tsl';
import { waveHeightNode } from './waves.js';
import { uniforms } from '../render/optics.js';

/** centre / radius (m) of the reef zone: covers every bommie, the turtle's loop and the jellyfish cluster */
export const REEF_MARKER = { x: -6, z: -16, radius: 56 };

export function createReefMarker() {
  const center = uniform(new THREE.Vector2(REEF_MARKER.x, REEF_MARKER.z));
  const radius = uniform(REEF_MARKER.radius);

  const pad = 3;
  const size = (REEF_MARKER.radius + pad) * 2;
  const geometry = new THREE.PlaneGeometry(size, size, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(REEF_MARKER.x, 0, REEF_MARKER.z);
  geometry.computeBoundingSphere();

  // The marker rides the same swell as the reef surface, a little above it so it never z-fights.
  const positionNode = Fn(() => {
    const p = positionLocal;
    const y = waveHeightNode(p.xz, uniforms.time).add(0.12);
    return vec3(p.x, y, p.z);
  })();

  // Distance from the circle edge in world metres; fwidth() turns it into screen pixels.
  const dist = length(positionWorld.xz.sub(center)).sub(radius);
  const px = abs(dist).div(max(fwidth(dist), float(1e-5)));
  // ~2 px stroke: solid inside 0.6 px from the centreline, fading out by 1.0 px.
  const alpha = smoothstep(1.0, 0.6, px);

  const material = new THREE.MeshBasicNodeMaterial();
  material.side = THREE.DoubleSide;
  material.transparent = true;
  material.depthWrite = false;
  material.fog = false;
  material.positionNode = positionNode;
  material.colorNode = Fn(() => {
    Discard(px.greaterThan(1.5));
    return vec3(1, 0, 0);
  })();
  material.opacityNode = alpha;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'reef-marker';
  mesh.renderOrder = 6;
  mesh.frustumCulled = false;

  return {
    mesh,
    update(dt, time, camera) {
      // like the island's water: a surface mark is only meaningful seen from above the water
      mesh.visible = camera.position.y > -1.6;
    },
  };
}
