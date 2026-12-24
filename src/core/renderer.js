// WebGPU when the browser can give it to us; otherwise three's WebGL 2 backend (the same TSL node materials,
// compute emulated with transform feedback). ?gl=1 forces WebGL 2, ?webgpu=1 refuses to run without WebGPU.
import * as THREE from 'three/webgpu';
import { FLAGS } from './config.js';

export async function createRenderer() {
  const q = new URLSearchParams(location.search);
  const forceGL = q.has('gl');
  const requireGPU = q.has('webgpu');

  let adapter = null;
  if (!forceGL && navigator.gpu) {
    try {
      adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    } catch {
      adapter = null;
    }
  }
  if (requireGPU && !adapter) throw new Error('webgpu');

  const renderer = new THREE.WebGPURenderer({
    antialias: false,
    powerPreference: 'high-performance',
    forceWebGL: forceGL || !adapter,
  });
  await renderer.init();
  const info = renderer.backend.device?.adapterInfo ?? adapter?.info ?? {};
  if (FLAGS.debug) console.log(`[${renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2'}] adapter ${info?.vendor ?? 'unknown'} ${info?.architecture ?? ''} ${info?.description ?? ''}`.trim());
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  return renderer;
}

/** Device pixel ratio capped at 2, trimmed toward 1 on very large windows, never below 1. */
export function pixelRatioFor(width, height, budget) {
  const wanted = Math.min(window.devicePixelRatio || 1, 2);
  return Math.max(1, Math.min(wanted, Math.sqrt(budget / Math.max(1, width * height))));
}
