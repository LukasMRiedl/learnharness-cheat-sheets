import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { build } from "esbuild";
import { parseHTML } from "linkedom";

const root = path.dirname(import.meta.dirname);
const code = (await build({
	absWorkingDir: root, entryPoints: ["src/main.ts"], platform: "browser", bundle: true, format: "esm", write: false,
})).outputFiles[0].text;
const { activate } = await (async () => {
	// The production browser bundle initializes its Markdown entity decoder
	// at import time, before each test opens its own document.
	const saved = globalThis.document;
	globalThis.document = parseHTML("").document;
	try { return await import("data:text/javascript;base64," + Buffer.from(code).toString("base64")); }
	finally {
		if (saved === undefined) delete globalThis.document;
		else globalThis.document = saved;
	}
})();

const sessionId = "chat_fixture";
const appendText = (before, piece) => before ? before.trimEnd() + "\n\n---\n\n" + piece.trim() + "\n" : piece.trim() + "\n";
const revision = value => createHash("sha256").update(value === undefined ? "missing" : "saved\0" + value).digest("hex");
function deferred() {
	let resolve;
	const promise = new Promise(done => { resolve = done; });
	return { promise, resolve };
}

const { activate: startBackend } = createRequire(import.meta.url)("../dist/backend.cjs");

async function host(t, disk, blocked) {
	const actions = new Map(), placements = [], panels = [], openings = [], calls = [], buttons = [];
	const items = new Map();
	const records = new Map();
	const life = new AbortController();
	const target = Object.freeze({});
	const view = Object.freeze({ sessionId, kind: "teaching", title: "Test session" });
	const state = { selection: null, refuseSave: false, hold: null, renderMarkdown: null };
	const snapshot = id => {
		const value = records.get(id);
		return { markdown: value ?? "", saved: value !== undefined, revision: revision(value) };
	};
	const handlers = new Map();
	if (disk) {
		const stop = startBackend({
			signal: life.signal,
			learning: { getSession: id => id === sessionId ? { id, title: "Test session" } : null },
			sessionData: {
				read: key => structuredClone(disk.get(key)),
				write: (key, value) => disk.set(key, structuredClone(value)),
				delete: key => disk.delete(key),
			},
			handle(name, handler) { handlers.set(name, handler); return () => handlers.delete(name); },
		});
		t.after(stop);
	}
	const ctx = {
		signal: life.signal,
		get setUnsavedChanges() { assert.fail("Unpublished disable guard is not a plugin dependency"); },
		registerAction(action) { actions.set(action.id, action); return () => actions.delete(action.id); },
		registerTopBarItem(item) {
			if (state.rejectItem) throw new Error("Custom toolbar unavailable");
			assert.ok(!items.has(item.id));
			items.set(item.id, item);
			return () => items.delete(item.id);
		},
		placeAction(placement) { if (blocked === "answers" && placement.location === "assistant-answer") throw new Error("Old action placements"); placements.push(placement); return () => placements.splice(placements.indexOf(placement), 1); },
		registerSidePanel(panel) {
			panels.push(panel);
			return {
				open(target) { openings.push(target); return { dispose() {} }; },
				dispose() { panels.splice(panels.indexOf(panel), 1); },
			};
		},
		registerSelectionAction(action) { state.selection = action; return () => { state.selection = null; }; },
		async call(op, payload) {
			if (op === "compatibility") { if (blocked === "records") throw new Error("Managed storage unavailable"); return disk ? handlers.get(op)() : true; }
			calls.push({ op, payload });
			await state.hold?.(op, payload);
			if (disk) {
				life.signal.throwIfAborted();
				const result = await handlers.get(op)(JSON.parse(JSON.stringify(payload)));
				await state.after?.(op, payload, result);
				return JSON.parse(JSON.stringify(result));
			}
			const id = payload.sessionId;
			const current = snapshot(id);
			if (op === "read") return current;
			if (op === "append") records.set(id, appendText(current.markdown, payload.markdown));
			else if (op === "save") {
				if (state.refuseSave) throw new Error("Simulated save error");
				if (current.revision !== payload.revision) throw new Error("Revision conflict");
				records.set(id, payload.markdown);
			} else if (op === "export") {
				assert.equal(payload.revision, current.revision);
				if (payload.format === "pdf") return { name: "Test session - cheat sheet.pdf", base64: "JVBERg==" };
				assert.equal(payload.format, "docx");
				return { name: "Test session - cheat sheet.docx", base64: "d29yZA==" };
			} else throw new Error("Unexpected RPC: " + op);
			return snapshot(id);
		},
		ui: {
			mountMarkdown(element) {
				return { update({ text }) {
					if (state.renderMarkdown) state.renderMarkdown(element, text);
					else element.textContent = text;
				}, dispose() {} };
			},
			openMenu(anchor, props, { signal }) {
				assert.equal(anchor.isConnected, true);
				assert.equal(signal.aborted, false);
				assert.equal(props.label, "Cheat sheet actions");
				state.menu = props.items;
				return { dispose() {} };
			},
			mountButton(_, props) {
				const b = { props, update(next) { this.props = { ...this.props, ...next }; }, dispose() {} };
				buttons.push(b);
				return b;
			},
		},
	};
	if (blocked === "stock") {
		delete ctx.registerSidePanel;
		delete ctx.registerSelectionAction;
		ctx.ui.openSurface = () => assert.fail("Cannot fall back to a floating cover");
	}
	if (blocked) {
		await assert.rejects(activate(ctx), /requires a LearnHarness development build with #1423 .* #1424 .* and #1401 /);
		assert.deepEqual([actions.size, placements.length, panels.length, calls.length], [0, 0, 0, 0]);
		assert.equal(state.selection, null);
		life.abort();
		return;
	}
	const dispose = await activate(ctx);
	t.after(() => { life.abort(); dispose(); });
	return {
		actions, placements, panels, openings, calls, state, life, records, target, view, dispose, items,
		topBar: () => placements.filter(row => row.location === "top-bar"),
		answer(markdown, options = {}) {
			return actions.get("append-tutor-answer").run({ sessionId, kind: "teaching", placement: "assistant-answer", surface: "assistant-answer",
				signal: life.signal, surfaceTarget: target, answer: { markdown, messageId: "m1", partId: "p1" }, ...options });
		},
		button: label => buttons.findLast(item => item.props.label === label)?.props,
		select(text, markdown = text, signal = life.signal) {
			return state.selection.run({ sessionId, text, markdown, signal, kind: "teaching", surfaceTarget: target });
		},
	};
}

function documentFixture(t) {
	const { document, window } = parseHTML("<html><body><main></main></body></html>");
	const globals = {
		window, document, MutationObserver: window.MutationObserver,
		NodeFilter: { SHOW_TEXT: 4 }, CSS: { highlights: new Map() }, Highlight: class extends Set {
			constructor(...ranges) { super(ranges); }
		},
	};
	const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	t.after(() => {
		for (const [key, descriptor] of Object.entries(originals)) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	});
	return { document, window };
}

async function mount(t, f) {
	const life = new AbortController();
	const unmount = f.panels[0].mount(document.querySelector("main"), {
		surface: "session", view: f.view, sessionId, signal: life.signal,
		get promoteToolbar() { assert.fail("Native header belongs to the host"); },
	});
	const root = document.querySelector(".lh-session-cheat-sheets");
	const close = () => { if (!life.signal.aborted) { life.abort(); unmount(); } };
	t.after(close);
	await setImmediate();
	return { root, close, preview: root.querySelector(".sheet-preview"), editor: root.querySelector("textarea"), status: root.querySelector("output") };
}

test("keeps all three floating actions mounted across scrolling and mode changes", async t => {
	const { window } = documentFixture(t);
	const f = await host(t);
	f.records.set(sessionId, "# Notes\n\n" + "Long paragraph.\n\n".repeat(90));
	const { root, preview, editor } = await mount(t, f);
	const viewport = root.querySelector(".sheet-viewport");
	const tools = viewport.querySelector(".lh-session-cheat-sheets-actions");
	function hasStableTools(middle) {
		assert.equal(viewport.querySelector(".lh-session-cheat-sheets-actions"), tools);
		assert.equal(tools.children.length, 3);
		assert.ok(f.button("Find") && f.button(middle) && f.button("More"));
		assert.equal(tools.hidden, false);
		assert.equal(viewport.dataset.actions, undefined);
		assert.equal(root.querySelector(".sheet-actions-edge"), null);
	}
	hasStableTools("Edit");
	preview.dispatchEvent(new window.Event("scroll"));
	hasStableTools("Edit");
	f.button("Find").onClick();
	assert.equal(root.querySelector(".sheet-finder").hidden, false);
	hasStableTools("Edit");
	f.button("Find").onClick();
	f.button("Edit").onClick();
	assert.equal(editor.hidden, false);
	editor.dispatchEvent(new window.Event("scroll"));
	hasStableTools("Preview");
	f.button("Preview").onClick();
	assert.equal(preview.hidden, false);
	hasStableTools("Edit");
});

test("places the assistant-answer and top-bar actions and opens a native companion", async t => {
	const f = await host(t);
	assert.deepEqual(f.placements.map(({ location, sessions }) => ({ location, sessions })), [
		{ location: "assistant-answer", sessions: ["teaching", "practice"] },
		{ location: "top-bar", sessions: ["teaching", "practice"] },
	]);
	assert.equal(f.panels[0].title, "Cheat sheet");
	assert.equal(f.actions.get("append-tutor-answer").name, "Add this answer to cheat sheet");
	assert.equal(f.state.selection.name, "Add to cheat sheet");
	const open = f.actions.get("open-cheat-sheet");
	open.run({ surface: "plugin-view", surfaceTarget: f.target });
	assert.equal(f.openings.length, 0);
	open.run({ surface: "session", surfaceTarget: f.target });
	assert.deepEqual(f.openings, [f.target]);
});

test("appends answer and selected Markdown in order; does not store unformatted selections", async t => {
	const f = await host(t);
	const gate = deferred();
	f.state.hold = (op, payload) => op === "append" && payload.markdown === "# Answer" ? gate.promise : undefined;
	const answer = f.answer("# Answer");
	const formatted = f.select("Selected text", "**Selected** text");
	await assert.rejects(f.select("Rendered text", null), /Formatted Markdown is unavailable/);
	await setImmediate();
	assert.deepEqual(f.calls.map(row => row.op), ["append"]);
	gate.resolve();
	await Promise.all([answer, formatted]);
	assert.deepEqual(f.calls, [
		{ op: "append", payload: { sessionId, markdown: "# Answer" } },
		{ op: "append", payload: { sessionId, markdown: "**Selected** text" } },
	]);
	assert.equal(f.openings.length, 0);
	assert.equal(f.records.get(sessionId), "# Answer\n\n---\n\n**Selected** text\n");
	f.life.abort();
	await f.answer("late", { signal: AbortSignal.abort() });
	await f.select("late");
	assert.equal(f.calls.length, 2);
});

function mountReceipt(f, surfaceTarget = f.target) {
	const life = new AbortController();
	const slot = document.createElement("div");
	document.body.append(slot);
	const context = {
		surfaceTarget, signal: life.signal, readContext: () => ({
			surface: "session", sessionId, kind: "teaching", surfaceTarget, placement: "top-bar",
		}),
	};
	const item = f.items.get("cheat-sheet-added");
	assert.deepEqual(item.sessions, ["teaching"]);
	const cleanup = item.mount(slot, context);
	return { slot, context, open: slot.querySelector("button"), close() { life.abort(); cleanup?.(); slot.remove(); } };
}

test("Added · Open appears after the real backend commits, not before, and uses the exact page", async t => {
	documentFixture(t);
	const disk = new Map();
	const f = await host(t, disk);
	const gate = deferred();
	f.state.hold = op => op === "append" && gate.promise;
	const pending = f.select("Formula", "**Formula**");
	await setImmediate();
	assert.equal(f.items.size, 0);
	assert.equal(f.topBar().length, 1);
	assert.equal(disk.size, 0);
	gate.resolve();
	await pending;
	assert.equal(disk.get(sessionId).markdown, "**Formula**\n");
	assert.equal(f.items.size, 1);
	assert.equal(f.topBar().length, 0);
	assert.deepEqual(f.openings, []);
	const wrong = mountReceipt(f, Object.freeze({}));
	assert.equal(wrong.slot.textContent, "");
	wrong.close();
	const row = mountReceipt(f);
	await setImmediate();
	assert.equal(row.slot.querySelector("[role=status]").textContent, "Added");
	assert.equal(row.slot.textContent, "Added · Open");
	assert.equal(row.open.getAttribute("aria-label"), "Open cheat sheet");
	row.open.click();
	row.open.click();
	assert.equal(f.openings.length, 1);
	assert.equal(f.openings[0], f.target);
	assert.equal(f.items.size, 0);
	row.close();
	const panel = await mount(t, f);
	assert.equal(panel.preview.textContent, "**Formula**\n");
	assert.equal(f.topBar().length, 0);
	panel.close();
	assert.equal(f.topBar().length, 1);
});

test("page expiry during or after append, stale targets and cleanup never open another lesson", async t => {
	documentFixture(t);
	const f = await host(t);
	const gate = deferred();
	const leaving = new AbortController();
	f.state.hold = () => gate.promise;
	const pending = f.select("Late", undefined, leaving.signal);
	await setImmediate();
	leaving.abort();
	gate.resolve();
	await pending;
	assert.equal(f.items.size, 0);
	const page = new AbortController();
	await f.select("Already saved", undefined, page.signal);
	const previous = mountReceipt(f);
	page.abort();
	previous.open.click();
	assert.equal(f.items.size, 0);
	assert.equal(f.topBar().length, 1);
	await f.select("Different view");
	const other = mountReceipt(f);
	const sameLessonNewPage = { ...other.context.readContext(), surfaceTarget: Object.freeze({}) };
	other.context.readContext = () => sameLessonNewPage;
	other.open.click();
	await f.select("Gone");
	const stale = mountReceipt(f);
	f.life.abort();
	stale.open.click();
	assert.deepEqual(f.openings, []);
	assert.equal(f.items.size, 0);
	previous.close(); other.close(); stale.close();
});

test("receipt survives a move to More, pauses for keyboard focus and retires without duplicating openers", async t => {
	documentFixture(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const f = await host(t);
	const panel = await mount(t, f);
	await f.select("First");
	const row = mountReceipt(f);
	row.open.focus();
	t.mock.timers.tick(10000);
	assert.equal(f.items.size, 1);
	row.close();
	row.open.click();
	assert.deepEqual(f.openings, []);
	const more = mountReceipt(f);
	more.open.focus();
	more.open.blur();
	t.mock.timers.tick(5999);
	assert.equal(f.items.size, 1);
	t.mock.timers.tick(1);
	assert.equal(f.items.size, 0);
	assert.equal(f.topBar().length, 0);
	more.open.click();
	more.close();
	await f.select("Second");
	panel.close();
	assert.equal(f.topBar().length, 0);
	t.mock.timers.tick(6000);
	assert.equal(f.topBar().length, 1);
	assert.deepEqual(f.openings, []);
});

test("a failed addition or recovery copy never announces Added or silently promotes a draft", async t => {
	documentFixture(t);
	const disk = new Map([[sessionId, { version: 1, markdown: "Original" }]]);
	const f = await host(t, disk);
	const panel = await mount(t, f);
	f.state.hold = op => { if (op === "save") throw new Error("Transport failed"); };
	await assert.rejects(() => f.select("For later"), /Transport failed/);
	const copy = structuredClone(disk.get(sessionId));
	assert.equal(copy.markdown, "Original");
	assert.equal(copy.drafts[0].markdown, "Original\n\n---\n\nFor later\n");
	assert.equal(f.items.size, 0);
	f.state.hold = null;
	await assert.rejects(() => f.select("Another"), /recovered draft/);
	panel.close();
	assert.deepEqual(disk.get(sessionId), copy);
	assert.equal(f.items.size, 0);
	const closed = await host(t, disk);
	await assert.rejects(() => closed.select("Another"), /recovered draft/);
	assert.equal(closed.items.size, 0);
	assert.deepEqual(disk.get(sessionId), copy);
});

test("coalesced edits removing the addition and failed follow-ups leave no false receipt", async t => {
	documentFixture(t);
	const f = await host(t);
	const panel = await mount(t, f);
	f.button("Edit").onClick();
	const pending = f.select("Never persisted");
	typeIn(panel.editor, "Replacement");
	await pending;
	assert.equal(f.records.get(sessionId), "Replacement");
	assert.equal(f.items.size, 0);
	await f.select("Verified");
	assert.equal(f.items.size, 1);
	f.state.refuseSave = true;
	await assert.rejects(() => f.select("Rejected"), /Simulated save error/);
	assert.equal(f.items.size, 0);
});

test("an unavailable receipt slot does not reject or repeat a committed append", async t => {
	const f = await host(t, new Map());
	f.state.rejectItem = true;
	await f.select("Once");
	assert.deepEqual(f.calls.map(c => c.op), ["append"]);
	assert.equal(f.topBar().length, 1);
	assert.equal(f.items.size, 0);
});

test("updates an open editor immediately and serializes changes made during a save", async t => {
	const { window } = documentFixture(t);
	const f = await host(t);
	f.records.set(sessionId, "Initial");
	const p = await mount(t, f);
	f.button("Edit").onClick();
	p.editor.value = "Edited";
	p.editor.dispatchEvent(new window.Event("input"));
	const gate = deferred();
	let started = false;
	f.state.hold = op => {
		if (op === "save" && !started) { started = true; return gate.promise; }
	};
	const added = f.select("## Added");
	assert.equal(p.editor.value, "Edited\n\n---\n\n## Added\n");
	await setImmediate();
	assert.equal(p.status.textContent, "Saving…");
	p.editor.value += "\nTyped during the write";
	p.editor.dispatchEvent(new window.Event("input"));
	const selected = f.select("selected", "*last*");
	const expected = "Edited\n\n---\n\n## Added\n\nTyped during the write\n\n---\n\n*last*\n";
	assert.equal(p.editor.value, expected);
	assert.equal(f.calls.filter(row => row.op === "save").length, 1);
	gate.resolve();
	await Promise.all([added, selected]);
	const saves = f.calls.filter(row => row.op === "save");
	assert.deepEqual(saves.map(row => row.payload.revision), [revision("Initial"), revision("Edited\n\n---\n\n## Added\n")]);
	assert.equal(f.records.get(sessionId), expected);
	assert.equal(p.editor.value, expected);
	assert.equal(p.status.textContent, "Saved");
	f.button("Preview").onClick();
	assert.equal(p.preview.textContent, expected);
});

test("preserves a failed or conflicting draft through close and remount", async t => {
	const { window } = documentFixture(t);
	const f = await host(t);
	f.records.set(sessionId, "Base");
	const p = await mount(t, f);
	f.button("Edit").onClick();
	p.editor.value = "Local";
	p.editor.dispatchEvent(new window.Event("input"));
	f.state.refuseSave = true;
	await assert.rejects(() => f.select("New note"), /Simulated save error/);
	assert.match(p.status.textContent, /Simulated save error/);
	assert.equal(p.editor.value, "Local\n\n---\n\nNew note\n");

	f.state.refuseSave = false;
	f.records.set(sessionId, "Other window");
	p.close();
	await setImmediate();
	const reopened = await mount(t, f);
	assert.match(reopened.status.textContent, /changed elsewhere/);
	assert.equal(reopened.editor.value, "Local\n\n---\n\nNew note\n");
	assert.equal(f.records.get(sessionId), "Other window");
	assert.equal(f.button("More").disabled, false);
	f.button("More").onClick();
	assert.deepEqual(f.state.menu.map(item => !!item.disabled), [false, true, true]);
	assert.equal(f.button("Retry save").disabled, true);
	await assert.rejects(async () => f.select("Duplicate"), /changed elsewhere/);
	await f.button("Use saved version").onClick();
	assert.equal(reopened.editor.value, "Local\n\n---\n\nNew note\n");
	assert.match(reopened.status.textContent, /cannot be undone/);
	await f.button("Cancel").onClick();
	assert.equal(reopened.editor.value, "Local\n\n---\n\nNew note\n");
	await f.button("Use saved version").onClick();
	await f.button("Confirm discard").onClick();
	assert.equal(reopened.editor.value, "Other window");
	assert.equal(f.records.get(sessionId), "Other window");
});

test("retries a transient save and offers only Markdown, Word and PDF", async t => {
	const { window } = documentFixture(t);
	const f = await host(t);
	const files = [];
	const original = document.createElement.bind(document);
	t.mock.method(URL, "createObjectURL", blob => { files.push({ blob }); return "blob:test"; });
	t.mock.method(URL, "revokeObjectURL", () => {});
	t.mock.method(document, "createElement", tag => {
		const element = original(tag);
		if (tag === "a") element.click = () => { files.at(-1).name = decodeURIComponent(element.download); };
		return element;
	});
	const p = await mount(t, f);
	f.button("Edit").onClick();
	f.state.refuseSave = true;
	await assert.rejects(() => f.select("# Local"), /Simulated save error/);
	p.close();
	await setImmediate();
	const reopened = await mount(t, f);
	assert.match(reopened.status.textContent, /Simulated save error/);
	assert.equal(f.button("Export Markdown (.md)"), undefined);
	f.button("More").onClick();
	assert.deepEqual(f.state.menu.map(item => item.label), ["Export Markdown (.md)", "Export Word (.docx)", "Export PDF (.pdf)"]);
	f.state.menu.find(item => item.key === "md").onSelect();
	assert.equal(await files[0].blob.text(), "# Local\n");
	f.state.refuseSave = false;
	await f.button("Retry save").onClick();
	assert.equal(reopened.status.textContent, "Saved");
	f.button("More").onClick();
	await f.state.menu.find(item => item.key === "docx").onSelect();
	await f.state.menu.find(item => item.key === "pdf").onSelect();
	assert.deepEqual(files.map(file => file.name), [
		"Test session - cheat sheet.md", "Test session - cheat sheet.docx", "Test session - cheat sheet.pdf",
	]);
	assert.equal(files[2].blob.type, "application/pdf");
	assert.deepEqual(await Promise.all(files.map(file => file.blob.text())), ["# Local\n", "word", "%PDF"]);

	reopened.editor.value = "Autosaved edit";
	reopened.editor.dispatchEvent(new window.Event("input"));
	assert.equal(reopened.status.textContent, "Unsaved");
	await new Promise(resolve => setTimeout(resolve, 850));
	assert.equal(f.records.get(sessionId), "Autosaved edit");
	assert.equal(reopened.status.textContent, "Saved");
});

test("finds across inline formatting, highlights all matches and navigates them", async t => {
	const { window } = documentFixture(t);
	const f = await host(t);
	f.records.set(sessionId, "Sheet text");
	f.state.renderMarkdown = (element, text) => {
		if (text) element.innerHTML = "<p>A <strong>bold</strong> word.</p><p>Another bold word.</p>";
	};
	t.mock.method(document, "createRange", () => ({
		setStart(node, offset) { this.start = { node, offset }; },
		setEnd(node, offset) { this.end = { node, offset }; },
		getBoundingClientRect() { return { top: 0, bottom: 0 }; },
	}));
	const p = await mount(t, f);
	f.button("Find").onClick();
	const finder = p.root.querySelector(".sheet-finder");
	const input = finder.querySelector("input");
	input.value = "bold word";
	input.dispatchEvent(new window.Event("input"));
	const result = finder.querySelector("span");
	assert.equal(result.textContent, "1/2");
	const all = CSS.highlights.get("lh-cheat-sheet-matches");
	const first = [...all][0];
	assert.equal(all.size, 2);
	assert.equal(first.start.node.parentElement.localName, "strong");
	assert.equal(first.end.node.parentElement.localName, "p");
	assert.equal([...CSS.highlights.get("lh-cheat-sheet-current")][0], first);
	f.button("Next").onClick();
	assert.equal(result.textContent, "2/2");
	f.button("Next").onClick();
	assert.equal(result.textContent, "1/2");
	f.button("Previous").onClick();
	assert.equal(result.textContent, "2/2");
	f.button("Find").onClick();
	assert.equal(CSS.highlights.size, 0);
});

function typeIn(editor, value) {
	editor.value = value;
	editor.dispatchEvent(new window.Event("input"));
}
function closingWouldBeBlocked() {
	const event = new window.Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
}

test("guards the first edit synchronously, coalesces in-flight edits, and reloads a fresh activation", async t => {
	documentFixture(t);
	const disk = new Map();
	const f = await host(t, disk);
	const p = await mount(t, f);
	assert.equal(closingWouldBeBlocked(), false);
	f.button("Edit").onClick();
	const gate = deferred();
	f.state.hold = op => op === "save" && gate.promise;
	typeIn(p.editor, "A");
	assert.equal(closingWouldBeBlocked(), true);
	await setImmediate();
	for (const text of ["AB", "ABC", "ABCD"]) typeIn(p.editor, text);
	p.close();
	assert.equal(closingWouldBeBlocked(), true);
	gate.resolve();
	await setImmediate();
	assert.deepEqual(f.calls.filter(c => c.op === "save").map(c => c.payload.markdown), ["A", "ABCD"]);
	assert.equal(closingWouldBeBlocked(), false);
	f.life.abort(); f.dispose();
	const restarted = await host(t, disk);
	const restored = await mount(t, restarted);
	assert.equal(restored.preview.textContent, "ABCD");
	assert.equal(restored.status.textContent, "Saved");
});

test("a stale write and later keystrokes survive a full restart without overwriting the winner", async t => {
	documentFixture(t);
	const disk = new Map([[sessionId, { version: 1, markdown: "Original" }]]);
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	const gate = deferred();
	f.state.hold = op => op === "save" && gate.promise;
	typeIn(p.editor, "First proposal");
	await setImmediate();
	typeIn(p.editor, "Last proposal");
	disk.set(sessionId, { version: 1, markdown: "Winner" });
	gate.resolve();
	await setImmediate();
	assert.equal(disk.get(sessionId).markdown, "Winner");
	assert.deepEqual(disk.get(sessionId).drafts.map(d => d.markdown), ["Last proposal"]);
	assert.equal(closingWouldBeBlocked(), false);
	f.life.abort(); p.close(); f.dispose();

	const g = await host(t, disk);
	const restored = await mount(t, g);
	assert.equal(restored.editor.value, "Last proposal");
	assert.equal(restored.editor.hidden, false);
	assert.equal(restored.editor.readOnly, true);
	assert.match(restored.status.textContent, /changed elsewhere/);
	assert.equal(g.button("Retry save").disabled, true);
	assert.equal(g.button("Download draft").disabled, false);
	let download, filename;
	const original = document.createElement.bind(document);
	t.mock.method(URL, "createObjectURL", blob => { download = blob; return "blob:test"; });
	t.mock.method(URL, "revokeObjectURL", () => {});
	t.mock.method(document, "createElement", tag => {
		const element = original(tag);
		if (tag === "a") element.click = () => { filename = decodeURIComponent(element.download); };
		return element;
	});
	g.button("Download draft").onClick();
	assert.equal(await download.text(), "Last proposal");
	assert.equal(filename, "Test session - draft.md");
	await g.button("Use saved version").onClick();
	assert.equal(disk.get(sessionId).drafts.length, 1);
	await g.button("Confirm discard").onClick();
	assert.deepEqual(disk.get(sessionId), { version: 1, markdown: "Winner" });
	assert.equal(restored.editor.value, "Winner");
});

test("a transport failure checkpoints the draft and manual retry restores regular storage", async t => {
	documentFixture(t);
	const disk = new Map();
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	f.state.hold = op => { if (op === "save") throw new Error("Save transport failed"); };
	typeIn(p.editor, "My draft");
	await setImmediate();
	assert.equal(disk.get(sessionId).markdown, null);
	assert.equal(disk.get(sessionId).drafts[0].markdown, "My draft");
	assert.equal(closingWouldBeBlocked(), false);
	assert.match(p.status.textContent, /transport failed/);
	f.life.abort(); p.close(); f.dispose();
	const g = await host(t, disk);
	const restored = await mount(t, g);
	assert.match(restored.status.textContent, /Recovered/);
	assert.equal(restored.editor.value, "My draft");
	await g.button("Retry save").onClick();
	assert.equal(restored.status.textContent, "Saved");
	assert.deepEqual(disk.get(sessionId), { version: 1, markdown: "My draft" });
});

test("a lost acknowledgement on save or clear is read back without replay or a ghost draft", async t => {
	documentFixture(t);
	const disk = new Map();
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	f.state.after = op => { if (op === "save") throw new Error("Response lost"); };
	typeIn(p.editor, "Verified");
	await setImmediate();
	assert.equal(p.status.textContent, "Saved");
	assert.equal(disk.get(sessionId).markdown, "Verified");
	typeIn(p.editor, " \n  ");
	await setImmediate();
	assert.equal(disk.size, 0);
	assert.equal(p.status.textContent, "");
	assert.equal(closingWouldBeBlocked(), false);
	typeIn(p.editor, "New beginning");
	await setImmediate();
	assert.equal(disk.get(sessionId).markdown, "New beginning");
	assert.deepEqual(f.calls.map(c => c.op), ["read", "save", "read", "save", "read", "save", "read"]);
});

test("a disconnected backend keeps the close guard and local draft until confirmation", async t => {
	documentFixture(t);
	const disk = new Map();
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	f.state.hold = () => { throw new Error("Offline"); };
	typeIn(p.editor, "Local only");
	await setImmediate();
	assert.match(p.status.textContent, /Offline/);
	assert.equal(closingWouldBeBlocked(), true);
	assert.equal(disk.size, 0);
	assert.equal(f.button("Download draft").disabled, false);
	f.state.hold = null;
	await f.button("Retry save").onClick();
	assert.equal(closingWouldBeBlocked(), false);
	assert.equal(disk.get(sessionId).markdown, "Local only");
});

test("lost conflict response plus missed read-back does not duplicate recovery on retry", async t => {
	documentFixture(t);
	const disk = new Map([[sessionId, { version: 1, markdown: "Original" }]]);
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	disk.set(sessionId, { version: 1, markdown: "Other window" });
	f.state.after = () => { throw new Error("Dropped response"); };
	typeIn(p.editor, "Only draft");
	await setImmediate();
	assert.equal(disk.get(sessionId).drafts.length, 1);
	assert.equal(closingWouldBeBlocked(), true);
	f.state.after = null;
	await f.button("Retry save").onClick();
	assert.match(p.status.textContent, /changed elsewhere/);
	assert.equal(disk.get(sessionId).drafts.length, 1);
	assert.equal(disk.get(sessionId).markdown, "Other window");
	assert.equal(closingWouldBeBlocked(), false);
});

test("reverting to a protected draft during a replacement keeps the guard until the final write", async t => {
	documentFixture(t);
	const disk = new Map([[sessionId, {
		version: 2, markdown: null,
		drafts: [{ id: "f".repeat(32), markdown: "Old text", revision: revision(undefined) }],
	}]]);
	const f = await host(t, disk);
	const p = await mount(t, f);
	const gate = deferred();
	f.state.hold = op => op === "save" && gate.promise;
	typeIn(p.editor, "Revised");
	await setImmediate();
	typeIn(p.editor, "Old text");
	assert.equal(closingWouldBeBlocked(), true);
	gate.resolve();
	await setImmediate();
	assert.deepEqual(disk.get(sessionId), { version: 1, markdown: "Old text" });
	assert.equal(closingWouldBeBlocked(), false);
});

test("a draft above the limit stays downloadable and guarded without a backend write", async t => {
	documentFixture(t);
	const disk = new Map();
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	typeIn(p.editor, "A".repeat(2 * 1024 * 1024 + 1));
	await setImmediate();
	assert.equal(closingWouldBeBlocked(), true);
	assert.equal(f.button("Download draft").disabled, false);
	assert.deepEqual(f.calls.map(c => c.op), ["read"]);
	assert.match(p.status.textContent, /2 MiB/);
	await f.button("Discard draft").onClick();
	assert.equal(closingWouldBeBlocked(), true);
	await f.button("Confirm discard").onClick();
	assert.equal(closingWouldBeBlocked(), false);
	assert.equal(disk.size, 0);
});

test("a stale read-back locks the editor before a slow recovery request", async t => {
	documentFixture(t);
	const disk = new Map([[sessionId, { version: 1, markdown: "Original" }]]);
	const f = await host(t, disk);
	const p = await mount(t, f);
	f.button("Edit").onClick();
	const gate = deferred();
	f.state.hold = op => {
		if (op === "save") throw new Error("Transport failed");
		if (op === "recover") return gate.promise;
	};
	disk.set(sessionId, { version: 1, markdown: "Other window" });
	typeIn(p.editor, "Pending");
	await setImmediate();
	assert.equal(p.editor.readOnly, true);
	assert.equal(closingWouldBeBlocked(), true);
	assert.match(p.status.textContent, /changed elsewhere/);
	gate.resolve();
	await setImmediate();
	assert.equal(disk.get(sessionId).markdown, "Other window");
	assert.equal(disk.get(sessionId).drafts[0].markdown, "Pending");
	assert.equal(closingWouldBeBlocked(), false);
});
test("stable ID keeps unaltered Markdown and floating display-only controls", async t => {
	documentFixture(t);
	const f = await host(t);
	const source = "# RC low-pass filter\n\nBody with **gain**.";
	f.records.set(sessionId, source);
	const p = await mount(t, f);
	const group = p.root.querySelector(".lh-session-cheat-sheets .sheet-viewport > .lh-session-cheat-sheets-actions");
	assert.ok(group, "all controls remain in the public panel mount");
	assert.equal(group.getAttribute("aria-label"), "Cheat sheet actions");
	assert.ok(p.root.contains(group));
	assert.equal(group.getAttribute("role"), "group");
	assert.equal(p.root.querySelector(".sheet-bar"), null);
	assert.ok(p.editor.closest(".sheet-pane"));
	assert.ok(p.preview.closest(".sheet-pane"));
	assert.ok(!group.contains(p.preview), "actions remain separate from the note");
	assert.equal(f.topBar().length, 0, "the native panel replaces the opener while mounted");
	assert.equal(p.preview.textContent, source, "the native renderer receives title and body");
	assert.equal(f.button("Edit").title, "Edit");
	assert.equal(f.button("More").title, "More");
	f.button("Find").onClick();
	assert.equal(p.preview.textContent, source, "Find can see the whole original sheet");
	f.button("Find").onClick();
	f.button("Edit").onClick();
	assert.equal(p.editor.value, source);
	assert.equal(f.records.get(sessionId), source);
	p.close();
	assert.deepEqual(f.placements.map(row => row.location), ["assistant-answer", "top-bar"]);
});

test("a protected draft never replaces the saved note on panel close or export", async t => {
	documentFixture(t);
	const saved="Persisted stable note";
	const draft={id:"a".repeat(32),markdown:"Recovered but not yet selected",revision:revision(saved)};
	const original={version:2,markdown:saved,drafts:[draft]};
	const disk=new Map([[sessionId,structuredClone(original)]]);
	const f=await host(t,disk);
	let p=await mount(t,f);
	assert.match(p.status.textContent,/Recovered an unsaved draft/);
	f.button("More").onClick();
	assert.equal(f.state.menu.find(item=>item.key==="docx").disabled,true);
	await f.state.menu.find(item=>item.key==="docx").onSelect();
	assert.equal(f.state.menu.find(item=>item.key==="pdf").disabled,true);
	await f.state.menu.find(item=>item.key==="pdf").onSelect();
	p.close();
	await setImmediate();
	assert.deepEqual(disk.get(sessionId),original);
	assert.ok(f.calls.every(({op})=>op==="read"),"no save or export attempted");
	p=await mount(t,f);
	assert.match(p.status.textContent,/Recovered an unsaved draft/);
	assert.equal(p.editor.value,draft.markdown);
	await f.button("Retry save").onClick();
	assert.deepEqual(disk.get(sessionId),{version:1,markdown:draft.markdown});
	assert.equal(p.status.textContent,"Saved");
});

// linkedom doesn't calculate geometry. Only mock the browser measurements and
// observer deliveries here; these are real registered mounts and read/save calls.
function measuredSheet(t) {
	const { window } = documentFixture(t);
	const watch = {};
	class Visibility {
		constructor(callback) { watch.intersection = callback; }
		observe(node) { watch.root = node; }
		disconnect() { watch.root = null; }
	}
	class Layout {
		constructor(callback) { watch.resize = callback; watch.items = new Set(); }
		observe(node) { watch.items.add(node); }
		disconnect() { watch.items.clear(); }
	}
	for (const [name, value] of Object.entries({ IntersectionObserver: Visibility, ResizeObserver: Layout })) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { value, configurable: true });
		t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
	}
	return p => {
		const jump = p.root.querySelector(".sheet-jump");
		const body = p.preview.querySelector(".sheet-content");
		assert.equal(jump.parentElement, p.preview.parentElement);
		assert.equal(watch.root, p.root);
		assert.ok([p.preview, p.editor, body].every(node => watch.items.has(node)));
		for (const node of [p.editor, p.preview]) {
			let top = 0;
			Object.defineProperties(node, {
				clientHeight: { value: 200, writable: true },
				scrollHeight: { value: 1000, writable: true },
				scrollTop: {
					get() { return top; },
					set(value) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
				},
			});
		}
		Object.defineProperty(body, "offsetHeight", { value: 0, writable: true });
		const show = (visible = true) => watch.intersection([{ isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]);
		const scroll = (node, top) => { node.scrollTop = top; node.dispatchEvent(new window.Event("scroll")); };
		return { jump, show, scroll, watch, paint() { body.offsetHeight = p.preview.scrollHeight; watch.resize(); } };
	};
}

test("initial bottom follows late layout until reading starts; reveal and reopen rearm it", async t => {
	const measure = measuredSheet(t);
	const f = await host(t);
	const read = deferred();
	f.state.hold = op => op === "read" ? read.promise : undefined;
	f.records.set(sessionId, "Long lesson\n\n".repeat(90));
	let paintText;
	f.state.renderMarkdown = (element, text) => { paintText = () => { element.textContent = text; }; };
	const p = await mount(t, f);
	const m = measure(p);
	m.show();
	assert.equal(p.preview.scrollTop, 0);
	read.resolve();
	await setImmediate();
	assert.equal(p.preview.scrollTop, 0, "portal has not laid out yet");
	assert.equal(m.jump.hidden, true);
	paintText();
	m.paint();
	assert.equal(p.preview.scrollTop, 800);
	assert.equal(m.jump.hidden, true);
	p.preview.scrollHeight = 1060;
	m.paint();
	assert.equal(p.preview.scrollTop, 860, "late font and formula layout still lands at the very bottom");
	assert.equal(m.jump.hidden, true);
	m.scroll(p.preview, 72);
	p.preview.scrollHeight = 1200;
	m.paint();
	await f.select("Additional passage");
	paintText();
	m.paint();
	assert.equal(p.preview.scrollTop, 72, "content growth or save must not pin the sheet");
	m.show(false);
	assert.equal(m.jump.hidden, true);
	m.show();
	assert.equal(p.preview.scrollTop, 1000, "retained clipped panel or tab becomes visible again");
	m.scroll(p.preview, 110);
	m.show();
	assert.equal(p.preview.scrollTop, 110, "redundant visibility notifications are not a new presentation");
	p.close();
	assert.equal(m.watch.root, null);
	assert.equal(m.watch.items.size, 0);
	const reopened = await mount(t, f);
	const restored = measure(reopened);
	paintText();
	restored.paint();
	assert.equal(reopened.preview.scrollTop, 0, "hidden restoration should wait");
	restored.show();
	assert.equal(reopened.preview.scrollTop, 800);
});

test("floating arrow is local, accessible, absent on short sheets and hidden near the end", async t => {
	const measure = measuredSheet(t);
	const f = await host(t);
	f.records.set(sessionId, "Example");
	const p = await mount(t, f);
	const m = measure(p);
	p.preview.scrollHeight = 100;
	m.paint();
	m.show();
	assert.equal(m.jump.hidden, true);
	p.preview.scrollHeight = 1000;
	m.paint();
	assert.equal(m.jump.hidden, false);
	m.scroll(p.preview, 792);
	assert.equal(m.jump.hidden, true);
	m.scroll(p.preview, 700);
	assert.equal(m.jump.hidden, false);
	f.button("More").onClick();
	assert.deepEqual(f.state.menu.map(item => item.key), ["md", "docx", "pdf"]);
	const action = f.button("Scroll to bottom of cheat sheet");
	assert.equal(action.title, action.label);
	assert.equal(action.iconOnly, true);
	assert.equal(action.variant, "outline");
	assert.equal(action.size, "icon");
	assert.match(action.icon, /<svg/);
	action.onClick();
	assert.equal(p.preview.scrollTop, 800);
	assert.equal(p.editor.scrollTop, 0);
	assert.equal(m.jump.hidden, true);
	m.scroll(p.preview, 35);
	f.button("Find").onClick();
	m.paint();
	f.button("Find").onClick();
	m.paint();
	assert.equal(p.preview.scrollTop, 35);
	assert.equal(m.jump.hidden, false);
	f.button("Edit").onClick();
	m.scroll(p.editor, 50);
	typeIn(p.editor, "Still editing");
	await setImmediate();
	assert.equal(p.editor.scrollTop, 50, "edits must not force scroll");
	assert.equal(m.jump.hidden, false);
	let caret;
	p.editor.setSelectionRange = (from, to) => { caret = [from, to]; };
	action.onClick();
	assert.deepEqual(caret, [p.editor.value.length, p.editor.value.length]);
	assert.equal(p.editor.scrollTop, 800);
	assert.equal(p.preview.scrollTop, 35);
	assert.equal(m.jump.hidden, true);
});

test("a recovered draft opens at the bottom without saving it or requiring a preview", async t => {
	const measure = measuredSheet(t);
	const saved = "Original note";
	const draft = { id: "c".repeat(32), markdown: "Unsaved note\n".repeat(70), revision: revision(saved) };
	const original = { version: 2, markdown: saved, drafts: [draft] };
	const disk = new Map([[sessionId, structuredClone(original)]]);
	const f = await host(t, disk);
	const p = await mount(t, f);
	const m = measure(p);
	m.show();
	assert.equal(p.editor.hidden, false);
	assert.equal(p.editor.scrollTop, 800);
	assert.equal(m.jump.hidden, true);
	m.scroll(p.editor, 115);
	m.watch.resize();
	assert.equal(p.editor.scrollTop, 115);
	assert.equal(m.jump.hidden, false);
	p.close();
	await setImmediate();
	assert.deepEqual(disk.get(sessionId), original);
	assert.deepEqual(f.calls.map(row => row.op), ["read"]);
});

test("Edit and Preview share scroll progress, with exact round trips through a short viewport", async t => {
	const measure = measuredSheet(t);
	const f = await host(t);
	f.records.set(sessionId, "Study note\n\n".repeat(65));
	const p = await mount(t, f);
	const m = measure(p);
	p.editor.clientHeight = 250;
	p.editor.scrollHeight = 750;
	const focus = [];
	p.editor.focus = options => focus.push(options);
	m.paint();
	m.show();
	f.button("Edit").onClick();
	assert.equal(p.editor.scrollTop, 500, "bottom means bottom even with unequal windows");
	assert.deepEqual(focus, [{ preventScroll: true }], "a stale caret must not win over the reading position");
	assert.equal(m.jump.hidden, true);
	m.scroll(p.editor, 175);
	f.button("Preview").onClick();
	assert.equal(p.preview.scrollTop, 280);
	assert.equal(m.jump.hidden, false);
	m.scroll(p.preview, 600);
	f.button("Edit").onClick();
	assert.equal(p.editor.scrollTop, 375);
	m.scroll(p.editor, 0);
	f.button("Preview").onClick();
	assert.equal(p.preview.scrollTop, 0);
	m.scroll(p.preview, 345);
	p.editor.scrollHeight = 135;
	f.button("Edit").onClick();
	assert.equal(p.editor.scrollTop, 0);
	assert.equal(m.jump.hidden, true);
	f.button("Preview").onClick();
	assert.equal(p.preview.scrollTop, 345, "an unscrollable editor doesn't throw away the original offset");
	assert.deepEqual(f.calls.map(row => row.op), ["read"]);
});

test("preview transfer follows asynchronous layout but yields to scrolling, typing, Find and tab reveal", async t => {
	const measure = measuredSheet(t);
	const f = await host(t);
	f.records.set(sessionId, "Example lesson\n\n".repeat(65));
	const p = await mount(t, f);
	const m = measure(p);
	m.paint();
	m.show();
	m.scroll(p.preview, 200);
	p.editor.scrollHeight = 1800;
	f.button("Edit").onClick();
	assert.equal(p.editor.scrollTop, 400);
	typeIn(p.editor, p.editor.value + "\nNew text");
	await setImmediate();
	assert.equal(p.editor.scrollTop, 400, "typing and saving do not retarget the editor");
	m.scroll(p.editor, 720);
	p.preview.querySelector(".sheet-content").offsetHeight = 0;
	f.button("Preview").onClick();
	assert.equal(p.preview.scrollTop, 200, "wait for the actual layout");
	f.button("Edit").onClick();
	assert.equal(p.editor.scrollTop, 720, "a quick reversal doesn't lose the unpainted transfer");
	f.button("Preview").onClick();
	p.preview.scrollHeight = 2200;
	m.paint();
	assert.equal(p.preview.scrollTop, 900);
	p.preview.scrollHeight = 2400;
	p.preview.scrollTop = 922; // native scroll anchoring while the pending Markdown settles
	m.paint();
	assert.equal(p.preview.scrollTop, 990, "the native renderer can paint in stages");
	m.scroll(p.preview, 112);
	p.preview.scrollHeight = 2600;
	m.paint();
	assert.equal(p.preview.scrollTop, 112, "manual scrolling cancels correction");
	f.button("Edit").onClick();
	m.scroll(p.editor, 800);
	f.button("Preview").onClick();
	assert.equal(p.preview.scrollTop, 1200);
	f.button("Find").onClick();
	p.preview.scrollHeight = 3000;
	m.paint();
	assert.equal(p.preview.scrollTop, 1200, "Find owns navigation");
	f.button("Find").onClick();
	f.button("Edit").onClick();
	m.scroll(p.editor, 537);
	f.button("Preview").onClick();
	m.show(false);
	m.show();
	assert.equal(p.preview.scrollTop, 2800, "revealing a new interval wins over a prior transfer");
	assert.equal(m.jump.hidden, true);
});

for (const missing of ["stock", "records", "answers"]) {
	test("fails closed and leaves no UI or learning-data calls without " + missing, async t => {
		await host(t, undefined, missing);
	});
}
