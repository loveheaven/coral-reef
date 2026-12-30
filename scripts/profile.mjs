// Where a frame goes: CPU time per system, then the frame rate with one part of the picture switched off at a time.
//   REEF_UNCAPPED=1 node scripts/profile.mjs [--size 1920x1080] [--cam hero] [--built] [--query k=v]
import { launch, assertGpu, bye } from './gpu.mjs';
import { serve } from './serve.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? fallback : argv[i + 1] ?? true;
};
const [width, height] = String(opt('size', '1920x1080')).split('x').map(Number);
const cam = opt('cam', 'hero');
const rounds = Math.max(1, Number(opt('rounds', 1)));
const onlyArg = opt('only', null);
const only = onlyArg ? new Set(String(onlyArg).split(',').map((s) => s.trim().toLowerCase())) : null;

const remoteUrl = opt('url', null);
const { url } = remoteUrl ? { url: String(remoteUrl) } : await serve({ built: argv.includes('--built') });
const { page } = await launch({ width, height, timeout: 420000, ignoreHTTPSErrors: !!remoteUrl });
page.on('pageerror', (e) => console.log('pageerror', e.message));
const query = new URLSearchParams('hud=0');
argv.forEach((a, i) => { if (a === '--query') { const [k, v = '1'] = argv[i + 1].split('='); query.set(k, v); } });
const target = new URL(url);
for (const [k, v] of query) target.searchParams.set(k, v);
await page.goto(target.href, { waitUntil: 'load' });
await assertGpu(page);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 90000 });
await page.evaluate((c) => { window.__worldTaste.setCamera(c); window.__reef.swimmer.release(); }, cam);
await page.waitForTimeout(1500);

// Cost of a frame. Default: step the world by hand and wait for the GPU to finish each one.
// --raf: the real animation loop under REEF_UNCAPPED=1, median rAF interval (wall clock, what the player feels).
const useRaf = argv.includes('--raf');
const cost = useRaf
  ? (frames = 90) => page.evaluate(async (frames) => {
      const R = window.__reef;
      const raf = () => new Promise((f) => requestAnimationFrame(f));
      R.world.frozen = false;
      for (let i = 0; i < 10; i++) await raf();
      const times = [];
      let last = performance.now();
      for (let i = 0; i < frames; i++) {
        await raf();
        const now = performance.now();
        times.push(now - last);
        last = now;
      }
      times.sort((a, b) => a - b);
      return +times[times.length >> 1].toFixed(2);
    }, frames)
  : (frames = 120) => page.evaluate(async (frames) => {
      const R = window.__reef;
      const was = R.world.frozen;
      R.freeze();
      const queue = R.renderer.backend.device.queue;
      for (let i = 0; i < 20; i++) R.advance(1 / 60);
      await queue.onSubmittedWorkDone();
      const times = [];
      for (let i = 0; i < frames; i++) {
        const t = performance.now();
        R.advance(1 / 60);
        await queue.onSubmittedWorkDone();
        times.push(performance.now() - t);
      }
      R.world.frozen = was;
      times.sort((a, b) => a - b);
      return +times[times.length >> 1].toFixed(2);
    }, frames);

// ---------- CPU ----------
const cpu = await page.evaluate(() => new Promise((resolve) => {
  const R = window.__reef;
  const parts = { swimmer: R.swimmer, lights: R.lights, post: R.post, caustics: R.caustics };
  R.systems.forEach((s, i) => { parts[s.group?.name ?? s.root?.name ?? s.sprite?.name ?? s.mesh?.name ?? `system${i}`] = s; });
  const spent = {};
  const restore = [];
  for (const [name, part] of Object.entries(parts)) {
    for (const method of ['update', 'render']) {
      if (typeof part[method] !== 'function') continue;
      const original = part[method];
      const key = `${name}.${method}`;
      spent[key] = 0;
      part[method] = function (...a) { const t = performance.now(); const out = original.apply(this, a); spent[key] += performance.now() - t; return out; };
      restore.push(() => { part[method] = original; });
    }
  }
  let frames = 0;
  const wait = () => {
    if (++frames < 240) return requestAnimationFrame(wait);
    restore.forEach((f) => f());
    const out = {};
    for (const [k, v] of Object.entries(spent)) out[k] = +(v / frames).toFixed(3);
    resolve({ ...out, ...R.stats() });
  };
  requestAnimationFrame(wait);
}));
console.log('[profile] CPU ms per frame', JSON.stringify(cpu));

// ---------- the picture, one part off at a time ----------
const frames = useRaf ? Number(opt('frames', 90)) : 120;
const measure = () => cost(frames);
const showBase = await measure();
console.log(`[profile] everything on: ${showBase} ms a frame (${useRaf ? 'median rAF interval, wall clock' : 'median, GPU finished'})`);
const toggles = {
  schools: ['R.schools.group.visible = false; R._u = R.schools.update; R.schools.update = () => {}', 'R.schools.group.visible = true; R.schools.update = R._u'],
  'schools drawn (compute kept)': ['R.schools.group.traverse((o) => { if (o.isMesh) o.count = 0; })', 'R.schools.group.traverse((o) => { if (o.isMesh) o.count = o.instanceMatrix.count; })'],
  'single fish': ['R.fishes.group.visible = false', 'R.fishes.group.visible = true'],
  reef: ['R.reef.group.visible = false', 'R.reef.group.visible = true'],
  shadows: ['R.lights.sun.castShadow = false', 'R.lights.sun.castShadow = true'],
  'caustics redraw': ['R._c = R.caustics.render; R.caustics.render = () => {}', 'R.caustics.render = R._c'],
  particles: ['R.particles.sprite.visible = false; R.scene.getObjectByName("snow").visible = false', 'R.particles.sprite.visible = true; R.scene.getObjectByName("snow").visible = true'],
  surface: ['R.surface.mesh.visible = false', 'R.surface.mesh.visible = true'],
  island: ['R.island.group.visible = false', 'R.island.group.visible = true'],
  'project island': [
    'R._piUpdate = R.projectIsland.update; R.projectIsland.update = () => {}; R._piVis = R.projectIsland.group.visible; R.projectIsland.group.visible = false',
    'R.projectIsland.update = R._piUpdate; R.projectIsland.group.visible = R._piVis ?? true',
  ],
  'pi update only': [
    'R._piU = R.projectIsland.update; R.projectIsland.update = () => {}',
    'R.projectIsland.update = R._piU; R.projectIsland.group.visible = true',
  ],
  'pi draw only': [
    'R._piU = R._piU ?? R.projectIsland.update; R.projectIsland.update = function (...a) { R._piU.apply(this, a); R.projectIsland.group.visible = false; }',
    'R.projectIsland.update = R._piU; R.projectIsland.group.visible = true',
  ],
  'pi sky update': [
    'R._piSkyU = R.projectIsland.sky.update; R.projectIsland.sky.update = () => {}',
    'R.projectIsland.sky.update = R._piSkyU',
  ],
  'island water': [
    'R._iwVis = R.islandWater.mesh.visible; R.islandWater.mesh.visible = false',
    'R.islandWater.mesh.visible = R._iwVis ?? true',
  ],
  'sky background': ['R._bgNode = R.scene.backgroundNode; R.scene.backgroundNode = null', 'R.scene.backgroundNode = R._bgNode'],
  ...Object.fromEntries(['water_river', 'pool', 'falls', 'falls_veil', 'falls_mist', 'falls_splash', 'falls_boil', 'lake'].map((name) => [
    `river ${name}`,
    [
      `R._piObj = R._piObj ?? {}; R._piObj['${name}'] = R.projectIsland.group.getObjectByName('${name}'); R._piVis = R._piVis ?? {}; if (R._piObj['${name}']) { R._piVis['${name}'] = R._piObj['${name}'].visible; R._piObj['${name}'].visible = false; }`,
      `if (R._piObj?.['${name}']) R._piObj['${name}'].visible = R._piVis?.['${name}'] ?? true`,
    ],
  ])),
  ...Object.fromEntries(['terrain', 'vegetation', 'canopy', 'village', 'lighthouse', 'river', 'rockkit', 'birds', 'spray'].map((name) => [
    `pi ${name}`,
    [
      `R._piObj = R._piObj ?? {}; R._piObj['${name}'] = R.projectIsland.group.getObjectByName('${name}'); R._piVis = R._piVis ?? {}; if (R._piObj['${name}']) { R._piVis['${name}'] = R._piObj['${name}'].visible; R._piObj['${name}'].visible = false; }`,
      `if (R._piObj?.['${name}']) R._piObj['${name}'].visible = R._piVis?.['${name}'] ?? true`,
    ],
  ])),
  'glb fauna': [
    'R._gf = R.scene.getObjectByName("glb-fauna"); R._gfVis = R._gf?.visible; if (R._gf) R._gf.visible = false',
    'if (R._gf) R._gf.visible = R._gfVis ?? true',
  ],
  'glb people': [
    'R._gp = R.scene.getObjectByName("glb-people"); R._gpVis = R._gp?.visible; if (R._gp) R._gp.visible = false',
    'if (R._gp) R._gp.visible = R._gpVis ?? true',
  ],
  'glb palms': [
    'R._gpalms = R.scene.getObjectByName("glb-palms"); R._gpalmsVis = R._gpalms?.visible; if (R._gpalms) R._gpalms.visible = false',
    'if (R._gpalms) R._gpalms.visible = R._gpalmsVis ?? true',
  ],
  'glb crabs': [
    'R._gc = R.scene.getObjectByName("glb-crabs"); R._gcVis = R._gc?.visible; if (R._gc) R._gc.visible = false',
    'if (R._gc) R._gc.visible = R._gcVis ?? true',
  ],
  seabed: ['R.scene.getObjectByName("seabed").visible = false', 'R.scene.getObjectByName("seabed").visible = true'],
  'sunbeams': ['R.post.beamStrength.value = 0; R._bs = Object.getOwnPropertyDescriptor(R.post.beamStrength, "value"); Object.defineProperty(R.post.beamStrength, "value", { get: () => 0, set: () => {}, configurable: true })', 'delete R.post.beamStrength.value; R.post.beamStrength.value = 1'],
  turtle: ['R.turtle.root.visible = false', 'R.turtle.root.visible = true'],
  anemones: ['R.anemones.mesh.visible = false', 'R.anemones.mesh.visible = true'],
};
const selected = Object.entries(toggles).filter(([name]) => !only || only.has(name.toLowerCase()));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const samples = new Map(selected.map(([name]) => [name, []]));
for (let r = 0; r < rounds; r++) {
  const b0 = await measure();
  const row = [];
  for (const [name, [off, on]] of selected) {
    await page.evaluate((code) => { const R = window.__reef; eval(code); }, off);
    const f = await measure();
    await page.evaluate((code) => { const R = window.__reef; eval(code); }, on);
    row.push([name, f]);
  }
  const b1 = await measure();
  const base = (b0 + b1) / 2;
  if (rounds > 1) console.log(`[profile] round ${r + 1}/${rounds} base ${base.toFixed(2)} ms`);
  for (const [name, f] of row) samples.get(name).push({ f, base });
}
for (const [name] of selected) {
  const s = samples.get(name);
  const f = median(s.map((x) => x.f));
  const saves = median(s.map((x) => x.base - x.f));
  const base = f + saves;
  console.log(`[profile] without ${name.padEnd(30)} ${f} ms, saves ${saves.toFixed(2)} ms`);
}
await bye(0);
