import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { edge, merge, mirror, paint, sheet, smoothstep } from './cinema-chair';

/**
 * The leather recliner: a back and seat quilted in diamonds, a rolled
 * headrest, arched padded arms with ringed cup holders, slate bases, and the
 * leg rest out.
 *
 * The quilting is far too fine to model. Each point of the leather carries a
 * `quilt` attribute instead, and the material draws the diamonds and their
 * stitching from it (quiltLeather, below):
 *   x, y  position on the diamond pattern (a diamond is 1 wide and 1 high)
 *   z     metres inside the quilted panel; 0 is its stitched edge, and
 *         negative is plain leather
 */

const SLATE = '#4a484c';
const BLACK = '#1d1c1e';
const SILVER = '#b9bbbe';

const PLAIN = -1;
const DIAMOND = { width: 0.038, height: 0.06 };

type Point = { p: [number, number, number]; shade: number; quilt: [number, number, number] };

/** A sheet that also carries the quilt attribute. */
function leather(us: number[], vs: number[], at: (u: number, v: number) => Point) {
  const quilt: number[] = [];
  const geometry = sheet(us, vs, (u, v) => {
    const point = at(u, v);
    quilt.push(...point.quilt);
    return point;
  });
  geometry.setAttribute('quilt', new THREE.Float32BufferAttribute(quilt, 3));
  return geometry;
}

/** Give a ready-made shape the same attributes: plain, unshaded leather. */
function plain(geometry: THREE.BufferGeometry) {
  const flat = paint(geometry, '#ffffff');
  const quilt = new Float32Array(flat.getAttribute('position').count * 3);
  for (let i = 2; i < quilt.length; i += 3) quilt[i] = PLAIN;
  flat.setAttribute('quilt', new THREE.BufferAttribute(quilt, 3));
  return flat;
}

const BACK = { length: 0.86, bottom: 0.262, top: 0.29 };
/** Where the headrest roll starts, and the quilted panel's share of the width. */
const NECK = 0.36;
const PANEL = 0.64;

const backHalf = (v: number) => {
  const corner = 0.035 * (1 - edge(Math.max(0, v), 0.12));
  return BACK.bottom + (BACK.top - BACK.bottom) * smoothstep(v, -1, 0.6) - corner;
};

function back(far: boolean) {
  const us = far ? mirror([PANEL, 0.93, 1]) : mirror([0.34, PANEL - 0.02, PANEL, PANEL + 0.04, 0.8, 0.92, 0.98, 1]);
  const vs = far
    ? [-1, -0.3, NECK - 0.02, NECK + 0.06, 0.6, 0.86, 1]
    : [-1, -0.8, -0.5, -0.15, 0.15, NECK - 0.05, NECK, NECK + 0.03, NECK + 0.09, 0.54, 0.66, 0.78, 0.88, 0.95, 0.985, 1];
  return leather(us, vs, (u, v) => {
    const half = backHalf(v);
    const across = Math.abs(u);
    // Side bolsters stand a little proud of the quilted panel, with a dip at the seam.
    const bolster = 0.022 * smoothstep(across, PANEL, 0.8) - 0.008 * (1 - smoothstep(Math.abs(across - PANEL), 0, 0.05));
    const lumbar = 0.025 * Math.exp(-(((v + 0.5) / 0.35) ** 2));
    const lower = 0.115 + lumbar + bolster;
    const roll = 0.085 + 0.125 * Math.sqrt(Math.max(0, 1 - ((v - 0.68) / 0.34) ** 2));
    const depth = (v > NECK ? roll : lower) * edge(u, 0.14) * edge(Math.max(0, v), 0.16);
    const neck = 1 - 0.5 * (1 - smoothstep(Math.abs(v - NECK), 0, 0.09));
    const shade = neck * (0.6 + 0.4 * smoothstep(v, -0.98, -0.55)) * (1 - 0.15 * smoothstep(across, 0.8, 1));
    const x = u * half;
    const y = (v * BACK.length) / 2;
    const inside = Math.min((PANEL - across) * half, ((NECK - v) * BACK.length) / 2);
    return { p: [x, y, -depth], shade, quilt: [x / DIAMOND.width, y / DIAMOND.height, inside] };
  });
}

function backShell(far: boolean) {
  const us = far ? [1, -1] : [1, 0.85, 0, -0.85, -1];
  const vs = far ? [-1, 0.6, 0.86, 1] : [-1, 0.2, 0.66, 0.88, 0.95, 0.985, 1];
  return sheet(us, vs, (u, v) => ({
    p: [u * backHalf(v) * 1.004, (v * BACK.length) / 2, 0.06 * edge(u, 0.5) * edge(v, 0.3) - 0.006],
    shade: 1,
  }));
}

const SEAT = { half: 0.268, length: 0.62, depth: 0.2 };

function cushion(far: boolean) {
  const panel = 0.76;
  const us = far ? mirror([panel, 1]) : mirror([0.4, panel - 0.02, panel, panel + 0.04, 0.9, 0.97, 1]);
  const vs = far ? [-1, 0.2, 0.8, 0.95, 1] : [-1, -0.75, -0.4, 0, 0.4, 0.66, 0.8, 0.82, 0.9, 0.96, 0.99, 1];
  return leather([...us].reverse(), vs, (u, v) => {
    const across = Math.abs(u);
    const seam = 0.006 * (1 - smoothstep(Math.abs(across - panel), 0, 0.05));
    const dip = 0.022 * (1 - smoothstep(across, 0.1, 0.9)) * (1 - smoothstep(v, 0, 0.8));
    const height = SEAT.depth * edge(u, 0.12) * (v > 0 ? edge(v, 0.2) : 1) - (across < 0.99 ? dip + seam : 0);
    const shade = (0.5 + 0.5 * smoothstep(v, -0.9, -0.2)) * (1 - 0.25 * smoothstep(across, 0.75, 1));
    const x = u * SEAT.half;
    const z = (-v * SEAT.length) / 2;
    const inside = Math.min((panel - across) * SEAT.half, ((0.8 - v) * SEAT.length) / 2);
    return { p: [x, Math.max(0, height), z], shade, quilt: [x / DIAMOND.width, z / DIAMOND.height, inside] };
  });
}

const ARM = { x: 0.334, half: 0.056, back: 0.34, front: -0.42 };
/** Middle of the arm pad at z: arched, falling towards the front. */
const armY = (z: number) => {
  const t = (ARM.back - z) / (ARM.back - ARM.front);
  return 0.575 - 0.075 * t * t * t - 0.03 * (1 - t) ** 2;
};

/** The arm pad: a rounded, arched bar with a stitched seam along its top edges. */
function arm(x: number, far: boolean) {
  // Once round the bar, starting underneath, with points on the two seams.
  const us = far ? [-1, -0.75, -0.6, -0.4, -0.25, 0, 0.25, 0.4, 0.6, 0.75, 1].filter((_, i) => i % 2 === 0) : [-1, -0.82, -0.75, -0.68, -0.5, -0.32, -0.25, -0.18, 0, 0.18, 0.25, 0.32, 0.5, 0.68, 0.75, 0.82, 1];
  const vs = far ? [-1, -0.9, 0, 0.85, 1] : [-1, -0.98, -0.9, -0.5, 0, 0.35, 0.65, 0.84, 0.93, 0.98, 1];
  return leather(us, vs, (u, v) => {
    const angle = u * Math.PI + Math.PI / 2; // u = 0 is the top
    const soften = (n: number) => Math.sign(n) * Math.abs(n) ** 0.5;
    const end = 0.6 + 0.4 * edge(v, 0.16);
    const tip = Math.abs(v) === 1 ? 0 : 1; // close the ends
    const z = (ARM.back + ARM.front) / 2 - (v * (ARM.back - ARM.front)) / 2;
    const top = 0.085 * end * tip;
    const side = ARM.half * (0.75 + 0.25 * end) * tip;
    const seam = Math.abs(Math.abs(u) - 0.25);
    return {
      p: [x + side * soften(Math.cos(angle)), armY(z) + top * soften(Math.sin(angle)), z],
      shade: 1 - 0.4 * smoothstep(Math.abs(u), 0.5, 0.85),
      quilt: [0, 0, seam === 0 ? 0 : -seam * 0.25],
    };
  });
}

/** `far`: the light version for seats beyond a few metres. */
export function makeRecliner(far = false) {
  const soft = (w: number, h: number, d: number, radius: number) => new RoundedBoxGeometry(w, h, d, far ? 1 : 2, radius);
  const tilt = 0.32; // further back than the upright chairs
  const upright = (g: THREE.BufferGeometry) => g.translate(0, BACK.length / 2, 0).rotateX(tilt).translate(0, 0.42, 0.28);

  const upholstery = merge([
    upright(back(far)),
    cushion(far).translate(0, 0.36, -0.04),
    arm(-ARM.x, far),
    arm(ARM.x, far),
    // The leg rest, out: two flat pads, the far one tipped up a little.
    plain(soft(0.52, 0.07, 0.25, 0.022).rotateX(0.12).translate(0, 0.465, -0.455)),
    plain(soft(0.52, 0.065, 0.24, 0.022).rotateX(-0.04).translate(0, 0.455, -0.7)),
  ]);

  const block = (w: number, h: number, d: number, x: number, y: number, z: number, hex: string) =>
    paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
  const shell = upright(backShell(far));
  const tint = new THREE.Color(SLATE);
  const shellColor = shell.getAttribute('color');
  for (let i = 0; i < shellColor.count; i++) shellColor.setXYZ(i, tint.r, tint.g, tint.b);
  const parts: THREE.BufferGeometry[] = [
    shell,
    block(0.53, 0.34, 0.54, 0, 0.2, -0.02, BLACK),
    block(0.36, 0.035, 0.36, 0, 0.4, -0.48, BLACK),
  ];
  for (const x of [-ARM.x, ARM.x]) {
    parts.push(block(0.108, 0.48, 0.66, x, 0.24, -0.02, SLATE));
    // Cup holder near the front of the arm, following its slope.
    const z = -0.24;
    const slope = Math.atan((armY(z + 0.05) - armY(z - 0.05)) / 0.1);
    const place = (g: THREE.BufferGeometry, lift: number, hex: string) =>
      paint(g.rotateX(-Math.PI / 2 - slope).translate(x, armY(z) + 0.085 + lift, z), hex);
    const segments = far ? 8 : 20;
    parts.push(place(new THREE.CircleGeometry(0.036, segments), 0.003, BLACK));
    if (far) continue;
    parts.push(place(new THREE.TorusGeometry(0.039, 0.0055, 6, segments), 0.002, SILVER));
    // The recline buttons on the inside of the arm.
    const inwards = -Math.sign(x);
    const button = (radius: number, dz: number, out: number, hex: string) =>
      paint(new THREE.CircleGeometry(radius, 12).rotateY((inwards * Math.PI) / 2).translate(x + inwards * (ARM.half + out), armY(-0.1) + 0.005, -0.1 + dz), hex);
    if (x > 0) parts.push(button(0.024, 0, 0.002, BLACK), button(0.005, -0.011, 0.003, SILVER), button(0.005, 0.011, 0.003, SILVER));
  }
  return { upholstery, trim: merge(parts) };
}

/**
 * Draws the diamonds, their padding and the pale stitching into a leather
 * material. Worked out per pixel, so it stays sharp up close, and it fades as
 * the diamonds shrink to a few pixels, where it would only shimmer.
 */
export const quiltLeather = (shader: { vertexShader: string; fragmentShader: string }) => {
  shader.vertexShader = `attribute vec3 quilt;\nvarying vec3 vQuilt;\n${shader.vertexShader}`
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvQuilt = quilt;');
  shader.fragmentShader = `varying vec3 vQuilt;\n${shader.fragmentShader}`
    .replace('#include <color_fragment>', `
      #include <color_fragment>
      // Distance to the nearest of the two sets of slanting lines, 0 to 0.5.
      vec2 quiltCell = abs(fract(vec2(vQuilt.x + vQuilt.y, vQuilt.x - vQuilt.y)) - 0.5);
      float quiltLine = 0.5 - max(quiltCell.x, quiltCell.y);
      float quiltBlur = fwidth(vQuilt.x) + fwidth(vQuilt.y);
      float quiltPanel = smoothstep(0.0, 0.003, vQuilt.z) * (1.0 - smoothstep(0.25, 0.7, quiltBlur));
      float quiltThread = (1.0 - smoothstep(0.012, 0.022 + 0.6 * quiltBlur, quiltLine)) * quiltPanel;
      float seamBlur = fwidth(vQuilt.z);
      float quiltSeam = (1.0 - smoothstep(0.0005, 0.001 + seamBlur, abs(vQuilt.z))) * min(1.0, 0.0015 / max(seamBlur, 0.0001));
      diffuseColor.rgb *= 1.0 - 0.4 * quiltPanel * (1.0 - smoothstep(0.0, 0.2, quiltLine));
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.2 + vec3(0.13, 0.09, 0.08), 0.7 * max(quiltThread, quiltSeam));
    `)
    .replace('#include <normal_fragment_maps>', `
      #include <normal_fragment_maps>
      {
        // Each diamond is padded: tilt the surface by the slope of that padding.
        // cos(pi * cell) is 0 on the stitching and 1 mid-diamond, with no hard ridge.
        float puff = 0.0035 * quiltPanel * cos(3.14159 * quiltCell.x) * cos(3.14159 * quiltCell.y);
        vec3 sx = dFdx(-vViewPosition);
        vec3 sy = dFdy(-vViewPosition);
        vec3 r1 = cross(sy, normal);
        vec3 r2 = cross(normal, sx);
        float det = dot(sx, r1);
        normal = normalize(abs(det) * normal - sign(det) * (dFdx(puff) * r1 + dFdy(puff) * r2));
      }
    `);
};
