/**
 * Where every seat sits in the 3D cinema.
 *
 * The API only knows section / row / seat number, so the 3D position is derived
 * here, deterministically, from those labels. This file has no Three.js import:
 * it is plain geometry, unit-tested with Node (seat-layout.test.ts).
 *
 * Coordinate system (metres): y is up, the screen is the plane z = 0 facing +z,
 * the audience sits at positive z and looks towards -z.
 *
 * Hall shape: a modern stadium-seating cinema, built from published guidance.
 *   - Seats 0.58 m apart, rows 1.1 m apart, aisles 1.2 m
 *     (EDCF best-practice guide; seating vendors: 0.55-0.60 m, 1.0-1.2 m).
 *   - Screen in 2.39:1 "scope" format, sized so the back row still sees it at
 *     30°+ wide (SMPTE EG-18 minimum; THX aims for 36°).
 *   - Row heights are not guessed: each row is raised just enough that its
 *     eyes see the bottom of the screen 120 mm over the eyes of the row in
 *     front (the "C-value"; 120 mm counts as excellent). That is the standard
 *     sightline method architects use, and it produces the curved stadium rake.
 *   - Sections are blocks of seats. The first three sections (A, B, C: the
 *     dearest) form the raised back zone with A in the middle; the rest form
 *     the lower front zone, split by a centre aisle; a cross aisle separates
 *     the zones. Seats in the middle-back are the best in a cinema, so the
 *     price order matches the view.
 */

export interface SeatLabel {
  id: string;
  section: string;
  row: string;
  number: number;
  category?: 'classic' | 'prime' | 'premium' | 'recliner' | 'wheelchair' | 'companion';
}

export interface SeatPlacement {
  id: string;
  /** Floor point under the seat centre. */
  position: [number, number, number];
  /** Rows are straight and face the screen, so this is 0 for every seat. */
  rotationY: number;
  /** A seated person's eyes: the camera position for "view from seat". */
  eye: [number, number, number];
  /** Index of the physical row, counted from the screen (0 = front row). */
  hallRow: number;
}

export interface HallRow {
  z: number;
  floorY: number;
  zone: number;
}

export interface Zone {
  /** Sections in this zone, in placement order (centre first when there are three). */
  sections: string[];
  firstRow: number;
  rowCount: number;
  /** x centres of the walkways next to and between the seat blocks. */
  aisles: number[];
}

export interface HallLayout {
  seats: Map<string, SeatPlacement>;
  rows: HallRow[];
  zones: Zone[];
  /** Inner half-width (wall to centre). */
  halfWidth: number;
  /** z of the back wall. */
  backZ: number;
  ceilingY: number;
  screen: { width: number; height: number; bottom: number; z: number };
}

/** Sizes in metres; sources in the header comment. */
export const HALL = {
  seatPitch: 0.58,
  rowPitch: 1.1,
  aisle: 1.2,
  sideAisle: 1.3,
  crossAisle: 1.6,
  /** Seated eye height above the floor. */
  eyeHeight: 1.15,
  /** Sightline clearance over the row in front (C-value). */
  cValue: 0.12,
  screenAspect: 2.39,
  screenBottom: 1.0,
  /** Screen width leaves this much masking/wall on each side. */
  screenMargin: 1.1,
  /** Widest horizontal angle the front row should have to take in. */
  frontRowMaxAngleDeg: 70,
  sectionsPerZone: 3,
} as const;

const byLabel = (a: string, b: string) =>
  a.length - b.length || a.localeCompare(b, 'en', { numeric: true });

/** Distance from the screen needed to see a `width`-wide screen at `angleDeg`. */
const distanceForAngle = (width: number, angleDeg: number) =>
  width / (2 * Math.tan((angleDeg * Math.PI) / 360));

export function computeHallLayout(seats: readonly SeatLabel[]): HallLayout {
  const sections = [...new Set(seats.map((s) => s.section))].sort(byLabel);
  const seatsOf = (section: string) => seats.filter((s) => s.section === section);
  const rowsOf = (section: string) => [...new Set(seatsOf(section).map((s) => s.row))].sort(byLabel);
  const pitchOf = (section: string) => seatsOf(section).some((seat) => seat.category === 'recliner') ? 0.8 : HALL.seatPitch;
  const widthOf = (section: string) => {
    const counts = new Map<string, number>();
    for (const s of seatsOf(section)) counts.set(s.row, (counts.get(s.row) ?? 0) + 1);
    return Math.max(1, ...counts.values()) * pitchOf(section);
  };

  // Zones listed back to front: the first sections get the back (best) zone.
  const zoneSections: string[][] = [];
  for (let i = 0; i < sections.length; i += HALL.sectionsPerZone)
    zoneSections.push(sections.slice(i, i + HALL.sectionsPerZone));
  zoneSections.reverse(); // now front to back

  /** Left edge x of every section block, per zone. */
  const blockLeft = new Map<string, number>();
  let widest = 0;
  const zoneAisles: number[][] = [];
  for (const group of zoneSections) {
    const aisles: number[] = [];
    if (group.length === 1) {
      blockLeft.set(group[0]!, -widthOf(group[0]!) / 2);
    } else if (group.length === 2) {
      // Two blocks either side of a centre aisle.
      blockLeft.set(group[0]!, -HALL.aisle / 2 - widthOf(group[0]!));
      blockLeft.set(group[1]!, HALL.aisle / 2);
      aisles.push(0);
    } else {
      // Centre block first, then left, then right.
      const [centre, left, right] = group as [string, string, string];
      const half = widthOf(centre) / 2;
      blockLeft.set(centre, -half);
      blockLeft.set(left, -half - HALL.aisle - widthOf(left));
      blockLeft.set(right, half + HALL.aisle);
      aisles.push(-half - HALL.aisle / 2, half + HALL.aisle / 2);
    }
    let left = Infinity;
    let right = -Infinity;
    for (const s of group) {
      left = Math.min(left, blockLeft.get(s)!);
      right = Math.max(right, blockLeft.get(s)! + widthOf(s));
    }
    widest = Math.max(widest, -left, right);
    zoneAisles.push(aisles);
  }
  const halfWidth = widest + HALL.sideAisle;
  for (const aisles of zoneAisles) aisles.push(-halfWidth + HALL.sideAisle / 2, halfWidth - HALL.sideAisle / 2);

  // Screen fills the front wall; the front row sits far enough back to take it in.
  const screenWidth = 2 * (halfWidth - HALL.screenMargin);
  const screenHeight = screenWidth / HALL.screenAspect;
  const firstRowZ = distanceForAngle(screenWidth, HALL.frontRowMaxAngleDeg);

  // Physical rows, front to back, with sightline-derived heights.
  const rows: HallRow[] = [];
  const zones: Zone[] = [];
  let z = firstRowZ;
  zoneSections.forEach((group, zoneIndex) => {
    const rowCount = Math.max(...group.map((s) => rowsOf(s).length));
    zones.push({ sections: group, firstRow: rows.length, rowCount, aisles: zoneAisles[zoneIndex]! });
    for (let r = 0; r < rowCount; r++) {
      if (rows.length === 0) {
        rows.push({ z, floorY: 0, zone: zoneIndex });
      } else {
        const prev = rows[rows.length - 1]!;
        const prevEye = prev.floorY + HALL.eyeHeight;
        // Raise this row so the line from its eyes to the screen's bottom edge
        // passes C-value above the eyes in front: E = S + (E' + C - S) · D / D'.
        const eye = HALL.screenBottom + ((prevEye + HALL.cValue - HALL.screenBottom) * z) / prev.z;
        rows.push({ z, floorY: Math.max(prev.floorY, eye - HALL.eyeHeight), zone: zoneIndex });
      }
      const hasRecliner = group.some((section) => {
        const labels = rowsOf(section);
        return seatsOf(section).some((seat) => seat.category === 'recliner' && (seat.row === labels[r] || seat.row === labels[r + 1]));
      });
      z += hasRecliner ? 1.65 : HALL.rowPitch;
    }
    z += HALL.crossAisle;
  });

  const placements = new Map<string, SeatPlacement>();
  zones.forEach((zone) => {
    for (const section of zone.sections) {
      rowsOf(section).forEach((rowLabel, rank) => {
        const hallRow = zone.firstRow + rank;
        const row = rows[hallRow]!;
        const inRow = seatsOf(section)
          .filter((s) => s.row === rowLabel)
          .sort((a, b) => a.number - b.number);
        inRow.forEach((seat, i) => {
          // Seats placed by rank (not number) so gaps in numbering never overlap.
          const x = blockLeft.get(section)! + (i + 0.5) * pitchOf(section);
          placements.set(seat.id, {
            id: seat.id,
            position: [x, row.floorY, row.z],
            rotationY: 0,
            // Eyes sit a little behind the cushion centre, towards the backrest.
            eye: [x, row.floorY + HALL.eyeHeight, row.z + 0.08],
            hallRow,
          });
        });
      });
    }
  });

  const last = rows[rows.length - 1] ?? { z: firstRowZ, floorY: 0 };
  const backZ = last.z + HALL.rowPitch / 2 + 1.4;
  const ceilingY = Math.max(HALL.screenBottom + screenHeight + 1.6, last.floorY + HALL.eyeHeight + 2.6);

  return {
    seats: placements,
    rows,
    zones,
    halfWidth,
    backZ,
    ceilingY,
    screen: { width: screenWidth, height: screenHeight, bottom: HALL.screenBottom, z: 0 },
  };
}

/** Horizontal angle the screen fills, seen from a distance (degrees). */
export function viewingAngleDeg(layout: HallLayout, distance: number): number {
  return (2 * Math.atan(layout.screen.width / 2 / distance) * 180) / Math.PI;
}

/** Unit vector a seat faces, derived from its rotation (towards the screen). */
export function facing(rotationY: number): [number, number] {
  return [-Math.sin(rotationY), -Math.cos(rotationY)];
}
