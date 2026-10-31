import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createImageHarness } from "./helpers/image-test-harness.mjs";
import { JobRunner } from "../src/services/job-runner.mjs";
import { run, setAntigravitySpawnForTests } from "../src/runners/antigravity.mjs";
import { getRunner, SUPPORTED_PROVIDERS as runners } from "../src/runners/index.mjs";
import { getProviderMeta, SUPPORTED_PROVIDERS } from "../src/providers/catalog.mjs";
import { supportsNativeProviderSessions } from "../src/services/provider-thread-continuity.mjs";
import { parseAntigravityModels, discoverAntigravityModels } from "../src/providers/antigravity-discovery.mjs";
import { checkProviderConfiguration } from "../scripts/setup/provider.mjs";
import { loadConfig } from "../src/config.mjs";
import { getJobOutput } from "../src/services/job-output.mjs";

const post = (harness, url, payload) => harness.app.inject({ method: "POST", url, payload, headers: harness.headers });

test("Antigravity config resolves agy without inheriting a legacy Codex model", () => {
  const keys = ["AI_PROVIDER", "AI_MODEL", "CODEX_MODEL", "ANTIGRAVITY_BINARY"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.AI_PROVIDER = "antigravity";
    delete process.env.AI_MODEL;
    process.env.CODEX_MODEL = "codex-only-model";
    process.env.ANTIGRAVITY_BINARY = process.execPath;
    const config = loadConfig();
    assert.equal(config.runner.provider, "antigravity");
    assert.equal(config.runner.model, "");
    assert.equal(config.runner.binaries.antigravity, process.execPath);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test("Antigravity registry, setup, built-in authentication and model discovery use agy", async () => {
  assert.equal(getRunner("antigravity"), run);
  assert.deepEqual([...runners].sort(), [...SUPPORTED_PROVIDERS].sort());
  assert.equal(supportsNativeProviderSessions("antigravity"), true);
  assert.equal(getProviderMeta("antigravity").builtInAuth, true);
  assert.deepEqual(checkProviderConfiguration({ AI_PROVIDER: "antigravity" }), {
    provider: "antigravity", binaryKey: "ANTIGRAVITY_BINARY", configuredBinary: "agy",
  });
  const payload = JSON.stringify({ command: { name: "models", data: { models: [
    { id: "gemini-example-high", label: "Example High" }, { id: "custom-model", label: "Custom Model" },
  ] } } });
  const models = await discoverAntigravityModels({ runner: { binaries: { antigravity: "custom-agy" } } }, async (binary, args) => {
    assert.equal(binary, "custom-agy");
    assert.deepEqual(args, ["--output-format", "json", "models"]);
    return payload;
  });
  assert.deepEqual(models, [{ value: "gemini-example-high", label: "Example High" }, { value: "custom-model", label: "Custom Model" }]);
  assert.deepEqual(parseAntigravityModels("gemini-example-high\tExample High\ncustom-model\tCustom Model"), models);
  assert.deepEqual(parseAntigravityModels('{"models":[{"id":"--bad flag"}]}'), []);
  assert.deepEqual(parseAntigravityModels(""), []);
});

test("Antigravity approval lifecycle preserves isolated conversations and resumes exact native history", async () => {
  const harness = await createImageHarness({ mode: "interactive" });
  const calls = [];
  setAntigravitySpawnForTests((binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
    let input = "";
    child.stdin.on("data", (chunk) => { input += chunk; });
    child.stdin.on("finish", () => {
      const index = args.indexOf("--conversation");
      const conversation = index < 0 ? `conversation-${calls.length + 1}` : args[index + 1];
      calls.push({ binary, args, task: JSON.parse(input).message.content, conversation });
      child.stdout.write(`${JSON.stringify({ event: "step_update", step_update: {
        step_type: "agent_response", text_delta: "Done",
      } })}\n`);
      child.stdout.write(`${JSON.stringify({ event: "result", result: {
        status: "SUCCESS", response: "", conversation_id: conversation, usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      } })}\n`);
      child.emit("close", 0);
    });
    return child;
  });
  try {
    const runner = new JobRunner(harness);
    const catalog = (await harness.app.inject("/api/provider/catalog")).json();
    const provider = catalog.providers.find((entry) => entry.id === "antigravity");
    assert.equal(provider.supportsPlanMode, true);
    assert.equal(provider.defaultModel, "");
    assert.deepEqual(provider.reasoningEfforts.map((option) => option.value), ["low", "medium", "high"]);
    const selected = await post(harness, "/api/provider", { provider: "antigravity", model: "", reasoningEffort: "medium" });
    assert.equal(selected.statusCode, 200, selected.body);
    async function approved(task, threadId = "thread") {
      const created = (await post(harness, "/api/jobs", { task, threadId, projectName: "demo" })).json();
      assert.equal(created.status, "pending_approval");
      assert.equal((await post(harness, `/api/jobs/${created.jobId}/approve`, {})).statusCode, 200);
      runner.enqueue(harness.state.getJobById(created.jobId));
      await runner.queue;
      const job = harness.repository.getJobById(created.jobId);
      assert.equal(job.status, "completed", job.error);
      assert.equal(job.provider, "antigravity");
      assert.equal(job.summary, "Done");
      assert.equal(job.tokenTotal, 12);
    }
    await approved("Remember: apple");
    await approved("What did I ask you to remember?");
    assert.equal(calls[1].conversation, calls[0].conversation);
    assert.equal(calls[1].task, "What did I ask you to remember?");
    assert.equal(calls[0].binary, "agy");
    assert.equal(calls.every((call) => call.args.includes("--dangerously-skip-permissions")), true);
    assert.equal(harness.repository.getThreadProviderSession("thread", "antigravity").sessionId, calls[0].conversation);
    harness.repository.createThread({ id: "other", projectName: "demo", title: "Other" });
    await approved("A separate chat", "other");
    assert.notEqual(calls[2].conversation, calls[0].conversation);
    assert.equal(calls[2].args.includes("--conversation"), false);
    const pending = (await post(harness, "/api/jobs", { task: "Do not run", projectName: "demo", threadId: "thread" })).json();
    assert.equal((await post(harness, `/api/jobs/${pending.jobId}/deny`, {})).json().status, "denied");
    const retry = (await post(harness, `/api/jobs/${pending.jobId}/retry`, {})).json();
    assert.equal(retry.status, "pending_approval");
    assert.equal(calls.length, 3);
    const csrf = await harness.app.inject({ method: "POST", url: "/api/provider", payload: { provider: "antigravity" } });
    assert.equal(csrf.statusCode, 403);
  } finally { setAntigravitySpawnForTests(); await harness.close(); }
});

test("Antigravity permission failures persist the conversation for the next approved job", async () => {
  const harness = await createImageHarness({ mode: "interactive" });
  const calls = [];
  setAntigravitySpawnForTests((_binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
    child.stdin.on("finish", () => {
      calls.push(args);
      child.stdout.write(`${JSON.stringify({ event: "init", conversation_id: "blocked-session" })}\n`);
      child.stdout.write(`${JSON.stringify({ event: "step_update", step_update: {
        step_type: "tool", tool_info: { error: { type: "PERMISSION_DENIED", message: "permission check failed" } },
      } })}\n`);
      child.stdout.write(`${JSON.stringify({ event: "result", result: {
        status: "SUCCESS", response: "", conversation_id: "blocked-session",
      } })}\n`);
      child.emit("close", 0);
    });
    return child;
  });
  try {
    await post(harness, "/api/provider", { provider: "antigravity", model: "", reasoningEffort: "medium" });
    const runner = new JobRunner(harness);
    for (const task of ["Read the project", "Continue after reviewing permissions"]) {
      const created = (await post(harness, "/api/jobs", { task, projectName: "demo", threadId: "thread" })).json();
      await post(harness, `/api/jobs/${created.jobId}/approve`, {});
      runner.enqueue(harness.state.getJobById(created.jobId));
      await runner.queue;
      const job = harness.repository.getJobById(created.jobId);
      assert.equal(job.status, "failed");
      assert.match(job.error, /blocked a tool that requires permission/);
      assert.match(job.error, /agy --conversation blocked-session/);
      assert.equal(harness.repository.getThreadProviderSession("thread", "antigravity").sessionId, "blocked-session");
    }
    assert.equal(calls[0].includes("--conversation"), false);
    assert.equal(calls[1][calls[1].indexOf("--conversation") + 1], "blocked-session");
    assert.equal(calls.every((args) => args.includes("--dangerously-skip-permissions")), true);
  } finally { setAntigravitySpawnForTests(); await harness.close(); }
});

test("Antigravity publishes live activity before completion and persists ordered job events", async () => {
  const harness = await createImageHarness();
  let finish;
  let notifyStarted;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  setAntigravitySpawnForTests(() => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
    const send = (event) => child.stdout.write(`${JSON.stringify(event)}\n`);
    child.stdin.on("finish", () => {
      send({ event: "init", conversation_id: "live-session" });
      send({ event: "step_update", step_update: { step_index: 1, step_type: "tool", state: "ACTIVE", tool_name: "read_file", tool_info: { parameters: { Path: "private-path" } } } });
      finish = () => {
        send({ event: "step_update", step_update: { step_index: 1, step_type: "tool", state: "DONE", tool_name: "read_file" } });
        send({ event: "result", result: { status: "SUCCESS", response: "Final answer", conversation_id: "live-session" } });
        child.emit("close", 0);
      };
      notifyStarted();
    });
    return child;
  });
  try {
    await post(harness, "/api/provider", { provider: "antigravity", model: "", reasoningEffort: "medium" });
    const runner = new JobRunner(harness);
    const created = (await post(harness, "/api/jobs", { task: "Inspect the project", projectName: "demo", threadId: "thread" })).json();
    runner.enqueue(harness.state.getJobById(created.jobId));
    await started;
    assert.equal(harness.repository.getJobById(created.jobId).status, "running");
    assert.deepEqual(getJobOutput(created.jobId), ["Antigravity is preparing your request.", "Reading a file…"]);
    finish();
    finish = undefined;
    await runner.queue;
    const job = harness.repository.getJobById(created.jobId);
    assert.equal(job.status, "completed");
    assert.equal(job.summary, "Final answer");
    const events = harness.repository.listEventsAfter({ afterEventId: 0, limit: 200 }).filter((event) => event.jobId === created.jobId);
    const activity = events.filter((event) => event.eventType === "agent_log");
    assert.deepEqual(activity.map((event) => event.message), ["Antigravity is preparing your request.", "Reading a file…", "Reading a file — completed."]);
    assert.ok(activity.every((event) => event.createdAt && event.id < events.find((event) => event.eventType === "job_completed").id));
    assert.doesNotMatch(JSON.stringify(activity), /private-path/);
  } finally { finish?.(); setAntigravitySpawnForTests(); await harness.close(); }
});
