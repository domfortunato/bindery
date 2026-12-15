#!/usr/bin/env node
// dev:import: the whole path a GM takes, through the windows, with the test book from probe-pdf.mjs.
//
//   1. The wizard reads the PDF in the browser: page count, title, producer.
//   2. The review screen lists both pictures (the map on page 1, the portrait on page 2) at their own
//      resolution, unchecked and unassigned, and draws the page preview and the thumbnails.
//   3. The map goes to a Scene, the portrait to a Journal handout; the target step takes a Scene folder, a
//      Journal folder, an upload folder of the probe's own and a name prefix.
//   4. The import asks for the map's grid (the window suggests the map's own 50 px grid, on its lines), uploads both
//      images, and creates the Scene and the Journal: a summary links both.
//   5. In the world: the Scene is the map's size, on its grid, its Level's background is the uploaded file,
//      which is served, and it has a thumbnail; the Journal has one image page whose file is served, at the
//      portrait's size; both sit in their folders.
//
// Everything it makes is named with PROBE_TAG and deleted at the end; the two settings the target step writes
// (the upload folder and the remembered targets) are put back. The uploaded files stay (Foundry cannot delete
// a file) in the probe's own folder.
import { buildProbePdf, PROBE_PDF } from "./probe-pdf.mjs";
import { MODULE_ID, PROBE_TAG, deleteCreatedSince, dismissChrome, documentIds, openWizard, pickPdf, probe, scaled, sweep, textOf, until } from "./lib.mjs";

const p = probe("dev:import", { watchdogMs: 300000 });
try {
	const page = await p.gmPage();
	const swept = await sweep(page);
	p.check(true, `joined as the Gamemaster (${swept} leftover probe document(s) swept)`);
	const before = await documentIds(page);
	const saved = await page.evaluate((id) => ({
		uploadPath: game.settings.get(id, "uploadPath"), importTargets: game.settings.get(id, "importTargets"), world: game.world.id
	}), MODULE_ID);
	p.cleanup(() => page.evaluate(async ({ id, saved }) => {
		await game.settings.set(id, "uploadPath", saved.uploadPath);
		await game.settings.set(id, "importTargets", saved.importTargets);
	}, { id: MODULE_ID, saved }));
	p.cleanup(async () => {
		const n = await deleteCreatedSince(page, before);
		console.log(`  note  cleanup: ${n} document(s) the import made deleted`);
	});
	p.cleanup(() => page.evaluate(async () => {
		for (const id of ["bindery-grid-picker", "bindery-review", "bindery-wizard"]) await foundry.applications.instances.get(id)?.close().catch(() => {});
	}));

	// 1. The wizard.
	await dismissChrome(page);
	await openWizard(page);
	const fileName = `${PROBE_TAG} book.pdf`;
	await pickPdf(page, buildProbePdf(), fileName);
	await page.click("#bindery-wizard [data-action=analyze]");
	await page.waitForSelector("#bindery-wizard table.bindery-result, #bindery-wizard .notification.error", { timeout: scaled(60000) });
	const summary = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#bindery-wizard table.bindery-result tr")]
		.map((tr) => [tr.querySelector("th")?.textContent?.trim(), tr.querySelector("td")?.textContent?.trim()])));
	const values = Object.values(summary);
	p.check(values.includes(String(PROBE_PDF.pages)) && values.includes(PROBE_PDF.title), "the wizard reads the PDF: 2 pages, its title", summary);
	p.check(!(await page.$("#bindery-wizard .notification.error")), "the analysis reports no error", await textOf(page, "#bindery-wizard .notification.error"));

	// 2. The review screen.
	// A review that cannot be built leaves the wizard open with its error, and the cause only in the console.
	const binderyWarnings = [];
	page.on("console", (m) => { if (m.type() === "warning" && m.text().startsWith("Bindery |")) binderyWarnings.push(m.text()); });
	await page.click("#bindery-wizard [data-action=openReview]");
	await page.waitForSelector("#bindery-review .bindery-image-row, #bindery-wizard .notification.error", { timeout: scaled(120000) });
	if (!(await page.$("#bindery-review .bindery-image-row"))) {
		throw new Error(`the review was not built: "${await textOf(page, "#bindery-wizard .notification.error")}"; ${binderyWarnings.at(-1) ?? "no Bindery warning in the console"}`);
	}
	const rows = () => page.evaluate(() => [...document.querySelectorAll("#bindery-review .bindery-image-row")].map((r) => ({
		id: r.dataset.imageId,
		checked: r.querySelector(".bindery-check")?.checked ?? null,
		page: r.querySelector(".bindery-row-page")?.textContent?.trim(),
		size: r.querySelector(".bindery-row-meta")?.textContent?.trim(),
		dest: r.querySelector(".bindery-row-destination")?.value,
		thumb: r.querySelector("img.bindery-row-thumb")?.getAttribute("src") ?? null
	})));
	const listed = await rows();
	const map = listed.find((r) => r.size === `${PROBE_PDF.map.width}×${PROBE_PDF.map.height}`);
	const portrait = listed.find((r) => r.size === `${PROBE_PDF.portrait.width}×${PROBE_PDF.portrait.height}`);
	p.check(listed.length === 2 && map && portrait, "the review lists the two pictures at their own resolution (1000×750, 300×400)", listed);
	p.check(listed.every((r) => r.checked === false && r.dest === "unassigned"), "both start unchecked and unassigned", listed);
	const thumbs = await until(page, () => [...document.querySelectorAll("#bindery-review img.bindery-row-thumb")].filter((i) => i.complete && i.naturalWidth > 0).length, null, { timeout: 20000 });
	p.check(thumbs === 2, "both rows show a thumbnail", thumbs);
	const preview = await until(page, () => {
		const img = document.querySelector("#bindery-review img.bindery-page-image");
		return img?.complete && img.naturalWidth > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : null;
	}, null, { timeout: 30000 });
	p.check(preview && preview.h > preview.w, "the page preview is drawn (a portrait page)", preview);

	// 3. Destinations: a row's select checks the row, and the row moves to its destination's list.
	if (!map || !portrait) throw new Error("the two pictures are not both listed; nothing to import");
	const setDestination = async (imageId, destination) => {
		await page.selectOption(`#bindery-review .bindery-image-row[data-image-id="${imageId}"] select.bindery-row-destination`, destination);
		await page.waitForTimeout(scaled(500));
	};
	await setDestination(map.id, "scene");
	await setDestination(portrait.id, "journal");
	const counts = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#bindery-review [data-action=switchImageDestTab]")]
		.map((b) => [b.dataset.dest, Number(b.textContent.match(/\d+\s*$/)?.[0])])));
	p.check(counts.scene === 1 && counts.journal === 1 && counts.unassigned === 0, "one picture is bound for a Scene, one for a Journal, none left unassigned", counts);
	const next = page.locator("#bindery-review [data-action=proceedToTarget]");
	p.check(await next.isEnabled(), "Next is enabled once something is chosen");
	await next.click();
	await page.waitForSelector("#bindery-review .bindery-target-screen", { timeout: scaled(10000) });
	const imagePath = `worlds/${saved.world}/bindery-probe`;
	await page.fill("#bindery-review input[name=sceneFolder]", `${PROBE_TAG} Scenes`);
	await page.fill("#bindery-review input[name=journalFolder]", `${PROBE_TAG} Journals`);
	await page.fill("#bindery-review input[name=imagePath]", imagePath);
	await page.fill("#bindery-review input[name=namePrefix]", `${PROBE_TAG} `);
	await page.locator("#bindery-review input[name=namePrefix]").dispatchEvent("change");
	const targetHint = await textOf(page, "#bindery-review .bindery-target-screen");
	p.check(/:\s*2\b/.test(targetHint ?? ""), "the target step counts two pictures to import", targetHint);

	// 4. The import, with the grid window for the map.
	await page.click("#bindery-review [data-action=confirmImport]");
	await page.waitForSelector("#bindery-grid-picker [data-action=confirm]", { timeout: scaled(60000) });
	const grid = await page.evaluate(() => ({
		suggested: Boolean(document.querySelector("#bindery-grid-picker .bindery-grid-picker-suggested-hint")),
		size: Number(document.querySelector("#bindery-grid-picker input[name=size]")?.value),
		offsetX: Number(document.querySelector("#bindery-grid-picker input[name=offsetX]")?.value),
		offsetY: Number(document.querySelector("#bindery-grid-picker input[name=offsetY]")?.value)
	}));
	// The map's lines are 1 px wide at every 50 px from 0: an offset is on them when it is 0 or 1 past a multiple of 50
	// (the edge into the line or out of it). Up to 0.7.1 the analysis read this grid as 125 px (100 on one axis,
	// 150 on the other: the rooms' walls on the grid lines outweighed it).
	const onLine = (offset) => [0, 1].includes(((offset % PROBE_PDF.map.grid) + PROBE_PDF.map.grid) % PROBE_PDF.map.grid);
	p.check(grid.suggested && grid.size === PROBE_PDF.map.grid && onLine(grid.offsetX) && onLine(grid.offsetY),
		"the grid window suggests the map's own grid: 50 px, on its lines", grid);
	// The GM can still set the grid by hand; the Scene must get what is set.
	await page.locator("#bindery-grid-picker input[name=size]").fill(String(PROBE_PDF.map.grid + 10));
	const moved = await textOf(page, "#bindery-grid-picker [data-value=size]");
	await page.locator("#bindery-grid-picker input[name=size]").fill(String(PROBE_PDF.map.grid));
	const shown = await textOf(page, "#bindery-grid-picker [data-value=size]");
	p.check(moved === String(PROBE_PDF.map.grid + 10) && shown === String(PROBE_PDF.map.grid), "the size slider sets the grid by hand (60, then back to 50)", { moved, shown });
	await page.click("#bindery-grid-picker [data-action=confirm]");
	await page.waitForSelector("#bindery-review .bindery-summary", { timeout: scaled(120000) });
	const entries = await page.evaluate(() => [...document.querySelectorAll("#bindery-review .bindery-summary-list li")]
		.map((li) => ({ label: li.textContent.trim(), uuid: li.querySelector("a[data-uuid]")?.dataset.uuid ?? null })));
	const issues = await page.evaluate(() => Boolean(document.querySelector("#bindery-review .bindery-summary-diagnostics")));
	p.check(entries.length === 2 && entries.every((e) => e.uuid && e.label.includes(PROBE_TAG)), "the summary links the Scene and the Journal it made", entries);
	p.check(!issues, "the summary lists no issues", await textOf(page, "#bindery-review .bindery-summary-diagnostics"));

	// 5. What is in the world now.
	const made = await page.evaluate(async ({ before, tag }) => {
		const served = async (src) => {
			if (!src) return null;
			const r = await fetch(src);
			if (!r.ok) return { status: r.status };
			const bmp = await createImageBitmap(await r.blob());
			return { status: r.status, w: bmp.width, h: bmp.height };
		};
		const scenes = game.scenes.filter((s) => !before.scenes.includes(s.id));
		const journals = game.journal.filter((j) => !before.journal.includes(j.id));
		const s = scenes[0];
		const j = journals[0];
		const pages = j ? [...j.pages] : [];
		const bg = s?.initialLevel?.background?.src ?? s?.levels?.contents?.[0]?.background?.src ?? null;
		return {
			scenes: scenes.length,
			journals: journals.length,
			scene: s ? {
				name: s.name, folder: s.folder?.name ?? null, width: s.width, height: s.height, grid: s.grid.size, padding: s.padding,
				active: s.active, levels: s.levels.size, background: bg, file: await served(bg), thumb: s.thumb ? s.thumb.slice(0, 30) : null
			} : null,
			journal: j ? {
				name: j.name, folder: j.folder?.name ?? null, pages: pages.length, type: pages[0]?.type, src: pages[0]?.src ?? null,
				file: await served(pages[0]?.src)
			} : null,
			tag
		};
	}, { before, tag: PROBE_TAG });
	const s = made.scene;
	const j = made.journal;
	p.check(made.scenes === 1 && s?.name?.includes(PROBE_TAG), "one Scene was made, named with the prefix", made);
	p.check(s?.folder === `${PROBE_TAG} Scenes`, "the Scene is in the Scene folder given", s?.folder);
	p.check(s?.width === PROBE_PDF.map.width && s?.height === PROBE_PDF.map.height && s?.grid === PROBE_PDF.map.grid,
		"the Scene is the map's size (1000×750) on a 50 px grid", s && { width: s.width, height: s.height, grid: s.grid });
	p.check(s?.active === false, "the Scene is not activated", s?.active);
	p.check(s?.background?.startsWith(`${imagePath}/`) && s?.file?.status === 200, "its Level's background is the uploaded map in the upload folder given, and it is served", s && { background: s.background, file: s.file });
	p.check(s?.file?.w === PROBE_PDF.map.width && s?.file?.h === PROBE_PDF.map.height, "the uploaded map keeps its 1000×750 pixels", s?.file);
	p.check(Boolean(s?.thumb), "the Scene has a thumbnail for the Scenes sidebar", s?.thumb);
	p.check(made.journals === 1 && j?.name?.includes(PROBE_TAG) && j?.folder === `${PROBE_TAG} Journals`, "one Journal was made, named with the prefix, in the Journal folder given", j);
	p.check(j?.pages === 1 && j?.type === "image" && j?.src?.startsWith(`${imagePath}/`) && j?.file?.status === 200,
		"the Journal has one image page whose uploaded file is served", j);
	p.check(j?.file?.w === PROBE_PDF.portrait.width && j?.file?.h === PROBE_PDF.portrait.height, "the uploaded portrait keeps its 300×400 pixels", j?.file);
	const kept = await page.evaluate((id) => game.settings.get(id, "uploadPath"), MODULE_ID);
	p.check(kept === imagePath, "the upload folder given is remembered as the module's setting", kept);

	await page.click("#bindery-review [data-action=closeReview]");
	const closed = await until(page, () => !document.getElementById("bindery-review"), null, { timeout: 10000 });
	p.check(closed, "Done closes the review screen");
} catch(err) {
	await p.threw(err);
}
await p.finish();
