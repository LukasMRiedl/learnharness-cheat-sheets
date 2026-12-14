import type { PluginBackendContext } from "learnharness-plugin-api";

export const UNSUPPORTED = "Session Cheat Sheets requires a LearnHarness development build with #1423 (formatted selections), #1424 (session-scoped storage) and #1401 (assistant-answer actions). The current official app is not supported.";

export function requireSessionData(ctx: PluginBackendContext) {
	const data = ctx.sessionData;
	if (!data || typeof data.read !== "function" || typeof data.write !== "function" || typeof data.delete !== "function") {
		throw new Error(UNSUPPORTED);
	}
	return data;
}
