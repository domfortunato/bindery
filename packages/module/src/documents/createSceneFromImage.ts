/**
 * Maps -> scenes. Scene dimensions come DIRECTLY
 * from the bitmap (`packages/core` has already decoded the image and knows
 * `width`/`height`) — zero automatic grid detection (out of scope).
 *
 * Foundry v14 rebuilt scene backgrounds around a
 * multi-level model (`Level` — an embedded document, each with its own
 * `background.src`) — the OLD, flat `Scene#background.src` field (v10-v13)
 * is today ONLY a backward-compatibility getter (`BaseScene.shimData`,
 * `scene.mjs`), reconstructed from the FIRST Level, WITHOUT a matching
 * setter — `Scene.create({background: {src}})` does NOT work in v14
 * (silently ignored, the background stays empty). Verified directly in the
 * source (`resources/app/common/documents/{scene,level}.mjs`), not guessed
 * — always verify against the actually installed version.
 *
 * The background therefore goes in the create data as the Scene's one Level, under the id
 * `Scene.create()` would give its default Level (`BaseScene.metadata.defaultLevelId`,
 * `defaultLevel0000`), with `initialLevel` pointing at it. Core's `Scene#_preCreate` (client
 * `documents/scene.mjs`, 14.371) adds its own empty default Level only when the create data has
 * no `levels`, and makes the Scenes sidebar thumbnail only when the initial Level already has a
 * background at creation. An earlier version created the Scene bare and then updated the default
 * Level's background (`updateEmbeddedDocuments`): the background was right, but every imported
 * Scene had no thumbnail (a blank tile in the Scenes directory), and a failed second step left a
 * Scene to delete. (Adding a SECOND Level, as the very first version did, leaves `initialLevel`
 * on the empty default one: "the scene gets created, but without the image".)
 *
 * Core makes that thumbnail only while a Scene is drawn (`canvas.ready`); in a world with no
 * Scene on the canvas this module makes it after the create, as the Scenes directory's
 * "Generate Thumbnail" does. A thumbnail is cosmetic: failing to make one never fails the import.
 */

const DEFAULT_LEVEL_ID = 'defaultLevel0000';

export interface CreateSceneFromImageInput {
  name: string;
  imagePath: string;
  width: number;
  height: number;
  grid: { size: number; offsetX: number; offsetY: number };
  /** `Scene` folder id (see `ensureFolder.ts`) — `undefined` = root. */
  folder?: string;
}

export async function createSceneFromImage(input: CreateSceneFromImageInput): Promise<foundry.documents.BaseScene> {
  const sceneData = {
    name: input.name,
    width: input.width,
    height: input.height,
    padding: 0,
    folder: input.folder,
    grid: {
      size: input.grid.size,
    },
    // `grid.offsetX`/`offsetY` (chosen manually
    // in GridPicker or suggested by `detectGrid.ts`) are DELIBERATELY NOT
    // passed to `shiftX`/`shiftY` — verified directly on a live Foundry
    // instance (`scene.getDimensions()`): `padding:0` gives
    // `dimensions.x=0`, so `sceneX = -shiftX` — ANY nonzero value shifts the
    // `sceneRect` (the scene's active/interactive area) relative to the
    // canvas by that many pixels, cutting off exactly that much from the
    // OPPOSITE edge of the image, outside the scene area. This is NOT a
    // cosmetic shift of the grid lines (as the name might suggest) — it's a
    // permanent shift of the whole scene boundary. This same mechanism was
    // already fixed once via the incorrect use of the OLD, stale
    // `lastGridConfig` value — GridPicker/auto-detection from this step
    // introduced a NEW offset value, correct for THIS image, but being
    // subject to EXACTLY THE SAME Foundry mechanism means the regression
    // came back with an identical symptom ("scene is cut off"), regardless
    // of the offset now being computed correctly. `shiftX`/`shiftY` stay at
    // their default of 0 (not set at all) — aligning the grid to specific
    // image pixels (beyond `grid.size`) is a job for Foundry's own
    // "Configure Grid" tool AFTER scene creation, which deliberately accepts
    // this same trade-off (shift = lost edge) as an interactive GM decision,
    // not a silent side effect of import.
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const SceneCls = (foundry.documents as any).Scene ?? (globalThis as any).Scene;
  const scene = await SceneCls.create({
    ...sceneData,
    levels: [{ _id: DEFAULT_LEVEL_ID, name: input.name, background: { src: input.imagePath } }],
    initialLevel: DEFAULT_LEVEL_ID,
  });
  if (!scene) {
    throw new Error('Bindery | failed to create the scene');
  }
  if (!scene.thumb) await addThumbnail(scene);

  return scene;
}

/** The Scenes directory's "Generate Thumbnail", for a Scene core made none for: never throws. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function addThumbnail(scene: any): Promise<void> {
  try {
    if (game.settings!.get('core', 'noCanvas') || !game.user?.can('FILES_UPLOAD')) return;
    const { thumb } = (await scene.createThumbnail()) ?? {};
    if (thumb) await scene.update({ thumb }, { diff: false });
  } catch (err) {
    console.warn(`Bindery | could not make a thumbnail for the scene "${scene.name}":`, err);
  }
}
