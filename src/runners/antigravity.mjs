import { StringDecoder } from "node:string_decoder";
import { spawnCompat } from "../lib/spawn-compat.mjs";
import { AntigravityOutput, antigravitySessionId } from "./antigravity-output.mjs";

let spawnImpl = spawnCompat;
export function setAntigravitySpawnForTests(spawn) { spawnImpl = spawn || spawnCompat; }

function safeError(error) {
  let message = String(error?.message || error || "Antigravity execution failed.");
  for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "APP_ACCESS_KEY"]) {
    const secret = process.env[key];
    if (secret) message = message.replaceAll(secret, "[redacted]");
  }
  return new Error(message.slice(0, 2000));
}

export function buildAntigravityArgs(config) {
  if (config.model && !/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(config.model)) throw new Error("Invalid Antigravity model slug. Choose a model listed by agy models.");
  if (config.sessionId && !antigravitySessionId(config.sessionId)) throw new Error("Invalid Antigravity conversation ID. Start a new chat.");
  if (config.reasoningEffort && !["low", "medium", "high"].includes(config.reasoningEffort)) {
    throw new Error("Antigravity reasoning effort must be low, medium, or high.");
  }
  // Talkeby-launched runs are unattended; authorize tools for this CLI process only.
  const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands", "--dangerously-skip-permissions",
    "--print-timeout", `${config.timeoutMs || 900_000}ms`, "--mode", config.planMode ? "plan" : "accept-edits"];
  if (config.model) args.push("--model", config.model);
  if (config.reasoningEffort) args.push("--effort", config.reasoningEffort);
  if (config.sessionId) args.push("--conversation", config.sessionId);
  return args;
}

class AntigravityProcess {
  constructor(config) {
    this.config = config;
    this.args = buildAntigravityArgs(config);
    this.output = new AntigravityOutput(config.onLine, config.onSessionId, config.onActivity);
    this.decoder = new StringDecoder("utf8");
    this.stderr = "";
    this.settled = false;
    this.closed = false;
    this.abort = () => this.stop(new Error("Run cancelled by user."));
  }

  start(resolve, reject) {
    this.resolve = resolve;
    this.reject = reject;
    this.child = spawnImpl(this.config.binary || "agy", this.args, {
      cwd: this.config.workdir, stdio: ["pipe", "pipe", "pipe"], env: process.env,
    });
    this.timeout = setTimeout(() => this.stop(new Error("Antigravity execution timed out.")), this.config.timeoutMs || 900_000);
    this.listen();
    this.config.signal?.addEventListener("abort", this.abort, { once: true });
    if (this.config.signal?.aborted) { this.abort(); return; }
    // Keep user text off command lines and out of Windows shell interpolation.
    try { this.child.stdin.end(`${JSON.stringify({ event: "user", message: { content: String(this.config.task || "") } })}\n`); }
    catch { this.stop(new Error("Could not send the task to Antigravity. Check agy installation and authentication.")); }
  }

  listen() {
    this.child.stdout?.on("data", (chunk) => {
      if (this.settled) return;
      try { this.output.push(this.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))); }
      catch (error) { this.stop(error); }
    });
    this.child.stderr?.on("data", (chunk) => { this.stderr = (this.stderr + chunk.toString()).slice(-8000); });
    this.child.on("error", (error) => this.finish(error.code === "ENOENT"
      ? new Error("Antigravity CLI was not found. Install agy or set ANTIGRAVITY_BINARY to its executable path.") : error));
    this.child.stdin?.on("error", () => this.stop(new Error("Could not send the task to Antigravity. Check agy installation and authentication.")));
    this.child.on("close", (code) => this.close(code));
  }

  close(code) {
    this.closed = true;
    clearTimeout(this.killTimer);
    if (this.settled) return;
    try {
      this.output.push(this.decoder.end());
      const result = this.output.finish(this.stderr);
      if (code !== 0) throw new Error(`Antigravity exited with code ${code ?? "unknown"}. ${this.stderr.trim()}`);
      this.finish(null, result);
    } catch (error) {
      const auth = /authentication required|not authenticated|sign.in|log.in/i.test(this.stderr);
      this.finish(auth ? new Error("Antigravity sign-in is required. Run agy in a terminal on this machine, sign in, then retry.") : error);
    }
  }

  finish(error, value) {
    if (this.settled) return;
    this.settled = true;
    clearTimeout(this.timeout);
    this.config.signal?.removeEventListener("abort", this.abort);
    if (error) this.reject(safeError(error));
    else this.resolve(value);
  }

  stop(error) {
    if (this.settled) return;
    this.finish(error);
    this.child.kill("SIGTERM");
    if (!this.closed) {
      this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), 1500);
      this.killTimer.unref();
    }
  }
}

export async function run(config) {
  if (config.signal?.aborted) throw new Error("Run cancelled by user.");
  const execution = new AntigravityProcess(config);
  return new Promise((resolve, reject) => execution.start(resolve, reject));
}
