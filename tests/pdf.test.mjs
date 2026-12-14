import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
const {activate}=createRequire(import.meta.url)("../dist/backend.cjs");
function fixture(markdown) {
	const sessionId = "-pdf_fixture";
	const handlers = new Map(), life = new AbortController();
	let row = { version: 1, markdown };
	const dispose = activate({
		signal: life.signal,
		learning: { getSession: id => id === sessionId ? { id, title: "RC: Tiefpass" } : null },
		handle(name, fn) { handlers.set(name, fn); return () => handlers.delete(name); },
		sessionData: {
			read: () => structuredClone(row),
			write: () => assert.fail("Export wrote to storage."),
			delete: () => assert.fail("Export deleted storage."),
		},
	});
	const {revision} = handlers.get("read")({sessionId});
	return {
		revision,
		request(fields = {}) { return handlers.get("export")({sessionId, format: "pdf", revision, ...fields}); },
		replace(next) { row = next; },
		abort() { life.abort(); },
		close() { life.abort(); dispose(); },
	};
}
const formula = "Der Übertragungsfaktor ist $V_{out}=\\frac{V_{in}}{1+j\\omega RC}$. At cutoff the ratio is $\\frac{1}{\\sqrt{2}}$.";
const theMath = "$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$";
const code = ["~~~ts", "const f = 1 / (2 * Math.PI * R * C);", "~~~"].join("\n");
const table = ["| Term | Wert | Meaning |", "| --- | --- | --- |", ...Array.from({ length: 48 }, (_, n) =>
	"| Datum " + (n + 1) + " | " + (n + 10) + " kΩ | Wert prüfen und mit dem Sollwert vergleichen. |")].join("\n");
const lesson = ["# Grenzfrequenz", formula, theMath, "## Zeitkonstante", code, table].join("\n\n");
// Inspect the PDF streams as well as the magic bytes: a screenshot-only
// export or one that emits raw TeX is not the supported PDF format.
function contents(pdf) {
	const chunks = [];
	for (const match of pdf.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
		const stream = inflateSync(Buffer.from(match[1], "latin1")).toString("latin1");
		if (stream.includes("BT")) chunks.push(stream);
	}
	return chunks;
}

test("A4 PDF includes real text, embedded glyphs, multi-page tables and vector math", async t => {
	const f = fixture(lesson);
	t.after(f.close);
	const result = await f.request();
	assert.equal(result.name, "RC Tiefpass - cheat sheet.pdf");
	const pdf = Buffer.from(result.base64, "base64").toString("latin1");
	assert.match(pdf, /^%PDF-/);
	assert.match(pdf, /%%EOF\s*$/);
	const pages = pdf.match(/\/MediaBox \[0 0 595\.28 841\.89\]/g) ?? [];
	assert.ok(pages.length >= 2);
	assert.match(pdf, /\/ToUnicode/);
	assert.match(pdf, /\/FontFile2/);
	assert.doesNotMatch(pdf, /\/Subtype \/Image/);
	const text = contents(pdf);
	assert.equal(text.length, pages.length);
	assert.ok(text.every(p => p.includes("TJ")));
	assert.match(text[0], /\/ActualText/);
	assert.match(text[0], /[0-9] c\n/);
});

test("supports common aligned derivations, roots and matrix notation without dynamic math packages", async t => {
	const f = fixture("$$\n\\begin{aligned} a &= \\sqrt{2} \\\\ b &= \\begin{pmatrix} 1 & 2 \\\\ 0 & 1 \\end{pmatrix} \\end{aligned}\n$$");
	t.after(f.close);
	assert.ok((await f.request()).base64.startsWith("JVBER"));
});

test("PDF refuses stale, aborted or recovered revisions, including intervening changes", async t => {
	const f = fixture("Saved");
	t.after(f.close);
	await assert.rejects(f.request({ revision: "wrong" }), /latest sheet/);
	const pending = f.request();
	f.replace({ version: 2, markdown: "Saved", drafts: [{ id: "4".repeat(32), revision: f.revision, markdown: "Personal draft" }] });
	await assert.rejects(pending, /changed/);
	await assert.rejects(f.request(), /recovered draft/);
	f.abort();
	await assert.rejects(f.request(), /abort/i);
});

test("aborting during layout releases the export lock without a partial result", async t => {
	const f = fixture(lesson);
	const next = fixture("Ready for the next export");
	t.after(f.close);
	t.after(next.close);
	const pending = f.request();
	setImmediate(() => f.abort());
	await assert.rejects(pending, /abort/i);
	assert.ok((await next.request()).base64.startsWith("JVBER"));
});

test("unsupported TeX, glyphs and excessive input fail explicitly; no partial PDF", async t => {
	for (const [source, reason] of [
		["$\\require{html}\\href{https://example.invalid}{x}$", /unsupported/],
		["$\\includegraphics{file:///nonexistent}$", /unsupported/],
		["$\\unknowncommand{x}$", /unsupported/],
		["$" + "x".repeat(1025) + "$", /complex/],
		["x".repeat(96 * 1024 + 1), /complex/],
		["漢", /PDF fonts/],
	]) {
		const f = fixture(source);
		t.after(f.close);
		await assert.rejects(f.request(), reason);
	}
});

test("untrusted image, SVG and link sources do not become active or embedded content", async t => {
	const f = fixture([
		"![External illustration](https://example.invalid/plot.png)",
		"[Label](file:///nonexistent)",
		'<svg><image href="https://example.invalid/plot.png"></image></svg>',
		'<script>alert("not markup")</script>',
	].join("\n\n"));
	t.after(f.close);
	const pdf = Buffer.from((await f.request()).base64, "base64").toString("latin1");
	assert.doesNotMatch(pdf, /\/(?:Subtype \/Image|URI|EmbeddedFiles|JavaScript|OpenAction|Launch|JS\b)/);
});
