// Sasha's stroll along the beach, one repeating loop of the clips embedded in her GLB:
//   idle beside the loungers -> walk into the shallows -> run and dive -> swim a lap ->
//   push herself up from the water facing the parasol -> walk to the lounger under the
//   parasol -> turn to the sea -> sit on the lounger -> rub her arms -> stand up ->
//   walk back to her idle spot -> idle again.
// Everything is driven from world time (so culling, pausing or an underwater camera never
// desynchronise it): a timetable of states, each with its own clip, duration and placement.
import * as THREE from 'three/webgpu';
import { beachLoungerSpot, islandGroundAt } from './island.js';
import { waveHeight } from './waves.js';

const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const lerpAngle = (a, b, f) => {
  const d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + d * f;
};

export function createSashaChoreography(gltf, person) {
  const { holder, inner, mixer, scale } = person;
  if (person.action) person.action.stop();

  const rig = gltf.scene.getObjectByName('rig');
  const baseX = inner.position.x, baseZ = inner.position.z;
  const actions = new Map();
  for (const clip of gltf.animations) actions.set(clip.name, mixer.clipAction(clip));
  // Sample each clip before blending: cancelling the already-blended rig only when the
  // incoming state walks drops the outgoing Walk compensation at the Idle boundary.
  const rootTracks = new Map(gltf.animations.map((clip) => [
    clip.name, clip.tracks.find((track) => track.name === `${rig.name}.position`)?.createInterpolant(),
  ]));
  const clipDur = (name) => actions.get(name).getClip().duration;

  // Beach frame: u runs along the shore (tangent), w points out to the sea.
  const S = beachLoungerSpot();
  const outX = Math.cos(S.a), outZ = Math.sin(S.a);
  const tanX = -Math.sin(S.a), tanZ = Math.cos(S.a);
  const xz = (u, w) => [S.x + tanX * u + outX * w, S.z + tanZ * u + outZ * w];
  const uwOf = (wx, wz) => {
    const dx = wx - S.x, dz = wz - S.z;
    return { u: dx * tanX + dz * tanZ, w: dx * outX + dz * outZ };
  };
  const yawUW = (du, dw) => Math.atan2(tanX * du + outX * dw, tanZ * du + outZ * dw);
  const YAW_SEA = Math.atan2(outX, outZ);

  // Distances measured from the clips (model units times the person scale).
  const k = scale;
  const WALK_SPEED = 0.88 * k;   // Walk carries her 0.88 m per 1 s loop
  const DIVE_FWD = 2.298 * k;    // Run To Dive travels 2.30 m forward and dives
  const PUSH_BACK = 0.35 * k;    // Push up to Getting Up ends 0.35 m behind where it starts
  const SIT_BACK = 0.25 * k;     // Stand To Sit slides back 0.25 m
  const SWIM_SPEED = 0.8;        // pace of the lap
  const SWIM_FLOAT = -0.52;      // holder height that puts the swimming body at the surface

  const P0 = { u: 2.5, w: 0.2 };       // her idle spot beside the loungers
  const W0 = { u: 2.5, w: 1.7 };       // where she runs into the water
  const E = { u: 1.2, w: 2.5 };        // where she climbs out, facing the parasol
  const UMB = { u: 0, w: -0.7 };

  // The lounger under the parasol (beachLounger() in island.js): seat top y = 0.395, the two
  // loungers at local x = +-0.64, z from -0.22 (head) to 0.94 (foot). Same terrain basis.
  const e = 0.35;
  const nX = islandGroundAt(S.x - e, S.z) - islandGroundAt(S.x + e, S.z);
  const nZ = islandGroundAt(S.x, S.z - e) - islandGroundAt(S.x, S.z + e);
  const nL = Math.hypot(nX, 2 * e, nZ);
  const NX = nX / nL, NY = 2 * e / nL, NZ = nZ / nL;
  const dON = outX * NX + outZ * NZ;
  const f0x = outX - NX * dON, f0y = -NY * dON, f0z = outZ - NZ * dON;
  const fLen = Math.hypot(f0x, f0y, f0z);
  const FX = f0x / fLen, FY = f0y / fLen, FZ = f0z / fLen;
  const RX = NY * FZ - NZ * FY, RY = NZ * FX - NX * FZ, RZ = NX * FY - NY * FX;
  const GY = islandGroundAt(S.x, S.z);
  const lounger = (lx, ly, lz) => [
    S.x + RX * lx + NX * ly + FX * lz,
    GY + RY * lx + NY * ly + FY * lz,
    S.z + RZ * lx + NZ * ly + FZ * lz,
  ];
  const LOU_X = -0.64;      // the lounger on Sasha's (+u) side of the parasol
  const SIT_Z = 0.72;       // hips near the foot end so the legs clear the frame
  const SIT_YAW = Math.atan2(FX, FZ);
  const facingX = Math.sin(SIT_YAW), facingZ = Math.cos(SIT_YAW);
  const sitHip = lounger(LOU_X, 0.485, SIT_Z);   // hips 9 cm above the cushion top
  // hip heights of the sitting clips (model units): Stand To Sit end 0.31, Rubbing 0.38,
  // Sit To Stand start 0.32 and end 0.56. Place each state so the hips land on the seat.
  const holderYAtHip = (hipLocal) => sitHip[1] - hipLocal * k;

  // Direction from the shore point to the parasol (she gets up facing that way).
  const duel = Math.hypot(UMB.u - E.u, UMB.w - E.w);
  const fdu = (UMB.u - E.u) / duel, fdw = (UMB.w - E.w) / duel;
  const yawUmbrella = yawUW(UMB.u - E.u, UMB.w - E.w);

  // Swim lap: starts where the dive lands and keeps going out along the dive heading for
  // a stretch, then loops round the lagoon and comes in to the shore heading straight at
  // the parasol — so both the dive->swim and the swim->push-up hand-offs share a heading
  // and a place with the neighbouring clip.
  const swimStart = { u: W0.u, w: W0.w + DIVE_FWD };
  const app1 = [E.u - fdu * 2.6, E.w - fdw * 2.6];   // approach line, further out
  const app2 = [E.u - fdu * 1.3, E.w - fdw * 1.3];   // approach line, near the shore
  const swimPts = [
    [swimStart.u, swimStart.w], [swimStart.u, swimStart.w + 1.38],
    [1.9, 7.6], [0.7, 7.8], [-0.7, 7.4],
    [-1.5, 6.3], [-1.4, 5.0], [-0.6, 4.5], [0.5, 4.5], [1.4, 4.9], app1, app2, [E.u, E.w],
  ].map(([u, w]) => { const [x, z] = xz(u, w); return new THREE.Vector3(x, 0, z); });
  const swimCurve = new THREE.CatmullRomCurve3(swimPts, false, 'centripetal');
  const swimDur = swimCurve.getLength() / SWIM_SPEED;

  const states = [];
  let total = 0;
  const add = (clip, dur, pose, opts = {}) => {
    states.push({
      clip, dur, pose,
      loop: opts.loop !== false, comp: !!opts.comp, offset: opts.offset ?? 0,
      start: total, end: total + dur,
    });
    total += dur;
  };
  const addWalk = (from, to, stopEarly = 0) => {
    const du = to.u - from.u, dw = to.w - from.w;
    const dist = Math.hypot(du, dw);
    const yaw = yawUW(du, dw);
    const dur = dist / WALK_SPEED;
    add('Walk', Math.max(0.01, dur - stopEarly), (t) => {
      const f = Math.min(1, t / dur);
      const [x, z] = xz(from.u + du * f, from.w + dw * f);
      return { x, z, y: islandGroundAt(x, z), yaw };
    }, { comp: true });
    return yaw;
  };

  // 1. idle at the lounger side, facing the sea
  const [P0x, P0z] = xz(P0.u, P0.w);
  const P0y = islandGroundAt(P0x, P0z);
  add('Idle', 6, () => ({ x: P0x, z: P0z, y: P0y, yaw: YAW_SEA }), { offset: 0.8 });

  // 2. walk down the beach into the shallows
  addWalk(P0, W0);

  // 3. run and dive — the clip carries her forward and under water. Its own drop is
  // steeper than the beach slope, so the last stretch would bury her in the seabed:
  // lift the holder during the entry (from 0.82 of the clip) to keep her just above it.
  const [W0x, W0z] = xz(W0.u, W0.w);
  const W0y = islandGroundAt(W0x, W0z);
  const DIVE_LIFT = 0.8;
  const DIVE_RISE_AT = 0.82;
  const diveDur = clipDur('Run To Dive');
  // Keep the dive in place (comp) and move the holder along the facing instead, exactly
  // like Walk and Swimming — so the cross-fade into Swimming shares the same frame.
  add('Run To Dive', diveDur, (t) => {
    const f = Math.min(1, t / diveDur);
    const lift = DIVE_LIFT * Math.min(1, Math.max(0, (f - DIVE_RISE_AT) / (1 - DIVE_RISE_AT)));
    const dz = DIVE_FWD * f;
    return { x: W0x + outX * dz, z: W0z + outZ * dz, y: W0y + lift, yaw: YAW_SEA };
  }, { loop: false, comp: true });

  // 4. swim the lap
  const swimPos = new THREE.Vector3(), swimAhead = new THREE.Vector3();
  add('Swimming', swimDur, (t, time) => {
    const s = Math.min(1, t / swimDur);
    swimCurve.getPointAt(s, swimPos);
    swimCurve.getPointAt(Math.min(1, s + 0.004), swimAhead);
    const yaw = Math.atan2(swimAhead.x - swimPos.x, swimAhead.z - swimPos.z);
    const rise = 1 - smooth(t / 1.2);
    // start at the depth the lifted dive ends at (body centre matches), then rise to float
    const y = SWIM_FLOAT + waveHeight(swimPos.x, swimPos.z, time) * 0.6 - 0.105 * rise;
    return { x: swimPos.x, z: swimPos.z, y, yaw };
  }, { comp: true });

  // 5. push up from the water, facing the parasol
  const [Ex, Ez] = xz(E.u, E.w);
  const Ey = islandGroundAt(Ex, Ez);
  add('Push up to Getting Up', clipDur('Push up to Getting Up'), () => ({ x: Ex, z: Ez, y: Ey, yaw: yawUmbrella }), { loop: false });

  // 6. walk up the beach to the lounger (the standing spot is 0.383 m in front of the seat),
  //    then 7. turn to face the sea
  const afterPush = { u: E.u - fdu * PUSH_BACK, w: E.w - fdw * PUSH_BACK };
  const stsPt = uwOf(sitHip[0] + facingX * SIT_BACK, sitHip[2] + facingZ * SIT_BACK); // holder for Stand To Sit
  const [stsX, stsZ] = xz(stsPt.u, stsPt.w);
  const standY = islandGroundAt(stsX, stsZ);
  const walk2Yaw = addWalk(afterPush, stsPt);
  add('Idle', 0.8, (t) => ({
    x: stsX, z: stsZ, y: standY,
    yaw: lerpAngle(walk2Yaw, SIT_YAW, smooth(t / 0.8)),
  }));

  // 8. stand to sit onto the lounger (lift the holder while she sits so the hips land on the seat)
  const stsDur = clipDur('Stand To Sit');
  add('Stand To Sit', stsDur, (t) => ({
    x: stsX, z: stsZ,
    y: standY + (holderYAtHip(0.31) - standY) * smooth(t / stsDur),
    yaw: SIT_YAW,
  }), { loop: false });

  // 9. sit on the lounger and rub her arms; 10. stand up again
  const rubPt = uwOf(sitHip[0] + facingX * 0.046, sitHip[2] + facingZ * 0.046); // holder for the seated clips
  const [rubX, rubZ] = xz(rubPt.u, rubPt.w);
  add('Sitting Rubbing Arm', 8, () => ({
    x: rubX, z: rubZ, y: holderYAtHip(0.38), yaw: SIT_YAW,
  }));
  const s2sDur = clipDur('Sit To Stand');
  const afterStand = uwOf(sitHip[0] + facingX * 0.383, sitHip[2] + facingZ * 0.383); // where she ends up standing
  const [asX, asZ] = xz(afterStand.u, afterStand.w);
  const afterStandY = islandGroundAt(asX, asZ);
  add('Sit To Stand', s2sDur, (t) => ({
    x: rubX, z: rubZ,
    y: holderYAtHip(0.32) + (afterStandY - holderYAtHip(0.32)) * smooth(t / s2sDur),
    yaw: SIT_YAW,
  }), { loop: false });

  // 11. walk back to the idle spot, 12. turn to the sea (and into the idle again)
  const dx3 = P0x - asX, dz3 = P0z - asZ;
  const l3 = Math.hypot(dx3, dz3);
  const walk3Start = uwOf(asX + (dx3 / l3) * 0.046, asZ + (dz3 / l3) * 0.046);
  // Release the walking pose before the destination. The 0.25 s Idle blend covers
  // the last short step, rather than completing another stride then snapping back.
  const walk3Yaw = addWalk(walk3Start, P0, 0.25);
  add('Idle', 0.8, (t) => ({
    x: P0x, z: P0z, y: P0y,
    yaw: lerpAngle(walk3Yaw, YAW_SEA, smooth(t / 0.8)),
  }));

  const FADE = 0.25;   // cross-fade between the clips of two consecutive states
  let clock0 = null, index = -1, active = null, fading = null, fadeT = 0, lastTime = 0;
  let lastPose = null, prevPose = null;
  let lastCompX = 0, lastCompZ = 0, prevCompX = 0, prevCompZ = 0;
  function update(time) {
    if (clock0 === null) { clock0 = time; lastTime = time; }
    const dt = Math.min(0.1, Math.max(0, time - lastTime));
    lastTime = time;
    let t = (time - clock0) % total;
    if (t < 0) t += total;
    let i = 0;
    while (i < states.length - 1 && t >= states[i].end) i++;
    const st = states[i];
    const lt = t - st.start;
    if (i !== index) {
      if (active) {
        fading = active; prevPose = lastPose;
        prevCompX = lastCompX; prevCompZ = lastCompZ;
      }   // outgoing clip stays for the blend
      fadeT = 0;
      index = i;
      const a = actions.get(st.clip);
      if (!a) throw new Error('Missing Sasha clip: ' + st.clip);
      a.reset();
      a.setLoop(st.loop ? THREE.LoopRepeat : THREE.LoopOnce, st.loop ? Infinity : 1);
      a.clampWhenFinished = !st.loop;
      a.play();
      active = a;
    }
    const pure = st.pose(lt, time);
    let pose = pure;
    const dur = active.getClip().duration;
    const ct = st.loop ? (st.offset + lt) % dur : Math.min(lt, dur);
    const root = st.comp ? rootTracks.get(st.clip)?.evaluate(ct) : null;
    let compX = root ? root[0] : 0, compZ = root ? root[2] : 0;
    // Drive the actions by hand: pause them and set their times, so the outgoing action
    // can hold its last pose while the incoming one blends in over FADE seconds. The
    // holder transform blends the same way (the two clips sit at different heights
    // relative to it, so the body stays put while the poses cross over).
    active.enabled = true;
    active.paused = true;
    active.time = ct;
    if (fading && fading !== active) {
      fadeT += dt;
      const w = Math.min(1, fadeT / FADE);
      fading.enabled = true;
      fading.paused = true;
      fading.weight = 1 - w;
      active.weight = w;
      compX = prevCompX * (1 - w) + compX * w;
      compZ = prevCompZ * (1 - w) + compZ * w;
      if (prevPose) {
        pose = {
          x: prevPose.x + (pure.x - prevPose.x) * w,
          y: prevPose.y + (pure.y - prevPose.y) * w,
          z: prevPose.z + (pure.z - prevPose.z) * w,
          yaw: lerpAngle(prevPose.yaw, pure.yaw, w),
        };
      }
      if (w >= 1) { fading.stop(); fading.weight = 0; fading = null; }
    } else {
      active.weight = 1;
    }
    mixer.update(0);
    inner.position.x = baseX - compX;
    inner.position.z = baseZ - compZ;
    lastCompX = compX; lastCompZ = compZ;
    holder.position.set(pose.x, pose.y, pose.z);
    holder.rotation.y = pose.yaw;
    lastPose = pose;
  }
  function restart(time) {
    clock0 = time; index = -1; lastTime = time;
    if (active) active.stop();
    if (fading) fading.stop();
    active = null; fading = null; lastPose = null; prevPose = null;
    lastCompX = lastCompZ = prevCompX = prevCompZ = 0;
  }
  return { update, restart, duration: total };
}
