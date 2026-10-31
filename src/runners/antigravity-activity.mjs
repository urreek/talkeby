const TOOL_LABELS = new Map([
  ["read_file", "Reading a file"],
  ["list_directory", "Listing files"],
  ["search_files", "Searching files"],
  ["grep_search", "Searching code"],
  ["run_command", "Running a command"],
  ["write_file", "Writing a file"],
  ["write_to_file", "Writing a file"],
  ["edit_file", "Editing a file"],
  ["search_web", "Searching the web"],
  ["manage_task", "Updating the task plan"],
  ["invoke_subagent", "Working with a subagent"],
]);

// Only emit public activity summaries. Tool arguments, output and reasoning text
// can contain secrets or private context and must not enter the progress feed.
export class AntigravityActivity {
  constructor(onActivity) {
    this.onActivity = onActivity;
    this.seen = new Map();
  }

  push(event) {
    if (!this.onActivity) return;
    if (event.event === "init") {
      this.emit("init", "started", "Antigravity is preparing your request.");
      return;
    }
    const step = event.event === "step_update" ? event.step_update : null;
    if (!step || !["ACTIVE", "DONE"].includes(step.state)) return;
    const index = Number.isSafeInteger(step.step_index) && step.step_index >= 0 ? step.step_index : "current";
    const key = `${step.step_type}:${index}`;
    if (step.step_type === "tool") {
      const label = TOOL_LABELS.get(step.tool_name || step.tool_info?.name) || "Using a tool";
      const phase = step.state === "ACTIVE" ? "started" : step.tool_info?.error ? "failed" : "completed";
      const message = phase === "started" ? `${label}…` : `${label} — ${phase}.`;
      this.emit(key, phase, message);
    } else if (step.state === "ACTIVE" && step.step_type === "agent_response") {
      this.emit(key, "responding", "Writing a response…");
    } else if (step.state === "ACTIVE" && ["thinking", "reasoning"].includes(step.step_type)) {
      this.emit(key, "thinking", "Thinking…");
    } else if (step.step_type === "checkpoint") {
      this.emit(key, "checkpoint", step.state === "DONE" ? "Progress saved." : "Saving progress…");
    }
  }

  emit(key, type, message) {
    if (this.seen.get(key) === type) return;
    // A late ACTIVE update cannot move a completed tool backwards.
    if (["completed", "failed"].includes(this.seen.get(key))) return;
    this.seen.set(key, type);
    if (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value);
    this.onActivity({ type, message });
  }
}
