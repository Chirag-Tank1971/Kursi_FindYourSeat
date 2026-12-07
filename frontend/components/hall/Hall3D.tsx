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
 * standards) plus a few cheap touches: the screen lights the room through an
 * area light, upholstered seats with armrests and cup holders, acoustic wall
 * panels, warm sconces, aisle step lights, exit signs and a projector beam.
 *
 * Performance (why it stays smooth on a laptop or phone):
 * - Seats are two InstancedMeshes (upholstery + frame): two draw calls for 500 seats.
 * - Floors, panels and lights are merged or instanced; no shadows, no
 *   downloaded models, fonts or images (the film frame is drawn in code).
 * - frameloop="demand": nothing is drawn while nothing moves.
 */

import { CameraControls, CameraControlsImpl, Html } from '@react-three/drei';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { computeHallLayout, HALL, type HallLayout, type SeatPlacement } from './seat-layout';

// Required once for RectAreaLight to light standard materials.
RectAreaLightUniformsLib.init();

export interface HallSeat {
  id: string;
  section: string;
  row: string;
  number: number;
  pricePaise: number;
  state: 'available' | 'held' | 'sold';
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

function overviewPose(layout: HallLayout, aspect: number) {
  // From above and behind the back row, like the classic seat map with the
  // screen at the top. The back wall and ceiling only face inwards, so they
  // don't block this view.
  const target = new THREE.Vector3(0, 1.5, layout.backZ * 0.5);
  const position = new THREE.Vector3(0, layout.ceilingY + 9, layout.backZ + 9);
  // Narrow (portrait phone) screens see less sideways: step back to fit the hall.
  if (aspect < 1.3) position.sub(target).multiplyScalar(Math.pow(1.3 / aspect, 0.85)).add(target);
  return { position, target };
}

function seatPose(layout: HallLayout, placement: SeatPlacement) {
  const eye = new THREE.Vector3(...placement.eye);
  const screenCentre = new THREE.Vector3(0, layout.screen.bottom + layout.screen.height / 2, layout.screen.z);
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

/** A cinema seat facing -z: fabric parts (coloured by state) and a dark frame. */
function makeSeatGeometries() {
  const upholstery = merge([
    new RoundedBoxGeometry(0.5, 0.13, 0.5, 2, 0.05).translate(0, 0.44, -0.02),
    new RoundedBoxGeometry(0.52, 0.74, 0.13, 2, 0.06).rotateX(0.16).translate(0, 0.86, 0.25),
  ]);
  const arm = (x: number) => new RoundedBoxGeometry(0.06, 0.07, 0.56, 2, 0.025).translate(x, 0.66, 0.02);
  const side = (x: number) => new THREE.BoxGeometry(0.04, 0.6, 0.46).translate(x, 0.33, 0.04);
  const frame = merge([
    arm(-0.27),
    arm(0.27),
    side(-0.27),
    side(0.27),
    // Cup holder at the front of the right armrest.
    new THREE.CylinderGeometry(0.045, 0.038, 0.06, 12, 1, true).translate(0.27, 0.68, -0.25),
    // Hard shell on the back of the backrest (what the row behind sees).
    new THREE.BoxGeometry(0.5, 0.62, 0.03).rotateX(0.16).translate(0, 0.84, 0.33),
  ]);
  return { upholstery, frame };
}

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

/* ---------------------------------------------------------------------- room */

function Auditorium({ layout }: { layout: HallLayout }) {
  const { halfWidth: hw, backZ, ceilingY, screen } = layout;
  const width = hw * 2;
  const screenCentreY = screen.bottom + screen.height / 2;
  const film = useMemo(makeFilmFrame, []);
  useEffect(() => () => film.dispose(), [film]);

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
    return parts.length ? merge(parts) : null;
  }, [layout, width, backZ]);
  useEffect(() => () => risers?.dispose(), [risers]);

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
    return { list, sconces };
  }, [layout, hw, backZ, ceilingY]);

  // Small warm LEDs on each step of every aisle.
  const stepLights = useMemo(() => {
    const list: THREE.Matrix4[] = [];
    for (const zone of layout.zones)
      for (let r = zone.firstRow; r < zone.firstRow + zone.rowCount; r++) {
        const row = layout.rows[r]!;
        for (const x of zone.aisles)
          list.push(new THREE.Matrix4().compose(
            new THREE.Vector3(x, row.floorY + 0.02, row.z - HALL.rowPitch / 2 + 0.03),
            new THREE.Quaternion(),
            new THREE.Vector3(0.34, 0.03, 0.03),
          ));
      }
    return list;
  }, [layout]);

  // Recessed downlights in a grid on the ceiling.
  const downlights = useMemo(() => {
    const list: THREE.Matrix4[] = [];
    const down = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
    for (let z = 4; z < backZ - 1; z += 3.2)
      for (let x = -hw + 2; x <= hw - 2 + 1e-6; x += (hw * 2 - 4) / 4)
        list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, ceilingY - 0.01, z), down, new THREE.Vector3(1, 1, 1)));
    return list;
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
    return { geometry, quaternion, mid: booth.clone().add(target).multiplyScalar(0.5), booth };
  }, [ceilingY, backZ, screen, screenCentreY]);
  useEffect(() => () => beam.geometry.dispose(), [beam]);

  return (
    <group>
      {/* Carpeted floor and stadium risers */}
      <mesh rotation-x={-Math.PI / 2} position={[0, 0, backZ / 2]}>
        <planeGeometry args={[width, backZ + 0.2]} />
        <meshStandardMaterial color={COLORS.carpet} roughness={1} />
      </mesh>
      {risers && (
        <mesh geometry={risers}>
          <meshStandardMaterial color={COLORS.carpet} roughness={1} />
        </mesh>
      )}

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

      <Instances matrices={panels.list}>
        <boxGeometry />
        <meshStandardMaterial color={COLORS.panel} roughness={0.95} />
      </Instances>
      <Instances matrices={panels.sconces}>
        <boxGeometry />
        <meshStandardMaterial color={COLORS.warm} emissive={COLORS.warm} emissiveIntensity={1.6} />
      </Instances>
      <Instances matrices={stepLights}>
        <boxGeometry />
        <meshStandardMaterial color={COLORS.warm} emissive={COLORS.warm} emissiveIntensity={2.2} />
      </Instances>
      <Instances matrices={downlights}>
        <circleGeometry args={[0.11, 16]} />
        <meshStandardMaterial color="#fff1dc" emissive="#fff1dc" emissiveIntensity={0.9} />
      </Instances>

      {/* Screen: black masking, the film frame, and a low stage under it */}
      <mesh position={[0, screenCentreY, screen.z - 0.02]}>
        <planeGeometry args={[screen.width + 0.7, screen.height + 0.7]} />
        <meshBasicMaterial color="#030303" />
      </mesh>
      <mesh position={[0, screenCentreY, screen.z]}>
        <planeGeometry args={[screen.width, screen.height]} />
        <meshBasicMaterial map={film} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0.3, 0.9]}>
        <boxGeometry args={[width, 0.6, 1.8]} />
        <meshStandardMaterial color="#141214" roughness={0.9} />
      </mesh>
      {/* The screen is the main light in a cinema: it spills onto the seats. */}
      <rectAreaLight
        position={[0, screenCentreY, screen.z + 0.05]}
        rotation-y={Math.PI}
        width={screen.width}
        height={screen.height}
        intensity={5}
        color="#ffd2a8"
      />

      {/* Exit signs */}
      {[
        [-(hw - 0.06), 3.1, 1.2, Math.PI / 2],
        [hw - 0.06, 3.1, 1.2, -Math.PI / 2],
        [-(hw - 0.06), floorAt(layout, backZ - 1) + 2.6, backZ - 1.2, Math.PI / 2],
        [hw - 0.06, floorAt(layout, backZ - 1) + 2.6, backZ - 1.2, -Math.PI / 2],
      ].map(([x, y, z, ry]) => (
        <mesh key={`${x}-${z}`} position={[x!, y!, z!]} rotation-y={ry!}>
          <boxGeometry args={[0.62, 0.24, 0.05]} />
          <meshStandardMaterial color="#13c86b" emissive="#13c86b" emissiveIntensity={1.8} />
        </mesh>
      ))}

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

      {/* Projector port and its faint beam */}
      <mesh position={[beam.booth.x, beam.booth.y, backZ - 0.01]} rotation-y={Math.PI}>
        <planeGeometry args={[0.9, 0.5]} />
        <meshBasicMaterial color="#fff3dd" toneMapped={false} />
      </mesh>
      <mesh geometry={beam.geometry} position={beam.mid} quaternion={beam.quaternion}>
        <meshBasicMaterial color="#cfe0ff" transparent opacity={0.025} depthWrite={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

/** Many copies of one small mesh in a single draw call. */
function Instances({ matrices, children }: { matrices: THREE.Matrix4[]; children: React.ReactNode }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
  }, [matrices]);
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

function SeatInstances({ seats, layout, selected, own, focusedId, onHover, onPick }: SeatsProps) {
  const fabric = useRef<THREE.InstancedMesh>(null);
  const frame = useRef<THREE.InstancedMesh>(null);
  const geometries = useMemo(makeSeatGeometries, []);
  const hovered = useRef<number | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  const gl = useThree((state) => state.gl);
  useEffect(() => () => { geometries.upholstery.dispose(); geometries.frame.dispose(); }, [geometries]);

  // Positions: when the layout changes or you sit down somewhere.
  useLayoutEffect(() => {
    const meshes = [fabric.current, frame.current];
    if (meshes.some((m) => !m)) return;
    const dummy = new THREE.Object3D();
    seats.forEach((seat, i) => {
      const p = layout.seats.get(seat.id);
      if (!p) return;
      dummy.position.set(...p.position);
      dummy.rotation.set(0, p.rotationY, 0);
      // Hide the seat you are sitting in, so it never clips into the camera.
      dummy.scale.setScalar(seat.id === focusedId ? 0 : 1);
      dummy.updateMatrix();
      for (const m of meshes) m!.setMatrixAt(i, dummy.matrix);
    });
    for (const m of meshes) {
      m!.instanceMatrix.needsUpdate = true;
      // Raycasting uses the bounding sphere of all instances; refresh it.
      m!.computeBoundingSphere();
    }
    invalidate();
  }, [seats, layout, focusedId, invalidate]);

  const paint = useCallback(() => {
    const mesh = fabric.current;
    if (!mesh) return;
    const color = new THREE.Color();
    seats.forEach((seat, i) => {
      const base = selected.has(seat.id) || own.has(seat.id)
        ? COLORS.mine
        : seat.state === 'available' ? COLORS.available : COLORS.taken;
      color.copy(base);
      if (i === hovered.current) color.lerp(COLORS.white, 0.35);
      mesh.setColorAt(i, color);
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    invalidate();
  }, [seats, selected, own, invalidate]);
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
    <group key={seats.length /* a different seat count needs new buffers */}>
      <instancedMesh
        ref={fabric}
        args={[geometries.upholstery, undefined, seats.length]}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); setHover(e.instanceId ?? null); }}
        onPointerOut={() => setHover(null)}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          // Ignore the click that ends a drag-to-rotate.
          if (e.delta > 6 || e.instanceId === undefined) return;
          onPick(e.instanceId);
        }}
      >
        <meshStandardMaterial roughness={0.85} />
      </instancedMesh>
      <instancedMesh ref={frame} args={[geometries.frame, undefined, seats.length]}>
        <meshStandardMaterial color={COLORS.frame} roughness={0.5} metalness={0.2} />
      </instancedMesh>
    </group>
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
          c.maxDistance = layout.backZ + 40;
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
  const labelsKey = ordered.map((s) => s.id).join();
  const layout = useMemo(() => computeHallLayout(ordered), [labelsKey]);

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const own = useMemo(() => new Set(ownSeatIds), [ownSeatIds]);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(query.matches);
    const update = () => setReducedMotion(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // Full screen: the browser's real full-screen mode where it exists; otherwise
  // (e.g. iPhone Safari) the hall just covers the window via CSS.
  const root = useRef<HTMLDivElement>(null);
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
  const hoverSeat = hoverIndex !== null && !focusedId ? ordered[hoverIndex] : undefined;
  const hoverPlacement = hoverSeat ? layout.seats.get(hoverSeat.id) : undefined;

  // Neighbours in the same row, for "previous / next seat".
  const rowMates = focusedSeat ? ordered.filter((s) => s.section === focusedSeat.section && s.row === focusedSeat.row) : [];
  const position = focusedSeat ? rowMates.findIndex((s) => s.id === focusedSeat.id) : -1;
  const previous = position > 0 ? rowMates[position - 1] : undefined;
  const next = position >= 0 && position < rowMates.length - 1 ? rowMates[position + 1] : undefined;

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
        frameloop="demand"
        dpr={[1, 1.75]}
        camera={{ fov: 48, near: 0.05, far: 300, position: [0, 20, 60] }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        aria-label="3D view of the cinema"
        onPointerMissed={() => setHoverIndex(null)}
      >
        <color attach="background" args={[COLORS.background]} />
        {/* Dimmed house lights: enough to read the room, the screen does the rest. */}
        <hemisphereLight args={['#e9ddd2', '#1a1517', 0.55]} />
        <ambientLight intensity={0.12} />
        <directionalLight position={[0, 30, 40]} intensity={0.5} color="#fff2e2" />
        <Auditorium layout={layout} />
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
              <strong>Section {hoverSeat.section} · Row {hoverSeat.row} · Seat {hoverSeat.number}</strong>
              <span>{formatPrice(hoverSeat.pricePaise)} · {stateLabel(hoverSeat)}</span>
            </div>
          </Html>
        )}
        <CameraRig layout={layout} focused={focusedPlacement} reducedMotion={reducedMotion} />
      </Canvas>

      {!focusedSeat ? (
        <div className="hall3d-hint" aria-live="polite">
          <span>Click any seat to see the screen from it</span>
          <span className="hall3d-hint-sub">Drag to rotate · scroll to zoom</span>
        </div>
      ) : (
        <div className="hall3d-seatbar" role="region" aria-label="View from your seat" aria-live="polite">
          <div className="hall3d-seatbar-info">
            <div className="eyebrow">THE VIEW FROM HERE</div>
            <strong>Section {focusedSeat.section} · Row {focusedSeat.row} · Seat {focusedSeat.number}</strong>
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
        <button className="hall3d-full" onClick={toggleFull} aria-pressed={full}>
          {full ? '✕ Exit full screen' : '⛶ Full screen'}
        </button>
      </div>
    </div>
  );
}
