import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

function expandHome(path: string): string {
	if (path === "~") {
		return homedir();
	}

	if (path.startsWith("~/")) {
		return resolve(homedir(), path.slice(2));
	}

	return path;
}

function resolveTargetCwd(input: string, currentCwd: string): string {
	const expanded = expandHome(input.trim());
	return resolve(currentCwd, expanded);
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("cd", {
		description: "Change Pi's working directory by starting a new session there",
		handler: async (args, ctx) => {
			const targetArg = args.trim() || "~";
			const targetCwd = resolveTargetCwd(targetArg, ctx.cwd);

			if (!existsSync(targetCwd)) {
				ctx.ui.notify(`Directory does not exist: ${targetCwd}`, "error");
				return;
			}

			if (!statSync(targetCwd).isDirectory()) {
				ctx.ui.notify(`Not a directory: ${targetCwd}`, "error");
				return;
			}

			const sessionManager = SessionManager.create(targetCwd);
			const sessionFile = sessionManager.getSessionFile();
			const header = sessionManager.getHeader();

			if (!sessionFile || !header) {
				ctx.ui.notify("Could not create session for target directory", "error");
				return;
			}

			mkdirSync(dirname(sessionFile), { recursive: true });
			writeFileSync(sessionFile, `${JSON.stringify(header)}\n`, "utf8");

			await ctx.switchSession(sessionFile, {
				withSession: async (nextCtx) => {
					nextCtx.ui.notify(`Changed directory to ${targetCwd}`, "info");
				},
			});
		},
	});
}
