// Third-person Sasha avatar for the surfacing/walking/swimming player.
// Sasha is loaded once, placed at the swimmer's feet (on land) or waterline (swimming),
// animated from her embedded clips, and watched by a follow camera behind her.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import beachAssets from '../../model/runtime/beach-report.json';
import { waveHeight } from '../world/waves.js';
import { clamp } from '../core/noise.js';
import { Footprints, printU } from './footprints.js';

const EYE_HEIGHT = 1.65;     // swimmer.js
const SWIM_FLOAT = -0.64;    // Sasha's Swimming clip height relative to the waterline
const TREAD_SINK = 1.18;     // upright Treading Water root below the surface
const BASE_DISTANCE = 3.8;
const SHOULDER = 0.35;
const LOOK_HEIGHT = 1.3;     // follow target above her feet on land
const CAMERA_FLOOR = 0.28;   // keep the camera above the water / ground
const SIT_HIP = 0.307;       // hip height in Sasha's Sitting Idle clip (model units, before holder scale)

const dampAngle = (a, b, rate, dt) => {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * (1 - Math.exp(-rate * dt));
};

export async function createSashaAvatar({ camera, swimmer, islandGround, sandAt, waterAt = waveHeight, waterBottom = () => -Infinity, boat = null }) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync(beachAssets.sasha.url);
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const height = 1.64;
  const scale = height / Math.max(size.y, 1e-4);

  const inner = new THREE.Group();
  inner.add(scene);
  inner.position.set(-center.x, -box.min.y, -center.z);
  const baseX = inner.position.x, baseY = inner.position.y, baseZ = inner.position.z;

  const holder = new THREE.Group();
  holder.name = 'sasha-player';
  holder.scale.setScalar(scale);
  holder.add(inner);
  holder.visible = false;

  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.transparent) m.depthWrite = false;
    }
  });

  const rig = scene.getObjectByName('rig');
  const feet = [];
  // GLTFLoader strips dots from node names (DEF-foot.L -> DEF-footL), so match normalised names.
  const bone = (want) => {
    let hit = null;
    scene.traverse((o) => {
      if (hit || !o.name) return;
      if (o.name.toLowerCase().replace(/[^a-z0-9]/g, '') === want) hit = o;
    });
    return hit;
  };
  for (const [suffix, side] of [['L', -1], ['R', 1]]) {
    const foot = bone(`deffoot${suffix.toLowerCase()}`);
    const toe = bone(`deftoe${suffix.toLowerCase()}`);
    if (foot && toe) feet.push({ foot, toe, side });
  }
  const prints = new Footprints();
  const lastPrint = [new THREE.Vector3(1e9, 0, 0), new THREE.Vector3(1e9, 0, 0)];
  const footA = new THREE.Vector3(), toeA = new THREE.Vector3();
  let lastFootPhase = 0, wasMoving = false, currentTime = 0;

  function stampFootprints(both = false) {
    if (!sandAt || feet.length < 2) return;
    holder.updateMatrixWorld(true);
    let chosen = feet;
    if (!both) {
      // the planted foot is the lower one
      let low = Infinity, planted = feet[0];
      for (const f of feet) {
        f.foot.getWorldPosition(footA);
        f.toe.getWorldPosition(toeA);
        const y = footA.y + toeA.y;
        if (y < low) { low = y; planted = f; }
      }
      chosen = [planted];
    }
    const speedNow = Math.hypot(swimmer.velocity.x, swimmer.velocity.z);
    const run = THREE.MathUtils.smoothstep(speedNow, 2.0, 4.8);
    for (const f of chosen) {
      f.foot.getWorldPosition(footA);
      f.toe.getWorldPosition(toeA);
      const x = (footA.x + toeA.x) / 2, z = (footA.z + toeA.z) / 2;
      let fx = toeA.x - footA.x, fz = toeA.z - footA.z;
      const l = Math.hypot(fx, fz);
      if (l > 1e-4) { fx /= l; fz /= l; } else { fx = Math.sin(heading); fz = Math.cos(heading); }
      const sample = sandAt(x, z);
      if (!sample) continue;
      if (sample.y < waterAt(x, z, currentTime) - 0.03) continue;
      const last = lastPrint[f.side > 0 ? 1 : 0];
      if (Math.hypot(x - last.x, z - last.z) < 0.12) continue;
      last.set(x, sample.y, z);
      const depth = (0.011 + 0.011 * run) * (sample.wet ? 0.8 : 1) * (both ? 1.25 : 1);
      prints.stamp(x, sample.y, z, sample.n, fx, fz, f.side, depth, both ? 0.25 : run, sample.wet, sample.life, currentTime);
    }
  }

  const mixer = new THREE.AnimationMixer(scene);
  const actions = new Map();
  const durations = new Map();
  for (const clip of gltf.animations) {
    const a = mixer.clipAction(clip);
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.play();
    a.paused = true;
    a.enabled = false;
    a.setEffectiveWeight(0);
    actions.set(clip.name, a);
    durations.set(clip.name, clip.duration);
  }
  const rootTracks = new Map(gltf.animations.map((clip) => [
    clip.name,
    rig ? clip.tracks.find((t) => t.name === `${rig.name}.position`)?.createInterpolant() : null,
  ]));
  const strides = new Map();
  for (const clip of gltf.animations) {
    const it = rootTracks.get(clip.name);
    if (!it) { strides.set(clip.name, 0); continue; }
    const a = it.evaluate(0), b = it.evaluate(clip.duration);
    strides.set(clip.name, Math.hypot(b[0] - a[0], b[2] - a[2]) * scale);
  }
  for (const name of ['Idle', 'Walk', 'Running', 'Swimming', 'Treading Water', 'Run To Dive']) {
    if (!actions.has(name)) throw new Error('Missing Sasha clip: ' + name);
  }

  const weights = {};
  const tmpV = new THREE.Vector3(), target = new THREE.Vector3(), smoothTarget = new THREE.Vector3();
  const desiredPos = new THREE.Vector3(), desiredQuat = new THREE.Quaternion();
  const blendFromPos = new THREE.Vector3(), blendFromQuat = new THREE.Quaternion();
  const forward = new THREE.Vector3(), right = new THREE.Vector3(), back = new THREE.Vector3();
  let heading = 0, hasHeading = false;
  let active = false, blend = 0;
  let locoPhase = 0, swimTime = 0, treadTime = 0, idleTime = 0, airTime = 0, lastState = null;
  let rideTime = 0;
  let snapNext = false;
  const seatVec = new THREE.Vector3();
  swimmer.on?.((type) => { if (type === 'teleport') snapNext = true; });

  function hidden() {
    holder.visible = false;
    active = false;
    blend = 0;
    hasHeading = false;
    wasMoving = false;
  }

  function updateRiding(dt, time) {
    currentTime = time;
    printU.time.value = time;
    const k = 1 - Math.exp(-dt * 12);
    for (const name of actions.keys()) {
      const cur = weights[name] ?? 0;
      const t = name === 'Sitting Idle' ? 1 : 0;
      let w = cur + (t - cur) * k;
      if (w < 0.002 && t === 0) w = 0;
      weights[name] = w;
      const a = actions.get(name);
      a.enabled = w > 0.002;
      a.setEffectiveWeight(w);
    }
    if (!actions.has('Sitting Idle')) return;
    rideTime = (rideTime + dt) % durations.get('Sitting Idle');
    actions.get('Sitting Idle').time = rideTime;
    mixer.update(0);
    let compX = 0, compZ = 0;
    for (const [name, a] of actions) {
      const w = weights[name] ?? 0;
      if (w < 0.002) continue;
      const root = rootTracks.get(name)?.evaluate(a.time);
      if (root) { compX += root[0] * w; compZ += root[2] * w; }
    }
    inner.position.x = baseX - compX;
    inner.position.z = baseZ - compZ;
    inner.position.y = baseY;
    const g = boat.group;
    g.updateMatrixWorld();
    const seat = boat.seat;
    // hip joint height of the sitting clip relative to the holder origin (model units * holder scale)
    seatVec.set(seat.x, seat.y - SIT_HIP * scale, seat.z);
    g.localToWorld(seatVec);
    holder.position.copy(seatVec);
    holder.quaternion.copy(g.quaternion);
    holder.visible = true;
    active = false;
    blend = 0;
    hasHeading = false;
    wasMoving = false;
    lastState = null;
  }

  function update(dt, time) {
    if (!(dt > 0)) dt = 0;
    currentTime = time;
    printU.time.value = time;
    const state = swimmer.state;
    if (swimmer.riding && boat) {
      updateRiding(dt, time);
      return;
    }
    if (state === 'under' || swimmer.held) {
      hidden();
      return;
    }
    const pos = swimmer.position;
    const vel = swimmer.velocity;
    const speed = Math.hypot(vel.x, vel.z);
    const wave = waterAt(pos.x, pos.z, time);

    // --- desired clip weights ---
    if (state !== lastState) {
      if (state === 'dive' || state === 'fall') airTime = 0;
      lastState = state;
    }
    const tw = {};
    if (state === 'walk') {
      const inp = swimmer.input || {};
      const moving = Math.hypot(inp.forward || 0, inp.strafe || 0) > 0.08 || speed > 0.15;
      if (!moving) tw.Idle = 1;
      else tw[inp.boost ? 'Running' : 'Walk'] = 1;
    } else if (state === 'dive' || state === 'fall') {
      tw['Run To Dive'] = 1;
    } else {
      // Idle on the surface: treading water. WASD (swim input) switches to the swimming clip.
      const inp = swimmer.input || {};
      const moving = Math.hypot(inp.forward || 0, inp.strafe || 0) > 0.08;
      tw.Swimming = moving ? 1 : 0;
      tw['Treading Water'] = moving ? 0 : 1;
    }
    const k = 1 - Math.exp(-dt * 12);
    for (const name of actions.keys()) {
      const cur = weights[name] ?? 0;
      const t = tw[name] ?? 0;
      let w = cur + (t - cur) * k;
      if (w < 0.002 && t === 0) w = 0;
      weights[name] = w;
      const a = actions.get(name);
      a.enabled = w > 0.002;
      a.setEffectiveWeight(w);
    }

    // --- clip times ---
    if (state === 'walk') {
      const targetName = Object.keys(tw)[0];
      const stride = strides.get(targetName) || 1;
      if (speed > 0.05) locoPhase = (locoPhase + dt * speed / Math.max(stride, 0.05)) % 1;
      for (const [name, a] of actions) {
        if (name === 'Walk' || name === 'Slow Run' || name === 'Running' || name === 'Fast Run') {
          a.time = locoPhase * durations.get(name);
        }
      }
      idleTime = (idleTime + dt) % durations.get('Idle');
      actions.get('Idle').time = idleTime;
    } else if (state === 'dive' || state === 'fall') {
      const dur = durations.get('Run To Dive');
      const a = actions.get('Run To Dive');
      if (state === 'dive') {
        airTime = Math.min(dur, airTime + dt);
        a.time = airTime;
      } else {
        a.time = dur * 0.8; // airborne dive pose while falling off an edge
      }
    } else {
      const swimScale = clamp(speed / 0.9, 0.75, 2.2);
      swimTime = (swimTime + dt * swimScale) % durations.get('Swimming');
      actions.get('Swimming').time = swimTime;
      treadTime = (treadTime + dt) % durations.get('Treading Water');
      actions.get('Treading Water').time = treadTime;
    }
    // apply the paused actions at their chosen times and weights (no mixer time step)
    mixer.update(0);

    // --- root-motion cancellation, weighted across blends ---
    let compX = 0, compZ = 0;
    for (const [name, a] of actions) {
      const w = weights[name] ?? 0;
      if (w < 0.002) continue;
      const root = rootTracks.get(name)?.evaluate(a.time);
      if (root) { compX += root[0] * w; compZ += root[2] * w; }
    }
    inner.position.x = baseX - compX;
    inner.position.z = baseZ - compZ;
    inner.position.y = baseY;

    // --- placement ---
    const wSwim = weights.Swimming ?? 0, wTread = weights['Treading Water'] ?? 0;
    const wDenom = wSwim + wTread;
    const swimMix = wDenom > 1e-4 ? wSwim / wDenom : 0;
    let rootY, targetY;
    if (state === 'walk') {
      rootY = pos.y - EYE_HEIGHT;
      targetY = rootY + LOOK_HEIGHT;
    } else {
      const bed = waterBottom(pos.x, pos.z);
      if (state === 'dive' || state === 'fall') {
        rootY = Math.max(wave + SWIM_FLOAT, pos.y - EYE_HEIGHT);
        if (Number.isFinite(bed)) rootY = Math.max(rootY, bed + 0.02);
        targetY = rootY + 0.95;
      } else {
        rootY = wave + THREE.MathUtils.lerp(-TREAD_SINK, SWIM_FLOAT, swimMix);
        // in shallow water the upright treading pose (root 1.18 m under the waterline) would put her feet/legs below
        // the bed: keep the root on the bottom instead
        if (Number.isFinite(bed)) rootY = Math.max(rootY, bed + 0.02);
        targetY = wave + 0.05;
      }
    }
    holder.position.set(pos.x, rootY, pos.z);

    if (!hasHeading) {
      heading = Math.atan2(-Math.sin(swimmer.yaw), -Math.cos(swimmer.yaw));
      hasHeading = true;
    }
    if (speed > 0.12) heading = dampAngle(heading, Math.atan2(vel.x, vel.z), state === 'walk' ? 12 : 4.5, dt);
    // reset the full euler: while riding the holder copied the boat's quaternion, whose euler decomposition can be
    // left at x/z = 180 deg, which would mirror Sasha's facing after alighting
    holder.rotation.set(0, heading, 0);
    holder.visible = true;

    // Sand footprints on footfalls (two per locomotion cycle), and both feet when coming to a stop.
    if (state === 'walk') {
      if (speed > 0.6) wasMoving = true;
      else if (wasMoving && speed < 0.1) {
        wasMoving = false;
        stampFootprints(true);
      }
      if (speed > 0.4) {
        const fp = locoPhase;
        const crossed = (t) => (lastFootPhase < t && fp >= t) || (lastFootPhase > fp && (t >= lastFootPhase || t < fp));
        if (crossed(0.02)) stampFootprints(false);
        if (crossed(0.52)) stampFootprints(false);
        lastFootPhase = fp;
      } else lastFootPhase = locoPhase;
    } else {
      wasMoving = false;
      lastFootPhase = locoPhase;
    }

    if (!active || snapNext) {
      active = true;
      blend = snapNext ? 1 : 0;
      blendFromPos.copy(camera.position);
      blendFromQuat.copy(camera.quaternion);
      smoothTarget.set(pos.x, targetY, pos.z);
    }

    // --- follow camera behind Sasha ---
    target.set(pos.x, targetY, pos.z);
    const targetLerp = 1 - Math.exp(-dt * (state === 'walk' ? 9 : 5.5));
    smoothTarget.x += (target.x - smoothTarget.x) * targetLerp;
    smoothTarget.y += (target.y - smoothTarget.y) * targetLerp;
    smoothTarget.z += (target.z - smoothTarget.z) * targetLerp;

    const cp = Math.cos(swimmer.pitch), sp = Math.sin(swimmer.pitch);
    forward.set(-Math.sin(swimmer.yaw) * cp, sp, -Math.cos(swimmer.yaw) * cp).normalize();
    back.copy(forward).multiplyScalar(-1);
    right.set(Math.cos(swimmer.yaw), 0, -Math.sin(swimmer.yaw));
    const pivot = tmpV.copy(smoothTarget).addScaledVector(right, SHOULDER);
    const wantDist = BASE_DISTANCE + (swimmer.dolly || 0);
    let free = Math.max(0.9, wantDist);
    const steps = 12;
    for (let i = steps; i >= 1; i--) {
      const d = (wantDist * i) / steps;
      const x = pivot.x + back.x * d, y = pivot.y + back.y * d, z = pivot.z + back.z * d;
      const g = islandGround(x, z);
      const surface = waterAt(x, z, time);
      // only terrain above the waterline blocks the ray; the water floor clamps the final camera height
      if (Number.isFinite(g) && g > surface - 0.2 && y < g + 0.3) free = Math.max(0.8, d - wantDist / steps);
    }
    desiredPos.copy(pivot).addScaledVector(back, free);
    const gCam = islandGround(desiredPos.x, desiredPos.z);
    const camFloor = Math.max(waterAt(desiredPos.x, desiredPos.z, time) + CAMERA_FLOOR,
      Number.isFinite(gCam) ? gCam + 0.3 : -Infinity);
    if (desiredPos.y < camFloor) desiredPos.y = camFloor;
    desiredQuat.copy(camera.quaternion); // swimmer.update already set yaw/pitch/roll

    if (snapNext) {
      snapNext = false;
      blend = 1;
      camera.position.copy(desiredPos);
      camera.quaternion.copy(desiredQuat);
    } else {
      blend = Math.min(1, blend + dt / 0.55);
      const bw = blend * blend * (3 - 2 * blend);
      if (bw < 1) {
        camera.position.lerpVectors(blendFromPos, desiredPos, bw);
        camera.quaternion.slerpQuaternions(blendFromQuat, desiredQuat, bw);
      } else {
        camera.position.copy(desiredPos);
        camera.quaternion.copy(desiredQuat);
      }
    }
  }

  return {
    holder,
    footprints: prints.mesh,
    update,
    get clip() {
      let best = null, bw = 0;
      for (const [name, w] of Object.entries(weights)) if (w > bw) { bw = w; best = name; }
      return bw > 0.01 ? best : null;
    },
  };
}
