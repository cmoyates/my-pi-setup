import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "context-window";
const UNKNOWN = "context: ?%";

type UsageSnapshot = {
	tokens: number;
	window: number;
	percent: number;
	remaining: number;
};

function getSnapshot(ctx: ExtensionContext): UsageSnapshot | undefined {
	const usage = ctx.getContextUsage();
	if (!usage || usage.tokens === null || usage.percent === null || usage.contextWindow <= 0) return undefined;

	const tokens = Math.max(0, usage.tokens);
	const window = usage.contextWindow;
	const percent = Math.min(999, Math.max(0, usage.percent));
	return {
		tokens,
		window,
		percent,
		remaining: Math.max(0, window - tokens),
	};
}

function formatPercent(percent: number): string {
	return percent >= 10 ? `${percent.toFixed(0)}%` : `${percent.toFixed(1)}%`;
}

function formatInt(value: number): string {
	return Math.round(value).toLocaleString();
}

function updateStatus(ctx: ExtensionContext): UsageSnapshot | undefined {
	const snapshot = getSnapshot(ctx);
	if (!snapshot) {
		ctx.ui.setStatus(STATUS_KEY, UNKNOWN);
		return undefined;
	}

	ctx.ui.setStatus(
		STATUS_KEY,
		`context: ${formatPercent(snapshot.percent)} (${formatInt(snapshot.tokens)}/${formatInt(snapshot.window)})`,
	);
	return snapshot;
}

function awarenessText(snapshot: UsageSnapshot | undefined): string {
	if (!snapshot) {
		return "Current context window usage is unknown for this turn.";
	}

	return [
		"Current context window usage for this turn:",
		`- Used: ${formatPercent(snapshot.percent)} (${formatInt(snapshot.tokens)} of ${formatInt(snapshot.window)} tokens).`,
		`- Remaining: ${formatInt(snapshot.remaining)} tokens.`,
		"Use this percentage as situational awareness when deciding whether to summarize, compact, or avoid loading large files.",
	].join("\n");
}

export default function contextWindowAwareness(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		updateStatus(ctx);
	});

	pi.on("model_select", async (_event, ctx) => {
		updateStatus(ctx);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const snapshot = updateStatus(ctx);
		return {
			systemPrompt: `${event.systemPrompt}\n\n${awarenessText(snapshot)}`,
		};
	});

	pi.on("turn_start", async (_event, ctx) => {
		updateStatus(ctx);
	});

	pi.on("message_end", async (_event, ctx) => {
		updateStatus(ctx);
	});

	pi.registerCommand("context-usage", {
		description: "Show current context window usage percentage",
		handler: async (_args, ctx) => {
			const snapshot = updateStatus(ctx);
			if (!snapshot) {
				ctx.ui.notify("Context usage is unavailable for the current model/session.", "info");
				return;
			}

			ctx.ui.notify(
				`Context window: ${formatPercent(snapshot.percent)} used (${formatInt(snapshot.tokens)}/${formatInt(snapshot.window)} tokens, ${formatInt(snapshot.remaining)} remaining)`,
				"info",
			);
		},
	});
}
