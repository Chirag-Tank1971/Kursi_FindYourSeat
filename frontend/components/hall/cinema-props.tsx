'use client';

/**
 * The furniture and life of the 3D cinema: detailed seats, row-letter
 * plaques, velvet curtains, an audience in the taken seats, and dust in the
 * projector beam. Everything is generated in code (no 3D model downloads) and
 * drawn with as few draw calls as possible (merged or instanced meshes).
 */

import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useCinemaTextures, worldUVs } from './cinema-realism';
import { HALL } from './seat-layout';

const merge = (parts: THREE.BufferGeometry[]) => {
  const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))!;
  parts.forEach((g) => g.dispose());
  return merged;
};

/** Small deterministic hash: the same seat always gets the same person. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

/* ---------------------------------------------------------------------- seat */

/**
 * Curve a part around the sitter: the sides come forward (towards -z, the
 * screen) by k * x^2. Normals follow the bend, so the shading stays smooth.
 */
function bend<T extends THREE.BufferGeometry>(geometry: T, k: number): T {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    position.setZ(i, position.getZ(i) - k * x * x);
    // For z' = z - kx^2 the normal is (nx - 2kx*nz, ny, nz), renormalised.
    const n = new THREE.Vector3(normal.getX(i) - 2 * k * x * normal.getZ(i), normal.getY(i), normal.getZ(i)).normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  return geometry;
}

/** A slight dip in the top of the seat cushion, where people sit. */
function dish<T extends THREE.BufferGeometry>(geometry: T, depth: number, halfWidth: number): T {
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) <= 0) continue;
    const t = Math.min(1, Math.abs(position.getX(i)) / halfWidth);
    position.setY(i, position.getY(i) - depth * (1 - t * t));
  }
  return geometry;
}

/**
 * The four seat models, one per price band, each a different real-world kind
 * of cinema chair rather than one chair stretched wider:
 *
 *   classic  (Front / Stalls)  budget chair: thin woven-fabric pads on a
 *                              moulded plastic shell, slim plastic arms
 *   prime    (Standard)        modern chair: dished velvet cushion, curved
 *                              back, separate headrest, metal frame
 *   premium  (Premium)         plush "soft seat": thick cushion, quilted
 *                              channel back, pillow headrest, padded leather arms
 *   recliner (Recliner)        power recliner in leather: stacked back
 *                              pillows, wide upholstered arms with cup holders,
 *                              leg rest raised
 *
 * Each model is two meshes: `upholstery` (the part tinted by seat state and
 * the part you click) and `trim` (everything else, in the model's own
 * material). Seats face -z with their origin on the floor under the centre.
 * UVs are in metres (box-mapped), so fabric and leather grain keep their real
 * size on every part.
 */
export type SeatKind = 'classic' | 'prime' | 'premium' | 'recliner';
export const SEAT_KINDS: SeatKind[] = ['classic', 'prime', 'premium', 'recliner'];

/** Which model a seat category uses (accessible and companion seats: Standard). */
export function seatKind(category: string): SeatKind {
  return category === 'classic' || category === 'premium' || category === 'recliner' ? category : 'prime';
}

/** x of each model's outer side face, where the row-letter plaque is fixed. */
export const SEAT_SIDE_X: Record<SeatKind, number> = { classic: 0.28, prime: 0.295, premium: 0.33, recliner: 0.39 };

export interface SeatModel {
  upholstery: THREE.BufferGeometry;
  trim: THREE.BufferGeometry;
}

const box = (w: number, h: number, d: number, segments: number, radius: number) =>
  new RoundedBoxGeometry(w, h, d, segments, radius);

/** Front / Stalls: the dependable budget chair. */
function makeClassicSeat(): SeatModel {
  const tilt = 0.18;
  const upholstery = merge([
    dish(box(0.46, 0.08, 0.44, 2, 0.032), 0.01, 0.23).translate(0, 0.44, -0.03),
    bend(box(0.45, 0.56, 0.07, 2, 0.03), 0.6).rotateX(tilt).translate(0, 0.79, 0.23),
  ]);
  const side = (x: number) => box(0.04, 0.6, 0.42, 1, 0.012).translate(x, 0.3, 0.02);
  const arm = (x: number) => box(0.055, 0.035, 0.4, 1, 0.015).translate(x, 0.63, -0.02);
  const trim = worldUVs(merge([
    // Moulded shell behind the back pad and the pan under the seat pad.
    bend(box(0.5, 0.66, 0.03, 1, 0.012), 0.6).rotateX(tilt).translate(0, 0.8, 0.285),
    new THREE.BoxGeometry(0.46, 0.03, 0.42).translate(0, 0.385, -0.02),
    side(-0.26),
    side(0.26),
    arm(-0.26),
    arm(0.26),
    new THREE.TorusGeometry(0.038, 0.008, 4, 10).rotateX(Math.PI / 2).translate(0.26, 0.655, -0.2),
  ]));
  return { upholstery: worldUVs(upholstery), trim };
}

/** Standard: the modern multiplex chair. */
function makePrimeSeat(): SeatModel {
  const tilt = 0.16;
  const upholstery = merge([
    dish(box(0.48, 0.13, 0.5, 2, 0.055), 0.018, 0.24).translate(0, 0.45, -0.03),
    bend(box(0.5, 0.46, 0.14, 2, 0.06), 1.1).rotateX(tilt).translate(0, 0.76, 0.24),
    bend(box(0.46, 0.22, 0.13, 2, 0.06), 1.1).rotateX(tilt).translate(0, 1.13, 0.3),
  ]);
  const arm = (x: number) => box(0.07, 0.06, 0.52, 1, 0.025).translate(x, 0.66, 0);
  const standard = (x: number) => new THREE.BoxGeometry(0.05, 0.62, 0.5).translate(x, 0.31, 0.03);
  const foot = (x: number) => new THREE.BoxGeometry(0.09, 0.02, 0.38).translate(x, 0.01, 0.03);
  const trim = merge([
    arm(-0.27),
    arm(0.27),
    standard(-0.27),
    standard(0.27),
    foot(-0.27),
    foot(0.27),
    // Cup holder: a ring on the front of the right armrest and its cup well.
    new THREE.TorusGeometry(0.042, 0.009, 4, 12).rotateX(Math.PI / 2).translate(0.27, 0.69, -0.25),
    new THREE.CylinderGeometry(0.04, 0.034, 0.08, 8, 1, true).translate(0.27, 0.65, -0.25),
    // Hard shell behind the backrest (what the row behind sees).
    bend(new THREE.BoxGeometry(0.5, 0.74, 0.03, 6, 1, 1), 1.1).rotateX(tilt).translate(0, 0.88, 0.335),
  ]);
  return { upholstery: worldUVs(upholstery), trim: worldUVs(trim) };
}

/** Premium: deep, soft, quilted. */
function makePremiumSeat(): SeatModel {
  const tilt = 0.2;
  // Three plump vertical channels, stitched together, curved round the sitter.
  // Tops stay below a seated head (~1.27 m): taller backs would block the
  // screen for the row behind more than the audience does.
  const channels = bend(
    merge([-0.168, 0, 0.168].map((x) => box(0.17, 0.5, 0.15, 2, 0.065).translate(x, 0, 0))),
    0.9,
  );
  const upholstery = merge([
    dish(box(0.52, 0.17, 0.54, 2, 0.07), 0.028, 0.26).translate(0, 0.47, -0.05),
    channels.rotateX(tilt).translate(0, 0.81, 0.26),
    bend(box(0.44, 0.17, 0.15, 2, 0.075), 0.9).rotateX(tilt).translate(0, 1.15, 0.33),
  ]);
  const side = (x: number) => box(0.07, 0.6, 0.62, 1, 0.025).translate(x, 0.3, -0.01);
  const armPad = (x: number) => box(0.11, 0.08, 0.6, 2, 0.035).translate(x, 0.64, -0.02);
  const trim = merge([
    side(-0.295),
    side(0.295),
    armPad(-0.29),
    armPad(0.29),
    // Upholstered shell behind the back, and the base under the cushion.
    bend(box(0.58, 0.82, 0.05, 1, 0.02), 0.9).rotateX(tilt).translate(0, 0.86, 0.37),
    new THREE.BoxGeometry(0.52, 0.36, 0.5).translate(0, 0.2, -0.02),
    new THREE.TorusGeometry(0.044, 0.01, 4, 12).rotateX(Math.PI / 2).translate(0.29, 0.685, -0.24),
  ]);
  return { upholstery: worldUVs(upholstery), trim: worldUVs(trim) };
}

/** Recliner: a leather power recliner, leg rest up. */
function makeReclinerSeat(): SeatModel {
  const tilt = 0.32; // reclined further than the upright chairs
  // Back: lumbar, middle and head pillows stacked, then tilted back as one.
  // The top stays below a seated head (~1.27 m), as on real cinema recliners.
  const back = merge([
    bend(box(0.56, 0.26, 0.2, 2, 0.085), 0.5).translate(0, 0.13, 0),
    bend(box(0.56, 0.22, 0.19, 2, 0.08), 0.5).translate(0, 0.37, 0.01),
    bend(box(0.5, 0.2, 0.19, 2, 0.08), 0.5).translate(0, 0.59, 0.02),
  ]);
  const upholstery = merge([
    dish(box(0.56, 0.19, 0.62, 2, 0.08), 0.02, 0.28).translate(0, 0.47, -0.06),
    back.rotateX(tilt).translate(0, 0.55, 0.24),
    // Leg rest, raised: a padded front panel folds down from the seat edge
    // into the rest, angled slightly down towards the feet (no gap, as on a
    // real recliner).
    box(0.54, 0.16, 0.12, 2, 0.05).translate(0, 0.42, -0.38),
    box(0.54, 0.1, 0.42, 2, 0.045).rotateX(-0.1).translate(0, 0.43, -0.6),
  ]);
  const arm = (x: number) => box(0.12, 0.64, 0.86, 2, 0.05).translate(x, 0.32, 0.02);
  const cup = (x: number) => [
    new THREE.TorusGeometry(0.042, 0.01, 4, 12).rotateX(Math.PI / 2).translate(x, 0.645, -0.27),
    new THREE.CylinderGeometry(0.04, 0.035, 0.09, 8, 1, true).translate(x, 0.6, -0.27),
  ];
  const trim = merge([
    arm(-0.33),
    arm(0.33),
    ...cup(-0.33),
    ...cup(0.33),
    // Base under the seat, the leg-rest mechanism, and the back shell.
    new THREE.BoxGeometry(0.54, 0.38, 0.6).translate(0, 0.19, -0.04),
    new THREE.BoxGeometry(0.4, 0.05, 0.34).translate(0, 0.33, -0.56),
    bend(box(0.6, 0.8, 0.1, 1, 0.04), 0.5).rotateX(tilt).translate(0, 0.83, 0.49),
  ]);
  return { upholstery: worldUVs(upholstery), trim: worldUVs(trim) };
}

export function makeSeatModels(): Record<SeatKind, SeatModel> {
  return { classic: makeClassicSeat(), prime: makePrimeSeat(), premium: makePremiumSeat(), recliner: makeReclinerSeat() };
}

/* --------------------------------------------------------------- row plaques */

export interface PlaqueSpot {
  label: string;
  /** World position of the seat at the end of its row. */
  position: [number, number, number];
  /** -1: plaque on the left side of the seat, +1: on the right. */
  side: number;
  /** x of the seat's outer side face (SEAT_SIDE_X of its model). */
  halfWidth: number;
}

/** All row letters drawn once into a texture atlas: one cell per label. */
function makePlaqueAtlas(labels: string[]) {
  const cell = 64;
  const columns = 8;
  const rows = Math.max(1, Math.ceil(labels.length / columns));
  const canvas = document.createElement('canvas');
  canvas.width = cell * columns;
  canvas.height = cell * rows;
  const g = canvas.getContext('2d')!;
  labels.forEach((label, i) => {
    const x = (i % columns) * cell;
    const y = Math.floor(i / columns) * cell;
    g.fillStyle = '#17130f';
    g.fillRect(x, y, cell, cell);
    g.strokeStyle = '#8c6a3c';
    g.lineWidth = 3;
    g.strokeRect(x + 3, y + 3, cell - 6, cell - 6);
    g.fillStyle = '#ffd9a0';
    g.font = `700 ${label.length > 1 ? 26 : 36}px system-ui, "Segoe UI", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, x + cell / 2, y + cell / 2 + 2);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, cell: (i: number) => ({ u: (i % columns) / columns, v: 1 - (Math.floor(i / columns) + 1) / rows, w: 1 / columns, h: 1 / rows }) };
}

/**
 * Small softly lit row-letter plaques on the aisle side of every row end, as
 * in a real auditorium. All plaques are one mesh with UVs into a letter atlas.
 */
export function RowPlaques({ spots }: { spots: PlaqueSpot[] }) {
  const built = useMemo(() => {
    if (!spots.length) return null;
    const labels = [...new Set(spots.map((s) => s.label))].sort((a, b) => a.length - b.length || a.localeCompare(b));
    const atlas = makePlaqueAtlas(labels);
    const size = 0.1;
    const parts = spots.map((spot) => {
      const plate = new THREE.PlaneGeometry(size, size);
      const { u, v, w, h } = atlas.cell(labels.indexOf(spot.label));
      const uv = plate.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u + uv.getX(i) * w, v + uv.getY(i) * h);
      // Face out into the aisle, on the outer face of the end standard.
      plate.rotateY((spot.side * Math.PI) / 2);
      plate.translate(spot.position[0] + spot.side * (spot.halfWidth + 0.004), spot.position[1] + 0.44, spot.position[2] + 0.05);
      return plate;
    });
    return { geometry: merge(parts), texture: atlas.texture };
  }, [spots]);
  useEffect(() => () => { built?.geometry.dispose(); built?.texture.dispose(); }, [built]);
  if (!built) return null;
  return (
    <mesh geometry={built.geometry} raycast={() => null}>
      <meshBasicMaterial map={built.texture} toneMapped={false} />
    </mesh>
  );
}

/* ------------------------------------------------------------------ curtains */

/**
 * A hanging curtain: a plane rippled into soft vertical folds, fuller at the
 * bottom where the fabric gathers. UVs are in metres so the velvet pile keeps
 * its real size.
 */
function makeDrape(width: number, height: number, folds: number, depth: number) {
  const geometry = new THREE.PlaneGeometry(width, height, Math.max(8, folds * 10), 6);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const u = position.getX(i) / width + 0.5; // 0..1 across
    const v = position.getY(i) / height + 0.5; // 0 bottom .. 1 top
    const fullness = 0.75 + 0.25 * (1 - v);
    // Two harmonics so the folds are not perfectly regular.
    const wave = 0.7 * Math.sin(u * folds * Math.PI * 2) + 0.3 * Math.sin(u * folds * Math.PI * 4.3 + 1.1);
    position.setZ(i, depth * fullness * (0.5 + 0.5 * wave));
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** Velvet side drapes either side of the screen and a pelmet across the top. */
export function Curtains({ halfWidth, ceilingY, screenWidth, screenTop, stageTop }: {
  halfWidth: number;
  ceilingY: number;
  screenWidth: number;
  screenTop: number;
  stageTop: number;
}) {
  const textures = useCinemaTextures();
  const geometry = useMemo(() => {
    const inner = screenWidth / 2 + 0.2; // overlaps the black masking a little
    const sideWidth = Math.max(0.6, halfWidth - inner);
    const sideHeight = ceilingY - stageTop;
    const side = (dir: number) =>
      makeDrape(sideWidth, sideHeight, 4, 0.16).translate(dir * (inner + sideWidth / 2), stageTop + sideHeight / 2, 0.3);
    const pelmetHeight = Math.max(0.6, ceilingY - screenTop - 0.15);
    const pelmet = makeDrape(halfWidth * 2, pelmetHeight, Math.round(halfWidth * 1.6), 0.12).translate(
      0,
      ceilingY - pelmetHeight / 2,
      0.42,
    );
    return worldUVs(merge([side(-1), side(1), pelmet]));
  }, [halfWidth, ceilingY, screenWidth, screenTop, stageTop]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} raycast={() => null}>
      {textures ? (
        <meshPhysicalMaterial
          key="velvet"
          color="#5e1019"
          roughness={0.95}
          normalMap={textures.velvetNormal}
          normalScale={[0.5, 0.5]}
          sheen={1}
          sheenRoughness={0.5}
          sheenColor="#e27a86"
          side={THREE.DoubleSide}
        />
      ) : (
        <meshPhysicalMaterial key="plain" color="#5e1019" roughness={0.95} sheen={1} sheenColor="#e27a86" side={THREE.DoubleSide} />
      )}
    </mesh>
  );
}

/* ------------------------------------------------------------------ audience */

/** Upright in an ordinary seat, or lying back with feet up in a recliner. */
export type AudiencePose = 'upright' | 'reclined';

export interface AudienceSpot {
  id: string;
  position: [number, number, number];
  pose: AudiencePose;
  arrival: number;
}

const SKIN = ['#f3cfb3', '#e8b893', '#d9a07a', '#c68863', '#a86c48', '#8a5636', '#6b4128', '#4f2f1d'];
const TOPS = ['#20263a', '#2b2b2e', '#4a1f24', '#3a3f2c', '#6b5a48', '#1f3b44', '#56483d', '#3b2d44', '#8a8478', '#7a2e2e', '#d8d2c4', '#2f4f6b'];
const BOTTOMS = ['#1f2a44', '#2c3e5c', '#34496b', '#1b1b1e', '#3a3a3d', '#6b5d48', '#4a4035', '#2e3b2c'];
const SHOES = ['#141414', '#e8e4dc', '#3b2a1e', '#1c1c22', '#5a4634', '#2b2b2b'];
const HAIR = ['#120d0b', '#1d1410', '#2e2018', '#4a3323', '#6b4e33', '#8f7a5c', '#b9b2a8', '#0b0b0d'];
const EYES = '#2b1d16';

const HAIR_STYLES = ['short', 'long', 'buzz'] as const;
type HairStyle = (typeof HAIR_STYLES)[number];
type PersonPart = 'skin' | 'top' | 'bottom' | 'shoes' | 'eyes' | 'drink' | 'popcorn' | HairStyle;
const PERSON_PARTS: PersonPart[] = ['skin', 'top', 'bottom', 'shoes', 'eyes', 'drink', 'popcorn', ...HAIR_STYLES];

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A limb: a capsule of radius r from joint a to joint b. */
function limb(a: THREE.Vector3, b: THREE.Vector3, r: number) {
  const direction = b.clone().sub(a);
  const g = new THREE.CapsuleGeometry(r, Math.max(0.001, direction.length()), 2, 8);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), direction.normalize()));
  const mid = a.clone().add(b).multiplyScalar(0.5);
  return g.translate(mid.x, mid.y, mid.z);
}

/** A head, not a ball: narrower jaw, chin forward, fuller back of the skull. */
function makeHead() {
  const g = new THREE.SphereGeometry(0.1, 18, 14);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let z = p.getZ(i);
    const y = p.getY(i);
    if (y < 0) {
      const t = -y / 0.1;
      x *= 1 - 0.3 * t;
      z = z * (1 - 0.12 * t) - 0.014 * t; // -z is the face
    }
    if (z > 0) z *= 1.08;
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g.scale(0.9, 1.12, 1);
}

/** Hair as a shell over the head, tipped back so the forehead and face show. */
function hairCap(radius: number, coverage: number, tip: number) {
  return new THREE.SphereGeometry(radius, 18, 10, 0, Math.PI * 2, 0, coverage).scale(0.93, 1.12, 1.04).rotateX(tip);
}

/**
 * One seated person, as separate parts so each can take its own colour per
 * instance (skin tone, top, trousers, shoes, hair). Facing -z, origin on the
 * floor under the seat centre, forearms on the armrests, feet on the floor
 * (or on the leg rest). Sizes are those of an average adult; the head sits at
 * the seated eye height the hall's sightlines are designed for.
 */
function makePerson(pose: AudiencePose): Record<PersonPart, THREE.BufferGeometry> {
  const reclined = pose === 'reclined';
  const parts: Record<PersonPart, THREE.BufferGeometry[]> = { skin: [], top: [], bottom: [], shoes: [], eyes: [], short: [], long: [], buzz: [], drink: [], popcorn: [] };
  // Upper body (torso, shoulders, head): leans back with a recliner.
  const upper: Partial<Record<PersonPart, THREE.BufferGeometry[]>> = {};
  const add = (part: PersonPart, g: THREE.BufferGeometry, isUpper = true) => {
    if (isUpper) (upper[part] ??= []).push(g);
    else parts[part].push(g);
  };

  // In a recliner the upper body rises with the deeper cushion and leans back
  // with the seat, pivoting at the hips.
  const hipY = reclined ? 0.6 : 0.555;
  const lean = new THREE.Matrix4();
  if (reclined) {
    const pivot = v3(0, 0.555, 0.15);
    lean
      .makeTranslation(pivot.x, pivot.y + (hipY - 0.555), pivot.z)
      .multiply(new THREE.Matrix4().makeRotationX(0.22))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  }
  // Align the model's eye sockets after the hip rotation with the same
  // reference used by the camera and C-value calculation.
  const eye = v3(0, 1.19, 0.009).applyMatrix4(lean);
  lean.premultiply(new THREE.Matrix4().makeTranslation(0, HALL.eyeHeight - eye.y, HALL.eyeDepth - eye.z));

  // Torso: a lathe profile (hips, waist, chest, shoulders), flattened front to back.
  const profile = [[0.001, 0.5], [0.14, 0.51], [0.155, 0.6], [0.146, 0.72], [0.165, 0.85], [0.18, 0.94], [0.15, 1.0], [0.06, 1.035], [0.001, 1.04]]
    .map(([r, y]) => new THREE.Vector2(r!, y!));
  add('top', new THREE.LatheGeometry(profile, 16).scale(1, 1, 0.6).translate(0, 0, 0.12));

  // Arms: the shoulder moves with the upper body, but forearms and hands stay
  // on the armrests (a recliner's arms are wider apart and a little lower).
  const armX = reclined ? 0.3 : 0.25;
  const armY = reclined ? 0.675 : 0.712;
  for (const side of [-1, 1]) {
    // The upper arm starts just inside the torso, so its rounded end forms
    // the shoulder (a separate ball made puffed sleeves).
    const shoulder = v3(side * 0.165, 0.95, 0.12).applyMatrix4(lean);
    const elbow = v3(side * (armX - 0.012), armY + 0.005, reclined ? 0.08 : 0.06);
    const wrist = v3(side * armX, armY, -0.17);
    add('top', limb(shoulder, elbow, 0.045), false); // upper arm
    add('top', limb(elbow, wrist, 0.036), false); // forearm, resting on the armrest
    // Hand resting on the armrest end: palm, four fingers curling over the
    // front, and the thumb on the inside.
    const handY = armY - 0.012;
    add('skin', new THREE.SphereGeometry(1, 10, 8).scale(0.034, 0.014, 0.048).translate(wrist.x, handY, -0.21), false);
    for (let k = 0; k < 4; k++) {
      const x = wrist.x + side * (k - 1.5) * 0.015;
      add('skin', limb(v3(x, handY, -0.245), v3(x, handY - 0.018, -0.272), 0.0075), false);
    }
    add('skin', limb(v3(side * (armX - 0.03), handY, -0.2), v3(side * (armX - 0.04), handY - 0.008, -0.235), 0.009), false);
    // Ear.
    add('skin', new THREE.SphereGeometry(0.026, 8, 6).scale(0.45, 1, 0.75).translate(side * 0.09, 1.17, 0.11));
    // Eye (small and dark, set into the face) and brow.
    add('eyes', new THREE.SphereGeometry(0.0075, 8, 6).translate(side * 0.033, 1.19, 0.009));
    add('eyes', new THREE.BoxGeometry(0.034, 0.006, 0.01).translate(side * 0.034, 1.209, 0.004));
  }
  add('skin', limb(v3(0, 1.0, 0.11), v3(0, 1.09, 0.1), 0.048)); // neck
  add('skin', makeHead().translate(0, 1.17, 0.1));
  add('skin', limb(v3(0, 1.182, 0.003), v3(0, 1.16, -0.012), 0.0095)); // nose
  add('short', hairCap(0.106, 1.75, 0.55).translate(0, 1.17, 0.1));
  add('buzz', hairCap(0.102, 1.6, 0.5).translate(0, 1.17, 0.1));
  add('long', hairCap(0.107, 1.8, 0.5).translate(0, 1.17, 0.1));
  for (let lock = -2; lock <= 2; lock++) {
    const x = lock * 0.035;
    add('long', new THREE.SphereGeometry(1, 8, 7).scale(0.045, 0.205 - Math.abs(x) * 0.4, 0.045)
      .rotateX(-0.48).translate(x, 1.01, 0.27));
  }
  // Cups fit into the cup ring. The open popcorn tub rests on the thighs.
  add('drink', new THREE.CylinderGeometry(0.04, 0.03, 0.13, 10).translate(reclined ? 0.33 : 0.27, armY + 0.04, -0.25), false);
  add('drink', new THREE.CylinderGeometry(0.004, 0.004, 0.09, 5).rotateZ(0.12).translate(reclined ? 0.33 : 0.27, armY + 0.14, -0.25), false);
  add('popcorn', new THREE.CylinderGeometry(0.085, 0.06, 0.14, 12).translate(0, hipY + 0.13, -0.19), false);
  for (let k = 0; k < 13; k++) {
    const r = 0.066 * Math.sqrt(k / 13);
    add('popcorn', new THREE.IcosahedronGeometry(0.021).translate(r * Math.cos(k * 2.4), hipY + 0.20, -0.19 + r * Math.sin(k * 2.4)), false);
  }

  // Lower body: stays put (hips on the cushion, feet on the floor or leg rest).
  add('bottom', new THREE.SphereGeometry(1, 14, 10).scale(0.17, 0.1, 0.14).translate(0, hipY + 0.005, 0.1), false);
  for (const side of [-1, 1]) {
    const hip = v3(side * 0.095, hipY, 0.1);
    const knee = v3(side * 0.105, hipY, -0.34);
    add('bottom', limb(hip, knee, 0.07), false); // thigh
    if (reclined) {
      const ankle = v3(side * 0.11, 0.53, -0.72);
      add('bottom', limb(knee, ankle, 0.05), false); // shin along the leg rest
      add('shoes', new RoundedBoxGeometry(0.095, 0.22, 0.1, 2, 0.03).translate(ankle.x, 0.6, -0.8), false);
    } else {
      const ankle = v3(side * 0.11, 0.1, -0.4);
      add('bottom', limb(knee, ankle, 0.05), false); // shin
      add('shoes', new RoundedBoxGeometry(0.095, 0.08, 0.24, 2, 0.03).translate(ankle.x, 0.045, -0.46), false);
    }
  }

  for (const part of PERSON_PARTS) for (const g of upper[part] ?? []) parts[part].push(g.applyMatrix4(lean));

  const result = {} as Record<PersonPart, THREE.BufferGeometry>;
  for (const part of PERSON_PARTS) {
    const merged = merge(parts[part]);
    // Clothes get UVs in metres so the weave keeps its real size.
    result[part] = part === 'top' || part === 'bottom' ? worldUVs(merged) : merged;
  }
  return result;
}

type MotionUniform = { value: number };

// All parts of one person use the same phase, including independently batched hair.
function animateAudience(shader: THREE.WebGLProgramParametersWithUniforms, clock: MotionUniform) {
  shader.uniforms.cinemaTime = clock;
  shader.vertexShader = 'uniform float cinemaTime; attribute vec2 audienceTiming;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    float phase = dot(instanceMatrix[3].xz, vec2(1.7, 2.3));
    float time = max(cinemaTime, 0.0);
    float moving = step(0.0, cinemaTime);
    float upper = smoothstep(0.65, 1.04, position.y);
    transformed.x += moving * upper * 0.011 * sin(time * 0.7 + phase);
    float turn = moving * smoothstep(1.02, 1.12, position.y) * 0.18 * pow(max(0.0, sin(time * 0.29 + phase)), 6.0);
    vec2 neck = transformed.xz - vec2(0.0, 0.1);
    transformed.xz = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * neck + vec2(0.0, 0.1);
    float hand = moving * audienceTiming.y * smoothstep(0.10, 0.22, position.x) * smoothstep(0.05, 0.22, -position.z)
      * smoothstep(0.59, 0.65, position.y) * (1.0 - smoothstep(0.75, 0.81, position.y));
    float bite = hand * pow(max(0.0, sin(time * 0.55 + phase)), 5.0);
    transformed.xyz += vec3(-0.20, 0.40, 0.17) * bite;
    transformed.y += moving * 0.32 * (1.0 - smoothstep(0.0, 0.7, time - audienceTiming.x));
  `);
}

function partMaterial(part: PersonPart, cloth: THREE.Texture | null, motion: THREE.Material['onBeforeCompile']) {
  switch (part) {
    case 'skin':
      return <meshStandardMaterial onBeforeCompile={motion} roughness={0.6} />;
    case 'top':
    case 'bottom':
      return cloth
        ? <meshStandardMaterial onBeforeCompile={motion} key="cloth" roughness={0.92} normalMap={cloth} normalScale={[0.45, 0.45]} />
        : <meshStandardMaterial onBeforeCompile={motion} key="plain" roughness={0.92} />;
    case 'shoes':
    case 'drink':
    case 'popcorn':
      return <meshStandardMaterial onBeforeCompile={motion} roughness={0.45} />;
    case 'eyes':
      return <meshStandardMaterial onBeforeCompile={motion} roughness={0.3} />;
    default:
      // Hair is an open shell: draw both sides so it never looks hollow.
      return <meshPhysicalMaterial onBeforeCompile={motion} roughness={0.75} sheen={0.35} sheenColor="#91847e" side={THREE.DoubleSide} />;
  }
}

// Keep buffers across seat updates and camera moves. Each model belongs to one
// batch, so its instance attributes can grow safely in powers of two.
function audienceCapacity(count: number) {
  return THREE.MathUtils.ceilPowerOfTwo(Math.max(1, count));
}

function audienceTiming(geometry: THREE.BufferGeometry, count: number) {
  let attribute = geometry.getAttribute('audienceTiming') as THREE.InstancedBufferAttribute | undefined;
  if (!attribute || attribute.count < count) {
    if (attribute) geometry.dispose();
    attribute = new THREE.InstancedBufferAttribute(new Float32Array(audienceCapacity(count) * 2), 2);
    geometry.setAttribute('audienceTiming', attribute);
  }
  return attribute;
}

function AudienceGroup({ model, spots, cloth, motion }: { model: Record<PersonPart, THREE.BufferGeometry>; spots: AudienceSpot[]; cloth: THREE.Texture | null; motion: THREE.Material['onBeforeCompile'] }) {
  const meshes = useRef<Partial<Record<PersonPart, THREE.InstancedMesh | null>>>({});
  const invalidate = useThree((state) => state.invalidate);

  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const counts: Record<PersonPart, number> = { skin: 0, top: 0, bottom: 0, shoes: 0, eyes: 0, short: 0, long: 0, buzz: 0, drink: 0, popcorn: 0 };
    for (const part of PERSON_PARTS) audienceTiming(model[part], spots.length);
    const pick = (list: string[], key: string) => list[Math.floor(hash(key) * list.length)]!;
    for (const spot of spots) {
      dummy.position.set(...spot.position);
      // Slightly different builds and a little turn, so rows don't look
      // cloned. Kept small: hands must stay on the armrests and heads near
      // the eye height the sightlines are designed around.
      const build = 0.95 + 0.1 * hash(`${spot.id}b`);
      dummy.scale.set(build, 1, build);
      dummy.rotation.set(0, (hash(`${spot.id}r`) - 0.5) * 0.1, 0);
      dummy.updateMatrix();
      const r = hash(`${spot.id}s`);
      const style: HairStyle = r < 0.4 ? 'short' : r < 0.8 ? 'long' : 'buzz';
      const colors: Partial<Record<PersonPart, string>> = {
        skin: pick(SKIN, `${spot.id}k`),
        top: pick(TOPS, `${spot.id}t`),
        bottom: pick(BOTTOMS, `${spot.id}p`),
        shoes: pick(SHOES, `${spot.id}f`),
        eyes: EYES,
        drink: '#b76748',
        popcorn: '#dfb767',
        [style]: pick(HAIR, `${spot.id}c`),
      };
      const props: PersonPart[] = ['skin', 'top', 'bottom', 'shoes', 'eyes', style];
      const snack = hash(spot.id + 'snack');
      if (snack < 0.22) props.push('popcorn');
      else if (snack < 0.43) props.push('drink');
      for (const part of props) {
        const mesh = meshes.current[part];
        if (!mesh) continue;
        const i = counts[part]++;
        model[part].getAttribute('audienceTiming').setXY(i, spot.arrival, snack < 0.22 ? 1 : 0);
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, color.set(colors[part]!));
      }
    }
    for (const part of PERSON_PARTS) {
      const mesh = meshes.current[part];
      if (!mesh) continue;
      mesh.count = counts[part];
      model[part].getAttribute('audienceTiming').needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    invalidate();
  }, [model, spots, invalidate]);

  // Buffers sized for this group; `count` above draws only the people present.
  const capacity = audienceCapacity(spots.length);
  return (
    <group key={capacity}>
      {PERSON_PARTS.map((part) => (
        <instancedMesh
          key={part}
          ref={(mesh) => { meshes.current[part] = mesh; }}
          args={[model[part], undefined, capacity]}
          raycast={() => null}
        >
          {partMaterial(part, cloth, motion)}
        </instancedMesh>
      ))}
    </group>
  );
}

/** Distant heads and shoulders share one low-polygon mesh and one material. */
function DistantAudience({ spots, motion }: { spots: AudienceSpot[]; motion: THREE.Material['onBeforeCompile'] }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => {
    const parts = [
      [new THREE.SphereGeometry(1, 8, 5).scale(0.2, 0.27, 0.12).translate(0, 0.81, 0.11), '#47404a'],
      [new THREE.SphereGeometry(1, 8, 5).scale(0.095, 0.12, 0.105).translate(0, HALL.eyeHeight, 0.10), '#be937a'],
      [new THREE.SphereGeometry(0.107, 8, 4, 0, Math.PI * 2, 0, 1.8).rotateX(0.4).translate(0, HALL.eyeHeight + 0.02, 0.11), '#362a27'],
    ] as const;
    for (const [part, tint] of parts) {
      const color = new THREE.Color(tint);
      const colors = new THREE.Float32BufferAttribute(new Float32Array(part.getAttribute('position').count * 3), 3);
      for (let i = 0; i < colors.count; i++) colors.setXYZ(i, color.r, color.g, color.b);
      part.setAttribute('color', colors);
    }
    return merge(parts.map(([part]) => part));
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useLayoutEffect(() => {
    if (!mesh.current) return;
    const transform = new THREE.Matrix4();
    const timing = audienceTiming(geometry, spots.length);
    spots.forEach((s,i) => {
      mesh.current!.setMatrixAt(i, transform.makeTranslation(...s.position));
      timing.setXY(i, s.arrival, 0);
    });
    timing.needsUpdate = true;
    mesh.current.count = spots.length;
    mesh.current.instanceMatrix.needsUpdate = true;
    mesh.current.computeBoundingSphere();
  }, [spots, geometry]);
  return <instancedMesh ref={mesh} args={[geometry, undefined, audienceCapacity(spots.length)]} raycast={() => null}>
    <meshStandardMaterial vertexColors onBeforeCompile={motion} roughness={0.9} />
  </instancedMesh>;
}

export function Audience({ spots, frozen }: { spots: AudienceSpot[]; frozen: boolean }) {
  const camera = useThree(state => state.camera);
  const [anchor, setAnchor] = useState(() => camera.position.clone());
  const clock = useMemo(() => ({ value: -1 }), []);
  const motion = useMemo<THREE.Material['onBeforeCompile']>(() => shader => animateAudience(shader, clock), [clock]);
  useFrame(() => {
    clock.value = frozen ? -1 : performance.now() / 1000;
    if (spots.length && camera.position.distanceToSquared(anchor) > 9) setAnchor(camera.position.clone());
  });
  const models = useMemo(() => ({ upright: makePerson('upright'), reclined: makePerson('reclined') }), []);
  useEffect(() => () => {
    for (const model of Object.values(models)) for (const g of Object.values(model)) g.dispose();
  }, [models]);
  const textures = useCinemaTextures();
  const byPose = useMemo(() => {
    const groups: Record<AudiencePose | 'far', AudienceSpot[]> = { upright: [], reclined: [], far: [] };
    for (const s of spots) {
      const [x,y,z] = s.position;
      const distanceSq = (anchor.x-x)**2 + (anchor.y-y-1)**2 + (anchor.z-z)**2;
      groups[distanceSq > 11**2 ? 'far' : s.pose].push(s);
    }
    return groups;
  }, [spots, anchor]);
  return (
    <>
      {byPose.upright.length > 0 && <AudienceGroup model={models.upright} spots={byPose.upright} cloth={textures?.seat.wovenNormal ?? null} motion={motion} />}
      {byPose.reclined.length > 0 && <AudienceGroup model={models.reclined} spots={byPose.reclined} cloth={textures?.seat.wovenNormal ?? null} motion={motion} />}
      {byPose.far.length > 0 && <DistantAudience spots={byPose.far} motion={motion} />}
    </>
  );
}

/* ---------------------------------------------------------------- beam dust */

const DUST_VERTEX = /* glsl */ `
  attribute vec4 seed;   // start along the beam, across (u, v), phase
  attribute float speed;
  uniform float uTime;
  uniform vec3 uBooth;
  uniform vec3 uAxis;
  uniform vec2 uHalf;
  uniform float uSize;
  uniform float uScale;
  void main() {
    // Drift slowly towards the screen and wander a little across the beam.
    // Kept out of the first quarter of the beam: near the projector it passes
    // close to back-row eyes, where motes would look like specks on the lens.
    float t = 0.25 + fract(seed.x + uTime * speed) * 0.73;
    float u = clamp(seed.y + 0.08 * sin(uTime * 0.21 + seed.w), -0.97, 0.97);
    float v = clamp(seed.z + 0.08 * cos(uTime * 0.17 + seed.w * 1.3), -0.97, 0.97);
    vec3 p = uBooth + uAxis * t + vec3(u * uHalf.x * t, v * uHalf.y * t, 0.0);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = min(uSize * uScale / -mv.z, 48.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const DUST_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  void main() {
    // Soft round mote: bright core, faint halo.
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float a = r < 0.4 ? mix(1.0, 0.35, r / 0.4) : mix(0.35, 0.0, clamp((r - 0.4) / 0.6, 0.0, 1.0));
    gl_FragColor = vec4(uColor, a * uOpacity);
  }
`;

/**
 * Dust motes floating in the projector beam: points kept inside the beam's
 * pyramid, drifting slowly. The motion runs in the vertex shader from fixed
 * per-mote seeds, so nothing is uploaded per frame: re-uploading even a tiny
 * position buffer every frame stalled the driver on Windows (about 10 fps on
 * integrated graphics). Frozen for reduced motion.
 */
export function BeamDust({ booth, target, halfWidth, halfHeight, count = 320, frozen }: {
  booth: THREE.Vector3;
  target: THREE.Vector3;
  halfWidth: number;
  halfHeight: number;
  count?: number;
  frozen: boolean;
}) {
  // Fixed per-mote seeds: position along the beam, across it, phase, speed.
  const geometry = useMemo(() => {
    const seeds = new Float32Array(count * 4);
    const speeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      seeds.set([hash(`t${i}`), hash(`u${i}`) * 2 - 1, hash(`v${i}`) * 2 - 1, hash(`p${i}`) * Math.PI * 2], i * 4);
      speeds[i] = 0.004 + 0.008 * hash(`s${i}`);
    }
    const g = new THREE.BufferGeometry();
    // three needs a position attribute to know how many points to draw.
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seeds, 4));
    g.setAttribute('speed', new THREE.BufferAttribute(speeds, 1));
    return g;
  }, [count]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uBooth: { value: new THREE.Vector3() },
      uAxis: { value: new THREE.Vector3() },
      uHalf: { value: new THREE.Vector2() },
      uSize: { value: 0.035 },
      uScale: { value: 1 },
      uColor: { value: new THREE.Color('#fff2dc') },
      uOpacity: { value: 0.4 },
    }),
    [],
  );
  uniforms.uBooth.value.copy(booth);
  uniforms.uAxis.value.copy(target).sub(booth);
  uniforms.uHalf.value.set(halfWidth, halfHeight);

  // Same size rule as three's PointsMaterial: half the drawing-buffer height.
  const bufferHeight = useThree((state) => state.size.height * state.viewport.dpr);
  uniforms.uScale.value = bufferHeight / 2;

  useFrame((_, delta) => {
    if (!frozen) uniforms.uTime.value += Math.min(delta, 0.1);
  });

  return (
    <points geometry={geometry} raycast={() => null} frustumCulled={false}>
      <shaderMaterial
        vertexShader={DUST_VERTEX}
        fragmentShader={DUST_FRAGMENT}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}
