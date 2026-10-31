import test from "node:test";
import assert from "node:assert/strict";
import { AntigravityOutput } from "../src/runners/antigravity-output.mjs";
import { AntigravityActivity } from "../src/runners/antigravity-activity.mjs";

const step = (activity, data) => activity.push({ event: "step_update", step_update: data });

test("Antigravity activity reports tool transitions once and ignores late active updates", () => {
  const events = [];
  const activity = new AntigravityActivity((event) => events.push(event));
  activity.push({ event: "init" });
  activity.push({ event: "init" });
  for (const state of ["ACTIVE", "ACTIVE", "DONE", "DONE", "ACTIVE"]) {
    step(activity, { step_index: 2, step_type: "tool", tool_name: "read_file", state });
  }
  step(activity, { step_index: 3, step_type: "tool", state: "DONE", tool_info: { name: "run_command", error: { message: "private error" } } });
  assert.deepEqual(events, [
    { type: "started", message: "Antigravity is preparing your request." },
    { type: "started", message: "Reading a file…" },
    { type: "completed", message: "Reading a file — completed." },
    { type: "failed", message: "Running a command — failed." },
  ]);
});

test("Antigravity activity never forwards reasoning, arguments, outputs, errors or unknown tool names", () => {
  const events = [];
  const activity = new AntigravityActivity((event) => events.push(event));
  for (const step_type of ["thinking", "reasoning", "agent_response", "tool", "checkpoint"]) {
    step(activity, { step_index: 1, step_type, state: "ACTIVE", text_delta: "private reasoning",
      tool_name: "private-tool-name", tool_info: { parameters: { key: "private-key" }, output: "private-output", error: { message: "private-error" } },
    });
  }
  assert.equal(events.length, 5);
  assert.doesNotMatch(JSON.stringify(events), /private/);
  assert.equal(events[0].message, "Thinking…");
  assert.equal(events[2].message, "Writing a response…");
  assert.equal(events[3].message, "Using a tool…");
});

test("Antigravity activity validates states, bounds deduplication and supports absent listeners", () => {
  const activity = new AntigravityActivity(() => {});
  for (let step_index = 0; step_index < 600; step_index++) {
    step(activity, { step_index, step_type: "tool", state: "DONE" });
  }
  assert.equal(activity.seen.size, 500);
  const ignored = new AntigravityActivity(() => assert.fail("unexpected activity"));
  for (const state of [undefined, "invalid", {}, "DONE"]) step(ignored, { step_type: "user_input", state });
  assert.doesNotThrow(() => new AntigravityActivity().push({ event: "init" }));
});

test("Antigravity activity is separate from streamed text and cannot become a final response", () => {
  const lines = [];
  const events = [];
  const output = new AntigravityOutput((line) => lines.push(line), undefined, (event) => events.push(event));
  for (const event of [
    { event: "init", conversation_id: "activity-session" },
    { event: "step_update", step_update: { step_index: 1, step_type: "tool", tool_name: "read_file", state: "ACTIVE" } },
    { event: "result", result: { status: "SUCCESS", response: "", conversation_id: "activity-session" } },
  ]) output.push(`${JSON.stringify(event)}\n`);
  assert.equal(events.length, 2);
  assert.deepEqual(lines, []);
  assert.throws(() => output.finish(), /no assistant response/);
});
