// Where the ported island sits in the reef's world, and the disc of sea whose surface it owns.
// The island is rotated 180° about y and moved to ISLAND_PLACEMENT, so world (x, z) is island-local (x0 - x, z0 - z).
export const ISLAND_WORLD = { x: 1121.213, z: -281.213 };
/** hard ownership radius of the ported island: land (max radius ~921 m) + its shallow water; outside is coral reef */
export const ISLAND_WATER_RADIUS = 950;
/** water depth (m) where the island's shallow band ends; deeper water is drawn by the reef's own surface */
export const ISLAND_SHALLOW_DEPTH = 14;
/** innermost ring of the island surface: inland rings are only there to be discarded over dry land */
export const ISLAND_WATER_INNER = 470;

/** coral reef reefMap bounds (shared by surface.js and the island Ocean mask) */
export const REEF_MAP_X0 = -260;
export const REEF_MAP_Z0 = -360;
export const REEF_MAP_SIZE = 600;
/** reefMap depth (m) where the coral reef shallow water ends and the island Ocean deep water begins */
export const REEF_DEEP_CUT = 19;
