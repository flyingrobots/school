// A teacher turn (RFC 11 §5.2 and §5.5, flyingrobots/school#389). The agents of the `teach` list in
// bridge.json are tried in order, each given the turn rendered to fit its `max_prompt_chars` and,
// when its `tools` is `mcp`, School's tools through a per-run MCP configuration that carries the
// conversation key outside argv. The answer is passed on as it is written, with a `tool` event for
// each tool the agent uses (its name and status, never its arguments or result).
//
// Fallback follows RFC 11 Figure 5.3: the next agent is tried only before the first delta and the
// first tool call that writes. Any tool but the three reads counts as a write, an unknown one
// included. An agent given School's tools whose output does not report its tool calls (any output
// but `claude-stream-json`) may have written without the bridge seeing it, so once it has started,
// its failure ends the turn too. Nothing here logs; the caller logs the attempts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamAgent, type RunHooks, type ToolSeen } from "./ask.ts";
import type { TeachAgent, TeachConfig, Usage } from "./run.ts";
import { fitTurn, type Turn } from "./teach-prompt.ts";
import { usesPlaceholder } from "./template.ts";

export type TeachAttempt = {
  agent: string;
  status: "succeeded" | "failed" | "skipped";
  error: string | null;
  exitCode: number | null;
  ms: number;
  deltas: number;
  tools: number;
  writes: number;
  omitted: number | null;
};
export type TeachResult =
  | { status: "succeeded"; agent: string; usage: Usage | null; omitted: number; attempts: TeachAttempt[] }
  | { status: "failed"; agent: string | null; omitted: number | null; error: string; attempts: TeachAttempt[] };
/** A turn, the conversation key and the tools' address, an overall deadline if any, and a signal that the caller has gone. */
export type TeachJob = { turn: Turn; key: string; toolsUrl: string; deadlineMs?: number; signal?: AbortSignal };
export type ToolEvent = { name: string; status: "started" | "ok" | "failed"; call: number };
export type TeachEvents = { delta(text: string): void; tool(t: ToolEvent): void };

/** The tools that only read. Every other tool an agent uses counts as a write, so a failure after it never falls back. */
export const READ_TOOLS = ["read_course", "read_progress", "read_notes"] as const;

/** The environment variable that carries the key to a codex agent (RFC 11 Table 5.6). */
export const KEY_VARIABLE = "SCHOOL_TEACHER_KEY";
/** School's tools as Claude Code names them: mcp__<server>__<tool>. */
const PREFIX = "mcp__school__";
const GONE = "the caller went away";

/**
 * What the bridge adds to an agent's run so that it can reach School's tools with the key, and
 * nothing else (RFC 11 Table 5.6). Claude: a mode-0600 mcp.json in the run folder naming one
 * streamable HTTP server, `school`, with the key in its headers, and flags that allow only that
 * server's tools. Codex: `-c` settings naming the server and the environment variable that holds
 * the key. The key is never in argv.
 */
function toolsFor(agent: TeachAgent, key: string, toolsUrl: string): RunHooks["prepare"] {
  switch (agent.tools) {
    case "none":
      return undefined;
    case "claude":
      return (work) => {
        const config = join(work, "mcp.json");
        writeFileSync(config, JSON.stringify({ mcpServers: { school: { type: "http", url: toolsUrl, headers: { Authorization: `Bearer ${key}` } } } }), { mode: 0o600, flag: "wx" });
        return { argv: ["--mcp-config", config, "--strict-mcp-config", "--tools", "", "--allowedTools", `${PREFIX}*`], env: {} };
      };
    case "codex":
      return () => ({
        argv: ["-c", `mcp_servers.school.url=${JSON.stringify(toolsUrl)}`, "-c", `mcp_servers.school.bearer_token_env_var=${JSON.stringify(KEY_VARIABLE)}`],
        env: { [KEY_VARIABLE]: key },
      });
    default: {
      const never: never = agent.tools;
      throw new Error(`unknown tools ${String(never)}`);
    }
  }
}

/** Try each enabled teach agent in order, passing its answer and its tool uses on as they happen. */
export async function runTeach(cfg: TeachConfig, job: TeachJob, on: TeachEvents): Promise<TeachResult> {
  const attempts: TeachAttempt[] = [];
  if (job.signal?.aborted) return { status: "failed", agent: null, omitted: null, error: GONE, attempts };
  const end = job.deadlineMs === undefined ? Infinity : Date.now() + job.deadlineMs;
  let calls = 0; // tool calls numbered across the whole turn, so each tool line names its own
  for (const agent of cfg.agents) {
    if (!agent.enabled) continue;
    const skipped = (error: string): TeachAttempt => ({ agent: agent.name, status: "skipped", error, exitCode: null, ms: 0, deltas: 0, tools: 0, writes: 0, omitted: null });
    const left = end - Date.now();
    if (left <= 0) {
      attempts.push(skipped("the overall deadline had passed"));
      break;
    }
    const fitted = fitTurn(job.turn, agent.maxPromptChars);
    if (fitted === null) {
      attempts.push(skipped(`the turn's instructions, lesson and message do not fit within its max_prompt_chars, ${agent.maxPromptChars}`));
      continue;
    }
    let tools = 0;
    let writes = 0;
    let started = false;
    const ids = new Map<string, { name: string; call: number }>();
    const tool = (t: ToolSeen) => {
      if (t.kind === "use") {
        if (ids.has(t.id)) return;
        const name = t.name.startsWith(PREFIX) ? t.name.slice(PREFIX.length) : t.name;
        ids.set(t.id, { name, call: ++calls });
        tools++;
        if (!(READ_TOOLS as readonly string[]).includes(name)) writes++;
        on.tool({ name, status: "started", call: calls });
        return;
      }
      const use = ids.get(t.id);
      if (use !== undefined) on.tool({ name: use.name, status: t.isError ? "failed" : "ok", call: use.call });
    };
    const { attempt, usage } = await streamAgent(agent, { prompt: fitted.prompt, signal: job.signal }, Math.min(agent.timeoutMs, left), on.delta, {
      prepare: toolsFor(agent, job.key, job.toolsUrl),
      spawned: () => { started = true; },
      tool,
    });
    attempts.push({ ...attempt, tools, writes, omitted: attempt.status === "skipped" ? null : fitted.omitted });
    if (attempt.status === "succeeded") return { status: "succeeded", agent: agent.name, usage, omitted: fitted.omitted, attempts };
    // An agent whose tool calls the bridge cannot see may have written once it started.
    const unseen = agent.tools !== "none" && started && !(agent.output === "claude-stream-json" && !usesPlaceholder(agent.argv, "{output_file}"));
    const spoke = attempt.deltas > 0 || writes > 0 || unseen;
    // After a delta or a write, or once the caller has gone, no other agent is tried. The turn names
    // the agent only if the caller received some of its words, or it may have written.
    if (spoke || job.signal?.aborted) {
      return { status: "failed", agent: spoke ? agent.name : null, omitted: spoke ? fitted.omitted : null, error: attempt.error ?? "failed", attempts };
    }
  }
  return { status: "failed", agent: null, omitted: null, error: attempts.length === 0 ? "no teach agent is enabled" : "every teach agent failed", attempts };
}
