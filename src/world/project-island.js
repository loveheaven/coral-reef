// The island from the workspace's `island` project, copied into coral-reef as a satellite island (it replaces
// the procedural islet that used to sit at (285, 120)), together with the island's time-of-day and weather systems:
//   - the island itself (terrain CDLOD, rainforest, village, lighthouse, waterfall, rocks, birds) at 1:1 scale,
//     rotated 180 degrees and moved east so its east spawn beach faces the reef (see island/world/placement.ts);
//   - TimeOfDay + Atmosphere + Sky (physically based sky, sun/moon, clouds) driving the island and, through the
//     environment bridge below, coral-reef's own underwater optics, lights, sky and grade;
//   - Weather chosen independently by the user (clear / cloudy / rain / storm);
//   - the time of day is chosen by the user (清晨 / 白天 / 黄昏 / 夜晚): the clock is frozen at the chosen hour.
import * as THREE from 'three/webgpu';
import { lights } from 'three/tsl';

import { initAssets } from '../island/core/Assets.ts';
import { Heightfield } from '../island/world/Heightfield.ts';
import { Colliders } from '../island/world/Colliders.ts';
import { planRocks, RockKit } from '../island/world/RockKit.ts';
import { createTerrainMaterial, terrainU } from '../island/world/TerrainMaterial.ts';
import { Terrain } from '../island/world/Terrain.ts';
import { Village } from '../island/world/Village.ts';
import { Lighthouse } from '../island/world/Lighthouse.ts';
import { Birds } from '../island/world/Birds.ts';
import { HALF_WORLD, WORLD_SIZE, COAST, LAKE } from '../island/world/layout.ts';
import { ISLAND_PLACEMENT, createLocalCamera, updateLocalCamera } from '../island/world/placement.ts';
import { wetness } from '../island/world/weatherUniforms.ts';
import { Vegetation, vegU } from '../island/veg/Vegetation.ts';
import { buildCanopy } from '../island/veg/Canopy.ts';
import { setPlantSkyMaps, glbU, loadVariants, rockMaterial } from '../island/veg/glb.ts';
import { River } from '../island/water/River.ts';
import { Spray, sprayU } from '../island/water/Spray.ts';
import { surfU } from '../island/water/surf.ts';
import { oceanU } from '../island/water/Ocean.ts';
import { Weather } from '../island/sky/Weather.ts';
import { Sky, cloudShadow } from '../island/sky/Sky.ts';
import { TimeOfDay } from '../island/sky/TimeOfDay.ts';
import { SunShadowNode, addSunOcclusion } from '../island/sky/SunShadow.ts';
import { atmo } from '../island/sky/Atmosphere.ts';
import { grade } from '../island/core/grade.ts';
import { Q as ISLAND_Q } from '../island/core/quality.ts';
import { setSunLight } from '../island/core/lighting.ts';

import { uniforms as optics, setSunDirection, WATER_BASE, SUN_BASE } from '../render/optics.js';
import { waveHeight } from './waves.js';

/** the four hours the user can choose (island presets: sunrise 6.55, noon 12.3, sunset 17.42, night 22.5) */
export const TIME_PRESETS = [
  { name: 'Dawn', hour: 6.55 },
  { name: 'Day', hour: 12.3 },
  { name: 'Dusk', hour: 17.42 },
  { name: 'Night', hour: 22.5 },
];
const DEFAULT_PRESET = 1;
export const WEATHER_PRESETS = [
  { name: 'Sunny', kind: 'clear' },
  { name: 'Cloudy', kind: 'cloudy' },
  { name: 'Rain', kind: 'rain' },
  { name: 'Storm', kind: 'storm' },
];

/** scales for matching the island's own exposure pipeline inside coral-reef's post chain */
const ISLAND_GAIN = 1.0;
const ENV_GAIN = 1.0;

const zeroProbe = () => [0, 0, 0];
let sunOcclusionAdded = false;

export async function createProjectIsland({ renderer, scene, camera, post, lowQuality = false, reefMap = null, onStatus = () => {} }) {
  onStatus('Shaping the far island');
  // On a phone (coral-reef's low quality) the far island uses a lighter scatter and shorter tree draw distance too.
  if (lowQuality) {
    ISLAND_Q.density = Math.min(ISLAND_Q.density, 0.28);
    ISLAND_Q.lodScale = Math.min(ISLAND_Q.lodScale, 0.5);
    ISLAND_Q.grassFar = Math.min(ISLAND_Q.grassFar, 22);
    ISLAND_Q.rainParticles = Math.min(ISLAND_Q.rainParticles, 4000);
    ISLAND_Q.cloudSteps = Math.min(ISLAND_Q.cloudSteps, 10);
  }
  initAssets(renderer);

  const hf = new Heightfield();
  await hf.load('./island/world/');
  const colliders = new Colliders();
  const rockPlan = planRocks(hf);

  // ---- the key light (sun by day, moon by night): not in the scene graph, so it only lights the island's own
  // materials (each of them is given `lights([sunLight])` below) and never double-lights the coral reef.
  const sunLight = new THREE.DirectionalLight(0xffffff, 10);
  // one near shadow cascade (camera frustum out to ~70 m): trees/rocks/village cast real shadows on the island ground.
  // The light stays out of the scene graph (it must not double-light the reef); a detached anchor gives CSM its
  // cascade-light parent.
  const SHADOW_NEAR_FAR = 70;
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(ISLAND_Q.shadowMap, ISLAND_Q.shadowMap);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 1100;
  sunLight.shadow.bias = -0.0003;
  sunLight.shadow.normalBias = 0.035;
  if (!sunOcclusionAdded) { addSunOcclusion((p) => cloudShadow(p)); sunOcclusionAdded = true; }
  const sunShadow = new SunShadowNode(sunLight, { cascades: 1, maxFar: SHADOW_NEAR_FAR, mode: 'practical', lightMargin: 400 });
  sunShadow.fade = true;
  sunShadow.mapSizes = [ISLAND_Q.shadowMap];
  sunLight.shadow.shadowNode = sunShadow;
  const lightAnchor = new THREE.Group();
  lightAnchor.name = 'island-sun-anchor';
  lightAnchor.add(sunLight, sunLight.target);
  setSunLight(sunLight);

  const tod = new TimeOfDay(sunLight);
  tod.dayMinutes = 30;
  tod.frozen = true;
  tod.setHour(TIME_PRESETS[DEFAULT_PRESET].hour);
  const refNoonIntensity = sunLight.intensity;
  let pendingForce = true;

  const weather = new Weather(hf);
  weather.set('clear');
  weather.prime = 3;
  scene.add(weather.group);

  const sky = new Sky(renderer, scene);
  // (the scene background is re-set in main: the island sky above the waterline, water below it)

  // ---- the island group: rotated 180 about y and moved east
  const group = new THREE.Group();
  group.name = 'project-island';
  group.position.set(ISLAND_PLACEMENT.x, 0, ISLAND_PLACEMENT.z);
  group.rotation.y = Math.PI;

  onStatus('Raising the far island');
  const terrainM = createTerrainMaterial(hf);
  const terrain = new Terrain(hf, terrainM.material);
  group.add(terrain.mesh);

  const spray = new Spray(hf);
  group.add(spray.sprite);

  const river = new River(hf);
  group.add(river.group);

  const village = new Village(hf, colliders);
  village.build();
  group.add(village.group);

  const lighthouse = new Lighthouse(hf, colliders);
  group.add(lighthouse.group);

  const birds = new Birds();
  group.add(birds.mesh);

  // ---- rainforest
  onStatus('Growing the far island');
  setPlantSkyMaps(hf.mask0Tex, hf.heightTex, HALF_WORLD, WORLD_SIZE);
  const veg = new Vegetation(hf, colliders);
  veg.build();
  veg.reach = 1;
  group.add(veg.group);
  group.add(buildCanopy(hf, renderer));

  // ---- cliff faces, sea stacks and the gorge of the falls
  const kit = new RockKit(rockPlan, colliders);
  group.add(kit.group);

  scene.add(group);

  // ---- stream the plant assets, rock kit, terrain layers, foliage textures and boulders
  onStatus('Dressing the far island');
  const plantsReady = veg.buildGlb().catch((e) => console.warn('[island] plants', e));
  const kitReady = kit.load().catch((e) => console.warn('[island] rock kit', e));
  const rocksReady = (async () => {
    const set = await loadVariants('assets/rocks/boulders.glb');
    const mats = new Map();
    const model = (name, big) => {
      const v = set.get(name);
      const near = v?.lods[0]?.[0], far = (v?.lods[1] ?? v?.lods[0])?.[0];
      if (!v || !near || !far) return null;
      let mat = mats.get(near.src);
      if (!mat) mats.set(near.src, (mat = rockMaterial(near.src)));
      for (const g of [near.geometry, far.geometry]) g.computeBoundingSphere();
      return { geometry: near.geometry, far: far.geometry, material: mat, radius: Math.max(0.3, v.radius), big, sink: 0.4 };
    };
    const out = [model('basalt_a', false), model('basalt_b', false), model('basalt_c', true), model('basalt_d', true)].filter((m) => !!m);
    veg.addRocks(out);
  })().catch((e) => console.warn('[island] rocks', e));
  const layersReady = terrainM.loadLayers().catch((e) => console.warn('[island] terrain layers', e));
  const foliageReady = veg.loadTextures().catch((e) => console.warn('[island] foliage textures', e));
  await Promise.all([plantsReady, kitReady, rocksReady, layersReady, foliageReady]);
  await veg.addLedges(kit.ledges).catch((e) => console.warn('[island] ledge plants', e));

  // ---- light scoping and environment maps
  // Every island material sees only the island's key light (as in the island project); the environment sky is
  // assigned per island material (scene.environment stays null so coral-reef's tuned lighting is untouched).
  const islandLights = lights([sunLight]);
  const materials = [];
  const collectMaterials = () => {
    materials.length = 0;
    const seen = new Set();
    group.traverse((o) => {
      const mats = o.material;
      if (!mats) return;
      for (const m of Array.isArray(mats) ? mats : [mats]) {
        if (!m || seen.has(m)) continue;
        seen.add(m);
        materials.push(m);
        if (m.lightsNode !== undefined && !m.isSpriteNodeMaterial && !(m instanceof THREE.MeshBasicNodeMaterial)) {
          m.lightsNode = islandLights;
        }
      }
    });
  };
  collectMaterials();

  const localCam = createLocalCamera();
  // ---- far LOD: the island's own lodScale is baked at build time, so the distance tier scales its LOD distances at
  // runtime. The distance is to the nearest coastline (the island's centre is ~1150 m from the reef, so distance to
  // the centre would pin every view to the lowest tier, even standing on the island).
  const baseLod = ISLAND_Q.lodScale;
  const coastPts = COAST.map((c) => c.p);
  const coastDistance = (lx, lz) => {
    let best = Infinity;
    for (let i = 0; i < coastPts.length; i++) {
      const a = coastPts[i], b = coastPts[(i + 1) % coastPts.length];
      const vx = b[0] - a[0], vz = b[1] - a[1];
      const wx = lx - a[0], wz = lz - a[1];
      const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / Math.max(vx * vx + vz * vz, 1e-6)));
      const dx = wx - vx * t, dz = wz - vz * t;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  };
  let lodTier = 0; // 0 < 150 m (full), 1 150-400 m (0.6), 2 > 400 m (0.4)
  let lodBiasNow = 1;
  let lastCoastDist = 0;
  let onIslandLand = false;
  let lastShadowProj = '';
  const applyRiverLod = () => {
    const fx = localCam.position.x, fz = localCam.position.z;
    river.setFxDistance(localCam.position.distanceTo(river.fallsCenter));
    const u = (fx - LAKE.p[0]) / LAKE.rx, v = (fz - LAKE.p[1]) / LAKE.rz;
    const lakeD = Math.max(0, (Math.hypot(u, v) - 1) * Math.min(LAKE.rx, LAKE.rz));
    const fallsD = Math.hypot(fx - river.fallsCenter.x, fz - river.fallsCenter.z);
    river.setViewDistance(Math.min(lakeD, fallsD));
  };
  const applyLod = () => {
    const lx = localCam.position.x, lz = localCam.position.z;
    // On the island itself always keep full detail: there the distance to the coast grows as you walk inland, and
    // shrinking LOD distances there made ground plants / trees pop in right in front of the camera.
    onIslandLand = hf.height(lx, lz) > 0.1;
    const d = onIslandLand ? 0 : coastDistance(lx, lz);
    lastCoastDist = d;
    // +-5 m hysteresis at each boundary so swimming along it does not flip every frame
    if (lodTier === 0) { if (d > 155) lodTier = d > 405 ? 2 : 1; }
    else if (lodTier === 1) { if (d > 405) lodTier = 2; else if (d < 145) lodTier = 0; }
    else if (d < 395) lodTier = d < 145 ? 0 : 1;
    const target = lodTier === 0 ? 1 : lodTier === 1 ? 0.6 : 0.4;
    lodBiasNow = Math.min(1, target / Math.max(baseLod, 1e-3));
    veg.lodBias = lodBiasNow;
    if (onIslandLand) {
      // on the island keep every near/mid LOD switch as is; only pull in the farthest tree/terrain detail
      // (trees > 480 m, palms > 900 m, terrain beyond ~96 m), which is hidden by the canopy shell and haze anyway
      veg.farScale = 0.6;
      terrain.setLodScale(0.6, 96);
    } else {
      veg.farScale = 1;
      terrain.setLodScale(lodBiasNow, 0);
    }
  };
  const envMaterials = [];
  let lastEnvTex = null;
  let wasUnderwater = false;
  const assignEnv = (tex, exposure) => {
    const scale = exposure * ENV_GAIN;
    for (const m of materials) {
      if (m.userData?.envManaged) continue;
      const lit = m.isMeshStandardNodeMaterial || m.isMeshPhysicalNodeMaterial || m.isMeshStandardMaterial;
      if (!lit) continue;
      m.envMap = tex;
      m.envMapIntensity = (m.userData?.envWeight ?? 1) * scale;
      m.needsUpdate = true;
      if (!envMaterials.includes(m)) envMaterials.push(m);
    }
    river.setEnvironment(tex, scale);
  };

  // ---- first light: LUTs, cloud map, environment, baked terrain shadow, streaming lists
  terrain.update(localCam, ISLAND_Q.shadowFar);
  updateLocalCamera(localCam, camera);
  applyLod();
  applyRiverLod();
  sky.update(0, scene, true);
  scene.environment = null;
  const initialExposure = tod.exposure;
  if (sky.envRT) {
    lastEnvTex = sky.envRT.texture;
    assignEnv(lastEnvTex, initialExposure);
  }
  terrain.update(localCam, ISLAND_Q.shadowFar);
  veg.update(localCam, 60, true);
  kit.update(localCam);
  river.update(0);
  village.update(0, zeroProbe, tod.night);
  lighthouse.update(0, tod.night);
  birds.update(0, tod.night, localCam.position);
  spray.update(0, camera);

  // ---- coral-reef's own environment follows the island's time of day and weather
  const keyDir = new THREE.Vector3(0, 1, 0);
  const tintCol = new THREE.Color(1, 1, 1);
  const dayVec = new THREE.Vector3(1, 1, 1);
  const baseAirHaze = new THREE.Color(0.5, 0.68, 0.86);
  const baseAirSky = new THREE.Color('#b9d4f5');
  const baseAirGround = new THREE.Color('#b9ab87');
  const baseUnderSky = new THREE.Color('#b4dcf2');
  const baseUnderGround = new THREE.Color('#d9c4a0');
  const white = new THREE.Color(1, 1, 1);
  const fillTint = new THREE.Color(1, 1, 1);
  const env = {
    dir: keyDir,
    dirWater: optics.sunDirWater.value,
    underSky: new THREE.Color(),
    airSky: new THREE.Color(),
    underGround: new THREE.Color(),
    airGround: new THREE.Color(),
    fillIntensity: 1.35,
    airFillIntensity: 1.1,
  };

  const applyCoralTime = (sunRatio, moonUp) => {
    const sunY = tod.sun.y;
    const overcast = atmo.overcast.value;
    const day = THREE.MathUtils.smoothstep(sunY, -0.12, 0.28) * (1 - 0.55 * overcast);
    const ambient = Math.max(day, 0.05 * moonUp + 0.02);
    // hue of the key light (warm low sun, blue night)
    tintCol.copy(tod.light.color);
    const lum = Math.max(1e-4, tintCol.r * 0.2126 + tintCol.g * 0.7152 + tintCol.b * 0.0722);
    tintCol.multiplyScalar(1 / lum);
    fillTint.copy(tintCol).lerp(white, 0.55);

    // the sea: colour and daylight factor. Keep the water-body multiplier close to neutral: the low sun's
    // normalized tint is extremely orange (dawn/dusk ~ [2.1,0.76,0.13]), and multiplying turquoise lagoon
    // water by it turned the shallow reef saturated green. Warmth stays in reflections/sunlight instead.
    dayVec.set(
      1 + (tintCol.r - 1) * 0.18,
      1 + (tintCol.g - 1) * 0.18,
      1 + (tintCol.b - 1) * 0.18
    ).multiplyScalar(ambient);
    optics.waterDay.value.copy(dayVec);
    optics.waterLagoon.value.copy(WATER_BASE.lagoon).multiplyScalar(ambient);
    optics.waterOpen.value.copy(WATER_BASE.open).multiplyScalar(ambient);
    optics.waterUp.value.copy(WATER_BASE.up).multiplyScalar(ambient);
    optics.waterDown.value.copy(WATER_BASE.down).multiplyScalar(ambient);
    optics.airHaze.value.copy(baseAirHaze).multiply(fillTint).multiplyScalar(ambient);

    // the key light seen by the reef and its water
    const sunUp = tod.sun.y > -0.035;
    keyDir.copy(sunUp ? tod.sun : tod.moon).normalize();
    setSunDirection(keyDir);
    const keyScale = Math.max(sunRatio, 0.05 * moonUp);
    optics.sunLight.value.copy(SUN_BASE.light).multiply(tintCol).multiplyScalar(keyScale);
    optics.sunDisc.value.copy(SUN_BASE.disc).multiply(tintCol).multiplyScalar(keyScale);
    optics.causticStrength.value = Math.min(1, sunRatio);

    // the fill: sky light on the reef, softened toward the hour's hue and dimmed by night and overcast
    env.airSky.copy(baseAirSky).multiply(fillTint);
    env.airGround.copy(baseAirGround).multiply(fillTint);
    env.underSky.copy(baseUnderSky).multiply(fillTint);
    env.underGround.copy(baseUnderGround).multiply(fillTint);
    env.fillIntensity = 1.35 * ambient;
    env.airFillIntensity = 1.1 * ambient;

    // the island's own finishing grade
    if (post) {
      post.saturation.value = grade.saturation.value;
      post.contrast.value = grade.contrast.value;
      post.lift.value.copy(grade.lift.value);
    }
  };

  // initial frame so the reef starts in daylight even before the first tick
  applyCoralTime(1, THREE.MathUtils.smoothstep(tod.moon.y, -0.02, 0.15));
  if (post) {
    post.saturation.value = grade.saturation.value;
    post.contrast.value = grade.contrast.value;
    post.lift.value.copy(grade.lift.value);
  }

  const setHour = (hour) => {
    tod.setHour(hour);
    pendingForce = true;
  };
  const setWeather = (kind) => {
    weather.set(kind);
    tod.overcast = weather.cover * 0.9;
    if (post) post.flash.value = 0;
    pendingForce = true;
  };

  function update(dt, time, cam) {
    atmo.time.value = time;
    atmo.camHeight.value = Math.max(1, cam.position.y);
    terrainU.time.value = time;
    wetness.time.value = time;
    oceanU.time.value = time;
    // the island's surf (the sea surface, the wet sand and the spray all read these)
    surfU.time.value = time;
    surfU.storm.value = oceanU.storm.value;

    weather.update(dt);
    // lightning: the island's exposure surge (grade.exposure * (1 + flash * 2.5)) is applied as a flash multiplier
    // in coral-reef's post (before tone mapping and bloom), so the whole frame and the sky flash together
    if (post) post.flash.value = weather.flash * 2.5;
    // rain streaks and splashes are above the surface: hide them while the eye is under water
    const surfaceY = waveHeight(cam.position.x, cam.position.z, time);
    const aboveSurface = cam.position.y > surfaceY + 0.02;
    weather.group.visible = (weather.rain > 0.004 || weather.prime > 0 || weather.flash > 0.01) && aboveSurface;
    tod.overcast = weather.cover * 0.9;
    tod.update(dt);

    // keep the off-scene key light's world matrices current for the island's materials
    sunLight.position.copy(tod.light.position);
    sunLight.target.position.copy(tod.light.target.position);
    sunLight.updateMatrixWorld(true);
    sunLight.target.updateMatrixWorld(true);
    // CSM splits the camera frustum with its projection; refresh when the lens/resize changes
    const projKey = `${cam.fov}|${cam.aspect}|${cam.near}|${cam.far}`;
    if (sunShadow.camera && projKey !== lastShadowProj) {
      lastShadowProj = projKey;
      sunShadow.updateFrustums();
    }

    const physI = sunLight.intensity;
    const sunRatio = THREE.MathUtils.clamp(physI / refNoonIntensity, 0, 1.25);
    const moonUp = THREE.MathUtils.smoothstep(tod.moon.y, -0.02, 0.15);
    const exposure = tod.exposure;
    // island materials are calibrated for the island's post exposure; pre-scale the key and the sky light by it
    const islandK = exposure * ISLAND_GAIN;
    sunLight.intensity = physI * islandK;
    const sunCol = tintCol.copy(sunLight.color).multiplyScalar(sunLight.intensity);
    glbU.sunColor.value.copy(sunCol);
    vegU.sunColor.value.copy(sunCol);
    sprayU.sun.value.copy(sunCol);

    const wdir = wetness.windDir.value;
    sky.setDrift(wdir.x, wdir.y, time, tod.hour);

    applyCoralTime(sunRatio, moonUp);

    // The island is a surface world: hidden while the camera is under water (like coral-reef's own island).
    // The climate bridge above (time uniforms, weather, sun, optics, grade) must keep running under water,
    // because it drives the reef's water colours, waves, sky and lightning; the island's own rendering work
    // (sky LUTs/PMREM/terrain shadow, CDLOD and instance streaming, village/birds/spray animation) does not.
    const underwater = cam.position.y <= -1.6;
    const surfaced = wasUnderwater && !underwater;
    wasUnderwater = underwater;
    group.visible = !underwater;
    if (underwater && !pendingForce) return;

    const force = pendingForce || surfaced;
    pendingForce = false;
    sky.update(dt, scene, force);
    scene.environment = null;
    const envTex = sky.envRT ? sky.envRT.texture : null;
    if (envTex && envTex !== lastEnvTex) {
      lastEnvTex = envTex;
      assignEnv(envTex, exposure);
    }
    const envScale = exposure * ENV_GAIN;
    for (const m of envMaterials) m.envMapIntensity = (m.userData?.envWeight ?? 1) * envScale;
    river.setEnvironmentScale(envScale);
    // a time/weather change made under water still refreshes the sky, without streaming the hidden island
    if (underwater) return;

    updateLocalCamera(localCam, cam);
    applyLod();
    applyRiverLod();
    terrain.update(localCam, ISLAND_Q.shadowFar);
    veg.update(localCam, 60);
    kit.update(localCam);
    river.update(time);
    village.update(time, zeroProbe, tod.night);
    lighthouse.update(dt, tod.night);
    birds.update(time, tod.night, localCam.position);
    spray.update(dt, cam);
  }

  return {
    group,
    update,
    setHour,
    setWeather,
    env,
    tod,
    weather,
    sky,
    hf,
    terrain,
    veg,
    village,
    lighthouse,
    birds,
    river,
    spray,
    kit,
    materials,
    sunShadow,
    state: () => ({
      hour: tod.hour,
      night: tod.night,
      exposure: tod.exposure,
      weather: weather.state(),
      overcast: atmo.overcast.value,
      sunY: tod.sun.y,
      sunDir: tod.sun.toArray(),
      sunLight: sunLight.intensity,
      waterDay: optics.waterDay.value.toArray().map((v) => +v.toFixed(3)),
      airHaze: optics.airHaze.value.toArray().map((v) => +v.toFixed(3)),
      caustics: optics.causticStrength.value,
      fill: env.fillIntensity,
      storm: +Number(oceanU.storm.value || 0).toFixed(3),
      oceanRain: +Number(oceanU.rain.value || 0).toFixed(3),
      surfTime: +Number(surfU.time.value || 0).toFixed(3),
      flash: +weather.flash.toFixed(3),
      sunShadowCascades: sunShadow.cascades,
      shadowNearFar: SHADOW_NEAR_FAR,
      lodTier,
      lodBias: +lodBiasNow.toFixed(3),
      coastDist: +lastCoastDist.toFixed(1),
      onIslandLand,
      postFlash: +(post?.flash?.value ?? 0).toFixed(3),
      rainGroupVisible: weather.group.visible,
    }),
  };
}
