import { createHash } from "node:crypto";
import { requireSessionData } from "./compatibility.js";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { isDraftId, isRecovery, isRevision, MAX_MARKDOWN_BYTES, previewAppend, type Recovery, type SheetSnapshot } from "./shared.js";

import { cheatSheetDocx, cheatSheetWordFileName } from "./exports.js";

const FORMAT = 1;
const RECOVERY_FORMAT = 2;
const MAX_RECOVERIES = 4;
const INVALID = "This sheet uses an unknown or invalid storage format. It was not changed.";
type RecordState = { value: string | null; drafts: Recovery[] };
const MAX_EXPORT_BYTES = 16 * 1024 * 1024;

function digest(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

function snapshot(value: string | null, recovery?: Recovery): SheetSnapshot {
	return {
		markdown: value ?? "", saved: value !== null,
		revision: digest(value === null ? "missing" : "saved\0" + value),
		...(recovery ? { recovery } : {}),
	};
}

function request(input: unknown): Record<string, unknown> {
	if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid cheat-sheet request.");
	return input as Record<string, unknown>;
}

function bytes(value: string): number { return Buffer.byteLength(value, "utf8"); }

export function activate(ctx: PluginBackendContext) {
	const records = requireSessionData(ctx);
	ctx.signal.throwIfAborted();
	function session(input: Record<string, unknown>) {
		ctx.signal.throwIfAborted();
		const id = input.sessionId;
		if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("This session is unavailable.");
		const record = ctx.learning.getSession(id);
		if (record?.id !== id) throw new Error("This session is unavailable.");
		return { id, title: record.title || "Session" };
	}
	function read(id: string): RecordState {
		const row = records.read(id);
		if (row === undefined) return { value: null, drafts: [] };
		if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(INVALID);
		const value = row.markdown;
		if (value !== null && (typeof value !== "string" || bytes(value) > MAX_MARKDOWN_BYTES)) throw new Error(INVALID);
		if (row.version === FORMAT && value !== null && !Object.hasOwn(row, "drafts")) return { value, drafts: [] };
		if (row.version !== RECOVERY_FORMAT || !Array.isArray(row.drafts)
			|| !row.drafts.length || row.drafts.length > MAX_RECOVERIES) throw new Error(INVALID);
		const drafts: Recovery[] = [];
		for (const item of row.drafts) {
			if (!isRecovery(item) || drafts.some(d => d.id === item.id)) throw new Error(INVALID);
			drafts.push(item);
		}
		return { value, drafts };
	}

	// The store atomically replaces one plugin/session value. No sidecar, no second
	// writer, and no startup migration. v1 readers must reject unresolved drafts.
	function persist(id: string, value: string | null, drafts: Recovery[]) {
		if (value !== null && bytes(value) > MAX_MARKDOWN_BYTES) throw new Error("This sheet would exceed 2 MiB.");
		ctx.signal.throwIfAborted();
		if (drafts.length) {
			if (drafts.length > MAX_RECOVERIES) throw new Error("Resolve another recovered draft first. Download this draft to keep it.");
			records.write(id, { version: RECOVERY_FORMAT, markdown: value, drafts: drafts.map(d => ({ ...d })) });
		} else if (value === null) records.delete(id);
		else records.write(id, { version: FORMAT, markdown: value });
	}

	const unregisterCompatibility = ctx.handle("compatibility", () => { ctx.signal.throwIfAborted(); return true; });
	const unregisterRead = ctx.handle("read", input => {
		const row = request(input);
		const { id } = session(row);
		if (row.draftId !== undefined && !isDraftId(row.draftId)) throw new Error("Invalid draft identifier.");
		const { value, drafts } = read(id);
		return snapshot(value, row.draftId === undefined ? drafts[0] : drafts.find(d => d.id === row.draftId));
	});

	function save(input: unknown, recoverOnly: boolean) {
		const row = request(input);
		const { id } = session(row);
		const { markdown, revision, draftId, replaces } = row;
		if (typeof markdown !== "string" || bytes(markdown) > MAX_MARKDOWN_BYTES || !isRevision(revision)
			|| ((recoverOnly || draftId !== undefined || replaces !== undefined) && !isDraftId(draftId))
			|| (replaces !== undefined && !isDraftId(replaces))) throw new Error("Invalid sheet or more than 2 MiB of Markdown.");
		// Read/compare/replace has no await: two windows cannot interleave in one host.
		const { value, drafts } = read(id);
		const duplicate = drafts.find(d => d.id === draftId);
		if (duplicate) {
			if (duplicate.markdown !== markdown || duplicate.revision !== revision) throw new Error("Draft identifier already in use.");
			return snapshot(value, duplicate);
		}
		const next = markdown.trim() ? markdown : null;
		const kept = drafts.filter(d => d.id !== replaces);
		const replaced = drafts.find(d => d.id === replaces);
		const stale = snapshot(value).revision !== revision || (replaces !== undefined && replaced?.revision !== revision);
		if (replaced && replaced.revision !== revision) throw new Error("The recovered draft changed. Reopen the sheet.");
		if (next !== value && (recoverOnly || stale)) {
			if (!isDraftId(draftId)) throw new Error("The sheet changed elsewhere. Your draft was not saved over it.");
			const recovery = { id: draftId, markdown, revision };
			persist(id, value, [...kept, recovery]);
			return snapshot(value, recovery);
		}
		if (next !== value || replaced) persist(id, next, kept);
		return snapshot(next);
	}
	const unregisterSave = ctx.handle("save", input => save(input, false));
	const unregisterRecovery = ctx.handle("recover", input => save(input, true));
	const unregisterDiscard = ctx.handle("discard", input => {
		const row = request(input);
		const { id } = session(row);
		if (!isDraftId(row.draftId)) throw new Error("Invalid draft identifier.");
		const { value, drafts } = read(id);
		const kept = drafts.filter(d => d.id !== row.draftId);
		if (kept.length !== drafts.length) persist(id, value, kept);
		return snapshot(value, kept[0]);
	});

	const unregisterAppend = ctx.handle("append", input => {
		const row = request(input);
		const { id } = session(row);
		if (typeof row.markdown !== "string" || !row.markdown.trim() || bytes(row.markdown) > MAX_MARKDOWN_BYTES) {
			throw new Error("Supply nonempty Markdown of at most 2 MiB.");
		}
		const { value, drafts } = read(id);
		if (drafts.length) throw new Error("Open the cheat sheet and resolve the recovered draft before adding text.");
		const next = previewAppend(value ?? "", row.markdown);
		persist(id, next, drafts);
		return snapshot(next);
	});
	const unregisterExport = ctx.handle("export", async input => {
		const row = request(input);
		if (row.format !== "docx" && row.format !== "pdf") throw new Error("Unknown cheat-sheet export.");
		const { id, title } = session(row);
		const { value, drafts } = read(id);
		const current = snapshot(value);
		if (!current.saved || current.revision !== row.revision) throw new Error("Save or reload the latest sheet before exporting.");
		if (row.format === "pdf") {
			if (drafts.length) throw new Error("Resolve the recovered draft before exporting a PDF.");
			const { cheatSheetPdf } = await import("./pdf.js");
			const pdf = await cheatSheetPdf(current.markdown, title, ctx.signal);
			ctx.signal.throwIfAborted();
			if (pdf.length > MAX_EXPORT_BYTES) throw new Error("This PDF export is too large.");
			const latest = read(session(row).id);
			if (latest.value !== value || latest.drafts.length) throw new Error("The sheet changed. Reopen it before exporting.");
			return { name: cheatSheetWordFileName(title).replace(/\.docx$/, ".pdf"), base64: pdf.toString("base64") };
		}
		const docx = await cheatSheetDocx(current.markdown, title);
		ctx.signal.throwIfAborted();
		if (docx.length > MAX_EXPORT_BYTES) throw new Error("This Word export is too large.");
		return { name: cheatSheetWordFileName(title), base64: docx.toString("base64") };
	});
	return () => {
		unregisterExport(); unregisterAppend(); unregisterDiscard(); unregisterRecovery(); unregisterSave(); unregisterRead(); unregisterCompatibility();
	};
}
