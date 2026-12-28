// Regression: sample the real runtime rig at 60 Hz through sit-to-stand -> walk -> idle.
// No renderer needed: the test checks world-space hips, not just holder coordinates.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { launch, bye, onExit } from './gpu.mjs';

const server = await createServer({ server: { port: 0, hmr: false }, logLevel: 'error' });
await server.listen();
onExit(() => server.close());
const { page } = await launch({ width: 400, height: 225, timeout: 120000 });
await page.goto(server.resolvedUrls.local[0] + 'scripts/blank.html');
const result = await page.evaluate(async () => {
  const T = await import('/node_modules/three/build/three.webgpu.js');
  const { GLTFLoader } = await import('/node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  const { createSashaChoreography } = await import('/src/world/sasha-choreography.js');
  const report = await fetch('/model/runtime/beach-report.json').then((r) => r.json());
  const gltf = await new GLTFLoader().loadAsync(report.sasha.url);
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const box = new T.Box3().setFromObject(scene), center = box.getCenter(new T.Vector3());
  const scale = 1.64 / box.getSize(new T.Vector3()).y;
  const inner = new T.Group();
  inner.add(scene);
  inner.position.set(-center.x, -box.min.y, -center.z);
  const holder = new T.Group();
  holder.scale.setScalar(scale);
  holder.add(inner);
  const mixer = new T.AnimationMixer(scene);
  const choreography = createSashaChoreography(gltf, { holder, inner, mixer, scale });
  const hips = scene.getObjectByName('DEF-spine');
  let previous = null, maxStep = 0, samples = 0;
  for (let i = 0; i <= (choreography.duration * 2 + 0.4) * 60; i++) {
    const t = i / 60;
    choreography.update(t);
    holder.updateMatrixWorld(true);
    const p = hips.getWorldPosition(new T.Vector3());
    const phase = t % choreography.duration;
    if (previous && (phase > choreography.duration - 4 || (t > 1 && phase < 0.4))) {
      maxStep = Math.max(maxStep, Math.hypot(p.x - previous.x, p.z - previous.z));
      samples++;
    }
    previous = p;
  }
  return { duration: choreography.duration, maxStep, samples };
});
assert.ok(result.samples > 400, 'both return transitions were sampled');
assert.ok(result.maxStep < 0.08, 'return must not teleport (old code jumped 0.64 m in one frame)');
console.log('Sasha return continuity:', result);
await bye(0);
