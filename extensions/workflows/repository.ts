import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_HANDOFF_BYTES = 8 * 1024;
const MAX_RETURN_BYTES = 16 * 1024;
const ALLOWED_EXECUTABLES = new Set(["git", "gh"]);
const ALLOWED_GH_COMMANDS = new Set([
  "issue close", "issue comment", "issue create", "issue edit", "issue list", "issue view",
  "pr list", "pr merge", "pr view", "repo view",
]);
const FORBIDDEN_GH_INPUT_FLAGS = new Set(["--body-file", "--input", "--template-file"]);
const READ_ONLY_ISSUE_ENDPOINT = /^repos\/[^/]+\/[^/]+\/issues\/\d+$/;

export interface WorkflowHostOperation {
  name: string;
  input: unknown;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("operation input must be an object");
  return value as Record<string, unknown>;
}
function strings(value: unknown, field: string) {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(`${field} must be a string array`);
  return value as string[];
}
function text(value: unknown, field: string) {
  if (typeof value !== "string" || !value) throw new Error(`${field} must be a non-empty string`);
  return value;
}
function within(root: string, candidate: string) {
  const base = path.resolve(root); const target = path.resolve(candidate);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) throw new Error("path escapes workflow state root");
  return target;
}
async function gitDir(cwd: string) {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--git-dir"], { cwd, timeout: 10_000 });
  return path.resolve(cwd, stdout.trim());
}
export async function workflowStateRoot(cwd: string) {
  return path.join(await gitDir(cwd), "pi-workflow", "resolve-ready-issues");
}
async function atomicWrite(target: string, value: string) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temporary, value, { encoding: "utf8", mode: 0o600 });
  const handle = await fs.open(temporary, "r"); try { await handle.sync(); } finally { await handle.close(); }
  await fs.rename(temporary, target);
}
function excerpt(value: string, bytes = MAX_RETURN_BYTES) {
  const buffer = Buffer.from(value); return buffer.length <= bytes ? value : `${buffer.subarray(buffer.length - bytes).toString("utf8")}\n[bounded excerpt]`;
}
function validateGhArgs(args: string[]) {
  if (args[0] === "api") {
    if (args.length !== 2 || !READ_ONLY_ISSUE_ENDPOINT.test(args[1] ?? "")) throw new Error("gh api is restricted to a read-only issue endpoint");
    return;
  }
  if (!ALLOWED_GH_COMMANDS.has(`${args[0] ?? ""} ${args[1] ?? ""}`)) throw new Error("gh command is not allowlisted for workflows");
  if (args.some((arg) => FORBIDDEN_GH_INPUT_FLAGS.has(arg))) throw new Error("file-based gh input is not allowed for workflows");
  if (args.some((arg) => arg === "--repo" || arg === "-R" || arg === "--hostname")) throw new Error("gh repository and host overrides are not allowed for workflows");
}
function commandEnvironment(executable: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "", GH_HOST: process.env.GH_HOST ?? "" };
  if (executable === "gh" && process.env.GH_TOKEN) environment.GH_TOKEN = process.env.GH_TOKEN;
  return environment;
}

/** Narrow host capability for sandboxed workflow code: argv execution and state-root I/O only. */
export async function runWorkflowHostOperation(cwd: string, operation: WorkflowHostOperation) {
  const input = record(operation.input);
  const root = await workflowStateRoot(cwd);
  if (operation.name === "paths") return { root, statePath: path.join(root, "state.json") };
  if (operation.name === "read-json") {
    const target = within(root, text(input.path, "path"));
    try { return { exists: true, value: JSON.parse(await fs.readFile(target, "utf8")) }; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false };
      if (target === path.join(root, "state.json") && error instanceof SyntaxError) {
        const preserved = `${target}.corrupt-${Date.now()}`;
        await fs.rename(target, preserved);
        throw new Error(`stale-resume-state: corrupt state preserved at ${preserved}`);
      }
      throw error;
    }
  }
  if (operation.name === "write-json") {
    const target = within(root, text(input.path, "path"));
    const serialized = `${JSON.stringify(input.value, null, 2)}\n`;
    if (target !== path.join(root, "state.json") && Buffer.byteLength(serialized) > MAX_HANDOFF_BYTES) throw new Error("structured handoff exceeds 8 KB");
    await atomicWrite(target, serialized); return { path: target, bytes: Buffer.byteLength(serialized) };
  }
  if (operation.name === "clear-state") {
    await fs.rm(path.join(root, "state.json"), { force: true }); return { cleared: true };
  }
  if (operation.name === "exists") {
    const target = within(root, text(input.path, "path"));
    try { const info = await fs.stat(target); return { exists: true, bytes: info.size }; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false }; throw error; }
  }
  if (operation.name !== "exec") throw new Error(`unsupported workflow host operation: ${operation.name}`);
  const executable = text(input.command, "command");
  if (!ALLOWED_EXECUTABLES.has(executable)) throw new Error("workflow commands are restricted to argv-based git and gh");
  const args = strings(input.args, "args");
  if (args.some((arg) => arg.includes("\0"))) throw new Error("command arguments may not contain NUL");
  if (executable === "gh") validateGhArgs(args);
  const started = Date.now(); let stdout = "", stderr = "", exitCode = 0;
  try {
    const result = await execFileAsync(executable, args, { cwd, timeout: 180_000, maxBuffer: 16 * 1024 * 1024, env: commandEnvironment(executable) });
    stdout = result.stdout; stderr = result.stderr;
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string; code?: number };
    stdout = failure.stdout ?? ""; stderr = failure.stderr ?? failure.message; exitCode = typeof failure.code === "number" ? failure.code : 1;
  }
  const durationMs = Date.now() - started;
  const full = `${stdout}${stderr ? `\n[stderr]\n${stderr}` : ""}`;
  const digest = createHash("sha256").update(full).digest("hex");
  const logs = path.join(root, "logs"); await fs.mkdir(logs, { recursive: true });
  const logPath = path.join(logs, `${Date.now()}-${digest.slice(0, 12)}.log`); await fs.writeFile(logPath, full, "utf8");
  return { command: executable, args, exitCode, durationMs, logPath, logSha256: digest, stdout: excerpt(stdout), failureExcerpt: exitCode === 0 ? undefined : excerpt(stderr, 2048) };
}
