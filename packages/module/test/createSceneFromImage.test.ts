import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSceneFromImage } from '../src/documents/createSceneFromImage.js';

const input = { name: 'Map', imagePath: 'worlds/test/map.webp', width: 1000, height: 800, grid: { size: 100, offsetX: 0, offsetY: 0 } };

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubScene({ thumb = null as string | null, noCanvas = false, canUpload = true, created = true } = {}) {
  const scene = {
    uuid: 'Scene.1',
    name: input.name,
    thumb,
    createThumbnail: vi.fn(async () => ({ thumb: 'data:image/webp;base64,AAAA' })),
    update: vi.fn(async () => scene),
  };
  const create = vi.fn(async () => (created ? scene : undefined));
  vi.stubGlobal('foundry', { documents: { Scene: { create } } });
  vi.stubGlobal('game', {
    settings: { get: vi.fn((ns: string, key: string) => ns === 'core' && key === 'noCanvas' && noCanvas) },
    user: { can: vi.fn(() => canUpload) },
  });
  return { scene, create };
}

describe('createSceneFromImage', () => {
  it('creates the scene with its background on the one Level, in a single create', async () => {
    const { scene, create } = stubScene({ thumb: 'data:image/webp;base64,BBBB' });
    await expect(createSceneFromImage(input)).resolves.toBe(scene);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Map',
        width: 1000,
        height: 800,
        padding: 0,
        grid: { size: 100 },
        levels: [{ _id: 'defaultLevel0000', name: 'Map', background: { src: input.imagePath } }],
        initialLevel: 'defaultLevel0000',
      }),
    );
    // Core made the thumbnail at creation (a Scene was on the canvas): nothing more to do.
    expect(scene.createThumbnail).not.toHaveBeenCalled();
  });

  it('makes the thumbnail itself when core made none (no Scene on the canvas)', async () => {
    const { scene } = stubScene();
    await createSceneFromImage(input);
    expect(scene.createThumbnail).toHaveBeenCalledTimes(1);
    expect(scene.update).toHaveBeenCalledWith({ thumb: 'data:image/webp;base64,AAAA' }, { diff: false });
  });

  it('makes no thumbnail without the canvas or the right to upload, and still returns the scene', async () => {
    for (const opts of [{ noCanvas: true }, { canUpload: false }]) {
      const { scene } = stubScene(opts);
      await expect(createSceneFromImage(input)).resolves.toBe(scene);
      expect(scene.createThumbnail).not.toHaveBeenCalled();
    }
  });

  it('never fails the import over a thumbnail', async () => {
    const { scene } = stubScene();
    scene.createThumbnail.mockRejectedValueOnce(new Error('no renderer'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(createSceneFromImage(input)).resolves.toBe(scene);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reports a create that was refused', async () => {
    stubScene({ created: false });
    await expect(createSceneFromImage(input)).rejects.toThrow('failed to create the scene');
  });
});
