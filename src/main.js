import * as THREE from 'three/webgpu';
import { FLAGS, QUALITY, pickQuality } from './core/config.js';
import { createVisibility } from './core/visibility.js';
import { createRenderer, pixelRatioFor } from './core/renderer.js';
import { installWorldTaste } from './core/world-taste-hook.js';
import { uniforms, waterFogNode, setCausticTexture } from './render/optics.js';
import { createCaustics } from './render/caustics.js';
import { createLights } from './render/lights.js';
import { createPost } from './render/post.js';
import { createTerrain } from './world/terrain.js';
import { backgroundNode } from './world/sky.js';
import { createSurface, makeReefMap } from './world/surface.js';
import { createReef } from './world/reef.js';
import { createAnemones } from './world/anemone.js';
import { createSchools } from './life/schools.js';
import { createTurtle } from './life/turtle.js';
import { createIndividuals } from './life/individuals.js';
import { createSenses } from './life/senses.js';
import { createMarineSnow, createParticlePool } from './fx/particles.js';
import { createIsland } from './world/island.js';
import { createGlbFauna } from './life/glb-fauna.js';
import { createGlbPalms } from './world/glb-palms.js';
import { createGlbCrabs } from './world/glb-crabs.js';
import { createGlbPeople } from './world/glb-people.js';
import { createJellyfish } from './life/jellyfish.js';
import { waveHeight } from './world/waves.js';
import { CAMERAS } from './world/cameras.js';
import { ISLAND, seabed } from './world/layout.js';
import { createSwimmer, coralHeights } from './play/swimmer.js';
import { createSashaAvatar } from './play/sasha-avatar.js';
import { createLakeBoat } from './play/lake-boat.js';
import { createBreach } from './play/breach.js';
import { createLiveAudio } from './audio/live.js';
import { createHud } from './ui/hud.js';
import { createProjectIsland, TIME_PRESETS, WEATHER_PRESETS } from './world/project-island.js';

import { createIslandWater } from './world/island-water.js';
import { islandGroundAt, islandDeckAt, islandSandAt } from './world/island.js';
import { toIslandLocal } from './island/world/placement.ts';
import { LAKE } from './island/world/layout.ts';
import { lakeMirrorRT, lakeMirrorU } from './island/water/River.ts';

// the loading screen is plain HTML and CSS in index.html, so it is up before this script has even arrived
const loader = document.getElementById('loader');
const status = document.getElementById('status');

function fail(error) {
  console.error(error);
  document.body.classList.add('failed');
  // said even with ?hud=0: a blank page would tell nobody anything
  document.documentElement.classList.remove('nohud');
  if (status) {
    status.textContent = String(error?.message) === 'webgpu'
      ? 'This reef needs WebGPU. Try a current Chrome, Edge or Safari.'
      : 'The reef could not start (WebGPU and WebGL 2 were both unavailable). Reload to try again.';
  }
}

async function main() {
  if (FLAGS.hud) {
    // let it paint before the long build (a hidden tab never gets a frame, hence the timeout too)
    await new Promise((r) => { setTimeout(r, 150); requestAnimationFrame(() => requestAnimationFrame(r)); });
  }
  const qualityName = pickQuality();
  const quality = QUALITY[qualityName];
  const renderer = await createRenderer();
  const canvas = renderer.domElement;
  canvas.id = 'reef';
  document.body.prepend(canvas);

  const scene = new THREE.Scene();
  scene.fogNode = waterFogNode;
  scene.backgroundNode = backgroundNode;
  const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 3000);
  const visibility = createVisibility();

  const caustics = createCaustics({ size: quality.causticSize });
  setCausticTexture(caustics.texture);
  const lights = createLights(scene, { shadowSize: quality.shadow });

  const systems = [];
  // the recorder steps the world itself, so a recording starts from the same moment every time
  const world = { time: 8, timeScale: 1, frozen: FLAGS.record };

  scene.add(createTerrain({ segments: qualityName === 'low' ? 300 : 440 }));

  const reef = createReef({ lodNear: quality.lodNear, lodMid: quality.lodMid, density: quality.density });
  scene.add(reef.group);
  systems.push(reef);

  const anemones = createAnemones();
  scene.add(anemones.mesh);

  // what the fish know about you, the turtle and the surface: shared by every animal
  const senses = createSenses();

  const schools = createSchools({ renderer, scale: quality.school, senses });
  scene.add(schools.group);
  systems.push(schools);

  const turtle = createTurtle({ portrait: innerWidth < innerHeight });
  scene.add(turtle.root);
  systems.push(turtle);

  // the tops of the corals, for everything that has to pass over them: you and the fish
  const coralTop = coralHeights(reef.placed);
  const fishes = createIndividuals({ anemoneHomes: anemones.homes, colonies: reef.placed, senses, coralTop });
  scene.add(fishes.group);
  systems.push(fishes);

  const snow = createMarineSnow(quality.snow);
  scene.add(snow);
  const particles = createParticlePool();
  scene.add(particles.sprite);
  systems.push(particles);
  fishes.onBite((at) => { particles.crumbs(at, 16); schools.feed(at); });

  const island = await createIsland();
  scene.add(island.group);
  systems.push(island);

  const glbFauna = await createGlbFauna();
  scene.add(glbFauna.group);
  systems.push(glbFauna);

  const glbCrabs = await createGlbCrabs();
  scene.add(glbCrabs.group);
  systems.push(glbCrabs);

  const glbPeople = await createGlbPeople(glbFauna.yacht);
  scene.add(glbPeople.group);
  systems.push(glbPeople);

  const jellyfish = createJellyfish();
  scene.add(jellyfish.group);
  systems.push(jellyfish);

  const post = createPost({
    renderer, scene, camera, causticTexture: caustics.texture, beamSteps: quality.beamSteps, samples: Number(new URLSearchParams(location.search).get('samples')) || quality.msaa,
    show: FLAGS.show,
  });

  // The island from the island project (replacing the islet at 285, 120) with its time-of-day and weather systems.
  if (status) status.textContent = 'Raising the far island…';
  const reefMap = makeReefMap();
  const projectIsland = await createProjectIsland({
    renderer, scene, camera, post, lowQuality: qualityName === 'low', reefMap,
    onStatus: (msg) => { if (status) status.textContent = msg + '…'; },
  });
  // (the island's Sky sets scene.backgroundNode to its pure sky; the reef's background also draws the water below
  // the waterline)
  scene.backgroundNode = backgroundNode;
  // The island Ocean shader paints all deep water; surface.js paints the coral reef shallows outside the 950 m
  // circle, and island-water.js paints the island's shallow band inside it.
  const surface = createSurface(projectIsland.hf, reefMap);
  scene.add(surface.mesh);
  systems.push(surface);
  const islandWater = createIslandWater({ hf: projectIsland.hf, lowQuality: qualityName === 'low' });
  scene.add(islandWater.mesh);

  // Imported beach palms reuse the ported island's coconut.glb (shared KTX2 + meshopt assets).
  const glbPalms = await createGlbPalms();
  scene.add(glbPalms.group);

  // Walkable land anywhere in the scene: both islands. Returns -Infinity over water.
  // Heightfield.height returns -70 outside the baked 2048 m square and negative slopes offshore;
  // neither is walkable ground, so only dry land (and the shallow wading edge) counts.
  const inLake = (lx, lz) => {
    const u = (lx - LAKE.p[0]) / LAKE.rx, v = (lz - LAKE.p[1]) / LAKE.rz;
    return u * u + v * v < 1.04;
  };
  const lakeSurfaceAt = (lx, lz, time) =>
    LAKE.level + 0.012 * Math.sin(time * 1.1 + lx * 0.07) + 0.008 * Math.sin(time * 1.7 - lz * 0.09);
  // the plunge pool is deep enough to float in; the river ribbon itself is only ~0.75 m deep and stays wadeable
  const poolWaterAt = (lx, lz) => {
    const pl = projectIsland.hf.meta.pool;
    return Math.hypot(lx - pl.p[0], lz - pl.p[1]) < pl.r + 1.0 ? pl.level : -Infinity;
  };
  // the pool surface also claims a few metres beyond its basin at the falls foot, so the water lookup cannot jump
  // up to the river lip 20 m above when swimming against the cliff (that floated Sasha up to the top of the falls)
  const poolSurfaceAt = (lx, lz) => {
    const pl = projectIsland.hf.meta.pool;
    const d = Math.hypot(lx - pl.p[0], lz - pl.p[1]);
    if (d < pl.r + 1.0) return pl.level;
    // only extend past the basin rim over rock that actually rises above the pool surface (the falls foot); the low
    // cascade channel / submerged shelf keeps the river water it is drawn with
    if (d < pl.r + 3.5) {
      if (projectIsland.hf.height(lx, lz) <= pl.level) return -Infinity;
      const rw = riverWaterAt(lx, lz);
      if (rw > -Infinity && rw <= pl.level) return -Infinity;
      return pl.level;
    }
    return -Infinity;
  };
  const riverWaterAt = (lx, lz) => {
    // interpolate along the river polyline (nearest-sample lookup stepped by metres on steep reaches and made the
    // water level jump between samples, drowning / floating the swimmer on the cascade)
    const r = projectIsland.hf.river;
    let best = -Infinity, bestD = Infinity;
    for (let i = 0; i < r.length - 1; i++) {
      const a = r[i], b = r[i + 1];
      const vx = b.x - a.x, vz = b.z - a.z;
      const l2 = vx * vx + vz * vz || 1e-9;
      let t = ((lx - a.x) * vx + (lz - a.z) * vz) / l2;
      t = Math.max(0, Math.min(1, t));
      const px = a.x + vx * t, pz = a.z + vz * t;
      const d = Math.hypot(lx - px, lz - pz);
      const half = (a.w + (b.w - a.w) * t) * 0.5 + 1.2;
      if (d < half && d < bestD) {
        bestD = d;
        best = a.water + (b.water - a.water) * t;
      }
    }
    return bestD < Infinity ? best : -Infinity;
  };
  // The cascade is a river channel that cuts across the lake's expanded shore ellipse: where its water is higher than
  // the lake it must win over the lake lookup (otherwise the bed/water switch to lake level and a walker turns into a
  // floating avatar buried under the cascade). Lake-level river samples (the old outlet course) stay lake water.
  const riverStreamAt = (lx, lz) => {
    const rw = riverWaterAt(lx, lz);
    return rw > -Infinity && (!inLake(lx, lz) || rw > LAKE.level + 0.05) ? rw : -Infinity;
  };
  // Inland water (lake, pool, river) keeps the real bed here instead of being cut at a shallow depth threshold: the
  // swimmer wades on the bed up to wadeDepth() and only swims beyond it (a 0.3 m shelf used to force treading water).
  const islandGround = (x, z) => {
    const reef = islandGroundAt(x, z);
    const [lx, lz] = toIslandLocal(x, z);
    const ported = projectIsland.hf.height(lx, lz);
    const g = Math.max(reef, ported, islandDeckAt(x, z));
    return g > -0.6 ? g : -Infinity;
  };
  // Sandy ground for footprints: both islands' beaches, never the boardwalk decks.
  const sandAt = (x, z) => {
    const reef = islandGroundAt(x, z);
    const [lx, lz] = toIslandLocal(x, z);
    const ported = projectIsland.hf.height(lx, lz);
    const y = Math.max(reef, ported);
    if (!(y > -0.6)) return null;
    const deck = islandDeckAt(x, z);
    if (Number.isFinite(deck) && deck > y - 0.05) return null;
    if (ported > reef) {
      if (projectIsland.hf.sand(lx, lz) < 0.35) return null;
    } else if (!islandSandAt(x, z)) return null;
    const e = 0.22;
    const x0 = islandGround(x - e, z), x1 = islandGround(x + e, z);
    const z0 = islandGround(x, z - e), z1 = islandGround(x, z + e);
    const n = new THREE.Vector3(
      Number.isFinite(x0) && Number.isFinite(x1) ? x0 - x1 : 0,
      2 * e,
      Number.isFinite(z0) && Number.isFinite(z1) ? z0 - z1 : 0,
    ).normalize();
    const wet = y < 0.9 ? 1 : 0;
    const life = y < 0.5 ? 7 : wet ? 50 : 110;
    return { y, n, wet, life };
  };
  const waterHeight = (x, z, time) => {
    const [lx, lz] = toIslandLocal(x, z);
    const pw = poolSurfaceAt(lx, lz);
    if (pw > -Infinity) return pw + 0.01;
    const rw = riverStreamAt(lx, lz);
    if (rw > -Infinity) return rw + 0.01;
    if (inLake(lx, lz)) return lakeSurfaceAt(lx, lz, time);
    return waveHeight(x, z, time);
  };
  const lakeBoat = await createLakeBoat({ scene, camera, hf: projectIsland.hf, canvas, renderer });
  const waterBottom = (x, z) => {
    const [lx, lz] = toIslandLocal(x, z);
    return inLake(lx, lz) || poolWaterAt(lx, lz) > -Infinity || riverWaterAt(lx, lz) > -Infinity
      ? projectIsland.hf.height(lx, lz) : -Infinity;
  };
  const inlandWater = (x, z) => {
    const [lx, lz] = toIslandLocal(x, z);
    // all island fresh water is no-dive: diving hides the avatar under the surface, which made deep river pockets look
    // as if Sasha vanished on entry
    return poolSurfaceAt(lx, lz) > -Infinity || riverStreamAt(lx, lz) > -Infinity || inLake(lx, lz);
  };
  // Fresh water is waded on the bed up to 1 m deep (the old river channel and the lake's shallows/east inlet);
  // deeper water is swimming. The sea shore keeps the original shallow wade limit.
  const wadeDepth = (x, z) => {
    const [lx, lz] = toIslandLocal(x, z);
    return poolSurfaceAt(lx, lz) > -Infinity || riverStreamAt(lx, lz) > -Infinity || inLake(lx, lz) ? 1.0 : 0.35;
  };
  const swimmer = createSwimmer({ camera, element: canvas, coralTop, islandGround, islandWaterLevel: waterHeight, waterBottom, noDive: inlandWater, wadeDepth });
  const sashaAvatar = await createSashaAvatar({ camera, swimmer, islandGround, sandAt, waterAt: waterHeight, waterBottom, boat: lakeBoat });
  scene.add(sashaAvatar.holder);
  scene.add(sashaAvatar.footprints);
  senses.listen(swimmer);
  const breach = createBreach({ swimmer, particles, post, renderer, camera, world });
  const audio = createLiveAudio({ swimmer, camera, fishes });
  // Aerial overview (V): pull the camera up above the whole reef. The swimmer keeps its state underneath.
  let overview = false;
  const overviewState = { toggle() { overview = !overview; }, isActive: () => overview };
  // Global animation pause / resume (HUD button or B).
  let animPaused = false;
  const animState = {
    toggle() {
      animPaused = !animPaused;
      world.timeScale = animPaused ? 0 : 1;
    },
    isActive: () => !animPaused,
  };
  let overviewMix = 0;
  const upAxis = new THREE.Vector3(0, 1, 0);
  // Free flying overview (like Island's free mode): WASD moves the camera/target, E/C changes altitude,
  // pointer look rotates, wheel zooms; nothing is clamped so any part of the ported island is reachable.
  const aerialTarget = new THREE.Vector3(15, 0, -45);
  const aerialPosition = aerialTarget.clone().add(new THREE.Vector3(-85, 78, 140));
  const aerialOffset = aerialPosition.clone().sub(aerialTarget);
  let aerialRadius = aerialOffset.length();
  let aerialYaw = Math.atan2(aerialOffset.x, aerialOffset.z);
  let aerialPitch = Math.asin(aerialOffset.y / aerialRadius);
  let overviewDrag = null;
  const overviewPointers = new Map();
  const overviewLook = (dx, dy) => {
    if (!overview) return;
    aerialYaw -= dx * 0.0032;
    aerialPitch = Math.max(-1.2, Math.min(1.3, aerialPitch + dy * 0.0032));
  };
  // Zoom by dollying along the view ray: aerialTarget stays anchored, so + / -, wheel and pinch
  // really enlarge/shrink the reef instead of only changing an unused look-ahead distance.
  const overviewZoom = (factor) => {
    const next = Math.max(22, Math.min(260, aerialRadius * factor));
    const delta = aerialRadius - next;
    if (!Number.isFinite(delta) || Math.abs(delta) < 1e-6) return;
    const sy = Math.sin(aerialYaw), cy = Math.cos(aerialYaw);
    const cp = Math.cos(aerialPitch), sp = Math.sin(aerialPitch);
    aerialPosition.x += -sy * cp * delta;
    aerialPosition.y += -sp * delta;
    aerialPosition.z += -cy * cp * delta;
    aerialRadius = next;
  };
  // One finger turns the overview; two fingers are left to the swimmer's pan and pinch.
  canvas.addEventListener('pointerdown', (e) => {
    if (!overview) return;
    overviewPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    overviewDrag = overviewPointers.size === 1 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  });
  addEventListener('pointermove', (e) => {
    if (!overview) return;
    const p = overviewPointers.get(e.pointerId);
    if (p) { p.x = e.clientX; p.y = e.clientY; }
    if (document.pointerLockElement === canvas) {
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
      overviewLook(e.movementX, e.movementY);
      return;
    }
    if (!overviewDrag || e.pointerId !== overviewDrag.id || overviewPointers.size !== 1) return;
    const dx = e.clientX - overviewDrag.x, dy = e.clientY - overviewDrag.y;
    overviewDrag.x = e.clientX;
    overviewDrag.y = e.clientY;
    overviewLook(dx, dy);
  });
  const overviewLift = (e) => {
    overviewPointers.delete(e.pointerId);
    if (overviewPointers.size === 1) {
      const [id, at] = [...overviewPointers.entries()][0];
      overviewDrag = { id, x: at.x, y: at.y };
    } else overviewDrag = null;
  };
  addEventListener('pointerup', overviewLift);
  addEventListener('pointercancel', overviewLift);
  swimmer.on((type, data) => {
    if (type === 'pinch' && overview) {
      overviewZoom(Math.exp(-data.delta * 1.2));
    }
  });
  // Wheel / trackpad scroll zooms the overview; WASD pans the aim point.
  canvas.addEventListener('wheel', (e) => {
    if (!overview) return;
    e.preventDefault();
    overviewZoom(Math.exp(e.deltaY * 0.0009));
  }, { passive: false });
  // Keyboard zoom for the overview: + / = zooms in, - zooms out.
  const zoomKeys = new Set();
  addEventListener('keydown', (e) => {
    if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomKeys.add('in');
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomKeys.add('out');
  });
  addEventListener('keyup', (e) => {
    if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomKeys.delete('in');
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomKeys.delete('out');
  });
  addEventListener('blur', () => zoomKeys.clear());
  const swimPosition = new THREE.Vector3();
  const swimQuaternion = new THREE.Quaternion();
  const aerialQuaternion = new THREE.Quaternion();
  const aerialMatrix = new THREE.Matrix4();
  let overviewInitialized = false;
  // Time and weather are independent manual choices; neither cycles automatically.
  let timePreset = 1;
  const timeState = {
    presets: TIME_PRESETS,
    current: () => timePreset,
    select: (i) => { timePreset = i; projectIsland.setHour(TIME_PRESETS[i].hour); },
  };
  const weatherState = {
    presets: WEATHER_PRESETS,
    current: () => WEATHER_PRESETS.findIndex((p) => p.kind === projectIsland.weather.preset),
    select: (i) => { projectIsland.setWeather(WEATHER_PRESETS[i].kind); },
  };
  if (FLAGS.hud) createHud({ swimmer, audio, overview: overviewState, anim: animState, time: timeState, weather: weatherState });

  let baseFov = 62;
  // +/- keys scale the view: in the water a narrower FOV, in the aerial overview a shorter orbit radius.
  // Touch pinch moves the camera in the water (swimmer.dolly) and the orbit radius in the overview.
  // Wheel and trackpad scrolling still zoom the overview alone.
  let swimZoom = 1;
  // Dynamic resolution: drop render scale after sustained slow frames.
  let renderScale = 1;
  let appliedScale = -1;
  const applyScale = () => {
    const scale = renderScale;
    if (Math.abs(scale - appliedScale) < 0.001) return;
    appliedScale = scale;
    renderer.setPixelRatio(pixelRatioFor(innerWidth, innerHeight, quality.maxPixels) * scale);
    renderer.setSize(innerWidth, innerHeight);
  };
  const resize = () => {
    camera.aspect = innerWidth / innerHeight;
    // keep the reef wide on a phone held upright
    baseFov = camera.aspect < 1 ? 76 : 62;
    camera.fov = baseFov;
    camera.updateProjectionMatrix();
    appliedScale = -1;
    applyScale();
  };
  addEventListener('resize', resize);
  // some phones report the old size on the turn itself; measure again once it has settled
  screen.orientation?.addEventListener?.('change', () => setTimeout(resize, 250));
  resize();

  swimmer.setPose(CAMERAS.hero.position, CAMERAS.hero.target);

  // build the surfacing shader now, while the loading note is still up, not at the moment you break through
  surface.update(0, world.time, camera);
  for (const material of surface.materials) {
    surface.mesh.material = material;
    uniforms.time.value = world.time;
    caustics.render(renderer, world.time);
    post.render();
  }

  // lake planar reflection: render the scene from the camera reflected across the lake surface into lakeMirrorRT
  const mirrorCam = new THREE.PerspectiveCamera();
  const mirrorVP = new THREE.Matrix4();
  const mirrorFwd = new THREE.Vector3();
  const mirrorUp = new THREE.Vector3();
  const mirrorSize = new THREE.Vector2();
  const mirrorPlane = new THREE.Plane();
  const mirrorNormal = new THREE.Vector3();
  const mirrorPoint = new THREE.Vector3();
  const mirrorClip = new THREE.Vector4();
  const mirrorQ = new THREE.Vector4();
  let mirrorEnabled = true;
  const renderMirrorPass = () => {
    const cam = camera;
    if (!mirrorEnabled) { lakeMirrorU.on.value = 0; return; }
    const [lcx, lcz] = toIslandLocal(cam.position.x, cam.position.z);
    const u = (lcx - LAKE.p[0]) / LAKE.rx, v = (lcz - LAKE.p[1]) / LAKE.rz;
    const lakeD = Math.max(0, (Math.hypot(u, v) - 1) * Math.min(LAKE.rx, LAKE.rz));
    const on = cam.position.y > LAKE.level - 1 && cam.position.y > -1.6 && lakeD < 90 && projectIsland.river.group.visible;
    lakeMirrorU.on.value = on ? 1 : 0;
    if (!on) return;
    const sz = renderer.getDrawingBufferSize(mirrorSize);
    const mw = Math.max(192, Math.floor(sz.x * 0.5)), mh = Math.max(108, Math.floor(sz.y * 0.5));
    if (lakeMirrorRT.width !== mw || lakeMirrorRT.height !== mh) lakeMirrorRT.setSize(mw, mh);
    cam.getWorldDirection(mirrorFwd);
    mirrorUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
    mirrorCam.position.set(cam.position.x, 2 * LAKE.level - cam.position.y, cam.position.z);
    mirrorCam.up.set(mirrorUp.x, -mirrorUp.y, mirrorUp.z);
    mirrorCam.lookAt(
      mirrorCam.position.x + mirrorFwd.x,
      mirrorCam.position.y - mirrorFwd.y,
      mirrorCam.position.z + mirrorFwd.z,
    );
    mirrorCam.coordinateSystem = THREE.WebGLCoordinateSystem;
    mirrorCam.fov = cam.fov;
    mirrorCam.aspect = cam.aspect;
    mirrorCam.near = cam.near;
    mirrorCam.far = cam.far;
    mirrorCam.updateProjectionMatrix();
    mirrorCam.updateMatrixWorld(true);
    mirrorCam.matrixWorldInverse.copy(mirrorCam.matrixWorld).invert();
    mirrorVP.multiplyMatrices(mirrorCam.projectionMatrix, mirrorCam.matrixWorldInverse);
    lakeMirrorU.viewProj.value.copy(mirrorVP);
    // oblique near plane on the lake surface (Lengyel): clip everything below the water so submerged geometry (a
    // swimmer's legs, the lake bed) never shows up as a reflection
    mirrorPlane.setFromNormalAndCoplanarPoint(mirrorNormal.set(0, 1, 0), mirrorPoint.set(0, LAKE.level, 0));
    mirrorPlane.applyMatrix4(mirrorCam.matrixWorldInverse);
    mirrorClip.set(mirrorPlane.normal.x, mirrorPlane.normal.y, mirrorPlane.normal.z, mirrorPlane.constant);
    const pe = mirrorCam.projectionMatrix.elements;
    mirrorQ.x = (Math.sign(mirrorClip.x) + pe[8]) / pe[0];
    mirrorQ.y = (Math.sign(mirrorClip.y) + pe[9]) / pe[5];
    mirrorQ.z = -1.0;
    mirrorQ.w = (1.0 + pe[10]) / pe[14];
    mirrorClip.multiplyScalar(2.0 / mirrorClip.dot(mirrorQ));
    pe[2] = mirrorClip.x;
    pe[6] = mirrorClip.y;
    pe[10] = mirrorClip.z + 1.0 - 0.003;
    pe[14] = mirrorClip.w;
    // the oblique clip above is built in the WebGL clip convention (z in [-1, 1]); on WebGPU remap the z row to
    // [0, 1] (z_wgpu = (z_gl + w) / 2), then mark the camera so the renderer does not rebuild the projection
    if (renderer.coordinateSystem !== THREE.WebGLCoordinateSystem) {
      pe[2] *= 0.5;
      pe[6] *= 0.5;
      pe[10] = (pe[10] + pe[11]) * 0.5;
      pe[14] = (pe[14] + pe[15]) * 0.5;
    }
    mirrorCam.coordinateSystem = renderer.coordinateSystem;
    // hide the water surfaces while rendering the reflection
    const hidden = [projectIsland.river.group, islandWater.mesh, surface.mesh];
    const saved = hidden.map((o) => o.visible);
    for (const o of hidden) o.visible = false;
    const prevRT = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget(lakeMirrorRT);
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(prevRT);
    renderer.autoClear = prevAutoClear;
    hidden.forEach((o, i) => { o.visible = saved[i]; });
  };

  const tick = (dt, realDt = dt) => {
    world.time += dt;
    uniforms.time.value = world.time;
    const zoomDir = Math.max(-1, Math.min(1,
      (zoomKeys.has('in') ? 1 : 0) - (zoomKeys.has('out') ? 1 : 0)));
    if (zoomDir && !overview) swimZoom = Math.max(0.5, Math.min(1.35, swimZoom * Math.exp(-zoomDir * 1.2 * realDt)));
    // Enter at the classic high aerial overview, then fly freely from there with WASD / E/C.
    if (overview && !overviewInitialized) {
      aerialTarget.set(15, 0, -45);
      aerialPosition.set(-70, 78, 95);
      aerialOffset.copy(aerialPosition).sub(aerialTarget);
      aerialRadius = aerialOffset.length();
      aerialYaw = Math.atan2(aerialOffset.x, aerialOffset.z);
      aerialPitch = Math.asin(aerialOffset.y / aerialRadius);
      overviewInitialized = true;
    }
    if (!overview) overviewInitialized = false;
    // you move first: the fish, the turtle and the culling all react to where you are
    swimmer.update(realDt, world.time, baseFov * swimZoom);
    lakeBoat.update(realDt, world.time, swimmer);
    sashaAvatar.update(realDt, world.time);
    if (overview || overviewMix > 0.001) {
      swimPosition.copy(camera.position);
      swimQuaternion.copy(camera.quaternion);
    }
    // Free flight: WASD moves forward/right along the view, E/C rises and descends,
    // ArrowLeft/Right turns, wheel zooms by changing the look-ahead distance.
    if (overview) {
      aerialYaw -= swimmer.input.turn * 1.2 * realDt;
      if (zoomDir) overviewZoom(Math.exp(-zoomDir * 1.4 * realDt));
      const f = swimmer.input.forward, s = swimmer.input.strafe, r = swimmer.input.rise;
      const speed = swimmer.input.boost ? 90 : 18;
      const sinY = Math.sin(aerialYaw), cosY = Math.cos(aerialYaw);
      const cosP = Math.cos(aerialPitch), sinP = Math.sin(aerialPitch);
      // aerialPitch is the camera's elevation above its aim point (as in the original overview):
      // positive pitch looks DOWN at the reef, so forward.y is -sinP.
      const fx = -sinY * cosP, fy = -sinP, fz = -cosY * cosP;
      const rx = cosY, rz = -sinY;
      const move = new THREE.Vector3(fx * f + rx * s, fy * f + r, fz * f + rz * s);
      if (move.lengthSq() > 1) move.normalize();
      aerialPosition.addScaledVector(move, speed * realDt);
      // stay above the seabed / island ground: never let C fly through the reef or terrain
      const g = islandGround(aerialPosition.x, aerialPosition.z);
      const floor = Math.max(seabed(aerialPosition.x, aerialPosition.z) + 0.65, coralTop(aerialPosition.x, aerialPosition.z) + 0.36, Number.isFinite(g) ? g + 1.65 : -Infinity);
      if (aerialPosition.y < floor) {
        aerialPosition.y = floor;
        // moving down into the floor: stop the descent instead of sliding along the ground
        if (f * fy + r < 0) {
          aerialPosition.x -= move.x * speed * realDt;
          aerialPosition.z -= move.z * speed * realDt;
        }
      }
      aerialPosition.y = Math.min(650, aerialPosition.y);
      aerialTarget.copy(aerialPosition).addScaledVector(new THREE.Vector3(fx, fy, fz), aerialRadius);
    }
    aerialMatrix.lookAt(aerialPosition, aerialTarget, upAxis);
    aerialQuaternion.setFromRotationMatrix(aerialMatrix);
    overviewMix += ((overview ? 1 : 0) - overviewMix) * (1 - Math.exp(-realDt * 3.5));
    if (overviewMix > 0.001) {
      const k = overviewMix * overviewMix * (3 - 2 * overviewMix);
      camera.position.lerpVectors(swimPosition, aerialPosition, k);
      camera.quaternion.copy(swimQuaternion).slerp(aerialQuaternion, k);
    }
    visibility.update(camera, overviewMix);
    // the far island, its weather and the time of day (also drives the reef's sky, sun and water colours)
    projectIsland.update(dt, world.time, camera);
    // the island's surface sea is above water only, like the island itself
    islandWater.mesh.visible = camera.position.y > -1.6;
    snow.visible = camera.position.y < 0.05;
    senses.update(dt, world.time, camera, swimmer, turtle);
    for (const s of systems) s.update(dt, world.time, camera, visibility);
    breach.update(dt, world.time);
    audio.update(dt, world.time);
    lights.update(camera, projectIsland.env);
    // sunbeams only exist seen from under the water
    const eyeDepth = waveHeight(camera.position.x, camera.position.z, world.time) - camera.position.y;
    post.beamStrength.value = THREE.MathUtils.smoothstep(eyeDepth, 0.0, 0.6);
    // Caustics every frame under water; above water and away from the shallows they can update slower.
    let causticInterval = 0;
    if (visibility.aboveWater) {
      const farShore = Math.hypot(camera.position.x - ISLAND.x, camera.position.z - ISLAND.z) > 90;
      causticInterval = farShore || visibility.overviewMix > 0.5 ? 0.1 : 1 / 30;
    }
    if (causticInterval === 0 || world.time - causticStamp >= causticInterval) {
      caustics.render(renderer, world.time);
      causticStamp = world.time;
    }
    renderMirrorPass();
    post.render();
  };

  let causticStamp = -Infinity;
  let last = performance.now();
  // Resolution stays at the full pixel budget: no dynamic down-scaling on slow frames
  // (the aerial overview is heavy and must keep its sharpness).
  renderer.setAnimationLoop((now) => {
    const rawDt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (!world.frozen) tick(rawDt * world.timeScale, rawDt);
  });

  let framesShown = 0;
  const ready = new Promise((resolve) => {
    const wait = () => (++framesShown > 4 ? resolve() : requestAnimationFrame(wait));
    requestAnimationFrame(wait);
  });

  installWorldTaste({
    camera,
    cameras: CAMERAS,
    setView: (c) => swimmer.setPose(c.position, c.target),
    setTimeScale: (s) => { world.timeScale = s; },
    ready,
  });

  // Hooks for the recorder and the test scripts.
  window.__reef = {
    renderer, scene, camera, world, post, swimmer, sashaAvatar, turtle, fishes, schools, particles, anemones,
    reef, lights, caustics, surface, island, systems, senses, audio, quality: qualityName,
    projectIsland, islandWater, timeState, weatherState, overviewState, islandGround, sandAt, lakeBoat, LAKE,
    waterHeight, inlandWater, wadeDepth,
    freeze() { world.frozen = true; },
    renderMirrorPass,
    setLakeMirror(on) { mirrorEnabled = !!on; },
    advance(dt) { tick(dt); },
    setView(position, target) {
      swimmer.setPose(position, target);
      if (world.frozen) tick(0);
    },
    stats: () => ({ drawCalls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles }),
    resolution: () => ({ renderScale, pixelRatio: renderer.getPixelRatio() }),
  };

  await ready;
  document.body.classList.add('ready');
  // fade away over the first frame, then leave the page so it costs nothing while you swim
  loader?.classList.add('done');
  setTimeout(() => loader?.remove(), 1200);
  if (FLAGS.debug) console.log('[reef] ready', JSON.stringify({ ...window.__reef.stats(), ...reef.stats() }));
}

main().catch(fail);
