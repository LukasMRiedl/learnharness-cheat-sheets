import PDFDocument from "pdfkit";
import { create as fontCoverage } from "fontkit";
import sans from "@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff";
import bold from "@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff";
import italic from "@fontsource/noto-sans/files/noto-sans-latin-400-italic.woff";
import extended from "@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff";
import greek from "@fontsource/noto-sans/files/noto-sans-greek-400-normal.woff";
import cyrillic from "@fontsource/noto-sans/files/noto-sans-cyrillic-400-normal.woff";
import symbols from "@fontsource/noto-sans-math/files/noto-sans-math-latin-400-normal.woff";
import mono from "@fontsource/roboto-mono/files/roboto-mono-latin-400-normal.woff";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { toString as nodeText } from "mdast-util-to-string";
import { formulaRenderer, type Formula } from "./pdf-math.js";

const fonts = { sans, bold, italic, mono, extended, greek, cyrillic, symbols };
type Face = keyof typeof fonts;
type Style = { face: Face; size: number; color: string; strike?: boolean };
type Node = {
	type: string; value?: string; children?: Node[]; depth?: number; start?: number;
	ordered?: boolean; checked?: boolean | null; label?: string; alt?: string; lang?: string;
	position?: { start: { offset?: number } };
};
type Run = { text: string; style: Style; width: number } | { formula: Formula; width: number };
type Line = { runs: Run[]; width: number; baseline: number; height: number };
const BODY = { face: "sans", color: "#1d2b37", size: 10 } as const;
const ACCENT = "#12635d", DARK = "#153443", LIGHT = "#edf4f5";
const MARGIN = 42, TOP = 57, END = 787, WIDTH = 595.28 - 2 * MARGIN;
const LIMIT = "This sheet is too large or complex for PDF. Export Markdown instead.";
const faces = Object.keys(fonts) as Face[];
const coverage = new Map(faces.map(name => [name, fontCoverage(fonts[name])]));
function supporting(preferred: Face, char: string): Face {
	const code = char.codePointAt(0)!;
	const supports = (face: Face) => coverage.get(face)!.hasGlyphForCodePoint(code);
	if (supports(preferred)) return preferred;
	const alternate = faces.find(supports);
	if (!alternate) throw new Error("The PDF fonts lack U+" + code.toString(16).toUpperCase() + ". Export Markdown instead.");
	return alternate;
}

function checkTree(tree: Node) {
	let count = 0;
	function check(n: Node, depth: number) {
		if (++count > 12000 || depth > 30) throw new Error(LIMIT);
		for (const c of n.children ?? []) check(c, depth + 1);
	}
	check(tree, 0);
}

/** A4 layout uses explicit line boxes so inline math shares the text baseline.
 * Only our own text, fonts, rules and validated glyph geometry reach PDFKit. */
class Layout {
	private page = 0;
	private y = TOP;
	private formula?: ReturnType<typeof formulaRenderer>;
	private count = 0;
	constructor(private doc: PDFKit.PDFDocument, private markdown: string, private signal: AbortSignal) {
		for (const face of faces) doc.registerFont(face, Buffer.from(fonts[face]));
	}
	private async checkpoint() {
		if (++this.count % 24 === 0) await new Promise<void>(resolve => setImmediate(resolve));
		this.signal.throwIfAborted();
	}
	private lineText(x: number, baseline: number, text: string, style: Style) {
		this.doc.font(style.face).fontSize(style.size).fillColor(style.color)
			.text(text, x, baseline, { lineBreak: false, baseline: "alphabetic", strike: style.strike });
	}
	private pageBreak() {
		if (++this.page > 80) throw new Error(LIMIT);
		this.doc.addPage();
		this.y = TOP;
		this.lineText(MARGIN, 33, "CHEAT SHEET", { ...BODY, face: "bold", size: 8, color: ACCENT });
		this.doc.rect(MARGIN, 42, WIDTH, 0.65).fill("#aac6c7");
		this.doc.rect(MARGIN, 799, WIDTH, 0.5).fill("#d0dfe0");
		const footer = { ...BODY, size: 8, color: "#486372" };
		this.lineText(MARGIN, 815, "LearnHarness", footer);
		this.lineText(MARGIN + WIDTH - 10, 815, String(this.page), footer);
	}
	private ensure(height: number) {
		if (height > END - TOP) throw new Error(LIMIT);
		if (this.y + height > END) this.pageBreak();
	}

	// Measure actual font runs and hard-wrap even a single long token. No
	// truncation or hidden max-pages setting. Code preserves indentation.
	private wrap(nodes: Node[], width: number, base: Style, code = false, display = false) {
		if (width < 24) throw new Error(LIMIT);
		const lines: Line[] = [];
		let runs: Run[] = [], used = 0, pendingSpace = false;
		const finish = () => {
			let above = base.size * 1.03, below = base.size * 0.32;
			for (const r of runs) if ("formula" in r) {
				above = Math.max(above, r.formula.above);
				below = Math.max(below, r.formula.below);
			}
			lines.push({ runs, width: used, baseline: above + 1.2, height: above + below + 2.8 });
			runs = []; used = 0; pendingSpace = false;
		};
		const measure = (s: string, style: Style) => this.doc.font(style.face).fontSize(style.size).widthOfString(s);
		const add = (run: Run) => {
			const space = pendingSpace && used ? measure(" ", base) : 0;
			if (used + space + run.width > width && used) finish();
			if (pendingSpace && used) { runs.push({ text: " ", width: space, style: base }); used += space; }
			pendingSpace = false;
			runs.push(run); used += run.width;
		};
		const word = (token: string, style: Style) => {
			let piece = "", face = style.face;
			const emit = () => {
				if (!piece) return;
				const font = { ...style, face };
				const size = measure(piece, font);
				if (size <= width) add({ text: piece, style: font, width: size });
				else {
					for (const char of piece) add({ text: char, style: font, width: measure(char, font) });
				}
				piece = "";
			};
			for (const c of token) {
				const selected = supporting(style.face, c);
				if (selected !== face || piece.length > 256) { emit(); face = selected; }
				piece += c;
			}
			emit();
		};
		const text = (value: string, style: Style) => {
			const normalized = value.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").normalize("NFC");
			for (const token of normalized.match(code ? /\n| +|[^\n ]+/gu : /\s+|\S+/gu) ?? []) {
				if (code && token === "\n") finish();
				else if (!code && /^\s/.test(token)) pendingSpace = true;
				else word(token, style);
			}
		};
		const inline = (n: Node, style: Style) => {
			const children = (s = style) => { for (const child of n.children ?? []) inline(child, s); };
			switch (n.type) {
				case "math":
				case "inlineMath": {
					this.formula ??= formulaRenderer();
					const formula = this.formula(n.value ?? "", display, display ? 13 : style.size * 1.1, width);
					add({ formula, width: formula.width });
					break;
				}
				case "break": finish(); break;
				case "emphasis": children({ ...style, face: "italic" }); break;
				case "strong": children({ ...style, face: "bold" }); break;
				case "delete": children({ ...style, strike: true }); break;
				case "inlineCode": text(n.value ?? "", { ...style, face: "mono", size: style.size * 0.93, color: ACCENT }); break;
				case "link":
				case "linkReference":
					children({ ...style, color: ACCENT });
					break;
				case "image":
				case "imageReference": text("[Image: " + (n.alt || "not embedded") + "]", style); break;
				case "footnoteReference": text("[" + n.label + "]", style); break;
				default: if (n.value != null) text(n.value, style); else children();
			}
		};
		for (const n of nodes) inline(n, base);
		if (runs.length || !lines.length) finish();
		return lines;
	}

	private paint(line: Line, x: number, top: number, color: string) {
		const baseline = top + line.baseline;
		// Keep spaces in the text layer, not just as gaps on the page. That
		// lets text selection and search work even in strict PDF readers.
		for (let i = 0; i < line.runs.length; i++) {
			const run = line.runs[i];
			if ("formula" in run) {
				run.formula.paint(this.doc, x, baseline, color);
				x += run.width;
				continue;
			}
			const style = run.style;
			let value = run.text, width = run.width;
			while (i + 1 < line.runs.length) {
				const next = line.runs[i + 1];
				if (!("text" in next) || next.style.face !== style.face || next.style.color !== style.color
					|| next.style.size !== style.size || next.style.strike !== style.strike) break;
				value += next.text;
				width += next.width;
				i++;
			}
			this.lineText(x, baseline, value, style);
			x += width;
		}
	}
	private paragraph(nodes: Node[], indent: number, style: Style, display = false, heading = false) {
		const width = WIDTH - indent;
		const lines = this.wrap(nodes, width, style, false, display);
		if (heading) this.ensure(lines[0].height + 36);
		for (const line of lines) {
			this.ensure(line.height);
			this.paint(line, MARGIN + indent + (display ? (width - line.width) / 2 : 0), this.y, style.color);
			this.y += line.height;
		}
		this.y += heading ? 5 : 6;
	}
	private code(value: string, indent: number) {
		const width = WIDTH - indent;
		const lines = this.wrap([{ type: "text", value }], width - 20, { ...BODY, face: "mono", size: 8.8 }, true);
		for (const line of lines) {
			this.ensure(line.height);
			this.doc.rect(MARGIN + indent, this.y, width, line.height).fill("#f2f5f7");
			this.doc.rect(MARGIN + indent, this.y, 1.6, line.height).fill("#688494");
			this.paint(line, MARGIN + indent + 10, this.y, DARK);
			this.y += line.height;
		}
		this.y += 8;
	}
	private async table(rows: Node[], indent: number) {
		const width = WIDTH - indent, columns = Math.max(...rows.map(r => r.children?.length ?? 0));
		if (!rows.length || !columns || columns > 8 || columns * rows.length > 2400) throw new Error(LIMIT);
		const pad = 5, floor = Math.min(60, width / columns);
		// Reserve each column a legible minimum. Distribute the remainder by
		// demand, capped so a single long code cell cannot starve the others.
		const demand = Array.from({ length: columns }, (_, i) =>
			Math.max(4, ...rows.map(r => Math.min(60, nodeText(r.children?.[i]).length))));
		const total = demand.reduce((sum, size) => sum + size, 0);
		const widths = demand.map(size => floor + (width - floor * columns) * size / total);
		const wrapRow = (r: Node, header: boolean) => Array.from({ length: columns }, (_, i) =>
			this.wrap(r.children?.[i]?.children ?? [], widths[i] - 2 * pad,
				{ color: header ? DARK : BODY.color, face: header ? "bold" : "sans", size: 9 }));
		const height = (cells: Line[][]) => 2 * pad + Math.max(...cells.map(c => c.reduce((h, l) => h + l.height, 0)));
		const header = wrapRow(rows[0], true), headerH = height(header);
		if (headerH > 180) throw new Error(LIMIT);
		const draw = (cells: Line[][], index: number) => {
			const h = height(cells), x = MARGIN + indent;
			this.doc.rect(x, this.y, width, h).fill(index === 0 ? "#d9eae9" : index % 2 ? "#ffffff" : LIGHT);
			let left = x;
			for (const [i, cell] of cells.entries()) {
				let at = this.y + pad;
				for (const line of cell) {
					this.paint(line, left + pad, at, DARK);
					at += line.height;
				}
				left += widths[i];
			}
			this.y += h;
			this.doc.rect(x, this.y - 0.5, width, 0.5).fill("#c5d7db");
		};
		const newTablePage = () => { this.pageBreak(); draw(header, 0); };
		let started = false;
		for (let i = 1; i < rows.length; i++) {
			await this.checkpoint();
			const cells = wrapRow(rows[i], false);
			const rowHeight = height(cells);
			const max = END - TOP - headerH;
			if (!started) { this.ensure(headerH + Math.min(max, rowHeight)); draw(header, 0); started = true; }
			else if (rowHeight > END - this.y) newTablePage();
			if (rowHeight <= max) { draw(cells, i); continue; }
			// A single cell can span pages. Split only between measured lines,
			// never drop a row or redraw already-consumed portions of other cells.
			while (cells.some(c => c.length)) {
				const fragment = cells.map(cell => {
					let n = 0, h = 2 * pad;
					while (n < cell.length && h + cell[n].height <= END - this.y) h += cell[n++].height;
					return cell.splice(0, n);
				});
				if (!fragment.some(c => c.length)) throw new Error(LIMIT);
				draw(fragment, i);
				if (cells.some(c => c.length)) newTablePage();
			}
		}
		if (!started) { this.ensure(headerH); draw(header, 0); }
		this.y += 9;
	}
	private async blocks(nodes: Node[], indent = 0) {
		for (const node of nodes) {
			await this.checkpoint();
			const children = node.children ?? [];
			switch (node.type) {
				case "heading": {
					const depth = node.depth ?? 1;
					this.y += 4;
					this.paragraph(children, indent, { face: "bold", color: depth === 1 ? DARK : ACCENT, size: [15, 13, 11.5][depth - 1] ?? 10 }, false, true);
					break;
				}
				case "paragraph": {
					const first = children[0];
					const display = children.length === 1 && first.type === "inlineMath"
						&& this.markdown.startsWith("$$", first.position?.start.offset);
					this.paragraph(children, indent, BODY, display);
					break;
				}
				case "math": this.paragraph([node], indent, BODY, true); break;
				case "code":
					if (node.lang === "math") this.paragraph([{ type: "math", value: node.value }], indent, BODY, true);
					else this.code(node.value ?? "", indent);
					break;
				case "table": await this.table(children, indent); break;
				case "blockquote": await this.blocks(children, indent + 14); break;
				case "list": {
					let ordinal = node.start ?? 1;
					for (const item of children) {
						const marker = item.checked != null ? (item.checked ? "[x]" : "[ ]") : node.ordered ? (ordinal++) + "." : "•";
						const [first, ...rest] = item.children ?? [];
						const prefix = { type: "text", value: marker + " " };
						if (first?.type === "paragraph") this.paragraph([prefix, ...(first.children ?? [])], indent + 8, BODY);
						else { this.paragraph([prefix], indent + 8, BODY); if (first) rest.unshift(first); }
						await this.blocks(rest, indent + 16);
					}
					break;
				}
				case "thematicBreak":
					this.ensure(8);
					this.doc.rect(MARGIN + indent, this.y + 2, WIDTH - indent, 0.6).fill("#c2d5d8");
					this.y += 8;
					break;
				case "footnoteDefinition":
					this.paragraph([{ type: "text", value: "[" + node.label + "]" }], indent, BODY);
					await this.blocks(children, indent + 12);
					break;
				case "definition": break; // Link labels render above. Never embed a URI or attachment.
				default: this.paragraph([node], indent, BODY);
			}
		}
	}
	async draw(title: string, tree: Node) {
		this.pageBreak();
		this.paragraph([{ type: "text", value: title }], 0, { face: "bold", size: 17, color: DARK }, false, true);
		await this.blocks(tree.children ?? []);
	}
}

let rendering = false;
export async function cheatSheetPdf(markdown: string, title: string, signal: AbortSignal): Promise<Buffer> {
	signal.throwIfAborted();
	if (rendering) throw new Error("Another PDF export is running. Please try again in a moment.");
	if (Buffer.byteLength(markdown) > 96 * 1024 || title.length > 512) throw new Error(LIMIT);
	rendering = true;
	try {
		const tree = fromMarkdown(markdown, {
			extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
		}) as Node;
		checkTree(tree);
		const doc = new PDFDocument({
			size: "A4", margin: 0, autoFirstPage: false, font: "",
			info: { Title: title + " - cheat sheet", Creator: "LearnHarness" },
		});
		const chunks: Buffer[] = [];
		let size = 0;
		const collect = (chunk: Buffer) => {
			size += chunk.length;
			if (size <= 16 * 1024 * 1024) chunks.push(chunk);
		};
		doc.on("data", collect);
		let finish!: () => void, streamError: Error | undefined;
		const ended = new Promise<void>(resolve => { finish = resolve; });
		// Record errors immediately while drawing may yield. This promise
		// cannot reject unobserved, nor can a failed draw continue in parallel.
		const fail = (error: Error) => { streamError = error; finish(); };
		doc.on("error", fail);
		doc.on("end", finish);
		try {
			await new Layout(doc, markdown, signal).draw(title, tree);
			if (streamError) throw streamError;
			signal.throwIfAborted();
			doc.end();
			await ended;
			if (streamError) throw streamError;
			signal.throwIfAborted();
			if (size > 16 * 1024 * 1024) throw new Error(LIMIT);
			return Buffer.concat(chunks);
		} finally {
			doc.pause();
			doc.off("data", collect);
			doc.off("end", finish);
			doc.off("error", fail);
		}
	} finally { rendering = false; }
}
