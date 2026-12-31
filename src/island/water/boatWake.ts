// Port of sierra-water's runabout wake (src/wake.js): a 2D finite-difference wave/foam/air simulation on a patch that
// follows the boat. State is RGBA16F (height, velocity, foam, entrained air); the shader is a direct TSL translation of
// the motor branch of sierra's wake fragment shader (pressure lobes at bow/stern/chines/screw, foam sheets advected
// along the flow, prop ventilation and air release). Bathymetry/planing-surface LOD are omitted (constant 2 m depth).
import * as THREE from 'three/webgpu';
import {
  abs, clamp, cos, dot, exp, float, max, min, mix, select, sign, sin, smoothstep, texture, uniform, uv,
  vec2, vec3, vec4,
} from 'three/tsl';

export const WAKE_N = 384;
export const WAKE_EXTENT = 38.4;
const WAKE_STEP = 1 / 60;
const WAKE_CELL = WAKE_EXTENT / WAKE_N;
const SHORT_PART = 1.8 / (2.49 * 2.49);
const WAKE_SPEED = 2.49;
const K_WAVE = 9.81 / (WAKE_SPEED * WAKE_SPEED);

const mkRT = () => {
  const rt = new THREE.RenderTarget(WAKE_N, WAKE_N, { type: THREE.HalfFloatType, depthBuffer: false });
  rt.texture.minFilter = THREE.LinearFilter;
  rt.texture.magFilter = THREE.LinearFilter;
  rt.texture.wrapS = THREE.ClampToEdgeWrapping;
  rt.texture.wrapT = THREE.ClampToEdgeWrapping;
  rt.texture.generateMipmaps = false;
  return rt;
};
export const wakeRT0 = mkRT();
export const wakeRT1 = mkRT();

/** uniforms the lake shader uses to map island-local xz onto the current wake patch */
export const wakePatchU = {
  origin: uniform(new THREE.Vector2(0, 0)),
  invExtent: uniform(1 / WAKE_EXTENT),
  texel: uniform(new THREE.Vector2(1 / WAKE_N, 1 / WAKE_N)),
  cell: uniform(WAKE_CELL),
  invCell: uniform(1 / WAKE_CELL),
  which: uniform(0),
  boat: uniform(new THREE.Vector2()),
  dir: uniform(new THREE.Vector2(1, 0)),
};

// shared simulation uniforms
const U = {
  span: uniform(WAKE_EXTENT),
  dx: uniform(WAKE_CELL),
  c2: uniform(Math.pow(WAKE_SPEED * WAKE_STEP / WAKE_CELL, 2)),
  fresh: uniform(1),
  pose: uniform(new THREE.Vector4()),
  shift: uniform(new THREE.Vector2()),
  drive: uniform(new THREE.Vector4()),
  weight: uniform(new THREE.Vector4(1, 1, 0.3, 0.05)),
  fans: uniform(new THREE.Vector2(1, 1)),
  boil: uniform(new THREE.Vector2(0, 0)),
  speedHead: uniform(0),
  tipTransfer: uniform(new THREE.Vector2(1, 1)),
  longHop: uniform(new THREE.Vector3()),
};

function buildMaterial(priorTex) {
  const m = new THREE.MeshBasicNodeMaterial();
  m.depthTest = false;
  m.depthWrite = false;
  m.toneMapped = false;
  // NoBlending (rather than opaque blending) keeps the alpha channel = entrained air instead of the opaque pass
  // forcing alpha to 1, which had read back as air = 1 across the whole patch
  m.blending = THREE.NoBlending;
  const v = uv();
  const uv0 = v.add(U.shift);
  const fresh = U.fresh.greaterThan(0.5);
  const notFresh = U.fresh.lessThan(0.5);
  const inside = max(abs(uv0.x.sub(0.5)), abs(uv0.y.sub(0.5))).lessThan(0.499);
  const readMask = inside.and(notFresh);
  // NodeMaterial forces the fragment output to max(0) (it is built for colours), which clipped every negative wave
  // height and velocity to zero and left a single positive mound instead of radiating crests/troughs. Store the signed
  // channels biased into positive range: height + 0.5, velocity + 0.1 (foam/air are already 0..1).
  // NOTE: we write the simulation through material.fragmentNode (raw vec4 output) instead of colorNode, because
  // NodeMaterial's built-in colour path forces max(0) on the output; that clipped every negative wave height and
  // velocity to zero and turned the wake into a one-sided mound / white foam without real crests.
  const ZERO = vec4(0);
  const state = select(readMask, texture(priorTex, uv0), ZERO);
  const d = vec2(U.dx.div(U.span), 0);
  const pr = select(readMask, texture(priorTex, uv0.add(d)), ZERO);
  const pl = select(readMask, texture(priorTex, uv0.sub(d)), ZERO);
  const pt = select(readMask, texture(priorTex, uv0.add(d.yx)), ZERO);
  const pb = select(readMask, texture(priorTex, uv0.sub(d.yx)), ZERO);
  const lap = pr.x.add(pl.x).add(pt.x).add(pb.x).sub(state.x.mul(4));
  const air = state.z.mul(0.76).add(pr.z.add(pl.z).add(pt.z).add(pb.z).mul(0.06));
  const rim = float(1).sub(smoothstep(0.395, 0.498, max(abs(v.x.sub(0.5)), abs(v.y.sub(0.5)))));

  const h = float(2.0);
  const drag = float(0);
  const wet = float(1);
  // The wide long-hop stencil (alternating diagonal axes every tick) separates the phase speed of the long diverging
  // shoulders from the short crests, like sierra's motor branch. With open water (constant depth) its aperture and
  // depth factors are 1.
  const hop = U.longHop.xy.div(U.span);
  const hPlus = select(readMask, texture(priorTex, uv0.add(hop)), ZERO).x;
  const hMinus = select(readMask, texture(priorTex, uv0.sub(hop)), ZERO).x;
  // scaled down from sierra's full coefficient: at full strength the long stencil radiated large swells across the
  // whole 38 m patch, which read as a wake covering the entire lake instead of trailing behind the boat
  const spread = U.longHop.z.mul(0.35).mul(hPlus.add(hMinus).sub(state.x.mul(2)));
  let velocity = float(0.9855).mul(state.y).add(U.c2.mul(SHORT_PART).mul(lap)).add(spread);
  let foam = air.mul(0.983);
  let energy = state.w;

  // ---- hull-local coordinates: q.x across, q.y along the bow
  const rvec = v.sub(0.5).mul(U.span).sub(U.pose.xy);
  const q = vec2(dot(rvec, vec2(U.pose.w, U.pose.z.negate())), dot(rvec, vec2(U.pose.z, U.pose.w)));
  const inSrc = abs(q.x).lessThan(4.3).and(q.y.lessThan(3.53)).and(q.y.greaterThan(-9));
  const srcMask = select(inSrc, float(1), float(0));

  const drive = U.drive;
  const weight = U.weight;
  const plane = smoothstep(0.43, 0.98, drive.y);
  const x = abs(q.x);
  const clearance = float(1);
  const pressureLoad = drive.y.mul(float(1.2).sub(plane.mul(0.32))).mul(clearance);
  const y = q.y.add(plane.mul(0.51));
  const fore = vec2(q.x, q.y.add(weight.z.mul(0.51)).sub(1.17)).div(vec2(0.46, 0.72));
  const transom = vec2(q.x, q.y.add(1.76)).div(vec2(0.611, 0.46));
  const chine = float(0.673).sub(max(float(0), y.sub(0.37)).mul(0.2)).add(min(float(0), y.add(0.1)).mul(0.041));
  const rail = vec2(x.sub(chine), y.sub(0.47)).div(vec2(0.159, 0.73));
  const screw = vec2(q.x, q.y.add(2.28)).div(vec2(0.434, 0.63));
  const heel = float(1).add(drive.z.mul(sign(q.x)));
  const fan = select(q.x.lessThan(0), U.fans.x, U.fans.y);
  const railImpact = exp(dot(rail, rail).negate());
  const jet = exp(dot(screw, screw).negate());
  const pulse = sin(vec2(drive.w.mul(27), drive.w.mul(12.6)).add(vec2(q.y.mul(6.5), q.x.mul(-11))));
  const pulses = pulse.x.add(pulse.y);
  const forward = dot(fore.mul(fore), vec2(1.42, 0.58)).sub(1).mul(exp(dot(fore, fore).negate()));
  const aft = dot(transom.mul(transom), vec2(0.724, 1.276)).sub(1).mul(exp(dot(transom, transom).negate()));
  const edge = rail.mul(vec2(0.88827, 1));
  const dipole = mix(heel, fan, 0.63);
  const shoulder = float(0.00215).mul(heel).mul(dot(edge.mul(edge), vec2(1.89, 0.11)).sub(1))
    .add(float(0.0038).mul(dipole).mul(edge.x)).mul(exp(dot(edge, edge).negate()));
  const head = U.speedHead.div(U.speedHead.add(2.82));
  let velAdd = head.mul(clearance).mul(
    weight.x.mul(forward).mul(0.00415)
      .add(weight.y.mul(aft).mul(0.00385))
      .add(float(0.82).add(weight.z.mul(0.47)).mul(shoulder)),
  ).add(drive.x.mul(dot(pulse, U.tipTransfer)).mul(jet).mul(0.0019));
  // near-field load head (the sierra broad/longHop term is omitted)
  const footprint = vec2(q.x, q.y.add(0.67)).div(vec2(0.59, 1.22));
  const loadHead = exp(dot(footprint, footprint).negate());
  const curvature = dot(footprint.mul(footprint).mul(4).sub(2), vec2(1 / (0.59 * 0.59), 1 / (1.22 * 1.22)));
  const nearLoad = U.c2.mul(SHORT_PART).mul(U.dx.mul(U.dx)).mul(loadHead).mul(curvature);
  velAdd = velAdd.add(weight.w.mul(smoothstep(0.1, 1.8, U.speedHead)).mul(nearLoad));
  velocity = velocity.add(velAdd.mul(srcMask));

  // ---- foam sheets & entrained air advected along the prop flow
  const astern = q.y.negate().sub(2);
  const radius = float(0.395).add(max(float(0), astern).mul(0.155));
  const axis = q.x.sub(U.boil.y.mul(clamp(astern, 0, 1.8)));
  const current = exp(axis.mul(axis).div(radius.mul(radius)).negate())
    .mul(smoothstep(-0.56, 0.23, astern)).mul(float(1).sub(smoothstep(0.28, 4.93, astern))).mul(drive.x);
  const sheet = pressureLoad.mul(smoothstep(0.23, 0.65, x))
    .mul(float(1).sub(smoothstep(1.83, 3.1, x.sub(max(float(0), fan.sub(heel)).mul(0.7)))))
    .mul(smoothstep(-2.83, -1.91, astern)).mul(float(1).sub(smoothstep(1.03, 5.89, astern)));
  const flowMask = current.add(sheet).greaterThan(0.003).and(notFresh);
  const outward = sign(q.x).mul(min(float(1), x.mul(6)));
  const shear = sin(q.y.mul(2.6).add(drive.w.mul(8.7)).add(q.x.mul(2.1)))
    .mul(sin(drive.w.mul(13.2).sub(q.x.mul(3.6))));
  const lateral = sheet.mul(fan).mul(float(1.92).add(shear.mul(0.52))).add(current.mul(0.68));
  const fwdV = vec2(U.pose.z, U.pose.w);
  const latV = vec2(U.pose.w, U.pose.z.negate());
  const departure = fwdV.mul(current.mul(2.93)).sub(latV.mul(outward.mul(lateral))).mul(1 / 60);
  const airUV = uv0.add(select(flowMask, departure.div(U.span), vec2(0)));
  const priorAir = texture(priorTex, airUV);
  foam = select(flowMask, mix(foam, priorAir.z.mul(0.983), 0.90), foam);
  energy = select(flowMask, priorAir.w, energy);

  const corners = vec2(x.sub(0.63), q.y.add(1.98)).div(vec2(0.167, 0.24));
  const sideJets = exp(dot(corners, corners).negate());
  const churn = railImpact.mul(0.184).add(sideJets.mul(0.068)).mul(mix(heel, fan, 0.7))
    .mul(pressureLoad).mul(float(1).add(pulses.mul(0.177))).mul(srcMask);
  foam = foam.add(clamp(churn, 0, 1).mul(float(1).sub(foam)));

  const ventilation = float(0.5).add(sin(drive.w.mul(7.9)).mul(0.32)).add(sin(drive.w.mul(13.1).add(q.x.mul(2.3))).mul(0.18));
  const intake = float(0.069).add(ventilation.mul(0.196)).add(U.boil.x.mul(0.085));
  const plume = jet.mul(float(1.29).sub(smoothstep(0.08, 1.18, abs(screw.x)).mul(0.98)));
  energy = energy.add(drive.x.mul(plume).mul(intake).mul(float(1).sub(energy)).mul(srcMask));

  const crest = smoothstep(0.37, 0.84, astern).mul(float(1).sub(smoothstep(1.17, 1.83, astern)));
  const intermittent = smoothstep(-0.91, 1.29, pulses.add(U.boil.x.mul(0.53)));
  const crown = float(1).sub(smoothstep(0.17, 0.53, abs(axis)));
  const emergence = plane.mul(current).mul(crest).mul(crown)
    .mul(float(0.017).add(intermittent.mul(0.098)).add(U.boil.x.mul(0.032))).mul(srcMask);

  velocity = velocity.mul(rim).mul(wet);
  const height = state.x.add(velocity);
  const releaseAir = emergence.add(0.028).mul(energy);
  energy = energy.sub(releaseAir);
  const breaker = smoothstep(0.005, 0.021, lap.negate()).mul(smoothstep(0.012, 0.084, height));
  foam = foam.add(releaseAir.add(breaker.mul(0.009)).mul(float(1).sub(foam)));
  const amp = float(0.195);
  m.fragmentNode = vec4(
    clamp(height, amp.negate(), amp).mul(rim).mul(wet),
    clamp(velocity, -0.04, 0.04).mul(rim).mul(wet),
    clamp(foam, 0, 1).mul(rim).mul(wet),
    min(float(1), energy).mul(rim).mul(wet),
  );
  return m;
}

let rendererRef = null;
let quadScene = null, quadCam = null, quad = null;
let matA = null, matB = null;
let active = false, cur = 0, balance = 0, ox = 0, oz = 0, lastX = 0, lastZ = 0, lastRide = -100, elapsedPrev = -1;
let ready = false, cleared = false, hopBand = 0;

export function initBoatWake(renderer) {
  if (ready) return;
  rendererRef = renderer;
  matA = buildMaterial(wakeRT0.texture); // reads RT0 -> writes RT1
  matB = buildMaterial(wakeRT1.texture); // reads RT1 -> writes RT0
  quadScene = new THREE.Scene();
  quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), matA);
  quad.frustumCulled = false;
  quadScene.add(quad);
  ready = true;
}

function renderStep(fresh) {
  const r = rendererRef;
  const prevRT = r.getRenderTarget();
  const prevAuto = r.autoClear;
  r.autoClear = true;
  const reading = cur === 0 ? matA : matB;
  const writing = cur === 0 ? wakeRT1 : wakeRT0;
  quad.material = reading;
  U.fresh.value = fresh ? 1 : 0;
  r.setRenderTarget(writing);
  r.render(quadScene, quadCam);
  r.setRenderTarget(prevRT);
  r.autoClear = prevAuto;
  cur = cur === 0 ? 1 : 0;
  wakePatchU.which.value = cur;
}

function setPose(x, z, s, c) {
  const aft = WAKE_EXTENT * 0.15;
  const sx = Math.round((x - aft * s - ox) / WAKE_CELL);
  const sz = Math.round((z - aft * c - oz) / WAKE_CELL);
  ox += sx * WAKE_CELL;
  oz += sz * WAKE_CELL;
  U.shift.value.set(sx / WAKE_N, sz / WAKE_N);
  U.pose.value.set(x - ox, z - oz, s, c);
  wakePatchU.boat.value.set(x, z);
  wakePatchU.dir.value.set(s, c);
  wakePatchU.origin.value.set(ox, oz);
}

function resetSim(x, z, s, c, drive, weight, speedHead, throttle) {
  ox = x; oz = z; lastX = x; lastZ = z; balance = 0; cur = 0; hopBand = 0;
  U.span.value = WAKE_EXTENT;
  U.dx.value = WAKE_CELL;
  U.c2.value = Math.pow(WAKE_SPEED * WAKE_STEP / WAKE_CELL, 2);
  U.drive.value.copy(drive);
  U.weight.value.copy(weight);
  U.speedHead.value = speedHead;
  U.fans.value.set(1, 1);
  U.boil.value.set(0, 0);
  // submerged propeller transmission exp(-k*d): the top of the 143 mm prop orbit sits ~0.30 m below the surface
  U.tipTransfer.value.set(0.14, 0.04);
  setPose(x, z, s, c);
  U.shift.value.set(0, 0);
  renderStep(true);
  renderStep(true);
  cur = 0;
  wakePatchU.which.value = 0;
  wakePatchU.origin.value.set(ox, oz);
  wakePatchU.invExtent.value = 1 / WAKE_EXTENT;
}

/** step the wake simulation. boat: { x, z (island-local), s, c (local forward dir), speed, throttle, elapsed, riding } */
export function updateBoatWake(dt, boat) {
  if (!ready) return;
  dt = Math.max(0, Math.min(dt, 0.08));
  if (dt <= 0) return;
  const { x, z, s, c, speed, throttle, elapsed, riding } = boat;
  if (!cleared) {
    // initialise both float targets to a clean (zero) state before anything samples the patch
    resetSim(x, z, s, c, new THREE.Vector4(0, 0, 0, elapsed), new THREE.Vector4(1, 1, 0, 0), 0, 0);
    cleared = true;
    wakePatchU.which.value = cur;
  }
  if (riding) lastRide = elapsed;
  const idleFor = elapsed - lastRide;
  if (!riding && (!active || idleFor > 9)) {
    if (active) {
      // clear the patch so a parked boat leaves no stale foam behind
      const dw = new THREE.Vector4(0, 0, 0, elapsed);
      const wt = new THREE.Vector4(1, 1, 0, 0);
      resetSim(x, z, s, c, dw, wt, 0, 0);
      active = false;
    }
    wakePatchU.which.value = cur;
    return;
  }
  const driveY = Math.min(1.25, Math.abs(speed) * 0.124);
  const liftF = smoothstepJS(2, 9, Math.abs(speed));
  const drive = new THREE.Vector4(
    Math.max(0, Math.min(1, throttle)),
    driveY,
    0,
    elapsed,
  );
  const weight = new THREE.Vector4(1, 1, liftF, 0.117 * liftF);
  const reset = !active || elapsed < elapsedPrev || Math.hypot(x - lastX, z - lastZ) > 3;
  if (reset) {
    resetSim(x, z, s, c, drive, weight, 0, throttle);
    active = true;
  }
  elapsedPrev = elapsed;
  balance += dt;
  let count = Math.floor((balance + 1e-10) / WAKE_STEP);
  balance = Math.max(0, balance - count * WAKE_STEP);
  if (count > 4) count = 4;
  if (count > 0) {
    const step = WAKE_STEP / count;
    const startX = lastX, startZ = lastZ;
    for (let i = 1; i <= count; i++) {
      const f = i / count;
      const px = startX + (x - startX) * f;
      const pz = startZ + (z - startZ) * f;
      const vx = (px - lastX) / step, vz = (pz - lastZ) / step;
      const rel = Math.hypot(vx, vz);
      U.speedHead.value = (rel * rel) / 9.81;
      U.drive.value.set(Math.max(0, Math.min(1, throttle)), Math.min(1.25, rel * 0.124), 0, elapsed);
      U.weight.value.copy(weight);
      // long-hop stencil: same quantised 1.25 m (or diagonal) offsets sierra cycles through each 60 Hz tick
      const dist = WAKE_CELL * Math.round(1.25 / (WAKE_CELL * (hopBand < 2 ? 1 : Math.SQRT2)));
      const xHop = hopBand === 1 ? 0 : hopBand === 3 ? -dist : dist;
      const zHop = hopBand === 0 ? 0 : dist;
      U.longHop.value.set(xHop, zHop, (2 * 4.4 * WAKE_STEP * WAKE_STEP) / (xHop * xHop + zHop * zHop));
      hopBand = (hopBand + 1) % 4;
      setPose(px, pz, s, c);
      renderStep(false);
      lastX = px; lastZ = pz;
    }
    lastX = x; lastZ = z;
  } else {
    // keep the sampling origin aligned even without a substep
    setPose(x, z, s, c);
  }
}
function smoothstepJS(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function clearBoatWake() {
  if (!ready) return;
  active = false;
  const dw = new THREE.Vector4(0, 0, 0, 0);
  const wt = new THREE.Vector4(1, 1, 0, 0);
  resetSim(0, 0, 0, 1, dw, wt, 0, 0);
  active = false;
}
