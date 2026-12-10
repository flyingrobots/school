// The agent chain (RFC 1 proposal 4). Each agent is a command template the learner wrote. They
// are tried in order, a hierarchy of fallbacks: an agent that is missing, disabled, fails, times
// out, or returns output that does not match the requested schema hands over to the next one.
// Every attempt is reported, so the server can keep the whole record.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { validate, type Schema } from "./schema.ts";
import { TemplateError, expand, splitCommand, usesPlaceholder } from "./template.ts";

export const OUTPUTS = ["text", "claude-json", "claude-stream-json"] as const;
export type OutputKind = (typeof OUTPUTS)[number];

export type Agent = { name: string; argv: string[]; output: OutputKind; timeoutMs: number; enabled: boolean };
/** The agents that answer a learner's question (RFC 6 §5.4): a list of their own, with their own timeout. */
export type AskConfig = { timeoutMs: number; agents: Agent[] };
/** The agents that draft a course (RFC 9 §5.1): a list of their own, with their own timeout. */
export type AuthorConfig = { timeoutMs: number; agents: Agent[] };
/**
 * How a teach agent gets School's tools (RFC 11 Table 5.6): `none`, or MCP the way its CLI takes it,
 * `claude` (a per-run mcp.json) or `codex` (`-c mcp_servers.school.*` and the key in its environment).
 */
export type TeachTools = "none" | "claude" | "codex";
/** A teach agent: an agent with a prompt budget of its own and a way to get School's tools. */
export type TeachAgent = Agent & { maxPromptChars: number; tools: TeachTools };
/** The agents that run a teacher turn (RFC 11 §5.5): a list of their own, with their own timeout. */
export type TeachConfig = { timeoutMs: number; agents: TeachAgent[] };
export type BridgeConfig = { timeoutMs: number; agents: Agent[]; ask: AskConfig | null; author: AuthorConfig | null; teach: TeachConfig | null };

/** A teach agent's prompt budget when it sets none: the bridge's MAX_PROMPT (RFC 11 §5.2). */
export const TEACH_MAX_PROMPT = 200_000;

const MAX_OUTPUT = 1024 * 1024;
const TAIL = 4000;

export class BridgeConfigError extends Error {}

/** Parse and check a configuration object (the parsed bridge.json). Throws BridgeConfigError. */
export function loadConfig(raw: unknown): BridgeConfig {
  if (typeof raw !== "object" || raw === null) fail("the configuration must be a JSON object");
  const o = raw as Record<string, unknown>;
  const timeoutMs = seconds(o.timeout_seconds, 180, "");
  const agents = agentList(o.agents, timeoutMs, "agents", "agent");
  return { timeoutMs, agents, ask: list(o, "ask", 90), author: list(o, "author", 900), teach: teachList(o) };
}

const fail = (m: string): never => { throw new BridgeConfigError(m); };

/** The `ask`, `author` or `teach` list, if the file has one: its own timeout (default `fallback` seconds) and agents. */
function list(o: Record<string, unknown>, key: "ask" | "author" | "teach", fallback: number): AskConfig | null {
  const v = o[key];
  if (v === undefined) return null;
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(`"${key}" must be an object, like { "timeout_seconds": ${fallback}, "agents": [...] }`);
  const l = v as Record<string, unknown>;
  const timeoutMs = seconds(l.timeout_seconds, fallback, `${key}: `);
  return { timeoutMs, agents: agentList(l.agents, timeoutMs, key, `${key} agent`) };
}

/**
 * The `teach` list, if the file has one (RFC 11 §5.2 and Table 5.6): its own timeout (default 180
 * seconds), and for each agent a prompt budget, `max_prompt_chars` (default TEACH_MAX_PROMPT), and
 * `tools`, `mcp` or `none` (default `none`: an agent gets School's tools only when declared). The
 * bridge gives MCP to a claude or a codex command, each the way its CLI takes it, and to no other.
 */
function teachList(o: Record<string, unknown>): TeachConfig | null {
  const l = list(o, "teach", 180);
  if (l === null) return null;
  const raw = (o.teach as { agents: Record<string, unknown>[] }).agents;
  return { timeoutMs: l.timeoutMs, agents: l.agents.map((a, i): TeachAgent => {
    const x = raw[i]!;
    const what = `teach agent "${a.name}"`;
    const max = x.max_prompt_chars ?? TEACH_MAX_PROMPT;
    if (typeof max !== "number" || !Number.isInteger(max) || max < 1_000 || max > 1_000_000) fail(`${what}: max_prompt_chars must be an integer from 1000 to 1000000`);
    const tools = x.tools ?? "none";
    if (tools !== "mcp" && tools !== "none") fail(`${what}: tools must be "mcp" or "none"`);
    const program = basename(a.argv[0]!);
    if (tools === "mcp" && program !== "claude" && program !== "codex") fail(`${what}: "tools": "mcp" is for a claude or codex command, which the bridge gives School's tools the way each takes them; this one runs ${program}, so set "tools": "none"`);
    return { ...a, maxPromptChars: max as number, tools: tools === "none" ? "none" : program === "claude" ? "claude" : "codex" };
  }) };
}

/** A timeout in seconds, from 1 to 900, as milliseconds; `fallback` when it is not given. */
function seconds(v: unknown, fallback: number, where: string): number {
  const n = v === undefined ? fallback : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 900) fail(`${where}timeout_seconds must be an integer from 1 to 900`);
  return (n as number) * 1000;
}

/** One list of agents, the grading, ask or author list, each name used once. */
function agentList(list: unknown, timeoutMs: number, where: "agents" | "ask" | "author" | "teach", what: string): Agent[] {
  const under = `"${where}"`;
  if (!Array.isArray(list) || list.length === 0) fail(`list at least one agent under ${under}`);
  const seen = new Set<string>();
  return (list as unknown[]).map((a, i): Agent => {
    if (typeof a !== "object" || a === null) fail(`${what} ${i + 1} must be an object`);
    const x = a as Record<string, unknown>;
    if (typeof x.name !== "string" || x.name === "") fail(`${what} ${i + 1} needs a "name"`);
    const name = x.name as string;
    if (seen.has(name)) fail(`${what} "${name}" is listed twice`);
    seen.add(name);
    if (typeof x.command !== "string") fail(`${what} "${name}" needs a "command", like: claude -p {prompt}`);
    let argv: string[] = [];
    try {
      argv = splitCommand(x.command as string);
    } catch (e) {
      fail(`${what} "${name}": ${e instanceof TemplateError ? e.message : String(e)}`);
    }
    const output = (x.output ?? "text") as OutputKind;
    if (!OUTPUTS.includes(output)) fail(`${what} "${name}": output must be one of ${OUTPUTS.join(", ")}`);
    const ownTimeout = x.timeout_seconds === undefined ? timeoutMs : seconds(x.timeout_seconds, 0, `${what} "${name}": `);
    return { name, argv, output, timeoutMs: ownTimeout, enabled: x.enabled !== false };
  });
}

export type Attempt = {
  agent: string;
  status: "succeeded" | "failed" | "skipped";
  error?: string;
  exitCode?: number | null;
  ms: number;
  stdout?: string;
  stderr?: string;
};
export type ChainResult =
  | { status: "succeeded"; agent: string; output: unknown; attempts: Attempt[] }
  | { status: "failed"; error: string; attempts: Attempt[] };

export type Job = { prompt: string; schema: Schema; deadlineMs?: number };

/** The JSON object in an agent's answer: bare, fenced in ```json, or the outermost braces in prose. */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const tries = [t];
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n?```/.exec(t);
  if (fence) tries.push(fence[1]!.trim());
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a !== -1 && b > a) tries.push(t.slice(a, b + 1));
  for (const s of tries) {
    try {
      return JSON.parse(s);
    } catch {}
  }
  throw new Error("the agent's answer contained no JSON object");
}

/** The agent's final answer text, by the output kind its configuration declares. */
export function answerText(kind: OutputKind, stdout: string): string {
  if (kind === "text") return stdout;
  if (kind === "claude-stream-json") {
    // The stream's last `result` line carries the final message, as `--output-format json` does.
    const result = stdout.split("\n").map(claudeStreamLine).findLast((l) => l.kind === "result");
    if (result?.kind !== "result") throw new Error("claude-stream-json output had no result line");
    if (result.isError) throw new Error("the CLI reported an error");
    if (result.text === null) throw new Error("claude-stream-json output had no result string");
    return result.text;
  }
  // `claude -p --output-format json`: one object whose `result` is the final message. The parser's
  // own message quotes the text it choked on, which would put the answer in the log.
  let o: { result?: unknown; is_error?: boolean };
  try {
    o = JSON.parse(stdout) as { result?: unknown; is_error?: boolean };
  } catch {
    throw new Error("claude-json output was not JSON");
  }
  if (o.is_error === true) throw new Error("the CLI reported an error");
  if (typeof o.result !== "string") throw new Error("claude-json output had no result string");
  return o.result;
}

/** An answer's token counts, as the CLI reported them; a count it left out is null. */
export type Usage = {
  input_tokens: number | null;
  output_tokens: number | null;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
};

/** The token counts in a Claude Code result's `usage`, or null when it has none. */
export function usageOf(v: unknown): Usage | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const u = v as Record<string, unknown>;
  const count = (k: string) => (Number.isInteger(u[k]) && (u[k] as number) >= 0 ? (u[k] as number) : null);
  return { input_tokens: count("input_tokens"), output_tokens: count("output_tokens"),
    cache_creation_input_tokens: count("cache_creation_input_tokens"), cache_read_input_tokens: count("cache_read_input_tokens") };
}

export type StreamLine =
  | { kind: "delta"; text: string }
  | { kind: "result"; isError: boolean; text: string | null; usage: Usage | null }
  | { kind: "restart" } // an `api_retry` line: the request being streamed begun again
  | { kind: "message" } // a `message_start` event: a new request, or the same one begun again
  | { kind: "tools"; uses: { id: string; name: string }[] } // an `assistant` line's tool_use blocks
  | { kind: "results"; results: { id: string; isError: boolean }[] } // a `user` line's tool_result blocks
  | { kind: "other" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * One line of `claude -p --output-format stream-json --include-partial-messages --verbose`
 * (checked against Claude Code 2.1.323): a text delta is a `stream_event` line whose `event` is
 * the API's `content_block_delta` with a `text_delta`; the last line is `result`, with `is_error`,
 * the final `result` text and `usage`. A tool the model uses is a `tool_use` block of an `assistant`
 * line, and its result a `tool_result` block of the `user` line that follows. Everything else,
 * thinking deltas and lines that are not JSON included, is `other`.
 */
export function claudeStreamLine(line: string): StreamLine {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return { kind: "other" };
  }
  if (typeof o !== "object" || o === null) return { kind: "other" };
  const l = o as { type?: unknown; subtype?: unknown; event?: { type?: unknown; delta?: { type?: unknown; text?: unknown } }; is_error?: unknown; result?: unknown; usage?: unknown; message?: unknown };
  if (l.type === "stream_event" && l.event?.type === "content_block_delta" && l.event.delta?.type === "text_delta" && typeof l.event.delta.text === "string") {
    return { kind: "delta", text: l.event.delta.text };
  }
  if (l.type === "system" && l.subtype === "api_retry") return { kind: "restart" };
  if (l.type === "stream_event" && l.event?.type === "message_start") return { kind: "message" };
  if (l.type === "result") return { kind: "result", isError: l.is_error === true, text: typeof l.result === "string" ? l.result : null, usage: usageOf(l.usage) };
  const content = isRecord(l.message) && Array.isArray(l.message.content) ? (l.message.content as unknown[]) : [];
  if (l.type === "assistant") {
    const uses = content.flatMap((b) => (isRecord(b) && b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string" ? [{ id: b.id, name: b.name }] : []));
    if (uses.length > 0) return { kind: "tools", uses };
  }
  if (l.type === "user") {
    const results = content.flatMap((b) => (isRecord(b) && b.type === "tool_result" && typeof b.tool_use_id === "string" ? [{ id: b.tool_use_id, isError: b.is_error === true }] : []));
    if (results.length > 0) return { kind: "results", results };
  }
  return { kind: "other" };
}

/**
 * The process group of every agent running now, gradings, questions and drafts alike. Each agent leads a
 * group of its own (spawned detached), so a signal that stops the bridge never reaches it: the
 * bridge kills these groups itself before it exits (flyingrobots/school#286).
 */
const live = new Set<number>();
export const agentStarted = (pid: number) => { live.add(pid); };
export const agentEnded = (pid: number) => { live.delete(pid); };
/** SIGKILL every live agent's process group, now. */
export function killAgents(): void {
  for (const pid of live) try { process.kill(-pid, "SIGKILL"); } catch {}
  live.clear();
}

/**
 * Why an agent could not be started, when Bun.spawn throws (ENOENT, EACCES, or E2BIG for a long
 * prompt on Linux): the program as configured and the system's error code. Never the system's
 * message, which may quote the expanded command line, and with it the prompt.
 */
export function spawnFailure(program: string, e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return `could not start ${program} (${typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? code : "unknown error"})`;
}

/**
 * How long after a kill the agent's pipes are read before the readers are cancelled. A child that
 * left the agent's process group (setsid) holds the pipes open however often the group is killed;
 * this is as long as the sweep runs, so a child still in the group has been killed by then.
 */
export const PIPE_GRACE_MS = 500;

/** How many sweeps have started: a seam for tests that a kill after the pipes closed starts none. */
export const sweeps = { started: 0 };

/**
 * SIGKILL process group `group` now, then again every 50 ms (flyingrobots/school#285). A child an
 * agent forks just as the signal lands can miss it, still in the group, and hold the pipes open:
 * a later sweep ends it. The sweep stops when the returned function is called (once the pipes
 * have closed), and at the latest after 500 ms: once the group is empty its number can be given
 * to another, so a sweep that went on would risk killing a group the agent never started.
 */
export function sweepGroup(group: number, signal: (group: number) => void = (g) => process.kill(-g, "SIGKILL")): () => void {
  // 0 is the caller's own group and 1 every process it may signal: neither is an agent's group.
  if (!Number.isInteger(group) || group <= 1) return () => {};
  sweeps.started++;
  const hit = () => { try { signal(group); } catch {} };
  hit();
  const sweep = setInterval(hit, 50);
  const stop = () => { clearInterval(sweep); clearTimeout(limit); };
  const limit = setTimeout(stop, 500);
  return stop;
}

/** Read `stream` whole, up to MAX_OUTPUT; its reader is added to `readers`, so a cut-off can cancel it. */
async function readCapped(stream: ReadableStream<Uint8Array>, onOverflow: () => void, readers: ReadableStreamDefaultReader<Uint8Array>[]): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  readers.push(reader);
  for (;;) {
    const { done, value: c } = await reader.read();
    if (done) break;
    size += c.length;
    if (size > MAX_OUTPUT) { onOverflow(); break; }
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function runAgent(agent: Agent, job: Job, timeoutMs: number): Promise<Attempt> {
  const started = Date.now();
  const program = agent.argv[0]!;
  const resolved = program.includes("/") ? program : Bun.which(program);
  if (resolved === null) return { agent: agent.name, status: "skipped", error: `${program}: not found on PATH`, ms: 0 };

  // Each run gets an empty working directory, so an agent with file tools starts with nothing.
  const work = mkdtempSync(join(tmpdir(), "school-bridge-run-"));
  const outputFile = join(work, "answer.txt");
  const onStdin = !usesPlaceholder(agent.argv, "{prompt}");
  const argv = expand(agent.argv, { "{prompt}": job.prompt, "{output_file}": outputFile });
  argv[0] = resolved;
  let pid: number | null = null;
  try {
    // detached: the agent leads its own process group, so a timeout can kill everything it started.
    let proc: Bun.Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;
    try {
      proc = Bun.spawn(argv, {
        cwd: work, detached: true, stdout: "pipe", stderr: "pipe",
        stdin: onStdin ? new TextEncoder().encode(job.prompt) : "ignore",
      });
    } catch (e) {
      return { agent: agent.name, status: "failed", error: spawnFailure(program, e), exitCode: null, ms: Date.now() - started };
    }
    agentStarted(pid = proc.pid);
    let why: string | null = null;
    const sweep: { stop?: () => void } = {};
    let done = false; // set once the pipes have closed: the group may be empty, so no sweep starts
    const kill = (reason: string) => {
      why ??= reason;
      if (done) { proc.kill("SIGKILL"); return; } // the agent itself, still unreaped; not its group
      sweep.stop ??= sweepGroup(proc.pid);
      grace ??= setTimeout(() => { for (const r of readers) r.cancel().catch(() => {}); }, PIPE_GRACE_MS);
    };
    // A child that left the group holds the pipes open however often the group is killed. Once
    // the kill has had this long to close them, stop reading, so the next agent can run (#349).
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    let grace: ReturnType<typeof setTimeout> | null = null;
    const timer = setTimeout(() => kill(`timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    const [stdout, stderr] = await Promise.all([
      readCapped(proc.stdout, () => kill("produced more than 1 MiB of output"), readers),
      readCapped(proc.stderr, () => kill("produced more than 1 MiB of error output"), readers),
    ]);
    done = true;
    sweep.stop?.();
    if (grace !== null) clearTimeout(grace);
    const exitCode = await proc.exited;
    clearTimeout(timer);
    try { process.kill(-proc.pid, "SIGKILL"); } catch {} // anything it left running in the background
    const base = { agent: agent.name, exitCode, ms: Date.now() - started, stdout: stdout.slice(-TAIL), stderr: stderr.slice(-TAIL) };
    if (why !== null) return { ...base, status: "failed", error: why };
    if (exitCode !== 0) return { ...base, status: "failed", error: `exit ${exitCode}` };
    let output: unknown;
    try {
      const text = usesPlaceholder(agent.argv, "{output_file}") ? readFileSync(outputFile, "utf8") : answerText(agent.output, stdout);
      output = extractJson(text);
    } catch (e) {
      return { ...base, status: "failed", error: e instanceof Error ? e.message : String(e) };
    }
    const invalid = validate(output, job.schema);
    if (invalid !== null) return { ...base, status: "failed", error: `the answer did not match the schema: ${invalid}` };
    return { ...base, status: "succeeded", output } as Attempt & { output: unknown };
  } finally {
    if (pid !== null) agentEnded(pid);
    rmSync(work, { recursive: true, force: true });
  }
}

/** Try each enabled agent in order until one succeeds, within an overall deadline if one is given. */
export async function runChain(cfg: Pick<BridgeConfig, "timeoutMs" | "agents">, job: Job): Promise<ChainResult> {
  const attempts: Attempt[] = [];
  const end = job.deadlineMs === undefined ? Infinity : Date.now() + job.deadlineMs;
  for (const agent of cfg.agents) {
    if (!agent.enabled) continue;
    const left = end - Date.now();
    if (left <= 0) {
      attempts.push({ agent: agent.name, status: "skipped", error: "the overall deadline had passed", ms: 0 });
      break;
    }
    const a = await runAgent(agent, job, Math.min(agent.timeoutMs, left));
    if (a.status === "succeeded") {
      const { output, ...rest } = a as Attempt & { output: unknown };
      attempts.push(rest);
      return { status: "succeeded", agent: agent.name, output, attempts };
    }
    attempts.push(a);
  }
  return { status: "failed", error: attempts.length === 0 ? "no agent is enabled" : "every agent failed", attempts };
}
