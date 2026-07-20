import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runWorkflowHostOperation } from "./repository.ts";

test("host adapter uses argv execution, durable logs, and state-root-only atomic JSON", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "workflow-repo-")); execFileSync("git", ["init", "-q"], { cwd });
  const paths = await runWorkflowHostOperation(cwd, { name: "paths", input: {} });
  const receipt = await runWorkflowHostOperation(cwd, { name: "exec", input: { command: "git", args: ["status", "--porcelain=v1"] } });
  assert.equal(receipt.exitCode, 0); assert.equal(await readFile(receipt.logPath, "utf8"), ""); assert.match(receipt.logSha256, /^[0-9a-f]{64}$/);
  await runWorkflowHostOperation(cwd, { name: "write-json", input: { path: paths.statePath, value: { schemaVersion: 1 } } });
  assert.deepEqual((await runWorkflowHostOperation(cwd, { name: "read-json", input: { path: paths.statePath } })).value, { schemaVersion: 1 });
  await assert.rejects(runWorkflowHostOperation(cwd, { name: "write-json", input: { path: "/tmp/escape.json", value: {} } }), /escapes/);
  await assert.rejects(runWorkflowHostOperation(cwd, { name: "exec", input: { command: "sh", args: ["-c", "echo bad"] } }), /restricted/);
});

test("host adapter gives GH_TOKEN only to allowlisted gh commands", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "workflow-repo-")); execFileSync("git", ["init", "-q"], { cwd });
  const bin = join(cwd, "bin"); await mkdir(bin);
  const fakeGh = join(bin, "gh");
  await writeFile(fakeGh, "#!/bin/sh\n[ \"$GH_TOKEN\" = \"workflow-test-token\" ] && printf authenticated\n", "utf8");
  await chmod(fakeGh, 0o700);

  const previousPath = process.env.PATH; const previousToken = process.env.GH_TOKEN;
  process.env.PATH = `${bin}:${previousPath ?? ""}`; process.env.GH_TOKEN = "workflow-test-token";
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    if (previousToken === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = previousToken;
  });

  const receipt = await runWorkflowHostOperation(cwd, { name: "exec", input: { command: "gh", args: ["repo", "view", "--json", "nameWithOwner"] } });
  assert.equal(receipt.exitCode, 0); assert.equal(receipt.stdout, "authenticated");
  await assert.rejects(runWorkflowHostOperation(cwd, { name: "exec", input: { command: "gh", args: ["auth", "token"] } }), /not allowlisted/);
  await assert.rejects(runWorkflowHostOperation(cwd, { name: "exec", input: { command: "gh", args: ["api", "repos/o/r/issues/1", "--method", "DELETE"] } }), /read-only issue endpoint/);
  await assert.rejects(runWorkflowHostOperation(cwd, { name: "exec", input: { command: "gh", args: ["issue", "create", "--body-file", "/proc/self/environ"] } }), /file-based gh input/);
});
