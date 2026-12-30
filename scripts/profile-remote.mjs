#!/usr/bin/env node
// Standalone remote GPU profiler for coral-reef: needs only Node + playwright (no repo/Vite).
//   node profile-remote.mjs --url https://9.134.235.92:5181/ [--cam hero,above] [--frames 180]
// Uses system Chrome (channel=chrome) when available, else Playwright Chromium.
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i < 0 ? fallback : argv[i + 1] ?? true; };
const remote = String(opt('url', 'https://9.134.235.92:5181/'));
const cams = String(opt('cam', 'hero,above')).split(',');
const frames = Number(opt('frames', 180));
const [width, height] = String(opt('size', '1600x900')).split('x').map(Number);
const headed = argv.includes('--headed');
const uncapped = !argv.includes('--capped');

const GPU_ARGS = [
  '--enable-gpu', '--enable-gpu-rasterization', '--ignore-gpu-blocklist',
  '--force_high_performance_gpu', '--enable-unsafe-webgpu',
  '--autoplay-policy=no-user-gesture-required',
  ...(uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
];

function gpuTimer() {
  const T = (window.__gpuTimer = { frame: 0, times: new Map(), draws: new Map(), passes: new Map(), open: new Map() });
  const tick = () => { T.frame++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const SIZE = 4096;
  let device = null, querySet = null, next = 0;
  const encoders = new WeakMap(), buffers = new WeakMap();
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (desc = {}) {
    const features = new Set(desc.requiredFeatures ?? []);
    if (this.features.has('timestamp-query')) features.add('timestamp-query');
    const d = await requestDevice.call(this, { ...desc, requiredFeatures: [...features] });
    if (d.features.has('timestamp-query')) { device = d; querySet = d.createQuerySet({ type: 'timestamp', count: SIZE }); }
    return d;
  };
  const createCommandEncoder = GPUDevice.prototype.createCommandEncoder;
  GPUDevice.prototype.createCommandEncoder = function (desc) {
    const e = createCommandEncoder.call(this, desc);
    if (this === device) encoders.set(e, { passes: [], seen: new Map() });
    return e;
  };
  for (const [method, kind] of [['beginRenderPass', 'render'], ['beginComputePass', 'compute']]) {
    const begin = GPUCommandEncoder.prototype[method];
    GPUCommandEncoder.prototype[method] = function (desc = {}) {
      const info = encoders.get(this);
      if (!info) return begin.call(this, desc);
      let at = info.seen.get(desc), timestampWrites;
      if (at === undefined) {
        at = next; next = (next + 2) % SIZE; info.seen.set(desc, at);
        info.passes.push({ at, kind, label: `${kind} ${this.label || '?'}` });
        timestampWrites = { querySet, beginningOfPassWriteIndex: at, endOfPassWriteIndex: at + 1 };
      } else timestampWrites = { querySet, endOfPassWriteIndex: at + 1 };
      return begin.call(this, { ...desc, timestampWrites });
    };
  }
  const finish = GPUCommandEncoder.prototype.finish;
  GPUCommandEncoder.prototype.finish = function (desc) {
    const buffer = finish.call(this, desc);
    const info = encoders.get(this);
    if (info?.passes.length) buffers.set(buffer, info.passes);
    return buffer;
  };
  for (const method of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']) {
    const draw = GPURenderPassEncoder.prototype[method];
    GPURenderPassEncoder.prototype[method] = function (...a) {
      T.draws.set(T.frame, (T.draws.get(T.frame) ?? 0) + 1);
      return draw.apply(this, a);
    };
  }
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (list) {
    const passes = [];
    for (const b of list) passes.push(...(buffers.get(b) ?? []));
    if (!passes.length || this !== device?.queue) return submit.call(this, list);
    const size = passes.length * 256;
    const resolved = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const read = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const e = createCommandEncoder.call(device);
    passes.forEach((p, i) => e.resolveQuerySet(querySet, p.at, 2, resolved, i * 256));
    e.copyBufferToBuffer(resolved, 0, read, 0, size);
    const frame = T.frame;
    T.open.set(frame, (T.open.get(frame) ?? 0) + 1);
    const done = () => { const k = T.open.get(frame) - 1; if (k > 0) T.open.set(frame, k); else T.open.delete(frame); };
    submit.call(this, [...list, finish.call(e)]);
    read.mapAsync(GPUMapMode.READ).then(() => {
      const stamps = new BigUint64Array(read.getMappedRange());
      const f = T.times.get(frame) ?? { render: 0, compute: 0 };
      const per = T.passes.get(frame) ?? new Map();
      passes.forEach((p, i) => {
        const ms = Number(stamps[i * 32 + 1] - stamps[i * 32]) / 1e6;
        if (!(ms >= 0 && ms < 1000)) return;
        f[p.kind] += ms;
        per.set(p.label, (per.get(p.label) ?? 0) + ms);
      });
      T.times.set(frame, f); T.passes.set(frame, per);
      read.unmap(); read.destroy(); resolved.destroy(); done();
    }, done);
  };
}

async function launch() {
  const base = { headless: !headed, args: GPU_ARGS, ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] };
  try { return { browser: await chromium.launch({ ...base, channel: 'chrome' }), label: 'system Chrome' }; }
  catch (e) {
    console.error('[launch] system Chrome unavailable, trying Playwright Chromium:', String(e).slice(0, 120));
    return { browser: await chromium.launch(base), label: 'Playwright Chromium' };
  }
}

const target = new URL(remote);
target.searchParams.set('hud', '0');
target.searchParams.set('webgpu', '1');
argv.forEach((a, i) => { if (a === '--query') { const [k, v = '1'] = argv[i + 1].split('='); target.searchParams.set(k, v); } });

const { browser, label } = await launch();
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ignoreHTTPSErrors: true });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.addInitScript(gpuTimer);
console.log(`[browser] ${label} -> ${target.href}`);
await page.goto(target.href, { waitUntil: 'load' });

const info = await page.evaluate(async () => {
  const out = {};
  try {
    const ad = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    const i = ad?.info;
    out.webgpu = ad ? `${i?.vendor ?? ''} ${i?.architecture ?? ''} ${i?.device ?? ''} ${i?.description ?? ''}`.trim() : null;
    out.fallback = !!(i?.isFallbackAdapter ?? ad?.isFallbackAdapter);
    out.timestampQuery = !!ad?.features?.has?.('timestamp-query');
  } catch (e) { out.error = String(e); }
  const gl = document.createElement('canvas').getContext('webgl2');
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  out.webgl = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown';
  const R = window.__reef;
  out.quality = R?.quality;
  out.dpr = devicePixelRatio;
  out.canvas = R ? [R.renderer.domElement.width, R.renderer.domElement.height] : null;
  out.pixelRatio = R ? R.renderer.getPixelRatio() : null;
  return out;
});
console.log('[gpu]', JSON.stringify(info));
if (!info.webgpu || info.fallback || /swiftshader|llvmpipe|software/i.test(`${info.webgpu} ${info.webgl}`)) {
  console.error('[error] no hardware WebGPU adapter; use --headed or run on a machine with a real GPU');
  await browser.close();
  process.exit(1);
}
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 180000 });

const cpu = await page.evaluate(() => new Promise((resolve) => {
  const R = window.__reef;
  R.freeze();
  R.renderer.setAnimationLoop(null);
  const originalPost = R.post.render;
  R.post.render = () => {};
  const parts = { swimmer: R.swimmer, sashaAvatar: R.sashaAvatar, lights: R.lights, caustics: R.caustics, projectIsland: R.projectIsland, senses: R.senses, audio: R.audio };
  R.systems.forEach((s, i) => { parts[s.group?.name ?? s.root?.name ?? s.sprite?.name ?? s.mesh?.name ?? `system${i}`] = s; });
  const spent = {}, restore = [];
  for (const [name, part] of Object.entries(parts)) for (const method of ['update', 'render']) {
    if (typeof part[method] !== 'function') continue;
    const original = part[method]; spent[`${name}.${method}`] = 0;
    part[method] = function (...a) { const t = performance.now(); const out = original.apply(this, a); spent[`${name}.${method}`] += performance.now() - t; return out; };
    restore.push(() => { part[method] = original; });
  }
  for (let i = 0; i < 60; i++) R.advance(1 / 60);
  restore.forEach((f) => f()); R.post.render = originalPost;
  const out = {};
  for (const [k, v] of Object.entries(spent)) out[k] = +(v / 60).toFixed(3);
  R.world.frozen = false;
  resolve(out);
}));
console.log('[cpu ms/frame]', JSON.stringify(cpu));

for (const cam of cams) {
  await page.evaluate((c) => { window.__worldTaste.setCamera(c); window.__reef.swimmer.release(); }, cam);
  await page.waitForTimeout(1500);
  const r = await page.evaluate(async (count) => {
    const T = window.__gpuTimer;
    const raf = () => new Promise((f) => requestAnimationFrame(f));
    await raf();
    const first = T.frame;
    while (T.frame < first + count) await raf();
    const last = T.frame;
    const until = performance.now() + 5000;
    while ([...T.open.keys()].some((f) => f < last) && performance.now() < until) await raf();
    const ms = [], draws = [], per = new Map();
    for (let f = first; f < last; f++) {
      const t = T.times.get(f), d = T.draws.get(f);
      if (!t || !d) continue;
      ms.push(t.render + t.compute); draws.push(d);
      for (const [k, v] of T.passes.get(f)) per.set(k, (per.get(k) ?? 0) + v);
    }
    const n = ms.length;
    if (!n) return { n: 0 };
    const sorted = [...ms].sort((a, b) => a - b);
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    return { n, mean: mean(ms), median: sorted[n >> 1], p90: sorted[Math.floor(n * 0.9)], draws: mean(draws), per: [...per].map(([k, v]) => [k, v / n]).sort((a, b) => b[1] - a[1]) };
  }, frames);
  if (!r.n) { console.log(`${cam.padEnd(8)} no GPU timestamp samples (timestamp-query unsupported?)`); continue; }
  console.log(`${cam.padEnd(8)} ${r.mean.toFixed(2)} ms GPU (median ${r.median.toFixed(2)}, p90 ${r.p90.toFixed(2)}), ${r.draws.toFixed(0)} draw calls, ${r.n} frames`);
  for (const [k, v] of r.per.slice(0, 14)) console.log(`   ${v.toFixed(3).padStart(7)} ms  ${k}`);
}
await browser.close();
