// A small rowboat moored on the island lake (see LAKE in island/world/layout.ts).
// Board with B near the boat, steer with W/S + A/D (Shift faster), alight near the shore with B.
// F teleports Sasha to the river mouth at the lake entrance (Shift+F: the island spawn beach).
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LAKE, SPAWN } from '../island/world/layout.ts';
import { ISLAND_PLACEMENT } from '../island/world/placement.ts';
import { WAKE_FIELD, wakeFoamTex } from '../island/water/River.ts';

const CX = LAKE.p[0], CZ = LAKE.p[1], RX = LAKE.rx, RZ = LAKE.rz, LEVEL = LAKE.level;
// moored at the east outlet mouth, where the river that runs down to the sea enters the lake
const MOOR = { x: 353, z: -107 };
const BOARD_RADIUS = 5;
const ALIGHT_RADIUS = 5;
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));
const toLocal = (wx, wz) => [ISLAND_PLACEMENT.x - wx, ISLAND_PLACEMENT.z - wz];
const toWorld = (lx, lz) => [ISLAND_PLACEMENT.x - lx, ISLAND_PLACEMENT.z - lz];
const lakeR = (lx, lz) => Math.hypot((lx - CX) / RX, (lz - CZ) / RZ);

export async function createLakeBoat({ scene, camera, hf, canvas }) {
  const group = new THREE.Group();
  group.name = 'lake-boat';
  // the 4.1 m cedar runabout from sierra-water (exported to GLB from its procedural launch model, skipper removed)
  const gltf = await new GLTFLoader().loadAsync('/island/assets/boat/runabout.glb');
  const boatModel = gltf.scene;
  const woodMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.04 });
  const glassMat = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.4, roughness: 0.06, metalness: 0, side: THREE.DoubleSide, depthWrite: false });
  const metalMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.78 });
  boatModel.traverse((o) => {
    if (!o.isMesh) return;
    // no cast shadow on the lake: the island sun shadow is hard-edged and turned the water under the hull into a
    // large black wedge; the sierra runabout reads better without it
    o.castShadow = false;
    o.receiveShadow = true;
    if (/windscreen/i.test(o.name)) o.material = glassMat;
    else if (/propeller|rudder|helm/i.test(o.name)) o.material = metalMat;
    else o.material = woodMat;
  });
  group.add(boatModel);
  scene.add(group);

  // ---- wake foam field: a small CPU foam/air simulation over the lake (island-local grid), sampled by the lake
  // water shader so the trail is lit, refracted and broken up like the rest of the lake surface (no overlay ribbon).
  // Like the sierra-water runabout: two diverging foam sheets leave the stern rails (a V) with clear water between,
  // while the prop wash behind the transom carries entrained air (milky water) instead of white foam.
  const { nx: WNX, nz: WNZ, x0: WX0, z0: WZ0, sx: WSX, sz: WSZ } = WAKE_FIELD;
  const N = WNX * WNZ;
  const gxm = WNX / WSX, gzm = WNZ / WSZ; // grid cells per metre
  const wFoam = new Float32Array(N), wAir = new Float32Array(N);
  const wFoam2 = new Float32Array(N), wAir2 = new Float32Array(N);
  // trailing wave height/velocity field (Kelvin wake): rendered slopes in the lake normal
  const wH = new Float32Array(N), wV = new Float32Array(N), wH2 = new Float32Array(N), wV2 = new Float32Array(N);
  const wakeBytes = wakeFoamTex.image.data;
  let wakeActive = false;
  const wakeTrail = []; // shed stern nodes: { x, z, lx, lz, age, str, spd } in grid + local-lateral
  const toGridX = (lx) => ((lx - WX0) / WSX) * WNX - 0.5;
  const toGridZ = (lz) => ((lz - WZ0) / WSZ) * WNZ - 0.5;
  // additive source (prop wash air)
  const stamp = (field, gx, gz, radius, amount, dt) => {
    const i0 = Math.max(1, Math.floor(gx - radius)), i1 = Math.min(WNX - 2, Math.ceil(gx + radius));
    const j0 = Math.max(1, Math.floor(gz - radius)), j1 = Math.min(WNZ - 2, Math.ceil(gz + radius));
    const r2 = radius * radius;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i - gx, dz = j - gz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r2) continue;
        const f = 1 - d2 / r2;
        const k = j * WNX + i;
        field[k] = Math.min(1, field[k] + amount * f * f * dt);
      }
    }
  };
  // profile source (foam sheets): take the max so repeated stamping never piles up into a solid block
  const stampMax = (field, gx, gz, radius, value) => {
    const i0 = Math.max(1, Math.floor(gx - radius)), i1 = Math.min(WNX - 2, Math.ceil(gx + radius));
    const j0 = Math.max(1, Math.floor(gz - radius)), j1 = Math.min(WNZ - 2, Math.ceil(gz + radius));
    const r2 = radius * radius;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i - gx, dz = j - gz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r2) continue;
        const f = 1 - d2 / r2;
        const k = j * WNX + i;
        const v = value * f;
        if (v > field[k]) field[k] = v;
      }
    }
  };
  const stampImpulse = (gx, gz, radius, amount) => {
    const i0 = Math.max(1, Math.floor(gx - radius)), i1 = Math.min(WNX - 2, Math.ceil(gx + radius));
    const j0 = Math.max(1, Math.floor(gz - radius)), j1 = Math.min(WNZ - 2, Math.ceil(gz + radius));
    const r2 = radius * radius;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i - gx, dz = j - gz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r2) continue;
        const f = 1 - d2 / r2;
        wV[j * WNX + i] += amount * f * f;
      }
    }
  };
  const clearWake = () => {
    wFoam.fill(0); wAir.fill(0); wFoam2.fill(0); wAir2.fill(0);
    wH.fill(0); wV.fill(0); wH2.fill(0); wV2.fill(0);
    wakeTrail.length = 0;
    for (let i = 0; i < N; i++) {
      wakeBytes[i * 4] = 0; wakeBytes[i * 4 + 1] = 0;
      wakeBytes[i * 4 + 2] = 128; wakeBytes[i * 4 + 3] = 128;
    }
    wakeFoamTex.needsUpdate = true;
    wakeActive = false;
  };
  const updateWake = (dt) => {
    dt = Math.max(0, Math.min(dt, 0.05));
    if (dt <= 0) return;
    // age the shed trail: each node's foam sheets drift outward and fade
    for (let i = wakeTrail.length - 1; i >= 0; i--) {
      const n = wakeTrail[i];
      n.age += dt;
      n.str *= Math.exp(-dt / 2.9);
      if (n.age > 5.0 || n.str < 0.035) wakeTrail.splice(i, 1);
    }
    if (riding && Math.abs(speed) > 0.35) {
      const f = forwardOf(yaw);
      // island-local lateral direction (local = placement - world)
      const llx = -f.z, llz = f.x;           // lateral (right of the bow)
      const boost = Math.min(1.25, Math.abs(speed) / 5.5);
      const spd = Math.min(9, Math.abs(speed));
      const [scx, scz] = toLocal(pos.x - f.x * 1.9, pos.z - f.z * 1.9);
      const gx = toGridX(scx), gz = toGridZ(scz);
      const last = wakeTrail[wakeTrail.length - 1];
      if (!last || Math.hypot(gx - last.x, gz - last.z) > 0.5 * gxm) {
        wakeTrail.push({ x: gx, z: gz, lx: llx, lz: llz, age: 0, str: boost, spd });
      }
      // prop wash: entrained air behind the transom (no white foam in the middle)
      const rAir = (0.70 + 0.05 * spd) * gxm;
      stamp(wAir, gx, gz, rAir, 6.5 * boost, dt);
      // a little foam where the bow shoulders split the water, and pressure impulses for the trailing wave field
      const bxw = pos.x + f.x * 1.5, bzw = pos.z + f.z * 1.5;
      for (const s of [-1, 1]) {
        const [blx, blz] = toLocal(bxw + f.z * 0.8 * s, bzw - f.x * 0.8 * s);
        const bgx = toGridX(blx), bgz = toGridZ(blz);
        stampMax(wFoam, bgx, bgz, 0.42 * gxm, 0.5 * Math.min(1, boost));
        stampImpulse(bgx, bgz, 0.55 * gxm, Math.min(1.2, Math.abs(speed) / 4.5) * dt * 0.8);
      }
      stampImpulse(gx, gz, 0.75 * gxm, -Math.min(1.2, Math.abs(speed) / 4.5) * dt * 0.4);
      wakeActive = true;
    }
    if (!wakeActive) return;
    // two diverging V foam sheets from each trail node (further apart and softer as they age)
    for (const n of wakeTrail) {
      const arm = 0.62 + (0.34 + 0.085 * n.spd) * n.age;
      const radius = (0.24 + 0.065 * n.age) * gxm;
      const value = Math.min(0.92, 0.82 * Math.min(1.15, n.str));
      const offX = n.lx * arm * gxm, offZ = n.lz * arm * gzm;
      stampMax(wFoam, n.x + offX, n.z + offZ, radius, value);
      stampMax(wFoam, n.x - offX, n.z - offZ, radius, value);
    }
    // diffuse and decay foam/air
    const kDiff = Math.min(0.08, dt * 0.9), decayF = Math.exp(-dt / 3.2), decayA = Math.exp(-dt / 4.6);
    let any = false;
    for (let j = 1; j < WNZ - 1; j++) {
      for (let i = 1; i < WNX - 1; i++) {
        const k = j * WNX + i;
        const a = wFoam[k], b = wAir[k];
        const fa = (a + kDiff * (wFoam[k - 1] + wFoam[k + 1] + wFoam[k - WNX] + wFoam[k + WNX] - 4 * a)) * decayF;
        const ab = (b + kDiff * (wAir[k - 1] + wAir[k + 1] + wAir[k - WNX] + wAir[k + WNX] - 4 * b)) * decayA;
        wFoam2[k] = fa > 0.0008 ? fa : 0;
        wAir2[k] = ab > 0.0008 ? ab : 0;
        if (wFoam2[k] > 0 || wAir2[k] > 0) any = true;
      }
    }
    wFoam.set(wFoam2); wAir.set(wAir2);
    // wave equation (speed ~2.4 m/s like sierra-water): the moving pressure source leaves a Kelvin V behind
    const cellX = WSX / WNX, cellZ = WSZ / WNZ;
    const c2 = (2.4 * dt / cellX) * (2.4 * dt / cellZ);
    const hDamp = Math.exp(-dt / 2.4), vDamp = Math.exp(-dt / 1.5);
    for (let j = 1; j < WNZ - 1; j++) {
      for (let i = 1; i < WNX - 1; i++) {
        const k = j * WNX + i;
        const lap = wH[k - 1] + wH[k + 1] + wH[k - WNX] + wH[k + WNX] - 4 * wH[k];
        const v = (wV[k] + c2 * lap) * vDamp;
        wV2[k] = Math.abs(v) > 1e-7 ? v : 0;
        const hh = (wH[k] + v) * hDamp;
        wH2[k] = Math.abs(hh) > 1e-7 ? hh : 0;
        if (Math.abs(hh) > 1e-4) any = true;
      }
    }
    wH.set(wH2); wV.set(wV2);
    for (let i = 0; i < N; i++) {
      const b = i * 4;
      wakeBytes[b] = Math.min(255, Math.round(wFoam[i] * 255));
      wakeBytes[b + 1] = Math.min(255, Math.round(wAir[i] * 255));
      let sx = 0, sz = 0;
      const ix = i % WNX, jz = (i / WNX) | 0;
      if (ix > 0 && ix < WNX - 1 && jz > 0 && jz < WNZ - 1) {
        sx = (wH[i + 1] - wH[i - 1]) * 0.5;
        sz = (wH[i + WNX] - wH[i - WNX]) * 0.5;
      }
      wakeBytes[b + 2] = Math.max(0, Math.min(255, 128 + Math.round(sx * 120)));
      wakeBytes[b + 3] = Math.max(0, Math.min(255, 128 + Math.round(sz * 120)));
    }
    wakeFoamTex.needsUpdate = true;
    if (!any && !riding && wakeTrail.length === 0) wakeActive = false;
  };

  const moorW = toWorld(MOOR.x, MOOR.z);
  const pos = new THREE.Vector3(moorW[0], LEVEL, moorW[1]);
  // face roughly towards the lake centre (world direction from local delta: -delta)
  const centerW = toWorld(CX, CZ);
  let yaw = Math.atan2(centerW[0] - pos.x, centerW[1] - pos.z);
  let speed = 0, throttle = 0, riding = false;
  let orbitYaw = 0, orbitPitch = 0.25, orbitZoom = 1;
  const tmpF = new THREE.Vector3(), tmpCam = new THREE.Vector3(), tmpLook = new THREE.Vector3();
  camera.fov = camera.fov || 62;

  const hint = document.createElement('div');
  hint.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);padding:7px 14px;border-radius:999px;background:rgba(12,20,24,.72);color:#eef8ff;font:13px/1.3 system-ui,sans-serif;letter-spacing:.2px;pointer-events:none;z-index:30;display:none';
  document.body.appendChild(hint);

  const forwardOf = (a) => tmpF.set(Math.sin(a), 0, Math.cos(a));
  const canBoard = (sw) => {
    if (riding || sw.state === 'under') return false;
    const d = Math.hypot(sw.position.x - pos.x, sw.position.z - pos.z);
    return d < BOARD_RADIUS;
  };
  // nearest dry, gentle bank around the boat (rings outward in every direction, not just the radial ray)
  const searchShore = () => {
    const [lx0, lz0] = toLocal(pos.x, pos.z);
    let best = null, bestD = Infinity;
    for (let d = 0.5; d <= 60 && d <= bestD; d += 0.75) {
      const ring = Math.max(8, Math.ceil((2 * Math.PI * d) / 1.5));
      for (let k = 0; k < ring; k++) {
        const a = (k / ring) * Math.PI * 2;
        const lx = lx0 + Math.cos(a) * d, lz = lz0 + Math.sin(a) * d;
        if (lakeR(lx, lz) < 1.02) continue;
        const h = hf.height(lx, lz);
        if (h < LEVEL + 0.25 || h > LEVEL + 6) continue;
        const [wx, wz] = toWorld(lx, lz);
        const dist = Math.hypot(wx - pos.x, wz - pos.z);
        if (dist < bestD) {
          bestD = dist;
          best = new THREE.Vector3(wx, h + 1.65, wz);
        }
      }
    }
    return best;
  };
  let shoreCache = { x: 1e9, z: 1e9, res: null };
  const findShore = (force = false) => {
    if (!force && Math.hypot(pos.x - shoreCache.x, pos.z - shoreCache.z) < 2.0) return shoreCache.res;
    const res = searchShore();
    shoreCache = { x: pos.x, z: pos.z, res };
    return res;
  };
  const board = (sw) => {
    riding = true;
    sw.setRiding(true);
    throttle = 0; speed = 0;
    orbitYaw = 0; orbitPitch = 0.25; orbitZoom = 1;
    // keep the boat where it is; the camera eases into chase view
  };
  const alight = (sw) => {
    const p = findShore(true);
    if (!p || Math.hypot(p.x - pos.x, p.z - pos.z) > ALIGHT_RADIUS) return;
    riding = false;
    sw.setRiding(false);
    // face the direction the boat was heading
    const f = forwardOf(yaw);
    sw.setPose([p.x, p.y, p.z], [p.x + f.x * 8, p.y - 0.35, p.z + f.z * 8]);
    sw.release();
  };
  const stopRiding = (sw) => {
    if (!riding) return;
    riding = false;
    speed = 0; throttle = 0;
    sw.setRiding(false);
  };
  const teleportTo = (sw, lx, lz, lookWx, lookWz) => {
    stopRiding(sw);
    clearWake();
    const h = hf.height(lx, lz);
    const wx = ISLAND_PLACEMENT.x - lx, wz = ISLAND_PLACEMENT.z - lz;
    const wy = (Number.isFinite(h) ? h : 0) + 1.65;
    sw.setPose([wx, wy, wz], [lookWx, wy - 0.25, lookWz]);
    sw.release();
  };
  // F: the bank right beside the moored boat (within boarding range)
  const JUNCTION = { x: 354.5, z: -110 };
  const teleportToIsland = (sw) => teleportTo(sw, JUNCTION.x, JUNCTION.z, ...toWorld(CX, CZ));
  const teleportToSpawn = (sw) => {
    const [lx, lz] = SPAWN.player;
    teleportTo(sw, lx, lz, ISLAND_PLACEMENT.x - lx - 10, ISLAND_PLACEMENT.z - lz);
  };
  const onKey = (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const sw = currentSwimmer;
    if (!sw) return;
    if (e.code === 'KeyF') { if (e.shiftKey) teleportToSpawn(sw); else teleportToIsland(sw); return; }
    if (e.code !== 'KeyB') return;
    if (!riding && canBoard(sw)) board(sw);
    else if (riding) alight(sw);
  };
  let currentSwimmer = null;
  addEventListener('keydown', onKey);
  // ---- orbit the chase camera while riding: mouse drag / pointer lock, one-finger touch, pinch/wheel zoom
  const orbitBy = (dx, dy) => {
    orbitYaw -= dx * 0.005;
    orbitPitch = Math.min(1.15, Math.max(0.06, orbitPitch + dy * 0.004));
  };
  let dragging = false, lastMX = 0, lastMY = 0;
  canvas?.addEventListener('mousedown', (e) => {
    if (!riding || e.button !== 0) return;
    dragging = true; lastMX = e.clientX; lastMY = e.clientY;
  });
  addEventListener('mouseup', () => { dragging = false; });
  addEventListener('mousemove', (e) => {
    if (!riding) return;
    if (document.pointerLockElement === canvas) { orbitBy(e.movementX, e.movementY); return; }
    if (!dragging) return;
    orbitBy(e.movementX || (e.clientX - lastMX), e.movementY || (e.clientY - lastMY));
    lastMX = e.clientX; lastMY = e.clientY;
  });
  const touchPts = new Map();
  canvas?.addEventListener('pointerdown', (e) => {
    if (!riding || e.pointerType !== 'touch') return;
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  canvas?.addEventListener('pointermove', (e) => {
    if (!riding || e.pointerType !== 'touch') return;
    const t = touchPts.get(e.pointerId);
    if (!t) return;
    if (touchPts.size === 1) orbitBy((e.clientX - t.x) * 1.2, (e.clientY - t.y) * 1.2);
    else {
      const other = [...touchPts.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const d0 = Math.hypot(t.x - other.x, t.y - other.y);
        const d1 = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        if (d0 > 1 && d1 > 1) orbitZoom = Math.min(2.2, Math.max(0.55, orbitZoom * d0 / d1));
      }
    }
    t.x = e.clientX; t.y = e.clientY;
  });
  const upTouch = (e) => touchPts.delete(e.pointerId);
  canvas?.addEventListener('pointerup', upTouch);
  canvas?.addEventListener('pointercancel', upTouch);
  addEventListener('wheel', (e) => {
    if (!riding) return;
    e.preventDefault();
    orbitZoom = Math.min(2.2, Math.max(0.55, orbitZoom * Math.exp(e.deltaY * 0.001)));
  }, { passive: false });

  function update(dt, time, swimmer) {
    currentSwimmer = swimmer;
    const inp = swimmer.input || { forward: 0, strafe: 0, boost: false };
    if (riding) {
      // sierra-water runabout tuning: idle lever 0.52 cruises ~6 m/s, full throttle ~11.1 m/s (Shift ~12.5)
      const sp0 = Math.abs(speed);
      const [clx0, clz0] = toLocal(pos.x, pos.z);
      const fwdIn = inp.forward;
      const lever = fwdIn < 0 ? 0 : 0.52 + 0.48 * fwdIn;
      throttle = damp(throttle, lever, fwdIn < 0 ? 4.2 : 2.55, dt);
      let target = fwdIn < -0.1 ? -1.6 * Math.min(1, -fwdIn) : 0.11 + 11.03 * Math.pow(throttle, 0.96);
      if (inp.boost && target > 0) target *= 1.12;
      // ease off when the bow is running at the bank
      const ahead = 4.6 + 1.7 * sp0;
      const alx = clx0 - Math.sin(yaw) * ahead, alz = clz0 - Math.cos(yaw) * ahead;
      const assist = Math.min(1, Math.max(0, (lakeR(alx, alz) - 0.78) / 0.18));
      const shallowAhead = hf.height(alx, alz) > LEVEL - 0.55 ? 1 : 0;
      if (target > 0) target *= 1 - 0.55 * Math.max(assist, shallowAhead);
      const helm = Math.max(0.32, 0.37 + 0.58 * Math.min(1, sp0 / 2.5) - 0.023 * sp0);
      const turn = -inp.strafe * helm * Math.min(1, sp0 / 0.6) * Math.sign(speed || 1);
      yaw += turn * dt;
      speed += THREE.MathUtils.clamp((target - speed) * 1.33 - 0.39 * speed * turn * turn, -4.6, 3.6) * dt;
      if (Math.abs(speed) < 0.01) speed = 0;
      const f = forwardOf(yaw);
      const nx = pos.x + f.x * speed * dt;
      const nz = pos.z + f.z * speed * dt;
      const [lx, lz] = toLocal(nx, nz);
      const r = lakeR(lx, lz);
      const ground = hf.height(lx, lz);
      const clamped = r > 0.975 || ground > LEVEL - 0.28;
      if (!clamped) { pos.x = nx; pos.z = nz; }
      else {
        // slide along the shore: keep tangential motion only
        const [clx, clz] = toLocal(pos.x, pos.z);
        const vx = (clx - CX) / (RX * RX), vz = (clz - CZ) / (RZ * RZ);
        const vl = Math.hypot(vx, vz) || 1;
        const dx = nx - pos.x, dz = nz - pos.z;
        const nxN = -vz / vl, nzN = vx / vl;
        const tang = dx * nxN + dz * nzN;
        const tx = pos.x + nxN * tang, tz = pos.z + nzN * tang;
        const [tlx, tlz] = toLocal(tx, tz);
        if (lakeR(tlx, tlz) <= 0.985 && hf.height(tlx, tlz) <= LEVEL - 0.28) { pos.x = tx; pos.z = tz; }
        speed *= 0.55;
      }
      // gentle bob
      const bob = Math.sin(time * 1.15 + pos.x * 0.05) * 0.025;
      group.position.set(pos.x, LEVEL + bob, pos.z);
      group.rotation.set(Math.sin(time * 0.9) * 0.012 + speed * 0.012, yaw, Math.sin(time * 1.2 + 0.7) * 0.018);
      const f2 = forwardOf(yaw);
      // sierra-water launch chase rig: boom ~6.2-7 m (widescreen), tilt 0.27 rad, eye ~0.41 + sin(tilt)*boom above the
      // water, aim 0.62 + 0.49*cos(tilt)*zoom above it, fov 72 in landscape (76 in portrait)
      const landscape = THREE.MathUtils.smoothstep(camera.aspect, 0.85, 1.27);
      // tight sierra-style chase rig: boom ~5.6-6.3 m in landscape, low eye (~1.8 m over the water), aimed at the boat
      const boom = (6.35 + 0.07 * Math.abs(speed)) * (1 - 0.12 * landscape) + (camera.aspect < 0.7 ? 0.55 : 0);
      const camDist = Math.max(4.35, boom) * orbitZoom;
      const camAng = yaw + Math.PI + orbitYaw;
      const ce = Math.cos(orbitPitch), se = Math.sin(orbitPitch);
      tmpCam.set(
        pos.x + Math.sin(camAng) * camDist * ce,
        Math.max(LEVEL + 0.45, LEVEL + 0.36 + se * camDist + bob * 0.5),
        pos.z + Math.cos(camAng) * camDist * ce,
      );
      camera.position.x = damp(camera.position.x, tmpCam.x, 14, dt);
      camera.position.y = damp(camera.position.y, tmpCam.y, 14, dt);
      camera.position.z = damp(camera.position.z, tmpCam.z, 14, dt);
      const aimY = LEVEL + 0.55 + 0.45 * ce * orbitZoom;
      tmpLook.set(pos.x + f2.x * 0.2, aimY + bob * 0.2, pos.z + f2.z * 0.2);
      camera.lookAt(tmpLook);
      const fov = 76 - 4 * landscape;
      if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = damp(camera.fov, fov, 3, dt); camera.updateProjectionMatrix(); }
      hint.textContent = 'B 下船（靠近岸边）';
      const sh = findShore();
      hint.style.display = sh && Math.hypot(sh.x - pos.x, sh.z - pos.z) <= ALIGHT_RADIUS ? 'block' : 'none';
      updateWake(dt);
    } else {
      const bob = Math.sin(time * 1.15 + pos.x * 0.05) * 0.025;
      group.position.set(pos.x, LEVEL + bob, pos.z);
      group.rotation.set(Math.sin(time * 0.9) * 0.012, yaw, Math.sin(time * 1.2 + 0.7) * 0.018);
      if (canBoard(swimmer)) {
        hint.textContent = 'B 上船';
        hint.style.display = 'block';
      } else {
        hint.style.display = 'none';
      }
      updateWake(dt);
    }
  }
  return {
    group, update, seat: { x: -0.274, y: 0.267, z: -0.36 },
    get riding() { return riding; }, position: pos, get yaw() { return yaw; }, get speed() { return speed; }, moor: MOOR,
    get wake() { return { active: wakeActive, data: wakeBytes }; },
  };
}
