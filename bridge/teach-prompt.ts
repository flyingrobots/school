// A teacher turn as the server sends it, and its prompt for one agent (RFC 11 §5.2,
// flyingrobots/school#389). The server sends the bridge a structured turn, not finished text,
// because each agent has its own context size: the bridge renders the turn for each agent it tries,
// dropping the oldest whole earlier turns until the prompt fits that agent's `max_prompt_chars`.

/** One tool call of an earlier turn: its name, its arguments and a summary of its result, as the server capped them. */
export type ToolCall = { name: string; arguments: string; result: string };
/** One earlier turn: the learner's message, the teacher's tool calls and its reply (null when none was saved). */
export type EarlierTurn = { message: string; tools: ToolCall[]; reply: string | null };
/** A teacher turn (RFC 11 Table 5.2). The key is never part of it. */
export type Turn = {
  conversation: string;
  instructions: string;
  lesson: string;
  passage: string | null;
  message: string;
  history: EarlierTurn[];
};

/** The most each part of a turn may hold, in characters (RFC 11 Tables 5.2 and 5.4). */
export const TURN_LIMITS = {
  instructions: 8_000,
  lesson: 60_000,
  passage: 2_000,
  message: 4_000,
  argument: 2_000,
  result: 2_000,
  reply: 64_000,
  toolsPerTurn: 12,
  history: 1_000,
} as const;

export class TurnError extends Error {}

/** The turn in a request body, checked against TURN_LIMITS. Throws TurnError naming what is wrong. */
export function parseTurn(_v: unknown): Turn {
  throw new Error("not implemented");
}

/** The prompt for `t` with its `omitted` oldest earlier turns left out; the prompt says how many. */
export function renderTurn(_t: Turn, _omitted: number): string {
  throw new Error("not implemented");
}

/**
 * The prompt for `t` within `max` characters, leaving out as few of the oldest earlier turns as
 * it can, and how many it left out; null when the instructions, the lesson, the passage and the
 * message alone do not fit.
 */
export function fitTurn(_t: Turn, _max: number): { prompt: string; omitted: number } | null {
  throw new Error("not implemented");
}
