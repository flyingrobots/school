// A teacher turn (RFC 11 §5.2 and §5.5, flyingrobots/school#389). The agents of the `teach` list in
// bridge.json are tried in order, each given the turn rendered to fit its `max_prompt_chars` and,
// when its `tools` is `mcp`, School's tools through a per-run MCP configuration that carries the
// conversation key outside argv. The answer is passed on as it is written, with a `tool` event for
// each tool the agent uses (its name and status, never its arguments or result).
import type { TeachConfig, Usage } from "./run.ts";
import type { Turn } from "./teach-prompt.ts";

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

/** Try each enabled teach agent in order, passing its answer and its tool uses on as they happen. */
export async function runTeach(_cfg: TeachConfig, _job: TeachJob, _on: TeachEvents): Promise<TeachResult> {
  throw new Error("not implemented");
}
