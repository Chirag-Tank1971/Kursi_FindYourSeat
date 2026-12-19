/**
 * Keeps the 3D hall smooth by matching quality to what the device can draw.
 *
 * Levels run from best to lightest. The governor is fed the typical frame time
 * once a second and answers with the level to use. It is plain logic with no
 * three.js in it, so it can be tested without a graphics chip.
 */

export interface Level {
  /** high: contact shadows, smooth edges, depth of field. balanced: contact shadows only, cheaper. */
  effects: 'high' | 'balanced' | 'standard';
  /** Pixels drawn per CSS pixel. Fewer is much cheaper, and a little softer. */
  dpr: number;
}

const ALL: Level[] = [
  { effects: 'high', dpr: 1.75 },
  { effects: 'balanced', dpr: 1.25 },
  { effects: 'standard', dpr: 1.5 },
  { effects: 'standard', dpr: 1.25 },
  { effects: 'standard', dpr: 1 },
  { effects: 'standard', dpr: 0.8 },
  { effects: 'standard', dpr: 0.65 },
];

/** The levels that really differ on this screen (an ordinary monitor has nothing above 1). */
export function levelsFor(devicePixelRatio: number, mobile: boolean): Level[] {
  const levels: Level[] = [];
  for (const { effects, dpr } of ALL) {
    if (mobile && effects !== 'standard') continue;
    const level = { effects, dpr: Math.min(dpr, Math.max(0.65, devicePixelRatio)) };
    if (!levels.some((l) => l.effects === level.effects && l.dpr === level.dpr)) levels.push(level);
  }
  return levels;
}

/**
 * A starting level from the graphics chip's name: only a guess, so the
 * governor corrects it. (The number of processor cores says nothing about
 * graphics: many laptops have 8 or more and a small built-in graphics chip.)
 * `still`: reduced motion draws only when something changes, so even software
 * drawing can afford full resolution.
 */
export function startLevel(levels: readonly Level[], gpu: string, mobile: boolean, still = false): number {
  const at = (test: (l: Level) => boolean) => Math.max(0, levels.findIndex(test));
  if (!still && /swiftshader|llvmpipe|software|basic render/i.test(gpu)) return levels.length - 1;
  if (!mobile && /nvidia|geforce|quadro|\brtx\b|radeon (rx|pro)|apple m\d/i.test(gpu)) return 0;
  return at((l) => l.effects === 'standard' && l.dpr <= (mobile ? 1 : 1.25));
}

/** Slower than this (ms, about 50 fps) is worth lowering quality for. */
const SLOW = 20;
/** Far too slow (under 30 fps): drop two levels at once. */
const VERY_SLOW = 34;
/** At 60 fps or better, there may be room for more. */
const SMOOTH = 17.5;
const SLOW_SECONDS = 2;
const SMOOTH_SECONDS = 8;

export class Governor {
  level: number;
  private readonly levels: readonly Level[];
  /** Levels the visitor allows: choosing "High detail" keeps its effects on. */
  private readonly best: number;
  private readonly worst: number;
  private slow = 0;
  private smooth = 0;
  private readonly tooHeavy = new Set<number>();
  /** Where the current run of drops began, to undo them if they don't help. */
  private before: { level: number; ms: number; drops: number } | null = null;
  private capped = false;

  constructor(levels: readonly Level[], level: number, best = 0, worst = levels.length - 1) {
    this.levels = levels;
    this.best = best;
    this.worst = worst;
    this.level = Math.min(worst, Math.max(best, level));
  }

  /** One second of drawing at the current level took `ms` per frame. */
  sample(ms: number): number {
    if (this.capped) return this.level;
    if (ms > SLOW) {
      this.smooth = 0;
      if (++this.slow < SLOW_SECONDS) return this.level;
      this.slow = 0;
      // Two drops and no faster: something else sets the pace, such as a phone
      // in low-power mode (30 fps at most). Give the quality back and stop.
      if (this.before && this.before.drops >= 2 && ms > this.before.ms * 0.9) {
        this.capped = true;
        return (this.level = this.before.level);
      }
      if (this.level >= this.worst) return this.level;
      this.tooHeavy.add(this.level);
      this.before = { level: this.before?.level ?? this.level, ms: this.before?.ms ?? ms, drops: (this.before?.drops ?? 0) + 1 };
      return (this.level = Math.min(this.worst, this.level + (ms > VERY_SLOW ? 2 : 1)));
    }
    this.slow = 0;
    this.before = null;
    // Sharpen again if it stays smooth, but never to a level that was too
    // heavy, and only in resolution: new effects would cause a visible hitch.
    this.smooth = ms <= SMOOTH ? this.smooth + 1 : 0;
    const up = this.level - 1;
    if (this.smooth >= SMOOTH_SECONDS && up >= this.best && !this.tooHeavy.has(up) && this.levels[up]!.effects === this.levels[this.level]!.effects) {
      this.smooth = 0;
      this.level = up;
    }
    return this.level;
  }
}
