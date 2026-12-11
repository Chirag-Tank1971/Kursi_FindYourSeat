/**
 * Kursi's sound: every effect is synthesised with the Web Audio API (no audio
 * files), and the film in the 3D hall is heard from where you sit.
 *
 * Rules it keeps:
 * - Silent until the visitor first clicks or presses a key (browsers require
 *   it, and a page that starts making noise by itself is rude).
 * - One switch, remembered across visits (`kursi-sound`), on by default.
 * - Quiet: effects sit well under speech level; only the film and the moving
 *   curtains make continuous sound, and only while they move.
 * - Nothing plays while the tab is hidden.
 */

export type Effect = 'pick' | 'unpick' | 'blocked' | 'tick' | 'swing' | 'lamp' | 'print' | 'tear' | 'join';

const KEY = 'kursi-sound';
let context: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let enabled = true;
const listeners = new Set<(on: boolean) => void>();

if (typeof window !== 'undefined') {
  enabled = localStorage.getItem(KEY) !== 'off';
  const unlock = () => {
    if (!enabled) return;
    ensureContext();
    void context?.resume().then(() => film.sync());
  };
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
}

function ensureContext() {
  if (context || typeof window === 'undefined' || !window.AudioContext) return context;
  context = new AudioContext({ latencyHint: 'interactive' });
  master = context.createGain();
  master.gain.value = 0.55;
  // A gentle limiter so overlapping effects never clip.
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.ratio.value = 8;
  master.connect(limiter).connect(context.destination);
  noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return context;
}

const ready = () => enabled && !!context && context.state === 'running' && !document.hidden;

export function soundOn() { return enabled; }
export function onSoundChange(listener: (on: boolean) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setSound(on: boolean) {
  enabled = on;
  localStorage.setItem(KEY, on ? 'on' : 'off');
  // Off is a fade to silence, not a suspended context: a suspended context can
  // stall the film video once it is routed through Web Audio.
  if (on) { ensureContext(); void context?.resume().then(() => film.sync()); }
  if (master && context) master.gain.setTargetAtTime(on ? 0.55 : 0, context.currentTime, 0.03);
  film.sync();
  listeners.forEach(listener => listener(on));
}

/* ---------- Building blocks ---------- */

function burst(at: number, { duration, gain, type = 'bandpass', freq, q = 1, to, pan = 0 }: {
  duration: number; gain: number; type?: BiquadFilterType; freq: number; q?: number; to?: number; pan?: number;
}) {
  const ctx = context!;
  const source = ctx.createBufferSource();
  source.buffer = noise;
  source.playbackRate.value = 0.8 + Math.random() * 0.4;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(freq, at);
  if (to) filter.frequency.exponentialRampToValueAtTime(to, at + duration);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain, at + Math.min(0.01, duration / 4));
  amp.gain.exponentialRampToValueAtTime(0.0001, at + duration);
  const panner = ctx.createStereoPanner();
  panner.pan.value = pan;
  source.connect(filter).connect(amp).connect(panner).connect(master!);
  source.start(at, Math.random() * 0.5);
  source.stop(at + duration + 0.05);
}

function tone(at: number, { freq, to, duration, gain, type = 'sine', attack = 0.005 }: {
  freq: number; to?: number; duration: number; gain: number; type?: OscillatorType; attack?: number;
}) {
  const ctx = context!;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, at + duration);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain, at + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + duration);
  osc.connect(amp).connect(master!);
  osc.start(at);
  osc.stop(at + duration + 0.05);
}

/* ---------- The effects ---------- */

const effects: Record<Effect, (t: number) => void> = {
  // Sitting into a velvet seat: a soft low thump and the fabric giving.
  pick: t => {
    tone(t, { freq: 110, to: 55, duration: 0.18, gain: 0.5 });
    burst(t, { duration: 0.12, gain: 0.25, type: 'lowpass', freq: 900 });
  },
  // Getting up: the cushion springs back, lighter and higher.
  unpick: t => {
    burst(t, { duration: 0.1, gain: 0.16, type: 'bandpass', freq: 700, to: 1400, q: 0.8 });
    tone(t, { freq: 140, to: 190, duration: 0.09, gain: 0.18 });
  },
  // Not allowed: two dull knocks on wood.
  blocked: t => {
    for (const d of [0, 0.11]) {
      tone(t + d, { freq: 180, to: 120, duration: 0.07, gain: 0.32, type: 'triangle' });
      burst(t + d, { duration: 0.04, gain: 0.12, freq: 1200, q: 2 });
    }
  },
  // The poster row clicking past a detent.
  tick: t => burst(t, { duration: 0.025, gain: 0.22, freq: 3200, q: 4 }),
  // The lamp swinging on its arm: a short air movement.
  swing: t => burst(t, { duration: 0.34, gain: 0.08, freq: 500, to: 1100, q: 0.7 }),
  // A pull-cord switch: the cord drawn down, the switch's bright "ting", and
  // the bead chain rattling back up.
  lamp: t => {
    burst(t, { duration: 0.12, gain: 0.07, freq: 1400, to: 3200, q: 1.2 });
    const click = t + 0.11;
    burst(click, { duration: 0.012, gain: 0.35, type: 'highpass', freq: 3000 });
    // Two slightly inharmonic partials: small metal, not a bell.
    tone(click, { freq: 3150, duration: 0.38, gain: 0.12, attack: 0.002 });
    tone(click, { freq: 4720, duration: 0.22, gain: 0.05, attack: 0.002 });
    for (let i = 0; i < 4; i++) burst(click + 0.06 + i * 0.024, { duration: 0.01, gain: 0.08 - i * 0.015, freq: 5200, q: 5 });
  },
  // A ticket printer: a little motor and a rattle of print-head steps.
  print: t => {
    tone(t, { freq: 190, duration: 1.1, gain: 0.03, type: 'sawtooth', attack: 0.05 });
    for (let i = 0; i < 26; i++) burst(t + i * 0.038, { duration: 0.018, gain: 0.1, freq: 2600 + (i % 3) * 400, q: 3 });
  },
  // Tearing the stub along its perforation.
  tear: t => {
    for (let i = 0; i < 9; i++) burst(t + i * 0.022 + Math.random() * 0.01, { duration: 0.03, gain: 0.16, type: 'highpass', freq: 1800 + i * 120 });
  },
  // A friend joined the party: two soft notes, rising.
  join: t => {
    tone(t, { freq: 659, duration: 0.35, gain: 0.08, attack: 0.01 });
    tone(t + 0.12, { freq: 880, duration: 0.5, gain: 0.08, attack: 0.01 });
  },
};

export function play(effect: Effect) {
  if (!ready()) return;
  effects[effect](context!.currentTime + 0.005);
}

/* ---------- The film, heard from your seat ---------- */

/**
 * The trailer playing on the 3D screen, routed through an HRTF panner placed
 * at the screen. The listener follows the camera every frame (Hall3D), so the
 * sound comes from in front, to the side or far away, exactly as the picture
 * does. The video stays muted (and silent) until sound is allowed.
 */
export const film = {
  video: null as HTMLVideoElement | null,
  source: null as MediaElementAudioSourceNode | null,
  panner: null as PannerNode | null,
  level: null as GainNode | null,
  screen: [0, 4, 0] as [number, number, number],

  attach(video: HTMLVideoElement, screen: [number, number, number]) {
    this.detach();
    this.video = video;
    this.screen = screen;
    this.sync();
  },
  detach() {
    if (this.video) this.video.muted = true;
    this.source?.disconnect();
    this.video = null;
    this.source = null;
  },
  /** Connect (once allowed) and mute or unmute to match the switch. */
  sync() {
    const video = this.video;
    if (!video) return;
    const live = enabled && !!context && context.state === 'running';
    if (live && !this.source) {
      const ctx = context!;
      this.source = ctx.createMediaElementSource(video);
      this.panner = ctx.createPanner();
      Object.assign(this.panner, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 9, rolloffFactor: 1.2 });
      this.panner.positionX.value = this.screen[0];
      this.panner.positionY.value = this.screen[1];
      this.panner.positionZ.value = this.screen[2];
      this.level = ctx.createGain();
      this.level.gain.value = 0.7;
      this.source.connect(this.panner).connect(this.level).connect(master!);
    }
    video.muted = !live;
  },
  /** Where the ears are: the 3D camera's position and the way it faces. */
  listen(position: { x: number; y: number; z: number }, forward: { x: number; y: number; z: number }) {
    if (!context || !this.source) return;
    const l = context.listener;
    const t = context.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(position.x, t, 0.05);
      l.positionY.setTargetAtTime(position.y, t, 0.05);
      l.positionZ.setTargetAtTime(position.z, t, 0.05);
      l.forwardX.setTargetAtTime(forward.x, t, 0.05);
      l.forwardY.setTargetAtTime(forward.y, t, 0.05);
      l.forwardZ.setTargetAtTime(forward.z, t, 0.05);
      l.upY.value = 1;
    } else {
      l.setPosition(position.x, position.y, position.z);
      l.setOrientation(forward.x, forward.y, forward.z, 0, 1, 0);
    }
  },
};

/* ---------- Stage curtains ---------- */

/**
 * Asks to start audio without a click. Browsers refuse on a first visit, but
 * allow it where the visitor has let the site play sound before (Chrome's
 * media engagement, Safari's per-site setting), so the opening curtains are
 * heard there. Refused is fine: everything just stays silent.
 */
export async function tryStartAudio(): Promise<boolean> {
  if (!enabled || !ensureContext()) return false;
  try {
    // A refused resume can hang rather than fail: don't wait more than a moment.
    await Promise.race([context!.resume(), new Promise(resolve => setTimeout(resolve, 300))]);
  } catch { /* refused */ }
  film.sync();
  return context!.state === 'running';
}

/**
 * Calls `callback` once audio is actually running: now, or whenever the
 * browser lets it start (a click, or a site permission that arrives late).
 * Returns a function that stops waiting.
 */
export function whenAudioRuns(callback: () => void): () => void {
  if (!enabled || !ensureContext()) return () => {};
  if (context!.state === 'running') { callback(); return () => {}; }
  const onChange = () => { if (context!.state === 'running') { stop(); callback(); } };
  const stop = () => context!.removeEventListener('statechange', onChange);
  context!.addEventListener('statechange', onChange);
  void context!.resume().catch(() => {});
  return stop;
}

/** Gentle in-out curve, for sound that follows an eased movement. */
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** A metal curtain ring sliding over a rail joint. */
function ring(at: number, gain: number, pan: number) {
  burst(at, { duration: 0.016, gain: gain * 0.5, freq: 5200, q: 6, pan });
  const ctx = context!;
  const osc = ctx.createOscillator();
  osc.frequency.value = 2400 + Math.random() * 900;
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain * 0.18, at + 0.002);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
  const panner = ctx.createStereoPanner();
  panner.pan.value = pan;
  osc.connect(amp).connect(panner).connect(master!);
  osc.start(at);
  osc.stop(at + 0.07);
}

type Voice = { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode };

function voice(pan: number, type: BiquadFilterType = 'bandpass'): Voice {
  const ctx = context!;
  const source = ctx.createBufferSource();
  source.buffer = noise;
  source.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.Q.value = 0.7;
  filter.frequency.value = 400;
  const gain = ctx.createGain();
  gain.gain.value = 0;
  const panner = ctx.createStereoPanner();
  panner.pan.value = pan;
  source.connect(filter).connect(gain).connect(panner).connect(master!);
  source.start();
  return { source, filter, gain };
}

const SIDES = [-0.65, 0.65];

/**
 * The 3D stage curtains (StageCurtains.tsx), heard as they move. Called every
 * frame with each curtain's rail speed, so the sound follows the cloth exactly:
 * the opening run, a visitor dragging a curtain, the coast to a stop, and a
 * hand brushing through the velvet.
 */
export const curtains = {
  voices: null as Voice[] | null,
  brush: null as Voice | null,
  travelled: [0, 0],
  lastSpeed: [0, 0],

  /**
   * @param rails  each curtain's rail speed, world units/s (the opening run peaks near 28)
   * @param brush  how fast a pointer is moving through the cloth, world units/s
   * @param stops  per curtain: did it just hit the end of its rail?
   * @param dt     seconds since the last call
   */
  update(rails: number[], brush: number, stops: boolean[], dt: number) {
    if (!ready()) { this.quiet(); return; }
    const ctx = context!;
    if (!this.voices) {
      this.voices = SIDES.map(pan => voice(pan));
      this.brush = voice(0, 'highpass');
    }
    const t = ctx.currentTime;
    rails.forEach((raw, i) => {
      const speed = Math.abs(raw);
      const level = Math.min(1, speed / 26);
      const v = this.voices![i]!;
      // Velvet: a low rustle that opens up and brightens as it moves faster.
      v.gain.gain.setTargetAtTime(0.2 * level ** 1.4, t, 0.05);
      v.filter.frequency.setTargetAtTime(260 + 1100 * level, t, 0.08);
      // Rings: one click per joint in the rail, so faster means more clicks.
      this.travelled[i]! += speed * dt;
      while (this.travelled[i]! >= 2.4) {
        this.travelled[i]! -= 2.4;
        if (level > 0.06) ring(t + Math.random() * 0.02, 0.25 + 0.75 * level, SIDES[i]!);
      }
      // Thrown against the end of the rail: the rings bunch with a soft thud.
      if (stops[i] && this.lastSpeed[i]! > 4) {
        const hit = Math.min(1, this.lastSpeed[i]! / 30);
        burst(t, { duration: 0.12, gain: 0.25 * hit, type: 'lowpass', freq: 500, pan: SIDES[i]! });
        for (let k = 0; k < 4; k++) ring(t + k * 0.018, 0.5 * hit, SIDES[i]!);
      }
      this.lastSpeed[i] = speed;
    });
    const touch = Math.min(1, brush / 60);
    this.brush!.gain.gain.setTargetAtTime(0.07 * touch, t, 0.06);
    this.brush!.filter.frequency.setTargetAtTime(1800 + 2000 * touch, t, 0.1);
  },

  quiet() {
    if (!context || !this.voices) return;
    const t = context.currentTime;
    for (const v of [...this.voices, this.brush!]) v.gain.gain.setTargetAtTime(0, t, 0.05);
  },

  /** The curtains left the page: fade out and free the sound. */
  stop() {
    if (!context || !this.voices) return;
    const t = context.currentTime;
    for (const v of [...this.voices, this.brush!]) {
      v.gain.gain.setTargetAtTime(0, t, 0.05);
      v.source.stop(t + 0.4);
    }
    this.voices = null;
    this.brush = null;
    this.travelled = [0, 0];
    this.lastSpeed = [0, 0];
  },

  /**
   * The CSS curtains (phones and slow machines): the same sound, scheduled
   * along the animation's own timing (styles.css: curtain-left/right).
   */
  run(delay: number, duration: number) {
    if (!ready()) return;
    const start = context!.currentTime + delay;
    const steps = 48;
    const speed = new Float32Array(steps);
    for (let k = 0; k < steps; k++) speed[k] = (easeInOut((k + 1) / steps) - easeInOut(k / steps)) * steps / 3;
    SIDES.forEach((pan, i) => {
      const v = voice(pan);
      const gains = speed.map(s => 0.2 * Math.min(1, s) ** 1.4 + 0.0001);
      const freqs = speed.map(s => 260 + 1100 * Math.min(1, s));
      v.gain.gain.setValueCurveAtTime(gains, start + i * 0.05, duration);
      v.filter.frequency.setValueCurveAtTime(freqs, start + i * 0.05, duration);
      v.source.stop(start + duration + 0.3);
      // Rings at even distances along the rail: bunched where the curtain is fast.
      for (let n = 1; n < 12; n++) {
        let lo = 0, hi = 1;
        for (let b = 0; b < 14; b++) { const mid = (lo + hi) / 2; if (easeInOut(mid) < n / 12) lo = mid; else hi = mid; }
        const at = start + i * 0.05 + lo * duration;
        const s = speed[Math.min(steps - 1, Math.floor(lo * steps))]!;
        ring(at + Math.random() * 0.015, 0.3 + 0.6 * Math.min(1, s), pan);
      }
    });
  },
};
