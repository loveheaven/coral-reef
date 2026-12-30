// A small rowboat moored on the island lake (see LAKE in island/world/layout.ts).
// Board with F near the boat, steer with W/S + A/D (Shift faster), alight near the shore with F.
import * as THREE from 'three/webgpu';
import { uv, texture, vec2, float, smoothstep, vec4, vec3 } from 'three/tsl';
import { LAKE, SPAWN } from '../island/world/layout.ts';
import { ISLAND_PLACEMENT } from '../island/world/placement.ts';
import { laceTex } from '../island/water/surf.ts';

const CX = LAKE.p[0], CZ = LAKE.p[1], RX = LAKE.rx, RZ = LAKE.rz, LEVEL = LAKE.level;
const MOOR = { x: 298, z: -26 };
const BOARD_RADIUS = 18;
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));
const toLocal = (wx, wz) => [ISLAND_PLACEMENT.x - wx, ISLAND_PLACEMENT.z - wz];
const toWorld = (lx, lz) => [ISLAND_PLACEMENT.x - lx, ISLAND_PLACEMENT.z - lz];
const lakeR = (lx, lz) => Math.hypot((lx - CX) / RX, (lz - CZ) / RZ);

export function createLakeBoat({ scene, camera, hf }) {
  const group = new THREE.Group();
  group.name = 'lake-boat';
  const hullMat = new THREE.MeshStandardMaterial({ color: 0xb28a5a, roughness: 0.62, metalness: 0 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x5a432d, roughness: 0.7, metalness: 0 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x2f2a25, roughness: 0.8, metalness: 0 });
  // hull: a little flat-bottomed dinghy, bow along +z
  const hull = new THREE.Mesh(new THREE.CapsuleGeometry(0.56, 2.25, 8, 18), hullMat);
  hull.rotation.x = Math.PI / 2;
  hull.scale.set(1, 0.62, 1);
  hull.position.y = 0.08;
  hull.castShadow = true; hull.receiveShadow = true;
  group.add(hull);
  const gunwale = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.055, 6, 24), trimMat);
  gunwale.rotation.x = Math.PI / 2;
  gunwale.scale.set(1, 1, 2.95);
  gunwale.position.y = 0.35;
  group.add(gunwale);
  const inner = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.12, 2.35), darkMat);
  inner.position.y = 0.30;
  group.add(inner);
  for (const z of [-0.45, 0.55]) {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.08, 0.28), trimMat);
    seat.position.set(0, 0.38, z);
    seat.castShadow = true;
    group.add(seat);
  }
  const motor = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.42, 0.28), darkMat);
  motor.position.set(0, 0.42, -1.55);
  group.add(motor);
  scene.add(group);

  // ---- foam wake: a ribbon left behind the stern, widening and fading over ~4.6 s
  const WAKE_MAX = 34, WAKE_AGE = 4.6;
  const wpos = new Float32Array(WAKE_MAX * 2 * 3);
  const wuv = new Float32Array(WAKE_MAX * 2 * 2);
  const widx = [];
  for (let i = 0; i < WAKE_MAX - 1; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    widx.push(a, c, b, b, c, d);
  }
  const wakeGeo = new THREE.BufferGeometry();
  wakeGeo.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
  wakeGeo.setAttribute('uv', new THREE.BufferAttribute(wuv, 2));
  wakeGeo.setIndex(widx);
  const wakeMat = new THREE.MeshBasicNodeMaterial();
  wakeMat.transparent = true;
  wakeMat.depthWrite = false;
  wakeMat.fog = false;
  wakeMat.side = THREE.DoubleSide;
  const wU = uv();
  const lace = texture(laceTex, vec2(wU.x.mul(1.7), wU.y.mul(5.2))).a;
  const across = smoothstep(0.0, 0.24, wU.x).mul(float(1).sub(smoothstep(0.76, 1.0, wU.x)));
  const fade = float(1).sub(smoothstep(0.08, 0.95, wU.y));
  const wAlpha = across.mul(fade).mul(smoothstep(0.22, 0.72, lace)).mul(0.88);
  wakeMat.colorNode = vec4(vec3(0.88, 0.93, 0.95), 1);
  wakeMat.opacityNode = wAlpha;
  const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
  wakeMesh.frustumCulled = false;
  wakeMesh.renderOrder = 11.04;
  wakeMesh.name = 'lake-wake';
  wakeMesh.visible = false;
  scene.add(wakeMesh);
  const wakePts = [];
  const updateWake = (dt) => {
    for (const p of wakePts) p.age += dt;
    while (wakePts.length && wakePts[wakePts.length - 1].age > WAKE_AGE) wakePts.pop();
    if (riding && Math.abs(speed) > 0.45) {
      const f = forwardOf(yaw);
      const sx = pos.x - f.x * 1.55, sz = pos.z - f.z * 1.55;
      const last = wakePts[0];
      if (!last || Math.hypot(sx - last.x, sz - last.z) > 0.45) wakePts.unshift({ x: sx, z: sz, age: 0 });
    }
    while (wakePts.length > WAKE_MAX) wakePts.pop();
    const n = wakePts.length;
    if (n < 2) { wakeMesh.visible = false; return; }
    wakeMesh.visible = true;
    for (let i = 0; i < n; i++) {
      const p = wakePts[i];
      const q = wakePts[Math.min(i + 1, n - 1)];
      const pp = wakePts[Math.max(i - 1, 0)];
      let tx = pp.x - q.x, tz = pp.z - q.z;
      if (i === 0) { tx = p.x - q.x; tz = p.z - q.z; }
      else if (i === n - 1) { tx = p.x - pp.x; tz = p.z - pp.z; }
      const l = Math.hypot(tx, tz) || 1;
      const nx = -tz / l, nz = tx / l;
      const ageF = Math.min(1, p.age / WAKE_AGE);
      const half = 0.28 + 1.15 * ageF;
      const y = LEVEL + 0.035;
      const b = i * 6;
      wpos[b] = p.x + nx * half; wpos[b + 1] = y; wpos[b + 2] = p.z + nz * half;
      wpos[b + 3] = p.x - nx * half; wpos[b + 4] = y; wpos[b + 5] = p.z - nz * half;
      const u = i * 4;
      wuv[u] = 0; wuv[u + 1] = ageF;
      wuv[u + 2] = 1; wuv[u + 3] = ageF;
    }
    wakeGeo.attributes.position.needsUpdate = true;
    wakeGeo.attributes.uv.needsUpdate = true;
    wakeGeo.setDrawRange(0, (n - 1) * 6);
  };

  const moorW = toWorld(MOOR.x, MOOR.z);
  const pos = new THREE.Vector3(moorW[0], LEVEL, moorW[1]);
  // face roughly towards the lake centre (world direction from local delta: -delta)
  const centerW = toWorld(CX, CZ);
  let yaw = Math.atan2(centerW[0] - pos.x, centerW[1] - pos.z);
  let speed = 0, throttle = 0, riding = false;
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
  const findShore = () => {
    const [lx0, lz0] = toLocal(pos.x, pos.z);
    const vx = lx0 - CX, vz = lz0 - CZ;
    const l = Math.hypot(vx, vz) || 1;
    const dx = vx / l, dz = vz / l;
    for (let d = 0; d <= 80; d += 1) {
      const lx = lx0 + dx * d, lz = lz0 + dz * d;
      const r = lakeR(lx, lz);
      if (r < 1.14) continue;
      const h = hf.height(lx, lz);
      if (h >= LEVEL + 0.25) {
        const [wx, wz] = toWorld(lx, lz);
        return new THREE.Vector3(wx, h + 1.65, wz);
      }
    }
    return null;
  };
  const board = (sw) => {
    riding = true;
    sw.setRiding(true);
    throttle = 0; speed = 0;
    // keep the boat where it is; the camera eases into chase view
  };
  const alight = (sw) => {
    const p = findShore();
    if (!p) return;
    riding = false;
    sw.setRiding(false);
    const look = new THREE.Vector3(...toWorld(CX, CZ), LEVEL + 0.4);
    const dir = new THREE.Vector3().subVectors(look, p);
    dir.y = 0; dir.normalize();
    sw.setPose([p.x, p.y, p.z], [p.x + dir.x * 8, p.y - 0.35, p.z + dir.z * 8]);
  };
  const teleportToIsland = (sw) => {
    if (riding) return;
    const [lx, lz] = SPAWN.player;
    const h = hf.height(lx, lz);
    const wx = ISLAND_PLACEMENT.x - lx, wz = ISLAND_PLACEMENT.z - lz;
    const wy = (Number.isFinite(h) ? h : 0) + 1.65;
    // local +x (east, out to sea) is world -x after the island's 180-degree placement
    sw.setPose([wx, wy, wz], [wx - 10, wy - 0.25, wz]);
    sw.release();
  };
  const onKey = (e) => {
    if (e.code !== 'KeyF' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const sw = currentSwimmer;
    if (!sw) return;
    if (e.shiftKey) { teleportToIsland(sw); return; }
    if (!riding && canBoard(sw)) board(sw);
    else if (riding) alight(sw);
    else teleportToIsland(sw);
  };
  let currentSwimmer = null;
  addEventListener('keydown', onKey);

  function update(dt, time, swimmer) {
    currentSwimmer = swimmer;
    const inp = swimmer.input || { forward: 0, strafe: 0, boost: false };
    if (riding) {
      const throttleTarget = inp.forward;
      throttle = damp(throttle, throttleTarget, 3.2, dt);
      const maxSpeed = inp.boost ? 5.4 : 3.7;
      const target = throttle >= 0 ? throttle * maxSpeed : throttle * 1.25;
      speed += (target - speed) * (1 - Math.exp(-1.9 * dt));
      speed *= Math.exp(-0.35 * dt);
      if (Math.abs(speed) < 0.01) speed = 0;
      const turn = -inp.strafe * (0.5 + 0.16 * Math.min(Math.abs(speed), 4.5)) * Math.sign(speed || 1);
      yaw += turn * dt;
      const f = forwardOf(yaw);
      const nx = pos.x + f.x * speed * dt;
      const nz = pos.z + f.z * speed * dt;
      const [lx, lz] = toLocal(nx, nz);
      const r = lakeR(lx, lz);
      const ground = hf.height(lx, lz);
      const clamped = r > 0.92 || ground > LEVEL - 0.35;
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
        if (lakeR(tlx, tlz) <= 0.93 && hf.height(tlx, tlz) <= LEVEL - 0.35) { pos.x = tx; pos.z = tz; }
        speed *= 0.55;
      }
      // gentle bob
      const bob = Math.sin(time * 1.15 + pos.x * 0.05) * 0.025;
      group.position.set(pos.x, LEVEL + bob, pos.z);
      group.rotation.set(Math.sin(time * 0.9) * 0.012 + speed * 0.012, yaw, Math.sin(time * 1.2 + 0.7) * 0.018);
      const f2 = forwardOf(yaw);
      tmpCam.set(pos.x - f2.x * (7.8 + speed * 0.35), LEVEL + 3.5 + bob, pos.z - f2.z * (7.8 + speed * 0.35));
      camera.position.x = damp(camera.position.x, tmpCam.x, 5.5, dt);
      camera.position.y = damp(camera.position.y, tmpCam.y, 5.5, dt);
      camera.position.z = damp(camera.position.z, tmpCam.z, 5.5, dt);
      tmpLook.set(pos.x + f2.x * 4.0, LEVEL + 0.9, pos.z + f2.z * 4.0);
      camera.lookAt(tmpLook);
      const fov = 58 + Math.min(8, Math.abs(speed) * 1.4);
      if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = damp(camera.fov, fov, 3, dt); camera.updateProjectionMatrix(); }
      hint.textContent = 'F 下船（靠近岸边）';
      hint.style.display = findShore() ? 'block' : 'none';
      updateWake(dt);
    } else {
      const bob = Math.sin(time * 1.15 + pos.x * 0.05) * 0.025;
      group.position.set(pos.x, LEVEL + bob, pos.z);
      group.rotation.set(Math.sin(time * 0.9) * 0.012, yaw, Math.sin(time * 1.2 + 0.7) * 0.018);
      if (canBoard(swimmer)) {
        hint.textContent = 'F 上船';
        hint.style.display = 'block';
      } else {
        hint.style.display = 'none';
      }
      updateWake(dt);
    }
  }
  return {
    group, update, seat: { x: 0, y: 0.42, z: -0.45 },
    get riding() { return riding; }, position: pos, get yaw() { return yaw; }, get speed() { return speed; }, moor: MOOR,
  };
}
