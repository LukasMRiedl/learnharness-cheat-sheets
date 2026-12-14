import { createLandmarks, type Landmark } from "./editor-landmark.js";

// The public Markdown widget has no source offsets. Use safe matches within
// the plugin's Markdown first; otherwise map the available reading progress.
type Place = { top: number; span: number };
function place(view: HTMLElement): Place {
	const span = Math.max(0, view.scrollHeight - view.clientHeight);
	return { top: Math.max(0, Math.min(view.scrollTop, span)), span };
}

export function readingPosition(preview: HTMLElement, body: HTMLElement, editor: HTMLTextAreaElement) {
	const landmarks = createLandmarks(preview, body, editor);
	// Keep both ends of a switch: a short or rounded destination can lose the
	// original pixel offset, so reversing an unchanged switch restores it exactly.
	let last: { target: HTMLElement; from: Place; landed: Place; anchor?: Landmark } | undefined;
	let pending: {
		target: HTMLElement; from: Place; goal: Place; anchor?: Landmark; exact: boolean;
		paint?: { height: number; until: number };
	} | undefined;

	function capture(source: HTMLElement, text: string) {
		// An intermediate view that never painted has no position of its own.
		const awaiting = pending?.target === source && !pending.paint;
		const from = awaiting && pending ? pending.from : place(source);
		const exact = awaiting || (last?.target === source && last.landed.span === from.span && last.landed.top === from.top);
		const goal = exact && last ? last.from : from;
		// Scroll-to-top and scroll-to-bottom are explicit destinations, not
		// points in the middle of the first/last visible block.
		const anchor = exact ? last?.anchor ?? pending?.anchor
			: from.top > 2 && from.top < from.span - 2 ? landmarks.capture(source, text, from.top, from.span) : undefined;
		pending = { target: source === editor ? preview : editor, from, goal, anchor, exact };
		last = undefined;
	}

	function apply(target: HTMLElement, text: string, repainted = false) {
		if (!pending || pending.target !== target) return;
		const { from, goal, anchor, exact, paint } = pending;
		const height = target === preview ? body.offsetHeight : 0;
		const current = place(target);
		if (paint) {
			// A stale preview may be visible briefly before mountMarkdown paints.
			// Correct only that layout, not later saves, reads or user scrolling.
			// Layout changes can also move scrollTop through browser scroll anchoring.
			// With unchanged content geometry a different offset is user intent.
			if (performance.now() > paint.until || !last
				|| (height === paint.height && Math.abs(current.top - last.landed.top) > 1)) {
				pending = undefined;
				return;
			}
			if (paint.height === height && !repainted) return;
		}
		if (target === preview && !height) return;
		const fractional = current.span === goal.span ? goal.top : goal.span ? goal.top / goal.span * current.span : 0;
		const semantic = anchor && (!exact || current.span !== goal.span)
			? landmarks.resolve(target, text, anchor, current.span) : undefined;
		target.scrollTop = semantic ?? fractional;
		if (target === editor) landmarks.placeCaret(target.scrollTop);
		last = { target, from, landed: place(target), anchor };
		if (target === editor) pending = undefined;
		else pending.paint = { height, until: paint?.until ?? performance.now() + 800 };
	}

	return {
		capture, apply,
		cancel() { pending = undefined; },
		reset() { pending = last = undefined; },
	};
}
