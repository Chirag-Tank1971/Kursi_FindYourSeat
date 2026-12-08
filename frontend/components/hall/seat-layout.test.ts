/**
 * Run with: npm test (from frontend/). Node's built-in test runner, no extra dependencies.
 *
 * These check the cinema design rules the layout claims to follow (see the
 * header of seat-layout.ts), for the demo event's shape (5 sections × 10 rows
 * × 10 seats) and for an irregular one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestViewZone, computeHallLayout, facing, findTogether, groupScore, HALL, SCORE, seatScore, seatView, viewingAngleDeg, type SeatLabel } from './seat-layout.ts';

function demoSeats(): SeatLabel[] {
  const seats: SeatLabel[] = [];
  for (const section of ['A', 'B', 'C', 'D', 'E'])
    for (const row of 'ABCDEFGHIJ')
      for (let number = 1; number <= 10; number++)
        seats.push({ id: `${section}-${row}-${number}`, section, row, number });
  return seats;
}

const layout = computeHallLayout(demoSeats());
const placements = [...layout.seats.values()];
const of = (id: string) => layout.seats.get(id)!;

test('demo category bands run from stalls at the screen to recliners at the back', () => {
  const seats = demoSeats().map((seat): SeatLabel => ({
    ...seat,
    category: ['D', 'E'].includes(seat.section) ? 'classic' : ['I', 'J'].includes(seat.row) ? 'recliner' : ['E', 'F', 'G', 'H'].includes(seat.row) ? 'premium' : 'prime',
  }));
  const result = computeHallLayout(seats);
  const depths = (category: SeatLabel['category']) => seats.filter((seat) => seat.category === category).map((seat) => result.seats.get(seat.id)!.position[2]);
  assert.ok(Math.max(...depths('classic')) < Math.min(...depths('prime')));
  assert.ok(Math.max(...depths('prime')) < Math.min(...depths('premium')));
  assert.ok(Math.max(...depths('premium')) < Math.min(...depths('recliner')));
  assert.deepEqual([...new Set(seats.filter((seat) => seat.category === 'recliner').map((seat) => seat.row))].sort(), ['I', 'J']);
});

test('recliner sections have wider seats and more room between rows', () => {
  const seats: SeatLabel[] = [
    { id: 'a1', section: 'A', row: 'A', number: 1, category: 'recliner' },
    { id: 'a2', section: 'A', row: 'A', number: 2, category: 'recliner' },
    { id: 'b1', section: 'A', row: 'B', number: 1, category: 'recliner' },
  ];
  const result = computeHallLayout(seats);
  assert.ok(result.seats.get('a2')!.position[0] - result.seats.get('a1')!.position[0] >= 0.8 - 1e-9);
  assert.ok(result.seats.get('b1')!.position[2] - result.seats.get('a1')!.position[2] >= 1.65 - 1e-9);
  const front = result.seats.get('a1')!.eye;
  const rear = result.seats.get('b1')!.eye;
  const line = result.screen.bottom + (rear[1] - result.screen.bottom) * front[2] / rear[2];
  assert.ok(line - front[1] >= HALL.cValue - 1e-9);
});

test('every seat gets exactly one placement', () => {
  assert.equal(layout.seats.size, 500);
});

test('no two seats overlap', () => {
  for (let i = 0; i < placements.length; i++)
    for (let j = i + 1; j < placements.length; j++) {
      const [a, b] = [placements[i]!.position, placements[j]!.position];
      const d = Math.hypot(a[0] - b[0], a[2] - b[2]);
      assert.ok(d >= HALL.seatPitch - 1e-9, `${placements[i]!.id} and ${placements[j]!.id} are ${d.toFixed(2)}m apart`);
    }
});

test('every row is further back and at least as high as the row in front', () => {
  for (let r = 1; r < layout.rows.length; r++) {
    assert.ok(layout.rows[r]!.z > layout.rows[r - 1]!.z, `row ${r} not further back`);
    assert.ok(layout.rows[r]!.floorY > layout.rows[r - 1]!.floorY, `row ${r} not raised`);
  }
});

test('sightlines: every row sees the screen bottom at least 120 mm over the eyes in front (C-value)', () => {
  const S = layout.screen.bottom;
  for (let r = 1; r < layout.rows.length; r++) {
    const [front, back] = [layout.rows[r - 1]!, layout.rows[r]!];
    const backEye = back.floorY + HALL.eyeHeight;
    // Height of the line from these eyes to the screen's bottom edge, where it passes the row in front.
    const lineAtFront = S + ((backEye - S) * (front.z + HALL.eyeDepth)) / (back.z + HALL.eyeDepth);
    const c = lineAtFront - (front.floorY + HALL.eyeHeight);
    assert.ok(c >= HALL.cValue - 1e-9, `row ${r}: C-value ${(c * 1000).toFixed(0)} mm`);
  }
});

test('screen size: back row sees at least 30° (SMPTE), front row at most 70°', () => {
  const front = layout.rows[0]!.z;
  const back = layout.rows[layout.rows.length - 1]!.z;
  assert.ok(viewingAngleDeg(layout, back) >= 30, `back row ${viewingAngleDeg(layout, back).toFixed(1)}°`);
  assert.ok(viewingAngleDeg(layout, front) <= 70 + 1e-9, `front row ${viewingAngleDeg(layout, front).toFixed(1)}°`);
  assert.ok(Math.abs(layout.screen.width / layout.screen.height - HALL.screenAspect) < 1e-9, 'scope 2.39:1');
});

test('premium sections sit in the raised back zone, with A in the middle', () => {
  const zoneOf = (section: string) => layout.zones.findIndex((z) => z.sections.includes(section));
  assert.deepEqual(['A', 'B', 'C'].map(zoneOf), [1, 1, 1]);
  assert.deepEqual(['D', 'E'].map(zoneOf), [0, 0]);
  assert.ok(of('A-A-5').position[2] > of('D-J-5').position[2] + HALL.crossAisle, 'cross aisle between zones');
  assert.ok(of('B-A-10').position[0] < of('A-A-1').position[0] && of('A-A-10').position[0] < of('C-A-1').position[0], 'B left of A left of C');
  // A is centred.
  assert.ok(Math.abs(of('A-A-5').position[0] + of('A-A-6').position[0]) < 1e-9);
});

test('blocks are separated by aisles, seat numbers run left to right, row A is nearest the screen', () => {
  const xs = Array.from({ length: 10 }, (_, i) => of(`D-A-${i + 1}`).position[0]);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! > xs[i - 1]!, 'numbers increase left to right');
  assert.ok(of('E-A-1').position[0] - of('D-A-10').position[0] >= HALL.aisle, 'centre aisle between D and E');
  assert.ok(of('A-A-1').position[0] - of('B-A-10').position[0] >= HALL.aisle, 'aisle between B and A');
  assert.ok(of('A-A-1').position[2] < of('A-J-1').position[2], 'row A in front of row J');
});

test('every seat faces the screen, eyes at seated height, everyone fits inside the walls and under the ceiling', () => {
  for (const p of placements) {
    assert.deepEqual(facing(p.rotationY).map((v) => Math.round(v)), [-0, -1]);
    assert.ok(Math.abs(p.eye[1] - p.position[1] - HALL.eyeHeight) < 1e-9, p.id);
    assert.ok(Math.abs(p.position[0]) + HALL.seatPitch / 2 <= layout.halfWidth - 1, `${p.id} outside the side aisles`);
    assert.ok(layout.ceilingY - p.eye[1] >= 1.8, `${p.id} too close to the ceiling`);
    assert.ok(p.position[2] < layout.backZ - 1, `${p.id} against the back wall`);
  }
});

test('irregular sections (odd counts, gaps in numbering, one section) still place cleanly', () => {
  const odd = computeHallLayout([
    { id: 'x1', section: 'A', row: 'A', number: 1 },
    { id: 'x2', section: 'A', row: 'A', number: 3 },
    { id: 'x3', section: 'A', row: 'A', number: 7 },
    { id: 'x4', section: 'A', row: 'B', number: 2 },
  ]);
  assert.equal(odd.seats.size, 4);
  for (const p of odd.seats.values()) assert.ok(p.position.every(Number.isFinite), p.id);
  const two = computeHallLayout([...demoSeats().filter((s) => s.section < 'C')]);
  assert.equal(two.seats.size, 200);
});

test('the same input in any order gives the same layout', () => {
  const reversed = computeHallLayout([...demoSeats()].reverse());
  for (const [id, p] of layout.seats) assert.deepEqual(reversed.seats.get(id)!.position, p.position);
});

test('premium-only rows clear both 0.345 m arm pads', () => {
  const result = computeHallLayout([1, 2].map(number => ({ id: String(number), section: 'A', row: 'B', number, category: 'premium' })));
  assert.ok(result.seats.get('2')!.position[0] - result.seats.get('1')!.position[0] > 0.69);
});

test('adjacent available seats stay within a row and never span a missing or occupied seat', () => {
  const seats = demoSeats().map(s => ({ ...s, state: s.number === 5 ? 'held' : 'available' })).filter(s => s.number !== 8);
  const group = findTogether(seats, layout, 4);
  assert.deepEqual(group.map(s => s.number), [1, 2, 3, 4]);
  assert.equal(new Set(group.map(s => s.section + s.row)).size, 1);
  assert.deepEqual(findTogether(seats, layout, 5), []);
  assert.ok(seatView(layout, layout.seats.get(group[0]!.id)!).penalty < seatView(layout, of('D-A-1')).penalty);
});

test('seat score: centre of the back zone beats the front corner, and scores stay in 0-100', () => {
  const middle = seatScore(layout, of('A-E-5'));
  const corner = seatScore(layout, of('D-A-1'));
  assert.ok(middle.score > corner.score);
  assert.ok(middle.score >= SCORE.great, `A-E-5 scored ${middle.score}`);
  assert.equal(corner.label, 'Neck strain');
  assert.ok(middle.offCentre < 3 && middle.fills > 30 && middle.fills < 50);
  // The best seat in the hall is described as centred.
  const best = placements.map((p) => seatScore(layout, p)).sort((a, b) => b.score - a.score)[0]!;
  assert.equal(best.reason, 'Centred, and the screen fills your view.');
  for (const p of placements) {
    const s = seatScore(layout, p);
    assert.ok(Number.isInteger(s.score) && s.score >= 0 && s.score <= 100, p.id);
  }
});

test('seat score: a seat that strains the neck never rates above "fair"', () => {
  for (const p of placements) {
    if (!seatView(layout, p).strain) continue;
    const s = seatScore(layout, p);
    assert.equal(s.label, 'Neck strain', p.id);
    assert.ok(s.score <= SCORE.strainCap, p.id);
  }
});

test('seat score: moving sideways along a row only lowers the score', () => {
  // Section A is centred: seats 5 and 6 straddle the centre line.
  for (let n = 5; n >= 2; n--)
    assert.ok(seatScore(layout, of(`A-E-${n - 1}`)).score <= seatScore(layout, of(`A-E-${n}`)).score, `A-E-${n - 1}`);
});

test('best-view zone holds only top-scoring seats, and never a seat worse than "good"', () => {
  const zone = bestViewZone(layout);
  assert.ok(zone.size > 0 && zone.size < layout.seats.size / 2);
  for (const id of zone) assert.ok(seatScore(layout, of(id)).score >= SCORE.excellent, id);
  assert.ok(zone.has('A-E-5') && !zone.has('D-A-1'));
  // Halls where nothing reaches "excellent" fall back to their top fifth,
  // but still never point at a weak seat.
  for (const rows of [1, 3, 6]) {
    const small = computeHallLayout(Array.from({ length: rows * 8 }, (_, i) => ({ id: `s${i}`, section: 'A', row: 'ABCDEF'[Math.floor(i / 8)]!, number: (i % 8) + 1 })));
    for (const id of bestViewZone(small)) assert.ok(seatScore(small, small.seats.get(id)!).score >= SCORE.good, `${rows} rows: ${id}`);
  }
});

test('group score is the average of its seats', () => {
  const ids = ['A-E-5', 'D-A-1'];
  const expected = Math.round((seatScore(layout, of(ids[0]!)).score + seatScore(layout, of(ids[1]!)).score) / 2);
  assert.equal(groupScore(layout, ids), expected);
  assert.equal(groupScore(layout, []), 0);
});
