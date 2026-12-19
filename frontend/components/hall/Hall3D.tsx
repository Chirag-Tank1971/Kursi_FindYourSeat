'use client';

/**
 * Interactive 3D cinema seat picker.
 *
 * - Overview: the whole auditorium from above the back row; drag to orbit,
 *   scroll to zoom, hover a seat for its details, click a seat to "sit" in it.
 * - Seat view: the camera flies to that seat's eye height and faces the
 *   screen, so you see the real view from there. Drag to look around.
 *
 * Realism comes from the geometry (seat-layout.ts follows published cinema
 * standards) plus the realism layer in cinema-realism.tsx: a film playing on
 * the screen that lights the room in its own colours, velvet / carpet / linen
 * textures, wall-wash light, and camera-like post-processing.
 *
 * Performance (why it stays smooth on a laptop or phone):
 * - Seats are a few InstancedMeshes: a handful of draw calls for 500 seats.
 *   Only those within a few metres use the detailed models.
 * - Floors and panels are merged into single meshes; no real-time shadows
 *   (ambient occlusion fakes contact shadows, in high quality only).
 * - Textures (~150 KB) and the film (~4 MB) load after the hall is visible.
 * - Quality and resolution follow the frame rate (quality-governor.ts);
 *   nothing renders while
 *   the hall is off-screen; reduced motion shows a still and renders on demand.
 */

import { CameraControls, CameraControlsImpl } from '@react-three/drei';
import { addAfterEffect, Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { quiltLeather } from './cinema-recliner';
import { SeatPlan } from './SeatPlan';
import type { PartyMember } from '../party/types';
import { orbitLimits } from './camera-bounds';
import { Governor, levelsFor, startLevel } from './quality-governor';
import { bestViewZone, computeHallLayout, findTogether, groupScore, seatScore, HALL, SCORE, type HallLayout, type SeatPlacement, type SeatScore } from './seat-layout';
import { categoryColor, categoryLabel } from './seat-category';
import {
  CinemaEffects,
  FILM_CREDIT,
  FilmScreen,
  HallHaze,
  QualityGuard,
  ScreenHaze,
  SoftReflections,
  useCinemaTextures,
  WallWashes,
  worldUVs,
  type CinemaTextures,
} from './cinema-realism';
import {
  Audience,
  BeamDust,
  Curtains,
  makeSeatModels,
  RowPlaques,
  SEAT_KINDS,
  SEAT_SIDE_X,
  seatKind,
  type SeatModel,
  type AudienceSpot,
  type PlaqueSpot,
  type SeatKind,
} from './cinema-props';

// Required once for RectAreaLight to light standard materials.
RectAreaLightUniformsLib.init();

export interface HallSeat {
  id: string;
  section: string;
  row: string;
  number: number;
  pricePaise: number;
  state: 'available' | 'held' | 'sold';
  category: 'classic' | 'prime' | 'premium' | 'recliner' | 'wheelchair' | 'companion';
}

export interface Hall3DProps {
  seats: HallSeat[];
  /** Seats the user has picked but not yet held. */
  selectedIds: string[];
  /** Seats in the user's current booking (held, paying or confirmed). */
  ownSeatIds: string[];
  /** False while the user already has a booking: seats can be viewed, not picked. */
  canSelect: boolean;
  maxSeats: number;
  onToggle: (seat: HallSeat) => void;
  onGroup: (ids: string[]) => void;
  formatPrice: (paise: number) => string;
  /**
   * Ask the hall to scroll into view and open the view from this seat (e.g.
   * a seat number clicked on the ticket). `at` makes a repeat click a new
   * request.
   */
  showSeat?: { id: string; at: number } | null;
  /** Friends choosing with you (booking party): their picks and where they look. */
  party?: PartyMember[];
  /** The seat you are looking at (pointing at, or viewing from), for the party. */
  onLook?: (seatId: string | null) => void;
}

const ACTION = CameraControlsImpl.ACTION;

/** Fade the house lights when the visitor sits down, without a continuous render loop. */
function HouseLights({ seated, reducedMotion }: { seated: boolean; reducedMotion: boolean }) {
  const ambient = useRef<THREE.HemisphereLight>(null);
  const key = useRef<THREE.DirectionalLight>(null);
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => { invalidate(); }, [seated, reducedMotion, invalidate]);
  useFrame((_, delta) => {
    if (!ambient.current || !key.current) return;
    const amount = reducedMotion ? 1 : 1 - Math.exp(-3 * Math.min(delta, 0.1));
    const targetAmbient = seated ? 0.42 : 0.85;
    const targetKey = seated ? 0.22 : 0.55;
    ambient.current.intensity = THREE.MathUtils.lerp(ambient.current.intensity, targetAmbient, amount);
    key.current.intensity = THREE.MathUtils.lerp(key.current.intensity, targetKey, amount);
    if (Math.abs(ambient.current.intensity - targetAmbient) > 0.002 || Math.abs(key.current.intensity - targetKey) > 0.002) invalidate();
  });
  return <><hemisphereLight ref={ambient} args={['#ffe0c0', '#2b1c15', 0.85]} /><ambientLight intensity={0.1} color="#ffdcc0" /><directionalLight ref={key} position={[0, 30, 40]} intensity={0.55} color="#ffd6a8" /></>;
}

const SEAT_COLORS = {
  available: '#a52c3b', // crimson cinema fabric
  mine: '#d6ed76', // brand lime: unmistakable against red
  taken: '#3d3a3b',
};
const COLORS = {
  background: '#0e0a09',
  carpet: '#211c1e',
  wall: '#2b211d',
  panel: '#3b2c25',
  ceiling: '#171210',
  frame: '#1a191b',
  warm: '#ffc27a',
  available: new THREE.Color(SEAT_COLORS.available),
  suggested: new THREE.Color('#ffbd60'),
  mine: new THREE.Color(SEAT_COLORS.mine),
  taken: new THREE.Color(SEAT_COLORS.taken),
  white: new THREE.Color('#ffffff'),
};
/** Status dots above the seats (unlit, so these are the colours you see). */
const PIP_BEST = '#f2b64a';
const PIP = {
  available: new THREE.Color('#ff4655'),
  /** Free seats in the best-view zone: gold, so the zone reads at a glance. */
  best: new THREE.Color(PIP_BEST),
  /** "Best seats" picks: near-white, and they also get the floor markers. */
  suggested: new THREE.Color('#fff4dc'),
  mine: new THREE.Color('#e4ff6e'),
  taken: new THREE.Color('#646062'),
  takenHover: new THREE.Color('#9a9496'),
};
const PIP_RADIUS = 0.14;
/** Above the tallest seat back, so a dot is never hidden by the row in front. */
const PIP_HEIGHT = 1.5;

/* --------------------------------------------------------------- camera poses */

const CAMERA_FOV = 48;

/**
 * The overview: from above and behind the back row, like the classic seat map
 * with the screen at the top. The back wall and ceiling only face inwards, so
 * they don't block this view.
 *
 * The camera is fitted to the canvas shape: it backs off and re-centres until
 * every seat and the screen are in frame, so a short, wide canvas (a laptop
 * with the page scrolled) or a tall phone both show the whole hall.
 */
function overviewPose(layout: HallLayout, aspect: number, leftInset = 0) {
  // What must be visible: the seating block (floor to seat-back height) and
  // the screen.
  let minX = Infinity;
  let maxX = -Infinity;
  for (const seat of layout.seats.values()) {
    minX = Math.min(minX, seat.position[0] - 0.4);
    maxX = Math.max(maxX, seat.position[0] + 0.4);
  }
  if (!Number.isFinite(minX)) { minX = -layout.halfWidth; maxX = layout.halfWidth; }
  const first = layout.rows[0] ?? { z: layout.backZ / 2, floorY: 0 };
  const last = layout.rows[layout.rows.length - 1] ?? first;
  const { screen } = layout;
  const points: THREE.Vector3[] = [];
  for (const x of [minX, maxX]) {
    points.push(
      new THREE.Vector3(x, first.floorY, first.z - 0.6),
      new THREE.Vector3(x, last.floorY, last.z + 0.8),
      new THREE.Vector3(x, last.floorY + 1.2, last.z + 0.8),
    );
  }
  // The lower part of the screen is enough to say "screen this way"; fitting
  // all of it would shrink the seats you are trying to click.
  for (const x of [-screen.width / 2, screen.width / 2])
    points.push(new THREE.Vector3(x, screen.bottom, screen.z), new THREE.Vector3(x, screen.bottom + screen.height * 0.4, screen.z));

  // Fixed viewing angle (about 36° down): steep enough to see into the rows
  // and pick a seat, shallow enough to still feel like a room.
  const elevation = aspect < 1 ? 1.75 : 1.35;
  const direction = new THREE.Vector3(0, (layout.ceilingY + 7.5) * elevation, layout.backZ / 2 + 9).normalize();
  const target = new THREE.Vector3(0, 1.5, (first.z + last.z) / 2);
  return fitPose(points, direction, target, aspect, 0.7, 'centre', leftInset);
}

/**
 * Close-up of one block of seats (a price section), from behind and above so
 * you look down into its rows with the screen ahead.
 */
function sectionPose(layout: HallLayout, aspect: number, seats: readonly SeatPlacement[], leftInset = 0) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, low = Infinity, high = -Infinity;
  for (const seat of seats) {
    const [x, y, z] = seat.position;
    minX = Math.min(minX, x - 0.45); maxX = Math.max(maxX, x + 0.45);
    minZ = Math.min(minZ, z - 0.6); maxZ = Math.max(maxZ, z + 0.8);
    low = Math.min(low, y); high = Math.max(high, y);
  }
  if (!Number.isFinite(minX)) return overviewPose(layout, aspect, leftInset);
  const points: THREE.Vector3[] = [];
  for (const x of [minX, maxX])
    for (const [z, y] of [[minZ, low], [maxZ, high], [maxZ, high + 1.2]] as const)
      points.push(new THREE.Vector3(x, y, z));
  // About 45° down: steeper than the overview, so rows don't hide each other.
  const direction = new THREE.Vector3(0, aspect < 1 ? 1.35 : 1, 1).normalize();
  const target = new THREE.Vector3((minX + maxX) / 2, (low + high) / 2 + 0.6, (minZ + maxZ) / 2);
  // Seats at the bottom of the frame, the hall and screen ahead of them above:
  // centring left an empty band of floor behind the back row.
  return fitPose(points, direction, target, aspect, 0.7, 'bottom', leftInset);
}

/**
 * Back the camera off along `direction` until every point is in frame, then
 * re-centre and fit again. `top` leaves room for the overlays along the top.
 */
function fitPose(points: THREE.Vector3[], direction: THREE.Vector3, target: THREE.Vector3, aspect: number, top: number, anchor: 'centre' | 'bottom' = 'centre', leftInset = 0) {
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, aspect, 0.05, 500);
  // Room for the overlays: buttons and hint along the top, credit at the bottom,
  // and the section switcher down the left (`leftInset`, in screen units 0-2).
  const bottom = -0.9;
  const right = 0.94;
  const left = -0.94 + leftInset;
  const projected = new THREE.Vector3();

  const place = (distance: number) => {
    camera.position.copy(direction).multiplyScalar(distance).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    let lo = Infinity;
    let hi = -Infinity;
    let xlo = Infinity;
    let xhi = -Infinity;
    for (const p of points) {
      projected.copy(p).project(camera);
      lo = Math.min(lo, projected.y);
      hi = Math.max(hi, projected.y);
      xlo = Math.min(xlo, projected.x);
      xhi = Math.max(xhi, projected.x);
    }
    return { lo, hi, xlo, xhi };
  };

  // Back off from close in until everything fits.
  const fitDistance = () => {
    let distance = 6;
    let fit = place(distance);
    while ((fit.hi > top || fit.lo < bottom || fit.xlo < left || fit.xhi > right) && distance < 400) {
      distance *= 1.02;
      fit = place(distance);
    }
    return { distance, fit };
  };

  let { distance, fit } = fitDistance();
  for (let round = 0; round < 4; round++) {
    // Slide the aim so the hall sits in the middle of the free space, then
    // fit again (closer, now that the margins are balanced).
    const offset = anchor === 'bottom' ? fit.lo - bottom : (fit.hi + fit.lo) / 2 - (top + bottom) / 2;
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2)) * distance;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    target.addScaledVector(up, offset * halfHeight);
    // Sideways too, into the middle of the space the overlays leave free.
    if (leftInset) {
      const across = (fit.xhi + fit.xlo) / 2 - (left + right) / 2;
      const sideways = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      target.addScaledVector(sideways, across * halfHeight * aspect);
    }
    ({ distance, fit } = fitDistance());
  }
  return { position: camera.position.clone(), target };
}

function seatPose(layout: HallLayout, placement: SeatPlacement) {
  const eye = new THREE.Vector3(...placement.eye);
  // Aim a little below the middle of the picture: the screen still fits, and
  // the rows and heads in front of you (the thing people check a seat for)
  // come up into view above the seat panel at the bottom of the frame.
  const screenCentre = new THREE.Vector3(0, layout.screen.bottom + layout.screen.height * 0.42, layout.screen.z);
  // First-person trick: orbit around a point just in front of the eyes, so
  // "rotating" the camera feels like turning your head while seated.
  return { position: eye, target: eye.clone().addScaledVector(screenCentre.sub(eye).normalize(), 0.12) };
}

/* ------------------------------------------------------------------- geometry */

const merge = (parts: THREE.BufferGeometry[]) => {
  const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))!;
  parts.forEach((g) => g.dispose());
  return merged;
};


/** Floor height at a given depth (the stepped stadium risers). */
function floorAt(layout: HallLayout, z: number): number {
  let y = 0;
  for (const row of layout.rows) if (z >= row.z - HALL.rowPitch / 2) y = row.floorY;
  return y;
}

/** The film frame on the screen, painted in code (no downloaded image). */
function makeFilmFrame(): THREE.CanvasTexture {
  const w = 1912;
  const h = 800; // 2.39:1
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, h * 0.72);
  sky.addColorStop(0, '#0d1a36');
  sky.addColorStop(0.45, '#3c4c84');
  sky.addColorStop(0.8, '#e7965a');
  sky.addColorStop(1, '#ffd49a');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  // Sun with glow.
  const sun = g.createRadialGradient(w * 0.62, h * 0.66, 0, w * 0.62, h * 0.66, w * 0.16);
  sun.addColorStop(0, 'rgba(255,244,214,1)');
  sun.addColorStop(0.18, 'rgba(255,214,150,0.95)');
  sun.addColorStop(1, 'rgba(255,170,90,0)');
  g.fillStyle = sun;
  g.fillRect(0, 0, w, h);
  // Mountain ranges, far to near (deterministic shapes, no randomness).
  const ranges: [string, number, number, number][] = [
    ['#5a5a8a', 0.62, 0.09, 1.3],
    ['#2e3159', 0.7, 0.12, 2.1],
    ['#171830', 0.8, 0.1, 3.4],
  ];
  for (const [color, base, amp, freq] of ranges) {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += 8) {
      const t = x / w;
      const y = base - amp * (0.55 * Math.sin(t * Math.PI * freq + freq) + 0.3 * Math.sin(t * Math.PI * freq * 2.7) + 0.15 * Math.sin(t * Math.PI * freq * 6.1));
      g.lineTo(x, y * h);
    }
    g.lineTo(w, h);
    g.fill();
  }
  // Lake reflecting the sky.
  const lake = g.createLinearGradient(0, h * 0.82, 0, h);
  lake.addColorStop(0, '#c98a5a');
  lake.addColorStop(1, '#0d0f1e');
  g.fillStyle = lake;
  g.fillRect(0, h * 0.84, w, h * 0.16);
  // Vignette, like a real projected image.
  const vignette = g.createRadialGradient(w / 2, h / 2, h * 0.3, w / 2, h / 2, w * 0.62);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = vignette;
  g.fillRect(0, 0, w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Subtle procedural weave; shared by all seat instances and needs no download. */
function makeFabricTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#808080';
  context.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 128; i += 4) {
    context.fillStyle = i % 8 === 0 ? '#999999' : '#737373';
    context.fillRect(i, 0, 1, 128);
    context.fillStyle = '#898989';
    context.fillRect(0, i, 128, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  return texture;
}

function makeScreenGlow(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d')!;
  const glow = context.createRadialGradient(128, 128, 20, 128, 128, 128);
  glow.addColorStop(0, 'rgba(255, 194, 140, 0.24)');
  glow.addColorStop(0.55, 'rgba(255, 150, 90, 0.12)');
  glow.addColorStop(1, 'rgba(255, 150, 90, 0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, 256, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeExitSign(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 96;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#075f39'; context.fillRect(0, 0, 256, 96);
  context.strokeStyle = '#b6ffd6'; context.lineWidth = 5; context.strokeRect(3, 3, 250, 90);
  context.fillStyle = '#eafff0'; context.font = 'bold 58px Arial';
  context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText('EXIT', 128, 50);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Small repeatable relief maps give the carpet and acoustic panels depth. */
function makeSurfaceTexture(kind: 'carpet' | 'panel'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#808080';
  context.fillRect(0, 0, 128, 128);
  if (kind === 'carpet') {
    for (let y = 0; y < 128; y += 4) for (let x = 0; x < 128; x += 4) {
      const shade = 100 + ((x * 17 + y * 31) % 55);
      context.fillStyle = `rgb(${shade},${shade},${shade})`;
      context.fillRect(x + (y % 8 ? 2 : 0), y, 2, 2);
    }
  } else {
    for (let x = 0; x < 128; x += 4) {
      context.fillStyle = x % 8 ? '#777' : '#999';
      context.fillRect(x, 0, 1, 128);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(kind === 'carpet' ? 12 : 2, kind === 'carpet' ? 12 : 2);
  return texture;
}

/**
 * The light an LED strip under a step edge throws on the step below:
 * brightest at the edge (top of the texture), fading forward and at the ends.
 */
function makeStepPool(): THREE.CanvasTexture {
  const w = 128;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  const image = g.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const along = Math.abs(x - w / 2) / (w / 2);
      const forward = y / h;
      const alpha = Math.pow(1 - forward, 2.2) * Math.max(0, 1 - Math.pow(along, 4));
      const i = (y * w + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 255;
      image.data[i + 3] = Math.round(255 * alpha);
    }
  g.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Two warm spotlights from the ceiling grazing down the side curtains. */
function CurtainLights({ halfWidth, ceilingY, screenWidth }: { halfWidth: number; ceilingY: number; screenWidth: number }) {
  const inner = screenWidth / 2 + 0.2;
  const x = inner + Math.max(0.6, halfWidth - inner) / 2;
  const targets = useMemo(() => [-1, 1].map((side) => {
    const target = new THREE.Object3D();
    target.position.set(side * x, ceilingY * 0.3, 0.3);
    return target;
  }), [x, ceilingY]);
  return (
    <>
      {targets.map((target, i) => (
        <group key={i}>
          <primitive object={target} />
          <spotLight
            position={[target.position.x, ceilingY - 0.3, 3.2]}
            target={target}
            color="#ffbf85"
            intensity={45}
            distance={22}
            decay={2}
            angle={0.42}
            penumbra={0.9}
          />
        </group>
      ))}
    </>
  );
}

/* ---------------------------------------------------------------------- room */

function Auditorium({ layout, rowCategories, seated, filmEnabled, filmPaused }: {
  layout: HallLayout;
  /** Seat category of each hall row (by row index), to tint its step lights. */
  rowCategories: (HallSeat['category'] | undefined)[];
  seated: boolean;
  filmEnabled: boolean;
  filmPaused: boolean;
}) {
  const { halfWidth: hw, backZ, ceilingY, screen } = layout;
  const textures = useCinemaTextures();
  const width = hw * 2;
  const screenCentreY = screen.bottom + screen.height / 2;
  const film = useMemo(makeFilmFrame, []);
  const screenGlow = useMemo(makeScreenGlow, []);
  const exitSign = useMemo(makeExitSign, []);
  const stepPool = useMemo(makeStepPool, []);
  useEffect(() => () => stepPool.dispose(), [stepPool]);
  const carpetTexture = useMemo(() => makeSurfaceTexture('carpet'), []);
  const panelTexture = useMemo(() => makeSurfaceTexture('panel'), []);
  useEffect(() => () => film.dispose(), [film]);
  useEffect(() => () => screenGlow.dispose(), [screenGlow]);
  useEffect(() => () => exitSign.dispose(), [exitSign]);
  useEffect(() => () => { carpetTexture.dispose(); panelTexture.dispose(); }, [carpetTexture, panelTexture]);

  // Stepped floor: each row's platform runs to the next row (cross aisle
  // included) across the whole width; one merged mesh.
  const risers = useMemo(() => {
    const parts: THREE.BufferGeometry[] = [];
    layout.rows.forEach((row, i) => {
      if (row.floorY < 0.005) return;
      const from = row.z - HALL.rowPitch / 2;
      const to = i === layout.rows.length - 1 ? backZ : layout.rows[i + 1]!.z - HALL.rowPitch / 2;
      parts.push(new THREE.BoxGeometry(width, row.floorY, to - from).translate(0, row.floorY / 2, (from + to) / 2));
    });
    return parts.length ? worldUVs(merge(parts)) : null;
  }, [layout, width, backZ]);
  useEffect(() => () => risers?.dispose(), [risers]);
  const floor = useMemo(
    () => worldUVs(new THREE.PlaneGeometry(width, backZ + 0.2).rotateX(-Math.PI / 2).translate(0, 0, backZ / 2)),
    [width, backZ],
  );
  useEffect(() => () => floor.dispose(), [floor]);

  // Acoustic fabric panels down both side walls, following the stepped floor.
  const panels = useMemo(() => {
    const list: THREE.Matrix4[] = [];
    const sconces: THREE.Matrix4[] = [];
    const panelWidth = 1.7;
    let k = 0;
    for (let z = 1.2; z + panelWidth < backZ - 0.4; z += panelWidth + 0.14, k++) {
      const bottom = floorAt(layout, z + panelWidth / 2) + 1.0;
      const top = ceilingY - 0.45;
      for (const side of [-1, 1]) {
        list.push(new THREE.Matrix4().compose(
          new THREE.Vector3(side * (hw - 0.05), (bottom + top) / 2, z + panelWidth / 2),
          new THREE.Quaternion(),
          new THREE.Vector3(0.08, top - bottom, panelWidth),
        ));
        if (k % 3 === 1)
          sconces.push(new THREE.Matrix4().compose(
            new THREE.Vector3(side * (hw - 0.1), bottom + (top - bottom) * 0.3, z - 0.07),
            new THREE.Quaternion(),
            new THREE.Vector3(1, 1, 1),
          ));
      }
    }
    // One merged mesh with UVs in metres, so the linen weave keeps its real
    // scale on every panel (instancing a unit cube would stretch it).
    const geometry = worldUVs(merge(list.map((m) => new THREE.BoxGeometry().applyMatrix4(m))));
    // Each sconce throws a soft cone of light up and down the panel face.
    const washes = sconces.map((m) => new THREE.Vector3().setFromMatrixPosition(m));
    // Tall linear sconces: a brass backplate and a glowing diffuser in front.
    const plates = washes.map((p) => new THREE.Matrix4().compose(
      new THREE.Vector3(Math.sign(p.x) * (hw - 0.075), p.y, p.z), new THREE.Quaternion(), new THREE.Vector3(0.03, 0.95, 0.14)));
    const diffusers = washes.map((p) => new THREE.Matrix4().compose(
      new THREE.Vector3(Math.sign(p.x) * (hw - 0.1), p.y, p.z), new THREE.Quaternion(), new THREE.Vector3(0.045, 0.8, 0.05)));
    // Real light from up to eight of them (evenly spread), so the seats next
    // to the walls catch warm light as in a real hall. Point lights cost per
    // pixel, so not one per fixture.
    const step = Math.max(1, Math.ceil(washes.length / 8));
    const lamps = washes.filter((_, i) => i % step === 0).map((p) => new THREE.Vector3(Math.sign(p.x) * (hw - 0.7), p.y, p.z));
    return { geometry, washes, plates, diffusers, lamps };
  }, [layout, hw, backZ, ceilingY]);
  useEffect(() => () => panels.geometry.dispose(), [panels]);

  // Small LEDs on each step of every aisle. They also mark the seat category
  // of their row: warm white tinted towards the category colour, the way
  // premium halls light their recliner aisles, so the zones read at a glance
  // without painting the floor.
  const stepLights = useMemo(() => {
    const matrices: THREE.Matrix4[] = [];
    const wornCarpet: THREE.Matrix4[] = [];
    const alongFloor = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const colors: THREE.Color[] = [];
    const pools: THREE.Matrix4[] = [];
    const poolColors: THREE.Color[] = [];
    const warm = new THREE.Color(COLORS.warm);
    for (const zone of layout.zones)
      for (let r = zone.firstRow; r < zone.firstRow + zone.rowCount; r++) {
        const row = layout.rows[r]!;
        const category = rowCategories[r];
        // > 1 on purpose: unlit and not tone-mapped, so the LED blooms softly.
        const color = (category ? warm.clone().lerp(new THREE.Color(categoryColor(category)), 0.65) : warm.clone()).multiplyScalar(2.2);
        for (const x of zone.aisles) {
          const from = row.z - HALL.rowPitch / 2;
          const to = layout.rows[r + 1] ? layout.rows[r + 1]!.z - HALL.rowPitch / 2 : layout.backZ;
          wornCarpet.push(new THREE.Matrix4().compose(new THREE.Vector3(x, row.floorY + 0.003, (from + to) / 2),
            alongFloor, new THREE.Vector3(0.75, to - from, 1)));
          // A warm LED strip tucked under the step edge, across the aisle ...
          const edge = row.z - HALL.rowPitch / 2;
          const below = floorAt(layout, edge - 0.05);
          const rise = row.floorY - below;
          matrices.push(new THREE.Matrix4().compose(
            new THREE.Vector3(x, rise > 0.03 ? row.floorY - 0.018 : row.floorY + 0.006, edge - 0.006),
            new THREE.Quaternion(),
            new THREE.Vector3(0.85, 0.012, 0.012),
          ));
          colors.push(color);
          // ... and the pool of light it throws on the step below.
          pools.push(new THREE.Matrix4().compose(
            new THREE.Vector3(x, below + 0.004, edge - 0.26),
            alongFloor,
            new THREE.Vector3(1.05, 0.52, 1),
          ));
          poolColors.push(color.clone().multiplyScalar(1 / 2.2));
        }
      }
    return { matrices, colors, wornCarpet, pools, poolColors };
  }, [layout, rowCategories]);

  // Recessed downlights in a grid on the ceiling.
  const downlights = useMemo(() => {
    const list: THREE.Matrix4[] = [];
    const down = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
    for (let z = 4; z < backZ - 1; z += 3.2)
      for (let x = -hw + 2; x <= hw - 2 + 1e-6; x += (hw * 2 - 4) / 4)
        list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, ceilingY - 0.01, z), down, new THREE.Vector3(1, 1, 1)));
    return list;
  }, [hw, backZ, ceilingY]);

  // Paired surround cabinets on both side walls, plus ceiling and rear pairs.
  // These are illustrative rather than a claim of a certified sound layout.
  const speakers = useMemo(() => {
    const sides: THREE.Matrix4[] = [];
    const overhead: THREE.Matrix4[] = [];
    const rear: THREE.Matrix4[] = [];
    const make = (x: number, y: number, z: number, sx: number, sy: number, sz: number) =>
      new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));
    for (let z = 4; z < backZ - 2; z += 4.8) {
      for (const side of [-1, 1]) {
        sides.push(make(side * (hw - 0.24), ceilingY - 1.2, z, 0.42, 0.7, 0.55));
        overhead.push(make(side * hw * 0.42, ceilingY - 0.17, z, 0.6, 0.3, 0.7));
      }
    }
    for (const side of [-1, 1]) rear.push(make(side * hw * 0.48, ceilingY - 1.2, backZ - 0.25, 0.62, 0.75, 0.4));
    return { sides, overhead, rear };
  }, [hw, backZ, ceilingY]);

  // Glass rail along the front of the raised back zone (cross aisle edge).
  const rail = useMemo(() => {
    const back = layout.zones[1];
    if (!back) return null;
    const row = layout.rows[back.firstRow]!;
    return { z: row.z - HALL.rowPitch / 2, y: row.floorY };
  }, [layout]);

  // Projector beam: from the booth in the back wall to the screen.
  const beam = useMemo(() => {
    const booth = new THREE.Vector3(0, ceilingY - 1.3, backZ);
    const target = new THREE.Vector3(0, screenCentreY, screen.z);
    const length = booth.distanceTo(target);
    // A four-sided pyramid whose base is exactly the screen rectangle (a round
    // cone would draw a pale oval across the picture).
    const geometry = new THREE.ConeGeometry((screen.height / 2) * Math.SQRT2, length, 4, 1, true);
    geometry.rotateY(Math.PI / 4);
    geometry.scale(screen.width / screen.height, 1, 1);
    const quaternion = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      booth.clone().sub(target).normalize(),
    );
    return { geometry, quaternion, mid: booth.clone().add(target).multiplyScalar(0.5), booth, target };
  }, [ceilingY, backZ, screen, screenCentreY]);
  useEffect(() => () => beam.geometry.dispose(), [beam]);

  // Woven cinema carpet once the textures arrive; a plain bumpy one until then.
  // (`key` swaps the material: adding maps to a live material needs a recompile.)
  const carpetMaterial = textures ? (
    <meshStandardMaterial
      key="woven"
      map={textures.carpetPattern}
      normalMap={textures.carpetNormal}
      normalScale={[0.8, 0.8]}
      roughnessMap={textures.carpetRough}
      roughness={1}
    />
  ) : (
    <meshStandardMaterial key="plain" color={COLORS.carpet} roughness={1} bumpMap={carpetTexture} bumpScale={0.035} />
  );

  return (
    <group>
      {/* Carpeted floor and stadium risers */}
      <mesh geometry={floor}>{carpetMaterial}</mesh>
      {risers && <mesh geometry={risers}>{carpetMaterial}</mesh>}

      {/* Walls and ceiling face inwards only, so the overview can see in. */}
      <mesh position={[0, ceilingY / 2, -0.05]}>
        <planeGeometry args={[width, ceilingY]} />
        <meshStandardMaterial color="#0b0a0b" roughness={1} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * hw, ceilingY / 2, backZ / 2]} rotation-y={(-side * Math.PI) / 2}>
          <planeGeometry args={[backZ + 0.1, ceilingY]} />
          <meshStandardMaterial color={COLORS.wall} roughness={1} />
        </mesh>
      ))}
      <mesh position={[0, ceilingY / 2, backZ]} rotation-y={Math.PI}>
        <planeGeometry args={[width, ceilingY]} />
        <meshStandardMaterial color={COLORS.wall} roughness={1} />
      </mesh>
      <mesh position={[0, ceilingY, backZ / 2]} rotation-x={Math.PI / 2}>
        <planeGeometry args={[width, backZ]} />
        <meshStandardMaterial color={COLORS.ceiling} roughness={1} />
      </mesh>

      <mesh geometry={panels.geometry}>
        {textures ? (
          <meshStandardMaterial key="linen" color={COLORS.panel} roughness={0.95} normalMap={textures.linenNormal} normalScale={[0.9, 0.9]} />
        ) : (
          <meshStandardMaterial key="plain" color={COLORS.panel} roughness={0.95} bumpMap={panelTexture} bumpScale={0.02} />
        )}
      </mesh>
      <WallWashes fixtures={panels.washes} wallX={hw - 0.095} />
      <Instances matrices={panels.plates}>
        <boxGeometry />
        <meshStandardMaterial color="#9c7a4c" metalness={0.85} roughness={0.32} />
      </Instances>
      <Instances matrices={panels.diffusers}>
        <boxGeometry />
        {/* > 1 and not tone-mapped: the diffuser glows and blooms. */}
        <meshBasicMaterial color={new THREE.Color('#ffc98f').multiplyScalar(3)} toneMapped={false} fog={false} />
      </Instances>
      {panels.lamps.map((p) => (
        <pointLight key={`${p.x}:${p.z}`} position={p} color="#ffb877" intensity={5} distance={9} decay={2} />
      ))}
      <Instances matrices={stepLights.matrices} colors={stepLights.colors}>
        <boxGeometry />
        <meshBasicMaterial toneMapped={false} fog={false} />
      </Instances>
      <Instances matrices={stepLights.pools} colors={stepLights.poolColors}>
        <planeGeometry />
        <meshBasicMaterial map={stepPool} transparent opacity={0.6} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false} />
      </Instances>
      <Instances matrices={stepLights.wornCarpet}>
        <planeGeometry />
        <meshBasicMaterial map={screenGlow} color="#ab998f" transparent opacity={0.3} depthWrite={false} />
      </Instances>
      <Instances matrices={downlights}>
        <circleGeometry args={[0.11, 16]} />
        <meshBasicMaterial color={new THREE.Color('#ffe7c4').multiplyScalar(2.4)} toneMapped={false} fog={false} />
      </Instances>
      {/* The overview camera looks in from above the ceiling and just behind
          the back wall (both only face inwards), so ceiling and back-wall
          fittings would hang in front of the lens: show them only from a
          seat, where they sit overhead and behind you as they should. */}
      {[speakers.sides, seated ? speakers.overhead : [], seated ? speakers.rear : []].map((matrices, index) => <Instances key={index} matrices={matrices}>
        <boxGeometry />
        <meshStandardMaterial color="#353235" roughness={0.8} metalness={0.15} />
      </Instances>)}

      {/* Screen: black masking, the film frame, and a low stage under it */}
      <mesh position={[0, screenCentreY, screen.z - 0.03]}>
        <planeGeometry args={[screen.width * 1.3, screen.height * 1.6]} />
        <meshBasicMaterial map={screenGlow} color={new THREE.Color(1.6, 1.6, 1.6)} transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false} />
      </mesh>
      <mesh position={[0, screenCentreY, screen.z - 0.02]}>
        <planeGeometry args={[screen.width + 0.7, screen.height + 0.7]} />
        <meshBasicMaterial color="#030303" />
      </mesh>
      <ScreenHaze width={screen.width} height={screen.height} centre={[0, screenCentreY, screen.z]} />
      <FilmScreen
        width={screen.width}
        height={screen.height}
        position={[0, screenCentreY, screen.z]}
        still={film}
        enabled={filmEnabled}
        paused={filmPaused}
      />
      <mesh position={[0, 0.3, 0.9]}>
        <boxGeometry args={[width, 0.6, 1.8]} />
        <meshStandardMaterial color="#141214" roughness={0.9} />
      </mesh>
      <CurtainLights halfWidth={hw} ceilingY={ceilingY} screenWidth={screen.width} />
      <Curtains
        halfWidth={hw}
        ceilingY={ceilingY}
        screenWidth={screen.width}
        screenTop={screen.bottom + screen.height}
        stageTop={0.6}
      />

      {/* Inward-facing acoustic exit doors, push bars and illuminated signs. */}
      {[-1, 1].flatMap((side) => [2.4, backZ - 1.8].map((z) => {
        const floor = floorAt(layout, z);
        return <group key={`${side}-${z}`} position={[side * (hw - 0.17), floor, z]} rotation-y={-side * Math.PI / 2}>
          <mesh position={[0, 1.1, 0]}><boxGeometry args={[1.15, 2.2, 0.12]} /><meshStandardMaterial color="#403735" roughness={0.8} /></mesh>
          <mesh position={[0, 1.05, 0.075]}><boxGeometry args={[0.82, 0.045, 0.045]} /><meshStandardMaterial color="#a79b86" metalness={0.65} roughness={0.35} /></mesh>
          <mesh position={[0, 2.48, 0.08]}><planeGeometry args={[0.72, 0.27]} /><meshBasicMaterial map={exitSign} toneMapped={false} /></mesh>
        </group>;
      }))}

      {rail && (
        <group position={[0, rail.y, rail.z]}>
          <mesh position={[0, 0.45, 0]}>
            <boxGeometry args={[width - HALL.sideAisle * 2, 0.9, 0.02]} />
            <meshStandardMaterial color="#9fb6c9" transparent opacity={0.16} roughness={0.1} metalness={0.2} />
          </mesh>
          <mesh position={[0, 0.92, 0]}>
            <boxGeometry args={[width - HALL.sideAisle * 2, 0.05, 0.07]} />
            <meshStandardMaterial color="#4a4648" roughness={0.4} metalness={0.7} />
          </mesh>
        </group>
      )}

      {/* Projector port (seat view only, see the speakers above) and its faint beam */}
      {seated && (
        <mesh position={[beam.booth.x, beam.booth.y, backZ - 0.14]}>
          <boxGeometry args={[1.25, 0.8, 0.24]} />
          <meshStandardMaterial color="#343033" roughness={0.75} />
        </mesh>
      )}
      <mesh position={[beam.booth.x, beam.booth.y, backZ - 0.27]} rotation-y={Math.PI}>
        <planeGeometry args={[0.9, 0.5]} />
        <meshBasicMaterial color="#c8aa80" toneMapped={false} />
      </mesh>
      <mesh geometry={beam.geometry} position={beam.mid} quaternion={beam.quaternion}>
        <meshBasicMaterial color="#cfe0ff" transparent opacity={0.012} depthWrite={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} fog={false} />
      </mesh>
      <BeamDust
        booth={beam.booth}
        target={beam.target}
        halfWidth={screen.width / 2}
        halfHeight={screen.height / 2}
        frozen={!filmEnabled || filmPaused}
      />
    </group>
  );
}

/** Many copies of one small mesh in a single draw call. */
function Instances({ matrices, colors, children }: { matrices: THREE.Matrix4[]; colors?: THREE.Color[]; children: React.ReactNode }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    if (colors) {
      colors.forEach((c, i) => mesh.setColorAt(i, c));
      mesh.instanceColor!.needsUpdate = true;
    }
  }, [matrices, colors]);
  if (!matrices.length) return null;
  return (
    <instancedMesh key={matrices.length} ref={ref} args={[undefined, undefined, matrices.length]}>
      {children}
    </instancedMesh>
  );
}

/* --------------------------------------------------------------------- seats */

interface SeatsProps {
  suggested: ReadonlySet<string>;
  /** Free seats in the best-view zone get a gold status dot. */
  best: ReadonlySet<string>;
  arrivals: ReadonlyMap<string, number>;
  reducedMotion: boolean;
  seats: HallSeat[];
  layout: HallLayout;
  selected: Set<string>;
  own: Set<string>;
  focusedId: string | null;
  onHover: (index: number | null) => void;
  onPick: (index: number) => void;
}

/** A category sign drawn on a canvas: dark plate, coloured border, white caps. */
function makeLabelTexture(text: string, color: string): { texture: THREE.CanvasTexture; aspect: number } {
  const scale = 2; // render at 2x for crisp text
  const font = `700 ${22 * scale}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  context.font = font;
  const label = text.toUpperCase();
  const width = Math.ceil(context.measureText(label).width + 44 * scale);
  const height = 52 * scale;
  canvas.width = width;
  canvas.height = height;
  context.fillStyle = 'rgba(20,18,18,0.92)';
  context.fillRect(0, 0, width, height);
  context.strokeStyle = color;
  context.lineWidth = 3 * scale;
  context.strokeRect(1.5 * scale, 1.5 * scale, width - 3 * scale, height - 3 * scale);
  context.font = font;
  context.fillStyle = '#f6f1e7';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, width / 2, height / 2 + scale);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, aspect: width / height };
}

/** A sign that always faces the camera and draws on top of the seats. */
function CategorySign({ text, color, position }: { text: string; color: string; position: [number, number, number] }) {
  const sign = useMemo(() => makeLabelTexture(text, color), [text, color]);
  useEffect(() => () => sign.texture.dispose(), [sign]);
  // Constant size on screen (like a map label), not shrinking with distance:
  // with sizeAttenuation off, the scale is a fraction of the view height.
  const height = 0.042;
  return (
    <sprite position={position} scale={[height * sign.aspect, height, 1]} renderOrder={10}>
      <spriteMaterial map={sign.texture} depthTest={false} transparent toneMapped={false} sizeAttenuation={false} fog={false} />
    </sprite>
  );
}

/** Vertical fade for the beacon: bright at the seat, gone at the top. */
function makeBeaconTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const fade = ctx.createLinearGradient(0, 0, 0, 128);
  fade.addColorStop(0, 'rgba(255,255,255,0)');
  fade.addColorStop(0.7, 'rgba(255,255,255,.55)');
  fade.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 4, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const BEACON_HEIGHT = 7;

function PickMarkers({ yours, suggested, layout, focused, seats }: {
  yours: Set<string>; suggested: HallSeat[]; layout: HallLayout; focused: string | null; seats: HallSeat[];
}) {
  const labels = useMemo(() => {
    const group = makeLabelTexture('◇', '#ffd99b');
    return { group };
  }, []);
  useEffect(() => () => { labels.group.texture.dispose(); }, [labels]);
  // Your seats: a column of light over each, and a name tag that stays the
  // same size on screen however far out you zoom (sizeAttenuation off), so a
  // booked seat is the first thing you see in the whole-hall view.
  const beacon = useMemo(() => ({ texture: makeBeaconTexture(), geometry: new THREE.CylinderGeometry(0.26, 0.26, BEACON_HEIGHT, 16, 1, true) }), []);
  useEffect(() => () => { beacon.texture.dispose(); beacon.geometry.dispose(); }, [beacon]);
  const tags = useMemo(() => {
    const result = new Map<string, ReturnType<typeof makeLabelTexture>>();
    for (const seat of seats) if (yours.has(seat.id)) result.set(seat.id, makeLabelTexture(`Your seat ${seat.row}${seat.number}`, SEAT_COLORS.mine));
    return result;
  }, [seats, yours]);
  useEffect(() => () => { for (const tag of tags.values()) tag.texture.dispose(); }, [tags]);

  return [...new Set([...yours, ...suggested.map(s => s.id)])].map(id => {
    const seat = layout.seats.get(id);
    if (!seat || id === focused) return null;
    const tag = tags.get(id);
    if (yours.has(id) && tag) {
      // Hidden from the seat view (focused set): you'd be inside the beam.
      if (focused) return null;
      const [x, y, z] = seat.position;
      const tagHeight = 0.046;
      return <group key={id}>
        <mesh geometry={beacon.geometry} position={[x, y + PIP_HEIGHT + BEACON_HEIGHT / 2 + 0.25, z]} raycast={() => null} renderOrder={2}>
          <meshBasicMaterial map={beacon.texture} color={PIP.mine} transparent opacity={0.8} blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} fog={false} />
        </mesh>
        <sprite position={[x, y + PIP_HEIGHT + 0.75, z]} center={new THREE.Vector2(0.5, 0)} scale={[tagHeight * tag.aspect, tagHeight, 1]} raycast={() => null} renderOrder={3}>
          <spriteMaterial map={tag.texture} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} fog={false} />
        </sprite>
      </group>;
    }
    if (yours.has(id)) return null;
    const label = labels.group;
    const width = 0.18;
    return <sprite key={id} position={[seat.eye[0], seat.eye[1] + 0.23, seat.eye[2]]} scale={[width, width / label.aspect, 1]} raycast={() => null}>
      <spriteMaterial map={label.texture} color="#ffd99b" transparent depthWrite={false} toneMapped={false} fog={false} />
    </sprite>;
  });
}

/**
 * Friends in your booking party. Each friend's picks get a column of light in
 * their colour with their name over it (constant size on screen, like your
 * own seats), and the seat they are pointing at right now gets a small
 * floating tag, so you can watch the group look around the hall together.
 */
function PartyMarkers({ party, layout, focused, seats }: { party: PartyMember[]; layout: HallLayout; focused: string | null; seats: HallSeat[] }) {
  const beacon = useMemo(() => ({ texture: makeBeaconTexture(), geometry: new THREE.CylinderGeometry(0.22, 0.22, BEACON_HEIGHT, 16, 1, true) }), []);
  useEffect(() => () => { beacon.texture.dispose(); beacon.geometry.dispose(); }, [beacon]);
  // One tag per (friend, seat) and one "looking" tag per friend. Keyed by
  // text and colour, so moving a cursor reuses tags instead of redrawing.
  const tagKey = party.map(member => `${member.name}|${member.color}|${member.picks.join('.')}`).join(',');
  const tags = useMemo(() => {
    const result = new Map<string, ReturnType<typeof makeLabelTexture>>();
    for (const member of party) {
      result.set(`look:${member.id}`, makeLabelTexture(`◉ ${member.name}`, member.color));
      // One name tag per friend, over their first seat, listing them all:
      // tags on neighbouring seats would sit on top of each other.
      const labels = member.picks.flatMap(id => { const seat = seats.find(item => item.id === id); return seat ? [`${seat.row}${seat.number}`] : []; });
      if (labels.length) result.set(`pick:${member.id}:${member.picks[0]}`, makeLabelTexture(`${member.name} ${labels.join(' ')}`, member.color));
    }
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagKey, layout, seats.length]);
  useEffect(() => () => { for (const tag of tags.values()) tag.texture.dispose(); }, [tags]);
  if (focused) return null; // in a seat view the markers would fill the screen

  return <>{party.flatMap(member => {
    const nodes = member.picks.flatMap(id => {
      const seat = layout.seats.get(id);
      const tag = tags.get(`pick:${member.id}:${id}`);
      if (!seat) return [];
      const [x, y, z] = seat.position;
      const height = 0.04;
      return [<group key={`${member.id}:${id}`}>
        <mesh geometry={beacon.geometry} position={[x, y + PIP_HEIGHT + BEACON_HEIGHT / 2 + 0.25, z]} raycast={() => null} renderOrder={2}>
          <meshBasicMaterial map={beacon.texture} color={member.color} transparent opacity={0.75} blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} fog={false} />
        </mesh>
        {tag && <sprite position={[x, y + PIP_HEIGHT + 0.75, z]} center={new THREE.Vector2(0.5, 0)} scale={[height * tag.aspect, height, 1]} raycast={() => null} renderOrder={3}>
          <spriteMaterial map={tag.texture} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} fog={false} />
        </sprite>}
      </group>];
    });
    const looking = member.looking ? layout.seats.get(member.looking) : undefined;
    const look = tags.get(`look:${member.id}`);
    if (looking && look && !member.picks.includes(member.looking!)) {
      const height = 0.032;
      nodes.push(<sprite key={`${member.id}:look`} position={[looking.eye[0], looking.eye[1] + 0.32, looking.eye[2]]} center={new THREE.Vector2(0.5, 0)} scale={[height * look.aspect, height, 1]} raycast={() => null} renderOrder={4}>
        <spriteMaterial map={look.texture} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} fog={false} />
      </sprite>);
    }
    return nodes;
  })}</>;
}

/**
 * Where each seat category begins: a pair of thin inlay lines set into the
 * carpet in front of its first row (always there, like real carpet), and a
 * sign per category (overview only). Together with the tinted aisle step
 * lights this replaces painting whole rows, which looked like a floor plan
 * rather than a cinema.
 *
 * The signs are sprites inside the 3D scene rather than HTML overlays: an
 * HTML overlay is a separate React root, and React development mode's
 * mount-unmount-mount check could leave one of them empty.
 */
function CategoryBands({ seats, layout, hidden }: { seats: HallSeat[]; layout: HallLayout; hidden: boolean }) {
  const narrow = useThree(state => state.size.width < 540);
  const bands = new Map<string, { category: string; row: number; min: number; max: number }>();
  for (const seat of seats) {
    const place = layout.seats.get(seat.id);
    if (!place) continue;
    const key = `${seat.category}:${place.hallRow}`;
    const band = bands.get(key);
    if (band) { band.min = Math.min(band.min, place.position[0]); band.max = Math.max(band.max, place.position[0]); }
    else bands.set(key, { category: seat.category, row: place.hallRow, min: place.position[0], max: place.position[0] });
  }
  const all = [...bands.values()];
  const labels = [...new Set(all.map((band) => band.category))].map((category) => {
    const rows = all.filter((band) => band.category === category).sort((a, b) => a.row - b.row);
    return rows[Math.floor(rows.length / 2)]!;
  });
  // A category starts on a row whose row in front holds a different category.
  const rowHas = (row: number, category: string) => all.some((band) => band.row === row && band.category === category);
  const starts = all.filter((band) => !rowHas(band.row - 1, band.category));
  return <group>
    {starts.flatMap((band) => {
      const row = layout.rows[band.row]!;
      const color = categoryColor(band.category);
      // Just behind the step edge (the aisle LEDs sit on the edge itself).
      const z = row.z - HALL.rowPitch / 2 + 0.12;
      return [0, 0.07].map((offset) => (
        <mesh
          key={`${band.category}:${band.row}:${offset}`}
          position={[(band.min + band.max) / 2, row.floorY + 0.004, z + offset]}
          rotation-x={-Math.PI / 2}
          raycast={() => null}
        >
          <planeGeometry args={[band.max - band.min + 0.7, 0.025]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.35} metalness={0.4} roughness={0.45} />
        </mesh>
      ));
    })}
    <group visible={!hidden && !narrow}>
    {labels.map((band) => {
      const row = layout.rows[band.row]!;
      return <CategorySign
        key={band.category}
        text={categoryLabel(band.category)}
        color={categoryColor(band.category)}
        position={[(band.min + band.max) / 2, row.floorY + 1.5, row.z]}
      />;
    })}
    </group>
  </group>;
}

/** The tinted, clickable part of each model, in its real-world material. */
const lightPicks: THREE.Material['onBeforeCompile'] = shader => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
    #include <emissivemap_fragment>
    #ifdef USE_COLOR
      // The lime instance tint identifies picks in both textured and fallback materials.
      totalEmissiveRadiance += vColor.rgb * 0.75 * smoothstep(0.035, 0.12, vColor.g - vColor.r);
    #endif
  `);
};

// One uniform per seat model, shared by its upholstery and trim. Only the
// hovered instance emits light; no duplicate meshes or additional draw calls.
function seatHighlight(hover: THREE.IUniform<number>, picks = false, quilted = false): THREE.Material['onBeforeCompile'] {
  return (shader, renderer) => {
    if (quilted) quiltLeather(shader);
    if (picks) lightPicks(shader, renderer);
    shader.uniforms.hoveredSeat = hover;
    shader.vertexShader = `uniform float hoveredSeat;\nvarying float vSeatHover;\n${shader.vertexShader}`
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vSeatHover = float(gl_InstanceID) == hoveredSeat ? 1.0 : 0.0;
      `);
    shader.fragmentShader = `varying float vSeatHover;\n${shader.fragmentShader}`
      .replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        // Visible even with mobile post-processing disabled; bloom adds a
        // soft halo at higher quality. Keep the surface shading underneath.
        // Close up a flat glow would hide the chair, so there it gathers on the
        // edges and in the folds that turn away from the viewer.
        float seatEdge = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
        float seatGlow = mix(0.22 + 1.1 * seatEdge * seatEdge, 1.8, smoothstep(2.0, 7.0, length(vViewPosition)));
        totalEmissiveRadiance += vec3(1.0, 0.55, 0.12) * seatGlow * vSeatHover;
      `);
  };
}

function upholsteryMaterial(batch: Batch, textures: CinemaTextures | null, fallbackWeave: THREE.Texture, hover: THREE.IUniform<number>) {
  const t = textures?.seat;
  const highlight = seatHighlight(hover, true);
  const kind = kindOf(batch);
  // From a distance the weave's relief and the fibres' sheen are smaller than
  // a pixel, but still cost as much to work out: keep only the colour.
  if (isFar(batch) && t)
    return <meshStandardMaterial onBeforeCompile={highlight} key="far" vertexColors map={kind === 'recliner' ? t.leatherColor : t.fabricColor} roughness={kind === 'recliner' ? 0.6 : 0.9} />;
  switch (kind) {
    case 'classic':
    case 'prime':
    case 'premium':
      // Heathered weave: matt, with a faint soft rim of sheen from the fibres.
      // `vertexColors`: the contact shadows painted into the chair (cinema-chair.ts).
      return t
        ? <meshPhysicalMaterial onBeforeCompile={highlight} key="fabric" vertexColors map={t.fabricColor} roughness={0.94} normalMap={t.fabricNormal} normalScale={[0.6, 0.6]} sheen={0.5} sheenRoughness={0.6} sheenColor="#c98a90" />
        : <meshStandardMaterial onBeforeCompile={highlight} key="plain" vertexColors roughness={0.94} bumpMap={fallbackWeave} bumpScale={0.012} />;
    case 'recliner':
      // Pebble-grain leather with a light protective top coat, quilted in
      // diamonds. (three reuses a shader when the code that edits it looks the
      // same, so the quilted one needs a name of its own.)
      return t
        ? <meshPhysicalMaterial onBeforeCompile={seatHighlight(hover, true, true)} customProgramCacheKey={() => 'quilted'} key="leather" vertexColors map={t.leatherColor} roughness={0.95} roughnessMap={t.leatherRough} normalMap={t.leatherNormal} normalScale={[0.85, 0.85]} clearcoat={0.3} clearcoatRoughness={0.45} />
        : <meshPhysicalMaterial onBeforeCompile={highlight} key="plain" vertexColors roughness={0.55} clearcoat={0.25} clearcoatRoughness={0.45} />;
  }
}

/** Everything else on the model: satin plastic, steel, slate. The colours are in the vertices. */
function trimMaterial(hover: THREE.IUniform<number>) {
  return <meshStandardMaterial onBeforeCompile={seatHighlight(hover)} vertexColors roughness={0.48} metalness={0} />;
}

/**
 * Seats are drawn in batches: each kind has a detailed model for the seats
 * around the camera and a light one for the rest of the hall.
 */
type Batch = SeatKind | `${SeatKind}-far`;
const BATCHES: Batch[] = SEAT_KINDS.flatMap((kind): Batch[] => [kind, `${kind}-far`]);
const isFar = (batch: Batch) => batch.endsWith('-far');
const kindOf = (batch: Batch) => batch.replace('-far', '') as SeatKind;
const NEAR_METRES = 6.5;

/**
 * All seats, drawn with one pair of instanced meshes per batch: at most
 * sixteen draw calls for the whole hall. Instance
 * ids are local to each model's mesh; `groups` maps them back to seat indices.
 */
function SeatInstances({ seats, layout, selected, own, suggested, best, focusedId, onHover, onPick, arrivals, reducedMotion }: SeatsProps) {
  const models = useMemo(() => {
    const near = makeSeatModels();
    const far = makeSeatModels(true);
    const result = Object.fromEntries(BATCHES.map((batch) => [batch, isFar(batch) ? far[kindOf(batch)] : near[kindOf(batch)]])) as Record<Batch, SeatModel>;
    for (const kind of BATCHES) {
      // Reject rays outside each part's bounds before checking its triangles.
      // Picking uses the rendered geometry, with no oversized proxy volumes.
      result[kind].upholstery.computeBoundingBox();
      result[kind].trim.computeBoundingBox();
    }
    return result;
  }, []);
  const fallbackWeave = useMemo(makeFabricTexture, []);
  const textures = useCinemaTextures();
  const upholstery = useRef<Partial<Record<Batch, THREE.InstancedMesh | null>>>({});
  const trim = useRef<Partial<Record<Batch, THREE.InstancedMesh | null>>>({});
  const hovered = useRef<number | null>(null);
  const hoverUniforms = useMemo<Record<Batch, THREE.IUniform<number>>>(() => ({
    ...Object.fromEntries(BATCHES.map((batch) => [batch, { value: -1 }])) as Record<Batch, THREE.IUniform<number>>,
  }), []);
  const invalidate = useThree((state) => state.invalidate);
  const gl = useThree((state) => state.gl);
  useEffect(() => () => {
    for (const kind of BATCHES) { models[kind].upholstery.dispose(); models[kind].trim.dispose(); }
  }, [models]);
  useEffect(() => () => fallbackWeave.dispose(), [fallbackWeave]);

  // Which seats are close enough to the camera to need the detailed model.
  const [near, setNear] = useState<ReadonlySet<string>>(() => new Set());
  const measured = useRef<{ at: THREE.Vector3; layout: HallLayout } | null>(null);
  useFrame(({ camera }) => {
    const last = measured.current;
    if (last && last.layout === layout && last.at.distanceToSquared(camera.position) < 1) return;
    measured.current = { at: camera.position.clone(), layout };
    const next = new Set<string>();
    for (const [id, { position: [x, y, z] }] of layout.seats)
      if ((camera.position.x - x) ** 2 + (camera.position.y - y - 0.6) ** 2 + (camera.position.z - z) ** 2 < NEAR_METRES ** 2) next.add(id);
    if (next.size !== near.size || [...next].some((id) => !near.has(id))) setNear(next);
  });

  // Seat indices per model, in instance order, and how many of each kind.
  const groups = useMemo(() => {
    const result = Object.fromEntries(BATCHES.map((batch) => [batch, [] as number[]])) as Record<Batch, number[]>;
    seats.forEach((seat, i) => {
      const kind = seatKind(seat.category);
      const batch: Batch = near.has(seat.id) ? kind : `${kind}-far`;
      result[batch].push(i);
    });
    return result;
  }, [seats, near]);
  // Where each seat index sits in its batch.
  const slots = useMemo(() => {
    const result = new Map<number, { batch: Batch; local: number }>();
    for (const batch of BATCHES) groups[batch].forEach((index, local) => result.set(index, { batch, local }));
    return result;
  }, [groups]);

  // Positions: when the layout changes or you sit down somewhere.
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    for (const kind of BATCHES) {
      const meshes = [upholstery.current[kind], trim.current[kind]].filter((m): m is THREE.InstancedMesh => !!m);
      if (!meshes.length) continue;
      groups[kind].forEach((seatIndex, i) => {
        const seat = seats[seatIndex]!;
        const p = layout.seats.get(seat.id);
        if (!p) return;
        dummy.position.set(...p.position);
        dummy.rotation.set(0, p.rotationY, 0);
        // Hide the seat you are sitting in, so it never clips into the camera.
        dummy.scale.setScalar(seat.id === focusedId ? 0 : 1);
        dummy.updateMatrix();
        for (const m of meshes) m.setMatrixAt(i, dummy.matrix);
      });
      for (const m of meshes) {
        // Buffers hold every seat of the kind; only this batch's are drawn.
        m.count = groups[kind].length;
        m.visible = m.count > 0;
        m.instanceMatrix.needsUpdate = true;
        // Raycasting uses the bounding sphere of all instances; refresh it.
        m.computeBoundingSphere();
      }
    }
    invalidate();
  }, [seats, groups, layout, focusedId, invalidate]);

  // Status dots have one instance per seat, in seat order.
  const pips = useRef<THREE.InstancedMesh>(null);
  const pipGeometry = useMemo(() => new THREE.CircleGeometry(PIP_RADIUS, 24), []);
  useEffect(() => () => pipGeometry.dispose(), [pipGeometry]);

  const pipMatrix = useCallback((dummy: THREE.Object3D, seat: HallSeat, scale: number) => {
    const p = layout.seats.get(seat.id);
    if (!p) return false;
    dummy.position.set(p.position[0], p.position[1] + PIP_HEIGHT, p.position[2]);
    // Upright and tipped back towards the overview camera behind the hall.
    dummy.rotation.set(-0.55, p.rotationY, 0, 'YXZ');
    dummy.scale.setScalar(focusedId ? 0 : scale);
    dummy.updateMatrix();
    return true;
  }, [layout, focusedId]);
  const pipScale = useCallback((seat: HallSeat, hover: boolean) => {
    if (hover) return 1.5;
    if (selected.has(seat.id) || own.has(seat.id)) return 1.7;
    return seat.state === 'available' ? 1 : 0.62;
  }, [selected, own]);

  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    const dots = pips.current;
    if (!dots) return;
    seats.forEach((seat, i) => {
      if (pipMatrix(dummy, seat, pipScale(seat, false))) dots.setMatrixAt(i, dummy.matrix);
    });
    dots.instanceMatrix.needsUpdate = true;
    dots.computeBoundingSphere();
    invalidate();
  }, [seats, layout, focusedId, pipMatrix, pipScale, invalidate]);

  const baseColor = useCallback((seat: HallSeat) => {
    if (selected.has(seat.id) || own.has(seat.id)) return COLORS.mine;
    if (seat.state !== 'available') return COLORS.taken;
    return suggested.has(seat.id) ? COLORS.suggested : COLORS.available;
  }, [selected, own, suggested]);
  const pipColor = useCallback((seat: HallSeat, hover: boolean, out: THREE.Color) => {
    if (hover) return out.copy(seat.state === 'available' || selected.has(seat.id) || own.has(seat.id) ? COLORS.white : PIP.takenHover);
    if (selected.has(seat.id) || own.has(seat.id)) return out.copy(PIP.mine);
    if (seat.state !== 'available') return out.copy(PIP.taken);
    return out.copy(suggested.has(seat.id) ? PIP.suggested : best.has(seat.id) ? PIP.best : PIP.available);
  }, [selected, own, suggested, best]);
  const paint = useCallback(() => {
    const color = new THREE.Color();
    const dots = pips.current;
    if (dots) {
      seats.forEach((seat, i) => dots.setColorAt(i, pipColor(seat, i === hovered.current, color)));
      if (dots.instanceColor) {
        dots.instanceColor.clearUpdateRanges();
        dots.instanceColor.needsUpdate = true;
      }
    }
    for (const kind of BATCHES) {
      const mesh = upholstery.current[kind];
      if (!mesh) continue;
      groups[kind].forEach((seatIndex, i) => {
        const seat = seats[seatIndex]!;
        color.copy(baseColor(seat));
        if (seatIndex === hovered.current) color.lerp(COLORS.white, 0.35);
        mesh.setColorAt(i, color);
      });
      if (mesh.instanceColor) {
        mesh.instanceColor.clearUpdateRanges();
        mesh.instanceColor.needsUpdate = true;
      }
    }
    invalidate();
  }, [seats, groups, baseColor, pipColor, invalidate]);
  useLayoutEffect(paint, [paint]);
  const fading = useRef<{ seat: number; local: number; kind: Batch; start: number }[]>([]);
  useLayoutEffect(() => {
    const now = performance.now() / 1000;
    fading.current = [];
    if (reducedMotion || !arrivals.size) return;
    for (const kind of BATCHES) groups[kind].forEach((index, local) => {
      const seat = seats[index]!;
      const start = arrivals.get(seat.id);
      if (start !== undefined && now - start < 0.7 && seat.state !== 'available' && !own.has(seat.id) && !selected.has(seat.id))
        fading.current.push({ seat: index, local, kind, start });
    });
    invalidate();
  }, [arrivals, groups, seats, reducedMotion, own, selected, invalidate]);
  const fadeColor = useMemo(() => new THREE.Color(), []);
  useFrame(() => {
    if (!fading.current.length) return;
    const now = performance.now() / 1000;
    fading.current = fading.current.filter(({ seat, local, kind, start }) => {
      const mesh = upholstery.current[kind];
      if (!mesh?.instanceColor) return false;
      const t = Math.min(1, (now - start) / 0.7);
      fadeColor.copy(COLORS.available).lerp(COLORS.taken, t).lerp(COLORS.white, 0.36 * Math.sin(Math.PI * t));
      if (seat === hovered.current) fadeColor.lerp(COLORS.white, 0.35);
      mesh.setColorAt(local, fadeColor);
      mesh.instanceColor.needsUpdate = true;
      return t < 1;
    });
  });

  const setHover = (index: number | null) => {
    if (hovered.current === index) return;
    const previous = hovered.current;
    hovered.current = index;
    for (const kind of BATCHES) {
      hoverUniforms[kind].value = index !== null && slots.get(index)?.batch === kind ? slots.get(index)!.local : -1;
    }
    gl.domElement.style.cursor = index === null ? '' : 'pointer';
    onHover(index);
    // Only the old and new hover need recolouring, not every seat in the hall.
    const dots = pips.current;
    const dummy = new THREE.Object3D();
    const dotColor = new THREE.Color();
    for (const seatIndex of [previous, index]) {
      if (seatIndex === null) continue;
      const seat = seats[seatIndex];
      if (!seat) continue;
      if (dots) {
        const hover = seatIndex === index;
        dots.setColorAt(seatIndex, pipColor(seat, hover, dotColor));
        if (pipMatrix(dummy, seat, pipScale(seat, hover))) dots.setMatrixAt(seatIndex, dummy.matrix);
        dots.instanceMatrix.needsUpdate = true;
        if (dots.instanceColor) dots.instanceColor.needsUpdate = true;
      }
      const slot = slots.get(seatIndex);
      const mesh = slot && upholstery.current[slot.batch];
      if (!slot || !mesh) continue;
      const localIndex = slot.local;
      const color = baseColor(seat).clone();
      if (seatIndex === index) color.lerp(COLORS.white, 0.35);
      mesh.setColorAt(localIndex, color);
      if (mesh.instanceColor) {
        mesh.instanceColor.addUpdateRange(localIndex * 3, 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }
    invalidate();
  };
  useEffect(() => () => { gl.domElement.style.cursor = ''; }, [gl]);

  // Camera/layout changes and refreshed instance ordering invalidate the
  // last pointer hit: clear its highlight and tooltip together.
  useEffect(() => {
    for (const kind of BATCHES) hoverUniforms[kind].value = -1;
    if (hovered.current === null) return;
    hovered.current = null;
    gl.domElement.style.cursor = '';
    onHover(null);
    paint();
  }, [focusedId, groups, layout]);

  const seatEvents = (members?: readonly number[]) => {
    const indexFor = (instanceId: number | undefined) => {
      const index = instanceId === undefined ? undefined : members ? members[instanceId] : instanceId;
      return index === undefined || !seats[index] || seats[index].id === focusedId ? null : index;
    };
    return {
      onPointerMove: (e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        setHover(indexFor(e.instanceId));
      },
      onPointerOut: () => setHover(null),
      onClick: (e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        const index = indexFor(e.instanceId);
        // Ignore the click that ends a drag-to-rotate.
        if (e.delta > 6 || index === null) return;
        onPick(index);
      },
    };
  };

  return (
    <>
      {BATCHES.map((kind) => {
        const members = groups[kind];
        const capacity = groups[kindOf(kind)].length + groups[`${kindOf(kind)}-far`].length;
        return capacity > 0 && (
          // A different seat count needs new buffers.
          <group key={`${kind}:${capacity}`}>
            <instancedMesh
              ref={(mesh) => { upholstery.current[kind] = mesh; }}
              args={[models[kind].upholstery, undefined, capacity]}
              {...seatEvents(members)}
            >
              {upholsteryMaterial(kind, textures, fallbackWeave, hoverUniforms[kind])}
            </instancedMesh>
            <instancedMesh ref={(mesh) => { trim.current[kind] = mesh; }} args={[models[kind].trim, undefined, capacity]} {...seatEvents(members)}>
              {trimMaterial(hoverUniforms[kind])}
            </instancedMesh>
          </group>
        );
      })}
      {/* Status dots: what the overview reads from, whatever the lighting does
          to the upholstery. Unlit, so haze, grade and shadow can't mute them. */}
      <instancedMesh
        key={`pips:${seats.length}`}
        ref={pips}
        args={[pipGeometry, undefined, seats.length]}
        raycast={focusedId ? () => null : THREE.InstancedMesh.prototype.raycast}
        {...seatEvents()}
        renderOrder={2}
      >
        <meshBasicMaterial toneMapped={false} fog={false} transparent opacity={0.95} depthWrite={false} />
      </instancedMesh>
    </>
  );
}

/* -------------------------------------------------------------------- camera */

/**
 * `region`: seats of the section being browsed (null = whole hall). A new
 * array, even with the same seats, flies there again: that is how clicking the
 * current section after wandering off brings you back.
 */
function CameraRig({ layout, focused, region, reducedMotion }: { layout: HallLayout; focused: SeatPlacement | null; region: readonly SeatPlacement[] | null; reducedMotion: boolean }) {
  const controls = useRef<CameraControlsImpl>(null);
  const first = useRef(true);
  // Round down for the fit calculation. Rounding a narrow portrait canvas up
  // can put the outer chairs beyond the actual edges of the display.
  const aspect = useThree(({ size }) => Math.max(0.05, Math.floor(100 * size.width / Math.max(1, size.height)) / 100));
  // The section switcher covers about 165 px on the left of halls wider than
  // 900 px (see .hall3d-areas); below that it sits above the view instead.
  const leftInset = useThree(({ size }) => size.width > 900 ? Math.round(100 * 2 * 165 / size.width) / 100 : 0);
  // Has the visitor zoomed or turned the camera since the last automatic move?
  const userMoved = useRef(false);
  const flights = useRef(0);
  // Tilt of the fitted view while browsing; null in a seat or during a flight.
  const openTilt = useRef<number | null>(null);
  const previous = useRef<{ focused: SeatPlacement | null; region: readonly SeatPlacement[] | null; layout: HallLayout; reducedMotion: boolean } | null>(null);

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const mark = () => { userMoved.current = true; };
    c.addEventListener('controlstart', mark);
    c.addEventListener('control', mark);
    return () => { c.removeEventListener('controlstart', mark); c.removeEventListener('control', mark); };
  }, []);

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    // When only the canvas size changed (window resized, a bar below the hall
    // changed height), refit the overview only if the visitor hasn't moved the
    // camera: undoing their zoom because the page reflowed feels broken. The
    // seat view doesn't depend on the size at all.
    const last = previous.current;
    const onlyResized = !!last && last.focused === focused && last.region === region && last.layout === layout && last.reducedMotion === reducedMotion;
    previous.current = { focused, region, layout, reducedMotion };
    if (onlyResized && (focused || userMoved.current)) return;
    userMoved.current = false;
    // Arriving: the very first overview flies in from high up and off to one
    // side, so the hall "opens" rather than just appearing.
    const arriving = first.current && !reducedMotion && !focused && !region;
    const animate = (!first.current || arriving) && !reducedMotion;
    first.current = false;
    const pose = focused ? seatPose(layout, focused) : region ? sectionPose(layout, aspect, region, leftInset) : overviewPose(layout, aspect, leftInset);
    if (arriving) {
      const offset = pose.position.clone().sub(pose.target);
      offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.6).multiplyScalar(1.9);
      offset.y += layout.ceilingY * 2;
      const start = pose.target.clone().add(offset);
      void c.setLookAt(...start.toArray(), ...pose.target.toArray(), false);
    }

    // Loosen limits during the flight, so they can't bend the path.
    openTilt.current = null;
    c.minDistance = 0;
    c.maxDistance = Infinity;
    c.minAzimuthAngle = -Infinity;
    c.maxAzimuthAngle = Infinity;
    c.minPolarAngle = 0;
    c.maxPolarAngle = Math.PI;
    c.smoothTime = arriving ? 1.15 : 0.6;

    if (focused) {
      // Seated: look around only; no zoom, no sliding out of the seat.
      c.azimuthRotateSpeed = -0.35;
      c.polarRotateSpeed = -0.35;
      c.mouseButtons.wheel = ACTION.NONE;
      c.mouseButtons.right = ACTION.NONE;
      c.mouseButtons.middle = ACTION.NONE;
      c.touches.two = ACTION.NONE;
      c.touches.three = ACTION.NONE;
    } else {
      c.azimuthRotateSpeed = 1;
      c.polarRotateSpeed = 1;
      c.mouseButtons.wheel = ACTION.DOLLY;
      c.mouseButtons.right = ACTION.NONE;
      c.mouseButtons.middle = ACTION.DOLLY;
      c.touches.two = ACTION.TOUCH_DOLLY;
      c.touches.three = ACTION.NONE;
    }

    // Only a newer flight cancels this one's limits (a skipped resize must not).
    const flight = ++flights.current;
    void c
      .setLookAt(...pose.position.toArray(), ...pose.target.toArray(), animate)
      .then(() => {
        if (flight !== flights.current) return;
        c.smoothTime = 0.6;
        if (focused) {
          const distance = pose.position.distanceTo(pose.target);
          c.minDistance = c.maxDistance = distance;
          c.minPolarAngle = 0.55; // can't look straight up or down
          c.maxPolarAngle = 2.2;
        } else {
          c.minDistance = 6;
          // The fitted view is already the whole hall, so that is as far out
          // as it goes. Turn and tilt are limited every frame, below.
          c.maxDistance = pose.position.distanceTo(pose.target);
          openTilt.current = new THREE.Spherical().setFromVector3(pose.position.clone().sub(pose.target)).phi;
        }
      });
  }, [focused, region, layout, reducedMotion, aspect, leftInset]);
  useEffect(() => () => { flights.current++; }, []);

  // Keep the camera between the walls: the further out it is, the less it can
  // turn and tilt. Runs just before the controls move the camera (they use -1).
  const aim = useMemo(() => ({ orbit: new THREE.Spherical(), target: new THREE.Vector3() }), []);
  useFrame(() => {
    const c = controls.current;
    if (!c || openTilt.current === null) return;
    // Where the camera is heading, not where the easing has got to.
    const { radius, theta, phi } = c.getSpherical(aim.orbit);
    const limits = orbitLimits(layout, c.getTarget(aim.target), openTilt.current, { distance: radius, azimuth: theta, polar: phi });
    c.minAzimuthAngle = limits.minAzimuth;
    c.maxAzimuthAngle = limits.maxAzimuth;
    c.minPolarAngle = limits.minPolar;
    c.maxPolarAngle = limits.maxPolar;
    const turn = THREE.MathUtils.clamp(theta, limits.minAzimuth, limits.maxAzimuth);
    const tilt = THREE.MathUtils.clamp(phi, limits.minPolar, limits.maxPolar);
    if (Math.abs(turn - theta) > 1e-4 || Math.abs(tilt - phi) > 1e-4) void c.rotateTo(turn, tilt, true);
  }, -2);

  return <CameraControls ref={controls} makeDefault />;
}

/* ---------------------------------------------------------------------- root */

/* ---------------------------------------------------------------- view score */

/** Colour band for a score: green for great, brass for good, red for weak. */
function band(score: number): 'great' | 'good' | 'weak' {
  return score >= SCORE.great ? 'great' : score >= SCORE.good ? 'good' : 'weak';
}

/** The seat's view score: ring, verdict, the three numbers behind it, and how it is worked out. */
function ViewScore({ score }: { score: SeatScore }) {
  const r = 19;
  const circumference = 2 * Math.PI * r;
  return (
    <div className="hall3d-score" data-band={band(score.score)}>
      <svg className="hall3d-score-ring" viewBox="0 0 48 48" role="img" aria-label={`View score ${score.score} out of 100`}>
        <circle cx="24" cy="24" r={r} className="track" />
        <circle cx="24" cy="24" r={r} className="fill" strokeDasharray={`${(score.score / 100) * circumference} ${circumference}`} transform="rotate(-90 24 24)" />
        <text x="24" y="25">{score.score}</text>
      </svg>
      <div className="hall3d-score-verdict">
        <b>{score.label}</b>
        <span>{score.reason}</span>
      </div>
      <dl className="hall3d-score-facts">
        <div><dt>To screen</dt><dd>≈{Math.round(score.distance)} m</dd></div>
        <div><dt>Screen fills</dt><dd>{Math.round(score.fills)}°</dd></div>
        <div><dt>Off-centre</dt><dd>{Math.round(score.offCentre)}°</dd></div>
      </dl>
    </div>
  );
}

/** "How is this worked out?": a small pop-up, so opening it never squeezes the 3D view. */
function ScoreHow() {
  return (
      <details className="hall3d-score-how">
        <summary>How is this worked out?</summary>
        <p>
          Kursi rebuilds the hall from its seat plan using standard cinema sizes: seats about 0.6 m apart,
          rows 1.1 m deep, and each row raised just enough to see over the one in front.
        </p>
        <p>
          The score is highest when the screen fills about 42° of your view (cinema guides aim for 36–50°),
          you face it straight on, and you don’t have to look up. Every degree away from that costs points.
          Seats that strain your neck never score above {SCORE.strainCap}.
        </p>
        <p>Real halls vary, so treat the metres as estimates. Comparing seats with the score is what it’s for.</p>
      </details>
  );
}

export default function Hall3D({ seats, selectedIds, ownSeatIds, canSelect, maxSeats, onToggle, onGroup, formatPrice, showSeat, party = [], onLook }: Hall3DProps) {
  // Stable order so instance index i always means the same seat.
  const ordered = useMemo(
    () => [...seats].sort((a, b) => a.section.localeCompare(b.section) || a.row.length - b.row.length || a.row.localeCompare(b.row) || a.number - b.number),
    [seats],
  );
  // Recompute geometry only when the set of seats changes. (`ordered` is
  // deliberately not a dependency: a seat changing from available to held
  // must not rebuild the hall, only recolour it.)
  const labelsKey = ordered.map((s) => `${s.id}:${s.category}`).join();
  const layout = useMemo(() => computeHallLayout(ordered), [labelsKey]);

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const own = useMemo(() => new Set(ownSeatIds), [ownSeatIds]);
  const marked = useMemo(() => new Set([...selected, ...own]), [selected, own]);

  // Row-letter plaques on the outer seat at each end of every row block.
  // (Like `layout`, keyed on the set of seats, not their states.)
  const plaqueSpots = useMemo<PlaqueSpot[]>(() => {
    const ends = new Map<string, { left: HallSeat; right: HallSeat; lx: number; rx: number }>();
    for (const seat of ordered) {
      const x = layout.seats.get(seat.id)?.position[0];
      if (x === undefined) continue;
      const key = `${seat.section}|${seat.row}`;
      const end = ends.get(key);
      if (!end) ends.set(key, { left: seat, right: seat, lx: x, rx: x });
      else {
        if (x < end.lx) Object.assign(end, { left: seat, lx: x });
        if (x > end.rx) Object.assign(end, { right: seat, rx: x });
      }
    }
    return [...ends.values()].flatMap(({ left, right }) =>
      ([[left, -1], [right, 1]] as const).map(([seat, side]) => ({
        label: seat.row,
        position: layout.seats.get(seat.id)!.position,
        side,
        halfWidth: SEAT_SIDE_X[seatKind(seat.category)],
      })),
    );
  }, [layout]);
  // Category of each hall row (the first seat found decides; rows hold one).
  const rowCategories = useMemo(() => {
    const list: (HallSeat['category'] | undefined)[] = [];
    for (const seat of ordered) {
      const row = layout.seats.get(seat.id)?.hallRow;
      if (row !== undefined && !list[row]) list[row] = seat.category;
    }
    return list;
  }, [layout]);
  // Middle of the hall, for the haze (see HallHaze).
  const hallCentre = useMemo(() => new THREE.Vector3(0, 2, layout.backZ / 2), [layout]);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const indexOf = useMemo(() => new Map(ordered.map((seat, i) => [seat.id, i])), [ordered]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const priorSeats = useRef(ordered);
  const [arrivals, setArrivals] = useState<ReadonlyMap<string, number>>(new Map());
  useLayoutEffect(() => {
    if (priorSeats.current === ordered) return;
    const previous = new Map(priorSeats.current.map(s => [s.id, s.state]));
    priorSeats.current = ordered;
    const arrived = ordered.filter(s => s.state !== 'available' && previous.get(s.id) === 'available');
    if (!arrived.length) return;
    const now = performance.now() / 1000;
    setArrivals(last => new Map([...Array.from(last).filter(([, t]) => now - t < 1), ...arrived.map(s => [s.id, now] as const)]));
  }, [ordered]);
  const [finding, setFinding] = useState(false);
  // How many seats "Best seats" looks for, side by side. Two is the common case.
  const [wanted, setWanted] = useState(2);
  const groupSize = Math.max(1, Math.min(wanted, maxSeats));
  const suggestion = useMemo(() => finding && canSelect ? findTogether(ordered, layout, groupSize) : [], [finding, canSelect, ordered, layout, groupSize]);
  const suggestedIds = useMemo(() => new Set(suggestion.map(s => s.id)), [suggestion]);
  const suggestionScore = useMemo(() => groupScore(layout, suggestion.map(s => s.id)), [layout, suggestion]);
  // Geometry only: which seats have the best view, whoever is sitting there.
  const bestZone = useMemo(() => bestViewZone(layout), [layout]);

  // The section being browsed (null = whole hall). `at` makes a repeat click
  // a new value, so it flies back even if you had wandered off.
  const [area, setArea] = useState<{ category: HallSeat['category']; at: number } | null>(null);
  const region = useMemo(
    () => area ? ordered.filter((s) => s.category === area.category).flatMap((s) => layout.seats.get(s.id) ?? []) : null,
    // Not `ordered`: a seat being booked must not fly the camera again.
    [area, layout],
  );
  // A seat asked for from outside (the ticket): bring the hall on screen and sit there.
  useEffect(() => {
    if (!showSeat || !layout.seats.has(showSeat.id)) return;
    setFocusedId(showSeat.id);
    root.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [showSeat, layout]);

  const freeByCategory = useMemo(() => {
    const free = new Map<HallSeat['category'], number>();
    for (const seat of ordered) if (seat.state === 'available') free.set(seat.category, (free.get(seat.category) ?? 0) + 1);
    return free;
  }, [ordered]);
  const [pinned, setPinned] = useState<{ image: string; label: string } | null>(null);
  const renderer = useRef<{ canvas: HTMLCanvasElement; invalidate: () => void } | null>(null);
  const stopCapture = useRef<(() => void) | null>(null);
  useEffect(() => () => stopCapture.current?.(), []);
  const pinView = (seat: HallSeat) => {
    const view = renderer.current;
    if (!view) return;
    stopCapture.current?.();
    stopCapture.current = addAfterEffect(() => {
      stopCapture.current?.();
      stopCapture.current = null;
      const photo = document.createElement('canvas');
      photo.width = Math.min(900, view.canvas.width);
      photo.height = Math.max(1, Math.round(photo.width * view.canvas.height / view.canvas.width));
      photo.getContext('2d')!.drawImage(view.canvas, 0, 0, photo.width, photo.height);
      setPinned({ image: photo.toDataURL('image/jpeg', 0.86), label: `Section ${seat.section} · ${seat.row}${seat.number}` });
    });
    view.invalidate();
  };

  // People sitting in seats other visitors have taken (never in the seat
  // you are viewing from: the camera would be inside their head).
  const audienceSpots = useMemo<AudienceSpot[]>(
    () =>
      ordered
        .filter((seat) => seat.state !== 'available' && !own.has(seat.id) && seat.id !== focusedId)
        .flatMap((seat) => {
          const place = layout.seats.get(seat.id);
          return place ? [{ id: seat.id, position: place.position, arrival: arrivals.get(seat.id) ?? -10, pose: seatKind(seat.category) === 'recliner' ? 'reclined' as const : 'upright' as const }] : [];
        }),
    [ordered, own, focusedId, layout, arrivals],
  );
  const [reducedMotion, setReducedMotion] = useState(false);
  // "High detail" or "Standard detail" from the button; null = automatic.
  const [chosen, setChosen] = useState<'high' | 'standard' | null>(null);
  const [gpu, setGpu] = useState<string | null>(null);
  const [visible, setVisible] = useState(true);
  const [mobile, setMobile] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(query.matches);
    const update = () => setReducedMotion(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const device = window.matchMedia('(max-width: 640px), (pointer: coarse)');
    const update = () => setMobile(device.matches);
    update();
    device.addEventListener('change', update);
    return () => device.removeEventListener('change', update);
  }, []);

  // Quality starts from the graphics chip, then follows the frame rate. The
  // button limits it to the levels with (or without) the high-detail effects,
  // but resolution still adapts, so the choice stays as smooth as it can be.
  const { levels, governor } = useMemo(() => {
    const levels = levelsFor(typeof window === 'undefined' ? 1 : window.devicePixelRatio, mobile);
    const standard = levels.findIndex((l) => l.effects === 'standard');
    const start = chosen === 'high' ? 0 : chosen === 'standard' ? standard : startLevel(levels, gpu ?? '', mobile, reducedMotion);
    return { levels, governor: new Governor(levels, start, chosen === 'standard' ? standard : 0, chosen === 'high' ? standard - 1 : undefined) };
  }, [mobile, chosen, gpu, reducedMotion]);
  const [adapted, setAdapted] = useState<{ governor: Governor; level: number } | null>(null);
  const level = adapted?.governor === governor ? adapted.level : governor.level;
  const { effects: quality, dpr } = levels[level]!;

  // Nothing to draw (and no film to decode) while the hall is scrolled away.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? true));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Full screen: the browser's real full-screen mode where it exists; otherwise
  // (e.g. iPhone Safari) the hall just covers the window via CSS.
  const [full, setFull] = useState(false);
  const toggleFull = () => {
    const el = root.current;
    if (!el) return;
    if (full) {
      if (document.fullscreenElement) void document.exitFullscreen();
      setFull(false);
    } else {
      if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
      setFull(true);
    }
  };
  useEffect(() => {
    // Leaving native full screen (Esc, browser UI) must also drop our state.
    const onChange = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  // The page behind stops scrolling while the hall covers it: done in CSS
  // (body:has(.hall3d.is-full) in styles.css), so it can never get stuck on.

  useEffect(() => {
    if (!focusedId && !area && !full) return;
    // Esc steps back one level: seat view → section → whole hall → leave full screen.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (focusedId) setFocusedId(null);
      else if (area) setArea(null);
      else setFull(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedId, area, full]);

  const focusedSeat = ordered.find((s) => s.id === focusedId) ?? null;
  const focusedPlacement = focusedId ? layout.seats.get(focusedId) ?? null : null;
  // Where the eye focuses from a seat: the middle of the screen.
  const screenFocus = useMemo(
    () => new THREE.Vector3(0, layout.screen.bottom + layout.screen.height / 2, layout.screen.z),
    [layout],
  );
  const metrics = focusedPlacement ? seatScore(layout, focusedPlacement) : null;
  const hoverSeat = hoverIndex !== null && !focusedId ? ordered[hoverIndex] : undefined;
  const hoverPlacement = hoverSeat ? layout.seats.get(hoverSeat.id) : undefined;
  const hoverScore = hoverPlacement ? seatScore(layout, hoverPlacement) : null;
  // Tell the party which seat you are looking at: the one you sit in, else the one you point at.
  const lookingAt = focusedId ?? hoverSeat?.id ?? null;
  useEffect(() => { onLook?.(lookingAt); }, [lookingAt, onLook]);

  // Neighbours in the same row, for "previous / next seat".
  const rowMates = focusedSeat ? ordered.filter((s) => s.section === focusedSeat.section && s.row === focusedSeat.row) : [];
  const position = focusedSeat ? rowMates.findIndex((s) => s.id === focusedSeat.id) : -1;
  const previous = position > 0 ? rowMates[position - 1] : undefined;
  const next = position >= 0 && position < rowMates.length - 1 ? rowMates[position + 1] : undefined;

  useEffect(() => {
    if (!focusedId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName))) return;
      if (event.key === 'ArrowLeft' && previous) { event.preventDefault(); setFocusedId(previous.id); }
      if (event.key === 'ArrowRight' && next) { event.preventDefault(); setFocusedId(next.id); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedId, previous, next]);

  const isMine = focusedSeat ? selected.has(focusedSeat.id) || own.has(focusedSeat.id) : false;
  const atLimit = selectedIds.length >= maxSeats;
  let blocked = '';
  if (focusedSeat) {
    if (own.has(focusedSeat.id)) blocked = 'This seat is in your booking.';
    else if (!canSelect) blocked = 'You already have seats on hold. Release them to pick different ones.';
    else if (party.some((member) => member.picks.includes(focusedSeat.id)) && !selected.has(focusedSeat.id)) blocked = `${party.find((member) => member.picks.includes(focusedSeat.id))!.name} has chosen this seat.`;
    else if (focusedSeat.state !== 'available') blocked = 'Someone else has this seat.';
    else if (atLimit && !selected.has(focusedSeat.id)) blocked = `You can pick up to ${maxSeats} seats per booking.`;
  }

  const stateLabel = (seat: HallSeat) =>
    own.has(seat.id) ? 'In your booking' : selected.has(seat.id) ? 'Your pick' : seat.state === 'available' ? 'Available' : 'Taken';

  return (
    <div ref={root} className={full ? 'hall3d is-full' : 'hall3d'} data-mode={focusedId ? 'seat' : 'overview'}>
      <div className={pinned && focusedSeat ? 'hall3d-stage comparing' : 'hall3d-stage'}>
      {pinned && focusedSeat && <figure className="hall3d-pinned"><img src={pinned.image} alt={`Saved view from ${pinned.label}`} /><figcaption>{pinned.label} · Saved view</figcaption></figure>}
      <Canvas
        onCreated={({ gl, invalidate }) => {
          renderer.current = { canvas: gl.domElement, invalidate };
          const context = gl.getContext();
          const info = context.getExtension('WEBGL_debug_renderer_info');
          setGpu(String(context.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : context.RENDERER)));
        }}
        // The film needs every frame drawn; with reduced motion (still picture)
        // only changes are drawn, and nothing at all while off-screen.
        frameloop={!visible ? 'never' : reducedMotion ? 'demand' : 'always'}
        dpr={dpr}
        camera={{ fov: CAMERA_FOV, near: 0.05, far: 300, position: [0, 20, 60] }}
        // The effects draw into their own buffers, so smoothing (and depth) on the
        // canvas itself would cost memory and time without being seen.
        gl={{ antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' }}
        aria-label="3D view of the cinema"
        onPointerMissed={() => setHoverIndex(null)}
      >
        <color attach="background" args={[COLORS.background]} />
        {/* Dimmed house lights: enough to read the room, the screen does the rest. */}
        <HouseLights seated={!!focusedId} reducedMotion={reducedMotion} />
        <SoftReflections />
        <HallHaze centre={hallCentre} />
        <Auditorium layout={layout} rowCategories={rowCategories} seated={!!focusedId} filmEnabled={!reducedMotion} filmPaused={!visible} />
        <CategoryBands seats={ordered} layout={layout} hidden={!!focusedSeat} />
        <PickMarkers yours={marked} suggested={suggestion} layout={layout} focused={focusedId} seats={ordered} />
        <PartyMarkers party={party} layout={layout} focused={focusedId} seats={ordered} />
        <SeatInstances
          suggested={suggestedIds}
          best={bestZone}
          arrivals={arrivals}
          reducedMotion={reducedMotion}
          seats={ordered}
          layout={layout}
          selected={selected}
          own={own}
          focusedId={focusedId}
          onHover={setHoverIndex}
          onPick={(index) => { const seat = ordered[index]; if (seat) setFocusedId(seat.id); }}
        />
        <CameraRig layout={layout} focused={focusedPlacement} region={region} reducedMotion={reducedMotion} />
        <QualityGuard
          active={gpu !== null && !reducedMotion && visible}
          governor={governor}
          level={level}
          onLevel={(next) => setAdapted({ governor, level: next })}
        />
        <RowPlaques spots={plaqueSpots} />
        <Audience spots={audienceSpots} frozen={reducedMotion} />
        <CinemaEffects quality={quality} compact={mobile} focus={focusedPlacement ? screenFocus : null} />
      </Canvas>
      <SeatPlan
        seats={ordered}
        layout={layout}
        best={bestZone}
        selected={selected}
        own={own}
        party={party}
        focusedId={focusedId}
        hoverId={hoverIndex !== null ? ordered[hoverIndex]?.id ?? null : null}
        maxSeats={maxSeats}
        formatPrice={formatPrice}
        compact={mobile}
        onHover={(id) => setHoverIndex(id ? indexOf.get(id) ?? null : null)}
        onPick={onToggle}
        onView={(seat) => setFocusedId(seat.id)}
      />
      </div>
      {/* Over the left of the view on wide halls; its own strip above the view on narrow ones. */}
      {!focusedId && <nav className="hall3d-areas" aria-label="Go to a section">
        <button type="button" aria-pressed={!area} onClick={() => setArea(null)}>
          <span>Whole hall</span>
        </button>
        {ownSeatIds.length > 0 && <button type="button" className="hall3d-areas-own" onClick={() => setFocusedId(ownSeatIds[0]!)}>
          <i />
          <span>{ownSeatIds.length === 1 ? 'Your seat' : 'Your seats'}</span>
        </button>}
        {/* Listed screen first, the way the hall reads from top to bottom. */}
        {[...new Set(rowCategories)].map((category) => category && (
          <button key={category} type="button" aria-pressed={area?.category === category} onClick={() => setArea({ category, at: Date.now() })}>
            <i style={{ background: categoryColor(category) }} />
            <span>{categoryLabel(category)}</span>
            <small>{freeByCategory.get(category) ?? 0} free</small>
          </button>
        ))}
      </nav>}
      <div className="hall3d-credit">{FILM_CREDIT}</div>

      {!focusedSeat ? (
        // The hovered seat's details live in this bar, not in a tooltip next
        // to the pointer: a tooltip sat on top of the very seats you were
        // choosing between.
        <div className="hall3d-hint" aria-live="polite">
          {hoverSeat ? (
            <div className="hall3d-tip">
              <strong>{categoryLabel(hoverSeat.category)} · Section {hoverSeat.section} · Row {hoverSeat.row} · Seat {hoverSeat.number}</strong>
              {/* Most useful first: on a narrow screen the end is cut off. */}
              <span>{stateLabel(hoverSeat)} · {formatPrice(hoverSeat.pricePaise)}{hoverScore ? ` · ${hoverScore.label}, ${hoverScore.score}/100` : ''}{hoverSeat.state === 'available' ? ' · click to see the view' : ''}</span>
            </div>
          ) : (
            <>
              <span>Click any seat to see the screen from it</span>
              <span className="hall3d-hint-sub">Drag to rotate · scroll to zoom</span>
            </>
          )}
        </div>
      ) : (
        <div className="hall3d-seatbar" role="region" aria-label="View from your seat" aria-live="polite">
          <div className="hall3d-seatbar-info">
            <div className="eyebrow">The view from here</div>
            <strong>{categoryLabel(focusedSeat.category)} · Section {focusedSeat.section} · Row {focusedSeat.row} · Seat {focusedSeat.number}</strong>
            <span>{formatPrice(focusedSeat.pricePaise)} · {stateLabel(focusedSeat)} · drag to look around</span>
          </div>
          <div className="hall3d-seatbar-actions">
            <button className="hall3d-nav" disabled={!previous} onClick={() => previous && setFocusedId(previous.id)} aria-label="Previous seat in this row">←</button>
            {blocked ? (
              <span className="hall3d-blocked">{blocked}</span>
            ) : (
              <button className="button primary" onClick={() => onToggle(focusedSeat)}>
                {isMine ? 'Remove from my seats' : 'Pick this seat'}
              </button>
            )}
            <button className="hall3d-nav" disabled={!next} onClick={() => next && setFocusedId(next.id)} aria-label="Next seat in this row">→</button>
          </div>
          {metrics && <ViewScore score={metrics} />}
          <div className="hall3d-links">
            {metrics && <ScoreHow />}<button className="text-button hall3d-back" onClick={() => setFocusedId(null)}>↩ {area ? `Back to ${categoryLabel(area.category)}` : 'Whole hall'}</button>
            <button className="hall3d-full" onClick={() => pinned ? setPinned(null) : pinView(focusedSeat)}>{pinned ? 'Close comparison' : 'Pin view to compare'}</button>
            {pinned && <small>Choose another seat to compare.</small>}
          </div>
        </div>
      )}

      <div className="hall3d-tools">
        {!focusedSeat && canSelect && <div className="hall3d-finder">
          <div className="hall3d-stepper" role="group" aria-label="Seats to find together">
            <button type="button" aria-label="Fewer seats" disabled={groupSize <= 1} onClick={() => setWanted(groupSize - 1)}>−</button>
            <output aria-live="polite" aria-label={`${groupSize} ${groupSize === 1 ? 'seat' : 'seats'}`}>{groupSize}</output>
            <button type="button" aria-label="More seats" disabled={groupSize >= maxSeats} onClick={() => setWanted(groupSize + 1)}>+</button>
          </div>
          <button className="hall3d-full hall3d-best" aria-pressed={finding} onClick={() => setFinding(!finding)}>Best seats</button>
        </div>}
        <div className="hall3d-legend" aria-hidden="true">
          <span><i style={{ background: SEAT_COLORS.available }} /> Available</span>
          <span><i className="is-round" style={{ background: PIP_BEST }} /> Best view</span>
          <span><i style={{ background: SEAT_COLORS.mine }} /> Yours</span>
          <span><i style={{ background: SEAT_COLORS.taken }} /> Taken</span>
        </div>
        {full && selectedIds.length > 0 && (
          <span className="hall3d-count">{selectedIds.length} / {maxSeats} picked</span>
        )}
        {!mobile && <button className="hall3d-full hall3d-quality" onClick={() => setChosen(quality === 'standard' ? 'high' : 'standard')} aria-label={`Visual quality: ${quality === 'standard' ? 'standard' : 'high'}. Switch to ${quality === 'standard' ? 'high' : 'standard'} quality.`}>
          {quality === 'standard' ? 'Standard detail' : 'High detail'}
        </button>}
        <button className="hall3d-full" onClick={toggleFull} aria-pressed={full}>
          {full ? '✕ Exit full screen' : '⛶ Full screen'}
        </button>
      </div>
      {finding && canSelect && !focusedId && <div className="hall3d-group" role="status">
        {suggestion.length ? <>
          <span className="hall3d-group-score" data-band={band(suggestionScore)}>{suggestionScore}</span>
          <span>
            Section {suggestion[0]!.section}, row {suggestion[0]!.row}, {suggestion.length === 1 ? `seat ${suggestion[0]!.number}` : `seats ${suggestion[0]!.number}–${suggestion.at(-1)!.number}`}
            <small>The best {suggestion.length === 1 ? 'free seat' : `${suggestion.length} free seats side by side`} in the hall right now</small>
          </span>
          <button className="hall3d-full" onClick={() => setFocusedId(suggestion[0]!.id)}>Preview seat</button>
          <button className="hall3d-full hall3d-take" onClick={() => { onGroup(suggestion.map(s => s.id)); setFinding(false); }}>{selected.size ? 'Swap my picks for these' : suggestion.length === 1 ? 'Pick it' : `Pick these ${suggestion.length}`}</button></>
          : `No ${groupSize} free seats sit side by side. Try fewer.`}
      </div>}
    </div>
  );
}
