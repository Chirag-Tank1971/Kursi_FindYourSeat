import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { worldUVs } from './cinema-realism';

/**
 * The fabric cinema chair (Front / Stalls, Standard and Premium): a tapered,
 * padded back with one stitched crease, a deep cushion, and black moulded
 * plastic for the shell, side panels and armrests, on steel feet.
 *
 * Padded parts are built as a curved sheet rather than a rounded box, because
 * a crease and side bolsters need points in the middle of the surface. Soft
 * contact shadows are painted into the vertex colours, so they cost nothing
 * to draw.
 */

const BLACK = '#242225';
const STEEL = '#8d8f92';

export interface ChairSize {
  /** Outer width of the back and cushion. */
  width: number;
  /** Length of the backrest along its slope, and how thick the padding is. */
  back: number;
  backDepth: number;
  cushionDepth: number;
  /** Lean of the backrest (radians). */
  tilt: number;
  /** x of the outer face of each side panel, and how thick the panel is. */
  side: number;
  panel: number;
}

export const smoothstep = THREE.MathUtils.smoothstep;
/** 1 at the middle of a groove, 0 from `half` away. */
const groove = (distance: number, half: number) => 1 - smoothstep(Math.abs(distance), 0, half);
/** Mirror a list of positive stops around 0. */
export const mirror = (stops: number[]) => [...stops.map((s) => -s).reverse(), 0, ...stops];

/** Quarter-round edge: 1 inside, falling to 0 at the rim over the last `size`. */
export function edge(t: number, size: number) {
  const inside = Math.max(0, (Math.abs(t) - (1 - size)) / size);
  return Math.sqrt(Math.max(0, 1 - inside * inside));
}

/** Quarter circle: 0 at t = 0, 1 at t = 1 (clamped, as rounding can overshoot 1). */
export const round = (t: number, power = 2) => 1 - Math.sqrt(Math.max(0, 1 - Math.max(0, t) ** power));

/** A curved sheet over u, v in -1..1, with a shade (0-1) per point. */
export function sheet(us: number[], vs: number[], at: (u: number, v: number) => { p: [number, number, number]; shade: number }) {
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  for (const v of vs)
    for (const u of us) {
      const { p, shade } = at(u, v);
      position.push(...p);
      color.push(shade, shade, shade);
    }
  const n = us.length;
  for (let r = 0; r < vs.length - 1; r++)
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** Half-width of the backrest at height v: narrower at the top, rounded corners. */
function backOutline(size: ChairSize, v: number) {
  const taper = 1 - 0.2 * smoothstep(v, -0.35, 1.25);
  const corner = 0.38 * round((v - 0.45) / 0.55, 2.6);
  const foot = 0.12 * round((-0.8 - v) / 0.2);
  return (size.width / 2) * (taper - corner - foot);
}

/** Rows through the rounded top corners: shared by pad and shell, so their rims meet. */
const CORNER_ROWS = [0.58, 0.72, 0.82, 0.9, 0.96, 0.99, 1];
const FAR_CORNER_ROWS = [0.58, 0.82, 0.96, 1];
/** Height on the back of the stitched crease, under the headrest. */
const CREASE = 0.4;

function backPad(size: ChairSize, far: boolean) {
  const us = far ? mirror([0.46, 0.72, 1]) : mirror([0.3, 0.46, 0.6, 0.72, 0.88, 0.96, 1]);
  const vs = far ? [-1, -0.6, CREASE - 0.045, CREASE, CREASE + 0.045, ...FAR_CORNER_ROWS] : [-1, -0.97, -0.88, -0.6, -0.25, 0.05, 0.28, CREASE - 0.045, CREASE - 0.016, CREASE, CREASE + 0.016, CREASE + 0.045, ...CORNER_ROWS];
  return sheet(us, vs, (u, v) => {
    // A flat middle panel with bolsters that slope away at the sides.
    const bolster = 1 - 0.42 * smoothstep(Math.abs(u), 0.56, 0.95);
    const along = 1 - smoothstep(Math.abs(u), 0.36, 0.6);
    const cut = groove(v - CREASE, 0.045) * along;
    const pull = groove(v - CREASE, 0.22) * along; // the padding dips towards the stitching
    const lumbar = 0.12 * Math.exp(-(((v + 0.45) / 0.35) ** 2)) * (1 - u * u);
    const depth = size.backDepth * (bolster * edge(u, 0.12) * edge(v, 0.14) * (0.88 + lumbar) - 0.16 * cut - 0.08 * pull);
    const shade = (1 - 0.5 * cut) * (1 - 0.12 * pull) * (0.55 + 0.45 * smoothstep(v, -0.95, -0.3)) * (1 - 0.18 * smoothstep(Math.abs(u), 0.6, 1));
    return { p: [u * backOutline(size, v), (v * size.back) / 2, -depth], shade };
  });
}

/** The moulded shell behind the back, following the same outline. */
function backShell(size: ChairSize, far: boolean) {
  const us = far ? [-1, -0.6, 0.6, 1] : mirror([0.45, 0.85, 1]);
  const vs = far ? [-1, -0.25, ...FAR_CORNER_ROWS] : [-1, -0.97, -0.88, -0.25, 0.28, ...CORNER_ROWS];
  // Right to left, so the sheet faces backwards.
  return sheet([...us].reverse(), vs, (u, v) => ({
    p: [u * backOutline(size, v) * 1.006, (v * size.back) / 2, 0.05 * edge(u, 0.5) * edge(v, 0.25) - 0.006],
    shade: 1,
  }));
}

const CUSHION_LENGTH = 0.5;

/** u across, v from the back (-1) to the front edge (1). */
function cushionOutline(size: ChairSize, v: number) {
  const corner = 0.12 * round((v - 0.7) / 0.3);
  return (size.width / 2) * (0.95 + 0.04 * v - corner);
}

function cushionPad(size: ChairSize, far: boolean) {
  const us = far ? mirror([0.65, 0.94, 1]) : mirror([0.35, 0.65, 0.84, 0.94, 0.985, 1]);
  const vs = far ? [-1, -0.3, 0.45, 0.86, 1] : [-1, -0.7, -0.3, 0.1, 0.45, 0.7, 0.86, 0.95, 0.99, 1];
  // Right to left, so the sheet faces up.
  return sheet([...us].reverse(), vs, (u, v) => {
    const dip = 0.16 * (1 - smoothstep(Math.abs(u), 0.1, 0.8)) * (1 - smoothstep(v, 0.1, 0.8));
    const height = size.cushionDepth * (edge(u, 0.16) * (v > 0 ? edge(v, 0.24) : 1) - dip);
    const shade = (0.6 + 0.4 * smoothstep(v, -0.75, 0.05)) * (0.72 + 0.28 * smoothstep(height / size.cushionDepth, 0.05, 0.5));
    // Front edge faces the screen (-z).
    return { p: [u * cushionOutline(size, v), height, (-v * CUSHION_LENGTH) / 2], shade };
  });
}

/** The moulded pan under the cushion: the cushion's own outline, bulging down. */
function cushionPan(size: ChairSize, far: boolean) {
  const us = far ? [-1, -0.7, 0.7, 1] : mirror([0.5, 0.85, 0.97, 1]);
  const vs = far ? [-1, -0.6, 0.6, 0.86, 1] : [-1, -0.95, -0.7, 0, 0.7, 0.86, 0.95, 0.99, 1];
  return sheet(us, vs, (u, v) => ({
    p: [u * cushionOutline(size, v) * 0.99, 0.004 - 0.15 * edge(u, 0.55) * edge(v, 0.6), (-v * CUSHION_LENGTH) / 2],
    shade: 1,
  }));
}

/** Give a plain part a colour and the same attributes as the sheets. */
export function paint(geometry: THREE.BufferGeometry, hex: string) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  const { r, g, b } = new THREE.Color(hex);
  const count = flat.getAttribute('position').count;
  flat.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).map((_, i) => [r, g, b][i % 3]!), 3));
  flat.deleteAttribute('uv');
  return flat;
}

export const merge = (parts: THREE.BufferGeometry[]) => {
  const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))!;
  parts.forEach((g) => g.dispose());
  return worldUVs(merged);
};

/** Cut a side-view outline, drawn as (z, y), out of a plate `thick` wide centred on x. */
function plate(shape: THREE.Shape, thick: number, x: number, far: boolean) {
  if (far)
    return new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 2 })
      .translate(0, 0, -thick / 2)
      .rotateY(-Math.PI / 2)
      .translate(x, 0, 0);
  const bevel = 0.006;
  const cut = new THREE.ExtrudeGeometry(shape, { depth: thick - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 4 });
  return toCreasedNormals(cut, 0.7)
    .translate(0, 0, -thick / 2 + bevel)
    .rotateY(-Math.PI / 2)
    .translate(x, 0, 0);
}

/** Side panel: narrow at the armrest, swelling forward beside the cushion. */
function panelShape() {
  const s = new THREE.Shape();
  s.moveTo(0.28, 0.64);
  s.lineTo(0.15, 0.64);
  s.bezierCurveTo(0.12, 0.5, 0.06, 0.46, -0.06, 0.43);
  s.bezierCurveTo(-0.16, 0.41, -0.19, 0.38, -0.18, 0.3);
  s.bezierCurveTo(-0.17, 0.18, -0.15, 0.1, -0.06, 0.09);
  s.bezierCurveTo(0.08, 0.08, 0.17, 0.12, 0.21, 0.24);
  s.bezierCurveTo(0.25, 0.4, 0.28, 0.5, 0.28, 0.64);
  return s;
}

/** Armrest, sloping gently forward; `front` is how far it reaches (z). */
function armShape(front: number) {
  const s = new THREE.Shape();
  s.moveTo(0.29, 0.6);
  s.bezierCurveTo(0.3, 0.69, 0.25, 0.7, 0.2, 0.695);
  s.lineTo(front, 0.665);
  s.lineTo(front, 0.61);
  s.bezierCurveTo(front + 0.12, 0.625, 0.1, 0.64, 0.14, 0.58);
  s.lineTo(0.29, 0.6);
  return s;
}

/** `far`: about a quarter of the triangles, for chairs too distant to show the difference. */
export function makeFabricChair(size: ChairSize, far = false) {
  const upright = (g: THREE.BufferGeometry) =>
    g.translate(0, size.back / 2, 0).rotateX(size.tilt).translate(0, 0.385, 0.242);
  const cushionY = 0.5 - size.cushionDepth * 0.86;
  const upholstery = merge([upright(backPad(size, far)), cushionPad(size, far).translate(0, cushionY, -0.04)]);

  const black = new THREE.Color(BLACK);
  const shell = upright(backShell(size, far));
  const shellColor = shell.getAttribute('color');
  for (let i = 0; i < shellColor.count; i++) shellColor.setXYZ(i, black.r, black.g, black.b);

  const centre = size.side - size.panel / 2;
  const parts: THREE.BufferGeometry[] = [shell];
  for (const x of [-centre, centre]) {
    const holder = x > 0;
    parts.push(
      paint(plate(panelShape(), size.panel, x, far), BLACK),
      // One cup holder per chair, on its right arm. The left arm stops short,
      // to leave room for the neighbour's: side by side they read as one.
      paint(plate(armShape(holder ? -0.2 : -0.14), size.panel + 0.004, x, far), BLACK),
      paint(new THREE.BoxGeometry(0.04, 0.09, 0.1).translate(x, 0.05, 0.03), STEEL),
      paint(new THREE.BoxGeometry(0.056, 0.01, 0.19).translate(x, 0.006, 0.03), STEEL),
    );
    if (holder && far) parts.push(paint(new THREE.CylinderGeometry(0.046, 0.041, 0.09, 6, 1, true).translate(x, 0.622, -0.235), BLACK));
    else if (holder) {
      const wall = (top: number, bottom: number, inside: boolean) => {
        const tube = new THREE.CylinderGeometry(top, bottom, 0.09, 14, 1, true);
        if (inside) tube.scale(-1, 1, 1); // mirrored: the faces point inwards
        return tube;
      };
      const place = (g: THREE.BufferGeometry) => paint(g.translate(x, 0.622, -0.235), BLACK);
      parts.push(
        place(wall(0.046, 0.041, false)),
        place(wall(0.038, 0.036, true)),
        place(new THREE.RingGeometry(0.038, 0.046, 14).rotateX(-Math.PI / 2).translate(0, 0.045, 0)),
        place(new THREE.CircleGeometry(0.041, 14).rotateX(-Math.PI / 2).translate(0, -0.03, 0)),
      );
    }
  }
  parts.push(paint(cushionPan(size, far).translate(0, cushionY, -0.04), BLACK));
  return { upholstery, trim: merge(parts) };
}
