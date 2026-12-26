// Playing on a phone, checked by measurement: an emulated phone (touch screen, mobile viewport, notch and home
// bar insets) on the real GPU, driven by real multi-touch events through the DevTools protocol. Each state is
// set up, the controls it should show are checked, they are measured against each other and the safe area,
// and a still of it goes to .world-check/touch. Landscape first, then the phone is turned upright mid-play.
//   node scripts/touch.mjs [--headed]
// An emulator is not a phone: real phone GPUs, Safari, the notch itself and how a thumb feels are not tested.
import fs from 'node:fs';
import path from 'node:path';
// REEF_SOFTWARE_GPU=1 allows a software adapter so the gestures and layout can be checked without a GPU.
import { launch, assertGpu, bye } from './gpu.mjs';

const TIMEOUT = process.env.REEF_SOFTWARE_GPU ? 1800000 : 240000;
import { serve, ROOT } from './serve.mjs';

const argv = process.argv.slice(2);
const out = path.resolve(ROOT, '.world-check/touch');
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(out)) if (f.endsWith('.png')) fs.rmSync(path.join(out, f));

const LANDSCAPE = { name: 'landscape', width: 844, height: 390, insets: { top: 0, bottom: 21, left: 47, right: 47 } };
const PORTRAIT = { name: 'portrait', width: 390, height: 844, insets: { top: 47, bottom: 34, left: 0, right: 0 } };

const t0 = Date.now();
const { url } = await serve();
// autoplay: false, so sound has to wait for a real gesture as it does on a phone
const { page, context } = await launch({ width: LANDSCAPE.width, height: LANDSCAPE.height, dpr: 3, mobile: true, autoplay: false, headed: argv.includes('--headed'), timeout: TIMEOUT });
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console ${m.text()}`); });
const cdp = await context.newCDPSession(page);

let failed = 0, n = 0, phone = LANDSCAPE;
const check = (name, ok, detail = '') => { n++; if (!ok) failed++; console.log(`${ok ? '  ok  ' : ' FAIL '} ${phone.name}: ${name}  ${detail}`); };

// ---------- fingers ----------
// The protocol wants every finger on the glass with each touchStart and touchMove; a touchEnd lists only the
// fingers that lift (a finger left out of a touchMove is not lifted).
const fingers = new Map();
const point = (id, p) => ({ id, x: p.x, y: p.y, radiusX: 9, radiusY: 9, force: 1 });
const send = (type) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [...fingers].map(([id, p]) => point(id, p)) });
const down = async (id, x, y) => { fingers.set(id, { x, y }); await send('touchStart'); };
const move = async (id, x, y, steps = 4) => {
  const from = { ...fingers.get(id) };
  for (let i = 1; i <= steps; i++) {
    fingers.set(id, { x: from.x + ((x - from.x) * i) / steps, y: from.y + ((y - from.y) * i) / steps });
    await send('touchMove');
  }
};
const up = async (id) => {
  const p = fingers.get(id);
  fingers.delete(id);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [point(id, p)] });
};
const tapAt = async (p) => { await down(9, p.x, p.y); await up(9); };

// ---------- the page ----------
const run = (seconds) => page.evaluate((frames) => { for (let i = 0; i < frames; i++) window.__reef.advance(1 / 60); }, Math.max(1, Math.round(seconds * 60)));
const me = () => page.evaluate(() => {
  const s = window.__reef.swimmer;
  return {
    state: s.state, held: s.held, x: s.position.x, y: s.position.y, z: s.position.z, yaw: s.yaw, pitch: s.pitch,
    speed: Math.hypot(s.velocity.x, s.velocity.z), vy: s.velocity.y, input: { ...s.input }, buttons: { ...s.buttons },
    dolly: s.dolly, cx: window.__reef.camera.position.x, cy: window.__reef.camera.position.y, cz: window.__reef.camera.position.z, fov: window.__reef.camera.fov,
  };
});
const CONTROLS = { sound: '.sound', up: '.pad .up', down: '.pad .down', hint: '.hint' };
/** Which controls are on screen, once their fades have finished. */
const visible = () => page.evaluate((controls) => {
  const on = [];
  for (const [name, sel] of Object.entries(controls)) {
    const e = document.querySelector(sel);
    if (!e) continue;
    const s = getComputedStyle(e);
    if (s.visibility === 'visible' && Number(s.opacity) > 0.05 && s.display !== 'none') on.push(name);
  }
  return on;
}, CONTROLS);
/** Wait until exactly these play controls show (the sound switch is always there and not listed). */
const expectControls = async (want, label) => {
  const target = [...want].sort().join(',');
  let got = '';
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(100);
    got = (await visible()).filter((c) => ['up', 'down'].includes(c)).sort().join(',');
    if (got === target) break;
  }
  await page.waitForTimeout(420); // let the slide finish before anything is measured
  check(label, got === target, `showing [${got}]`);
};
const centre = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, sel);
const shot = async (name) => {
  await page.evaluate(() => window.__reef.renderer.backend.device.queue.onSubmittedWorkDone());
  await page.evaluate(() => window.__reef.advance(1 / 60));
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(out, `${phone.name}-${name}.png`), scale: 'css' });
};

/**
 * Everything on screen measured against everything else: inside the safe area, no two overlapping, every
 * button a thumb's size, and nothing but the start card in the middle of the view.
 */
const layout = async (state) => {
  const L = await page.evaluate((controls) => {
    const items = [];
    for (const [name, sel] of Object.entries(controls)) {
      const e = document.querySelector(sel);
      if (!e) continue;
      const s = getComputedStyle(e);
      if (s.visibility !== 'visible' || Number(s.opacity) <= 0.05) continue;
      const r = e.getBoundingClientRect();
      items.push({ name, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, button: e.tagName === 'BUTTON' });
    }
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:env(safe-area-inset-left);right:env(safe-area-inset-right);top:env(safe-area-inset-top);bottom:env(safe-area-inset-bottom)';
    document.body.append(probe);
    const r = probe.getBoundingClientRect();
    probe.remove();
    return { items, safe: { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }, w: innerWidth, h: innerHeight };
  }, CONTROLS);
  const bad = [];
  const { items, safe, w, h } = L;
  const e = 0.5;
  for (const a of items) {
    if (a.x0 < safe.x0 - e || a.y0 < safe.y0 - e || a.x1 > safe.x1 + e || a.y1 > safe.y1 + e) bad.push(`${a.name} outside the safe area`);
    if (a.button && (a.x1 - a.x0 < 44 || a.y1 - a.y0 < 44)) bad.push(`${a.name} only ${Math.round(a.x1 - a.x0)}x${Math.round(a.y1 - a.y0)}`);
    // the middle third each way belongs to the view (the start card excepted)
    if (a.name !== 'hint' && a.x0 < (w * 2) / 3 && a.x1 > w / 3 && a.y0 < (h * 2) / 3 && a.y1 > h / 3) bad.push(`${a.name} in the middle`);
  }
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > e && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > e) bad.push(`${a.name} overlaps ${b.name}`);
    }
  }
  check(`${state}: layout clean`, bad.length === 0, bad.length ? bad.join('; ') : `${items.map((i) => i.name).join(', ')} inside the safe area, apart, 44 px or more`);
};

const turn = async (to) => {
  phone = to;
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: to.insets });
  await page.setViewportSize({ width: to.width, height: to.height });
  await page.waitForTimeout(450);
  const r = await page.evaluate(() => {
    const R = window.__reef;
    return { w: innerWidth, h: innerHeight, cw: R.renderer.domElement.width, ch: R.renderer.domElement.height, pr: R.renderer.getPixelRatio(), aspect: R.camera.aspect };
  });
  check('turned: the picture follows', r.w === to.width && Math.abs(r.cw - r.w * r.pr) < 2 && Math.abs(r.ch - r.h * r.pr) < 2 && Math.abs(r.aspect - r.w / r.h) < 0.01,
    `${r.w}x${r.h} css, drawing ${r.cw}x${r.ch} at ${r.pr.toFixed(2)}x, aspect ${r.aspect.toFixed(2)}`);
};

// ---------- load ----------
await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: LANDSCAPE.insets });
await page.goto(`${url}?nostar`, { waitUntil: 'load' });
// A real GPU is the rule; REEF_SOFTWARE_GPU=1 only to check gestures and layout on a machine without one.
if (process.env.REEF_SOFTWARE_GPU) console.log('[gpu] software GPU allowed (REEF_SOFTWARE_GPU): frames are slow, gestures still real');
else await assertGpu(page);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
await page.waitForTimeout(1300); // the loading screen fades away
await page.evaluate(async () => {
  window.__reef.freeze();
  const C = await import('/src/world/cameras.js');
  const T = (window.T = { C });
  T.pose = (from, to) => { const s = window.__reef.swimmer; s.setPose(from, to); s.release(); };
  // every touchmove that reaches the window, and whether the page stopped the browser from scrolling with it
  T.moves = { seen: 0, prevented: 0 };
  addEventListener('touchmove', (e) => { T.moves.seen++; if (e.defaultPrevented) T.moves.prevented++; });
});

// ---------- the phone itself ----------
{
  const r = await page.evaluate(() => {
    const R = window.__reef;
    const css = (e, p) => getComputedStyle(e).getPropertyValue(p);
    const meta = document.querySelector('meta[name=viewport]').content;
    const buttons = [...document.querySelectorAll('.hud button')];
    return {
      coarse: matchMedia('(pointer: coarse)').matches, quality: R.quality, pr: R.renderer.getPixelRatio(),
      pixels: R.renderer.domElement.width * R.renderer.domElement.height,
      meta,
      page: ['touch-action', 'overscroll-behavior-y', 'user-select'].map((p) => `${p}:${css(document.body, p)}`).join(' '),
      canvas: css(R.renderer.domElement, 'touch-action'),
      buttons: buttons.filter((b) => css(b, 'touch-action') !== 'none').length,
      n: buttons.length,
    };
  });
  check('a touch screen gets the low quality level', r.coarse && r.quality === 'low', `quality ${r.quality}`);
  check('pixel ratio sensible for a phone GPU', r.pr >= 1 && r.pr <= 2 && r.pixels <= 1280 * 720 * 1.01, `${r.pr.toFixed(2)}x of a 3x screen, ${(r.pixels / 1e6).toFixed(2)} megapixels drawn`);
  check('the page refuses zoom, scroll, selection and pan', /user-scalable=no/.test(r.meta) && /touch-action:none/.test(r.page) && /overscroll-behavior-y:none/.test(r.page) && /user-select:none/.test(r.page) && r.canvas === 'none' && r.buttons === 0,
    `${r.page}; canvas ${r.canvas}; ${r.n - r.buttons} of ${r.n} buttons touch-action none`);
}

// ---------- the start card, both ways up ----------
{
  const before = await me();
  const v = await visible();
  check('before the first tap: the card and the sound switch only', before.held && v.sort().join(',') === 'hint,sound', `showing [${v}]`);
  await layout('start');
  await shot('0-start');
  await turn(PORTRAIT);
  await layout('start');
  await shot('0-start');
  await turn(LANDSCAPE);
}

// ---------- start by tap ----------
{
  const before = await page.evaluate(() => window.__reef.audio.state);
  await tapAt({ x: LANDSCAPE.width * 0.7, y: LANDSCAPE.height * 0.4 });
  await page.waitForTimeout(600);
  const after = await me();
  const r = await page.evaluate(() => ({ audio: window.__reef.audio.state, hint: document.querySelector('.hint').classList.contains('gone'), full: !!document.fullscreenElement }));
  check('one tap starts', !after.held && r.hint, `held ${after.held}, card ${r.hint ? 'gone' : 'still up'}`);
  check('sound starts on that first touch', before === 'none' && r.audio === 'running', `audio ${before} → ${r.audio} (no autoplay allowance in this browser)`);
  console.log(`        full screen after the first tap: ${r.full ? 'yes' : 'no (refused or not offered; that is allowed)'}`);
}

/** One orientation's worth of play: look, swim with two fingers, pinch, up and down, the surface. */
async function pass() {
  const W = phone.width, H = phone.height;
  const LEFT = { x: Math.round(W * 0.18), y: Math.round(H * 0.72) };
  const RIGHT = { x: Math.round(W * 0.68), y: Math.round(H * 0.42) };
  const gone = () => page.evaluate(() => ({ stick: !!document.querySelector('.stick'), zoom: !!document.querySelector('.zin') || !!document.querySelector('.zout') }));

  // ---------- swimming ----------
  await page.evaluate(() => {
    const h = T.C.CAMERAS.hero; T.pose(h.position, h.target); window.__reef.advance(1 / 60);
    document.querySelectorAll('.hud button').forEach((b) => b.blur());
  });
  await expectControls(['up', 'down'], 'under water: up and down, nothing else');
  await layout('under water');
  await shot('1-under-water');

  // one finger looks, wherever it lands (no left/right split any more)
  let a = await me();
  await down(1, LEFT.x, LEFT.y);
  await move(1, LEFT.x - 90, LEFT.y - 20, 6);
  await run(0.5);
  let b = await me();
  const turned = a.yaw - b.yaw, tilted = b.pitch - a.pitch;
  check('one finger on the left turns the view', Math.abs(turned) > 0.3 && Math.abs(tilted) > 0.04, `turned ${(-turned * 57.3).toFixed(0)}°, tilted ${(tilted * 57.3).toFixed(0)}°`);
  check('one finger alone does not swim', b.input.forward === 0 && b.input.strafe === 0, `forward ${b.input.forward}, strafe ${b.input.strafe}`);
  await up(1);
  await run(0.1);

  a = await me();
  await down(1, RIGHT.x, RIGHT.y);
  await move(1, RIGHT.x + 80, RIGHT.y + 30, 6);
  await run(0.5);
  b = await me();
  check('one finger on the right turns it too', Math.abs(a.yaw - b.yaw) > 0.3, `turned ${((b.yaw - a.yaw) * 57.3).toFixed(0)}°`);
  await up(1);
  await run(0.1);

  // two fingers dragged together swim forward, like an orbit viewer's pan
  a = await me();
  await down(1, LEFT.x, LEFT.y + 40);
  await down(2, LEFT.x + 60, LEFT.y + 40);
  await move(1, LEFT.x, LEFT.y + 40 - 40, 4);
  await move(2, LEFT.x + 60, LEFT.y + 40 - 40, 4);
  await run(1);
  b = await me();
  const fwd = { x: -Math.sin(a.yaw), z: -Math.cos(a.yaw) };
  const went = (b.x - a.x) * fwd.x + (b.z - a.z) * fwd.z;
  check('two fingers up swim you forward', b.input.forward > 0.5 && !b.input.boost && went > 0.5, `forward ${b.input.forward.toFixed(2)}, ${went.toFixed(2)} m ahead in 1 s`);
  check('two fingers do not turn the view', Math.abs(b.yaw - a.yaw) < 0.02, `turned ${((b.yaw - a.yaw) * 57.3).toFixed(2)}°`);
  await move(1, LEFT.x, LEFT.y + 40 - 80, 4);
  await move(2, LEFT.x + 60, LEFT.y + 40 - 80, 4);
  await run(0.8);
  b = await me();
  check('two fingers pushed to the rim are faster', b.input.boost, `boost ${b.input.boost}, forward ${b.input.forward.toFixed(2)}`);
  await move(1, LEFT.x, LEFT.y + 40 - 40, 4);
  await move(2, LEFT.x + 60, LEFT.y + 40 - 40, 4);
  await run(0.2);

  // a third finger on the up button while two are swimming, then dragged off across the view
  const upAt = await centre('.pad .up');
  a = await me();
  await down(3, upAt.x, upAt.y);
  await run(0.6);
  b = await me();
  check('up, pressed while two fingers swim', b.buttons.up && b.input.rise === 1 && b.y > a.y + 0.15 && b.input.forward > 0.5, `rose ${(b.y - a.y).toFixed(2)} m, still swimming`);
  a = await me();
  await move(3, upAt.x - W * 0.5, upAt.y - H * 0.3, 8);
  await run(0.3);
  b = await me();
  check('a touch that starts on a button never turns the view', Math.abs(b.yaw - a.yaw) < 0.002 && Math.abs(b.pitch - a.pitch) < 0.002 && b.buttons.up,
    `view moved ${((b.yaw - a.yaw) * 57.3).toFixed(2)}° while that finger crossed the screen`);
  await up(3);
  await run(0.1);
  b = await me();
  check('lifting that finger lets go of up, and only up', !b.buttons.up && b.input.rise === 0 && b.input.forward > 0.5, `rise ${b.input.rise}, forward ${b.input.forward.toFixed(2)}`);

  // pinch: spreading pushes the camera in, pinching pulls it out, and the lens stays the same
  a = await me();
  const before = a.dolly;
  for (let i = 1; i <= 8; i++) {
    await move(1, LEFT.x - 30 - i * 10, LEFT.y + 40, 1);
    await move(2, LEFT.x + 30 + i * 10, LEFT.y + 40, 1);
  }
  await run(0.6);
  b = await me();
  const travel = (b.cx - a.cx) * -Math.sin(a.yaw) + (b.cz - a.cz) * -Math.cos(a.yaw);
  check('spreading two fingers moves the camera in', b.dolly > before + 0.3 && travel > 0.2 && Math.abs(b.fov - a.fov) < 0.05,
    `dolly ${before.toFixed(2)} → ${b.dolly.toFixed(2)}, ${travel.toFixed(2)} m ahead, fov ${a.fov.toFixed(1)} → ${b.fov.toFixed(1)}`);
  check('pinching does not swim you', b.input.forward === 0 && Math.hypot(b.x - a.x, b.z - a.z) < 0.05, `forward ${b.input.forward}`);
  a = await me();
  for (let i = 1; i <= 8; i++) {
    await move(1, LEFT.x - 110 + i * 10, LEFT.y + 40, 1);
    await move(2, LEFT.x + 110 - i * 10, LEFT.y + 40, 1);
  }
  await run(0.6);
  b = await me();
  check('pinching two fingers pulls it out', b.dolly < a.dolly - 0.2, `dolly ${a.dolly.toFixed(2)} → ${b.dolly.toFixed(2)}`);
  await up(2);
  await up(1);
  await run(0.1);
  b = await me();
  check('fingers lifted, nothing left pressed', b.input.forward === 0 && b.input.strafe === 0 && b.input.rise === 0, '');
  const goneNow = await gone();
  check('the stick and the zoom buttons are gone', goneNow.stick === false && goneNow.zoom === false, 'no .stick, no .zin/.zout');

  // ---------- up through the surface: the up button goes, and lets go as it does ----------
  await page.evaluate(() => { const h = T.C.CAMERAS.hero; T.pose([h.position[0], -1.4, h.position[2]], [h.target[0], -1.2, h.target[2]]); window.__reef.advance(1 / 60); });
  await expectControls(['up', 'down'], 'just under the surface: up and down');
  const upNow = await centre('.pad .up');
  await down(3, upNow.x, upNow.y);
  let t = 0;
  for (; t < 40 && (await me()).state === 'under'; t++) await run(0.1);
  await run(2);
  await expectControls(['down'], 'through the surface: only down (to dive)');
  await run(0.1);
  b = await me();
  check('the up button let go when it went', !b.buttons.up && b.input.rise === 0 && b.state === 'float', `${b.state} after ${(t / 10).toFixed(1)} s, up ${b.buttons.up}, rise ${b.input.rise}`);
  await up(3);

  // ---------- afloat ----------
  await page.evaluate(() => { const h = T.C.CAMERAS.hero; T.pose([h.position[0], 0.4, h.position[2]], [h.target[0], 0.4, h.target[2]]); for (let i = 0; i < 40; i++) window.__reef.advance(1 / 60); });
  await expectControls(['down'], 'afloat: only down (to dive)');
  await layout('afloat');
  await shot('3-afloat');
  const diveAt = await centre('.pad .down');
  await down(3, diveAt.x, diveAt.y);
  for (t = 0; t < 30 && (await me()).state !== 'under'; t++) await run(0.1);
  await run(0.6);
  await up(3);
  b = await me();
  check('down from the surface dives', b.state === 'under' && b.y < -0.3, `${b.state} at ${b.y.toFixed(2)} m after ${(t / 10).toFixed(1)} s`);
  await expectControls(['up', 'down'], 'dived: up and down again');

  // ---------- the sound switch ----------
  const muted0 = await page.evaluate(() => window.__reef.audio.muted);
  a = await me();
  await tapAt(await centre('.sound'));
  const muted1 = await page.evaluate(() => window.__reef.audio.muted);
  await tapAt(await centre('.sound'));
  const muted2 = await page.evaluate(() => window.__reef.audio.muted);
  await run(0.2);
  b = await me();
  check('the sound switch', muted0 === false && muted1 === true && muted2 === false, `${muted0} → ${muted1} → ${muted2}`);
  check('a tap on it does not turn the view', Math.abs(b.yaw - a.yaw) < 0.002 && Math.abs(b.pitch - a.pitch) < 0.002, '');
}

await pass();
await turn(PORTRAIT);
await pass();

// ---------- the page stays put under any touch ----------
{
  const W = phone.width, H = phone.height;
  const still = () => page.evaluate(() => ({ scale: visualViewport.scale, x: scrollX, y: scrollY, top: document.scrollingElement.scrollTop, vx: visualViewport.offsetLeft, vy: visualViewport.offsetTop }));
  const moves0 = await page.evaluate(() => ({ ...T.moves }));
  // two fingers spreading, over the view and over a button
  for (const [x, y] of [[W / 2, H / 2], [W - 60, H - 80]]) {
    await down(5, x - 20, y);
    await down(6, x + 20, y);
    for (let i = 1; i <= 10; i++) {
      fingers.set(5, { x: x - 20 - i * 14, y: y - i * 6 });
      fingers.set(6, { x: x + 20 + i * 14, y: y + i * 6 });
      await send('touchMove');
    }
    await up(6);
    await up(5);
  }
  // a pull down from the top edge, a swipe up from the bottom, a quick double tap
  await down(5, W / 2, 4);
  await move(5, W / 2, H * 0.8, 12);
  await up(5);
  await down(5, W * 0.4, H - 8);
  await move(5, W * 0.4, H * 0.2, 12);
  await up(5);
  await tapAt({ x: W / 2, y: H / 2 });
  await tapAt({ x: W / 2, y: H / 2 });
  await page.waitForTimeout(500);
  const s = await still();
  const moves = await page.evaluate((m0) => ({ seen: T.moves.seen - m0.seen, prevented: T.moves.prevented - m0.prevented }), moves0);
  check('pinch, pull-down, swipe and double tap leave the page still', s.scale === 1 && s.x === 0 && s.y === 0 && s.top === 0 && s.vx === 0 && s.vy === 0,
    `zoom ${s.scale}, scrolled ${s.x},${s.y}`);
  check('every touchmove is kept from the browser', moves.seen > 20 && moves.prevented === moves.seen, `${moves.prevented} of ${moves.seen} prevented`);
}

for (const p of problems) console.log('PROBLEM', p);
console.log(`stills in ${path.relative(ROOT, out)}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log(`${n - failed} of ${n} touch checks pass`);
await bye(failed || problems.length ? 1 : 0);
