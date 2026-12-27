/**
 * The island project's ocean mesh is replaced by coral-reef's own sea surface; only the weather-driven uniforms are
 * shared with Weather.ts (rain roughness, storm state).
 */
import * as THREE from 'three/webgpu';
import { uniform } from '../core/tsl';

export const oceanU = {
  time: uniform(0),
  rain: uniform(0),
  foamBoost: uniform(0),
  /** 0..1 how rough the sea is (rain squalls raise it) */
  storm: uniform(0),
  debug: uniform(0),
};
