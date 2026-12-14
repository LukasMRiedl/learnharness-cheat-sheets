import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import fs, { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const { activate } = createRequire(import.meta.url)("../dist/backend.cjs");

function fixture(t) {
	const root = mkdtempSync(path.join(os.tmpdir(), "lh-sheets-storage-"));
	const sessions = new Set(["abc", "ABC", "_abc", "x".repeat(256)]);
	const records = new Map(), handles = new Map();
	const managed = {
		read: id => records.get(id), write: (id, value) => records.set(id, value), delete: id => records.delete(id),
	};
	let end;
	const start = sessionData => {
		end?.(); end = undefined;
		const controller = new AbortController();
		const remove = activate({
			dataDirectory: root, sessionData, signal: controller.signal,
			learning: { getSession: id => sessions.has(id) && { id } },
			handle(key, action) { handles.set(key, action); return () => handles.delete(key); },
		});
		end = () => { controller.abort(); remove(); };
	};
	t.after(() => {
		end?.();
		if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("lh-sheets-storage-")) throw new Error("Unexpected scratch path");
		fs.rmSync(root, { recursive: true, force: true });
	});
	const call = (op, data = {}) => handles.get(op)({ sessionId: "abc", ...data });
	const save = (markdown, sessionId = "abc") => call("save", { sessionId, revision: call("read", { sessionId }).revision, markdown });
	return { root, sessions, managed, records, start, call, save, handles };
}

test("requires the complete managed-storage contract before registering operations", t => {
	const f = fixture(t);
	for (const missing of [undefined, {}, { read() {}, write() {} }]) {
		assert.throws(() => f.start(missing), /session-scoped storage/);
		assert.equal(f.handles.size, 0);
		assert.deepEqual(readdirSync(f.root), []);
	}
});

test("reuses existing managed v1 values; reads and deletes the correct session only", t => {
	const f = fixture(t);
	f.records.set("abc", { version: 1, markdown: "Previously saved" });
	f.start(f.managed);
	assert.equal(f.call("compatibility"), true);
	assert.equal(f.call("read").markdown, "Previously saved");
	for (const id of f.sessions) if(id!=="abc") f.save("Sheet: " + id, id);
	f.start(f.managed);
	assert.equal(f.call("read", { sessionId: "ABC" }).markdown, "Sheet: ABC");
	f.save("");
	assert.equal(f.records.has("abc"), false);
	assert.equal(f.records.size, 3);
	assert.deepEqual(readdirSync(f.root), []);
});

test("declines the stock host and leaves old managed and standalone bytes untouched", t => {
	const f = fixture(t);
	for (const folder of ["session-data", "sheets-v1"]) {
		fs.mkdirSync(path.join(f.root, folder));
		fs.writeFileSync(path.join(f.root, folder, "old.json"), "not opened by this plugin");
	}
	f.records.set("abc", { version: 1, markdown: "Previously saved" });
	assert.throws(() => f.start(), /session-scoped storage/);
	f.start(f.managed);
	assert.equal(f.call("read").markdown, "Previously saved");
	assert.deepEqual(readdirSync(f.root), ["session-data", "sheets-v1"]);
	for (const folder of ["session-data", "sheets-v1"]) assert.equal(readFileSync(path.join(f.root, folder, "old.json"), "utf8"), "not opened by this plugin");
});
