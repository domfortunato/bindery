import { describe, expect, it } from 'vitest';
import { detectGrid } from '../../src/images/detectGrid.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

/**
 * Luminance pixels = the sum of TWO independent "sawtooth" functions (one in X, one in Y), each
 * with its own period/offset. The HORIZONTAL gradient (d/dx) depends ONLY on the X component (the
 * Y component is constant along a row) and vice versa for the VERTICAL gradient — this gives a
 * CLEAN, unambiguous periodicity signal on each axis separately (one sharp jump per period, not
 * two edges as with a drawn line), easy to predict in tests.
 */
function sawtooth(pos: number, size: number, offset: number): number {
  return ((((pos - offset) % size) + size) % size) / size;
}

function makeGridImage(width: number, height: number, sizeX: number, offsetX: number, sizeY: number, offsetY: number): DecodedImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.round(sawtooth(x, sizeX, offsetX) * 100 + sawtooth(y, sizeY, offsetY) * 100 + 20);
      const i = (y * width + x) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function flatImage(width: number, height: number, value: number): DecodedImage {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(value);
  return { width, height, rgba };
}

/** Deterministic noise (mulberry32), so a failing map is the same map every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MapSpec {
  width: number;
  height: number;
  /** Grid size in px; `gridY` when the rows are spaced differently. */
  grid: number;
  gridY?: number;
  offset?: number;
  lineWidth?: number;
  /** Rooms as [x, y, w, h] in px; their walls (8 px) start on the room's edge. */
  rooms?: number[][];
  seed?: number;
}

/**
 * A battle map: parchment with per-pixel noise, rooms (a darker floor in dark walls), and the grid drawn over
 * everything as darker lines. With rooms on grid cells, the walls' outer edges lie on grid lines, as on a real map.
 */
function makeMap({ width, height, grid, gridY = grid, offset = 0, lineWidth = 1, rooms = [], seed = 1 }: MapSpec): DecodedImage {
  const rand = rng(seed);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const onLine = (pos: number, size: number): boolean => (((pos - offset) % size) + size) % size < lineWidth;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let [r, g, b] = [222, 205, 160];
      for (const [rx, ry, rw, rh] of rooms) {
        const inside = x >= rx! && x < rx! + rw! && y >= ry! && y < ry! + rh!;
        const wall = inside && (x < rx! + 8 || x >= rx! + rw! - 8 || y < ry! + 8 || y >= ry! + rh! - 8);
        if (wall) [r, g, b] = [60, 50, 45];
        else if (inside) [r, g, b] = [150, 140, 125];
      }
      if (onLine(x, grid) || onLine(y, gridY)) [r, g, b] = [r * 0.55, g * 0.55, b * 0.55];
      const n = (rand() - 0.5) * 40;
      const i = (y * width + x) * 4;
      rgba[i] = r + n;
      rgba[i + 1] = g + n;
      rgba[i + 2] = b + n;
      rgba[i + 3] = 255;
    }
  }
  return { width, height, rgba };
}

/** Rooms laid on whole grid cells (cell coordinates [col, row, cols, rows]), so their walls start on grid lines. */
function roomsOnCells(grid: number, offset: number, cells: number[][]): number[][] {
  return cells.map(([c, r, w, h]) => [offset + c! * grid, offset + r! * grid, w! * grid, h! * grid]);
}

/** An offset found is right when it is on the grid line (a 1 px line's edges are at the line and just past it). */
function onGridLine(offset: number, size: number, lineOffset: number, lineWidth = 1): boolean {
  const d = (((offset - lineOffset) % size) + size) % size;
  return d <= lineWidth;
}

describe('detectGrid', () => {
  it('detects a square grid of a known size/offset (both axes agree)', () => {
    const img = makeGridImage(200, 200, 40, 5, 40, 12);
    const result = detectGrid(img, { minSize: 10, maxSize: 80 });
    expect(result).not.toBeNull();
    expect(result!.size).toBe(40);
    expect(result!.offsetX).toBe(5);
    expect(result!.offsetY).toBe(12);
    expect(result!.confidence).toBeGreaterThan(0.3);
  });

  it('two axes with DIFFERENT periods -> the size is the mean, the confidence lowered by the disagreement', () => {
    const img = makeGridImage(300, 300, 40, 0, 60, 0);
    const agreeing = detectGrid(makeGridImage(300, 300, 40, 0, 40, 0), { minSize: 10, maxSize: 100 });
    const disagreeing = detectGrid(img, { minSize: 10, maxSize: 100 });
    expect(disagreeing).not.toBeNull();
    expect(disagreeing!.size).toBe(50); // (40+60)/2
    expect(disagreeing!.confidence).toBeLessThan(agreeing!.confidence);
  });

  it('only ONE axis has periodicity (the other constant) -> detects the size from it, the offset of the other axis = 0', () => {
    // The Y component constantly 0 -> rowProfile completely flat -> no signal on this axis.
    const img = makeGridImage(200, 200, 30, 7, 1, 0);
    const result = detectGrid(img, { minSize: 10, maxSize: 60 });
    expect(result).not.toBeNull();
    expect(result!.size).toBe(30);
    expect(result!.offsetX).toBe(7);
    expect(result!.offsetY).toBe(0);
  });

  it('a completely flat image (no edge at all) -> null, doesn\'t guess', () => {
    const img = flatImage(200, 200, 128);
    expect(detectGrid(img)).toBeNull();
  });

  it('an image below the minimum edge -> null', () => {
    const img = makeGridImage(20, 20, 5, 0, 5, 0);
    expect(detectGrid(img)).toBeNull();
  });

  it('maxSize <= minSize (e.g. a very small image relative to the options) -> null, doesn\'t throw', () => {
    const img = makeGridImage(50, 50, 10, 0, 10, 0);
    expect(detectGrid(img, { minSize: 100, maxSize: 50 })).toBeNull();
  });

  it('determinism: two calls on the same data give an identical result', () => {
    const img = makeGridImage(150, 150, 25, 3, 25, 8);
    const a = detectGrid(img);
    const b = detectGrid(img);
    expect(a).toEqual(b);
  });

  // The fork's dev:import probe: this map's 50 px grid came out as 125 (100 on the columns, 150 on the rows,
  // averaged), because multiples of 50 whose few samples land on the rooms' walls averaged higher than 50 itself.
  it('a grid under rooms whose walls lie on its lines: the grid, not a multiple of it (the probe book\'s map)', () => {
    const probeRooms = [[100, 100, 300, 250], [500, 150, 350, 200], [200, 450, 450, 200], [750, 450, 150, 200]];
    const result = detectGrid(makeMap({ width: 1000, height: 750, grid: 50, rooms: probeRooms }));
    expect(result).not.toBeNull();
    expect(result!.size).toBe(50);
    expect(onGridLine(result!.offsetX, 50, 0)).toBe(true);
    expect(onGridLine(result!.offsetY, 50, 0)).toBe(true);
    expect(result!.confidence).toBeGreaterThanOrEqual(0.4); // the module's "worth showing" threshold
  });

  it.each([
    { grid: 40, offset: 0, lineWidth: 1 },
    { grid: 64, offset: 17, lineWidth: 1 },
    { grid: 70, offset: 5, lineWidth: 2 },
    { grid: 100, offset: 30, lineWidth: 3 },
  ])('rooms on whole cells of a $grid px grid (offset $offset, lines $lineWidth px): the grid and its offset', ({ grid, offset, lineWidth }) => {
    const rooms = roomsOnCells(grid, offset, [[1, 1, 3, 2], [5, 2, 2, 3], [2, 4, 4, 2], [7, 1, 1, 4]]);
    const width = offset + grid * 9 + 20;
    const height = offset + grid * 7 + 20;
    const result = detectGrid(makeMap({ width, height, grid, offset, lineWidth, rooms, seed: grid }));
    expect(result).not.toBeNull();
    expect(result!.size).toBe(grid);
    expect(onGridLine(result!.offsetX, grid, offset, lineWidth)).toBe(true);
    expect(onGridLine(result!.offsetY, grid, offset, lineWidth)).toBe(true);
    expect(result!.confidence).toBeGreaterThanOrEqual(0.4);
  });

  it('a 60 px grid under rooms: 60, neither a multiple of it nor a divisor (30, 20)', () => {
    const rooms = roomsOnCells(60, 0, [[1, 1, 4, 3], [6, 2, 3, 3], [2, 5, 5, 3]]);
    const result = detectGrid(makeMap({ width: 660, height: 540, grid: 60, rooms }));
    expect(result!.size).toBe(60);
  });

  it('one axis finds a whole multiple of the other\'s period: the smaller grid, the confidence lowered', () => {
    // Columns every 40 px, rows every 80 px: a 40 px grid explains both, an 80 px one only the rows.
    const img = makeMap({ width: 640, height: 640, grid: 40, gridY: 80 });
    const square = detectGrid(makeMap({ width: 640, height: 640, grid: 40 }));
    const result = detectGrid(img);
    expect(result!.size).toBe(40);
    expect(onGridLine(result!.offsetY, 40, 0)).toBe(true);
    expect(result!.confidence).toBeLessThan(square!.confidence);
  });

  it('doesn\'t find a false multiple of the period (e.g. 2x the real size)', () => {
    const img = makeGridImage(240, 240, 30, 0, 30, 0);
    const result = detectGrid(img, { minSize: 10, maxSize: 100 });
    expect(result!.size).toBe(30);
    expect(result!.size).not.toBe(60);
    expect(result!.size).not.toBe(90);
  });
});
