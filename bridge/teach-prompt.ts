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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_NAME = /^[A-Za-z0-9_]{1,64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (m: string): never => { throw new TurnError(m); };

/** An object with exactly the keys `keys`, or a TurnError naming `where`. */
function exactly(v: unknown, keys: string[], where: string): Record<string, unknown> {
  if (!isObject(v)) bad(`${where} must be an object`);
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !keys.includes(k));
  if (extra.length > 0) bad(`${where} has a field the bridge does not take`);
  return o;
}
function text(v: unknown, where: string, max: number, min = 0): string {
  if (typeof v !== "string" || v.length < min || v.length > max) bad(`${where} must be ${min} to ${max} characters`);
  return v as string;
}

/** The turn in a request body, checked against TURN_LIMITS. Throws TurnError naming what is wrong, never quoting it. */
export function parseTurn(v: unknown): Turn {
  const o = exactly(v, ["conversation", "instructions", "lesson", "passage", "message", "history"], "turn");
  if (typeof o.conversation !== "string" || !UUID.test(o.conversation)) bad("turn.conversation must be the conversation's id, a UUID");
  if (!Array.isArray(o.history) || o.history.length > TURN_LIMITS.history) bad(`turn.history must be a list of at most ${TURN_LIMITS.history} earlier turns`);
  const history = (o.history as unknown[]).map((h, i): EarlierTurn => {
    const where = `turn.history[${i}]`;
    const e = exactly(h, ["message", "tools", "reply"], where);
    if (!Array.isArray(e.tools) || e.tools.length > TURN_LIMITS.toolsPerTurn) bad(`${where}.tools must be a list of at most ${TURN_LIMITS.toolsPerTurn} tool calls`);
    return {
      message: text(e.message, `${where}.message`, TURN_LIMITS.message),
      reply: e.reply === null ? null : text(e.reply, `${where}.reply`, TURN_LIMITS.reply),
      tools: (e.tools as unknown[]).map((c, j): ToolCall => {
        const w = `${where}.tools[${j}]`;
        const t = exactly(c, ["name", "arguments", "result"], w);
        if (typeof t.name !== "string" || !TOOL_NAME.test(t.name)) bad(`${w}.name must be a tool's name`);
        return { name: t.name as string, arguments: text(t.arguments, `${w}.arguments`, TURN_LIMITS.argument), result: text(t.result, `${w}.result`, TURN_LIMITS.result) };
      }),
    };
  });
  return {
    conversation: (o.conversation as string).toLowerCase(),
    instructions: text(o.instructions, "turn.instructions", TURN_LIMITS.instructions, 1),
    lesson: text(o.lesson, "turn.lesson", TURN_LIMITS.lesson),
    passage: o.passage === null ? null : text(o.passage, "turn.passage", TURN_LIMITS.passage, 1),
    message: text(o.message, "turn.message", TURN_LIMITS.message, 1),
    history,
  };
}

/** Text that is not the server's instructions, made unable to open or close a tag. */
const inert = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One earlier turn as the prompt shows it: the learner's message, each tool call, the teacher's reply. */
function earlierTurn(e: EarlierTurn): string {
  const tools = e.tools.map((c) => `<tool name="${c.name}">\n<arguments>\n${inert(c.arguments)}\n</arguments>\n<result>\n${inert(c.result)}\n</result>\n</tool>`);
  return ["<turn>", `<learner>\n${inert(e.message)}\n</learner>`, ...tools, `<teacher>\n${e.reply === null ? "(no reply was saved)" : inert(e.reply)}\n</teacher>`, "</turn>"].join("\n");
}
const notice = (omitted: number) =>
  `(The ${omitted} oldest earlier turn${omitted === 1 ? " was" : "s were"} left out to keep this within its length limit; the turns below are the most recent.)`;
const OPEN = "<earlier_turns>\n";
const CLOSE = "\n</earlier_turns>";
const BETWEEN = "\n\n";

/** The parts before and after the earlier turns, which every prompt for the turn holds whole. */
function fixed(t: Turn): { head: string; tail: string } {
  const head = [t.instructions, `<conversation>${t.conversation}</conversation>`, `<lesson>\n${inert(t.lesson)}\n</lesson>`].join(BETWEEN);
  const tail = [...(t.passage === null ? [] : [`<passage>\n${inert(t.passage)}\n</passage>`]), `<message>\n${inert(t.message)}\n</message>`].join(BETWEEN);
  return { head, tail };
}

/** The prompt for `t` with its `omitted` oldest earlier turns left out; the prompt says how many. */
export function renderTurn(t: Turn, omitted: number): string {
  const { head, tail } = fixed(t);
  if (t.history.length === 0) return [head, tail].join(BETWEEN);
  const kept = t.history.slice(omitted).map(earlierTurn);
  const earlier = OPEN + [...(omitted > 0 ? [notice(omitted)] : []), ...kept].join("\n") + CLOSE;
  return [head, earlier, tail].join(BETWEEN);
}

/**
 * The prompt for `t` within `max` characters, leaving out as few of the oldest earlier turns as
 * it can, and how many it left out; null when the instructions, the lesson, the passage and the
 * message alone do not fit. Each earlier turn is rendered once and the lengths are summed, so a
 * long history costs one pass, not one render for each number of turns left out.
 */
export function fitTurn(t: Turn, max: number): { prompt: string; omitted: number } | null {
  const { head, tail } = fixed(t);
  const n = t.history.length;
  if (n === 0) {
    const prompt = [head, tail].join(BETWEEN);
    return prompt.length <= max ? { prompt, omitted: 0 } : null;
  }
  const turns = t.history.map(earlierTurn);
  // suffix[i]: the characters of turns i.. joined by "\n".
  const suffix = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) suffix[i] = turns[i]!.length + (i < n - 1 ? 1 + suffix[i + 1]! : 0);
  const outside = head.length + tail.length + 2 * BETWEEN.length + OPEN.length + CLOSE.length;
  for (let omitted = 0; omitted <= n; omitted++) {
    const parts = omitted === 0 ? suffix[0]! : notice(omitted).length + (omitted < n ? 1 + suffix[omitted]! : 0);
    if (outside + parts <= max) return { prompt: renderTurn(t, omitted), omitted };
  }
  return null;
}
