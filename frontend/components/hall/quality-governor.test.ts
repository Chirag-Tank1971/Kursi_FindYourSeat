import assert from 'node:assert/strict';
import test from 'node:test';
import { Governor, levelsFor, startLevel } from './quality-governor.ts';

const run = (g: Governor, seconds: number, ms: (level: number) => number) => {
  for (let i = 0; i < seconds; i++) g.sample(ms(g.level));
  return g.level;
};

test('levels that look the same on an ordinary screen are merged', () => {
  const levels = levelsFor(1, false);
  assert.deepEqual(levels.map((l) => `${l.effects} ${l.dpr}`), ['high 1', 'balanced 1', 'standard 1', 'standard 0.8', 'standard 0.65']);
  assert.ok(levelsFor(3, true).every((l) => l.effects === 'standard'));
});

test('the starting level follows the graphics chip, not the processor', () => {
  const levels = levelsFor(1, false);
  assert.equal(levels[startLevel(levels, 'ANGLE (NVIDIA GeForce RTX 3060)', false)]!.effects, 'high');
  assert.equal(levels[startLevel(levels, 'ANGLE (Intel, Intel(R) UHD Graphics)', false)]!.effects, 'standard');
  assert.equal(levels[startLevel(levels, 'ANGLE (AMD Radeon(TM) Graphics)', false)]!.effects, 'standard');
  assert.equal(startLevel(levels, 'Google SwiftShader', false), levels.length - 1);
  assert.equal(levels[startLevel(levels, 'Google SwiftShader', false, true)]!.dpr, 1);
  const phone = levelsFor(3, true);
  assert.equal(phone[startLevel(phone, 'Adreno (TM) 610', true)]!.dpr, 1);
});

test('a slow device settles at the first level it can hold, without bouncing', () => {
  const levels = levelsFor(2, false);
  const cost = (level: number) => [60, 40, 30, 24, 16, 12, 10][level]!;
  const g = new Governor(levels, 0);
  const settled = run(g, 30, cost);
  assert.ok(cost(settled) <= 20);
  assert.equal(run(g, 120, cost), settled);
});

test('a strong phone gets sharper', () => {
  const levels = levelsFor(3, true);
  const g = new Governor(levels, startLevel(levels, 'Apple GPU', true));
  assert.equal(levels[run(g, 60, () => 16.7)]!.dpr, 1.5);
});

test('a 30 fps limit that lower quality cannot fix gives the quality back', () => {
  const g = new Governor(levelsFor(3, true), 2);
  assert.equal(run(g, 60, () => 33.3), 2);
});

test('one slow second changes nothing', () => {
  const g = new Governor(levelsFor(1, false), 2);
  g.sample(60);
  assert.equal(g.sample(16.7), 2);
});

test("the visitor's choice limits the range", () => {
  const g = new Governor(levelsFor(2, false), 0, 0, 1);
  assert.equal(run(g, 30, (l) => 60 - l * 10), 1);
});
