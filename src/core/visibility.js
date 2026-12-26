// Shared camera visibility ranges for small actors, boats, and underwater systems.
import * as THREE from 'three/webgpu';

export const VIEW_RANGE = Object.freeze({
  tiny: 55,
  small: 75,
  actor: 85,
  seated: 150,
  boat: 260,
  egret: 85,
  crab: 75,
  walker: 85,
  swimmer: 85,
  underwater: 95,
  underwaterAbove: 45,
  manta: 220,
  mantaAbove: 65,
  turtle: 140,
  turtleAbove: 65,
  fish: 45,
  fishAbove: 40,
  fishOverview: 500,
  school: 48,
  schoolAbove: 30,
  schoolCompute: 60,
  particles: 32,
});

/** Per-frame camera/frustum snapshot shared by every system in the update loop. */
export function createVisibility() {
  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const eye = new THREE.Vector3();
  return {
    camera: null,
    position: eye,
    aboveWater: true,
    overviewMix: 0,
    aerial: false,
    update(camera, overviewMix = 0) {
      this.camera = camera || null;
      this.overviewMix = overviewMix;
      this.aerial = overviewMix > 0.5;
      if (!camera) {
        this.aboveWater = true;
        return this;
      }
      camera.updateMatrixWorld();
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix, camera.coordinateSystem);
      eye.copy(camera.position);
      this.aboveWater = camera.position.y > -1.6;
      return this;
    },
    inFrustum(point, radius = 0) {
      if (!this.camera) return true;
      sphere.set(point, Math.max(radius, 0.5));
      return frustum.intersectsSphere(sphere);
    },
    distanceSq(point) {
      if (!this.camera) return 0;
      const dx = point.x - eye.x, dy = point.y - eye.y, dz = point.z - eye.z;
      return dx * dx + dy * dy + dz * dz;
    },
    visible(point, range, { radius = 0, frustum: useFrustum = true } = {}) {
      if (!this.camera) return true;
      if (this.distanceSq(point) > range * range) return false;
      return !useFrustum || this.inFrustum(point, radius);
    },
  };
}
