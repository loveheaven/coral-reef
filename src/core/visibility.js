// Shared camera visibility ranges for small actors, boats, and underwater systems.
import * as THREE from 'three/webgpu';

export const VIEW_ANGULAR = Object.freeze({
  // Hide when an object is smaller than this fraction of the viewport height.
  surface: 0.006,
  // Full-rate animation update while it projects larger than this fraction.
  near: 0.02,
});

export const VIEW_RANGE = Object.freeze({
  underwater: 95,
  underwaterAbove: 45,
  manta: 140,
  mantaAbove: 65,
  turtle: 140,
  turtleAbove: 65,
  fish: 45,
  fishAbove: 40,
  shark: 140,
  sharkAbove: 65,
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
    /** Approximate projected size as a fraction of viewport height. */
    apparent(point, size) {
      if (!this.camera) return 1;
      const d = Math.sqrt(this.distanceSq(point));
      const half = Math.tan((this.camera.fov * Math.PI) / 360);
      return size / (2 * Math.max(d, 0.01) * half);
    },
    /** Size-aware visibility: large objects stay visible farther than small ones. */
    visibleSize(point, size, {
      minFraction = VIEW_ANGULAR.surface,
      maxRange = Infinity,
      radius = Math.max(size * 0.5, 0.25),
      frustum: useFrustum = true,
    } = {}) {
      if (!this.camera) return true;
      if (maxRange !== Infinity && this.distanceSq(point) > maxRange * maxRange) return false;
      if (this.apparent(point, size) < minFraction) return false;
      return !useFrustum || this.inFrustum(point, radius);
    },
  };
}
