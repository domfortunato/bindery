#!/usr/bin/env node
// dev:erase: the image editor's undo history, the way a GM uses it, with the test book from probe-pdf.mjs.
//
//   1. The wizard reads the book and the review screen lists its pictures; a click on the map's thumbnail opens
//      the editor on it.
//   2. Two colours are picked from the picture (each pick re-renders the window), then three rectangles are
//      erased in that colour: three undo steps.
//   3. One Ctrl+Z undoes one step, not one per render the window has had; Ctrl+Y redoes it; the Undo button
//      undoes one step too.
//   4. Cancel closes the editor and leaves the picture in the review as it was.
//
// It makes nothing in the world: the editor's changes are cancelled and nothing is imported.
import { buildProbePdf, PROBE_PDF } from "./probe-pdf.mjs";
import { PROBE_TAG, dismissChrome, openWizard, pickPdf, probe, scaled, textOf, until } from "./lib.mjs";

const EDITOR = "#bindery-image-erase";
const p = probe("dev:erase", { watchdogMs: 300000 });
try {
	const page = await p.gmPage();
	p.cleanup(() => page.evaluate(async () => {
		for (const id of ["bindery-image-erase", "bindery-review", "bindery-wizard"]) await foundry.applications.instances.get(id)?.close().catch(() => {});
	}));

	// 1. The wizard, the review, the editor on the map.
	await dismissChrome(page);
	await openWizard(page);
	await pickPdf(page, buildProbePdf(), `${PROBE_TAG} book.pdf`);
	await page.click("#bindery-wizard [data-action=analyze]");
	await page.waitForSelector("#bindery-wizard table.bindery-result, #bindery-wizard .notification.error", { timeout: scaled(60000) });
	const binderyWarnings = [];
	page.on("console", (m) => { if (m.type() === "warning" && m.text().startsWith("Bindery |")) binderyWarnings.push(m.text()); });
	await page.click("#bindery-wizard [data-action=openReview]");
	await page.waitForSelector("#bindery-review .bindery-image-row, #bindery-wizard .notification.error", { timeout: scaled(120000) });
	if (!(await page.$("#bindery-review .bindery-image-row"))) {
		throw new Error(`the review was not built: "${await textOf(page, "#bindery-wizard .notification.error")}"; ${binderyWarnings.at(-1) ?? "no Bindery warning in the console"}`);
	}
	const mapSize = `${PROBE_PDF.map.width}×${PROBE_PDF.map.height}`;
	const mapId = await until(page, (size) => [...document.querySelectorAll("#bindery-review .bindery-image-row")]
		.find((r) => r.querySelector(".bindery-row-meta")?.textContent?.trim() === size)?.dataset.imageId ?? null, mapSize, { timeout: 20000 });
	if (!mapId) throw new Error(`the review lists no ${mapSize} picture`);
	const mapRow = `#bindery-review .bindery-image-row[data-image-id="${mapId}"]`;
	await page.waitForSelector(`${mapRow} img.bindery-row-thumb`, { timeout: scaled(20000) });
	await page.click(`${mapRow} img.bindery-row-thumb`);
	const canvasSel = `${EDITOR} canvas.bindery-image-erase-canvas`;
	const opened = await until(page, (sel) => document.querySelector(sel)?.width ?? 0, canvasSel, { timeout: 20000 });
	p.check(opened === PROBE_PDF.map.width, "a click on the map's thumbnail opens the editor on the map", opened);

	const history = () => page.evaluate((editor) => {
		const count = (action) => {
			const button = document.querySelector(`${editor} button[data-action=${action}]`);
			return button && !button.disabled ? Number(button.textContent.match(/\((\d+)\)/)?.[1] ?? 0) : 0;
		};
		return { undo: count("undo"), redo: count("redo") };
	}, EDITOR);
	const canvasBox = async () => {
		const box = await page.locator(canvasSel).boundingBox();
		if (!box) throw new Error("the editor's canvas is not on screen");
		return box;
	};

	// 2. Two colour picks (each re-renders the window), then three rectangles.
	let renders = 0;
	for (const y of [0.35, 0.65]) {
		await page.check(`${EDITOR} input[name=tool][value=pick]`);
		await page.evaluate((editor) => { document.querySelector(`${editor} [data-stage]`).dataset.probeOld = "1"; }, EDITOR);
		const box = await canvasBox();
		await page.mouse.click(box.x + box.width * 0.8, box.y + box.height * y);
		if (await until(page, (editor) => !document.querySelector(`${editor} [data-stage][data-probe-old]`), EDITOR, { timeout: 10000 })) renders++;
	}
	const picked = await page.evaluate((editor) => ({
		tool: document.querySelector(`${editor} input[name=tool]:checked`)?.value,
		eraseTo: document.querySelector(`${editor} input[name=eraseTo]:checked`)?.value
	}), EDITOR);
	p.check(renders === 2 && picked.tool === "brush" && picked.eraseTo === "color",
		"picking a colour from the picture re-renders the editor with the brush and that colour (twice)", { renders, ...picked });

	await page.check(`${EDITOR} input[name=tool][value=rect]`);
	for (const y of [0.1, 0.4, 0.7]) {
		const box = await canvasBox();
		await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * y);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * (y + 0.2), { steps: 5 });
		await page.mouse.up();
	}
	const three = await history();
	p.check(three.undo === 3 && three.redo === 0, "three rectangles make three undo steps", three);

	// 3. The shortcuts and the button: one step each.
	const focus = await page.evaluate((editor) => document.activeElement?.closest(editor) ? document.activeElement.className : `outside: ${document.activeElement?.tagName}`, EDITOR);
	await page.keyboard.press("Control+z");
	await page.waitForTimeout(300);
	const undone = await history();
	p.check(undone.undo === 2 && undone.redo === 1, "one Ctrl+Z undoes one step, after the editor has re-rendered", { ...undone, rendersBefore: renders, focus });
	await page.keyboard.press("Control+y");
	await page.waitForTimeout(300);
	const redone = await history();
	p.check(redone.undo === 3 && redone.redo === 0, "one Ctrl+Y redoes one step", redone);
	await page.click(`${EDITOR} button[data-action=undo]`);
	const clicked = await history();
	p.check(clicked.undo === 2 && clicked.redo === 1, "the Undo button undoes one step", clicked);

	// 4. Cancel.
	await page.click(`${EDITOR} button[data-action=cancel]`);
	const closed = await until(page, (editor) => !document.querySelector(editor), EDITOR, { timeout: 10000 });
	const size = await textOf(page, `${mapRow} .bindery-row-meta`);
	p.check(closed && size === mapSize, "Cancel closes the editor and the map stays as it was in the review", { closed, size });
} catch(err) {
	await p.threw(err);
}
await p.finish();
