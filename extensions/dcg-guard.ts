import { spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const dcgBinary = process.env.DCG_BIN ?? "dcg";

interface DcgDecision {
  blocked: boolean;
  reason?: string;
}

function checkCommand(command: string): Promise<DcgDecision> {
  return new Promise((resolve) => {
    const child = spawn(
      dcgBinary,
      ["--robot", "test", command],
      {
        stdio: ["ignore", "pipe", "ignore"],
      },
    );

    let stdout = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });

    // Fail open if dcg cannot be started.
    child.once("error", () => {
      resolve({ blocked: false });
    });

    child.once("close", (exitCode) => {
      if (exitCode !== 1) {
        // 0 means allowed.
        // 3 or higher means DCG itself encountered an error.
        resolve({ blocked: false });
        return;
      }

      let reason = "Blocked by Destructive Command Guard.";

      try {
        const result = JSON.parse(stdout) as {
          reason?: string;
          rule_id?: string;
          remediation?: string;
        };

        if (result.reason) {
          reason = result.reason;
        }

        if (result.rule_id) {
          reason += ` [${result.rule_id}]`;
        }

        if (result.remediation) {
          reason += `\n${result.remediation}`;
        }
      } catch {
        // Keep the generic reason if DCG returned malformed output.
      }

      resolve({
        blocked: true,
        reason,
      });
    });
  });
}

export default function registerDcgGuard(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash") {
      return;
    }

    const command =
      typeof event.input?.command === "string"
        ? event.input.command
        : "";

    if (!command.trim()) {
      return;
    }

    const decision = await checkCommand(command);

    if (decision.blocked) {
      return {
        block: true,
        reason: decision.reason,
      };
    }
  });
}