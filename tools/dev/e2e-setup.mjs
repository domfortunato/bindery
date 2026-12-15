#!/usr/bin/env node
// dev:setup: what every other probe assumes. The module is active on this Foundry build; its settings, its
// settings menu and its API are registered; the English strings are loaded; and every file the built module
// needs at runtime is served: the versioned entry script and stylesheet the manifest names, the templates,
// both languages, the fonts, and the bundled PDF library (core, pdf.js, its worker, wasm decoders and standard
// fonts). A red here explains the reds in every other probe.
import { MODULE_ID, probe, sweep } from "./lib.mjs";

const p = probe("dev:setup", { watchdogMs: 180000 });
try {
	const page = await p.gmPage();
	const swept = await sweep(page);
	p.check(true, `joined as the Gamemaster (${swept} leftover probe document(s) swept)`);

	const r = await page.evaluate((id) => {
		const mod = game.modules.get(id);
		return {
			core: game.version,
			system: `${game.system.id} ${game.system.version}`,
			active: mod?.active === true,
			version: mod?.version,
			esmodules: [...(mod?.esmodules ?? [])],
			styles: [...(mod?.styles ?? [])].map((s) => (typeof s === "string" ? s : s.src)),
			languages: [...(mod?.languages ?? [])].map((l) => l.lang),
			settings: [...game.settings.settings.keys()].filter((k) => k.startsWith(`${id}.`)).sort(),
			menus: [...game.settings.menus.keys()].filter((k) => k.startsWith(`${id}.`)).sort(),
			menuRestricted: game.settings.menus.get(`${id}.openWizard`)?.restricted ?? null,
			api: mod?.api ? { version: mod.api.version ?? null, keys: Object.keys(mod.api).sort() } : null,
			lang: game.i18n.has("BINDERY.wizard.title"),
			acknowledged: game.settings.get(id, "legalNoticeAcknowledged"),
			uploadPath: game.settings.get(id, "uploadPath"),
			world: game.world.id
		};
	}, MODULE_ID);
	console.log(`  note  Foundry ${r.core}, ${r.system}, ${MODULE_ID} ${r.version}; api ${JSON.stringify(r.api)}`);
	p.check(r.active, `${MODULE_ID} is active in the world`);
	p.check(r.esmodules.length === 1 && r.esmodules[0].endsWith(`scripts/bindery-${r.version}.js`),
		"the manifest's one entry script carries the module's version in its name", r.esmodules);
	p.check(r.styles.length === 1 && r.styles[0].endsWith(`styles/bindery-${r.version}.css`),
		"the manifest's one stylesheet carries the module's version in its name", r.styles);
	p.check(["en", "pl"].every((l) => r.languages.includes(l)), "English and Polish are declared", r.languages);
	const wantSettings = ["legalNoticeAcknowledged", "uploadPath", "uploadSource", "uploadBucket", "whiteBackground", "vectorFigures",
		"removeMapNumbers", "lastGridConfig", "importTargets", "tokenPrepDefaults"].map((s) => `${MODULE_ID}.${s}`);
	p.check(wantSettings.every((s) => r.settings.includes(s)), "the ten settings are registered", r.settings);
	p.check(r.menus.includes(`${MODULE_ID}.openWizard`), "the Import PDF settings menu is registered", r.menus);
	p.check(r.menuRestricted === true, "the Import PDF menu is restricted to users who may change settings", r.menuRestricted);
	p.check(r.api !== null && typeof r.api.version === "string", "game.modules.get(id).api is built, with a version", r.api);
	p.check(r.lang, "the English strings are loaded (BINDERY.wizard.title)");
	p.check(r.acknowledged === true, "the legal notice is acknowledged in this world (the settle step does it)", r.acknowledged);
	p.check(r.uploadPath === `worlds/${r.world}/bindery-imports`, "the upload folder defaults to the world's bindery-imports", r.uploadPath);

	const served = await page.evaluate(async ({ id, entry, style }) => {
		// The manifest's entry script and stylesheet come back as full paths (modules/<id>/...).
		const own = [entry, style].map(async (f) => `${(await fetch(f)).status} ${f}`);
		const files = [
			"module.json", "lang/en.json", "lang/pl.json",
			"templates/wizard.hbs", "templates/review-screen.hbs", "templates/grid-picker.hbs", "templates/token-prep.hbs",
			"templates/image-erase.hbs", "lib/core/index.js", "lib/pdf.mjs", "lib/pdf.worker.mjs",
			"lib/wasm/openjpeg.wasm", "lib/wasm/jbig2.wasm", "lib/wasm/qcms_bg.wasm", "lib/standard_fonts/FoxitSerif.pfb", "LICENSE", "README.md"
		];
		return Promise.all([...own, ...files.map(async (f) => `${(await fetch(`modules/${id}/${f}`)).status} ${f}`)]);
	}, { id: MODULE_ID, entry: r.esmodules[0], style: r.styles[0] });
	p.check(served.every((s) => s.startsWith("200 ")), "the manifest, entry script, stylesheet, languages, templates, PDF library and licence are served", served);

	const fonts = await page.evaluate(async ({ style }) => {
		const sheet = new URL(style, document.baseURI);
		const css = await (await fetch(sheet)).text();
		const urls = [...css.matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)].map((m) => m[1]);
		return Promise.all(urls.map(async (u) => `${(await fetch(new URL(u, sheet))).status} ${u}`));
	}, { style: r.styles[0] });
	p.check(fonts.length > 0 && fonts.every((s) => s.startsWith("200 ")), "every font the stylesheet names is served", fonts);

	// The menu opens the wizard, a single window, and it opens with nothing picked.
	const opened = await page.evaluate(async (id) => {
		const Menu = game.settings.menus.get(`${id}.openWizard`).type;
		await new Menu().render(true);
		await new Menu().render(true);
		const windows = [...foundry.applications.instances.values()].filter((a) => a.id === "bindery-wizard");
		const el = document.getElementById("bindery-wizard");
		return {
			windows: windows.length,
			title: el?.querySelector(".window-title")?.textContent?.trim() ?? null,
			analyzeDisabled: el?.querySelector("[data-action=analyze]")?.disabled ?? null,
			input: Boolean(el?.querySelector("input[type=file][data-role=pdf][accept='application/pdf']"))
		};
	}, MODULE_ID);
	p.check(opened.windows === 1, "two clicks on the menu leave one wizard open", opened);
	p.check(opened.title === await page.evaluate(() => game.i18n.localize("BINDERY.wizard.title")), "the wizard's title is localized", opened.title);
	p.check(opened.input && opened.analyzeDisabled === true, "the wizard offers a PDF file input, and Analyze waits for a file", opened);
	await page.evaluate(() => foundry.applications.instances.get("bindery-wizard")?.close());
} catch(err) {
	await p.threw(err);
}
await p.finish();
