import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";

type Row = Record<string, unknown>;
interface Storage {
	read(id: string): Row | undefined;
	write(id: string, value: Row): void;
	delete(id: string): void;
}

const LIMIT = 12 * 1024 * 1024;
const invalid = () => new Error("Cannot safely open cheat sheet data. Back up the plugin's data folder before repairing it.");

function directory(folder: string) {
	const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
	if (!stat) return false;
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalid();
	return true;
}

function regular(file: string) {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (stat && (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size > LIMIT)) throw invalid();
	return stat;
}

// One backend per LearnHarness server. Synchronous compare + replace serializes
// calls from this server's windows. Never truncate the previous file in place.
function files(base: string, signal: AbortSignal): Storage {
	const root = path.join(base, "sheets-v1");
	function target(id: string) {
		signal.throwIfAborted();
		if (!directory(base) || !directory(root)) throw invalid();
		return path.join(root, createHash("sha256").update(id).digest("hex") + ".json");
	}
	return {
		read(id) {
			const file = target(id);
			const expected = regular(file);
			if (!expected) return;
			const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
			try {
				const stat = fs.fstatSync(fd);
				if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== expected.dev ||
					stat.ino !== expected.ino || stat.size !== expected.size) throw invalid();
				const bytes = Buffer.alloc(stat.size);
				for (let pos = 0; pos < bytes.length;) {
					const n = fs.readSync(fd, bytes, pos, bytes.length - pos, pos);
					if (!n) throw invalid();
					pos += n;
				}
				if (fs.fstatSync(fd).size !== bytes.length) throw invalid();
				const row = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
				if (row?.format !== 1 || row.sessionId !== id || !Object.hasOwn(row, "value")) throw invalid();
				return row.value;
			} finally { fs.closeSync(fd); }
		},
		write(id, value) {
			const file = target(id);
			const bytes = Buffer.from(JSON.stringify({ format: 1, sessionId: id, value }));
			if (bytes.length > LIMIT) throw new Error("The complete sheet and drafts would exceed 12 MiB. Download this draft first.");
			regular(file);
			const temp = path.join(root, randomUUID() + ".tmp");
			const fd = fs.openSync(temp, "wx", 0o600);
			try {
				try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
				finally { fs.closeSync(fd); }
				signal.throwIfAborted();
				fs.renameSync(temp, file);
			} catch (error) {
				try { fs.unlinkSync(temp); } catch { /* do not mask the original failure */ }
				throw error;
			}
		},
		delete(id) {
			const file = target(id);
			if (regular(file)) fs.unlinkSync(file);
		},
	};
}

// The public 0.8.0 contract exposes only dataDirectory. Never silently switch
// a profile between stores on an app upgrade, downgrade, or API failure.
export function storage(ctx: PluginBackendContext & { sessionData?: Storage }): Storage {
	const base = ctx.dataDirectory;
	const managed = ctx.sessionData;
	if (managed && !base) return managed; // In-memory storage supplied by a test host.
	if (!base || !path.isAbsolute(base) || !directory(base)) throw invalid();
	const root = path.join(base, "sheets-v1");
	const hasFiles = directory(root);
	const managedRoot = path.join(base, "session-data");
	const hasManaged = directory(managedRoot) && fs.readdirSync(managedRoot).length > 0;
	if (hasManaged && (!managed || hasFiles)) {
		throw new Error("Managed sheets found. Reopen this profile in its original LearnHarness build and export your sheets before switching storage.");
	}
	if (!hasFiles && managed) {
		if (![managed.read, managed.write, managed.delete].every(method => typeof method === "function")) throw invalid();
		return managed;
	}
	if (!hasFiles) fs.mkdirSync(root, { mode: 0o700 });
	return files(base, ctx.signal);
}
