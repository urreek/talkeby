import { AntigravityActivity } from "./antigravity-activity.mjs";

const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;
const SESSION_ID = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;

export function antigravitySessionId(value) {
  return typeof value === "string" && SESSION_ID.test(value) ? value : "";
}

function tokens(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export class AntigravityOutput {
  constructor(onLine, onSessionId, onActivity) {
    this.onLine = onLine;
    this.onSessionId = onSessionId;
    this.activity = new AntigravityActivity(onActivity);
    this.buffer = "";
    this.sessionId = "";
    this.result = null;
    this.textSize = 0;
    this.responseChunks = [];
    this.permissionDenied = false;
  }

  saveSession(value) {
    const sessionId = antigravitySessionId(value);
    if (!sessionId || sessionId === this.sessionId) return;
    this.sessionId = sessionId;
    this.onSessionId?.(sessionId);
  }

  push(text) {
    this.buffer += text;
    let newline;
    while ((newline = this.buffer.indexOf("\n")) !== -1) {
      this.line(this.buffer.slice(0, newline));
      this.buffer = this.buffer.slice(newline + 1);
    }
    if (this.buffer.length > MAX_OUTPUT_CHARS) throw new Error("Antigravity output exceeded the supported event size.");
  }

  line(line) {
    if (!line.trim()) return;
    if (line.length > MAX_OUTPUT_CHARS) throw new Error("Antigravity output exceeded the supported event size.");
    let event;
    try { event = JSON.parse(line); }
    catch { throw new Error("Antigravity returned invalid streaming JSON. Update agy and retry."); }
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      throw new Error("Antigravity returned an invalid stream event. Update agy and retry.");
    }
    this.activity.push(event);
    if (event.event === "init") this.saveSession(event.conversation_id);
    if (event.event === "step_update" && event.step_update?.step_type === "tool") {
      const error = event.step_update.tool_info?.error;
      if (error && /permission|denied|approval required/i.test(`${error.type || ""} ${error.message || ""}`)) {
        this.permissionDenied = true;
      }
    }
    if (event.event === "step_update" && event.step_update?.step_type === "agent_response") {
      const delta = event.step_update.text_delta;
      if (typeof delta === "string" && delta) {
        this.textSize += delta.length;
        if (this.textSize > MAX_OUTPUT_CHARS) throw new Error("Antigravity response exceeded the supported size.");
        this.responseChunks.push(delta);
        this.onLine?.(delta);
      }
    }
    if (event.event === "result") {
      this.result = event.result;
      this.saveSession(event.result?.conversation_id);
    }
  }

  finish(stderr = "") {
    if (this.buffer.trim()) this.line(this.buffer);
    const result = this.result;
    if (!result || typeof result !== "object") throw new Error("Antigravity exited without a final result. Update agy and retry.");
    if (this.permissionDenied || /soft-denying tool confirmation|permission check failed|permission denied|tool.{0,80}(?:requires|needs) approval/i.test(stderr)) {
      throw new Error(`Antigravity blocked a tool that requires permission. Headless mode cannot show approval prompts. ${this.resumeGuidance()} Review the blocked tool there, or configure scoped permissions.allow rules in Antigravity before continuing in Talkeby. Earlier tool actions may already have completed.`);
    }
    if (result.status !== "SUCCESS") {
      throw new Error(`Antigravity ${String(result.status || "failed")}: ${String(result.error || "The run did not complete. Check agy authentication and permission rules.")}`);
    }
    const newSessionId = antigravitySessionId(result.conversation_id) || this.sessionId;
    if (!newSessionId) throw new Error("Antigravity returned no conversation ID; chat continuation cannot be saved. Update agy and retry.");
    const message = (typeof result.response === "string" && result.response.trim())
      || this.responseChunks.join("").trim();
    if (!message) throw new Error(`Antigravity returned no assistant response. A tool may require approval that headless mode cannot show. ${this.resumeGuidance()} Check the conversation in agy before retrying; tool actions may already have completed.`);
    const usage = result.usage;
    return {
      message, newSessionId,
      usage: usage && typeof usage === "object" ? {
        inputTokens: tokens(usage.input_tokens), outputTokens: tokens(usage.output_tokens),
        totalTokens: tokens(usage.total_tokens) || tokens(usage.input_tokens) + tokens(usage.output_tokens),
        costUsd: null,
      } : null,
    };
  }

  resumeGuidance() {
    return this.sessionId ? `On the host, run agy --conversation ${this.sessionId}.` : "Open agy on the host and inspect the conversation.";
  }
}
