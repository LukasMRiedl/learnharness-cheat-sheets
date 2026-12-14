export const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const INITIAL_DRAFT_BYTES = new TextEncoder();
export const SEPARATOR = "\n\n---\n\n";

export interface Recovery {
	readonly id: string;
	readonly markdown: string;
	readonly revision: string;
}

export function isDraftId(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

export function isRevision(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function isRecovery(value: unknown): value is Recovery {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const draft = value as Partial<Recovery>;
	return isDraftId(draft.id) && isRevision(draft.revision)
		&& typeof draft.markdown === "string" && fits(draft.markdown);
}

export interface SheetSnapshot {
	readonly recovery?: Recovery;
	readonly markdown: string;
	readonly revision: string;
	readonly saved: boolean;
}

export function previewAppend(markdown: string, prose: string): string {
	const snippet = prose.trim();
	if (!snippet) return markdown;
	const previous = markdown.trimEnd();
	return previous ? previous + SEPARATOR + snippet + "\n" : snippet + "\n";
}

export function fits(markdown: string): boolean {
	return INITIAL_DRAFT_BYTES.encode(markdown).byteLength <= MAX_MARKDOWN_BYTES;
}

export function isSnapshot(value: unknown): value is SheetSnapshot {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const row = value as Partial<SheetSnapshot>;
	return typeof row.markdown === "string" && fits(row.markdown)
		&& isRevision(row.revision) && typeof row.saved === "boolean"
		&& (row.saved || row.markdown === "")
		&& (row.recovery === undefined || isRecovery(row.recovery));
}
