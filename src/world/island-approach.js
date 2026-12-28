// Where the ported island sits in the reef's world, and the disc of sea whose surface it owns.
// The island is rotated 180° about y and moved to ISLAND_PLACEMENT, so world (x, z) is island-local (x0 - x, z0 - z).
export const ISLAND_WORLD = { x: 1100, z: -250 };
/** the reef's own surface gives up this disc around the island to the island's surf (island-water.js) */
export const ISLAND_WATER_RADIUS = 950;
/** innermost ring of the island surface: inland rings are only there to be discarded over dry land */
export const ISLAND_WATER_INNER = 470;
