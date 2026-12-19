'use client';

/**
 * Interactive 3D stage curtains over the hero photo.
 *
 * Each curtain is a small cloth simulation: a grid of points hanging from
 * rings on a rail, pulled by gravity, held together by thread-like
 * constraints and slowed by air. Nothing about the swing is animated by hand:
 * pull the rail and the hem trails behind and swings back by itself.
 *
 *  - On first load the curtains run open along their rail (the intro).
 *  - Moving the pointer through the cloth pushes it aside.
 *  - The inner edge of each curtain can be dragged open or closed.
 *  - A faint breeze keeps the cloth slightly alive.
 *
 * The simulated grid is coarse (the big motion); the fine velvet folds are
 * added on top when drawing, deeper wherever the cloth is bunched up.
 *
 * World units are 1% of the photo frame's width, centred on the frame, so
 * positions read straight off the photo (1600x900): left curtain 16%-23.4%
 * across, right 75.9%-84.3%, both 8%-60% down. The canvas covers 4%-96%
 * across and 6%-66% down (see .stage-curtains in styles.css), leaving room
 * for the cloth to swing without being cut off at the canvas edge.
 */

import { Canvas, useFrame } from '@react-three/fiber';
import { Component, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { curtains } from '../sound/sound';

const VIEW_LEFT = -46; // canvas left edge, 4% across the frame
const VIEW_WIDTH = 92;
const VIEW_HALF_HEIGHT = 16.875; // canvas is 60% of a 56.25-unit-high frame
const FOV = 18;
const CAMERA_Z = VIEW_HALF_HEIGHT / Math.tan((FOV / 2) * (Math.PI / 180));
const TOP = 15.75; // 8% down the frame
const BOTTOM = -13.5; // 60% down the frame
const HEIGHT = TOP - BOTTOM;
/** How far a curtain's outer edge may swing past its own end of the rail (the side wall). */
const WALL_GIVE = 0.35;

// Simulation grid (per curtain) and the finer grid that is drawn.
const NX = 16;
const NY = 18;
// Many columns for the folds across; few rows, as cloth only curves gently down its length.
const COLS = 180;
const ROWS = 24;
const FOLDS = 15;

const GRAVITY = 175; // world units/s^2; tuned for a heavy velvet swing
const AIR = 0.989; // velocity kept per step: velvet is heavy, so swings die out softly
const STEP = 1 / 120;
const ITERATIONS = 6;
const RESTING_ITERATIONS = 3; // enough when only the breeze moves the cloth
/** Seconds without a pull or a touch before the cloth counts as resting. */
const SETTLE = 2.5;

// Intro timeline, in seconds.
const HOLD = 0.45;
const RUN = 2.9;
const REVEAL_AT = HOLD + RUN * 0.62;

type DrapeSpec = { outer: number; dir: 1 | -1; open: number; closed: number; seed: number };
const DRAPES: DrapeSpec[] = [
  { outer: -34, dir: 1, open: 7.4, closed: 34.6, seed: 0.7 },
  { outer: 34.3, dir: -1, open: 8.4, closed: 34.9, seed: 2.3 },
];

function railEase(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Catmull-Rom through p1..p2, with p0 and p3 as neighbours. */
function spline(p0: number, p1: number, p2: number, p3: number, t: number) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** What the pointer is doing, in world units, shared with the simulation. */
type Pointer = { x: number; y: number; vx: number; vy: number; inside: boolean };

/** One curtain: its rail and its cloth. */
class Drape {
  spec: DrapeSpec;
  span: number;
  spanVelocity = 0;
  dragTarget: number | null = null;
  // Particle positions and previous positions (Verlet), row-major, row 0 at the rail.
  pos: Float32Array;
  prev: Float32Array;
  /** What gets drawn: blended between the last two physics steps (see blend). */
  view: Float32Array;
  fabric: number; // cloth width when pulled flat
  dy = HEIGHT / (NY - 1);

  constructor(spec: DrapeSpec, startOpen: boolean) {
    this.spec = spec;
    this.span = startOpen ? spec.open : spec.closed;
    this.fabric = spec.closed * 1.12;
    this.pos = new Float32Array(NX * NY * 3);
    for (let j = 0; j < NY; j++) {
      for (let i = 0; i < NX; i++) {
        const k = (j * NX + i) * 3;
        this.pos[k] = this.ringX(i);
        this.pos[k + 1] = TOP - j * this.dy;
        this.pos[k + 2] = 0;
      }
    }
    this.prev = this.pos.slice();
    this.view = this.pos.slice();
  }

  /**
   * The physics runs in fixed steps, but screens refresh at 60, 120, 144 Hz...
   * so a frame can land between two steps. Drawing the cloth part-way between
   * them (alpha 0..1) keeps the motion smooth instead of stepping.
   */
  blend(alpha: number) {
    const { pos, prev, view } = this;
    for (let k = 0; k < view.length; k++) view[k] = prev[k] + (pos[k] - prev[k]) * alpha;
  }

  ringX(i: number) {
    return this.spec.outer + this.spec.dir * this.span * (i / (NX - 1));
  }

  /** The inner edge of the cloth at mid height, for the drag handle. */
  edgeX() {
    const j = Math.floor(NY * 0.45);
    return this.pos[(j * NX + NX - 1) * 3];
  }

  moveRail(dt: number, scripted: number | null) {
    const { open, closed } = this.spec;
    if (scripted !== null) {
      this.spanVelocity = (scripted - this.span) / dt;
      this.span = scripted;
      return;
    }
    if (this.dragTarget !== null) {
      // The hand pulls the rings; they follow firmly but not instantly.
      const pull = (this.dragTarget - this.span) * 14 - this.spanVelocity * 1.6;
      this.spanVelocity += pull * dt * 10;
    } else {
      // Rings on a rail: they coast a little, then friction stops them.
      this.spanVelocity *= Math.exp(-3.2 * dt);
    }
    this.span += this.spanVelocity * dt;
    if (this.span < open) { this.span = open; this.spanVelocity = Math.abs(this.spanVelocity) * 0.15; }
    if (this.span > closed) { this.span = closed; this.spanVelocity = -Math.abs(this.spanVelocity) * 0.15; }
  }

  step(dt: number, time: number, pointer: Pointer, breeze: number, iterations: number) {
    const { pos, prev } = this;
    const g = GRAVITY * dt * dt;
    const speed = Math.hypot(pointer.vx, pointer.vy);
    const brushing = pointer.inside && speed > 0.5;
    for (let j = 1; j < NY; j++) {
      const hang = j / (NY - 1);
      for (let i = 0; i < NX; i++) {
        const k = (j * NX + i) * 3;
        let vx = (pos[k] - prev[k]) * AIR;
        let vy = (pos[k + 1] - prev[k + 1]) * AIR;
        let vz = (pos[k + 2] - prev[k + 2]) * AIR;
        // A slow, uneven draught, stronger towards the hem.
        const draught = breeze * hang * (Math.sin(time * 0.63 + i * 0.35 + this.spec.seed) + 0.6 * Math.sin(time * 1.37 + j * 0.21 + i * 0.12));
        vz += draught * dt * dt * 18;
        vx += draught * dt * dt * 4;
        // A hand moving through the cloth carries it along and presses it back.
        // Cloth near the hand is drawn towards the hand's own speed (it can't
        // move faster than what pushes it) and pressed back from the viewer.
        if (brushing) {
          const reach = 4.2;
          const d = Math.hypot(pos[k] - pointer.x, pos[k + 1] - pointer.y);
          if (d < reach) {
            const w = (1 - d / reach) ** 2;
            const scale = Math.min(1, 90 / speed); // cap very fast flicks
            vx += (pointer.vx * scale * dt - vx) * w * 0.16;
            vy += (pointer.vy * scale * 0.3 * dt - vy) * w * 0.08;
            vz -= Math.min(speed, 90) * dt * w * 0.06;
          }
        }
        prev[k] = pos[k];
        prev[k + 1] = pos[k + 1];
        prev[k + 2] = pos[k + 2];
        pos[k] += vx;
        pos[k + 1] += vy - g;
        pos[k + 2] += vz;
      }
    }
    // Rings on the rail.
    for (let i = 0; i < NX; i++) {
      const k = i * 3;
      prev[k] = pos[k] = this.ringX(i);
      prev[k + 1] = pos[k + 1] = TOP;
      prev[k + 2] = pos[k + 2] = 0;
    }
    const ringGap = this.span / (NX - 1);
    const maxGap = this.fabric / (NX - 1);
    for (let n = 0; n < iterations; n++) {
      for (let j = 0; j < NY; j++) {
        for (let i = 0; i < NX; i++) {
          const a = (j * NX + i) * 3;
          // Down the cloth: the threads don't stretch.
          if (j > 0) this.constrain(a, ((j - 1) * NX + i) * 3, this.dy, this.dy, 1);
          // Across: never wider than the fabric, gently drawn to the ring spacing.
          if (i > 0) this.constrain(a, (j * NX + i - 1) * 3, 0, maxGap, 1, ringGap, 0.3);
          // Bending: heavy velvet doesn't kink, it curves.
          if (j > 1) this.constrain(a, ((j - 2) * NX + i) * 3, this.dy * 1.82, this.dy * 2, 0.5);
        }
      }
      // The side wall: the cloth can't swing out past its own end of the rail.
      const { outer, dir } = this.spec;
      const wall = outer - dir * WALL_GIVE;
      for (let k = NX * 3; k < pos.length; k += 3) {
        if (dir * (pos[k] - wall) < 0) pos[k] = wall;
      }
      // Keep the rail row exactly on its rings.
      for (let i = 0; i < NX; i++) {
        const k = i * 3;
        pos[k] = this.ringX(i);
        pos[k + 1] = TOP;
        pos[k + 2] = 0;
      }
    }
  }

  /**
   * Hold two points between min and max apart (stiffness 0..1), optionally
   * nudging them towards a preferred distance with a soft spring.
   */
  constrain(a: number, b: number, min: number, max: number, stiffness: number, prefer?: number, preferStrength = 0) {
    const p = this.pos;
    const dx = p[a] - p[b];
    const dy = p[a + 1] - p[b + 1];
    const dz = p[a + 2] - p[b + 2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
    let target = d < min ? min : d > max ? max : d;
    if (prefer !== undefined) target += (prefer - target) * preferStrength;
    if (target === d) return;
    const pinnedB = b < NX * 3; // rail row doesn't move
    const share = pinnedB ? 1 : 0.5;
    const f = ((d - target) / d) * stiffness * share;
    p[a] -= dx * f;
    p[a + 1] -= dy * f;
    p[a + 2] -= dz * f;
    if (!pinnedB) {
      p[b] += dx * f;
      p[b + 1] += dy * f;
      p[b + 2] += dz * f;
    }
  }
}

/** Fine vertical pile streaks so the velvet reads as cloth, not plastic. */
function makePileTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 4;
  const ctx = canvas.getContext('2d')!;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let x = 0; x < canvas.width; x++) {
    const broad = 0.9 + 0.1 * Math.sin(x * 0.045) * Math.sin(x * 0.011 + 1.3);
    const v = Math.round(255 * broad * (0.9 + rand() * 0.1));
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, 0, 1, canvas.height);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.repeat.set(3, 1);
  texture.anisotropy = 4;
  return texture;
}

/** Whether this frame is drawn (see Scene). */
type Pace = { draw: boolean; resting: number; skipped: number };

/** Draws one curtain: the simulated grid, smoothed, with velvet folds on top. */
function DrapeMesh({ drape, material, pace }: { drape: Drape; material: THREE.Material; pace: Pace }) {
  const geometry = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1, COLS, ROWS);
    // Per-vertex shade: light can't reach into deep folds (ambient occlusion).
    plane.setAttribute('color', new THREE.BufferAttribute(new Float32Array((COLS + 1) * (ROWS + 1) * 3).fill(1), 3));
    return plane;
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const rowsX = useMemo(() => new Float32Array(NY * (COLS + 1) * 3), []);
  const ratio = useMemo(() => new Float32Array(NY * (COLS + 1)), []);
  const segment = useMemo(() => new Float32Array(NX - 1), []);
  const { seed } = drape.spec;
  // The folds belong to the fabric, so everything about them that depends only
  // on where a thread sits across the cloth is worked out once, not per frame.
  const folds = useMemo(() => {
    const column = () => new Float32Array(COLS + 1);
    const result = { relief: column(), sway: column(), valley: column(), crown: column() };
    for (let c = 0; c <= COLS; c++) {
      const u = c / COLS;
      const phase = u * FOLDS * Math.PI * 2 + 0.55 * Math.sin(u * 5.3 + seed) + 0.25 * Math.sin(u * 17.1 + seed * 2);
      const uneven = 0.7 + 0.3 * Math.sin(u * FOLDS * 0.83 + seed * 3) * Math.sin(u * 3.7 + seed);
      const wave = 0.72 * Math.sin(phase) + 0.28 * Math.sin(2.07 * phase + seed); // -1 valley .. 1 crown
      result.relief[c] = uneven * wave;
      result.sway[c] = 0.06 * Math.sin(phase * 0.5);
      result.valley[c] = Math.pow(Math.max(0, -wave), 1.3);
      result.crown[c] = 0.55 + 0.45 * Math.pow(Math.max(0, wave * 0.5 + 0.5), 0.6);
    }
    return result;
  }, [seed]);
  const fabricPerSegment = drape.fabric / (NX - 1);
  const foldPitch = drape.fabric / FOLDS;

  useFrame(() => {
    if (!pace.draw) return;
    const p = drape.view;
    // Across each simulated row: smooth curve through the particles.
    for (let j = 0; j < NY; j++) {
      // How bunched each stretch of cloth is: fabric length over the room it has.
      for (let i = 0; i < NX - 1; i++) {
        const a = (j * NX + i) * 3;
        const b = a + 3;
        segment[i] = Math.max(1, fabricPerSegment / Math.max(0.05, Math.hypot(p[b] - p[a], p[b + 2] - p[a + 2])));
      }
      for (let c = 0; c <= COLS; c++) {
        const f = (c / COLS) * (NX - 1);
        const i = Math.min(NX - 2, Math.floor(f));
        const t = f - i;
        const i0 = Math.max(0, i - 1);
        const i3 = Math.min(NX - 1, i + 2);
        const o = (j * (COLS + 1) + c) * 3;
        for (let axis = 0; axis < 3; axis++) {
          rowsX[o + axis] = spline(p[(j * NX + i0) * 3 + axis], p[(j * NX + i) * 3 + axis], p[(j * NX + i + 1) * 3 + axis], p[(j * NX + i3) * 3 + axis], t);
        }
        // Blend between neighbouring stretches (measured at their middles), so
        // fold depth changes smoothly across the cloth instead of in steps.
        const m = Math.min(NX - 2.0001, Math.max(0, f - 0.5));
        const s = Math.floor(m);
        const sm = m - s;
        const eased = sm * sm * (3 - 2 * sm);
        ratio[j * (COLS + 1) + c] = segment[s] * (1 - eased) + segment[Math.min(NX - 2, s + 1)] * eased;
      }
    }
    // Down each column: smooth again, then add the folds.
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const shade = geometry.getAttribute('color') as THREE.BufferAttribute;
    const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
    const P = position.array as Float32Array;
    const S = shade.array as Float32Array;
    const N = normal.array as Float32Array;
    const width = COLS + 1;
    for (let r = 0; r <= ROWS; r++) {
      const f = (r / ROWS) * (NY - 1);
      const j = Math.min(NY - 2, Math.floor(f));
      const t = f - j;
      const r0 = Math.max(0, j - 1) * width;
      const r1 = j * width;
      const r2 = r1 + width;
      const r3 = Math.min(NY - 1, j + 2) * width;
      const hang = r / ROWS;
      const fullness = 0.82 + 0.3 * hang;
      const fade = 1 - 0.22 * hang; // a little darker towards the floor, away from the downlights
      for (let c = 0; c <= COLS; c++) {
        const a = (r0 + c) * 3;
        const b = (r1 + c) * 3;
        const d = (r2 + c) * 3;
        const e = (r3 + c) * 3;
        const bunch = ratio[r1 + c] * (1 - t) + ratio[r2 + c] * t;
        const depth = (foldPitch / bunch) * 0.34 * Math.sqrt(bunch * bunch - 1) + 0.12;
        const k = (r * width + c) * 3;
        P[k] = spline(rowsX[a], rowsX[b], rowsX[d], rowsX[e], t);
        P[k + 1] = spline(rowsX[a + 1], rowsX[b + 1], rowsX[d + 1], rowsX[e + 1], t) + hang * hang * folds.sway[c];
        P[k + 2] = spline(rowsX[a + 2], rowsX[b + 2], rowsX[d + 2], rowsX[e + 2], t) + depth * fullness * folds.relief[c];
        // Valleys fall nearly black, more so the deeper the folds.
        S[k] = S[k + 1] = S[k + 2] = (1 - folds.valley[c] * Math.min(0.88, 0.45 + depth * 0.5)) * fade * folds.crown[c];
      }
    }
    // Which way each point faces: across its neighbours on the grid. Far
    // cheaper than three's computeVertexNormals, which visits every triangle.
    for (let r = 0; r <= ROWS; r++) {
      const up = (r > 0 ? -width : 0) * 3;
      const down = (r < ROWS ? width : 0) * 3;
      for (let c = 0; c <= COLS; c++) {
        const k = (r * width + c) * 3;
        const left = k - (c > 0 ? 3 : 0);
        const right = k + (c < COLS ? 3 : 0);
        const ux = P[right] - P[left], uy = P[right + 1] - P[left + 1], uz = P[right + 2] - P[left + 2];
        const vx = P[k + up] - P[k + down], vy = P[k + up + 1] - P[k + down + 1], vz = P[k + up + 2] - P[k + down + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const size = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        N[k] = nx * size;
        N[k + 1] = ny * size;
        N[k + 2] = nz * size;
      }
    }
    position.needsUpdate = true;
    shade.needsUpdate = true;
    normal.needsUpdate = true;
  });

  return <mesh geometry={geometry} material={material} />;
}

type Controls = {
  drapes: Drape[];
  pointer: Pointer;
  /** House lights: 0 up, 1 down (from the lobby's --dim). */
  dim: () => number;
};

function Scene({ controls, intro, hold, onReady, onReveal }: { controls: Controls; intro: boolean; hold: boolean; onReady: () => void; onReveal: () => void }) {
  // `run` is the intro's own clock: it stands still while the curtains wait for the first click.
  const clock = useRef({ time: 0, run: 0, sim: 0, ready: false, reveal: !intro });
  const holding = useRef(hold);
  holding.current = hold;
  const atEnd = useRef([true, true]);
  useEffect(() => () => curtains.stop(), []);
  const pace = useMemo<Pace>(() => ({ draw: true, resting: 0, skipped: 0 }), []);
  const lights = useRef<{ base: number; light: THREE.Light }[]>([]);
  const material = useMemo(() => new THREE.MeshPhysicalMaterial({
    // Measured from the photo's curtains: a deep crimson, not a pure red
    // (green and blue each about a third of red under the warm downlights),
    // with a soft sheen where the pile turns away from the light.
    color: '#9c2c34',
    map: makePileTexture(),
    vertexColors: true,
    roughness: 1,
    sheen: 1,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color('#94404a'),
    side: THREE.DoubleSide,
  }), []);
  useEffect(() => () => { material.map?.dispose(); material.dispose(); }, [material]);
  const keep = (base: number) => (light: THREE.Light | null) => {
    if (light && !lights.current.some(entry => entry.light === light)) lights.current.push({ base, light });
  };

  useFrame((_, delta) => {
    const c = clock.current;
    const dt = Math.min(delta, 1 / 30); // a slow frame shouldn't make the cloth jump
    c.time += dt;
    if (!holding.current) c.run += dt;
    if (!c.ready) { c.ready = true; requestAnimationFrame(onReady); }
    if (!c.reveal && c.run >= REVEAL_AT) { c.reveal = true; onReveal(); }
    // The lights on the curtains go down with the house lights.
    const level = 1 - controls.dim() * 0.6;
    for (const { base, light } of lights.current) light.intensity = base * level;
    const introRunning = intro && c.run < HOLD + RUN;
    const before = controls.drapes.map(d => d.span);
    // Resting cloth is simulated at half speed: a faint draught looks the same
    // a little slower, for half the work.
    const resting = pace.resting > SETTLE;
    c.sim += resting ? dt / 2 : dt;
    while (c.sim >= STEP) {
      c.sim -= STEP;
      for (const drape of controls.drapes) {
        const scripted = introRunning ? drape.spec.closed + (drape.spec.open - drape.spec.closed) * railEase((c.run - HOLD) / RUN) : null;
        drape.moveRail(STEP, scripted);
        drape.step(STEP, c.time, controls.pointer, 0.55, resting ? RESTING_ITERATIONS : ITERATIONS);
      }
    }
    for (const drape of controls.drapes) drape.blend(c.sim / STEP);
    // The sound follows the cloth: how far each curtain's rail moved this
    // frame (not spanVelocity: during the scripted intro only the first step
    // of a frame moves), a hand brushing through it, and a curtain hitting the
    // end of its rail (sound.ts).
    const ends = controls.drapes.map(d => d.span <= d.spec.open + 0.01 || d.span >= d.spec.closed - 0.01);
    const pointer = controls.pointer;
    curtains.update(
      controls.drapes.map((d, i) => (d.span - before[i]!) / dt),
      pointer.inside ? Math.hypot(pointer.vx, pointer.vy) : 0,
      ends.map((end, i) => end && !atEnd.current[i]),
      dt,
    );
    atEnd.current = ends;

    // With nothing but the breeze moving them, 30 drawings a second look the
    // same as 60 and halve the work; any touch goes straight back to full rate.
    const moving = introRunning || (pointer.inside && Math.hypot(pointer.vx, pointer.vy) > 0.5)
      || controls.drapes.some(d => d.dragTarget !== null || Math.abs(d.spanVelocity) > 0.05);
    pace.resting = moving ? 0 : pace.resting + dt;
    pace.skipped += delta;
    pace.draw = pace.resting <= SETTLE || pace.skipped > 0.03;
    if (pace.draw) pace.skipped = 0;
  });
  // Drawn by hand (priority 1 turns off the automatic drawing), so a skipped
  // frame costs nothing: the canvas keeps showing the last one.
  useFrame(({ gl, scene, camera }) => { if (pace.draw) gl.render(scene, camera); }, 1);

  return (
    <>
      <ambientLight ref={keep(0.1)} intensity={0.1} color="#ffd8bc" />
      {/* Ceiling downlights from the photo: warm pools on the upper folds,
          fading towards the floor (as in the picture, brightest near the top). */}
      {[-25, -11.3, 11, 24].map(x => (
        <spotLight key={x} ref={keep(2.4)} position={[x, 24.1, 6]} target-position={[x * 1.03, 4.1, 0]} angle={0.42} penumbra={1} decay={0} intensity={2.4} color="#ffd2b0" />
      ))}
      {/* Warm spill from the screen, and a faint wash from the auditorium. */}
      <pointLight ref={keep(0.16)} position={[0, 1.1, 7]} decay={0} intensity={0.16} color="#ffd3a6" />
      <directionalLight ref={keep(0.08)} position={[0, -18.9, 16]} intensity={0.08} color="#ff9f70" />
      {controls.drapes.map(drape => <DrapeMesh key={drape.spec.outer} drape={drape} material={material} pace={pace} />)}
    </>
  );
}

class Guard extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function StageCurtains({ intro, hold = false, onReady, onReveal, onError }: {
  /** Run the curtains open on arrival; otherwise they start open. */
  intro: boolean;
  /** Keep them closed (waiting for the first click) until this turns false. */
  hold?: boolean;
  onReady: () => void;
  onReveal: () => void;
  onError: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const handles = useRef<(HTMLDivElement | null)[]>([]);
  const [visible, setVisible] = useState(true);
  const controls = useMemo<Controls>(() => ({
    drapes: DRAPES.map(spec => new Drape(spec, !intro)),
    pointer: { x: 0, y: 0, vx: 0, vy: 0, inside: false },
    dim: () => 0,
  }), [intro]);

  // Pointer -> world units, measured against the canvas box.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const lobby = element.closest<HTMLElement>('.lobby');
    controls.dim = () => Number(lobby?.style.getPropertyValue('--dim') || 0);
    const pointer = controls.pointer;
    let last = 0;
    const toWorld = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      return {
        x: VIEW_LEFT + ((event.clientX - rect.left) / rect.width) * VIEW_WIDTH,
        y: VIEW_HALF_HEIGHT - ((event.clientY - rect.top) / rect.height) * VIEW_HALF_HEIGHT * 2,
        inside: event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom,
      };
    };
    const onMove = (event: PointerEvent) => {
      const now = performance.now() / 1000;
      const world = toWorld(event);
      const gap = Math.max(1 / 240, now - last);
      if (pointer.inside && world.inside) {
        // Smoothed pointer velocity in world units per second.
        pointer.vx = pointer.vx * 0.5 + ((world.x - pointer.x) / gap) * 0.5;
        pointer.vy = pointer.vy * 0.5 + ((world.y - pointer.y) / gap) * 0.5;
      } else {
        pointer.vx = 0;
        pointer.vy = 0;
      }
      pointer.x = world.x;
      pointer.y = world.y;
      pointer.inside = world.inside;
      last = now;
      for (const drape of controls.drapes) {
        if (drape.dragTarget !== null) drape.dragTarget = Math.min(drape.spec.closed, Math.max(drape.spec.open, drape.spec.dir * (world.x - drape.spec.outer)));
      }
    };
    const stillness = window.setInterval(() => {
      // No movement for a moment: the hand is resting, so it stops pushing.
      if (performance.now() / 1000 - last > 0.08) { pointer.vx *= 0.3; pointer.vy *= 0.3; }
    }, 50);
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => { window.removeEventListener('pointermove', onMove); window.clearInterval(stillness); };
  }, [controls]);

  // Drag handles sit on each curtain's inner edge and follow the cloth.
  useEffect(() => {
    if (!visible) return;
    let frame = 0;
    const placed: number[] = [];
    const follow = () => {
      controls.drapes.forEach((drape, index) => {
        const handle = handles.current[index];
        const x = drape.edgeX();
        // Moving it makes the browser lay out the page again: skip the breeze's tiny shifts.
        if (!handle || Math.abs(x - (placed[index] ?? Infinity)) < 0.15) return;
        placed[index] = x;
        handle.style.left = `${50 + x}%`;
      });
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [controls, visible]);

  // Only simulate while the hero is on screen.
  useEffect(() => {
    const element = box.current;
    if (!element || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const grab = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    const drape = controls.drapes[index];
    event.currentTarget.setPointerCapture(event.pointerId);
    drape.dragTarget = drape.span;
  };
  const release = (index: number) => () => { controls.drapes[index].dragTarget = null; };

  return (
    <>
      <div className="stage-curtains" ref={box} aria-hidden="true">
        <Guard onError={onError}>
          <Canvas
            frameloop={visible ? 'always' : 'never'}
            camera={{ fov: FOV, position: [0, 0, CAMERA_Z], near: CAMERA_Z - 20, far: CAMERA_Z + 20 }}
            dpr={[1, 1.5]}
            // No filmic tone mapping: its dark-end curve crushes the green and
            // blue out of deep reds, leaving a flat "pure red" that doesn't
            // match the photo. Colours here are set to land on the photo's own.
            flat
            gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
            onCreated={({ gl }) => gl.setClearColor(0x000000, 0)}
          >
            <Scene controls={controls} intro={intro} hold={hold} onReady={onReady} onReveal={onReveal} />
          </Canvas>
        </Guard>
      </div>
      {controls.drapes.map((drape, index) => (
        <div key={drape.spec.outer} className="curtain-handle" aria-hidden="true"
          ref={element => { handles.current[index] = element; }}
          onPointerDown={grab(index)} onPointerUp={release(index)} onPointerCancel={release(index)} />
      ))}
    </>
  );
}
