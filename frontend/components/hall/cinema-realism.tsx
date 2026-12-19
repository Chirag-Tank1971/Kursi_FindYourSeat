'use client';

/**
 * The "realism layer" of the 3D cinema: everything that makes it look like a
 * photograph of a room rather than a diagram, kept apart from the seat logic.
 *
 * - FilmScreen: a real film plays on the screen, and the screen's average
 *   colour lights the room (a blue scene washes the seats blue), which is how
 *   a dark auditorium actually looks.
 * - Textures: CC0 fabric, carpet and linen relief maps from Poly Haven,
 *   shrunk to 512 px (about 150 KB in all) and loaded AFTER the hall appears.
 * - Wall washes: soft up/down light cones painted on the side walls, the
 *   classic cinema sconce look, without the cost of real spotlights.
 * - Atmosphere: a faint warm haze in the air (thicker with distance, as in
 *   a real auditorium with a projector running) and a glow in the air in
 *   front of the screen.
 * - Colour grade: a warm "golden hour" film grade applied after the tone
 *   curve, generated in code as a 3D lookup table.
 * - CinemaEffects: post-processing (soft contact shadows, glow, film tone
 *   curve, vignette, grain), with the expensive parts only in "high" quality.
 *
 * Media credits: film trailer "Sintel" (c) Blender Foundation, durian.blender.org,
 * CC BY 3.0. Textures from polyhaven.com, CC0.
 */

import type { Governor, Level } from './quality-governor';
import { useFrame, useThree } from '@react-three/fiber';
import { Bloom, DepthOfField, EffectComposer, LUT, N8AO, Noise, ToneMapping, Vignette } from '@react-three/postprocessing';
import { LookupTexture, ToneMappingMode } from 'postprocessing';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { film as filmSound } from '../sound/sound';

export const FILM_URL = '/media/sintel-trailer-480p.mp4';
export const FILM_CREDIT = 'Film: Sintel trailer © Blender Foundation · CC BY 3.0';

export type Quality = Level['effects'];

/* ------------------------------------------------------------------ textures */

export interface CinemaTextures {
  velvetNormal: THREE.Texture;
  velvetRough: THREE.Texture;
  carpetNormal: THREE.Texture;
  carpetRough: THREE.Texture;
  carpetPattern: THREE.Texture;
  linenNormal: THREE.Texture;
  /** Seat textures, scaled for seat UVs in metres (see makeSeatModels). */
  seat: {
    fabricColor: THREE.Texture | null;
    fabricNormal: THREE.Texture;
    leatherColor: THREE.Texture | null;
    wovenNormal: THREE.Texture;
    leatherNormal: THREE.Texture;
    leatherRough: THREE.Texture;
  };
}

/**
 * The woven pattern of a cinema carpet: dark burgundy with a small repeating
 * motif. Drawn in code: one 256 px tile covers about 1.2 m of floor.
 */
function makeCarpetPattern(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#2b1b21';
  g.fillRect(0, 0, size, size);
  // Fine fibre speckle (deterministic, so every tile matches its neighbour).
  for (let y = 0; y < size; y += 2)
    for (let x = 0; x < size; x += 2) {
      const n = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      if (Math.abs(n) > 0.82) {
        g.fillStyle = n > 0 ? 'rgba(80,52,60,0.55)' : 'rgba(16,10,13,0.6)';
        g.fillRect(x, y, 2, 2);
      }
    }
  // Motif: small diamonds on a half-drop grid, plus a faint gold dot between them.
  const diamond = (cx: number, cy: number, r: number, color: string) => {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(cx, cy - r);
    g.lineTo(cx + r, cy);
    g.lineTo(cx, cy + r);
    g.lineTo(cx - r, cy);
    g.closePath();
    g.fill();
  };
  for (let row = 0; row <= 4; row++)
    for (let col = 0; col <= 4; col++) {
      const cx = col * 64 + (row % 2 ? 32 : 0);
      const cy = row * 64;
      diamond(cx, cy, 13, '#40262f');
      diamond(cx, cy, 6, '#5b3a3e');
      g.fillStyle = 'rgba(176,138,84,0.55)';
      g.fillRect(cx + 31, cy + 31, 3, 3);
    }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

let texturesPromise: Promise<CinemaTextures> | null = null;

function loadCinemaTextures(): Promise<CinemaTextures> {
  const loader = new THREE.TextureLoader();
  const load = async (file: string, repeat: number) => {
    const texture = await loader.loadAsync(`/textures/${file}`);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(repeat, repeat);
    texture.anisotropy = 8;
    return texture;
  };
  // Baked grayscale tiles tint the instances. Match each tile's repeat to
  // its relief map so dye and grain stay aligned on curved upholstery.
  const seatColor = async (kind: string, metres: number) => {
    const texture = await load(`seat-${kind}.webp`, 1 / metres).catch(() => null);
    if (texture) {
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
    }
    return texture;
  };
  // Floor, risers, walls and seat upholstery use UVs in metres (see worldUVs).
  return Promise.all([
    load('velvet-normal.jpg', 2.5),
    load('velvet-rough.jpg', 2.5),
    load('carpet-normal.jpg', 1 / 0.5),
    load('carpet-rough.jpg', 1 / 0.5),
    load('linen-normal.jpg', 1 / 0.6),
    load('leather-normal.jpg', 1 / 0.4),
    load('leather-rough.jpg', 1 / 0.4),
    seatColor('fabric', 0.2),
    load('seat-fabric-normal.webp', 1 / 0.2),
    seatColor('leather', 0.4),
  ]).then(([velvetNormal, velvetRough, carpetNormal, carpetRough, linenNormal, leatherNormal, leatherRough, fabricColor, fabricNormal, leatherColor]) => {
    const carpetPattern = makeCarpetPattern();
    carpetPattern.repeat.set(1 / 1.2, 1 / 1.2);
    // The same linen at clothing scale, for the audience: a tile every 15 cm.
    const at = (texture: THREE.Texture, metres: number) => {
      const copy = texture.clone();
      copy.repeat.set(1 / metres, 1 / metres);
      copy.needsUpdate = true;
      return copy;
    };
    const seat = {
      fabricColor,
      fabricNormal,
      leatherColor,
      wovenNormal: at(linenNormal, 0.15),
      leatherNormal,
      leatherRough,
    };
    return { velvetNormal, velvetRough, carpetNormal, carpetRough, carpetPattern, linenNormal, seat };
  });
}

/**
 * The textures, or null until they have loaded. The hall renders immediately
 * with plain materials and upgrades itself when these arrive; a failed
 * download simply leaves the plain look.
 */
export function useCinemaTextures(): CinemaTextures | null {
  const [textures, setTextures] = useState<CinemaTextures | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    let live = true;
    texturesPromise ??= loadCinemaTextures().catch((error: unknown) => {
      texturesPromise = null; // allow a retry next time the hall mounts
      throw error;
    });
    texturesPromise.then(
      (loaded) => {
        if (!live) return;
        setTextures(loaded);
        invalidate();
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [invalidate]);
  return textures;
}

/**
 * Give a geometry UVs in world metres by projecting each face along its main
 * axis ("box mapping"). Stretched boxes like a 22 m wide riser then show the
 * carpet at its true size instead of one tile smeared across the room.
 */
export function worldUVs<T extends THREE.BufferGeometry>(geometry: T): T {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    const ax = Math.abs(normal.getX(i));
    const ay = Math.abs(normal.getY(i));
    const az = Math.abs(normal.getZ(i));
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    if (ay >= ax && ay >= az) [uv[i * 2], uv[i * 2 + 1]] = [x, z];
    else if (ax >= az) [uv[i * 2], uv[i * 2 + 1]] = [z, y];
    else [uv[i * 2], uv[i * 2 + 1]] = [x, y];
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geometry;
}

/* ---------------------------------------------------------------- the screen */

interface FilmScreenProps {
  width: number;
  height: number;
  position: [number, number, number];
  /** Picture shown until the film starts, or instead of it. */
  still: THREE.Texture;
  /** Play the film (off for reduced motion: the still stays, the light is steady). */
  enabled: boolean;
  /** Pause while the hall is scrolled out of view. */
  paused: boolean;
}

const DEFAULT_SCREEN_LIGHT = new THREE.Color('#ffd2a8');

export function FilmScreen({ width, height, position, still, enabled, paused }: FilmScreenProps) {
  const light = useRef<THREE.RectAreaLight>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [film, setFilm] = useState<THREE.VideoTexture | null>(null);
  // Latest measured colour and brightness of the picture.
  const sample = useRef({ color: DEFAULT_SCREEN_LIGHT.clone(), level: 0.45 });
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    if (!enabled) return;
    const video = document.createElement('video');
    video.src = FILM_URL;
    video.muted = true; // browsers only autoplay muted video
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    videoRef.current = video;
    // Its sound comes from the screen, heard from wherever the camera is (sound.ts).
    filmSound.attach(video, position);

    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;
    let live = true;
    const onPlaying = () => {
      if (!live) return;
      // Fill the 2.39:1 scope screen: crop the top and bottom of a 16:9 file
      // (the trailer is letterboxed, so this only trims the black bars).
      const fileAspect = video.videoWidth / video.videoHeight;
      const screenAspect = width / height;
      if (fileAspect && fileAspect < screenAspect) {
        const keep = fileAspect / screenAspect;
        texture.repeat.set(1, keep);
        texture.offset.set(0, (1 - keep) / 2);
      }
      setFilm(texture);
      invalidate();
    };
    video.addEventListener('playing', onPlaying, { once: true });
    void video.play().catch(() => {}); // autoplay blocked: keep the still

    // Measure the picture ~8 times a second on a tiny canvas: average colour
    // for the room light, luminance for its strength.
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 4;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const timer = window.setInterval(() => {
      if (!context || video.readyState < 2 || video.paused) return;
      context.drawImage(video, 0, 0, 8, 4);
      const data = context.getImageData(0, 0, 8, 4).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i]!;
        g += data[i + 1]!;
        b += data[i + 2]!;
      }
      const n = (data.length / 4) * 255;
      const color = new THREE.Color().setRGB(r / n, g / n, b / n, THREE.SRGBColorSpace);
      const level = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
      // Keep the hue, normalise the strength (the level drives intensity).
      const peak = Math.max(color.r, color.g, color.b, 0.02);
      sample.current = { color: color.multiplyScalar(1 / peak), level };
    }, 120);

    return () => {
      live = false;
      window.clearInterval(timer);
      filmSound.detach();
      video.pause();
      video.removeAttribute('src');
      video.load(); // release the network connection and decoder
      videoRef.current = null;
      texture.dispose();
      setFilm(null);
      sample.current = { color: DEFAULT_SCREEN_LIGHT.clone(), level: 0.45 };
    };
  }, [enabled, width, height, invalidate]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (paused) video.pause();
    else void video.play().catch(() => {});
  }, [paused, film]);

  const facing = useMemo(() => new THREE.Vector3(), []);
  useFrame((state, delta) => {
    // The ears go where the camera goes.
    filmSound.listen(state.camera.position, state.camera.getWorldDirection(facing));
    const current = light.current;
    if (!current) return;
    // Ease towards the measured values: real screen light changes quickly but
    // not in hard steps.
    const amount = 1 - Math.exp(-8 * Math.min(delta, 0.1));
    current.color.lerp(sample.current.color, amount);
    current.intensity = THREE.MathUtils.lerp(current.intensity, 1.5 + 11 * sample.current.level, amount);
  });

  return (
    <>
      <mesh position={position}>
        <planeGeometry args={[width, height]} />
        <meshBasicMaterial key={film ? 'film' : 'still'} map={film ?? still} toneMapped={false} fog={false} />
      </mesh>
      {/* The screen is the main light in a cinema: it spills onto the seats. */}
      <rectAreaLight
        ref={light}
        position={[position[0], position[1], position[2] + 0.05]}
        rotation-y={Math.PI}
        width={width}
        height={height}
        intensity={5}
        color={DEFAULT_SCREEN_LIGHT}
      />
    </>
  );
}

/* --------------------------------------------------------------- wall washes */

let washTexture: THREE.CanvasTexture | null = null;

/** Light from a wall sconce: a soft cone up and a soft cone down the wall. */
function getWashTexture(): THREE.CanvasTexture {
  if (washTexture) return washTexture;
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  const image = g.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.abs(y - h / 2) / (h / 2); // 0 at the fixture, 1 at the ends
      const spread = 0.18 + 0.82 * d; // the cone widens away from the fixture
      const across = Math.abs(x - w / 2) / ((w / 2) * spread);
      const alpha = Math.pow(1 - d, 1.7) * Math.max(0, 1 - across * across);
      const i = (y * w + x) * 4;
      image.data[i] = 255;
      image.data[i + 1] = 255;
      image.data[i + 2] = 255;
      image.data[i + 3] = Math.round(255 * Math.min(1, alpha));
    }
  g.putImageData(image, 0, 0);
  washTexture = new THREE.CanvasTexture(canvas);
  washTexture.colorSpace = THREE.SRGBColorSpace;
  return washTexture;
}

/** Wall-wash glows at the given fixture positions on the side walls. */
export function WallWashes({ fixtures, wallX }: { fixtures: THREE.Vector3[]; wallX: number }) {
  const texture = getWashTexture();
  return (
    <group>
      {fixtures.map((p) => {
        const side = Math.sign(p.x);
        return (
          <mesh key={`${p.x}:${p.z}`} position={[side * wallX, p.y, p.z]} rotation-y={(-side * Math.PI) / 2}>
            <planeGeometry args={[2.1, 5.6]} />
            <meshBasicMaterial
              map={texture}
              color="#ffb26b"
              transparent
              opacity={0.85}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              fog={false}
            />
          </mesh>
        );
      })}
    </group>
  );
}

/* -------------------------------------------------------------- atmosphere */

/**
 * Warm haze in the air: exponential fog whose density follows the camera's
 * distance to the hall, so the overview (far away) and a seat (inside) both
 * get about the same, gentle amount instead of the overview drowning in it.
 */
export function HallHaze({ centre, color = '#221610', amount = 0.3 }: { centre: THREE.Vector3; color?: string; amount?: number }) {
  const scene = useThree((state) => state.scene);
  const fog = useMemo(() => new THREE.FogExp2(color, 0.01), [color]);
  useEffect(() => {
    scene.fog = fog;
    return () => { scene.fog = null; };
  }, [scene, fog]);
  useFrame(({ camera }) => {
    fog.density = amount / Math.max(16, camera.position.distanceTo(centre));
  });
  return null;
}

let hazeTexture: THREE.CanvasTexture | null = null;
function getHazeTexture() {
  if (hazeTexture) return hazeTexture;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d')!;
  const glow = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  glow.addColorStop(0, 'rgba(255,255,255,1)');
  glow.addColorStop(0.45, 'rgba(255,255,255,0.45)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, 128, 128);
  hazeTexture = new THREE.CanvasTexture(canvas);
  return hazeTexture;
}

/**
 * Light from the screen caught in the haze: a few soft, stacked glow layers
 * in the air in front of the screen, fading with distance from it.
 */
export function ScreenHaze({ width, height, centre }: { width: number; height: number; centre: [number, number, number] }) {
  const texture = getHazeTexture();
  const layers = [
    { z: 1.2, scale: 1.25, opacity: 0.028 },
    { z: 3.2, scale: 1.45, opacity: 0.02 },
    { z: 6.0, scale: 1.7, opacity: 0.014 },
  ];
  return (
    <group>
      {layers.map((layer) => (
        <mesh key={layer.z} position={[centre[0], centre[1] - height * 0.1, centre[2] + layer.z]} raycast={() => null}>
          <planeGeometry args={[width * layer.scale, height * layer.scale * 1.5]} />
          <meshBasicMaterial
            map={texture}
            color="#ffd2a1"
            transparent
            opacity={layer.opacity}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
            fog={false}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

/* ------------------------------------------------------------- environment */

/**
 * A faint studio reflection so metal and glass (cup holders, rail, door bars)
 * catch highlights instead of looking like matte plastic. Generated in code
 * (three.js RoomEnvironment); kept very dim so the room stays dark.
 */
export function SoftReflections({ intensity = 0.08 }: { intensity?: number }) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    const generator = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const environment = generator.fromScene(room, 0.04).texture;
    scene.environment = environment;
    scene.environmentIntensity = intensity;
    generator.dispose();
    room.dispose();
    return () => {
      scene.environment = null;
      environment.dispose();
    };
  }, [gl, scene, intensity]);
  return null;
}

/* ----------------------------------------------------------- quality guard */

/**
 * Feeds the governor (quality-governor.ts) the typical frame time once a
 * second. The median, so a single hitch while something loads doesn't count,
 * and nothing during the first second after a change, while shaders compile.
 * Only runs while frames are drawn continuously: otherwise "few frames" would
 * just mean "nothing moved".
 */
export function QualityGuard({ active, governor, level, onLevel }: { active: boolean; governor: Governor | null; level: number; onLevel: (level: number) => void }) {
  const stats = useRef({ warmup: 1, time: 0, frames: [] as number[] });
  useEffect(() => {
    stats.current = { warmup: 1, time: 0, frames: [] };
  }, [active, governor, level]);
  useFrame((_, delta) => {
    if (!active || !governor) return;
    const s = stats.current;
    if (s.warmup > 0) {
      s.warmup -= delta;
      return;
    }
    s.time += delta;
    s.frames.push(delta * 1000);
    if (s.time < 1 || s.frames.length < 5) return;
    const median = s.frames.sort((a, b) => a - b)[s.frames.length >> 1]!;
    s.time = 0;
    s.frames = [];
    const next = governor.sample(median);
    if (next !== level) onLevel(next);
  });
  return null;
}

/* ----------------------------------------------------------- post-processing */

/**
 * The film grade as a 3D lookup table: warm white balance, shadows lifted
 * towards warm brown (light caught in the haze), brighter mid-tones and a
 * touch more colour. Applied after the tone curve; built in code.
 */
function makeCinemaGrade(): LookupTexture {
  const lut = LookupTexture.createNeutral(32);
  const data = lut.image.data as unknown as { length: number; [i: number]: number };
  const unit = data instanceof Uint8Array ? 255 : 1;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i]! / unit;
    let g = data[i + 1]! / unit;
    let b = data[i + 2]! / unit;
    // Warm white balance.
    r *= 1.05;
    b *= 0.9;
    // Lift the blacks a little, towards warm brown.
    r += 0.006 * (1 - r);
    g += 0.0035 * (1 - g);
    b += 0.002 * (1 - b);
    // Brighter mid-tones, so the room reads without blowing out the screen.
    r = Math.pow(clamp(r), 0.86);
    g = Math.pow(clamp(g), 0.86);
    b = Math.pow(clamp(b), 0.86);
    // A little more saturation.
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    data[i] = clamp(luma + (r - luma) * 1.1) * unit;
    data[i + 1] = clamp(luma + (g - luma) * 1.1) * unit;
    data[i + 2] = clamp(luma + (b - luma) * 1.1) * unit;
  }
  lut.needsUpdate = true;
  return lut;
}

let cinemaGrade: LookupTexture | null = null;

/**
 * Camera-like finishing. "standard" keeps the cheap effects (glow, tone curve,
 * vignette, grain). "balanced" adds ambient occlusion (soft shadows where seats
 * meet the floor and walls meet the ceiling). "high" adds 4x anti-aliasing and,
 * from a seat, depth of field focused on the screen.
 */
export function CinemaEffects({ quality, compact, focus }: { quality: Quality; compact: boolean; focus: THREE.Vector3 | null }) {
  const effects: ReactElement[] = [];
  if (quality !== 'standard')
    effects.push(<N8AO key="ao" halfRes quality={quality === 'high' ? 'medium' : 'performance'} aoRadius={0.9} distanceFalloff={0.6} intensity={2.4} />);
  // Seated, the eye is on the screen: the seat backs a metre away go softly
  // out of focus, like a photo taken from that seat. High quality only.
  if (quality === 'high' && focus)
    effects.push(<DepthOfField key="dof" target={focus} worldFocusRange={14} bokehScale={1.3} resolutionScale={0.5} />);
  effects.push(
    <Bloom key="bloom" mipmapBlur intensity={0.7} luminanceThreshold={0.72} luminanceSmoothing={0.2} />,
    <ToneMapping key="tone" mode={ToneMappingMode.ACES_FILMIC} />,
    <LUT key="grade" lut={(cinemaGrade ??= makeCinemaGrade())} />,
    <Vignette key="vignette" offset={0.28} darkness={0.62} />,
  );
  if (!compact) effects.push(<Noise key="grain" opacity={0.02} />);
  return (
    <EffectComposer key={quality} multisampling={quality === 'high' ? 4 : 0}>
      {effects}
    </EffectComposer>
  );
}
