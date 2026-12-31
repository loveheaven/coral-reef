// You, in the water. Momentum and drag make the swimming floaty; the surface is its own state machine:
// under water → a leap when you come up fast → floating with your eyes just above the swell → diving again.
// Keyboard, mouse and touch all end up as the same few numbers in `input`.
import * as THREE from 'three/webgpu';
import { waveHeight } from '../world/waves.js';
import { seabed } from '../world/layout.js';
import { clamp, mix } from '../core/noise.js';

const CENTRE = { x: -6, z: -14 };
const UP = new THREE.Vector3(0, 1, 0);
const FLOAT_EYE = 0.34;
// any lower while floating and the lens slices the water, showing a flat disc under the camera
const CLEAR = 0.15;
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));

/** Tops of the corals as a height grid, so you glide over them instead of through them. */
export function coralHeights(colonies) {
  const step = 0.35, x0 = -48, z0 = -72, w = 258, h = 320;
  const grid = new Float32Array(w * h).fill(-99);
  const shape = { staghorn: [0.6, 0.55], table: [0.8, 0.5], boulder: [0.45, 0.45], brain: [0.45, 0.4], fan: [0.35, 1.0], tubes: [0.2, 0.5], leather: [0.35, 0.35], digitate: [0.28, 0.25], cauliflower: [0.26, 0.28] };
  for (const c of colonies) {
    const s = shape[c.name];
    if (!s) continue;
    const radius = s[0] * c.scale, top = c.y + s[1] * c.scale;
    const i0 = Math.max(0, Math.floor((c.x - radius - x0) / step)), i1 = Math.min(w - 1, Math.ceil((c.x + radius - x0) / step));
    const j0 = Math.max(0, Math.floor((c.z - radius - z0) / step)), j1 = Math.min(h - 1, Math.ceil((c.z + radius - z0) / step));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(x0 + i * step - c.x, z0 + j * step - c.z) / (radius + step * 0.5);
        if (d > 1) continue;
        const k = j * w + i;
        grid[k] = Math.max(grid[k], top - d * d * s[1] * c.scale * 0.5);
      }
    }
  }
  return (x, z) => {
    const fx = (x - x0) / step, fz = (z - z0) / step;
    if (fx < 0 || fz < 0 || fx >= w - 1 || fz >= h - 1) return -99;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * w + i;
    const a = Math.max(grid[k], -8) * (1 - u) + Math.max(grid[k + 1], -8) * u;
    const b = Math.max(grid[k + w], -8) * (1 - u) + Math.max(grid[k + w + 1], -8) * u;
    return a * (1 - v) + b * v;
  };
}

/**
 * islandGround(x, z): height of walkable land in world coordinates, or -Infinity over water.
 * islandWaterLevel(x, z, time): height of the sea surface out there (the ported island has its own surf).
 */
export function createSwimmer({
  camera, element, colonies, coralTop = coralHeights(colonies),
  islandGround = () => -Infinity, islandWaterLevel = null, waterBottom = () => -Infinity,
  noDive = () => false, wadeDepth = () => 0.35,
}) {
  const groundAt = islandGround;
  const waterAt = islandWaterLevel || ((x, z, time) => waveHeight(x, z, time));
  const EYE_HEIGHT = 1.65;
  const WALK_SPEED = 1.8, WALK_SPRINT = 4.8;
  const MAX_SLOPE = Math.cos((40 * Math.PI) / 180); // block climbs up ground steeper than ~40 deg (cliffs, the falls escarpment)
  const MAX_STEP = 0.5; // block steps/ledges higher than 0.5 m, sliding along the single walkable axis
  // terrain normal (y component) at (x, z) sampled over ~1 m, matching the original island walker's hf.normal()
  const groundSlope = (x, z, gC) => {
    const e = 1.0;
    const gW = groundAt(x - e, z), gE = groundAt(x + e, z);
    const gS = groundAt(x, z - e), gN = groundAt(x, z + e);
    const gx = Number.isFinite(gE) && Number.isFinite(gW) ? (gE - gW) / (2 * e)
      : Number.isFinite(gE) ? (gE - gC) / e : Number.isFinite(gW) ? (gC - gW) / e : 0;
    const gz = Number.isFinite(gN) && Number.isFinite(gS) ? (gN - gS) / (2 * e)
      : Number.isFinite(gN) ? (gN - gC) / e : Number.isFinite(gS) ? (gC - gS) / e : 0;
    const gl = Math.hypot(gx, gz);
    return { gx, gz, gl, ny: 1 / Math.sqrt(1 + gx * gx + gz * gz) };
  };
  // Body radius used to keep the avatar out of walls / rock faces instead of only testing the centre point
  const BODY_RADIUS = 0.35;
  const RADIAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  /** true when the ring around (x, z) stays at or below maxY (no wall / rock face inside the body radius) */
  const bodyClear = (x, z, maxY) => {
    for (const [ax, az] of RADIAL) {
      const g = groundAt(x + ax * BODY_RADIUS, z + az * BODY_RADIUS);
      if (Number.isFinite(g) && g > maxY) return false;
    }
    return true;
  };
  /** bodyClear including the centre point (swimming walls are solid under the body too) */
  const bodyClearAll = (x, z, maxY) => {
    const gc = groundAt(x, z);
    return !(Number.isFinite(gc) && gc > maxY) && bodyClear(x, z, maxY);
  };
  /**
   * push a point out of a wall/terrain overlap: away from offending ring samples, and downhill when the centre itself
   * is inside the terrain. Returns [x, z] of the nearest clear point found (or the input if none).
   */
  const resolveOut = (x, z, maxY) => {
    let px = x, pz = z;
    for (let it = 0; it < 48; it++) {
      if (bodyClearAll(px, pz, maxY)) return [px, pz];
      let dx = 0, dz = 0;
      for (const [ax, az] of RADIAL) {
        const g = groundAt(px + ax * BODY_RADIUS, pz + az * BODY_RADIUS);
        if (Number.isFinite(g) && g > maxY) { dx -= ax; dz -= az; }
      }
      const gc = groundAt(px, pz);
      if (Number.isFinite(gc) && gc > maxY) {
        const e = 0.3;
        const hE = groundAt(px + e, pz), hW = groundAt(px - e, pz);
        const hS = groundAt(px, pz + e), hN = groundAt(px, pz - e);
        let gx = 0, gz = 0;
        if (Number.isFinite(hE) && Number.isFinite(hW)) gx = hE - hW;
        else if (Number.isFinite(hE)) gx = 1; else if (Number.isFinite(hW)) gx = -1;
        if (Number.isFinite(hS) && Number.isFinite(hN)) gz = hS - hN;
        else if (Number.isFinite(hS)) gz = 1; else if (Number.isFinite(hN)) gz = -1;
        const gl = Math.hypot(gx, gz);
        if (gl > 1e-5) { dx -= gx / gl; dz -= gz / gl; }
      }
      const dl = Math.hypot(dx, dz);
      if (dl < 1e-6) break;
      px += (dx / dl) * 0.15;
      pz += (dz / dl) * 0.15;
    }
    return [px, pz];
  };
  const input = { forward: 0, strafe: 0, rise: 0, turn: 0, boost: false };
  const keys = new Set();
  const touchMove = { x: 0, y: 0 };
  let touchBoost = false;
  let dolly = 0, wantDolly = 0;
  const buttons = { up: false, down: false };
  const listeners = [];
  const emit = (type, data = {}) => { for (const l of listeners) l(type, data); };

  const position = camera.position.clone();
  const velocity = new THREE.Vector3();
  const wish = new THREE.Vector3(), forward = new THREE.Vector3(), right = new THREE.Vector3(), viewDir = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  let yaw = 0, pitch = 0, wantYaw = 0, wantPitch = 0, roll = 0;
  let state = 'under';
  let held = true; // fixed shot: nothing moves until the player does something
  let riding = false; // in the lake boat: keep reading keys but leave the camera to the boat
  let initialPose = true; // setPose holds a fixed shot, so the first look/click must not switch state
  let stroke = 0, breath = 3.5, sinceLook = 10, levelling = 0, fovKick = 0, stateAge = 10;

  function lookFrom(from, to) {
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
    wantYaw = yaw = Math.atan2(-dx, -dz);
    wantPitch = pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }

  /** Place the swimmer and hold still (fixed cameras, the recorder). */
  function setPose(from, to) {
    position.set(...from);
    camera.position.copy(position);
    velocity.set(0, 0, 0);
    lookFrom(from, to);
    roll = 0;
    dolly = wantDolly = 0;
    held = true;
    const g = groundAt(from[0], from[2]);
    state = Number.isFinite(g) && from[1] > g + EYE_HEIGHT * 0.6 ? 'walk' : from[1] > 0.05 ? 'float' : 'under';
    initialPose = true;
    apply(0);
    emit('teleport', { under: state === 'under' });
  }

  /** Move a held camera along a scripted shot, frame by frame (the recorder). */
  function drive(from, to, bank = 0) {
    position.set(...from);
    camera.position.copy(position);
    lookFrom(from, to);
    roll = bank;
    held = true;
    state = from[1] > 0.05 ? 'float' : 'under';
    apply(0);
  }

  /** Give a driven camera back to the swimming physics, keeping its momentum. */
  function handover(momentum) {
    velocity.set(...momentum);
    state = 'under';
    stateAge = 10;
    levelling = 0;
    held = false;
  }

  let script = null;

  function apply() {
    euler.set(pitch, yaw, roll);
    camera.quaternion.setFromEuler(euler);
  }

  function release() {
    if (!held) return;
    held = false;
    emit('start');
  }

  function look(dx, dy) {
    release();
    wantYaw -= dx;
    wantPitch = clamp(wantPitch - dy, -1.45, 1.45);
    sinceLook = 0;
  }

  // ---------- keyboard and mouse ----------
  const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyC', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);
  addEventListener('keydown', (e) => {
    if (!KEYS.has(e.code) || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    keys.add(e.code);
    release();
    emit('gesture');
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());

  let dragging = false;
  element.addEventListener('mousedown', () => {
    emit('gesture');
    release();
    dragging = true;
    // pointer lock can be refused (embedded pages, headless); dragging still looks around
    try { element.requestPointerLock?.()?.catch?.(() => {}); } catch { /* fine */ }
  });
  addEventListener('mouseup', () => { dragging = false; });
  addEventListener('mousemove', (e) => {
    const locked = document.pointerLockElement === element;
    if (!locked && !dragging) return;
    // some browsers report a huge jump on the first locked event
    if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
    const k = locked ? 0.0021 : 0.0036;
    look(e.movementX * k, e.movementY * k);
  });

  // ---------- touch: one finger looks, two fingers swim, pinch zooms ----------
  // Like an orbit viewer: any single finger turns the view, no left/right split. Two fingers
  // dragged together swim (forward/back/strafe); spreading them pushes the camera in, pinching pulls it out.
  const touches = new Map();
  let touchAnchor = null, lastPinch = 0;
  const pair = () => [...touches.values()].slice(0, 2);
  const pairAnchor = () => {
    const [a, b] = pair();
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  const clearTouchMove = () => {
    touchMove.x = touchMove.y = 0;
    touchBoost = false;
    touchAnchor = null;
    lastPinch = 0;
  };
  element.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    // no mouse events made up from the touch afterwards: they would ask for pointer lock on a phone
    e.preventDefault();
    emit('gesture');
    release();
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    element.setPointerCapture?.(e.pointerId);
    clearTouchMove();
    if (touches.size >= 2) {
      touchAnchor = pairAnchor();
      lastPinch = touchAnchor.dist;
    }
  });
  element.addEventListener('pointermove', (e) => {
    const t = touches.get(e.pointerId);
    if (!t) return;
    const px = t.x, py = t.y;
    t.x = e.clientX;
    t.y = e.clientY;
    if (touches.size === 1) {
      look((t.x - px) * 0.0052, (t.y - py) * 0.0052);
      return;
    }
    if (!touchAnchor) {
      touchAnchor = pairAnchor();
      lastPinch = touchAnchor.dist;
      return;
    }
    const [a, b] = pair();
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const radius = 56;
    let dx = (cx - touchAnchor.cx) / radius, dy = (cy - touchAnchor.cy) / radius;
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    touchMove.x = dx;
    touchMove.y = -dy;
    touchBoost = Math.hypot(dx, dy) > 0.98;
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (lastPinch > 0 && dist > 0) {
      const change = Math.log(dist / lastPinch);
      if (Math.abs(change) > 0.0005) {
        const delta = change * 2.2;
        wantDolly = clamp(wantDolly + delta, -2.5, 3.5);
        emit('pinch', { delta });
      }
    }
    lastPinch = dist;
  });
  const lift = (e) => {
    if (!touches.delete(e.pointerId)) return;
    clearTouchMove();
    if (touches.size >= 2) {
      touchAnchor = pairAnchor();
      lastPinch = touchAnchor.dist;
    }
  };
  element.addEventListener('pointerup', lift);
  element.addEventListener('pointercancel', lift);
  element.addEventListener('contextmenu', (e) => e.preventDefault());

  const key = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);

  function readInput() {
    input.forward = clamp(key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown') + touchMove.y, -1, 1);
    input.strafe = clamp(key('KeyD') - key('KeyA') + touchMove.x, -1, 1);
    input.rise = clamp(key('Space', 'KeyE') - key('KeyC', 'KeyQ') + (buttons.up ? 1 : 0) - (buttons.down ? 1 : 0), -1, 1);
    input.turn = key('ArrowRight') - key('ArrowLeft');
    input.boost = !!key('ShiftLeft', 'ShiftRight') || touchBoost;
    if (script) Object.assign(input, script);
  }

  function setState(next) {
    state = next;
    stateAge = 0;
  }

  function step(dt, time) {
    stateAge += dt;
    const wy = waterAt(position.x, position.z, time);
    const ground = groundAt(position.x, position.z);
    forward.set(0, 0, -1).applyEuler(euler.set(pitch, yaw, 0));
    right.set(1, 0, 0).applyEuler(euler.set(0, yaw, 0));

    // ---------- walking on dry land (ported island or the reef islet) ----------
    if (state === 'walk') {
      // Walk horizontally in the direction you are looking (pitch controls how far ahead you aim, not flight).
      if (!Number.isFinite(ground)) {
        // just stepped off dry land into the sea
        setState('float');
        position.y = Math.max(position.y, wy + CLEAR);
        velocity.y = 0;
        return 0;
      }
      const horiz = Math.hypot(forward.x, forward.z) || 1;
      const fx = forward.x / horiz, fz = forward.z / horiz;
      const speed = input.boost ? WALK_SPRINT : WALK_SPEED;
      wish.set(0, 0, 0);
      wish.x = fx * input.forward + right.x * input.strafe * 0.8;
      wish.z = fz * input.forward + right.z * input.strafe * 0.8;
      if (wish.lengthSq() > 1) wish.normalize();
      const accel = wish.lengthSq() > 0.01 ? 10 : 12;
      velocity.x += (wish.x * speed - velocity.x) * (1 - Math.exp(-accel * dt));
      velocity.z += (wish.z * speed - velocity.z) * (1 - Math.exp(-accel * dt));
      const ox = position.x, oz = position.z;
      let nx = ox + velocity.x * dt, nz = oz + velocity.z * dt;
      const feet = position.y - EYE_HEIGHT;
      const gNext = groundAt(nx, nz);
      if (Number.isFinite(gNext) && gNext - feet > MAX_STEP) {
        // a wall/ledge too tall to step onto: keep whichever single-axis part of the move stays walkable
        const gxOnly = groundAt(nx, oz), gzOnly = groundAt(ox, nz);
        const okX = Number.isFinite(gxOnly) && gxOnly - feet <= MAX_STEP;
        const okZ = Number.isFinite(gzOnly) && gzOnly - feet <= MAX_STEP;
        const mx = nx - ox, mz = nz - oz;
        if (okX && (!okZ || Math.abs(mx) >= Math.abs(mz))) { nx = ox + mx; nz = oz; }
        else if (okZ) { nx = ox; nz = oz + mz; }
        else { nx = ox; nz = oz; }
      }
      const gStep = groundAt(nx, nz);
      if (Number.isFinite(gStep) && gStep > ground + 0.02) {
        // slope limit (same 1 m sampling as the original island walker): cannot climb cliffs/escarpments
        const { gx, gz, ny, gl } = groundSlope(nx, nz, gStep);
        if (ny < MAX_SLOPE && gl > 1e-4) {
          // steep rock: strip the uphill part of the motion so you slide along the contour instead of climbing
          const upx = gx / gl, upz = gz / gl;
          const along = velocity.x * upx + velocity.z * upz;
          if (along > 0) {
            velocity.x -= upx * along;
            velocity.z -= upz * along;
          }
          nx = ox + velocity.x * dt; nz = oz + velocity.z * dt;
        }
      }
      // keep the body radius out of steep banks / rock faces: if the candidate puts the ring into a wall, slide
      // along the single axes; if even the current spot overlaps the wall, push away from it instead of freezing
      const stepTop = ground + MAX_STEP;
      if (!bodyClear(nx, nz, stepTop)) {
        const okX = bodyClear(nx, oz, stepTop);
        const okZ = bodyClear(ox, nz, stepTop);
        const mx = nx - ox, mz = nz - oz;
        if (okX && (!okZ || Math.abs(mx) >= Math.abs(mz))) { nx = ox + mx; nz = oz; }
        else if (okZ) { nx = ox; nz = oz + mz; }
        else {
          nx = ox; nz = oz; velocity.x = 0; velocity.z = 0;
          if (!bodyClear(ox, oz, stepTop)) {
            const [px, pz] = resolveOut(ox, oz, stepTop);
            if (bodyClear(px, pz, stepTop)) { nx = px; nz = pz; }
          }
        }
      }
      position.x = nx;
      position.z = nz;
      const g2 = groundAt(position.x, position.z);
      if (!Number.isFinite(g2) || g2 < wy - wadeDepth(position.x, position.z)) {
        const vh = Math.hypot(velocity.x, velocity.z);
        const ledge = position.y - EYE_HEIGHT - wy;
        if (input.boost && input.forward > 0.2 && vh > 2.0) {
          // sprinting off the shore/boardwalk into the water: leap into a running dive
          setState('dive');
          velocity.y = 0.6;
        } else if (ledge > 0.8) {
          // walked off a raised boardwalk / edge: fall under gravity, then splash and swim
          setState('fall');
          velocity.y = 0;
        } else {
          // the shore drops into water again: slip back into a float, keeping your momentum
          setState('float');
          position.y = Math.max(position.y, wy + CLEAR);
          velocity.y = 0;
        }
      } else {
        // a boardwalk/rock lip can step up ~0.4 m from the sand; lift onto it rather than clipping through
        position.y = damp(position.y, g2 + EYE_HEIGHT, 12, dt);
        velocity.y = 0;
      }
      return Math.min(1, Math.hypot(velocity.x, velocity.z) / WALK_SPEED);
    }
    // ---------- running dive / falling off an edge ----------
    if (state === 'dive' || state === 'fall') {
      velocity.y -= 5.6 * dt;
      const airDrag = state === 'dive' ? 0.1 : 0.05;
      velocity.x *= 1 - airDrag * dt;
      velocity.z *= 1 - airDrag * dt;
      position.addScaledVector(velocity, dt);
      const wy2 = waterAt(position.x, position.z, time);
      const g2 = groundAt(position.x, position.z);
      const rootY = position.y - EYE_HEIGHT;
      if (Number.isFinite(g2) && g2 > wy2 + 0.05 && rootY <= g2) {
        // landed on dry ground / a lower deck
        setState('walk');
        position.y = g2 + EYE_HEIGHT;
        velocity.y = 0;
      } else if (rootY <= wy2 + 0.05) {
        // splash into the sea, then keep swimming at the surface
        const impact = Math.max(0, -velocity.y);
        const hit = position.clone();
        hit.y = wy2;
        emit('splashdown', { at: hit, speed: impact });
        position.y = wy2 + CLEAR;
        velocity.y = 0;
        velocity.x *= 0.5;
        velocity.z *= 0.5;
        setState('float');
        levelling = 1.8;
      }
      return Math.min(1, Math.hypot(velocity.x, velocity.z) / WALK_SPEED);
    }
    // A swimmer left above the sea fallback (the water lookup ended between two inland bodies) would otherwise stay
    // floating on waveHeight = 0 and sink through the island: step onto the dry land where we still are above it.
    const lostInland = wy < 5 && position.y > 5 && Number.isFinite(ground) && ground > 5;
    if (lostInland && state !== 'walk' && state !== 'dive' && state !== 'fall' && position.y < ground + EYE_HEIGHT + 0.55) {
      setState('walk');
      position.y = ground + EYE_HEIGHT;
      velocity.y = 0;
      return 0;
    }
    // wading ashore: once the sand rises to your chest, step out onto the land.
    // Do not snap up onto raised decks/viaducts (4m above the water): only a low shoreline (<= 0.8m above the sea) is climbable.
    // only step out onto a gently sloped bank: steep rock faces (the falls escarpment) are not walkable shore
    if (state !== 'under' && groundSlope(position.x, position.z, ground).ny >= MAX_SLOPE &&
      ground > wy - wadeDepth(position.x, position.z) && ground <= wy + 0.8 && position.y < ground + EYE_HEIGHT + 0.55 && position.y > wy - 0.1) {
      setState('walk');
      position.y = ground + EYE_HEIGHT;
      velocity.y = 0;
      return 0;
    }

    const surface = state === 'float';
    if (surface) forward.y = 0, forward.normalize();
    wish.set(0, 0, 0)
      .addScaledVector(forward, input.forward)
      .addScaledVector(right, input.strafe * 0.8)
      .addScaledVector(UP, input.rise);
    if (wish.lengthSq() > 1) wish.normalize();
    const effort = wish.length();

    // a flutter kick: thrust pulses as you swim
    stroke += dt * (effort > 0.05 ? (input.boost ? 9.5 : 6.2) : 1.2);
    const thrust = (input.boost ? 6.4 : 3.3) * (1 + 0.16 * Math.sin(stroke) * effort);
    const diving = surface && !noDive(position.x, position.z) && (input.rise < -0.1 || (pitch < -0.34 && input.forward > 0.2));

    if (state === 'air') {
      velocity.y -= 5.6 * dt;
      velocity.x *= 1 - 0.15 * dt;
      velocity.z *= 1 - 0.15 * dt;
    } else {
      velocity.addScaledVector(wish, thrust * dt);
      const drag = effort > 0.05 ? 1.7 : 1.25;
      velocity.x -= velocity.x * drag * dt;
      velocity.z -= velocity.z * drag * dt;
      if (!surface) velocity.y -= velocity.y * drag * dt;
    }

    if (surface) {
      // buoyancy holds the eyes just clear of the swell
      velocity.y += ((wy + FLOAT_EYE - position.y) * 13 - velocity.y * 4.2) * dt;
      if (diving && stateAge > 0.4) {
        setState('under');
        velocity.y = -1.35;
        velocity.addScaledVector(forward, 0.4);
        emit('dive', { at: position, speed: 1.4 });
      }
    }

    const wasX = position.x, wasZ = position.z;
    position.addScaledVector(velocity, dt);
    if (state === 'float' || state === 'under') {
      // rock walls / steep banks reaching the waterline are solid: keep the body radius out of them (a centre-point
      // test let half the body enter the bank/rock face)
      const wNew = waterAt(position.x, position.z, time);
      // a low bank that only reaches a few centimetres above the waterline is still walkable shore (the walk-out
      // check takes over once it is shallow); only rock faces rising clear of the water are walls
      const limit = wNew + 0.1;
      if (!bodyClearAll(position.x, position.z, limit)) {
        // push the body out of the bank/rock instead of freezing against it (stepping off a rock into deep water
        // could leave the ring overlapping the rock, which used to lock the swimmer in place)
        const [px, pz] = resolveOut(position.x, position.z, limit);
        if (bodyClearAll(px, pz, limit)) {
          position.x = px;
          position.z = pz;
          velocity.x *= 0.15;
          velocity.z *= 0.15;
        } else {
          position.x = wasX;
          position.z = wasZ;
          velocity.x = 0;
          velocity.z = 0;
        }
      }
    }

    // ---------- the surface ----------
    if (state === 'under') {
      if (position.y > wy - 0.1 && velocity.y > 0.04 && stateAge > 0.35) {
        if (velocity.y > 0.7) {
          velocity.y = Math.min(3.5, velocity.y * 1.2 + 1.5);
          position.y = wy + 0.03;
          setState('air');
          emit('breach', { at: position, speed: velocity.y });
        } else {
          position.y = wy + CLEAR;
          setState('float');
          emit('surface', { at: position, speed: velocity.y });
        }
        levelling = 1.8;
      } else if (position.y > wy - 0.2 && velocity.y <= 0.04) {
        // never hang with the lens half in the water
        velocity.y -= 0.9 * dt;
      }
    } else if (state === 'air') {
      if (position.y < wy + FLOAT_EYE * 0.75 && velocity.y < 0) {
        emit('splashdown', { at: position, speed: -velocity.y });
        velocity.y *= 0.28;
        if (input.rise < -0.1) setState('under');
        else setState('float');
      }
    }

    if (state === 'float' && position.y < wy + CLEAR) {
      position.y = wy + CLEAR;
      velocity.y = Math.max(0, velocity.y);
    }
    // on the island's raised river/lake the surface is a floor for the eye too: no underwater view from below
    if (noDive(position.x, position.z) && state !== 'walk' && state !== 'dive' && state !== 'fall') {
      if (position.y < wy + CLEAR) {
        position.y = wy + CLEAR;
        velocity.y = Math.max(0, velocity.y);
      }
      if (state === 'under' || state === 'air') setState('float');
    }

    // ---------- the edges of the world ----------
    if (position.y < wy - 0.02) {
      const islandFloor = Number.isFinite(ground) ? ground + 0.65 : -Infinity;
      // a raised inland water body (the island lake) has its own bed: stop at the lake bottom instead of
      // falling through to the ocean floor under the island
      const bed = waterBottom(position.x, position.z);
      const bottomFloor = Number.isFinite(bed) ? bed + 0.55 : -Infinity;
      const floor = Math.max(seabed(position.x, position.z) + 0.65, coralTop(position.x, position.z) + 0.36, islandFloor, bottomFloor);
      if (position.y < floor) {
        const stop = Math.min(floor, Math.max(-0.6, Math.max(islandFloor, bottomFloor)));
        position.y = damp(position.y, stop, 7, dt);
        if (velocity.y < 0) velocity.y *= Math.exp(-8 * dt);
      }
      if (position.y < -14) { position.y = -14; velocity.y = Math.max(0, velocity.y); }
    }
    // No invisible reef boundary or island keep-out: you can swim continuously to the ported island.

    // exhale now and then
    if (state === 'under') {
      breath -= dt * (input.boost ? 1.5 : 1);
      if (breath <= 0 && position.y < wy - 0.8) {
        breath = 4.5 + Math.random() * 2.5;
        emit('breath', { at: position, forward });
      }
    }
    return effort;
  }

  return {
    input,
    buttons,
    position,
    velocity,
    get state() { return state; },
    get riding() { return riding; },
    setRiding(on) { riding = !!on; },
    get yaw() { return yaw; },
    get pitch() { return pitch; },
    get held() { return held; },
    get dolly() { return dolly; },
    on(listener) { listeners.push(listener); },
    setPose,
    drive,
    handover,
    /** Scripted input (the recorder); null gives the controls back. */
    set script(next) { script = next; },
    release,
    /** Scripted steering for the recorder and tests. */
    steer(nextYaw, nextPitch) {
      wantYaw = nextYaw;
      wantPitch = nextPitch;
      release();
    },
    update(dt, time, baseFov) {
      readInput();
      if (riding || held || dt <= 0) return;
      if (initialPose) {
        // sync the physics state with the held pose before the first movement
        initialPose = false;
        const g = groundAt(position.x, position.z);
        const wy = waterAt(position.x, position.z, time);
        state = Number.isFinite(g) && position.y > g + EYE_HEIGHT * 0.6 ? 'walk' : position.y > wy + 0.05 ? 'float' : 'under';
      }
      sinceLook += dt;
      wantYaw -= input.turn * 1.7 * dt;

      // after breaking the surface, the view eases toward the horizon unless you are looking around
      if (levelling > 0) {
        levelling -= dt;
        if (sinceLook > 0.45) wantPitch = damp(wantPitch, -0.12, 2.2, dt);
      }

      const lastYaw = yaw;
      yaw = damp(yaw, wantYaw, 16, dt);
      pitch = damp(pitch, wantPitch, 16, dt);
      const turnRate = (yaw - lastYaw) / dt;

      const sub = Math.max(1, Math.ceil(dt / (1 / 60)));
      let effort = 0;
      for (let i = 0; i < sub; i++) effort = step(dt / sub, time - dt + (dt / sub) * (i + 1));

      const under = state === 'under';
      roll = damp(roll, clamp(-turnRate * 0.028, -0.06, 0.06) - input.strafe * 0.022 + (under ? Math.sin(time * 0.53) * 0.006 : 0), 3.5, dt);
      camera.position.copy(position);
      if (under) {
        camera.position.y += Math.sin(time * 1.25) * 0.014 + Math.sin(stroke) * 0.007 * effort;
      }
      apply();
      dolly = damp(dolly, wantDolly, 12, dt);
      if (Math.abs(dolly) > 0.0005) {
        viewDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
        camera.position.addScaledVector(viewDir, dolly);
        camera.position.y = Math.max(camera.position.y, seabed(camera.position.x, camera.position.z) + 0.12);
      }

      fovKick = damp(fovKick, mix(0, 5, clamp((velocity.length() - 1.7) / 1.8)), 3, dt);
      const fov = baseFov + fovKick;
      if (Math.abs(camera.fov - fov) > 0.02) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    },
  };
}
