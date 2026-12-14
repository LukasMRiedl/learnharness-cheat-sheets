// MathJax's isolated lite adaptor contains generated geometry only. Do not
// serialize or parse markup, pass user SVG to PDFKit, or enable autoload.
import { converter, dom, type LiteElement } from "./pdf-math-engine.js";

type Pen = PDFKit.PDFDocument;
type Transform = { x: number; y: number; sx: number; sy: number };
type Shape = { transform: Transform; path: string } | { transform: Transform; rect: [number, number, number, number] };
export type Formula = {
	width: number; above: number; below: number;
	paint(doc: Pen, x: number, baseline: number, color: string): void;
};

function invalid(): never { throw new Error("Unsupported formula."); }
function coordinate(text: string | number) {
	const n = Number(text);
	if (!Number.isFinite(n) || Math.abs(n) > 160000) invalid();
	return n;
}

// The generated glyphs use only nested translation and scale. Flatten them
// before emitting any PDF operations. Reject, rather than approximate, other
// transforms, links, fallback browser text, active nodes and external resources.
function transformed(parent: Transform, list: string): Transform {
	let { x, y, sx, sy } = parent;
	let rest = list.trim();
	while (rest) {
		const match = /^(translate|scale)\(([-.\d]+)(?:[, ]+([-.\d]+))?\)/.exec(rest);
		if (!match) invalid();
		const a = coordinate(match[2]), b = match[3] === undefined ? undefined : coordinate(match[3]);
		if (match[1] === "translate") { x += sx * a; y += sy * (b ?? 0); }
		else { sx *= a; sy *= b ?? a; }
		if (Math.abs(sx) > 100 || Math.abs(sy) > 100 || sx === 0 || sy === 0) invalid();
		rest = rest.slice(match[0].length).trimStart();
	}
	return { x: coordinate(x), y: coordinate(y), sx, sy };
}

export function formulaRenderer() {
	const typeset = converter();
	let count = 0, chars = 0, nodes = 0, pathBytes = 0;

	function convert(tex: string, display: boolean, size: number, available: number): Formula {
		// Avoid overrides, custom definitions and unbounded dimensions before
		// TeX layout. The parser sees only the base and ams command sets.
		if (!tex.trim() || /\\(?:require|autoload|href|url|includegraphics|html\w*|cssId|class|style|def|let|newcommand|renewcommand|DeclareMathOperator|label|ref|eqref|tag|rule|space|hskip|kern|mkern|raise|lower|moveleft|moveright|lap|smash|phantom|llap|rlap|clap|vphantom|hphantom)\b/.test(tex)
			|| /\d{3,}\s*(?:em|ex|mu|pt|px|mm|cm|in)\b/.test(tex)) invalid();
		const root = typeset(tex, display);
		const svgs = dom.tags(root, "svg");
		if (svgs.length !== 1) invalid();
		const svg = svgs[0];
		const box = String(dom.getAttribute(svg, "viewBox")).trim().split(/\s+/).map(coordinate);
		const [left, top, width, height] = box;
		if (box.length !== 4 || !(width > 0) || !(height > 0)) invalid();
		const scale = Math.min(size / 1000, (available - 2) / width, 220 / height);
		if (scale < 0.0075) invalid();

		const shapes: Shape[] = [];
		function visit(node: LiteElement, base: Transform, depth = 0) {
			if (++nodes > 26000 || depth > 64 || dom.getAttribute(node, "data-mml-node") === "merror") invalid();
			const transform = transformed(base, String(dom.getAttribute(node, "transform") ?? ""));
			switch (dom.kind(node)) {
				case "g":
					for (const child of dom.childNodes(node)) visit(child as LiteElement, transform, depth + 1);
					break;
				case "path": {
					const path = String(dom.getAttribute(node, "d"));
					if ((pathBytes += path.length) > 6_000_000 || !/^M[MLCQZ0-9., \-]+$/.test(path)) invalid();
					shapes.push({ path, transform });
					break;
				}
				case "rect": {
					const read = (key: string) => coordinate(dom.getAttribute(node, key) ?? 0);
					shapes.push({ rect: [read("x"), read("y"), read("width"), read("height")], transform });
					break;
				}
				default: invalid();
			}
		}
		for (const child of dom.childNodes(svg)) visit(child as LiteElement, { x: 0, y: 0, sx: 1, sy: 1 });
		if (!shapes.length) invalid();
		return {
			width: width * scale + 2, above: Math.max(0, -top * scale), below: Math.max(0, (height + top) * scale),
			paint(doc, x, baseline, color) {
				doc.markContent("Span", { actual: tex }).save().fillColor(color);
				for (const shape of shapes) {
					const t = shape.transform;
					doc.save().translate(x + 1 + (t.x - left) * scale, baseline + t.y * scale).scale(t.sx * scale, t.sy * scale);
					if ("path" in shape) doc.path(shape.path);
					else doc.rect(...shape.rect);
					doc.fill().restore();
				}
				doc.restore().endMarkedContent();
			},
		};
	}
	return (tex: string, display: boolean, size: number, available: number) => {
		if (++count > 300 || tex.length > 1024 || (chars += tex.length) > 24576)
			throw new Error("Too many or overly complex formulas for PDF. Export Markdown instead.");
		try { return convert(tex, display, size, available); }
		catch { throw new Error("Formula " + count + " is unsupported or too wide for PDF. Check its TeX or export Markdown."); }
	};
}
