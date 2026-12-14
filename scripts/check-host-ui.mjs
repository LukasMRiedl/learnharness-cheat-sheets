// Run from the combined LearnHarness checkout (see HOST.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const load = file => import(pathToFileURL(path.resolve(file)).href);
const React = (await load("node_modules/react/index.js")).default;
globalThis.React = React;
const { useRef, act, createElement: h } = React;
const { mountPluginChrome } = await load("tests/helpers/plugin-chrome.tsx");
const { selectionActionsFor } = await load("components/selection-action-registry.ts");
const { usePlugins } = await load("components/plugins.tsx");
const { usePageSurfaceBoundary } = await load("components/plugin-surfaces.tsx");
const project = path.resolve(import.meta.dirname, "..");
const distribution = path.join(project, "dist");
const manifest = JSON.parse(fs.readFileSync(path.join(distribution, "manifest.json"), "utf8"));
const { id } = manifest;

test("packaged plugin adds only the formatted selection on a host without answer actions", async () => {
	const sessionId = "fixture-lesson";
	const values = [];
	const frontend = { async activate(ctx) {
		const loaded = await import(pathToFileURL(path.join(distribution, "main.js")).href);
		return loaded.activate(ctx);
	} };
	let target;
	function Page() {
		const body = useRef(null);
		target = usePageSurfaceBoundary({ bodyRef: body, active: true, viewKey: sessionId });
		usePlugins();
		return h("section", { ref: body },
			h("p", { "data-source-message-id": "different-message" }, "Unselected tutor answer"),
			h("div", { "data-source-message-id": "tutor-selection" }, h("a", { href: "https://example.test/hidden" },
				h("strong", null, "Before formula after"))));
	}
	const fetch = async (target, init) => {
		const url = String(target);
		if (url === "/api/plugins") return Response.json({ directory: "/test", communityEnabled: true, plugins: [{ id, manifest, origin: "community", status: "active", enabled: true, revision: "preview" }] });
		assert.equal(url, "/api/plugins/session-cheat-sheets/call");
		const { operation, input } = JSON.parse(String(init?.body));
		if (operation === "compatibility") return Response.json({ result: true });
		assert.equal(operation, "append");
		assert.deepEqual(Object.keys(input).sort(), ["markdown", "sessionId"]);
		assert.equal(input.sessionId, sessionId);
		values.push(input.markdown);
		return Response.json({ result: { saved: true, revision: "a".repeat(64), markdown: values.join("\n\n---\n\n") + "\n" } });
	};
	const f = await mountPluginChrome(frontend, h(Page), { pathname: "/chat/" + sessionId, fetch, catalogFetch: fetch });
	const get = () => f.owner.manager.getSnapshot().plugins.find(entry => entry.info.id === id);
	try {
		await act(async () => { await setImmediate(); });
		assert.equal(get()?.phase, "active", get()?.error);
		assert.deepEqual(values, [], "host does not send anything just from rendering");
		assert.deepEqual(get().actions.map(action => action.id), ["open-cheat-sheet"]);
		assert.deepEqual(get().placements.map(placement => placement.location), ["top-bar"]);
		assert.equal(f.document.querySelectorAll("button[data-plugin-answer-action]").length, 0);
		assert.ok(f.owner.manager.getRegisteredSidePanel(id, "cheat-sheet"));

		const selection = selectionActionsFor([], f.owner.manager.getSnapshot().plugins, f.owner.manager, { sessionId, kind: "teaching", surfaceTarget: target })[0];
		const node = f.document.querySelector("strong").firstChild;
		const capture = { messageId: "tutor-selection", range: { startContainer: node, endContainer: node, startOffset: 7, endOffset: 14, intersectsNode() { return true; }, cloneRange() { return this; } },
			selector: { text: "formula", start: 7, end: 14, prefix: "Before ", suffix: " after" } };
		await act(async () => { assert.equal(selection.invoke(capture), true); await setImmediate(); });
		assert.deepEqual(values, ["**formula**"]);
		assert.ok(values.every(value => !value.includes("Unselected") && !value.includes("hidden")));
		await act(async () => { f.owner.manager.reconcile([{ id, manifest, origin: "community", status: "disabled", enabled: false, revision: "preview" }]); });
		assert.equal(f.document.querySelectorAll("button[data-plugin-answer-action]").length, 0);
		assert.equal(selection.invoke(capture), false, "expired handles do not capture another selection");
	} finally { await f.close(); }
});
