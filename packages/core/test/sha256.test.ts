import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex, sha256HexPortable } from '../src/sha256.js';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const nodeHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Deterministic bytes, so a failure names the same input every run. */
function bytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

describe('sha256HexPortable', () => {
  it('gives the FIPS 180-4 test vectors', () => {
    expect(sha256HexPortable(utf8(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256HexPortable(utf8('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256HexPortable(utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    expect(sha256HexPortable(new Uint8Array(1_000_000).fill(0x61))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });

  it('agrees with node:crypto at every padding boundary and on a large buffer', () => {
    for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
      const data = bytes(length, length);
      expect(sha256HexPortable(data), `length ${length}`).toBe(nodeHash(data));
    }
    const large = bytes(3 * 1024 * 1024 + 17, 7);
    expect(sha256HexPortable(large)).toBe(nodeHash(large));
  });

  it('hashes only the view it is given, not the whole underlying buffer', () => {
    const backing = bytes(200, 3);
    const view = backing.subarray(10, 150);
    expect(sha256HexPortable(view)).toBe(nodeHash(view));
  });
});

describe('sha256Hex', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives the same digest with Web Crypto and without it (an insecure origin has no crypto.subtle)', async () => {
    const data = bytes(5000, 11);
    const withSubtle = await sha256Hex(data);
    vi.stubGlobal('crypto', {});
    const withoutSubtle = await sha256Hex(data);
    expect(withoutSubtle).toBe(withSubtle);
    expect(withSubtle).toBe(nodeHash(data));
  });

  it('accepts an ArrayBuffer as well as a Uint8Array, also without Web Crypto', async () => {
    const data = bytes(300, 5);
    vi.stubGlobal('crypto', undefined);
    expect(await sha256Hex(data.slice().buffer)).toBe(nodeHash(data));
    expect(await sha256Hex(data)).toBe(nodeHash(data));
  });
});
