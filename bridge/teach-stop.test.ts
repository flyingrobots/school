// A bridge stopped during a teacher turn leaves no file holding the conversation key (RFC 11 Table
// 5.5: the key is in no file left after a turn; the Baker Street review of flyingrobots/school#497,
// M-F-1). Each bridge here runs with a TMPDIR of its own, so the test can list everything it left.
// SIGTERM and SIGINT delete the turn's run folder before the bridge exits. A SIGKILL cannot be
// handled, so the next bridge to start deletes the teach folders whose bridge process is gone. The
// fake agent marks a gate and hangs; none contacts a model.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge, timeout, type Started } from "../server/testing/processes.ts";
import { fakeAgent } from "./testing/fake-agent.ts";

const TOKEN = "teach-stop-token-0123456789";
const KEY = "Tk3y-STOPPED_0123456789abcdefghijklmnopqrstu";
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const turn = { conversation: "6f1c3a52-4c1e-4f7a-9b8e-2d5f0c9e7a10", instructions: "Teach.", lesson: "L", passage: null, message: "M", history: [] };

let dir = "";
let gates = "";
let tmp = "";
let bridges: Started[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "school-teach-stop-"));
  gates = mkdtempSync(join(tmpdir(), "school-teach-stop-gates-"));
  tmp = mkdtempSync(join(tmpdir(), "school-teach-stop-tmp-"));
});
afterEach(async () => {
  // The hanging agent leads its own process group; a bridge killed with SIGKILL never killed it.
  if (existsSync(join(gates, "pid"))) try { process.kill(-Number(readFileSync(join(gates, "pid"), "utf8")), "SIGKILL"); } catch {}
  for (const b of bridges) { b.proc.kill("SIGKILL"); await b.proc.exited; }
  bridges = [];
  for (const d of [dir, gates, tmp]) rmSync(d, { recursive: true, force: true });
});

/** Every file under the bridges' TMPDIR that holds the key, and every entry left at its top. */
function left(): { holdingKey: string[]; entries: string[] } {
  const holdingKey: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (readFileSync(p, "utf8").includes(KEY)) holdingKey.push(p.slice(tmp.length + 1));
    }
  };
  walk(tmp);
  return { holdingKey, entries: readdirSync(tmp) };
}

async function bridge(): Promise<Started> {
  mkdirSync(join(dir, "claude"), { recursive: true });
  const agent = fakeAgent(join(dir, "claude"), "claude", [{ sh: `echo $$ > "$1/pid"` }, { mark: "running" }, { hang: true }]);
  writeFileSync(join(dir, "bridge.json"), JSON.stringify({ agents: [{ name: "g", command: "true" }],
    teach: { timeout_seconds: 600, agents: [{ name: "claude", output: "claude-stream-json", tools: "mcp", command: `${agent} ${gates} {prompt}` }] } }));
  const b = await startBridge({ PATH: process.env.PATH, HOME: dir, TMPDIR: tmp, SCHOOL_BRIDGE_TOKEN: TOKEN, SCHOOL_BRIDGE_CONFIG: join(dir, "bridge.json") });
  bridges.push(b);
  return b;
}

/** Start a turn and wait until its agent runs, with mcp.json holding the key in its folder. */
async function midTurn(b: Started): Promise<void> {
  void fetch(b.url + "/teach", { method: "POST", headers, body: JSON.stringify({ turn, key: KEY, tools_url: "http://127.0.0.1:4750/mcp" }) }).then((r) => r.text()).catch(() => null);
  while (!existsSync(join(gates, "running"))) await Bun.sleep(10);
  // The control: mid-turn, the key is on disk, so an empty listing afterwards is not vacuous.
  expect(left().holdingKey).toHaveLength(1);
}

test.each(["SIGTERM", "SIGINT"] as const)("a bridge stopped by %s mid-turn leaves nothing holding the key, and no run folder", async (signal) => {
  const b = await bridge();
  await midTurn(b);
  b.proc.kill(signal);
  expect(await b.proc.exited).toBe(0);
  expect(left()).toEqual({ holdingKey: [], entries: [] });
}, timeout(1));

test("a bridge killed by SIGKILL mid-turn leaves its run folder, which the next bridge to start deletes before it listens", async () => {
  const first = await bridge();
  await midTurn(first);
  first.proc.kill("SIGKILL");
  await first.proc.exited;
  expect(left().holdingKey).toHaveLength(1); // nothing can run on SIGKILL
  await bridge();
  expect(left()).toEqual({ holdingKey: [], entries: [] });
}, timeout(2));

test("a starting bridge leaves alone a teach folder whose bridge is still running, and folders it does not own", async () => {
  const running = await bridge();
  await midTurn(running);
  writeFileSync(join(tmp, "someone-else.txt"), KEY);
  mkdirSync(join(tmp, "school-bridge-teach-notapid-x"));
  await startBridge({ PATH: process.env.PATH, HOME: dir, TMPDIR: tmp, SCHOOL_BRIDGE_TOKEN: TOKEN, SCHOOL_BRIDGE_CONFIG: join(dir, "bridge.json") }).then((b) => bridges.push(b));
  expect(left().holdingKey.sort()).toEqual([expect.stringMatching(/^school-bridge-teach-\d+-[^/]+\/mcp\.json$/), "someone-else.txt"]);
  expect(left().entries).toContain("school-bridge-teach-notapid-x");
}, timeout(2));
