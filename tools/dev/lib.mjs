// Helpers for the browser probes in tools/dev (e2e-*.mjs): each is a `dev:<name>` script in package.json, run
// against a Foundry world with this module enabled and the module built (`npm run build`):
//
//   FOUNDRY_URL=http://<host>:<port> npm run dev:setup
//
// A probe prints one line per check and a summary line last, and exits 0 only when everything passed:
//
//   "  ok    <what>"  a check that passed     "  FAIL  <what>"  a check that failed
//   "PASS 7/7 checks on <url>" or "FAIL 6/7 checks on <url>"
//
// A probe that hangs is stopped by its watchdog, which says "exceeded <n>ms: treating as a hang".
// MB_TIME_SCALE (a number, default 1) stretches every wait and the watchdog, for slow machines.
// MB_SHOTS is where screenshots of a failure go (default tools/dev/out).
//
// The rules every probe keeps:
// - It imports only the test book from probe-pdf.mjs, never a real PDF.
// - Everything it makes carries PROBE_TAG in its name (the file it picks is named with it, and Bindery names
//   what it creates from the file), so `sweep` removes what a probe that died left behind. Uploaded images
//   go to a folder of the probe's own under the world, and are left there: Foundry has no API to delete a
//   file, and the fleet rolls every box back before a run.
// - It never activates a Scene.

import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

export const FOUNDRY_URL = (process.env.FOUNDRY_URL ?? "").replace(/\/$/, "");
if (!FOUNDRY_URL) {
	console.error("FOUNDRY_URL is required: the Foundry server to probe, e.g. FOUNDRY_URL=http://<host>:30000");
	process.exit(2);
}
export const MODULE_ID = "bindery-pdf-importer";
/** Foundry's minimum supported resolution; below it, it logs a console error. */
export const VIEWPORT = { width: 1600, height: 1000 };
export const TIME_SCALE = Math.max(1, Number(process.env.MB_TIME_SCALE) || 1);
export const SHOTS = process.env.MB_SHOTS ?? path.resolve("tools/dev/out");
/** In the name of everything a probe creates. */
export const PROBE_TAG = "[bindery-probe]";

export const scaled = (ms) => Math.round(ms * TIME_SCALE);

/**
 * One probe's checks and summary line.
 *
 *   const p = probe("dev:setup")
 *   p.check(cond, "what was expected", "what was seen instead")
 *   await p.finish()   // runs the cleanups, prints the summary, closes the browser, exits
 */
export function probe(label, { watchdogMs = 300000 } = {}) {
	let passed = 0;
	let total = 0;
	const errors = [];
	const warnings = [];
	let browser = null;
	const pages = [];
	const cleanups = [];

	const check = (cond, what, seen) => {
		total++;
		if (cond) {
			passed++;
			console.log(`  ok    ${what}`);
		} else {
			console.log(`  FAIL  ${what}${seen === undefined ? "" : ` (saw: ${typeof seen === "string" ? seen : JSON.stringify(seen)})`}`);
		}
		return Boolean(cond);
	};

	const summary = () => {
		const good = passed === total && total > 0;
		console.log(`\n${good ? "PASS" : "FAIL"} ${passed}/${total} checks on ${FOUNDRY_URL} (${label})`);
		return good;
	};

	async function runCleanups() {
		while (cleanups.length) {
			const fn = cleanups.pop();
			try {
				await fn();
			} catch(err) {
				console.log(`  note  cleanup: ${String(err?.message ?? err).split("\n")[0]}`);
			}
		}
	}

	// A hang is the worst failure: it costs the run its time and says nothing. Undo what can be undone,
	// close the browser (a parked GM session would disturb the next probe) and exit with what was seen.
	const ms = scaled(watchdogMs);
	const timer = setTimeout(async () => {
		console.log(`  FAIL  ${label} exceeded ${ms}ms: treating as a hang`);
		total++;
		await Promise.race([runCleanups(), new Promise((resolve) => setTimeout(resolve, 5000))]).catch(() => {});
		await Promise.race([browser?.close(), new Promise((resolve) => setTimeout(resolve, 2000))]).catch(() => {});
		summary();
		process.exit(1);
	}, ms);
	timer.unref();

	async function newPage(pageErrors = errors) {
		browser ??= await chromium.launch();
		const page = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
		await page.addInitScript(armCompatibility, `/modules/${MODULE_ID}/`);
		watchPage(page, pageErrors, warnings);
		pages.push(page);
		return page;
	}

	return {
		check,
		errors,
		warnings,
		/** Something to undo however the probe ends; run last-registered first. */
		cleanup: (fn) => cleanups.push(fn),
		/** A browser page joined to the world as the Gamemaster, watched for errors. */
		async gmPage() {
			const page = await newPage(errors);
			await joinAs(page);
			return page;
		},
		/**
		 * Another page, in its own browser context, joined as the named user. Its console errors go to
		 * `errorsOut` when given, else to the probe's own list.
		 */
		async pageAs(name, { errorsOut } = {}) {
			const page = await newPage(errorsOut ?? errors);
			await joinAs(page, name);
			// Log this user out before anything deletes it: Foundry 14.371's server keeps a user deleted while
			// connected in its active-user list until it restarts, and every /join after that throws. The user's
			// own cleanup was registered before this page opened, and cleanups run last-first.
			cleanups.push(async () => {
				await page.context().close().catch(() => {});
				const other = pages.find((pg) => pg !== page && !pg.isClosed());
				if (!other) return;
				const gone = await until(other, (n) => game.users.getName(n)?.active !== true, name, { timeout: 15000 }).catch(() => true);
				if (!gone) console.log(`  note  cleanup: ${name} still shows as active after its page closed`);
			});
			return page;
		},
		/** A screenshot into SHOTS, named for the probe; never fails the probe. */
		async shot(page, name) {
			try {
				fs.mkdirSync(SHOTS, { recursive: true });
				const file = path.join(SHOTS, `${label.replace(/[^a-z0-9-]+/gi, "_")}-${name}.png`);
				await page.screenshot({ path: file });
				console.log(`  note  screenshot ${file}`);
			} catch(err) {
				console.log(`  note  no screenshot: ${String(err?.message ?? err).split("\n")[0]}`);
			}
		},
		/** Record a thrown error as a failed check, with a screenshot of every page. */
		async threw(err) {
			const lines = String(err?.message ?? err).split("\n");
			check(false, `the probe ran to the end without throwing: ${err?.name ?? "Error"}: ${lines[0]}`);
			for (const l of lines.slice(1, 12)) if (l.trim()) console.log(`        ${l.trim()}`);
			for (const [i, page] of pages.entries()) if (!page.isClosed()) await this.shot(page, `threw-${i}`);
		},
		async finish() {
			clearTimeout(timer);
			await runCleanups();
			if (errors.length) {
				console.log("\nconsole errors:");
				for (const e of errors.slice(0, 10)) console.log(`  ${e}`);
			}
			check(errors.length === 0, "no console errors, page errors or missing module files", `${errors.length}, listed above`);
			await browser?.close().catch(() => {});
			process.exit(summary() ? 0 : 1);
		}
	};
}

/**
 * Console errors, page errors and any of this module's files that 404, minus what headless Chromium and core
 * always raise; warnings are kept apart (a probe checks the ones it cares about).
 */
export function watchPage(page, errors = [], warnings = []) {
	const ignore = [
		/requires a screen resolution/i,
		/hardware acceleration/i,
		// A race inside core's notification UI (it re-queries its own card after an animation).
		/Cannot set properties of null \(setting 'hidden'\)[\s\S]*#postNotification/,
		// Core noise seen on 14.369-14.371: a journal sheet closed while its IntersectionObserver fires.
		/_synchronizeSidebar/
	];
	const keep = (t) => !ignore.some((re) => re.test(t));
	page.on("console", (m) => {
		const where = m.location()?.url ? ` [${m.location().url.replace(FOUNDRY_URL, "")}]` : "";
		if (m.type() === "error" && keep(m.text())) errors.push(`${m.text()}${where}`);
		else if (m.type() === "warning") warnings.push(`${m.text()}${where}`);
	});
	page.on("pageerror", (e) => {
		const frames = String(e.stack ?? "").split("\n").slice(1, 5).map((s) => s.trim()).join(" <- ");
		const t = `pageerror: ${e.message}${frames ? `\n    at ${frames}` : ""}`;
		if (keep(t)) errors.push(t);
	});
	page.on("response", (r) => {
		// pdf.js's legacy build names a source map the module does not ship; devtools asks for it, a user never does.
		if (r.status() === 404 && r.url().includes(`/modules/${MODULE_ID}/`) && !r.url().endsWith(".map")) {
			errors.push(`404 ${r.url().replace(FOUNDRY_URL, "")}`);
		}
	});
	return { errors, warnings };
}

/**
 * Run in every probe page before Foundry loads (page.addInitScript): Foundry's compatibility warnings whose
 * message or stack names this module's folder are logged as errors, not warnings, so any deprecated API this
 * module calls fails the probe that reached it (the finish check counts console errors). Other packages'
 * compatibility warnings are not logged at all in a probe page.
 */
export function armCompatibility(folder) {
	const pattern = new RegExp(folder.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
	const arm = () => {
		const c = globalThis.CONFIG?.compatibility;
		const modes = globalThis.CONST?.COMPATIBILITY_MODES;
		if (!c || !modes) return false;
		c.mode = modes.ERROR;
		if (!c.includePatterns.some((r) => String(r) === String(pattern))) c.includePatterns.push(pattern);
		return true;
	};
	const timer = setInterval(() => {
		if (arm() && globalThis.game?.ready) clearInterval(timer);
	}, 5);
}

/**
 * Join as the Gamemaster (the role-4 user), or as the user named, whichever join form this build draws: a
 * typed `username` on 14.367 and 14.368, a `userId` dropdown from 14.369 (which disables a user already in
 * the world: that is waited out, since a parked session would skew the probe).
 */
export async function joinAs(page, name = null) {
	await page.goto(`${FOUNDRY_URL}/join`, { waitUntil: "networkidle", timeout: scaled(60000) });
	const deadline = Date.now() + scaled(20000);
	for (;;) {
		await page.waitForSelector("select[name=\"userid\" i] option[value]:not([value=\"\"]), input[name=\"username\"]",
			{ state: "attached", timeout: scaled(30000) });
		const r = await page.evaluate((name) => {
			const raw = globalThis.game?.users;
			const users = raw?.contents ?? (Array.isArray(raw) ? raw : []);
			const user = name ? users.find((u) => u.name === name) : users.find((u) => u.role === 4);
			if (!user) return { picked: null };
			const id = user.id ?? user._id;
			const select = document.querySelector("select[name=\"userid\" i]");
			if (select) {
				const opt = [...select.options].find((o) => o.value === id);
				if (!opt) return { picked: null };
				if (opt.disabled || user.active === true) return { busy: user.name };
				select.value = id;
				select.dispatchEvent(new Event("change", { bubbles: true }));
				return { picked: user.name };
			}
			const field = document.querySelector("input[name=\"username\"]");
			if (!field) return { picked: null };
			if (user.active === true) return { busy: user.name };
			field.value = user.name;
			field.dispatchEvent(new Event("input", { bubbles: true }));
			field.dispatchEvent(new Event("change", { bubbles: true }));
			return { picked: user.name };
		}, name);
		if (r.picked) break;
		if (!r.busy) throw new Error(`join: the world has no ${name ? `user "${name}"` : "Gamemaster user"} to join as`);
		if (Date.now() > deadline) throw new Error(`join: "${r.busy}" already holds a session in this world (a parked tab or an orphaned probe browser)`);
		await page.waitForTimeout(2000);
		await page.goto(`${FOUNDRY_URL}/join`, { waitUntil: "networkidle", timeout: scaled(60000) });
	}
	await page.locator("button[type=\"submit\"][name=\"join\"], form#join-game button[type=\"submit\"]").first().click({ timeout: scaled(15000) });
	await waitReady(page, "after the join");
}

/** Wait for game.ready (and a drawn canvas when a Scene is shown); on a timeout, say what the page showed. */
export async function waitReady(page, when) {
	try {
		await page.waitForFunction(() => globalThis.game?.ready === true && (!game.scenes.current || canvas.ready === true), null, { timeout: scaled(90000) });
	} catch(err) {
		const shown = await page.evaluate(() => `${location.pathname}: ${document.title}: ${document.body?.innerText?.replace(/\s+/g, " ").slice(0, 300)}`).catch(() => "?");
		throw new Error(`the world never became ready ${when}; the page showed ${shown}`, { cause: err });
	}
	await dismissChrome(page);
}

export async function reload(page) {
	await page.reload({ waitUntil: "networkidle", timeout: scaled(60000) });
	await waitReady(page, "after a reload");
}

/** Tours, notifications and framed windows (the host system's welcome) get in the way; clear them. */
export async function dismissChrome(page) {
	await page.evaluate(async () => {
		try {
			for (const t of globalThis.game?.tours?.contents ?? []) if (t.status === "in-progress") t.exit();
		} catch{ /* no tours */ }
		document.querySelectorAll(".tour-overlay, .tour.active").forEach((e) => e.remove());
		try {
			globalThis.ui?.notifications?.clear?.();
		} catch{ /* pre-ready */ }
		document.querySelectorAll("#notifications > li").forEach((e) => e.remove());
		for (const app of [...(globalThis.foundry?.applications?.instances?.values() ?? [])]) {
			if (app.hasFrame && app.rendered) await app.close({ animate: false }).catch(() => {});
		}
	}).catch(() => {});
}

/** Poll in the page until fn(arg) returns a truthy value, or give up and return it falsy. */
export async function until(page, fn, arg, { timeout = 15000, every = 150 } = {}) {
	const end = Date.now() + scaled(timeout);
	let v;
	do {
		v = await page.evaluate(fn, arg);
		if (v) return v;
		await page.waitForTimeout(every);
	} while (Date.now() < end);
	return v;
}

/** Delete every Scene, JournalEntry, Folder and User a probe made (PROBE_TAG in its name). Returns how many went. */
export async function sweep(page) {
	return page.evaluate(async (tag) => {
		let n = 0;
		for (const coll of [game.scenes, game.journal, game.users, game.folders]) {
			const ids = coll.filter((d) => d.name?.includes(tag) && !(coll === game.users && d.id === game.user.id)).map((d) => d.id);
			if (ids.length) {
				await coll.documentClass.deleteDocuments(ids);
				n += ids.length;
			}
		}
		return n;
	}, PROBE_TAG);
}

/** The id of every Scene, JournalEntry and Folder in the world now: what an import adds is what is new after it. */
export const documentIds = (page) => page.evaluate(() => ({
	scenes: game.scenes.map((d) => d.id), journal: game.journal.map((d) => d.id), folders: game.folders.map((d) => d.id)
}));

/** Delete the Scenes, JournalEntries and Folders created since `before` (from documentIds). */
export async function deleteCreatedSince(page, before) {
	return page.evaluate(async (before) => {
		let n = 0;
		for (const [key, coll] of [["scenes", game.scenes], ["journal", game.journal], ["folders", game.folders]]) {
			const ids = coll.filter((d) => !before[key].includes(d.id)).map((d) => d.id);
			if (ids.length) {
				await coll.documentClass.deleteDocuments(ids);
				n += ids.length;
			}
		}
		return n;
	}, before);
}

/**
 * Open Bindery's import wizard the way a GM does (Settings → Module Settings → Import PDF…: the registered menu
 * builds a new window each click) and wait for it.
 */
export async function openWizard(page) {
	await page.evaluate((id) => {
		const menu = game.settings.menus.get(`${id}.openWizard`);
		if (!menu) throw new Error(`no settings menu ${id}.openWizard`);
		new menu.type().render(true);
	}, MODULE_ID);
	await page.waitForSelector("#bindery-wizard input[type=file][data-role=pdf]", { state: "attached", timeout: scaled(15000) });
	return page.locator("#bindery-wizard");
}

/** Hand the wizard a PDF, as a user picking it in the file dialog does. */
export async function pickPdf(page, buffer, name) {
	await page.locator("#bindery-wizard input[type=file][data-role=pdf]").setInputFiles({ name, mimeType: "application/pdf", buffer });
	await page.waitForFunction((n) => document.querySelector("#bindery-wizard .bindery-wizard-footer-filename")?.textContent?.trim() === n,
		name, { timeout: scaled(10000) });
}

/** The visible text of a window, whitespace collapsed (for "saw:" lines). */
export const textOf = (page, selector) => page.evaluate((s) => document.querySelector(s)?.innerText?.replace(/\s+/g, " ").trim() ?? null, selector);
