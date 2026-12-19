import assert from 'node:assert/strict';
import test from 'node:test';
import { orbitLimits } from './camera-bounds.ts';

const room = {
  halfWidth: 8,
  backZ: 20,
  rows: Array.from({ length: 12 }, (_, i) => ({ z: 6 + i * 1.1, floorY: i * 0.3 })),
} as unknown as Parameters<typeof orbitLimits>[0];
const openTilt = 0.9;

for (const x of [0, -4, 4]) {
  test(`every reachable camera position stays between the walls (aiming at x=${x})`, () => {
    const target = { x, y: 1.5, z: 12 };
    for (let distance = 6; distance <= 40; distance += 0.5)
      for (let azimuth = -1.5; azimuth <= 1.5; azimuth += 0.1)
        for (let polar = 0; polar <= 1.6; polar += 0.1) {
          const l = orbitLimits(room, target, openTilt, { distance, azimuth, polar });
          assert.ok(l.minAzimuth <= 0 && l.maxAzimuth >= 0 && l.maxPolar >= openTilt);
          const a = Math.min(l.maxAzimuth, Math.max(l.minAzimuth, azimuth));
          const p = Math.min(l.maxPolar, Math.max(l.minPolar, polar));
          const px = x + distance * Math.sin(p) * Math.sin(a);
          const pz = target.z + distance * Math.sin(p) * Math.cos(a);
          assert.ok(Math.abs(px) < room.halfWidth, `through a side wall: x=${px}`);
          assert.ok(p <= openTilt + 1e-9 || pz < room.backZ, `low and behind the back wall: z=${pz}`);
        }
  });
}

test('close in, the camera can still look around freely', () => {
  const l = orbitLimits(room, { x: 0, y: 1.5, z: 12 }, openTilt, { distance: 6, azimuth: 0, polar: 1 });
  assert.ok(l.maxAzimuth > 1);
  assert.ok(l.maxPolar > openTilt);
});

test('the tilt limit closes in smoothly while zooming out', () => {
  let last = Infinity;
  for (let distance = 6; distance <= 40; distance += 0.1) {
    const { maxPolar } = orbitLimits(room, { x: 0, y: 1.5, z: 12 }, openTilt, { distance, azimuth: 0, polar: 1.35 });
    assert.ok(last === Infinity || Math.abs(maxPolar - last) < 0.12, `jump at ${distance}`);
    last = maxPolar;
  }
  assert.equal(last, openTilt);
});
