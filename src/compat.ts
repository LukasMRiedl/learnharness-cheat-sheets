// Optional public additions from LearnHarness main b7e133f7. Runtime capability
// checks keep the shipped 0.8.0 SDK the baseline, not a fork-specific SDK.
import type { PluginFrontendContext, PluginPageActionContext, PluginSurfaceTarget } from "learnharness-plugin-api";

type Session = Extract<PluginPageActionContext, { surface: "session" }>;
export interface Panel { open(target: PluginSurfaceTarget): void; dispose(): void }
export interface Selection {
	signal: AbortSignal; sessionId: string; kind: Session["kind"];
	surfaceTarget: PluginSurfaceTarget; text: string; markdown?: string;
}
export interface Enhancements {
	registerSidePanel?(panel: {
		id: string; title: string;
		mount(slot: HTMLElement, context: (Session | { surface: "plugin-view" | "home" | "draft" }) & { signal: AbortSignal }): void | (() => void);
	}): Panel;
	registerSelectionAction?(action: {
		id: string; name: string; icon: string; run(selection: Selection): Promise<void>;
	}): () => void;
	registerTopBarItem?(item: {
		id: string; label: string; width: number; sessions: Session["kind"][];
		mount(slot: HTMLElement, context: {
			signal: AbortSignal; surfaceTarget: PluginSurfaceTarget; readContext(): PluginPageActionContext | undefined;
		}): void | (() => void);
	}): () => void;
}
export type Frontend = PluginFrontendContext & Enhancements;
