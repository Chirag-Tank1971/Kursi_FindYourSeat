/**
 * Keyboard movement in the 2D seat grid.
 *
 * Plain functions, no React and no DOM, so the rules are unit-tested with
 * Node (seat-grid-nav.test.ts), like seat-layout.ts.
 *
 * The grid reads the way the hall is printed on a ticket counter's seat plan:
 * sections stacked top to bottom (in the order the API lists them), rows in
 * each section top to bottom, seats left to right by number.
 */

export interface GridSeat {
  id: string;
  section: string;
  row: string;
  number: number;
}

export interface GridRow<T extends GridSeat = GridSeat> {
  section: string;
  row: string;
  seats: T[];
}

export interface GridSection<T extends GridSeat = GridSeat> {
  section: string;
  rows: GridRow<T>[];
}

/** Group seats into sections and rows, keeping the API's order of both. */
export function buildGrid<T extends GridSeat>(seats: readonly T[]): GridSection<T>[] {
  const sections = new Map<string, Map<string, T[]>>();
  for (const seat of seats) {
    const rows = sections.get(seat.section) ?? new Map<string, T[]>();
    sections.set(seat.section, rows);
    const row = rows.get(seat.row) ?? [];
    rows.set(seat.row, row);
    row.push(seat);
  }
  return [...sections].map(([section, rows]) => ({
    section,
    rows: [...rows].map(([row, list]) => ({ section, row, seats: [...list].sort((a, b) => a.number - b.number) })),
  }));
}

export type GridKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End' | 'PageUp' | 'PageDown';

export const GRID_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];

/**
 * Where a key press moves to from `fromId`, or null to stay put.
 *
 * - Left / Right: the neighbouring seat in the row (no wrapping, like a
 *   spreadsheet; the edge is a useful landmark when you can't see it).
 * - Up / Down: the row above / below, across section boundaries, at the same
 *   place along the row (clamped to its length).
 * - Home / End: first / last seat of the row; with Ctrl, of the whole hall.
 * - Page Up / Page Down: the first row of the previous / next section (or of
 *   this section, if you are not already on its first row).
 */
export function moveInGrid(grid: readonly GridSection[], fromId: string, key: GridKey, ctrl = false): string | null {
  const rows = grid.flatMap(section => section.rows);
  const rowIndex = rows.findIndex(row => row.seats.some(seat => seat.id === fromId));
  if (rowIndex < 0) return null;
  const row = rows[rowIndex]!;
  const column = row.seats.findIndex(seat => seat.id === fromId);
  const at = (target: GridRow | undefined, index: number) =>
    target && target.seats.length ? target.seats[Math.max(0, Math.min(target.seats.length - 1, index))]!.id : null;
  const result = (() => {
    switch (key) {
      case 'ArrowLeft': return at(row, column - 1);
      case 'ArrowRight': return at(row, column + 1);
      case 'ArrowUp': return at(rows[rowIndex - 1], column);
      case 'ArrowDown': return at(rows[rowIndex + 1], column);
      case 'Home': return ctrl ? at(rows[0], 0) : at(row, 0);
      case 'End': return ctrl ? at(rows[rows.length - 1], Infinity) : at(row, Infinity);
      case 'PageUp': case 'PageDown': {
        const sectionIndex = grid.findIndex(section => section.section === row.section);
        const section = grid[sectionIndex]!;
        const onFirstRow = section.rows[0] === row;
        const target = key === 'PageDown'
          ? grid[sectionIndex + 1]
          : onFirstRow ? grid[sectionIndex - 1] : section;
        return at(target?.rows[0], column);
      }
    }
  })();
  return result === fromId ? null : result;
}
