import type { HallLayout } from './seat-layout';

/** How close the camera may come to a wall, and to the floor under it (metres). */
const WALL_GAP = 0.6;
const FLOOR_GAP = 1.3;
/** Widest turn either way, and the tilt range, when nothing is in the way (radians). */
const MAX_TURN = 1.1;
const MIN_TILT = 0.2;
const MAX_TILT = 1.35;

type Room = Pick<HallLayout, 'halfWidth' | 'backZ' | 'rows'>;
export interface Orbit { distance: number; azimuth: number; polar: number }

/** Height of the stepped floor under depth `z`. */
function floorAt(room: Room, z: number) {
  let y = 0;
  for (const row of room.rows) if (row.z - 0.6 <= z) y = Math.max(y, row.floorY);
  return y;
}

/**
 * How far the camera may turn and tilt at its current distance without leaving
 * the hall.
 *
 * - It never passes a side wall.
 * - `openTilt` is the tilt of the fitted view, which looks in over the open
 *   back of the hall. Any tilt up to that is fine at any distance. Lower than
 *   that, the camera must be in front of the back wall and above the floor.
 *
 * Both limits close in gradually with distance, so zooming out from a low angle
 * slides the camera up the back wall to the fitted view instead of stopping.
 */
export function orbitLimits(room: Room, target: { x: number; y: number; z: number }, openTilt: number, orbit: Orbit) {
  const { distance } = orbit;
  const turnAt = (polar: number) => {
    const reach = Math.max(0.001, distance * Math.sin(polar));
    const turn = (space: number) => Math.min(MAX_TURN, Math.asin(Math.min(1, Math.max(0, space) / reach)));
    return {
      minAzimuth: -turn(room.halfWidth - WALL_GAP + target.x),
      maxAzimuth: turn(room.halfWidth - WALL_GAP - target.x),
    };
  };
  const clears = (polar: number) => {
    const { minAzimuth, maxAzimuth } = turnAt(polar);
    const azimuth = Math.min(maxAzimuth, Math.max(minAzimuth, orbit.azimuth));
    const z = target.z + distance * Math.sin(polar) * Math.cos(azimuth);
    const y = target.y + distance * Math.cos(polar);
    return z <= room.backZ - WALL_GAP && y >= floorAt(room, z) + FLOOR_GAP;
  };
  let maxPolar = MAX_TILT;
  while (maxPolar > openTilt && !clears(maxPolar)) maxPolar -= 0.01;
  maxPolar = Math.max(openTilt, maxPolar);
  const polar = Math.min(maxPolar, Math.max(MIN_TILT, orbit.polar));
  return { ...turnAt(polar), minPolar: MIN_TILT, maxPolar };
}
