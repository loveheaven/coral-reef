/**
 * The scene depth as seen by transparent surfaces (water): the shared viewport depth copy coral-reef's scene pass
 * uses (the island project forced a float depth for its own reversed-depth pass, which coral-reef's depth24plus
 * pass does not match).
 */
import * as THREE from 'three/webgpu';
import { viewportDepthTexture, perspectiveDepthToViewZ, cameraNear, cameraFar, type N } from './tsl';

void THREE;

/** linear view distance (m, positive) of the opaque scene at a screen uv */
export const sceneViewDepth = (uv: N) => perspectiveDepthToViewZ(viewportDepthTexture(uv).x, cameraNear, cameraFar).negate();
