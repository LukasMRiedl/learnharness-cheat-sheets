// Optional integration: run from an unmodified LearnHarness source checkout
// using node --import tsx --test .../scripts/check-host.mjs.
// Only the network and learner records are synthetic. The host, catalog,
// ZIP validation, files, discovery, activation and RPC are the actual app.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const load = file => import(pathToFileURL(path.resolve(file)).href);
const { createPluginHost } = await load("src/server/plugin-host.ts");
const { createCommunityPluginCatalog } = await load("src/server/community-plugin-catalog.ts");
const { COMMUNITY_FEED_URL } = await load("src/core/community-catalog.ts");
const project = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(project, "dist/manifest.json"), "utf8"));
const { id, version, name, author, description, minAppVersion, apiVersion } = manifest;
const asset = id + "-" + version + ".zip";
const zip = fs.readFileSync(path.join(project, "artifacts", asset));
const sha256 = createHash("sha256").update(zip).digest("hex");
const tag = "v" + version, repository = "LukasMRiedl/learnharness-cheat-sheets";
const release = { version, apiVersion, minAppVersion, publishedAt: "2026-12-14T20:00:00Z", tag, asset, sha256 };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-communities-"));
const directory = path.join(root, "plugins");
const sessionId = "_old-id";
const sessions = new Set([sessionId, "-leading", "a".repeat(129)]);
const appVersion = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
const deps = {
	directory, appVersion, createServices() {
		return {
			learning: { directory: root, getSession: key => sessions.has(key) ? { id: key, title: "Test session" } : null },
			inference: {}, agents: { dispose() {} }, workers: { dispose() {} },
			createBackgroundTool() { throw new Error("Unexpected background tool"); },
		};
	},
	subscribeEvents: () => () => {}, onNotification() {},
};
test("Community Plugins: validate ZIP, install disabled, enable, persist, export, recover, uninstall and reinstall", async t => {
	let host = createPluginHost(deps);
	const catalog = createCommunityPluginCatalog({
		appVersion, coreIds: JSON.parse(fs.readFileSync("core-plugins.json", "utf8")),
		getHost: async () => { await host.initialize(); return host; },
		fetch: async url => {
			if (String(url) === COMMUNITY_FEED_URL) return Response.json({
				schemaVersion: 1, plugins: [{ id, name, author, description, repository, releases: [release] }],
			});
			assert.equal(String(url), "https://github.com/" + repository + "/releases/download/" + tag + "/" + asset);
			return new Response(Uint8Array.from(zip));
		},
	});
	const endpoint = "http://localhost/api/plugin-catalog";
	const install = async () => {
		const response = await catalog.install(id, new Request(endpoint, { method: "POST", body: JSON.stringify({ action: "Install", sha256 }) }));
		assert.equal(response.status, 200, await response.text());
	};
	t.after(async () => {
		await host.dispose();
		if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("lh-communities-")) throw new Error("Unexpected scratch path");
		fs.rmSync(root, { recursive: true, force: true });
	});
	fs.mkdirSync(directory);
	fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
	await host.initialize();
	const call = (op, input = {}) => host.call(id, op, { sessionId, ...input });
	const listing = await catalog.list(new Request(endpoint));
	assert.equal(listing.status, 200);
	assert.match(await listing.text(), /"action":"Install"/);
	await install();
	assert.equal(host.list().find(p => p.id === id)?.enabled, false);
	await assert.rejects(call("read"), /disabled/);
	await host.setEnabled(id, true);
	for (const key of sessions) {
		const initial = await call("read", { sessionId: key });
		assert.equal(initial.saved, false);
		const saved = await call("save", { sessionId: key, revision: initial.revision, markdown: "Original: " + key });
		assert.equal(saved.saved, true);
	}
	const { revision } = await call("read");
	const winner = await call("save", { revision, markdown: "# Winner\n\nA square: $x^2$" });
	for (const [format, magic] of [["pdf", "%PDF"], ["docx", "PK"]]) {
		const file = await call("export", { format, revision: winner.revision });
		assert.equal(Buffer.from(file.base64, "base64").subarray(0, magic.length).toString(), magic);
	}
	const failed = await call("save", { revision, markdown: "Unsent", draftId: "9".repeat(32) });
	assert.equal(failed.recovery.markdown, "Unsent");
	await host.setEnabled(id, false);
	await assert.rejects(call("read"), /disabled/);
	const current = host.list().find(p => p.id === id);
	const removal = await catalog.uninstall(id, new Request(endpoint, { method: "DELETE", body: JSON.stringify({ revision: current.revision, repository }) }));
	assert.equal(removal.status, 200, await removal.text());
	await host.dispose();
	host = createPluginHost(deps);
	await host.initialize();
	await install();
	await host.setEnabled(id, true);
	assert.deepEqual(await call("read"), failed);
	assert.deepEqual(await call("discard", { draftId: failed.recovery.id }), winner);
	await call("save", { revision: winner.revision, markdown: "  \n " });
	assert.equal((await call("read")).saved, false);
	sessions.delete(sessionId);
	await assert.rejects(call("read"), /unavailable/);
	await assert.rejects(call("save", { revision, markdown: "stale" }), /unavailable/);
	assert.equal((await call("read", { sessionId: "-leading" })).markdown, "Original: -leading");
});
