import type { PluginFrontendContext, PluginSelection, PluginSidePanelRegistration } from "learnharness-plugin-api";

type Source = Pick<PluginSelection, "signal" | "sessionId" | "kind" | "surfaceTarget">;

// The host has no toast API. Temporarily reuse the opener's space; never
// attach to the transcript or hold onto a selection's text after the write.
export function selectionReceipt(
	ctx: PluginFrontendContext,
	panel: PluginSidePanelRegistration,
	setVisible: (visible: boolean) => void,
) {
	let dismiss: (() => void) | undefined;

	function show({ signal, sessionId, kind, surfaceTarget }: Source) {
		if (signal.aborted || ctx.signal.aborted || !ctx.registerTopBarItem) return;
		dismiss?.();
		const lifetime = AbortSignal.any([signal, ctx.signal]);
		let unregister: (() => void) | undefined;
		let timer: ReturnType<typeof setTimeout>;
		const current = () => dismiss === finish && !lifetime.aborted;
		function finish() {
			if (dismiss !== finish) return;
			dismiss = undefined;
			clearTimeout(timer);
			lifetime.removeEventListener("abort", finish);
			unregister?.();
			setVisible(false);
		}
		function expire() {
			clearTimeout(timer);
			if (current()) timer = setTimeout(finish, 6000);
		}

		dismiss = finish;
		lifetime.addEventListener("abort", finish, { once: true });
		setVisible(true);
		expire();
		try {
			unregister = ctx.registerTopBarItem({
				id: "cheat-sheet-added", label: "Cheat sheet", width: 108, sessions: [kind],
				mount(slot, context) {
					if (!current() || context.signal.aborted || context.surfaceTarget !== surfaceTarget) return;
					const row = slot.ownerDocument.createElement("span");
					row.className = "lh-session-cheat-sheets-added";
					const status = slot.ownerDocument.createElement("span");
					status.setAttribute("role", "status");
					const open = slot.ownerDocument.createElement("button");
					open.type = "button";
					open.textContent = "Open";
					open.title = "Open cheat sheet";
					open.setAttribute("aria-label", open.title);
					row.append(status, " · ", open);
					slot.append(row);
					queueMicrotask(() => { if (current() && !context.signal.aborted) status.textContent = "Added"; });
					open.onclick = () => {
						if (!current() || context.signal.aborted) return;
						const page = context.readContext();
						try {
							if (page?.surface === "session" && page.surfaceTarget === surfaceTarget &&
								page.sessionId === sessionId && page.kind === kind) panel.open(surfaceTarget);
						} finally { finish(); }
					};

					// Don't take the action away under the user's pointer or keyboard
					// focus. The host can move this slot into and out of its More menu.
					let hover = false, focus = false;
					const sync = () => {
						if (hover || focus) clearTimeout(timer);
						else expire();
					};
					row.onpointerenter = () => { hover = true; sync(); };
					row.onpointerleave = () => { hover = false; sync(); };
					open.onfocus = () => { focus = true; sync(); };
					open.onblur = () => { focus = false; sync(); };
					return () => {
						open.onclick = open.onfocus = open.onblur = null;
						row.onpointerenter = row.onpointerleave = null;
						row.remove();
						if (hover || focus) expire();
					};
				},
			});
		} catch {
			// A chrome registration failure must not make a committed append look
			// like a failed write and invite the user to add the same passage twice.
			finish();
		}
	}
	return { show, clear: () => dismiss?.() };
}
