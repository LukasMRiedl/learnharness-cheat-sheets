import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import fs, { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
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
		end?.();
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
	const files = () => readdirSync(path.join(root, "sheets-v1")).map(name => path.join(root, "sheets-v1", name));
	return { root, sessions, managed, records, start, call, save, files };
}

test("stock sheets survive reload, optional storage appearing and disappearing, without symlink or id-name dependencies", t => {
	const f = fixture(t);
	f.start();
	assert.deepEqual(f.files(), []);
	for (const id of f.sessions) f.save("Sheet: " + id, id);
	assert.equal(f.files().length, 4);
	f.start(f.managed);
	for (const id of f.sessions) assert.equal(f.call("read", { sessionId: id }).markdown, "Sheet: " + id);
	f.save("New value");
	assert.equal(f.records.size, 0);
	f.start();
	assert.equal(f.call("read").markdown, "New value");
	f.save("");
	assert.equal(f.files().length, 3);
});

test("stock storage checks the original session and file identity, not just the filename", t => {
	const f = fixture(t);
	f.start();
	f.save("Original");
	const file = f.files()[0];
	const data = readFileSync(file, "utf8");
	fs.writeFileSync(file, data.replace('"abc"', '"ABC"'));
	assert.throws(() => f.save("Should never save"), /safely/);
	fs.writeFileSync(file, data);
	const link = path.join(f.root, "second-link");
	fs.linkSync(file, link);
	assert.throws(() => f.save("Should never save"), /safely/);
	assert.equal(readFileSync(link, "utf8"), data);
});

test("stock storage preserves the last good record after a failed atomic replacement", t => {
	const f = fixture(t);
	f.start();
	f.save("Original");
	const original = fs.renameSync;
	try {
		fs.renameSync = () => { throw new Error("Synthetic rename failure"); };
		syncBuiltinESMExports();
		assert.throws(() => f.save("Never committed"), /Synthetic rename failure/);
	} finally { fs.renameSync = original; syncBuiltinESMExports(); }
	assert.equal(f.files().length, 1);
	assert.equal(f.call("read").markdown, "Original");
});

test("an existing managed profile cannot be silently opened as an empty stock profile", t => {
	const f = fixture(t);
	const legacy = path.join(f.root, "session-data");
	fs.mkdirSync(legacy);
	fs.writeFileSync(path.join(legacy, "managed.json"), "not read by this plugin");
	f.records.set("abc", { version: 1, markdown: "Previously saved" });
	f.start(f.managed);
	assert.equal(f.call("read").markdown, "Previously saved");
	assert.throws(() => f.start(), /Managed sheets/);
	assert.deepEqual(readdirSync(f.root), ["session-data"]);
	assert.equal(readFileSync(path.join(legacy, "managed.json"), "utf8"), "not read by this plugin");
	f.start(f.managed);
	assert.equal(f.call("read").markdown, "Previously saved");
});

test("two stores in one profile fail closed rather than merge or overwrite notes", t => {
	const f = fixture(t);
	f.start();
	f.save("Stock");
	const legacy = path.join(f.root, "session-data");
	fs.mkdirSync(legacy);
	fs.writeFileSync(path.join(legacy, "managed.json"), "stored elsewhere");
	assert.throws(() => f.start(f.managed), /Managed sheets/);
	assert.equal(JSON.parse(readFileSync(f.files()[0], "utf8")).value.markdown, "Stock");
});
