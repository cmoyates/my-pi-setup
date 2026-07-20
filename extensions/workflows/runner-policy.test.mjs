import assert from "node:assert/strict";
import test from "node:test";
import { applyWorkflowAgentPolicy } from "./runner.ts";

function sessionAt(percent) {
  const calls = [];
  const make = (name) => ({ name, execute: async () => { calls.push(name); return { content: [{ type: "text", text: "ok" }] }; } });
  return { session: { getContextUsage: () => ({ percent }), agent: { state: { tools: [make("read"), make("write"), make("structured_output"), make("subagent_spawn"), make("bg_list")] } } }, calls };
}
const policy = { allowedTools: ["read", "write", "structured_output"], excludeTools: ["subagent_spawn", "bg_list"], contextBudget: { softPercent: 22, hardPercent: 28, maximumPercent: 29.9, requireHandoffOnPause: true } };

test("mechanical allowlist removes nested-agent and background capabilities", () => {
  const { session } = sessionAt(1); applyWorkflowAgentPolicy(session, policy, () => {}); assert.deepEqual(session.agent.state.tools.map((tool) => tool.name), ["read", "write", "structured_output"]);
});

test("soft context boundary blocks another normal call but permits persistence and paused output", async () => {
  const { session, calls } = sessionAt(22); let trigger; applyWorkflowAgentPolicy(session, policy, (_percent, value) => { trigger = value; });
  await assert.rejects(session.agent.state.tools.find((tool) => tool.name === "read").execute(), /return status paused/); assert.equal(trigger, "soft");
  await session.agent.state.tools.find((tool) => tool.name === "write").execute(); await session.agent.state.tools.find((tool) => tool.name === "structured_output").execute(); assert.deepEqual(calls, ["write", "structured_output"]);
});

test("review and verification command policies block Pi fan-out and GitHub mutations", async () => {
  for (const [stagePolicy, command] of [["review", "gh pr merge 1"], ["review", "pi -p review"], ["review", "printenv"], ["review", "echo $GITHUB_TOKEN"], ["verification", "git commit -am nope"]]) {
    const { session } = sessionAt(1);
    session.agent.state.tools = [{ name: "bash", execute: async () => ({ content: [] }) }];
    applyWorkflowAgentPolicy(session, { allowedTools: ["bash"], stagePolicy }, () => {});
    await assert.rejects(session.agent.state.tools[0].execute("id", { command }), /blocked/);
  }
});

test("verification permits commands that write logs beneath the workflow state path", async () => {
  const { session, calls } = sessionAt(1); session.agent.state.tools = [{ name: "bash", execute: async () => { calls.push("bash"); return { content: [] }; } }];
  applyWorkflowAgentPolicy(session, { allowedTools: ["bash"], stagePolicy: "verification" }, () => {});
  await session.agent.state.tools[0].execute("id", { command: "uv run --frozen ty check > .git/pi-workflow/resolve-ready-issues/issues/33/ty.log" });
  assert.deepEqual(calls, ["bash"]);
});

test("verification file mutation is restricted to the workflow state root", async () => {
  const { session } = sessionAt(1); session.agent.state.tools = [{ name: "write", execute: async () => ({ content: [] }) }];
  applyWorkflowAgentPolicy(session, { allowedTools: ["write"], stagePolicy: "verification", stateRoot: "/repo/.git/pi-workflow", cwd: "/repo" }, () => {});
  await assert.rejects(session.agent.state.tools[0].execute("id", { path: "src/x.py" }), /restricted/);
  await session.agent.state.tools[0].execute("id", { path: "/repo/.git/pi-workflow/issues/7/verify.json" });
});

test("hard and absolute context boundaries prevent normal work below 30 percent", async () => {
  for (const [percent, expected] of [[28, "hard"], [29.9, "absolute"]]) {
    const { session } = sessionAt(percent); let trigger; applyWorkflowAgentPolicy(session, policy, (_percent, value) => { trigger = value; }); await assert.rejects(session.agent.state.tools[0].execute(), /Normal\/exploratory tools are disabled/); assert.equal(trigger, expected); assert(percent < 30);
  }
});
