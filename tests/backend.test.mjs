import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { inflateRawSync } from "node:zlib";

const { activate } = createRequire(import.meta.url)("../dist/backend.cjs");
const sessionId = "chat_parity_fixture";
const sample = "\uFEFF# Even numbers\r\n\r\nGiven **two** pairs, $2+2=4$.\r\n\r\n| A | B |\r\n| - | - |\r\n| 2 | 4 |\r\n\r\n<script>alert(1)</script>\r\n";
function fixture(t, idForSession = sessionId) {
	const data = new Map();
	const handlers = new Map(), life = new AbortController();
	const dispose = activate({
		sessionData: { read: key => data.get(key), write: (key, value) => data.set(key, value), delete: key => data.delete(key) }, signal: life.signal,
		learning: { getSession: id => id === idForSession ? { id, title: "Parity: pairs" } : null },
		handle(name, handler) { handlers.set(name, handler); return () => handlers.delete(name); },
	});
	t.after(() => {
		life.abort(); dispose();
	});
	const call = (name, input = {}) => handlers.get(name)({ sessionId: idForSession, ...input });
	return { data, call, life, dispose, handlers };
}

test("a new sheet is not auto-created; edits, append and revisions stay in plugin data", t => {
	const f = fixture(t);
	const initial = f.call("read");
	assert.equal(initial.saved, false);
	assert.equal(f.data.size, 0);
	const saved = f.call("save", { markdown: sample, revision: initial.revision });
	assert.equal(saved.saved, true); assert.equal(saved.markdown, sample);
	assert.notEqual(saved.revision, initial.revision);
	assert.throws(() => f.call("save", { revision: initial.revision, markdown: "Stale edit" }), /changed elsewhere/);
	assert.equal(f.call("append", { markdown: "   The next even number is 6.  " }).markdown,
		sample.trimEnd() + "\n\n---\n\nThe next even number is 6.\n");
	assert.equal(f.call("read").saved, true);
	assert.equal(f.data.size, 1);
});

test("oversized UTF-8, unavailable sessions and malformed payloads are refused without writes", t => {
	const f = fixture(t);
	const revision = f.call("read").revision;
	assert.throws(() => f.call("save", { revision, markdown: "ä".repeat(1_048_577) }), /2 MiB/);
	assert.throws(() => f.call("append", { markdown: "   " }), /nonempty Markdown/);
	for (const bad of [null, "../other", "chat_missing", "a".repeat(129)]) assert.throws(() => f.call("read", { sessionId: bad }), /unavailable/);
	assert.equal(f.data.size, 0);
});

test("invalid on-disk schema is refused; neither editing nor append overwrites it", t => {
	const f = fixture(t);
	f.call("save", { revision: f.call("read").revision, markdown: sample });
	const foreign = { version: 2, markdown: "A newer record" };
	f.data.set(sessionId, foreign);
	assert.throws(() => f.call("read"), /unknown or invalid/);
	assert.throws(() => f.call("append", { markdown: "Don't replace" }), /unknown or invalid/);
	assert.equal(f.data.get(sessionId), foreign);
});

function zipText(buffer, name) {
	// Read one already-generated DOCX entry by central directory; no unpacking to disk.
	let end = buffer.length - 22;
	while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end--;
	assert.ok(end >= 0);
	let current = buffer.readUInt32LE(end + 16);
	for (let n = 0; n < buffer.readUInt16LE(end + 10); n++) {
		assert.equal(buffer.readUInt32LE(current), 0x02014b50);
		const nameLen = buffer.readUInt16LE(current + 28);
		const extraLen = buffer.readUInt16LE(current + 30);
		const commentLen = buffer.readUInt16LE(current + 32);
		if (buffer.toString("utf8", current + 46, current + 46 + nameLen) === name) {
			const at = buffer.readUInt32LE(current + 42), size = buffer.readUInt32LE(current + 20);
			const start = at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28);
			const bytes = buffer.subarray(start, start + size);
			return (buffer.readUInt16LE(current + 10) === 8 ? inflateRawSync(bytes) : bytes).toString("utf8");
		}
		current += 46 + nameLen + extraLen + commentLen;
	}
	assert.fail("Missing DOCX entry " + name);
}

test("exports a real Word document and rejects the removed TXT format", async t => {
	const f = fixture(t);
	const { revision } = f.call("save", { revision: f.call("read").revision, markdown: sample });
	await assert.rejects(f.call("export", { format: "txt", revision }), /Unknown cheat-sheet export/);
	const word = await f.call("export", { format: "docx", revision });
	assert.match(word.name, /\.docx$/);
	const xml = zipText(Buffer.from(word.base64, "base64"), "word/document.xml");
	assert.match(xml, /Even numbers/); assert.match(xml, /<w:tbl>/);
	await assert.rejects(f.call("export", { format: "docx", revision: "wrong" }), /latest sheet/);
});

test("aborted and unregistered activation do not perform storage work", t => {
	const f = fixture(t);
	f.life.abort();
	assert.throws(() => f.call("read"), /abort/i);
	f.dispose();
	assert.equal(f.handlers.size, 0);
	assert.equal(f.data.size, 0);
});

test("uses the host session id grammar, including older leading '-' and '_' and long ids", t => {
	for (const id of ["-leading", "_leading", "a".repeat(129)]) {
		const f = fixture(t, id);
		f.call("save", { revision: f.call("read").revision, markdown: "Valid" });
		assert.deepEqual(f.data.get(id), { version: 1, markdown: "Valid" });
	}
	for (const id of ["", "../other", "abc.txt", "a/hi", "a b", "a\\b"]) {
		const f = fixture(t, id);
		assert.throws(() => f.call("read"), /unavailable/);
		assert.equal(f.data.size, 0);
	}
});

test("clearing a sheet deletes only its valid revision; blank first saves leave no record", t => {
	const f = fixture(t);
	const initial = f.call("read");
	assert.deepEqual(f.call("save", { revision: initial.revision, markdown: "  \t\n " }), initial);
	assert.equal(f.data.size, 0);
	const saved = f.call("save", { revision: initial.revision, markdown: "Keep it" });
	assert.throws(() => f.call("save", { revision: initial.revision, markdown: "" }), /changed elsewhere/);
	assert.equal(f.call("read").markdown, "Keep it");
	assert.deepEqual(f.call("save", { revision: saved.revision, markdown: " \r\n" }), initial);
	assert.equal(f.data.size, 0);
	assert.throws(() => f.call("save", { revision: saved.revision, markdown: "Do not resurrect" }), /changed elsewhere/);
	f.data.set(sessionId, { version: 1, markdown: "  " });
	const legacy = f.call("read");
	assert.equal(legacy.saved, true, "no eager data migration");
	assert.deepEqual(f.call("save", { revision: legacy.revision, markdown: "" }), initial);
	assert.equal(f.data.size, 0);
});

test("stale edits checkpoint atomically without replacing saved Markdown or another draft", t => {
	const f = fixture(t);
	const { revision } = f.call("read");
	const winner = f.call("save", { revision, markdown: "Other window" });
	const a = { revision, markdown: "First draft", draftId: "a".repeat(32) };
	const b = { revision, markdown: "Second draft", draftId: "b".repeat(32) };
	const denied = f.call("save", a);
	assert.equal(denied.markdown, winner.markdown);
	assert.deepEqual(denied.recovery, { id: a.draftId, markdown: a.markdown, revision });
	assert.deepEqual(f.call("recover", a), denied, "lost confirmation is idempotent");
	assert.throws(() => f.call("recover", { ...a, markdown: "Different" }), /in use/);
	f.call("save", b);
	assert.equal(f.data.get(sessionId).version, 2);
	assert.equal(f.call("read", { draftId: b.draftId }).recovery.markdown, b.markdown);
	assert.throws(() => f.call("append", { markdown: "orphan" }), /resolve/);
	const remaining = f.call("discard", { draftId: a.draftId });
	assert.equal(remaining.recovery.id, b.draftId);
	assert.equal(f.call("read", { draftId: a.draftId }).recovery, undefined);
	const cleared = f.call("save", { revision: winner.revision, markdown: "" });
	assert.equal(cleared.saved, false);
	assert.equal(f.data.get(sessionId).markdown, null);
	assert.equal(f.call("read").recovery.id, b.draftId);
	f.call("discard", { draftId: b.draftId });
	assert.equal(f.data.size, 0);
});

test("a protected draft may be replaced only by its exact revision and id", t => {
	const f = fixture(t);
	const { revision } = f.call("read");
	const initial = { revision, markdown: "Offline", draftId: "a".repeat(32) };
	const protectedCopy = f.call("recover", initial);
	assert.equal(protectedCopy.saved, false);
	assert.throws(() => f.call("save", { revision: "0".repeat(64), markdown: "Forged", replaces: initial.draftId, draftId: "b".repeat(32) }), /changed/);
	assert.equal(f.call("read").recovery.markdown, "Offline");
	const retry = { revision, markdown: "Recovered", replaces: initial.draftId, draftId: "c".repeat(32) };
	const saved = f.call("save", retry);
	assert.equal(saved.markdown, "Recovered");
	assert.deepEqual(f.data.get(sessionId), { version: 1, markdown: "Recovered" });
	assert.deepEqual(f.call("save", retry), saved);
});

test("recovery overflow or an invalid envelope never evicts or truncates another draft", t => {
	const f = fixture(t);
	const { revision } = f.call("read");
	for (const digit of "1234") f.call("recover", { revision, draftId: digit.repeat(32), markdown: "Draft " + digit });
	const before = f.data.get(sessionId);
	assert.throws(() => f.call("recover", { revision, draftId: "5".repeat(32), markdown: "Draft 5" }), /Resolve another/);
	assert.equal(f.data.get(sessionId), before);
	for (const invalid of [{ ...before, version: 1 }, { ...before, drafts: [] }, { ...before, drafts: [before.drafts[1], before.drafts[1]] }]) {
		f.data.set(sessionId, invalid);
		assert.throws(() => f.call("discard", { draftId: "1".repeat(32) }), /unknown or invalid/);
		assert.equal(f.data.get(sessionId), invalid);
	}
});
