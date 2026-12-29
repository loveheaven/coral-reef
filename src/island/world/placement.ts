/**
 * Where the island-project island sits in the coral-reef world. It replaces the coral-reef islet at (285, 120):
 * the island is rotated 180 degrees about y (its east spawn beach then faces west, toward the reef) and moved east
 * into open water. The island keeps its authored 1:1 scale, so world = (x - localX, y, z - localZ).
 */
import * as THREE from 'three/webgpu';
import { vec2, vec3, cameraPosition, type N } from '../core/tsl';

export const ISLAND_PLACEMENT = { x: 1121.213, z: -281.213 };

/** world xz -> island-local xz (as a TSL vec2: placement offset minus world xz) */
export function islandXZ(worldXZ: N): N {
  return vec2(ISLAND_PLACEMENT.x, ISLAND_PLACEMENT.z).sub(worldXZ);
}

/** a world point (TSL vector) in island-local coordinates (rotation 180 about y + offset, 1:1 scale) */
export function islandPoint(worldPos: N): N {
  const l = islandXZ(worldPos.xz);
  return vec3(l.x, worldPos.y, l.y);
}

/** the shader camera position in island-local coordinates */
export function islandCamera(): N {
  return islandPoint(cameraPosition);
}

/** world xz -> island-local xz (CPU) */
export function toIslandLocal(x: number, z: number): [number, number] {
  return [ISLAND_PLACEMENT.x - x, ISLAND_PLACEMENT.z - z];
}

/** island-local xz -> world xz (CPU) */
export function toWorldXZ(lx: number, lz: number): [number, number] {
  return [ISLAND_PLACEMENT.x - lx, ISLAND_PLACEMENT.z - lz];
}

/** a camera proxy in island space, for the CPU-side culling and streaming that work in island coordinates */
export function createLocalCamera(): THREE.PerspectiveCamera {
  return new THREE.PerspectiveCamera();
}
const qTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
export function updateLocalCamera(proxy: THREE.PerspectiveCamera, camera: THREE.PerspectiveCamera) {
  proxy.fov = camera.fov;
  proxy.aspect = camera.aspect;
  proxy.near = camera.near;
  proxy.far = camera.far;
  (proxy as unknown as { coordinateSystem: number }).coordinateSystem = camera.coordinateSystem;
  (proxy as unknown as { _reversedDepth: boolean })._reversedDepth = (camera as unknown as { _reversedDepth: boolean })._reversedDepth;
  proxy.position.set(ISLAND_PLACEMENT.x - camera.position.x, camera.position.y, ISLAND_PLACEMENT.z - camera.position.z);
  // world -> island local rotation: R_y(pi)^-1 * q_world (R_y(pi)^-1 = R_y(pi))
  proxy.quaternion.copy(qTurn).multiply(camera.quaternion);
  proxy.updateProjectionMatrix();
  proxy.updateMatrixWorld(true);
  proxy.matrixWorldInverse.copy(proxy.matrixWorld).invert();
}
