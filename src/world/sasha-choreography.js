// Sasha's stroll along the beach, one repeating loop of the clips embedded in her GLB:
//   idle beside the loungers -> walk into the shallows -> run and dive -> swim a lap ->
//   push herself up from the water facing the parasol -> walk to the parasol ->
//   turn to the sea -> stand to sit -> rub her arms -> sit to stand -> walk back -> idle.
// Everything is driven from world time (so culling, pausing or an underwater camera never
// desynchronise it): a timetable of states, each with its own clip, duration and placement.
import * as THREE from 'three/webgpu';
import { beachLoungerSpot, islandGroundAt } from './island.js';
import { waveHeight } from './waves.js';

const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const lerpAngle = (a, b, f) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + d * f;
};

export function createSashaChoreography(gltf, person) {
  const { holder, inner, mixer, scale } = person;
  if (person.action) person.action.stop();

  const rig = gltf.scene.getObjectByName('rig');
  const baseX = inner.position.x, baseZ = inner.position.z;
  const actions = new Map();
  for (const clip of gltf.animations) actions.set(clip.name, mixer.clipAction(clip));
  const clipDur = (name) => actions.get(name).getClip().duration;

  // Beach frame: u runs along the shore (tangent), w points out to the sea.
  const S = beachLoungerSpot();
  const outX = Math.cos(S.a), outZ = Math.sin(S.a);
  const tanX = -Math.sin(S.a), tanZ = Math.cos(S.a);
  const xz = (u, w) => [S.x + tanX * u + outX * w, S.z + tanZ * u + outZ * w];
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
  const U = { u: 1.25, w: -0.15 };     // standing spot beside the parasol
  const UMB = { u: 0, w: -0.7 };

  // Swim lap: starts where the dive lands, loops out in the lagoon and ends at the shore.
  const swimStart = { u: W0.u, w: W0.w + DIVE_FWD };
  const swimPts = [
    [swimStart.u, swimStart.w], [3.5, 6.2], [2.9, 7.5], [1.2, 7.9], [-0.6, 7.3],
    [-1.8, 6.0], [-1.9, 4.5], [-1.0, 3.5], [0.2, 3.1], [0.9, 2.95], [E.u, E.w],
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
  const addWalk = (from, to) => {
    const du = to.u - from.u, dw = to.w - from.w;
    const dist = Math.hypot(du, dw);
    const yaw = yawUW(du, dw);
    const dur = dist / WALK_SPEED;
    add('Walk', dur, (t) => {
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

  // 3. run and dive — the clip carries her forward and under water
  const [W0x, W0z] = xz(W0.u, W0.w);
  const W0y = islandGroundAt(W0x, W0z);
  add('Run To Dive', clipDur('Run To Dive'), () => ({ x: W0x, z: W0z, y: W0y, yaw: YAW_SEA }), { loop: false });

  // 4. swim the lap
  const swimPos = new THREE.Vector3(), swimAhead = new THREE.Vector3();
  add('Swimming', swimDur, (t, time) => {
    const s = Math.min(1, t / swimDur);
    swimCurve.getPointAt(s, swimPos);
    swimCurve.getPointAt(Math.min(1, s + 0.004), swimAhead);
    const yaw = Math.atan2(swimAhead.x - swimPos.x, swimAhead.z - swimPos.z);
    const rise = 1 - smooth(t / 1.2);
    const y = SWIM_FLOAT + waveHeight(swimPos.x, swimPos.z, time) * 0.6 - 0.45 * rise;
    return { x: swimPos.x, z: swimPos.z, y, yaw };
  }, { comp: true });

  // 5. push up from the water, facing the parasol
  const [Ex, Ez] = xz(E.u, E.w);
  const Ey = islandGroundAt(Ex, Ez);
  const duel = Math.hypot(UMB.u - E.u, UMB.w - E.w);
  const fdu = (UMB.u - E.u) / duel, fdw = (UMB.w - E.w) / duel;
  const yawUmbrella = yawUW(UMB.u - E.u, UMB.w - E.w);
  add('Push up to Getting Up', clipDur('Push up to Getting Up'), () => ({ x: Ex, z: Ez, y: Ey, yaw: yawUmbrella }), { loop: false });

  // 6. walk up the beach to the parasol, then 7. turn to face the sea
  const afterPush = { u: E.u - fdu * PUSH_BACK, w: E.w - fdw * PUSH_BACK };
  const walk2Yaw = addWalk(afterPush, U);
  const [Ux, Uz] = xz(U.u, U.w);
  const Uy = islandGroundAt(Ux, Uz);
  add('Idle', 0.8, (t) => {
    const yaw = lerpAngle(walk2Yaw, YAW_SEA, smooth(t / 0.8));
    return { x: Ux, z: Uz, y: Uy, yaw };
  });

  // 8. stand to sit, 9. sit and rub her arms, 10. sit to stand
  const seat = { u: U.u, w: U.w - SIT_BACK };
  const [Sx, Sz] = xz(seat.u, seat.w);
  const SITY = 0.5 * (Uy + islandGroundAt(Sx, Sz));
  add('Stand To Sit', clipDur('Stand To Sit'), () => ({ x: Ux, z: Uz, y: SITY, yaw: YAW_SEA }), { loop: false });
  add('Sitting Rubbing Arm', 8, () => ({ x: Sx, z: Sz, y: SITY, yaw: YAW_SEA }));
  add('Sit To Stand', clipDur('Sit To Stand'), () => ({ x: Sx, z: Sz, y: SITY, yaw: YAW_SEA }), { loop: false });

  // 11. walk back to the idle spot, 12. turn to the sea (and into the idle again)
  const afterStand = { u: seat.u, w: seat.w + 0.337 };
  const walk3Yaw = addWalk(afterStand, P0);
  add('Idle', 0.8, (t) => {
    const yaw = lerpAngle(walk3Yaw, YAW_SEA, smooth(t / 0.8));
    return { x: P0x, z: P0z, y: P0y, yaw };
  });

  let clock0 = null, index = -1, active = null;
  function update(time) {
    if (clock0 === null) clock0 = time;
    let t = (time - clock0) % total;
    if (t < 0) t += total;
    let i = 0;
    while (i < states.length - 1 && t >= states[i].end) i++;
    const st = states[i];
    const lt = t - st.start;
    if (i !== index) {
      index = i;
      if (active) active.stop();
      const a = actions.get(st.clip);
      if (!a) throw new Error('Missing Sasha clip: ' + st.clip);
      a.reset();
      a.setLoop(st.loop ? THREE.LoopRepeat : THREE.LoopOnce, st.loop ? Infinity : 1);
      a.clampWhenFinished = !st.loop;
      a.play();
      active = a;
    }
    const pose = st.pose(lt, time);
    const dur = active.getClip().duration;
    const ct = st.loop ? (st.offset + lt) % dur : Math.min(lt, dur);
    mixer.setTime(ct);
    if (st.comp) {
      inner.position.x = baseX - rig.position.x;
      inner.position.z = baseZ - rig.position.z;
    } else {
      inner.position.x = baseX;
      inner.position.z = baseZ;
    }
    holder.position.set(pose.x, pose.y, pose.z);
    holder.rotation.y = pose.yaw;
  }
  return { update, duration: total };
}