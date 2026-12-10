// The bridge's POST /teach over HTTP, as the real process (RFC 11 Table 5.1 and §5.5,
// flyingrobots/school#389): a teacher turn streamed as NDJSON `delta`, `tool` and `end` lines, from
// the `teach` agents, in the ask queue. Fake agents are shell scripts (bridge/testing/fake-agent.ts)
// that call a fake tools endpoint in the test's process (bridge/testing/fake-mcp.ts); none contacts
// a model.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge, timeout, type Started } from "../server/testing/processes.ts";
import { fakeAgent, plainAgent, USAGE, type Step } from "./testing/fake-agent.ts";
import { fakeMcp, type FakeMcp } from "./testing/fake-mcp.ts";

const TOKEN = "teach-token-0123456789";
const KEY = "Tk3y-TEACHER_0123456789abcdefghijklmnopqrstu";
const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
let dir = "";
let gates = "";
let bridge: Started | null = null;
let mcp: FakeMcp;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "school-bridge-teach-http-"));
  gates = mkdtempSync(join(tmpdir(), "school-bridge-teach-gates-"));
  mcp = fakeMcp();
});
afterEach(async () => {
  bridge?.proc.kill();
  await bridge?.proc.exited;
  bridge = null;
  await mcp.stop();
  rmSync(dir, { recursive: true, force: true });
  rmSync(gates, { recursive: true, force: true });
});

const open = (name: string) => writeFileSync(join(gates, name), "");
const reached = (name: string) => existsSync(join(gates, name));
async function waitFor(name: string) {
  while (!reached(name)) await Bun.sleep(10);
}

type Teacher = { name: string; steps: Step[]; tools?: "mcp" | "none" };
/** A bridge with a grading list, and an ask list and a teach list of fake agents (null: no such list). */
async function start(grading: { name: string; command: string }[], ask: { name: string; steps: Step[] }[] | null, teach: Teacher[] | null) {
  const config: Record<string, unknown> = { timeout_seconds: 30, agents: grading };
  const fake = (a: { name: string; steps: Step[] }) => {
    mkdirSync(join(dir, a.name), { recursive: true });
    return `${fakeAgent(join(dir, a.name), "claude", a.steps)} ${gates} {prompt}`;
  };
  if (ask !== null) config.ask = { timeout_seconds: 30, agents: ask.map((a) => ({ name: a.name, output: "claude-stream-json", command: fake(a) })) };
  if (teach !== null) config.teach = { timeout_seconds: 30, agents: teach.map((a) => ({ name: a.name, output: "claude-stream-json", tools: a.tools ?? "mcp", command: fake(a) })) };
  writeFileSync(join(dir, "bridge.json"), JSON.stringify(config));
  bridge = await startBridge({ ...process.env, SCHOOL_BRIDGE_TOKEN: TOKEN, SCHOOL_BRIDGE_CONFIG: join(dir, "bridge.json") });
  return bridge;
}

const post = (path: string, body: unknown, headers: Record<string, string> = auth) =>
  fetch(bridge!.url + path, { method: "POST", headers, body: JSON.stringify(body) });

async function* lines(r: Response) {
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
  let held = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    held += value;
    let at: number;
    while ((at = held.indexOf("\n")) !== -1) {
      yield JSON.parse(held.slice(0, at)) as Record<string, unknown>;
      held = held.slice(at + 1);
    }
  }
  if (held !== "") throw new Error(`a partial line at the end: ${held}`);
}
async function all(r: Response) {
  const out: Record<string, unknown>[] = [];
  for await (const l of lines(r)) out.push(l);
  return out;
}

const turn = (over: Record<string, unknown> = {}) => ({
  conversation: "6f1c3a52-4c1e-4f7a-9b8e-2d5f0c9e7a10", instructions: "You are the learner's teacher.", lesson: "SECRET-LESSON-TEXT",
  passage: null, message: "SECRET-LEARNER-MESSAGE", history: [{ message: "SECRET-EARLIER", tools: [{ name: "read_notes", arguments: "{}", result: "SECRET-RESULT" }], reply: "SECRET-REPLY" }], ...over,
});
const body = (over: Record<string, unknown> = {}) => ({ turn: turn(), key: KEY, tools_url: mcp.url, ...over });
const grader = (name: string, script: string) => ({ name, command: `${plainAgent(dir, name, script)} {prompt}` });
const schema = { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } } };

test("golden over HTTP: tool and delta lines reach the caller as NDJSON before the agent exits, then one end line", async () => {
  await start([grader("g", "true")], null, [{ name: "claude", steps: [
    { mcp: "read_progress" }, { gate: "2" }, { mcp: "read_notes" }, { gate: "4" },
    { messageStart: true }, { delta: "SECRET-ANSWER " }, { gate: "5" }, { delta: "goes on." }, { gate: "6" },
    { result: "SECRET-ANSWER goes on." }, { mark: "exited" },
  ] }]);
  const r = await post("/teach", body());
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("application/x-ndjson");
  const got: [Record<string, unknown>, boolean][] = [];
  for await (const l of lines(r)) {
    got.push([l, reached("exited")]);
    if (l.type !== "end") open(String(got.length));
  }
  expect(got).toEqual([
    [{ type: "tool", name: "read_progress", status: "started", call: 1 }, false],
    [{ type: "tool", name: "read_progress", status: "ok", call: 1 }, false],
    [{ type: "tool", name: "read_notes", status: "started", call: 2 }, false],
    [{ type: "tool", name: "read_notes", status: "ok", call: 2 }, false],
    [{ type: "delta", text: "SECRET-ANSWER " }, false],
    [{ type: "delta", text: "goes on." }, false],
    [{ type: "end", status: "succeeded", agent: "claude", usage: USAGE, omitted: 0, error: null,
      attempts: [{ agent: "claude", status: "succeeded", ms: expect.any(Number), exit_code: 0, error: null, deltas: 2, tools: 2, writes: 0, omitted: 0 }] }, true],
  ]);
  expect(mcp.calls).toEqual([{ tool: "read_progress", authorization: `Bearer ${KEY}` }, { tool: "read_notes", authorization: `Bearer ${KEY}` }]);
}, timeout(1));

test("the key is in no argv and no log line, and the log holds no turn text, tool argument or answer", async () => {
  await start([grader("g", "true")], null, [{ name: "claude", steps: [
    { sh: `printf '%s\\n' "$@" > "$1/argv"` }, { mcp: "write_note", args: { text: "SECRET-NOTE" } }, { delta: "SECRET-ANSWER" }, { result: "SECRET-ANSWER" },
  ] }]);
  const out = await all(await post("/teach", body()));
  expect(out.at(-1)).toMatchObject({ type: "end", status: "succeeded", agent: "claude" });
  expect(mcp.calls).toEqual([{ tool: "write_note", authorization: `Bearer ${KEY}` }]);
  const argv = readFileSync(join(gates, "argv"), "utf8");
  expect(argv).toContain("SECRET-LEARNER-MESSAGE");
  expect(argv).not.toContain(KEY);
  bridge!.proc.kill();
  const { stdout, stderr } = await bridge!.output();
  bridge = null;
  const kinds = stdout.trim().split("\n").map((l) => JSON.parse(l).kind as string);
  expect(kinds.filter((k) => k.startsWith("bridge.teach."))).toEqual(["bridge.teach.start", "bridge.teach.attempt", "bridge.teach.end"]);
  for (const secret of [KEY, "SECRET-LESSON-TEXT", "SECRET-LEARNER-MESSAGE", "SECRET-EARLIER", "SECRET-RESULT", "SECRET-REPLY", "SECRET-NOTE", "SECRET-ANSWER"]) {
    expect([secret, stdout.includes(secret), stderr.includes(secret)]).toEqual([secret, false, false]);
  }
}, timeout(1));

test("with no teach list, POST /teach is one failed end line naming the configuration file", async () => {
  await start([grader("g", "true")], null, null);
  const out = await all(await post("/teach", body()));
  expect(out).toEqual([{ type: "end", status: "failed", agent: null, usage: null, omitted: null, attempts: [], error: expect.stringContaining(join(dir, "bridge.json")) }]);
}, timeout(1));

test("a grading in progress does not delay a turn", async () => {
  await start([grader("slow", `: > "${gates}/grading"; while [ ! -e "${gates}/finish-grading" ]; do [ -d "${gates}" ] || exit 1; sleep 0.01; done; echo '{"ok": true}'`)],
    null, [{ name: "claude", steps: [{ delta: "Taught." }, { result: "Taught." }] }]);
  const grading = post("/run", { prompt: "grade this", schema });
  await waitFor("grading");
  const out = await all(await post("/teach", body()));
  expect(out.map((l) => l.type)).toEqual(["delta", "end"]);
  expect(out.at(-1)).toMatchObject({ status: "succeeded", agent: "claude" });
  expect(reached("finish-grading")).toBe(false); // the grading is still running
  open("finish-grading");
  expect(await (await grading).json()).toMatchObject({ status: "succeeded", output: { ok: true } });
}, timeout(1));

test("a turn shares the ask queue: a question asked while a turn runs waits for it", async () => {
  await start([grader("g", "true")], [{ name: "asker", steps: [{ mark: "asked" }, { delta: "Answer." }, { result: "Answer." }] }],
    [{ name: "teacher", tools: "none", steps: [{ mark: "teaching" }, { delta: "Teaching " }, { gate: "finish-turn" }, { result: "Teaching done." }] }]);
  const teaching = post("/teach", body());
  await waitFor("teaching");
  const question = post("/ask", { prompt: "a question" });
  // The question's agent would mark "asked" at once if it were not queued behind the turn.
  await Bun.sleep(500);
  expect(reached("asked")).toBe(false);
  open("finish-turn");
  expect((await all(await teaching)).at(-1)).toMatchObject({ status: "succeeded", agent: "teacher" });
  expect((await all(await question)).at(-1)).toMatchObject({ status: "succeeded", agent: "asker" });
}, timeout(1));

test("POST /teach refuses a missing token, a body that is not JSON, a bad turn, key, tools address or deadline, and a turn holding the key; no agent runs", async () => {
  await start([grader("g", "true")], null, [{ name: "claude", steps: [{ mark: "ran" }, { result: "x" }] }]);
  expect((await post("/teach", body(), { "content-type": "application/json" })).status).toBe(401);
  expect((await post("/teach", body(), { authorization: auth.authorization, "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(bridge!.url + "/teach", { method: "POST", headers: auth, body: "{ not json" })).status).toBe(400);
  expect((await fetch(bridge!.url + "/teach", { headers: auth })).status).toBe(405);
  const bad: [string, unknown][] = [
    ["no turn", body({ turn: undefined })],
    ["an empty message", body({ turn: turn({ message: "" }) })],
    ["a message over 4,000 characters", body({ turn: turn({ message: "m".repeat(4_001) }) })],
    ["a lesson over 60,000 characters", body({ turn: turn({ lesson: "l".repeat(60_001) }) })],
    ["instructions over 8,000 characters", body({ turn: turn({ instructions: "i".repeat(8_001) }) })],
    ["a passage over 2,000 characters", body({ turn: turn({ passage: "p".repeat(2_001) }) })],
    ["a conversation that is not a UUID", body({ turn: turn({ conversation: "c1" }) })],
    ["an unknown field in the turn", body({ turn: turn({ extra: 1 }) })],
    ["a tool call's arguments over 2,000 characters", body({ turn: turn({ history: [{ message: "m", reply: null, tools: [{ name: "read_notes", arguments: "a".repeat(2_001), result: "" }] }] }) })],
    ["13 tool calls in one earlier turn", body({ turn: turn({ history: [{ message: "m", reply: null, tools: Array.from({ length: 13 }, () => ({ name: "read_notes", arguments: "", result: "" })) }] }) })],
    ["no key", body({ key: undefined })],
    ["a short key", body({ key: "short" })],
    ["a key with a space", body({ key: `${KEY} x` })],
    ["a tools address off this host", body({ tools_url: "http://example.com:4750/mcp" })],
    ["a tools address that is not http", body({ tools_url: "file:///etc/passwd" })],
    ["a tools address with credentials", body({ tools_url: "http://user:pw@127.0.0.1:4750/mcp" })],
    ["a tools address holding the key", body({ tools_url: `http://127.0.0.1:4750/mcp?k=${KEY}` })],
    ["a zero deadline", body({ deadline_ms: 0 })],
    ["a fractional deadline", body({ deadline_ms: 1.5 })],
    ["a turn holding the key", body({ turn: turn({ message: `my key is ${KEY}` }) })],
  ];
  for (const [what, b] of bad) {
    const r = await post("/teach", b);
    expect([what, r.status, ((await r.json()) as { status: string }).status]).toEqual([what, 400, "invalid"]);
  }
  expect(reached("ran")).toBe(false);
}, timeout(1));

test("POST /teach accepts each loopback form of the tools address", async () => {
  await start([grader("g", "true")], null, [{ name: "claude", tools: "none", steps: [{ result: "x" }] }]);
  for (const url of ["http://127.0.0.1:4750/mcp", "http://localhost:4750/mcp", "http://[::1]:4750/mcp"]) {
    const out = await all(await post("/teach", body({ tools_url: url })));
    expect([url, out.at(-1)?.status]).toEqual([url, "succeeded"]);
  }
}, timeout(1));
