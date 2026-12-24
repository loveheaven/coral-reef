import * as THREE from 'three/webgpu';
import { beachLoungerSpot } from './island.js';
import { seabed } from './layout.js';

// Separate outbound/return lanes, rounded at both ends; +Z follows the tangent.
export function createSwimRoute() {
  const beach = beachLoungerSpot();
  const near = new THREE.Vector3(beach.x + Math.cos(beach.a) * 28, -0.85,
    beach.z + Math.sin(beach.a) * 28);
  const curve = new THREE.CatmullRomCurve3([
    near, new THREE.Vector3(12, -1.0, -49), new THREE.Vector3(-20, -1.2, -43),
    new THREE.Vector3(-51, -1.55, -43), new THREE.Vector3(-62, -1.65, -35),
    new THREE.Vector3(-54, -1.55, -24), new THREE.Vector3(-22, -1.2, -25),
    new THREE.Vector3(9, -1.0, -32),
    new THREE.Vector3(near.x + 5, -0.85, near.z + 9),
  ], true, 'centripetal');
  curve.arcLengthDivisions = 1200;
  const speed = 1.05, length = curve.getLength();
  const ahead = new THREE.Vector3();
  return {
    duration: length / speed,
    sample(time, position, tangent) {
      const u = ((time * speed / length) % 1 + 1) % 1;
      curve.getPointAt(u, position);
      // Keep room under the torso even above the reef's rocky mounds.
      position.y = Math.max(position.y, seabed(position.x, position.z) + 1.35);
      curve.getPointAt((u + 0.002) % 1, ahead);
      ahead.y = Math.max(ahead.y, seabed(ahead.x, ahead.z) + 1.35);
      tangent.copy(ahead).sub(position).normalize();
    },
  };
}
