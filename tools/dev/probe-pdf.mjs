// A small test book for the browser probes, built in memory: no PDF is committed to this repo, and none
// of a publisher's is ever used. Two pages, each with what Bindery is for:
//
//   page 1  a battle map: one raster (1000 x 750 px) drawn over most of the page, a 50 px grid on it
//   page 2  a heading and body text in Helvetica (one of pdf.js's standard fonts, so the analysis
//           fetches lib/standard_fonts/), and a portrait raster (300 x 400 px) beside the text
//
// Every raster is deterministic noise over shapes, so it has the pixel variance of a real picture
// (a flat or checkered raster is rightly taken for a texture), and Flate-compressed to stay small.
//
//   import { buildProbePdf, PROBE_PDF } from "./probe-pdf.mjs";
//   const bytes = buildProbePdf();   // a Buffer, about 1 MB

import zlib from "node:zlib";

/** What the book holds, for the probes' checks. */
export const PROBE_PDF = {
	title: "Bindery Probe Book",
	pages: 2,
	map: { page: 1, width: 1000, height: 750, grid: 50 },
	portrait: { page: 2, width: 300, height: 400 }
};

class Writer {
	constructor() {
		this.chunks = [];
		this.offset = 0;
		this.offsets = new Map();
		this.next = 1;
		this.raw("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
	}

	raw(data) {
		const buf = typeof data === "string" ? Buffer.from(data, "latin1") : data;
		this.chunks.push(buf);
		this.offset += buf.length;
	}

	reserve() {
		return this.next++;
	}

	obj(num, body) {
		this.offsets.set(num, this.offset);
		this.raw(`${num} 0 obj\n${body}\nendobj\n`);
		return num;
	}

	add(body) {
		return this.obj(this.reserve(), body);
	}

	stream(dictInner, data) {
		const num = this.reserve();
		this.offsets.set(num, this.offset);
		this.raw(`${num} 0 obj\n<< ${dictInner} /Length ${data.length} >>\nstream\n`);
		this.raw(data);
		this.raw("\nendstream\nendobj\n");
		return num;
	}

	finish(root, info) {
		const xref = this.offset;
		let table = `xref\n0 ${this.next}\n0000000000 65535 f\r\n`;
		for (let i = 1; i < this.next; i++) {
			const off = this.offsets.get(i);
			if (off === undefined) throw new Error(`probe-pdf: object ${i} reserved but never written`);
			table += `${String(off).padStart(10, "0")} 00000 n\r\n`;
		}
		this.raw(table);
		const id = "<00112233445566778899aabbccddeeff>";
		this.raw(`trailer\n<< /Size ${this.next} /Root ${root} 0 R /Info ${info} 0 R /ID [${id} ${id}] >>\nstartxref\n${xref}\n%%EOF`);
		return Buffer.concat(this.chunks);
	}
}

/** A deterministic PRNG (mulberry32), so every build of the book is byte-identical. */
function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function mapPixels({ width, height, grid }) {
	const rand = rng(1);
	const rgb = Buffer.alloc(width * height * 3);
	// Rooms: darker floor rectangles on parchment, walls around them.
	const rooms = [[100, 100, 300, 250], [500, 150, 350, 200], [200, 450, 450, 200], [750, 450, 150, 200]];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			let r = 222;
			let g = 205;
			let b = 160;
			for (const [rx, ry, rw, rh] of rooms) {
				const inside = x >= rx && x < rx + rw && y >= ry && y < ry + rh;
				const wall = inside && (x < rx + 8 || x >= rx + rw - 8 || y < ry + 8 || y >= ry + rh - 8);
				if (wall) [r, g, b] = [60, 50, 45];
				else if (inside) [r, g, b] = [150, 140, 125];
			}
			if (x % grid === 0 || y % grid === 0) [r, g, b] = [r * 0.55, g * 0.55, b * 0.55];
			const n = (rand() - 0.5) * 40;
			const i = (y * width + x) * 3;
			rgb[i] = Math.max(0, Math.min(255, r + n));
			rgb[i + 1] = Math.max(0, Math.min(255, g + n));
			rgb[i + 2] = Math.max(0, Math.min(255, b + n));
		}
	}
	return rgb;
}

function portraitPixels({ width, height }) {
	const rand = rng(2);
	const rgb = Buffer.alloc(width * height * 3);
	const cx = width / 2;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			// A head and shoulders over a blue-grey wash.
			const head = ((x - cx) ** 2) / (70 ** 2) + ((y - 140) ** 2) / (90 ** 2) <= 1;
			const body = y > 230 && Math.abs(x - cx) < 40 + ((y - 230) * 0.8);
			let [r, g, b] = [90 + (y / height) * 60, 110 + (y / height) * 50, 140];
			if (body) [r, g, b] = [120, 40, 40];
			if (head) [r, g, b] = [225, 180, 150];
			const n = (rand() - 0.5) * 50;
			const i = (y * width + x) * 3;
			rgb[i] = Math.max(0, Math.min(255, r + n));
			rgb[i + 1] = Math.max(0, Math.min(255, g + n));
			rgb[i + 2] = Math.max(0, Math.min(255, b + n));
		}
	}
	return rgb;
}

function image(w, { width, height }, rgb) {
	return w.stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
		zlib.deflateSync(rgb, { level: 9 }));
}

const text = (s) => `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;

/** The test book as a Buffer. */
export function buildProbePdf() {
	const w = new Writer();
	const catalog = w.reserve();
	const pages = w.reserve();
	const page1 = w.reserve();
	const page2 = w.reserve();
	const font = w.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
	const boldFont = w.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
	const map = image(w, PROBE_PDF.map, mapPixels(PROBE_PDF.map));
	const portrait = image(w, PROBE_PDF.portrait, portraitPixels(PROBE_PDF.portrait));

	// Page 1: the map, 540 x 405 pt, with a caption under it.
	const c1 = [
		"q 540 0 0 405 36 300 cm /Map Do Q",
		`BT /F2 18 Tf 36 740 Td ${text("The Sunken Keep")} Tj ET`,
		`BT /F1 10 Tf 36 280 Td ${text("Map 1. The ground floor of the keep. One square is five feet.")} Tj ET`
	].join("\n");
	const s1 = w.stream("", Buffer.from(c1, "latin1"));
	w.obj(page1, `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 612 792] /Contents ${s1} 0 R `
		+ `/Resources << /Font << /F1 ${font} 0 R /F2 ${boldFont} 0 R >> /XObject << /Map ${map} 0 R >> >> >>`);

	// Page 2: a heading, three paragraphs, and the portrait in the right column.
	const body = [
		"The keep was raised on a spit of black rock where the river meets the marsh.",
		"Its lord drowned in the spring flood, and the lower floors have stood under",
		"water ever since. Fishermen say a lamp still burns in the high tower.",
		"",
		"Sir Aldous Mire, the drowned lord, walks the flooded hall at night. He asks",
		"each visitor the same question and does not wait for an answer.",
		"",
		"Treasure: a silver ring worth 50 gold pieces, a rusted key to the tower."
	];
	const lines = body.map((l, i) => `BT /F1 11 Tf 36 ${690 - (i * 16)} Td ${text(l)} Tj ET`);
	const c2 = [
		`BT /F2 20 Tf 36 730 Td ${text("Chapter 1: The Drowned Lord")} Tj ET`,
		...lines,
		"q 180 0 0 240 396 380 cm /Portrait Do Q",
		`BT /F1 9 Tf 396 365 Td ${text("Sir Aldous Mire")} Tj ET`
	].join("\n");
	const s2 = w.stream("", Buffer.from(c2, "latin1"));
	w.obj(page2, `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 612 792] /Contents ${s2} 0 R `
		+ `/Resources << /Font << /F1 ${font} 0 R /F2 ${boldFont} 0 R >> /XObject << /Portrait ${portrait} 0 R >> >> >>`);

	w.obj(pages, `<< /Type /Pages /Kids [${page1} 0 R ${page2} 0 R] /Count 2 >>`);
	w.obj(catalog, `<< /Type /Catalog /Pages ${pages} 0 R >>`);
	const info = w.add(`<< /Title ${text(PROBE_PDF.title)} /Producer ${text("bindery probe-pdf.mjs")} >>`);
	return w.finish(catalog, info);
}
