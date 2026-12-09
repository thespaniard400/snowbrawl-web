/**
 * Town and arena geometry constants in meters (Three.js Y-up).
 * Mirrors Source/Snowbrawl/TownLayout.h and harness/ue_python/town_blockout.py.
 *
 * Mapping from Unreal (Z-up, cm) -> Three.js (Y-up, m):
 *   x = ueX / 100
 *   y = ueZ / 100
 *   z = ueY / 100
 */
export const TOWN = {
  F0: 11.52, // street-grid anchor
  F: 12.32, // snow field half-extent (128 * 0.1925 / 2)
  CURB_OUT: 12.82, // F + 0.50 stone field curb
  STREET_IN: 15.32, // F0 + 3.80
  SIDEWALK_OUT: 15.32,
  STREET_OUT: 20.72, // F0 + 9.20
  FRONT: 23.22, // F0 + 11.70 building fronts
  STREET_C: 18.02, // (STREET_IN + STREET_OUT) / 2
  HALF_STREET: 2.7, // (STREET_OUT - STREET_IN) / 2
  LANE_OFFSET: 1.35, // lane center from street centerline
  WALK_OFFSET: 3.95, // sidewalk walking line from street centerline
  SIDEWALK_TOP: 0.1,
  ROAD_TOP: 0.02,
  DEPTH: 7.0,
  SIDE_DEPTH: 6.0,
  EXT: 90.0,
  LIMIT: 62.0,
  NORTH_CORNER_X: (23.22 + 62.0) / 2, // 42.61
  BANDS: [
    [-90.0, -20.72],
    [-15.32, 15.32],
    [20.72, 90.0],
  ] as const,
} as const;

export const ARENA_CAM = {
  x: 0,
  y: 33.71,
  z: -28.28,
  pitchDeg: -50,
  targetAspect: 1.6, // 16:10 Steam Deck / reference framing
  hFovDeg: 66,
} as const;

export function ueToWorld(ueX: number, ueY: number, ueZ: number): [number, number, number] {
  return [ueX / 100, ueZ / 100, ueY / 100];
}
