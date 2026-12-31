// A small rowboat moored on the island lake (see LAKE in island/world/layout.ts).
// Board with B near the boat, steer with W/S + A/D (Shift faster), alight near the shore with B.
// F teleports Sasha to the river mouth at the lake entrance (Shift+F: the island spawn beach).
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LAKE, SPAWN } from '../island/world/layout.ts';
import { ISLAND_PLACEMENT } from '../island/world/placement.ts';
import { initBoatWake, updateBoatWake, clearBoatWake } from '../island/water/boatWake.ts';

const CX = LAKE.p[0], CZ = LAKE.p[1], RX = LAKE.rx, RZ = LAKE.rz, LEVEL = LAKE.level;
// moored at the lake's east inlet, where the river that runs down to the sea enters the lake
const MOOR = { x: 385, z: -90 };
const BOARD_RADIUS = 5;
const ALIGHT_RADIUS = 5;
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));
const toLocal = (wx, wz) => [ISLAND_PLACEMENT.x - wx, ISLAND_PLACEMENT.z - wz];
const toWorld = (lx, lz) => [ISLAND_PLACEMENT.x - lx, ISLAND_PLACEMENT.z - lz];
const lakeR = (lx, lz) => Math.hypot((lx - CX) / RX, (lz - CZ) / RZ);

export async function createLakeBoat({ scene, camera, hf, canvas, renderer }) {
  initBoatWake(renderer);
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

  // The lake-level reach of the east inlet river is navigable too, not just the ellipse: otherwise the lake clamp
  // stopped the boat at r=0.975 in the open channel before the bank (can't move forward, and B found no shore within 5 m).
  const inletSegs = [];
  for (let i = 0; i < hf.river.length - 1; i++) {
    const a = hf.river[i], b = hf.river[i + 1];
    if (a.x < 340 || b.x < 340 || a.water < LEVEL - 0.05 || b.water < LEVEL - 0.05) continue;
    inletSegs.push([a, b]);
  }
  const inInlet = (lx, lz) => {
    for (const [a, b] of inletSegs) {
      const vx = b.x - a.x, vz = b.z - a.z, l2 = vx * vx + vz * vz || 1e-9;
      let t = ((lx - a.x) * vx + (lz - a.z) * vz) / l2;
      t = Math.max(0, Math.min(1, t));
      const dx = lx - (a.x + vx * t), dz = lz - (a.z + vz * t);
      const half = (a.w + (b.w - a.w) * t) * 0.5 + 0.8;
      if (dx * dx + dz * dz < half * half) return true;
    }
    return false;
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
        // accept the low banks of the inlet too (they sit just above the lake surface)
        if (h < LEVEL + 0.05 || h > LEVEL + 6) continue;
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
    clearBoatWake();
    const h = hf.height(lx, lz);
    const wx = ISLAND_PLACEMENT.x - lx, wz = ISLAND_PLACEMENT.z - lz;
    const wy = (Number.isFinite(h) ? h : 0) + 1.65;
    sw.setPose([wx, wy, wz], [lookWx, wy - 0.25, lookWz]);
    sw.release();
  };
  // F: fixed bank behind the moored boat's stern at the lake east inlet (within boarding range), facing west across
  // the lake (towards the lake's west side)
  const JUNCTION = { x: 386.4, z: -87.6 };
  const teleportToIsland = (sw) => teleportTo(sw, JUNCTION.x, JUNCTION.z, ...toWorld(CX - RX, JUNCTION.z));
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
    {
      const f0 = forwardOf(yaw);
      const [wlx, wlz] = toLocal(pos.x, pos.z);
      updateBoatWake(dt, {
        x: wlx, z: wlz, s: -f0.x, c: -f0.z,
        speed: riding ? speed : 0,
        throttle: riding ? Math.max(0, Math.min(1, throttle)) : 0,
        elapsed: time, riding,
      });
    }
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
      const assist = inInlet(alx, alz) ? 0 : Math.min(1, Math.max(0, (lakeR(alx, alz) - 0.78) / 0.18));
      const shallowAhead = hf.height(alx, alz) > LEVEL - 0.55 ? 1 : 0;
      if (target > 0) target *= 1 - 0.55 * Math.max(assist, shallowAhead);
      const helm = Math.max(0.32, 0.37 + 0.58 * Math.min(1, sp0 / 2.5) - 0.023 * sp0);
      // Keep some rudder authority at very low speed, otherwise a boat pushed against a shallow bank can never
      // turn away (the old min(1, sp0/0.6) went to zero exactly when the collision damped the speed to zero).
      const turn = -inp.strafe * helm * Math.min(1, Math.max(0.35, sp0 / 0.6)) * Math.sign(speed || 1);
      yaw += turn * dt;
      speed += THREE.MathUtils.clamp((target - speed) * 1.33 - 0.39 * speed * turn * turn, -4.6, 3.6) * dt;
      if (Math.abs(speed) < 0.01) speed = 0;
      const f = forwardOf(yaw);
      const nx = pos.x + f.x * speed * dt;
      const nz = pos.z + f.z * speed * dt;
      const [lx, lz] = toLocal(nx, nz);
      const r = lakeR(lx, lz);
      const ground = hf.height(lx, lz);
      const inlet = inInlet(lx, lz);
      const clamped = (!inlet && r > 0.975) || ground > LEVEL - 0.28;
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
        // Every position written from a clamped frame must itself be navigable. The world->local transform is
        // (ISLAND_PLACEMENT - world), so a local inward direction maps to MINUS that in world space; adding it
        // directly used to push the hull into the bank a little every frame until it was inside the rock wall.
        const navigable = (wx, wz) => {
          const [nlx, nlz] = toLocal(wx, wz);
          return (lakeR(nlx, nlz) <= 0.975 || inInlet(nlx, nlz)) && hf.height(nlx, nlz) <= LEVEL - 0.28;
        };
        if ((lakeR(tlx, tlz) <= 0.985 || inInlet(tlx, tlz)) && hf.height(tlx, tlz) <= LEVEL - 0.28 && navigable(tx, tz)) {
          pos.x = tx; pos.z = tz;
        }
        else {
          const [plx, plz] = toLocal(pos.x, pos.z);
          const inX = CX - plx, inZ = CZ - plz, il = Math.hypot(inX, inZ) || 1;
          // The push must EXCEED the attempted intrusion, otherwise the two cancel every frame and the hull sits
          // pinned at the shallow shelf edge (measured: 0.1 m of jitter over 600 frames).
          const push = Math.max(0.06, speed * dt * 2.5);
          let freed = false;
          for (const gain of [1, 2, 4]) {
            const bx = pos.x - (inX / il) * push * gain, bz = pos.z - (inZ / il) * push * gain;
            if (navigable(bx, bz)) { pos.x = bx; pos.z = bz; freed = true; break; }
          }
          // last resort: probe around for any legal water, even when the current spot is legal but pinned
          if (!freed) {
            for (let k = 0; k < 12; k++) {
              const a = k * Math.PI / 6;
              const bx = pos.x + Math.cos(a) * push * 2, bz = pos.z + Math.sin(a) * push * 2;
              if (navigable(bx, bz)) { pos.x = bx; pos.z = bz; break; }
            }
          }
        }
        // keep way on: damping to zero killed the rudder and the tangential slide on every clamped frame
        speed = Math.max(0.9, speed * 0.8);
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
      const aimY = LEVEL + 0.55 + 0.45 * ce * orbitZoom;
      tmpLook.set(pos.x + f2.x * 0.2, aimY + bob * 0.2, pos.z + f2.z * 0.2);
      // The orbit camera can swing behind a bank/rock wall; pull it in front of the terrain along the look ray so it
      // never ends up inside or behind the cliff (heightfield check, same idea as the walking camera).
      {
        const px = tmpLook.x, py = aimY + 0.35, pz = tmpLook.z;
        let hit = -1;
        const steps = 14;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const sx = px + (tmpCam.x - px) * t, sy = py + (tmpCam.y - py) * t, sz = pz + (tmpCam.z - pz) * t;
          const [lx, lz] = toLocal(sx, sz);
          const g = hf.height(lx, lz);
          if (Number.isFinite(g) && g + 0.45 > sy) { hit = i; break; }
        }
        if (hit >= 0) {
          const t = Math.max(0.12, (hit - 1) / steps);
          tmpCam.x = px + (tmpCam.x - px) * t;
          tmpCam.y = py + (tmpCam.y - py) * t;
          tmpCam.z = pz + (tmpCam.z - pz) * t;
          const [lx, lz] = toLocal(tmpCam.x, tmpCam.z);
          const g = hf.height(lx, lz);
          if (Number.isFinite(g)) tmpCam.y = Math.max(tmpCam.y, g + 0.45);
        }
      }
      camera.position.x = damp(camera.position.x, tmpCam.x, 14, dt);
      camera.position.y = damp(camera.position.y, tmpCam.y, 14, dt);
      camera.position.z = damp(camera.position.z, tmpCam.z, 14, dt);
      {
        const [clx, clz] = toLocal(camera.position.x, camera.position.z);
        const cg = hf.height(clx, clz);
        if (Number.isFinite(cg) && camera.position.y < cg + 0.4) camera.position.y = cg + 0.4;
      }
      camera.lookAt(tmpLook);
      const fov = 76 - 4 * landscape;
      if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = damp(camera.fov, fov, 3, dt); camera.updateProjectionMatrix(); }
      hint.textContent = 'B 下船（靠近岸边）';
      const sh = findShore();
      hint.style.display = sh && Math.hypot(sh.x - pos.x, sh.z - pos.z) <= ALIGHT_RADIUS ? 'block' : 'none';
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
    }
  }
  return {
    group, update, seat: { x: -0.274, y: 0.267, z: -0.36 },
    get riding() { return riding; }, position: pos, get yaw() { return yaw; }, get speed() { return speed; }, moor: MOOR,
  };
}
