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
 * - Floors and panels are merged into single meshes; no real-time shadows
 *   (ambient occlusion fakes contact shadows, in high quality only).
 * - Textures (~150 KB) and the film (~4 MB) load after the hall is visible.
 * - Quality steps down automatically when frames drop; nothing renders while
 *   the hall is off-screen; reduced motion shows a still and renders on demand.
 */

import { CameraControls, CameraControlsImpl, Html } from '@react-three/drei';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { computeHallLayout, HALL, type HallLayout, type SeatPlacement } from './seat-layout';
import { categoryColor, categoryLabel } from './seat-category';
import {
  CinemaEffects,
  FILM_CREDIT,
  FilmScreen,
  QualityGuard,
  SoftReflections,
  useCinemaTextures,
  WallWashes,
  worldUVs,
  type CinemaTextures,
  type Quality,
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
  formatPrice: (paise: number) => string;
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
    const targetAmbient = seated ? 0.25 : 0.55;
    const targetKey = seated ? 0.18 : 0.5;
    ambient.current.intensity = THREE.MathUtils.lerp(ambient.current.intensity, targetAmbient, amount);
    key.current.intensity = THREE.MathUtils.lerp(key.current.intensity, targetKey, amount);
    if (Math.abs(ambient.current.intensity - targetAmbient) > 0.002 || Math.abs(key.current.intensity - targetKey) > 0.002) invalidate();
  });
  return <><hemisphereLight ref={ambient} args={['#e9ddd2', '#1a1517', 0.55]} /><ambientLight intensity={0.12} /><directionalLight ref={key} position={[0, 30, 40]} intensity={0.5} color="#fff2e2" /></>;
}

const SEAT_COLORS = {
  available: '#a3232d', // classic cinema red velvet
  mine: '#d6ed76', // brand lime: unmistakable against red
  taken: '#3d3a3b',
};
const COLORS = {
  background: '#0c0b0c',
  carpet: '#211c1e',
  wall: '#1b1819',
  panel: '#2b2527',
  ceiling: '#121012',
  frame: '#1a191b',
  warm: '#ffc27a',
  available: new THREE.Color(SEAT_COLORS.available),
  mine: new THREE.Color(SEAT_COLORS.mine),
  taken: new THREE.Color(SEAT_COLORS.taken),
  white: new THREE.Color('#ffffff'),
};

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
function overviewPose(layout: HallLayout, aspect: number) {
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
  for (const x of [-screen.width / 2, screen.width / 2])
    points.push(new THREE.Vector3(x, screen.bottom, screen.z), new THREE.Vector3(x, screen.bottom + screen.height, screen.z));

  // Fixed viewing angle (about 28° down), the classic seat-map look.
  const direction = new THREE.Vector3(0, layout.ceilingY + 7.5, layout.backZ / 2 + 9).normalize();
  const target = new THREE.Vector3(0, 1.5, (first.z + last.z) / 2);
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, aspect, 0.05, 500);
  // Room for the overlays: buttons and hint along the top, credit at the bottom.
  const top = 0.7;
  const bottom = -0.9;
  const side = 0.94;
  const projected = new THREE.Vector3();

  const place = (distance: number) => {
    camera.position.copy(direction).multiplyScalar(distance).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    let lo = Infinity;
    let hi = -Infinity;
    let wide = 0;
    for (const p of points) {
      projected.copy(p).project(camera);
      lo = Math.min(lo, projected.y);
      hi = Math.max(hi, projected.y);
      wide = Math.max(wide, Math.abs(projected.x));
    }
    return { lo, hi, wide };
  };

  // Back off from close in until everything fits.
  const fitDistance = () => {
    let distance = 6;
    let fit = place(distance);
    while ((fit.hi > top || fit.lo < bottom || fit.wide > side) && distance < 400) {
      distance *= 1.02;
      fit = place(distance);
    }
    return { distance, fit };
  };

  let { distance, fit } = fitDistance();
  for (let round = 0; round < 4; round++) {
    // Slide the aim so the hall sits in the middle of the free space, then
    // fit again (closer, now that the margins are balanced).
    const offset = (fit.hi + fit.lo) / 2 - (top + bottom) / 2;
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2)) * distance;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    target.addScaledVector(up, offset * halfHeight);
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
            new THREE.Vector3(0.08, 0.42, 0.1),
          ));
      }
    }
    // One merged mesh with UVs in metres, so the linen weave keeps its real
    // scale on every panel (instancing a unit cube would stretch it).
    const geometry = worldUVs(merge(list.map((m) => new THREE.BoxGeometry().applyMatrix4(m))));
    // Each sconce throws a soft cone of light up and down the panel face.
    const washes = sconces.map((m) => new THREE.Vector3().setFromMatrixPosition(m));
    return { geometry, sconces, washes };
  }, [layout, hw, backZ, ceilingY]);
  useEffect(() => () => panels.geometry.dispose(), [panels]);

  // Small LEDs on each step of every aisle. They also mark the seat category
  // of their row: warm white tinted towards the category colour, the way
  // premium halls light their recliner aisles, so the zones read at a glance
  // without painting the floor.
  const stepLights = useMemo(() => {
    const matrices: THREE.Matrix4[] = [];
    const colors: THREE.Color[] = [];
    const warm = new THREE.Color(COLORS.warm);
    for (const zone of layout.zones)
      for (let r = zone.firstRow; r < zone.firstRow + zone.rowCount; r++) {
        const row = layout.rows[r]!;
        const category = rowCategories[r];
        // > 1 on purpose: unlit and not tone-mapped, so the LED blooms softly.
        const color = (category ? warm.clone().lerp(new THREE.Color(categoryColor(category)), 0.65) : warm.clone()).multiplyScalar(2.2);
        for (const x of zone.aisles) {
          matrices.push(new THREE.Matrix4().compose(
            new THREE.Vector3(x, row.floorY + 0.02, row.z - HALL.rowPitch / 2 + 0.03),
            new THREE.Quaternion(),
            new THREE.Vector3(0.34, 0.03, 0.03),
          ));
          colors.push(color);
        }
      }
    return { matrices, colors };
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
      <Instances matrices={panels.sconces}>
        <boxGeometry />
        <meshStandardMaterial color={COLORS.warm} emissive={COLORS.warm} emissiveIntensity={1.6} />
      </Instances>
      <Instances matrices={stepLights.matrices} colors={stepLights.colors}>
        <boxGeometry />
        <meshBasicMaterial toneMapped={false} />
      </Instances>
      <Instances matrices={downlights}>
        <circleGeometry args={[0.11, 16]} />
        <meshStandardMaterial color="#fff1dc" emissive="#fff1dc" emissiveIntensity={0.9} />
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
        <meshBasicMaterial map={screenGlow} transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh position={[0, screenCentreY, screen.z - 0.02]}>
        <planeGeometry args={[screen.width + 0.7, screen.height + 0.7]} />
        <meshBasicMaterial color="#030303" />
      </mesh>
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
        <meshBasicMaterial color="#fff3dd" toneMapped={false} />
      </mesh>
      <mesh geometry={beam.geometry} position={beam.mid} quaternion={beam.quaternion}>
        <meshBasicMaterial color="#cfe0ff" transparent opacity={0.012} depthWrite={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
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
      <spriteMaterial map={sign.texture} depthTest={false} transparent toneMapped={false} sizeAttenuation={false} />
    </sprite>
  );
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
    <group visible={!hidden}>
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
function upholsteryMaterial(kind: SeatKind, textures: CinemaTextures | null, fallbackWeave: THREE.Texture) {
  const t = textures?.seat;
  switch (kind) {
    case 'classic':
      // Hard-wearing woven fabric (moquette): matt, a visible weave, no sheen.
      return t
        ? <meshStandardMaterial key="woven" roughness={0.96} normalMap={t.wovenNormal} normalScale={[0.55, 0.55]} />
        : <meshStandardMaterial key="plain" roughness={0.96} bumpMap={fallbackWeave} bumpScale={0.012} />;
    case 'prime':
      // Velvet: pile relief, varying roughness, and "sheen" (the soft bright
      // rim real velvet shows where it turns away from the light).
      return t
        ? <meshPhysicalMaterial key="velvet" roughness={1} roughnessMap={t.velvetRough} normalMap={t.velvetNormal} normalScale={[0.7, 0.7]} sheen={1} sheenRoughness={0.55} sheenColor="#e0a7a7" />
        : <meshPhysicalMaterial key="plain" roughness={0.92} sheen={0.65} sheenRoughness={0.85} sheenColor="#d4a5a5" bumpMap={fallbackWeave} bumpScale={0.018} />;
    case 'premium':
      // Deeper, glossier plush velvet.
      return t
        ? <meshPhysicalMaterial key="plush" roughness={1} roughnessMap={t.velvetRough} normalMap={t.velvetNormal} normalScale={[0.95, 0.95]} sheen={1} sheenRoughness={0.4} sheenColor="#f2bcbc" />
        : <meshPhysicalMaterial key="plain" roughness={0.9} sheen={0.8} sheenRoughness={0.6} sheenColor="#e0b0b0" />;
    case 'recliner':
      // Pebble-grain leather with a light protective top coat.
      return t
        ? <meshPhysicalMaterial key="leather" roughness={0.95} roughnessMap={t.leatherRough} normalMap={t.leatherNormal} normalScale={[0.85, 0.85]} clearcoat={0.3} clearcoatRoughness={0.45} />
        : <meshPhysicalMaterial key="plain" roughness={0.55} clearcoat={0.25} clearcoatRoughness={0.45} />;
  }
}

/** Everything else on the model: plastic, metal or black leather. */
function trimMaterial(kind: SeatKind, textures: CinemaTextures | null) {
  const t = textures?.seat;
  switch (kind) {
    case 'classic':
      return <meshStandardMaterial color="#151416" roughness={0.6} metalness={0} />; // moulded plastic
    case 'prime':
      return <meshStandardMaterial color={COLORS.frame} roughness={0.38} metalness={0.55} />; // powder-coated metal
    case 'premium':
    case 'recliner':
      return t
        ? <meshStandardMaterial key="leather" color="#1c191a" roughness={0.9} roughnessMap={t.leatherRough} normalMap={t.leatherNormal} normalScale={[0.8, 0.8]} />
        : <meshStandardMaterial key="plain" color="#1c191a" roughness={0.6} />;
  }
}

/**
 * All seats, drawn with one pair of instanced meshes per model (classic,
 * prime, premium, recliner): eight draw calls for the whole hall. Instance
 * ids are local to each model's mesh; `groups` maps them back to seat indices.
 */
function SeatInstances({ seats, layout, selected, own, focusedId, onHover, onPick }: SeatsProps) {
  const models = useMemo(makeSeatModels, []);
  const fallbackWeave = useMemo(makeFabricTexture, []);
  const textures = useCinemaTextures();
  const upholstery = useRef<Partial<Record<SeatKind, THREE.InstancedMesh | null>>>({});
  const trim = useRef<Partial<Record<SeatKind, THREE.InstancedMesh | null>>>({});
  const hovered = useRef<number | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  const gl = useThree((state) => state.gl);
  useEffect(() => () => {
    for (const kind of SEAT_KINDS) { models[kind].upholstery.dispose(); models[kind].trim.dispose(); }
  }, [models]);
  useEffect(() => () => fallbackWeave.dispose(), [fallbackWeave]);

  // Seat indices per model, in instance order.
  const groups = useMemo(() => {
    const result: Record<SeatKind, number[]> = { classic: [], prime: [], premium: [], recliner: [] };
    seats.forEach((seat, i) => result[seatKind(seat.category)].push(i));
    return result;
  }, [seats]);

  // Positions: when the layout changes or you sit down somewhere.
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    for (const kind of SEAT_KINDS) {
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
        m.instanceMatrix.needsUpdate = true;
        // Raycasting uses the bounding sphere of all instances; refresh it.
        m.computeBoundingSphere();
      }
    }
    invalidate();
  }, [seats, groups, layout, focusedId, invalidate]);

  const paint = useCallback(() => {
    const color = new THREE.Color();
    for (const kind of SEAT_KINDS) {
      const mesh = upholstery.current[kind];
      if (!mesh) continue;
      groups[kind].forEach((seatIndex, i) => {
        const seat = seats[seatIndex]!;
        const base = selected.has(seat.id) || own.has(seat.id)
          ? COLORS.mine
          : seat.state === 'available' ? COLORS.available : COLORS.taken;
        color.copy(base);
        if (seatIndex === hovered.current) color.lerp(COLORS.white, 0.35);
        mesh.setColorAt(i, color);
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    invalidate();
  }, [seats, groups, selected, own, invalidate]);
  useLayoutEffect(paint, [paint]);

  const setHover = (index: number | null) => {
    if (hovered.current === index) return;
    hovered.current = index;
    gl.domElement.style.cursor = index === null ? '' : 'pointer';
    onHover(index);
    paint();
  };
  useEffect(() => () => { gl.domElement.style.cursor = ''; }, [gl]);

  // Entering or leaving a seat view moves the camera under a still mouse, so
  // the last hover is stale: clear its highlight and tooltip.
  useEffect(() => {
    if (hovered.current === null) return;
    hovered.current = null;
    gl.domElement.style.cursor = '';
    onHover(null);
    paint();
    // Only a focus change should trigger this reset, not new seat data.
  }, [focusedId]);

  return (
    <>
      {SEAT_KINDS.filter((kind) => groups[kind].length).map((kind) => {
        const members = groups[kind];
        return (
          // A different seat count needs new buffers.
          <group key={`${kind}:${members.length}`}>
            <instancedMesh
              ref={(mesh) => { upholstery.current[kind] = mesh; }}
              args={[models[kind].upholstery, undefined, members.length]}
              onPointerMove={(e: ThreeEvent<PointerEvent>) => {
                e.stopPropagation();
                setHover(e.instanceId === undefined ? null : members[e.instanceId] ?? null);
              }}
              onPointerOut={() => setHover(null)}
              onClick={(e: ThreeEvent<MouseEvent>) => {
                e.stopPropagation();
                // Ignore the click that ends a drag-to-rotate.
                if (e.delta > 6 || e.instanceId === undefined) return;
                const seatIndex = members[e.instanceId];
                if (seatIndex !== undefined) onPick(seatIndex);
              }}
            >
              {upholsteryMaterial(kind, textures, fallbackWeave)}
            </instancedMesh>
            <instancedMesh ref={(mesh) => { trim.current[kind] = mesh; }} args={[models[kind].trim, undefined, members.length]} raycast={() => null}>
              {trimMaterial(kind, textures)}
            </instancedMesh>
          </group>
        );
      })}
    </>
  );
}

/* -------------------------------------------------------------------- camera */

function CameraRig({ layout, focused, reducedMotion }: { layout: HallLayout; focused: SeatPlacement | null; reducedMotion: boolean }) {
  const controls = useRef<CameraControlsImpl>(null);
  const first = useRef(true);
  // Re-frame only when the screen shape changes meaningfully (not on every pixel of a resize).
  const aspect = useThree((state) => Math.round((state.size.width / state.size.height) * 4) / 4);

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const animate = !first.current && !reducedMotion;
    first.current = false;
    const pose = focused ? seatPose(layout, focused) : overviewPose(layout, aspect);

    // Loosen limits during the flight, so they can't bend the path.
    c.minDistance = 0;
    c.maxDistance = Infinity;
    c.minAzimuthAngle = -Infinity;
    c.maxAzimuthAngle = Infinity;
    c.minPolarAngle = 0;
    c.maxPolarAngle = Math.PI;
    c.smoothTime = 0.6;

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

    let cancelled = false;
    void c
      .setLookAt(...pose.position.toArray(), ...pose.target.toArray(), animate)
      .then(() => {
        if (cancelled) return;
        if (focused) {
          const distance = pose.position.distanceTo(pose.target);
          c.minDistance = c.maxDistance = distance;
          c.minPolarAngle = 0.55; // can't look straight up or down
          c.maxPolarAngle = 2.2;
        } else {
          c.minDistance = 6;
          // Never less than the fitted start, or the camera would snap in.
          c.maxDistance = Math.max(layout.backZ + 40, pose.position.distanceTo(pose.target) * 1.4);
          // Limits relative to where the overview starts.
          c.minAzimuthAngle = c.azimuthAngle - 1.1;
          c.maxAzimuthAngle = c.azimuthAngle + 1.1;
          c.minPolarAngle = 0.2;
          c.maxPolarAngle = 1.35; // stay above the seats
        }
      });
    return () => { cancelled = true; };
  }, [focused, layout, reducedMotion, aspect]);

  return <CameraControls ref={controls} makeDefault />;
}

/* ---------------------------------------------------------------------- root */

export default function Hall3D({ seats, selectedIds, ownSeatIds, canSelect, maxSeats, onToggle, formatPrice }: Hall3DProps) {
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
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // People sitting in seats other visitors have taken (never in the seat
  // you are viewing from: the camera would be inside their head).
  const audienceSpots = useMemo<AudienceSpot[]>(
    () =>
      ordered
        .filter((seat) => seat.state !== 'available' && !own.has(seat.id) && seat.id !== focusedId)
        .flatMap((seat) => {
          const place = layout.seats.get(seat.id);
          return place ? [{ id: seat.id, position: place.position, pose: seatKind(seat.category) === 'recliner' ? 'reclined' as const : 'upright' as const }] : [];
        }),
    [ordered, own, focusedId, layout],
  );
  const [reducedMotion, setReducedMotion] = useState(false);
  const [quality, setQuality] = useState<Quality>('standard');
  // Once the visitor picks a quality themselves, the automatic guard stops.
  const [qualityChosen, setQualityChosen] = useState(false);
  const [visible, setVisible] = useState(true);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(query.matches);
    const update = () => setReducedMotion(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // Start in high quality on desktop-class machines; phones and small laptops
  // start in standard. QualityGuard steps down if frames drop, and the button
  // lets the visitor choose.
  useEffect(() => {
    const touch = window.matchMedia('(pointer: coarse)').matches;
    if (!touch && (navigator.hardwareConcurrency ?? 4) >= 8) setQuality('high');
  }, []);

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
  useEffect(() => {
    if (!full) return;
    // Stop the page behind from scrolling while the hall covers it.
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [full]);

  useEffect(() => {
    if (!focusedId && !full) return;
    // Esc steps back one level: seat view → whole hall → leave full screen.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (focusedId) setFocusedId(null);
      else setFull(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedId, full]);

  const focusedSeat = ordered.find((s) => s.id === focusedId) ?? null;
  const focusedPlacement = focusedId ? layout.seats.get(focusedId) ?? null : null;
  // Where the eye focuses from a seat: the middle of the screen.
  const screenFocus = useMemo(
    () => new THREE.Vector3(0, layout.screen.bottom + layout.screen.height / 2, layout.screen.z),
    [layout],
  );
  const viewingAngle = focusedPlacement ? Math.round((
    Math.atan2(layout.screen.width / 2 - focusedPlacement.eye[0], focusedPlacement.eye[2] - layout.screen.z) -
    Math.atan2(-layout.screen.width / 2 - focusedPlacement.eye[0], focusedPlacement.eye[2] - layout.screen.z)
  ) * 180 / Math.PI) : null;
  const hoverSeat = hoverIndex !== null && !focusedId ? ordered[hoverIndex] : undefined;
  const hoverPlacement = hoverSeat ? layout.seats.get(hoverSeat.id) : undefined;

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
    else if (focusedSeat.state !== 'available') blocked = 'Someone else has this seat.';
    else if (atLimit && !selected.has(focusedSeat.id)) blocked = `You can pick up to ${maxSeats} seats per booking.`;
  }

  const stateLabel = (seat: HallSeat) =>
    own.has(seat.id) ? 'In your booking' : selected.has(seat.id) ? 'Your pick' : seat.state === 'available' ? 'Available' : 'Taken';

  return (
    <div ref={root} className={full ? 'hall3d is-full' : 'hall3d'} data-mode={focusedId ? 'seat' : 'overview'}>
      <Canvas
        // The film needs every frame drawn; with reduced motion (still picture)
        // only changes are drawn, and nothing at all while off-screen.
        frameloop={!visible ? 'never' : reducedMotion ? 'demand' : 'always'}
        dpr={quality === 'high' ? [1, 1.75] : [1, 1.25]}
        camera={{ fov: CAMERA_FOV, near: 0.05, far: 300, position: [0, 20, 60] }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        aria-label="3D view of the cinema"
        onPointerMissed={() => setHoverIndex(null)}
      >
        <color attach="background" args={[COLORS.background]} />
        {/* Dimmed house lights: enough to read the room, the screen does the rest. */}
        <HouseLights seated={!!focusedId} reducedMotion={reducedMotion} />
        <SoftReflections />
        <Auditorium layout={layout} rowCategories={rowCategories} seated={!!focusedId} filmEnabled={!reducedMotion} filmPaused={!visible} />
        <CategoryBands seats={ordered} layout={layout} hidden={!!focusedSeat} />
        <SeatInstances
          seats={ordered}
          layout={layout}
          selected={selected}
          own={own}
          focusedId={focusedId}
          onHover={setHoverIndex}
          onPick={(index) => { const seat = ordered[index]; if (seat) setFocusedId(seat.id); }}
        />
        {hoverSeat && hoverPlacement && (
          // pointer-events none on drei's wrapper div: otherwise it sits over the
          // hovered seat and swallows the click meant for it. (drei's own
          // `pointerEvents` prop only applies in `transform` mode, so use style.)
          <Html position={[hoverPlacement.position[0], hoverPlacement.position[1] + 1.4, hoverPlacement.position[2]]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
            <div className="hall3d-tip">
              <strong>{categoryLabel(hoverSeat.category)} · Section {hoverSeat.section} · Row {hoverSeat.row} · Seat {hoverSeat.number}</strong>
              <span>{formatPrice(hoverSeat.pricePaise)} · {stateLabel(hoverSeat)}</span>
            </div>
          </Html>
        )}
        <CameraRig layout={layout} focused={focusedPlacement} reducedMotion={reducedMotion} />
        <QualityGuard
          active={quality === 'high' && !qualityChosen && !reducedMotion && visible}
          onSlow={() => setQuality('standard')}
        />
        <RowPlaques spots={plaqueSpots} />
        <Audience spots={audienceSpots} />
        <CinemaEffects quality={quality} focus={focusedPlacement ? screenFocus : null} />
      </Canvas>
      <div className="hall3d-credit">{FILM_CREDIT}</div>

      {!focusedSeat ? (
        <div className="hall3d-hint" aria-live="polite">
          <span>Click any seat to see the screen from it</span>
          <span className="hall3d-hint-sub">Drag to rotate · scroll to zoom</span>
        </div>
      ) : (
        <div className="hall3d-seatbar" role="region" aria-label="View from your seat" aria-live="polite">
          <div className="hall3d-seatbar-info">
            <div className="eyebrow">THE VIEW FROM HERE</div>
            <strong>{categoryLabel(focusedSeat.category)} · Section {focusedSeat.section} · Row {focusedSeat.row} · Seat {focusedSeat.number}</strong>
            <span>{formatPrice(focusedSeat.pricePaise)} · {stateLabel(focusedSeat)} · drag to look around</span>
            {viewingAngle !== null && <span>Screen angle {viewingAngle}° (approx.) · {focusedPlacement ? `${Math.round((focusedPlacement.eye[2] - layout.screen.z) * 10) / 10} m from screen` : ''}</span>}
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
          <button className="text-button hall3d-back" onClick={() => setFocusedId(null)}>↩ Back to the whole hall (Esc)</button>
        </div>
      )}

      <div className="hall3d-tools">
        <div className="hall3d-legend" aria-hidden="true">
          <span><i style={{ background: SEAT_COLORS.available }} /> Available</span>
          <span><i style={{ background: SEAT_COLORS.mine }} /> Yours</span>
          <span><i style={{ background: SEAT_COLORS.taken }} /> Taken</span>
        </div>
        {full && selectedIds.length > 0 && (
          <span className="hall3d-count">{selectedIds.length} / {maxSeats} picked</span>
        )}
        <button className="hall3d-full hall3d-quality" onClick={() => { setQualityChosen(true); setQuality((current) => current === 'high' ? 'standard' : 'high'); }} aria-label={`Visual quality: ${quality}. Switch to ${quality === 'high' ? 'standard' : 'high'} quality.`}>
          {quality === 'high' ? 'High detail' : 'Standard detail'}
        </button>
        <button className="hall3d-full" onClick={toggleFull} aria-pressed={full}>
          {full ? '✕ Exit full screen' : '⛶ Full screen'}
        </button>
      </div>
    </div>
  );
}
