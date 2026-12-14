import type { RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

type Marker = { key: string; top: number };
type Parsed = { key: string; offset: number };
export type Landmark = { before?: string; after?: string; progress: number };
const options = { extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()] };
const textLimit = 200_000;
const markerLimit = 350;
const normalize = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();

function identity(type: string, value: string) {
	const label = normalize(value);
	// Inexact matches are worse than using document progress.
	return label && label.length <= 384 ? type + ":" + label : "";
}

function sourceKey(node: RootContent) {
	if (node.type === "heading") return identity("H" + node.depth, toString(node, { includeImageAlt: false }));
	if (node.type === "paragraph") return identity("P", toString(node, { includeImageAlt: false }));
	if (node.type === "code") return identity("PRE", node.value.split("\n", 1)[0] ?? "");
	if (node.type === "table") {
		const head = node.children[0]?.children.map(cell => toString(cell, { includeImageAlt: false })).join("\u001F");
		return identity("TABLE", head ?? "");
	}
	return "";
}

export function parseLandmarks(text: string): Parsed[] {
	if (!text || text.length > textLimit) return [];
	try {
		const out: Parsed[] = [];
		for (const node of fromMarkdown(text, options).children) {
			const key = sourceKey(node);
			const offset = node.position?.start.offset;
			if (key && offset !== undefined) out.push({ key, offset });
			if (out.length > markerLimit) return [];
		}
		return out;
	} catch { return []; }
}

function previewKey(el: Element) {
	if (el.closest("blockquote,li") || el.closest(".katex")) return "";
	if (el.tagName === "PRE") {
		return identity("PRE", (el.querySelector("code")?.textContent ?? el.textContent ?? "").split("\n", 1)[0] ?? "");
	}
	if (el.tagName === "TABLE") {
		const cells = el.querySelectorAll("thead tr:first-child > th");
		return identity("TABLE", Array.from(cells, cell => cell.textContent ?? "").join("\u001F"));
	}
	if (el.querySelector("img,.katex")) return ""; // presentation-only text/fragments do not map reliably
	return identity(el.tagName, el.textContent ?? "");
}

function indexed<T extends { key: string }>(source: readonly T[], counts: ReadonlyMap<string, number>) {
	const seen = new Map<string, number>();
	return source.flatMap(item => {
		const index = (seen.get(item.key) ?? 0) + 1;
		seen.set(item.key, index);
		return counts.has(item.key) ? [{ ...item, key: item.key + "\u0000" + index }] : [];
	});
}
function count(source: readonly { key: string }[]) {
	const counts = new Map<string, number>();
	for (const { key } of source) counts.set(key, (counts.get(key) ?? 0) + 1);
	return counts;
}

function sourceMirror<T>(editor: HTMLTextAreaElement, fn: (topAt: (offset: number) => number) => T): T | undefined {
	// CSS Text uses the same wrapping/shaping as the textarea. A single text
	// node avoids introducing wrap boundaries between tokens. No mutations outside the plugin.
	const text = editor.value;
	if (!editor.clientWidth || text.length > textLimit || typeof getComputedStyle !== "function") return;
	try {
		const doc = editor.ownerDocument;
		const mirror = doc.createElement("div");
		mirror.setAttribute("aria-hidden", "true");
		// Copy only text metric properties, not external styles/layout.
		const style = getComputedStyle(editor);
		for (const prop of ["font", "letter-spacing", "tab-size", "direction", "text-align",
			"padding-top", "padding-right", "padding-bottom", "padding-left", "overflow-wrap", "word-break"]) {
			mirror.style.setProperty(prop, style.getPropertyValue(prop));
		}
		Object.assign(mirror.style, {
			position: "fixed", left: "-20000px", top: "0", width: editor.clientWidth + "px",
			height: "auto", visibility: "hidden", pointerEvents: "none", boxSizing: "border-box",
			whiteSpace: "pre-wrap", border: "none", margin: "0",
		});
		const node = doc.createTextNode(text + "\u200B");
		mirror.append(node);
		editor.parentElement?.append(mirror);
		try {
			const range = doc.createRange();
			const origin = mirror.getBoundingClientRect().top + parseFloat(style.paddingTop || "0");
			return fn(offset => {
				range.setStart(node, Math.max(0, Math.min(offset, text.length)));
				range.collapse(true);
				return range.getBoundingClientRect().top - origin;
			});
		} finally { mirror.remove(); }
	} catch { return undefined; }
}

export function createLandmarks(preview: HTMLElement, body: HTMLElement, editor: HTMLTextAreaElement) {
	let value = "";
	let source: Parsed[] = [];
	// Cache parsing only; visual offsets may change as text wraps or renders.
	function parsed(text: string) {
		const lf = text.replace(/\r\n?/g, "\n");
		if (lf !== value) { value = lf; source = parseLandmarks(lf); }
		return source;
	}
	function markers(view: HTMLElement, text: string): Marker[] {
		const positions = parsed(text);
		if (!positions.length) return [];
		if (view === editor) {
			return sourceMirror(editor, topAt => indexed(positions, count(positions)).map(p => ({
				key: p.key, top: topAt(p.offset),
			}))) ?? [];
		}
		// Only inspect the Markdown surface created by this plugin. Identical
		// repeated labels map by occurrence only when both sides agree on count.
		const top = preview.getBoundingClientRect().top - preview.scrollTop;
		const parsedCounts = count(positions);
		const observed: Marker[] = [];
		for (const el of body.querySelectorAll("h1,h2,h3,h4,h5,h6,p,pre,table")) {
			const key = previewKey(el);
			if (key && parsedCounts.has(key)) observed.push({ key, top: el.getBoundingClientRect().top - top });
			if (observed.length > markerLimit) return [];
		}
		const agreed = count(observed);
		for (const [key, total] of agreed) if (total !== parsedCounts.get(key)) agreed.delete(key);
		return indexed(observed, agreed);
	}
	return {
		capture(view: HTMLElement, text: string, top: number, span: number): Landmark | undefined {
			const candidates = markers(view, text).filter(marker => Number.isFinite(marker.top));
			if (!candidates.length || !span) return;
			// A heading aligned with the viewport top may be a fractional pixel
			// away after host transforms. Snap only within an inconspicuous 1px.
			const after = candidates.findIndex(marker => marker.top > top + 1);
			const previous = after < 0 ? candidates.at(-1) : candidates[after - 1];
			const next = after < 0 ? undefined : candidates[after];
			const begin = previous?.top ?? 0;
			const end = next?.top ?? span;
			if (end < begin || top < begin - 1) return;
			return { before: previous?.key, after: next?.key, progress: end === begin ? 0 : Math.max(0, Math.min(1, (top - begin) / (end - begin))) };
		},
		resolve(view: HTMLElement, text: string, anchor: Landmark, span: number): number | undefined {
			const candidates = markers(view, text);
			const before = anchor.before === undefined ? 0 : candidates.find(p => p.key === anchor.before)?.top;
			const after = anchor.after === undefined ? span : candidates.find(p => p.key === anchor.after)?.top;
			if (before !== undefined && after !== undefined && before <= after) return before + (after - before) * anchor.progress;
			// Keep an exact heading/paragraph when the adjacent block (e.g. TeX)
			// has no reliable identity. Otherwise fall back to document progress.
			if (before !== undefined && anchor.before !== undefined && anchor.progress <= 0.02) return before;
			return undefined;
		},
		placeCaret(top: number) {
			// Preserve the existing selection when it is still visible. If the
			// reader navigated elsewhere in Preview, type at that visual line,
			// not at a stale offset on a different screen.
			const offset = sourceMirror(editor, topAt => {
				const selectedTop = topAt(editor.selectionStart);
				const selectedBottom = topAt(editor.selectionEnd);
				if (selectedTop >= top - 1 && selectedBottom < top + editor.clientHeight - 20) return;
				let lo = 0, hi = editor.value.length;
				while (lo < hi) {
					const mid = (lo + hi) >>> 1;
					if (topAt(mid) < top - 1) lo = mid + 1;
					else hi = mid;
				}
				// Don't split a Unicode code point at a UTF-16 surrogate pair.
				const unit = editor.value.charCodeAt(lo);
				return lo > 0 && unit >= 0xDC00 && unit <= 0xDFFF ? lo - 1 : lo;
			});
			if (offset !== undefined) editor.setSelectionRange(offset, offset);
			editor.scrollTop = top;
		},
	};
}

export function replaceEditorText(editor: HTMLTextAreaElement, value: string) {
	const next = value.replace(/\r\n?/g, "\n");
	const old = editor.value;
	if (next === old) return;
	const focused = editor.ownerDocument.activeElement === editor;
	if (!focused) { editor.value = next; return; }
	// Preserve the user's selection when a genuinely different external
	// snapshot arrives. Autosave acknowledgements never rewrite equal text.
	let start = 0, oldEnd = old.length, newEnd = next.length;
	while (start < oldEnd && start < newEnd && old.charCodeAt(start) === next.charCodeAt(start)) start++;
	while (oldEnd > start && newEnd > start && old.charCodeAt(oldEnd - 1) === next.charCodeAt(newEnd - 1)) { oldEnd--; newEnd--; }
	const map = (offset: number) => offset <= start ? offset : offset >= oldEnd ? offset + newEnd - oldEnd : Math.min(newEnd, offset);
	const from = editor.selectionStart, to = editor.selectionEnd, direction = editor.selectionDirection ?? "none";
	const top = editor.scrollTop;
	editor.value = next;
	editor.setSelectionRange(map(from), map(to), direction);
	editor.scrollTop = top;
}
