import * as THREE from 'three/webgpu';
import { beachLoungerSpot } from './island.js';

// Separate outbound/return lanes, rounded at both ends; +Z follows the tangent.
export function createSwimRoute() {
  const beach = beachLoungerSpot();
  const near = new THREE.Vector3(beach.x + Math.cos(beach.a) * 28, -0.85,
    beach.z + Math.sin(beach.a) * 28);
  // Move 3m shoreward; keep two thirds of the previously approved loop.
  const start = new THREE.Vector3(beach.x + Math.cos(beach.a) * 9, 0,
    beach.z + Math.sin(beach.a) * 9);
  const routeScale = 1 / 3;
  const points = [
    near, new THREE.Vector3(12, -1.0, -49), new THREE.Vector3(-20, -1.2, -43),
    new THREE.Vector3(-51, -1.55, -43), new THREE.Vector3(-62, -1.65, -35),
    new THREE.Vector3(-54, -1.55, -24), new THREE.Vector3(-22, -1.2, -25),
    new THREE.Vector3(9, -1.0, -32),
    new THREE.Vector3(near.x + 5, -0.85, near.z + 9),
  ].map(p => new THREE.Vector3(start.x + (p.x - near.x) * routeScale, 0,
    start.z + (p.z - near.z) * routeScale));
  const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal');
  curve.arcLengthDivisions = 1200;
  const speed = 1.05, length = curve.getLength();
  const ahead = new THREE.Vector3();
  return {
    duration: length / speed,
    sample(time, position, tangent) {
      const u = ((time * speed / length) % 1 + 1) % 1;
      curve.getPointAt(u, position);
      curve.getPointAt((u + 0.002) % 1, ahead);
      tangent.copy(ahead).sub(position).normalize();
    },
  };
}
