import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { run, buildAntigravityArgs, setAntigravitySpawnForTests } from "../src/runners/antigravity.mjs";
import { AntigravityOutput } from "../src/runners/antigravity-output.mjs";

const session = "12345678-1111-4222-8333-123456789abc";
const success = { conversation_id: session, status: "SUCCESS", response: "Finished 🦊", usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 } };
const event = (event, payload) => `${JSON.stringify({ event, ...payload })}\n`;

function mockSpawn(t, handler) {
  const calls = [];
  setAntigravitySpawnForTests((binary, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.killed = [];
    child.kill = (signal) => { child.killed.push(signal); queueMicrotask(() => child.emit("close", null)); };
    const call = { binary, args, options, child, input: "" };
    calls.push(call);
    child.stdin.on("data", (chunk) => { call.input += chunk; });
    child.stdin.on("finish", () => queueMicrotask(() => handler?.(call)));
    return child;
  });
  t.after(() => setAntigravitySpawnForTests());
  return calls;
}

test("Antigravity streams split UTF-8/JSON, sends task over stdin, and returns exact usage and conversation", async (t) => {
  const task = 'Fix this\n" & echo unsafe $(not-a-command)';
  const lines = [];
  const calls = mockSpawn(t, ({ child }) => {
    const output = Buffer.from(event("init", { conversation_id: session })
      + event("step_update", { step_update: { step_type: "tool", tool_info: { output: "private tool output" } } })
      + event("step_update", { step_update: { step_type: "agent_response", text_delta: "Finished 🦊" } })
      + event("result", { result: success }).trimEnd());
    for (let index = 0; index < output.length; index += 3) child.stdout.write(output.subarray(index, index + 3));
    child.emit("close", 0);
  });
  const result = await run({ task, workdir: "/workspace", model: "gemini-example", reasoningEffort: "high", timeoutMs: 5000, onLine: (line) => lines.push(line) });
  assert.equal(result.message, success.response);
  assert.equal(result.newSessionId, session);
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 5, totalTokens: 17, costUsd: null });
  assert.deepEqual(lines, ["Finished 🦊"]);
  assert.equal(calls[0].binary, "agy");
  assert.equal(calls[0].options.cwd, "/workspace");
  assert.equal(calls[0].args.includes(task), false);
  assert.equal(calls[0].args.includes("--dangerously-skip-permissions"), false);
  assert.deepEqual(JSON.parse(calls[0].input), { event: "user", message: { content: task } });
});

test("Antigravity uses exact conversation IDs and plan/effort flags without global latest-session resume", () => {
  const args = buildAntigravityArgs({ sessionId: session, planMode: true, reasoningEffort: "medium", timeoutMs: 5000 });
  assert.equal(args[args.indexOf("--conversation") + 1], session);
  assert.equal(args[args.indexOf("--mode") + 1], "plan");
  assert.equal(args[args.indexOf("--effort") + 1], "medium");
  assert.equal(args.includes("--continue"), false);
  assert.throws(() => buildAntigravityArgs({ sessionId: "--continue" }), /Invalid.*conversation/);
  assert.throws(() => buildAntigravityArgs({ reasoningEffort: "xhigh" }), /reasoning effort/);
  assert.throws(() => buildAntigravityArgs({ model: "model & echo injected" }), /Invalid.*model slug/);
});

for (const status of ["ERROR", "CANCELED", "INTERRUPTED", "WAITING", "RUNNING", "INVALID"]) {
  test(`Antigravity ${status} results cannot become successful jobs`, async (t) => {
    mockSpawn(t, ({ child }) => {
      child.stdout.write(event("result", { result: { ...success, status, error: "Cannot complete this run." } }));
      child.emit("close", 0);
    });
    await assert.rejects(run({ task: "test", timeoutMs: 1000 }), new RegExp(status));
  });
}

test("Antigravity timeout and cancellation terminate the process and release abort listeners", async (t) => {
  const calls = mockSpawn(t, () => {});
  await assert.rejects(run({ task: "wait", timeoutMs: 10 }), /timed out/);
  assert.deepEqual(calls[0].child.killed, ["SIGTERM"]);
  const controller = new AbortController();
  const running = run({ task: "cancel", timeoutMs: 1000, signal: controller.signal });
  controller.abort();
  await assert.rejects(running, /cancelled/);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.deepEqual(calls[1].child.killed, ["SIGTERM"]);
  await assert.rejects(run({ task: "never launch", signal: controller.signal }), /cancelled/);
  assert.equal(calls.length, 2);
});

test("Antigravity reports installation, authentication, malformed output, and interrupted process failures", async (t) => {
  let mode = "missing";
  mockSpawn(t, ({ child }) => {
    if (mode === "missing") child.emit("error", Object.assign(new Error("missing"), { code: "ENOENT" }));
    else if (mode === "auth") { child.stderr.write("authentication required"); child.emit("close", 1); }
    else if (mode === "invalid") child.stdout.write("not json\n");
    else if (mode === "signal") { child.stdout.write(event("result", { result: success })); child.emit("close", null); }
    else child.emit("close", 0);
  });
  for (const [value, expected] of [["missing", /ANTIGRAVITY_BINARY/], ["auth", /sign-in/], ["invalid", /invalid streaming JSON/], ["empty", /without a final result/], ["signal", /exited with code unknown/]]) {
    mode = value;
    await assert.rejects(run({ task: "test", timeoutMs: 1000 }), expected);
  }
});

test("Antigravity rejects oversized events and redacts environment secrets from persisted errors", async (t) => {
  assert.throws(() => new AntigravityOutput().push("x".repeat(4 * 1024 * 1024 + 1)), /event size/);
  assert.throws(() => new AntigravityOutput().push("null\n"), /invalid stream event/);
  const previous = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-only-secret-value";
  t.after(() => { if (previous === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = previous; });
  mockSpawn(t, ({ child }) => {
    child.stdout.write(event("result", { result: { ...success, status: "ERROR", error: `key=${process.env.GEMINI_API_KEY}` } }));
    child.emit("close", 1);
  });
  await assert.rejects(run({ task: "test", timeoutMs: 1000 }), (error) => {
    assert.match(error.message, /\[redacted\]/);
    assert.doesNotMatch(error.message, /test-only-secret-value/);
    return true;
  });
});

test("Antigravity protocol works through real noninteractive child-process pipes and EOF", async (t) => {
  const script = `let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => { input += chunk; });
    process.stdin.on('end', () => { const prompt = JSON.parse(input).message.content;
      console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'pipe-test-session',response:prompt}})); });`;
  setAntigravitySpawnForTests((_binary, _args, options) => spawn(process.execPath, ["--input-type=module", "-e", script], options));
  t.after(() => setAntigravitySpawnForTests());
  const result = await run({ task: "A real pipe 🦊\nwith a second line", timeoutMs: 5000 });
  assert.equal(result.message, "A real pipe 🦊\nwith a second line");
  assert.equal(result.newSessionId, "pipe-test-session");
});
