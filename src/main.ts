import type { PluginFrontendContext, PluginSelection, PluginSessionViewContext } from "learnharness-plugin-api";
import { UNSUPPORTED } from "./compatibility.js";
import { readingPosition } from "./reading-position.js";
import { replaceEditorText } from "./editor-landmark.js";
import { selectionReceipt } from "./selection-receipt.js";
import { fits, isSnapshot, previewAppend, type Recovery, type SheetSnapshot } from "./shared.js";

const SESSIONS = ["teaching", "practice"] as const;
const CONFLICT = "The sheet changed elsewhere. Download your draft or use the saved version.";
const RECOVERED = "Recovered an unsaved draft. Retry save or download a copy.";
const TOO_LARGE = "The draft exceeds 2 MiB. Shorten it before saving.";
const PLUS = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14m-7-7h14"/></svg>';

function lineIcon(path: string) {
	return '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
}
const pencil = lineIcon("M14 5l5 5M3 21l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L4 16z");
const eye = lineIcon("M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0");
const magnifier = lineIcon("M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6");
const more = lineIcon("M4 12h.2M12 12h.2M20 12h.2").replace('stroke-width="1.8"', 'stroke-width="3.3"');
const tool = { variant: "ghost", size: "icon-sm", iconOnly: true } as const;

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof Error ? error.message : fallback;
}

class Sheet {
	saved: SheetSnapshot | null = null;
	draft: string | undefined;
	error = "";
	conflict = false;
	saving = false;
	readonly listeners = new Set<() => void>();
	private tail: Promise<unknown> = Promise.resolve();
	private pending = 0;
	private autoQueued = false;
	private recovery: Recovery | undefined;
	private uncertain: Recovery | undefined;
	private base: string | undefined;
	private adding = 0;
	discarding = false;

	constructor(
		private readonly ctx: PluginFrontendContext,
		private readonly sessionId: string,
		private readonly release: () => void,
		private readonly updateGuard: () => void,
	) {}

	get value() { return this.draft ?? this.saved?.markdown ?? ""; }
	get idle() { return !this.listeners.size && !this.pending && this.draft === undefined; }

	get recoveryProtected() {
		return this.draft !== undefined && this.draft === this.recovery?.markdown;
	}

	get unprotected() {
		return this.adding > 0 || this.saving || (this.draft !== undefined && this.draft !== this.recovery?.markdown);
	}

	private publish() {
		this.updateGuard();
		for (const listener of this.listeners) listener();
	}

	private queue<T>(operation: () => Promise<T>): Promise<T> {
		this.pending++;
		// Reads and mutations share one queue per session, including after a panel
		// unmounts. Failed requests cannot stall later operations.
		const result = this.tail.then(operation, operation);
		this.tail = result.finally(() => {
			this.pending--;
			if (this.idle) this.release();
		});
		void this.tail.catch(() => {});
		return result;
	}

	private async snapshot(operation: string, input: object = {}): Promise<SheetSnapshot> {
		this.ctx.signal.throwIfAborted();
		const result = await this.ctx.call(operation, { sessionId: this.sessionId, ...input });
		if (!isSnapshot(result)) throw new Error("The sheet operation could not be confirmed.");
		return result;
	}

	private restore(latest: SheetSnapshot) {
		this.saved = latest;
		this.recovery = latest.recovery;
		this.uncertain = undefined;
		this.draft = this.recovery?.markdown;
		this.base = this.recovery?.revision;
		this.conflict = this.base !== undefined && this.base !== latest.revision;
		this.error = this.conflict ? CONFLICT : this.recovery ? RECOVERED : "";
	}

	refresh() {
		return this.queue(async () => {
			try {
				const latest = await this.snapshot("read", { draftId: this.uncertain?.id ?? this.recovery?.id });
				if (this.draft === undefined || (latest.recovery && latest.recovery.id === this.uncertain?.id
					&& latest.recovery.markdown === this.draft && latest.recovery.revision === this.base)) this.restore(latest);
				else {
					this.saved = latest;
					if (this.matches(latest, this.draft) && !latest.recovery) this.restore(latest);
					else if (latest.revision !== this.base || (this.recovery && !latest.recovery)) {
						this.conflict = true;
						this.error = CONFLICT;
						this.recovery = latest.recovery?.id === this.recovery?.id ? latest.recovery : undefined;
					}
				}
			} catch (error) {
				this.error = errorMessage(error, "Could not open the cheat sheet.");
			}
			this.publish();
		});
	}

	change(value: string, autosave = true) {
		if (this.discarding || this.conflict) return;
		this.base ??= this.saved?.revision;
		this.draft = !this.saving && !this.recovery && value === this.saved?.markdown ? undefined : value;
		if (this.draft === undefined) this.base = undefined;
		this.error = fits(value) ? "" : TOO_LARGE;
		this.publish();
		// Start at the next microtask, not 800 ms later. Keep at most one
		// trailing write: intermediate keystrokes while saving are superseded.
		if (autosave && this.draft !== undefined && !this.error && !this.autoQueued) {
			this.autoQueued = true;
			void this.queue(async () => {
				if (!this.autoQueued) return;
				this.autoQueued = false;
				await this.commit();
			});
		}
	}

	discard() {
		if (this.saving || this.discarding || this.draft === undefined) return;
		this.autoQueued = false;
		this.discarding = true;
		this.publish();
		return this.queue(async () => {
			try {
				const latest = this.recovery
					? await this.snapshot("discard", { draftId: this.recovery.id })
					: await this.snapshot("read");
				this.restore(latest);
			} catch (error) {
				this.error = errorMessage(error, "Could not reload the saved sheet. Your draft is still here.");
			} finally {
				this.discarding = false;
				this.publish();
			}
		});
	}

	flush() {
		this.autoQueued = false;
		return this.queue(() => this.commit());
	}

	close() {
		// Merely visiting a durable recovered draft never grants permission to
		// make it the saved sheet. Real edits can still complete on close.
		if (this.draft === undefined || this.recoveryProtected) {
			if (this.idle) this.release();
			return;
		}
		return this.queue(async () => {
			// An earlier write in this queue may just have protected the draft.
			if (this.draft !== undefined && !this.recoveryProtected) await this.commit();
		});
	}

	private matches(latest: SheetSnapshot, pending: string) {
		return pending.trim() ? latest.saved && latest.markdown === pending : !latest.saved;
	}

	private async commit(): Promise<boolean> {
		const pending = this.draft;
		if (pending === undefined) return true;
		if (this.ctx.signal.aborted || this.discarding || !this.saved || !fits(pending)) return false;
		if (this.conflict && this.recovery?.markdown === pending) return false;
		const revision = this.base ?? this.saved.revision;
		// If both the first response and read-back were lost, a retry must
		// not create another copy of the exact same unresolved draft.
		const draftId = this.uncertain?.markdown === pending && this.uncertain.revision === revision
			? this.uncertain.id : crypto.randomUUID().replaceAll("-", "");
		this.uncertain = { id: draftId, markdown: pending, revision };
		const input = { markdown: pending, revision, draftId, replaces: this.recovery?.id };
		this.saving = true;
		this.error = "";
		this.publish();
		try {
			let result: SheetSnapshot;
			let reason = RECOVERED;
			try {
				result = await this.snapshot(this.conflict ? "recover" : "save", input);
			} catch (error) {
				reason = errorMessage(error, "The draft could not be saved.");
				this.error = reason;
				// A rejected call may already have committed. Read back once and
				// only request a non-overwriting recovery copy if still unconfirmed.
				try {
					result = await this.snapshot("read", { draftId });
					this.saved = result;
					if (!result.recovery && !this.matches(result, pending)) {
						if (result.revision !== revision) {
							this.conflict = true;
							this.error = CONFLICT;
							// Lock the editor before yielding: change() cannot admit
							// new input once we know the base revision is stale.
							this.publish();
						}
						result = await this.snapshot("recover", input);
					}
				} catch { return false; }
			}
			if (result.recovery) {
				const receipt = result.recovery;
				if (receipt.id !== draftId || receipt.revision !== revision || receipt.markdown !== pending) {
					this.error = "Could not verify the recovery copy. Download your draft before leaving.";
					return false;
				}
				this.saved = result;
				this.recovery = receipt;
				this.uncertain = undefined;
				this.conflict = this.conflict || result.revision !== revision;
				this.error = this.conflict ? CONFLICT : reason;
				return false;
			}
			if (!this.matches(result, pending)) {
				this.error = "Save not confirmed. Download your draft before leaving.";
				return false;
			}
			this.saved = result;
			this.recovery = undefined;
			this.uncertain = undefined;
			this.conflict = false;
			if (this.draft === pending) this.draft = undefined;
			this.base = this.draft === undefined ? undefined : result.revision;
			this.error = "";
			return true;
		} finally {
			this.saving = false;
			if (!this.conflict && this.draft !== undefined && !fits(this.draft)) this.error = TOO_LARGE;
			this.publish();
		}
	}

	async add(markdown: string, signal: AbortSignal) {
		this.adding++;
		this.updateGuard();
		try { return await this.append(markdown, signal); }
		finally { this.adding--; this.updateGuard(); }
	}

	private append(markdown: string, signal: AbortSignal): Promise<boolean> {
		if (!fits(markdown)) throw new Error("The selected text exceeds 2 MiB.");
		const snippet = markdown.trim();
		const hasLocalSheet = () => this.saved !== null && (this.listeners.size > 0 || this.draft !== undefined);
		const stage = () => {
			if (this.conflict) throw new Error(CONFLICT);
			if (this.discarding) throw new Error("Wait for the saved sheet to reload.");
			if (this.recoveryProtected) throw new Error("Resolve the recovered draft before adding text.");
			const next = previewAppend(this.value, markdown);
			if (!fits(next)) throw new Error("Adding this text would exceed 2 MiB.");
			this.change(next, false);
			return next.length - snippet.length - 1;
		};
		const checkSaved = (saved: boolean, start: number) => {
			if (!saved) throw new Error(this.error || "The addition could not be saved.");
			// Edits can coalesce before a queued save runs. A successful write of
			// unrelated text is not confirmation of this particular addition.
			return !!this.saved?.saved && !this.saved.recovery && this.saved.markdown.startsWith(snippet, start);
		};
		if (hasLocalSheet()) {
			const start = stage();
			return this.flush().then(saved => checkSaved(saved, start));
		}
		return this.queue(async () => {
			if (signal.aborted || this.ctx.signal.aborted) return false;
			// The panel may have opened or closed while this invocation was queued.
			if (hasLocalSheet()) {
				const start = stage();
				return checkSaved(await this.commit(), start);
			}
			const result = await this.snapshot("append", { markdown });
			if (!result.saved || result.recovery || !result.markdown.endsWith(snippet + "\n"))
				throw new Error("The addition could not be confirmed.");
			this.saved = result;
			this.publish();
			return true;
		});
	}

	exportDocument(format: "docx" | "pdf", signal: AbortSignal) {
		if (this.recoveryProtected) return Promise.resolve(undefined);
		this.autoQueued = false;
		return this.queue(async () => {
			if (signal.aborted || this.recoveryProtected || !await this.commit() || signal.aborted || !this.saved?.saved) return;
			this.ctx.signal.throwIfAborted();
			return this.ctx.call("export", { sessionId: this.sessionId, format, revision: this.saved.revision });
		});
	}
}

function saveBlob(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

function markdownName(title: string, suffix = " - cheat sheet.md") {
	const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Session";
	return base + suffix;
}

const MATCHES = "lh-cheat-sheet-matches";
const CURRENT = "lh-cheat-sheet-current";

function matchingRanges(root: HTMLElement, needle: string): Range[] {
	const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const matches: Range[] = [];
	let block: Element | null = root;
	let value = "";
	let parts: { node: Node; offset: number; length: number }[] = [];
	function scan() {
		let first = 0;
		let last = 0;
		for (const match of value.matchAll(pattern)) {
			const end = match.index + match[0].length;
			while (parts[first].offset + parts[first].length <= match.index) first++;
			last = Math.max(last, first);
			while (parts[last].offset + parts[last].length < end) last++;
			const range = document.createRange();
			range.setStart(parts[first].node, match.index - parts[first].offset);
			range.setEnd(parts[last].node, end - parts[last].offset);
			matches.push(range);
		}
		value = "";
		parts = [];
	}
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const owner = node.parentElement;
		const text = node.textContent;
		if (!text || !owner || owner.closest("button, script, style, [hidden], [aria-hidden=true]")) continue;
		const next = owner.closest("p, li, pre, th, td, blockquote, h1, h2, h3, h4, h5, h6") ?? root;
		if (next !== block) { scan(); block = next; }
		parts.push({ node, offset: value.length, length: text.length });
		value += text;
	}
	scan();
	return matches;
}

// The host can keep a collapsed panel laid out at its full size but clipped.
// Observe only our own surface: an inactive tab and a collapsed pane both stop
// intersecting, unlike switching between Edit, Find and the reading view.
function trackSheetScroll(ctx: PluginFrontendContext, root: HTMLElement, preview: HTMLElement,
	body: HTMLElement, editor: HTMLTextAreaElement, jump: HTMLElement, signal: AbortSignal) {
	let ready = false;
	let displayed = "";
	let visible = typeof IntersectionObserver === "undefined";
	let entering = true;
	let initialEnd: { target: HTMLElement; span: number; top: number } | undefined;
	const active = () => !editor.hidden ? editor : !preview.hidden ? preview : null;
	const position = readingPosition(preview, body, editor);
	const takeControl = () => { entering = false; initialEnd = undefined; position.cancel(); };
	function beforeSwitch() {
		initialEnd = undefined;
		const source = active();
		if (entering) return;
		if (visible && ready && source?.clientHeight) position.capture(source, displayed);
		else position.reset();
	}

	function refresh(repainted = false) {
		if (signal.aborted) return;
		const target = active();
		if (!visible || !ready || !target || !target.clientHeight) {
			if (visible && ready && !target) entering = false; // opened on an empty note
			jump.hidden = true;
			return;
		}
		// mountMarkdown renders asynchronously. An empty portal has no layout
		// yet; the body observer will notify us when its content arrives.
		const span = Math.max(0, target.scrollHeight - target.clientHeight);
		if (entering && (target === editor || body.offsetHeight > 0)) {
			entering = false;
			target.scrollTop = span;
			if (span > 0) initialEnd = { target, span, top: target.scrollTop };
		} else if (initialEnd?.target === target && span !== initialEnd.span) {
			// Fonts and rendered formulas can change height after the first
			// Markdown paint. Keep the opening anchor for the same note only
			// until the reader moves or the note/view itself changes.
			target.scrollTop = span;
			initialEnd = { target, span, top: target.scrollTop };
		} else if (!entering) position.apply(target, displayed, repainted);
		const remaining = target.scrollHeight - target.clientHeight - target.scrollTop;
		jump.hidden = entering || remaining <= 16;
	}

	const visibility = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
		for (const entry of entries) {
			visible = entry.isIntersecting && entry.intersectionRatio >= 0.01;
			if (!visible) { entering = true; initialEnd = undefined; position.reset(); }
		}
		refresh();
	}, { threshold: 0.01 });
	visibility?.observe(root);
	const layout = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => refresh());
	for (const item of [body, preview, editor]) layout?.observe(item);
	for (const target of [preview, editor]) {
		target.addEventListener("scroll", () => {
			if (initialEnd?.target === target && target.scrollHeight - target.clientHeight === initialEnd.span
				&& Math.abs(target.scrollTop - initialEnd.top) > 1) initialEnd = undefined;
			refresh();
		}, { signal, passive: true });
	}
	for (const event of ["pointerdown", "wheel", "keydown", "input"]) {
		root.addEventListener(event, takeControl, { signal, passive: true });
	}
	ctx.ui.mountButton(jump, {
		variant: "outline", size: "icon", iconOnly: true, icon: lineIcon("M12 5v14m-7-7 7 7 7-7"),
		label: "Scroll to bottom of cheat sheet", title: "Scroll to bottom of cheat sheet",
		onClick() {
			const target = active();
			if (!target || signal.aborted || jump.hidden) return;
			takeControl();
			target.focus({ preventScroll: true });
			if (target === editor) editor.setSelectionRange(editor.value.length, editor.value.length);
			target.scrollTop = target.scrollHeight;
			refresh();
		},
	}, { signal });
	return {
		update(loaded: boolean, value: string) {
			if (value !== displayed) { displayed = value; initialEnd = undefined; position.reset(); }
			ready = loaded;
			refresh();
		},
		takeControl, beforeSwitch, repainted: () => refresh(true),
		dispose() { visibility?.disconnect(); layout?.disconnect(); },
	};
}

function section(ctx: PluginFrontendContext, view: PluginSessionViewContext, sheet: Sheet, container: HTMLElement, signal: AbortSignal) {
	const root = document.createElement("section");
	root.className = "lh-session-cheat-sheets";
	const content = document.createElement("div");
	content.className = "sheet-pane";
	const controls = document.createElement("div");
	controls.className = "lh-session-cheat-sheets-actions";
	controls.setAttribute("role", "group");
	controls.setAttribute("aria-label", "Cheat sheet actions");
	const status = document.createElement("output");
	status.className = "sheet-status";
	status.setAttribute("aria-live", "polite");
	status.setAttribute("aria-atomic", "true");
	const recovery = document.createElement("div");
	recovery.className = "sheet-tools";
	const finder = document.createElement("div");
	finder.className = "sheet-tools sheet-finder";
	finder.setAttribute("role", "search");
	finder.setAttribute("aria-label", "Find in cheat sheet");
	finder.hidden = true;
	const search = document.createElement("input");
	search.type = "text";
	search.inputMode = "search";
	search.spellcheck = false;
	search.placeholder = "Find in cheat sheet";
	search.setAttribute("aria-label", "Find in cheat sheet");
	const count = document.createElement("span");
	count.setAttribute("aria-live", "polite");
	finder.append(search, count);
	const preview = document.createElement("div");
	preview.className = "sheet-preview";
	preview.tabIndex = 0;
	preview.setAttribute("role", "region");
	preview.setAttribute("aria-label", "Cheat sheet preview");
	const body = document.createElement("div");
	body.className = "sheet-content";
	preview.append(body);
	const viewport = document.createElement("div");
	viewport.className = "sheet-viewport";
	const jump = document.createElement("div");
	jump.className = "sheet-jump";
	jump.hidden = true;
	const editor = document.createElement("textarea");
	editor.spellcheck = false;
	editor.setAttribute("aria-label", "Edit Markdown");
	const empty = document.createElement("p");
	empty.className = "sheet-empty";
	empty.textContent = "This sheet is empty. Add a tutor answer with +, select a passage and choose Add to cheat sheet, or use Edit to write notes.";
	viewport.append(controls, empty, preview, editor, jump);
	content.append(status, recovery, viewport);
	root.append(content);
	container.append(root);

	let opening = true;
	let editing = sheet.draft !== undefined;
	let composing = false;
	let restoreAfterFind = false;
	let rendered: string | undefined;
	let exportError = "";
	let confirmDiscard: string | undefined;
	let matches: Range[] = [];
	let index = -1;
	let all: Highlight | undefined;
	let current: Highlight | undefined;

	function clearHighlights() {
		if (typeof CSS === "undefined" || !CSS.highlights) return;
		if (CSS.highlights.get(MATCHES) === all) CSS.highlights.delete(MATCHES);
		if (CSS.highlights.get(CURRENT) === current) CSS.highlights.delete(CURRENT);
	}
	function selectMatch(scroll: boolean) {
		const match = matches[index];
		count.textContent = match ? String(index + 1) + "/" + matches.length : search.value.trim() ? "0/0" : "";
		count.title = match ? "Match " + String(index + 1) + " of " + matches.length : search.value.trim() ? "No matches" : "";
		count.setAttribute("aria-label", count.title);
		previous.update({ disabled: !match });
		next.update({ disabled: !match });
		if (!match) return;
		if (typeof CSS !== "undefined" && CSS.highlights) {
			current = new Highlight(match);
			current.priority = 1;
			CSS.highlights.set(CURRENT, current);
		}
		if (scroll) {
			const range = match.getBoundingClientRect();
			const viewport = preview.getBoundingClientRect();
			const searchBox = finder.getBoundingClientRect();
			const obstructed = range.left < searchBox.right && range.right > searchBox.left;
			const visibleTop = obstructed ? Math.max(viewport.top, searchBox.bottom + 5) : viewport.top;
			if (range.top < visibleTop || range.bottom > viewport.bottom) {
				preview.scrollBy({ top: range.top - visibleTop - (viewport.bottom - visibleTop - range.height) / 2 });
			}
		}
	}
	function find(scroll = false) {
		clearHighlights();
		const needle = search.value.trim();
		matches = !finder.hidden && !preview.hidden && needle ? matchingRanges(preview, needle) : [];
		index = matches.length > 0 ? 0 : -1;
		if (matches.length && typeof CSS !== "undefined" && CSS.highlights) {
			all = new Highlight();
			for (const match of matches) all.add(match);
			CSS.highlights.set(MATCHES, all);
		}
		selectMatch(scroll);
	}
	function move(direction: number) {
		if (!matches.length) return;
		index = (index + direction + matches.length) % matches.length;
		selectMatch(true);
	}

	// Keep native button activation inside this plugin; the chat also has an
	// Enter shortcut. Do not prevent the button's own keyboard click.
	controls.addEventListener("keydown", event => {
		if (event.target instanceof HTMLButtonElement && (event.key === "Enter" || event.key === " ")) {
			event.stopPropagation();
		}
	}, { signal });
	const markdown = ctx.ui.mountMarkdown(body, { text: "" }, { signal });
	const scroll = trackSheetScroll(ctx, root, preview, body, editor, jump, signal);
	const findSlot = document.createElement("div");
	findSlot.className = "sheet-find-slot";
	const findAnchor = document.createElement("span");
	findAnchor.className = "sheet-find-toggle";
	const editAnchor = document.createElement("span");
	findSlot.append(finder, findAnchor);
	controls.append(findSlot, editAnchor);
	const edit = ctx.ui.mountButton(editAnchor, { ...tool, label: "Edit", title: "Edit", icon: pencil, onClick() {
		scroll.beforeSwitch();
		editing = !editing;
		if (editing) { finder.hidden = true; find(); }
		render();
		if (editing) editor.focus({ preventScroll: true });
		else if (!preview.hidden) preview.focus({ preventScroll: true });
	} }, { signal });
	function showFind(show: boolean) {
		scroll.takeControl();
		if (show) { restoreAfterFind = editing; editing = false; }
		else editing = restoreAfterFind;
		finder.hidden = !show;
		render(); find();
		if (show) { search.focus({ preventScroll: true }); if (search.value) search.select(); }
		else if (editing) editor.focus({ preventScroll: true });
		else controls.querySelector<HTMLButtonElement>('button[title="Find"]')?.focus();
	}
	const toggleFind = ctx.ui.mountButton(findAnchor, { ...tool, label: "Find", title: "Find", icon: magnifier, onClick() {
		showFind(finder.hidden);
	} }, { signal });
	async function exportDocument(format: "docx" | "pdf") {
		exportError = "";
		render();
		try {
			const result = await sheet.exportDocument(format, signal);
			if (signal.aborted || result === undefined) return;
			if (!result || typeof result !== "object") throw new Error("Export could not be confirmed.");
			const data = result as Record<string, unknown>;
			if (typeof data.name !== "string" || typeof data.base64 !== "string") throw new Error("Export could not be confirmed.");
			const decoded = Uint8Array.from(atob(data.base64), char => char.charCodeAt(0));
			const type = format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
			saveBlob(new Blob([decoded.buffer], { type }), data.name);
		} catch (error) {
			if (signal.aborted) return;
			exportError = errorMessage(error, "Export failed.");
			render();
		}
	}
	const exportAnchor = document.createElement("span");
	controls.append(exportAnchor);
	const exportButton = ctx.ui.mountButton(exportAnchor, { ...tool, label: "More", title: "More", icon: more, onClick() {
		const disabled = opening || !sheet.saved || sheet.conflict || sheet.recoveryProtected || !fits(sheet.value);
		ctx.ui.openMenu(exportAnchor.querySelector("button") ?? exportAnchor, {
			label: "Cheat sheet actions",
			items: [
				{ key: "md", label: "Export Markdown (.md)", onSelect() {
					saveBlob(new Blob([sheet.value], { type: "text/markdown;charset=utf-8" }), markdownName(view.title));
				} },
				{ key: "docx", label: "Export Word (.docx)", disabled, onSelect: () => exportDocument("docx") },
				{ key: "pdf", label: "Export PDF (.pdf)", disabled, onSelect: () => exportDocument("pdf") },
			],
		}, { signal });
	} }, { signal });
	const previous = ctx.ui.mountButton(finder, { variant: "ghost", size: "icon-xs", iconOnly: true, icon: lineIcon("M6 15l6-6 6 6"), label: "Previous", title: "Previous match", disabled: true, onClick: () => move(-1) }, { signal });
	const next = ctx.ui.mountButton(finder, { variant: "ghost", size: "icon-xs", iconOnly: true, icon: lineIcon("M6 9l6 6 6-6"), label: "Next", title: "Next match", disabled: true, onClick: () => move(1) }, { signal });
	const retryAnchor = document.createElement("span");
	const cancelAnchor = document.createElement("span");
	recovery.append(retryAnchor);
	const retry = ctx.ui.mountButton(retryAnchor, { size: "xs", variant: "outline", label: "Retry save", async onClick() {
		exportError = "";
		if (sheet.saved) await sheet.flush();
		else await open();
	} }, { signal });
	const download = ctx.ui.mountButton(recovery, { size: "xs", variant: "outline", label: "Download draft", onClick() {
		if (sheet.draft === undefined) return;
		saveBlob(new Blob([sheet.draft], { type: "text/markdown;charset=utf-8" }), markdownName(view.title, " - draft.md"));
	} }, { signal });
	const discard = ctx.ui.mountButton(recovery, { size: "xs", variant: "outline", label: "Discard draft", async onClick() {
		if (sheet.draft === undefined) return;
		exportError = "";
		if (confirmDiscard !== sheet.draft) {
			confirmDiscard = sheet.draft;
			render();
			return;
		}
		confirmDiscard = undefined;
		await sheet.discard();
	} }, { signal });
	recovery.append(cancelAnchor);
	ctx.ui.mountButton(cancelAnchor, { size: "xs", variant: "ghost", label: "Cancel", onClick() {
		confirmDiscard = undefined;
		render();
	} }, { signal });

	function render() {
		if (signal.aborted) return;
		const ready = sheet.saved !== null && !opening;
		const value = sheet.value;
		const dirty = sheet.draft !== undefined;
		if (sheet.draft !== confirmDiscard || sheet.saving) confirmDiscard = undefined;
		const confirming = confirmDiscard !== undefined;
		const notice = Boolean(sheet.error || exportError || confirming || opening || sheet.discarding);
		status.classList.toggle("sheet-quiet", !notice);
		status.textContent = opening ? "Opening cheat sheet…" : sheet.discarding ? "Reloading the saved sheet…"
			: confirming ? "Discard this draft? This cannot be undone." : sheet.error || exportError
			|| (sheet.saving ? "Saving…" : dirty ? "Unsaved" : sheet.saved?.saved ? "Saved" : "");
		status.classList.toggle("sheet-error", Boolean(sheet.error || exportError));
		status.title = status.textContent;
		preview.hidden = !ready || editing || !value.trim();
		empty.hidden = !ready || editing || Boolean(value.trim());
		editor.hidden = !ready || !editing;
		editor.readOnly = sheet.conflict || sheet.discarding;
		if (!composing && !(editing && document.activeElement === editor && !value && !editor.value.trim())) {
			replaceEditorText(editor, value);
		}
		if (!preview.hidden && value !== rendered) {
			rendered = value;
			markdown.update({ text: value });
		}
		edit.update({ label: editing ? "Preview" : "Edit", icon: editing ? eye : pencil, title: editing ? "Preview" : "Edit", disabled: !ready });
		toggleFind.update({ disabled: !ready || (!value.trim() && finder.hidden) });
		findSlot.classList.toggle("sheet-find-open", !finder.hidden);
		exportButton.update({ disabled: !value.trim() });
		recovery.hidden = opening || !sheet.error || (!dirty && ready);
		retryAnchor.hidden = sheet.conflict || confirming;
		cancelAnchor.hidden = !confirming;
		retry.update({ label: ready ? "Retry save" : "Retry loading", disabled: sheet.saving || sheet.discarding || sheet.conflict || (dirty && !fits(value)) });
		download.update({ disabled: !dirty });
		discard.update({ label: confirming ? "Confirm discard" : sheet.conflict ? "Use saved version" : "Discard draft", disabled: !dirty || sheet.saving || sheet.discarding });
		if (preview.hidden && !finder.hidden && matches.length) find();
		scroll.update(ready, value);
	}

	const observer = new MutationObserver(() => {
		if (signal.aborted) return;
		scroll.repainted();
		if (!finder.hidden) find();
	});
	observer.observe(preview, { subtree: true, childList: true, characterData: true });
	root.addEventListener("keydown", event => {
		if (event.isComposing || event.defaultPrevented) return;
		if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f" && !opening) {
			event.preventDefault();
			event.stopPropagation();
			if (finder.hidden) showFind(true);
			else { search.focus({ preventScroll: true }); search.select(); }
		} else if (event.key === "Escape" && !finder.hidden && event.target instanceof Node && controls.contains(event.target)) {
			event.preventDefault();
			event.stopPropagation();
			showFind(false);
		}
	}, { signal });
	search.addEventListener("input", () => find(true), { signal });
	search.addEventListener("keydown", event => {
		if (event.key === "Escape" && !event.isComposing) {
			event.stopPropagation();
			event.preventDefault();
			showFind(false);
		} else if (event.key === "Enter" && !event.isComposing) {
			event.preventDefault();
			event.stopPropagation();
			move(event.shiftKey ? -1 : 1);
		}
	}, { signal });
	function edited() {
		exportError = "";
		sheet.change(editor.value);
	}
	editor.addEventListener("compositionstart", () => { composing = true; }, { signal });
	editor.addEventListener("compositionend", () => { composing = false; edited(); }, { signal });
	editor.addEventListener("input", event => {
		if (!composing && !(event as InputEvent).isComposing) edited();
	}, { signal });

	async function open() {
		opening = true;
		render();
		await sheet.refresh();
		if (sheet.draft !== undefined) editing = true;
		opening = false;
		render();
	}
	sheet.listeners.add(render);
	void open();
	return () => {
		sheet.listeners.delete(render);
		observer.disconnect();

		scroll.dispose();
		clearHighlights();
		// Flush independently of the departed mount. The activation guard stays
		// active until the sheet or a separate recovery copy is acknowledged.
		void sheet.close();
		root.remove();
	};
}

export async function activate(ctx: PluginFrontendContext) {
	if (typeof ctx.registerSidePanel !== "function" || typeof ctx.registerSelectionAction !== "function") throw new Error(UNSUPPORTED);
	try {
		if (await ctx.call("compatibility") !== true) throw new Error(UNSUPPORTED);
	} catch (error) {
		ctx.signal.throwIfAborted();
		throw new Error(UNSUPPORTED, { cause: error });
	}
	ctx.signal.throwIfAborted();
	const sheets = new Map<string, Sheet>();
	let guarded = false;
	function beforeUnload(event: BeforeUnloadEvent) {
		if (!guarded || ctx.signal.aborted) return;
		event.preventDefault();
		event.returnValue = true;
	}
	function updateGuard() {
		if (ctx.signal.aborted) return;
		const pending = [...sheets.values()].some(sheet => sheet.unprotected);
		if (guarded === pending) return;
		guarded = pending;
		if (typeof window !== "undefined") {
			if (pending) window.addEventListener("beforeunload", beforeUnload);
			else window.removeEventListener("beforeunload", beforeUnload);
		}
	}
	function sheetFor(sessionId: string) {
		let sheet = sheets.get(sessionId);
		if (!sheet) {
			sheet = new Sheet(ctx, sessionId, () => { sheets.delete(sessionId); }, updateGuard);
			sheets.set(sessionId, sheet);
		}
		return sheet;
	}
	const placeOpen = () => ctx.placeAction({ id: "session-cheat-sheet", actionId: "open-cheat-sheet", location: "top-bar", sessions: [...SESSIONS] });
	const panelMounts = new Set<AbortSignal>();
	let unplaceOpen: (() => void) | undefined, stopping = false, showingReceipt = false;
	function syncOpener() {
		if (!stopping && !ctx.signal.aborted && !panelMounts.size && !showingReceipt) unplaceOpen ??= placeOpen();
		else { const remove = unplaceOpen; unplaceOpen = undefined; remove?.(); }
	}
	// The live tab or native Show replaces the top-bar opener until the exact mount ends.
	function replaceOpenerWhileMounted(signal: AbortSignal) {
		const restore = () => {
			signal.removeEventListener("abort", restore);
			if (panelMounts.delete(signal)) syncOpener();
		};
		if (!signal.aborted && !stopping && !ctx.signal.aborted) {
			panelMounts.add(signal);
			signal.addEventListener("abort", restore, { once: true });
			syncOpener();
		}
		return restore;
	}
	// Register the assistant-answer placement before creating chat UI. Older hosts
	// reject this unknown location; remove the unplaced action and stop activation.
	const removeHandlers: Array<() => void> = [];
	let invocation = 0;
	type Origin = Pick<PluginSelection, "signal" | "sessionId" | "kind" | "surfaceTarget">;
	let receipt: ReturnType<typeof selectionReceipt> | undefined;
	async function append(markdown: string, origin: Origin) {
		if (stopping || origin.signal.aborted || ctx.signal.aborted || !markdown.trim()) return;
		const current = ++invocation;
		receipt?.clear();
		const saved = await sheetFor(origin.sessionId).add(markdown, origin.signal);
		if (saved && !stopping && current === invocation) receipt?.show(origin);
	}
	function dispose() {
		stopping = true;
		receipt?.clear();
		syncOpener();
		for (const remove of removeHandlers.reverse()) remove();
		removeHandlers.length = 0;
		sheets.clear();
		if (typeof window !== "undefined") window.removeEventListener("beforeunload", beforeUnload);
	}
	try {
		removeHandlers.push(ctx.registerAction({
			id: "append-tutor-answer", name: "Add this answer to cheat sheet", icon: PLUS,
			async run(context) {
				if (context.surface !== "assistant-answer" || context.placement !== "assistant-answer" || context.signal.aborted) return;
				await append(context.answer.markdown, context);
			},
		}));
		try {
			removeHandlers.push(ctx.placeAction({ id: "add-answer", actionId: "append-tutor-answer", location: "assistant-answer", sessions: [...SESSIONS] }));
		} catch (error) { throw new Error(UNSUPPORTED, { cause: error }); }
		const panel = ctx.registerSidePanel({
			id: "cheat-sheet", title: "Cheat sheet",
			mount(container, context) {
				if (context.surface !== "session" || context.signal.aborted) return;
				const unmount = section(ctx, context.view, sheetFor(context.sessionId), container, context.signal);
				const restore = replaceOpenerWhileMounted(context.signal);
				return () => { restore(); unmount(); };
			},
		});
		removeHandlers.push(() => panel.dispose());
		removeHandlers.push(ctx.registerAction({
			id: "open-cheat-sheet", name: "Cheat sheet",
			run(context) {
				if (context.surface === "session" && !ctx.signal.aborted && !stopping) panel.open(context.surfaceTarget);
			},
		}));
		receipt = selectionReceipt(ctx, panel, visible => { showingReceipt = visible; syncOpener(); });
		removeHandlers.push(ctx.registerSelectionAction({
			id: "append-tutor-selection", name: "Add to cheat sheet", icon: PLUS,
			async run(selection) {
				if (selection.signal.aborted || ctx.signal.aborted || stopping) return;
				if (typeof selection.markdown !== "string" || !selection.markdown.trim()) {
					throw new Error("Formatted Markdown is unavailable for this selection. Select a smaller passage or use the + button on the answer.");
				}
				await append(selection.markdown, selection);
			},
		}));
		syncOpener();
		return dispose;
	} catch (error) {
		dispose();
		throw error;
	}
}
