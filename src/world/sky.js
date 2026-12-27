// The sky is the island project's physically based atmosphere (Rayleigh + Mie + ozone, clouds, sun, moon, stars):
// coral-reef carries the island's time of day (dawn/day/dusk/night) and weather, so the sky above the waterline and
// the sky seen through the surface from below are the same model the island itself uses.
import * as THREE from 'three/webgpu';
import {
  Fn, float, uniform, vec3, vec4, positionWorldDirection, cameraPosition, select, smoothstep, normalize, max, dot, mix,
} from 'three/tsl';
import { uniforms, waterColor } from '../render/optics.js';
import { waveHeightNode } from './waves.js';
import { atmo, skyRadiance } from '../island/sky/Atmosphere.ts';
import { skyColorNode } from '../island/sky/Sky.ts';

/** calibration of the physically based sky against the old painted noon sky */
export const skyScale = uniform(1);

/** sky radiance along a direction, for water reflections and the Snell window (cheap: no cloud march) */
export const skyColor = Fn(([dirIn]) => {
  const dir = normalize(dirIn);
  const above = vec3(dir.x, max(dir.y, 0.0), dir.z).normalize();
  const col = skyRadiance(above).toVar();
  const lumRef = dot(skyRadiance(normalize(vec3(dir.x, 0.27, dir.z))), vec3(0.2126, 0.7152, 0.0722));
  const cie = float(1).add(above.y.mul(2)).div(3).mul(smoothstep(0.0, 0.25, above.y).mul(0.35).add(0.65));
  col.assign(mix(col, vec3(0.95, 0.97, 1.0).mul(lumRef.mul(2.0).mul(cie).mul(atmo.deck)), atmo.overcast));
  col.addAssign(vec3(0.0013, 0.0024, 0.0058).mul(atmo.night));
  return col.mul(skyScale);
});

/** Behind everything: the island sky above the waterline, endless water below it, split per pixel at the lens. */
export const backgroundNode = Fn(() => {
  const dir = positionWorldDirection;
  const near = cameraPosition.add(dir.mul(0.22));
  const below = near.y.lessThan(waveHeightNode(near.xz, uniforms.time));
  const sky = skyColorNode(true).rgb.mul(skyScale);
  return vec4(select(below, waterColor(dir).mul(vec3(uniforms.waterDay)), sky), 1);
})();

export const SKY_FALLBACK = new THREE.Color('#9cc4ee');
