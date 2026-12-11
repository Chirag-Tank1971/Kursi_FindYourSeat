import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGrid, moveInGrid } from './seat-grid-nav.ts';

// Two sections: A has rows A (4 seats) and B (2 seats); B has row A (3 seats).
const seats = [
  ...[1, 2, 3, 4].map(n => ({ id: `A-A-${n}`, section: 'A', row: 'A', number: n })),
  ...[2, 1].map(n => ({ id: `A-B-${n}`, section: 'A', row: 'B', number: n })),
  ...[1, 2, 3].map(n => ({ id: `B-A-${n}`, section: 'B', row: 'A', number: n })),
];
const grid = buildGrid(seats);

test('groups seats by section and row, sorted by number', () => {
  assert.deepEqual(grid.map(s => s.section), ['A', 'B']);
  assert.deepEqual(grid[0]!.rows.map(r => r.row), ['A', 'B']);
  assert.deepEqual(grid[0]!.rows[1]!.seats.map(s => s.number), [1, 2]);
});

test('left and right move along the row and stop at its ends', () => {
  assert.equal(moveInGrid(grid, 'A-A-2', 'ArrowRight'), 'A-A-3');
  assert.equal(moveInGrid(grid, 'A-A-2', 'ArrowLeft'), 'A-A-1');
  assert.equal(moveInGrid(grid, 'A-A-1', 'ArrowLeft'), null);
  assert.equal(moveInGrid(grid, 'A-A-4', 'ArrowRight'), null);
});

test('up and down keep the place along the row, clamped, across sections', () => {
  assert.equal(moveInGrid(grid, 'A-A-2', 'ArrowDown'), 'A-B-2');
  assert.equal(moveInGrid(grid, 'A-A-4', 'ArrowDown'), 'A-B-2');
  assert.equal(moveInGrid(grid, 'A-B-1', 'ArrowDown'), 'B-A-1');
  assert.equal(moveInGrid(grid, 'B-A-3', 'ArrowUp'), 'A-B-2');
  assert.equal(moveInGrid(grid, 'A-A-1', 'ArrowUp'), null);
});

test('home and end go to the row ends, or the hall ends with ctrl', () => {
  assert.equal(moveInGrid(grid, 'A-A-2', 'Home'), 'A-A-1');
  assert.equal(moveInGrid(grid, 'A-A-2', 'End'), 'A-A-4');
  assert.equal(moveInGrid(grid, 'B-A-2', 'Home', true), 'A-A-1');
  assert.equal(moveInGrid(grid, 'A-A-1', 'End', true), 'B-A-3');
});

test('page keys jump between sections', () => {
  assert.equal(moveInGrid(grid, 'A-B-2', 'PageDown'), 'B-A-2');
  assert.equal(moveInGrid(grid, 'B-A-1', 'PageUp'), 'A-A-1');
  assert.equal(moveInGrid(grid, 'A-B-2', 'PageUp'), 'A-A-2');
  assert.equal(moveInGrid(grid, 'B-A-1', 'PageDown'), null);
});

test('an unknown seat does not move', () => {
  assert.equal(moveInGrid(grid, 'nope', 'ArrowRight'), null);
});
