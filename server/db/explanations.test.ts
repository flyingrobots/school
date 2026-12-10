// Migration 0018 on PGlite: explanations kept in RFC 6's conversation tables (RFC 8 §4.5, Table 4.5;
// flyingrobots/school#248). What the port makes of them is the contract's
// (server/contract/learning-record.ts, "explanations: ...") and the tables' rules are
// server/contract/conversation-tables.ts; these are the SQL-level facts the port cannot see.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, migrate } from "./migrate.ts";

setDefaultTimeout(60_000); // PGlite starts a whole Postgres in process.

const opened: PGlite[] = [];
const dirs: string[] = [];
afterAll(async () => {
  for (const db of opened) await db.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function fresh(): Promise<PGlite> {
  const db = new PGlite();
  opened.push(db);
  await migrate(db);
  return db;
}

const at = (ms = 0) => new Date(Date.parse("2026-11-21T10:00:00.000Z") + ms).toISOString();
const uuid = () => crypto.randomUUID();
const PAGE = JSON.stringify({ type: "page", id: "l1", title: "l1", subtitle: "", children: [
  { type: "prose", id: "p1", html: "<p>Bells ring because the metal vibrates.</p>" },
] });
const rolled = (key: string) => ({ key, quizzes: 0, notStarted: 0, settling: 0, holding: 0, faded: 0, strength: null });
const MASTERY = { scope: rolled("scope"), lesson: rolled("lesson"), course: rolled("course"), evidence: [] };

async function as<T>(db: PGlite, role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${role}`);
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
}
const tracked = (db: PGlite) => as(db, "school_app", async () =>
  (await db.query<{ id: string }>("SELECT * FROM school.open_encounter('c', 'l1', $1, $2, 1)", [PAGE, at()])).rows[0]!.id);
const explain = (db: PGlite, o: { encounter: string; block?: string | null; pitch?: string | null; mastery?: unknown }) =>
  as(db, "school_app", async () => (await db.query<{ s: string }>("SELECT school.explain_more($1, $2, $3, $4, $5, $6, $7) AS s", [
    uuid(), uuid(), o.encounter, o.block === undefined ? "p1" : o.block, o.pitch === undefined ? "first" : o.pitch,
    o.mastery === undefined ? MASTERY : o.mastery, at(1),
  ])).rows[0]!.s);
const counts = async (db: PGlite) => (await db.query<{ conversations: number; questions: number; exposures: number }>(`
  SELECT (SELECT count(*)::int FROM school.conversations) AS conversations, (SELECT count(*)::int FROM school.questions) AS questions,
         (SELECT count(*)::int FROM school.exposures) AS exposures`)).rows[0]!;
const signatures = async (db: PGlite, name: string) => (await db.query<{ f: string }>(`
  SELECT pg_get_function_identity_arguments(p.oid) AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'school' AND p.proname = $1`, [name])).rows.map((r) => r.f);

test("0018 adds explain_more with RFC 8 Table 4.5's arguments, and keeps ask, record_reply and lesson_conversations as they were", async () => {
  const db = await fresh();
  expect(await signatures(db, "explain_more")).toEqual([
    "p_conversation uuid, p_request uuid, p_encounter uuid, p_block text, p_pitch text, p_mastery jsonb, p_at timestamp with time zone"]);
  expect(await signatures(db, "ask")).toEqual([
    "p_conversation uuid, p_question uuid, p_encounter uuid, p_block text, p_passage text, p_text text, p_at timestamp with time zone"]);
  expect(await signatures(db, "record_reply")).toEqual([
    "p_question uuid, p_status text, p_text text, p_sources jsonb, p_agent text, p_model text, p_usage jsonb, p_error text, p_at timestamp with time zone"]);
  expect(await signatures(db, "lesson_conversations")).toEqual(["p_course text, p_lesson text"]);
});

// One transaction (RFC 8 Table 4.5, row 3): a request the table refuses takes its exposure and its
// conversation with it.
test("a request the table refuses stores no exposure and opens no conversation", async () => {
  const db = await fresh();
  const e = await tracked(db);
  await expect(explain(db, { encounter: e, pitch: "louder" })).rejects.toThrow("questions_pitch");
  await expect(explain(db, { encounter: e, pitch: null })).rejects.toThrow("questions_request");
  await expect(explain(db, { encounter: e, mastery: { scope: MASTERY.scope } })).rejects.toThrow("questions_mastery");
  expect(await counts(db)).toEqual({ conversations: 0, questions: 0, exposures: 0 });
  expect(await explain(db, { encounter: e, block: null })).toBe("rejected");
  expect(await explain(db, { encounter: e, mastery: { ...MASTERY, evidence: ["1"] } })).toBe("rejected");
  // A seq cited twice is rejected by explain_more itself, before the table's check could raise.
  const [opened] = (await as(db, "school_app", () => db.query<{ seq: number }>(
    "SELECT seq::int AS seq FROM school.encounter_evidence($1) WHERE kind = 'encounter'", [e]))).rows;
  expect(await explain(db, { encounter: e, mastery: { ...MASTERY, evidence: [opened!.seq, opened!.seq] } })).toBe("rejected");
  expect(await counts(db)).toEqual({ conversations: 0, questions: 0, exposures: 0 });
  expect(await explain(db, { encounter: e })).toBe("stored");
  expect(await counts(db)).toEqual({ conversations: 1, questions: 1, exposures: 1 });
});

// Every row the table takes must read back through the port (ExplainMastery in server/core/model.ts):
// the tables are append-only, so one row the read cannot parse would break the lesson's
// conversations for good (flyingrobots/school#248, Baker Street F-1).
test("the table refuses mastery the read could not parse, and stores nothing", async () => {
  const db = await fresh();
  const e = await tracked(db);
  const { key: _key, ...counts0 } = MASTERY.scope;
  for (const bad of [
    { ...MASTERY, scope: {} }, { ...MASTERY, scope: counts0 }, { ...MASTERY, scope: { ...MASTERY.scope, settling: -1 } },
    { ...MASTERY, scope: { ...MASTERY.scope, settling: 1.5 } }, { ...MASTERY, scope: { ...MASTERY.scope, quizzes: "2" } },
    { ...MASTERY, lesson: { ...MASTERY.lesson, strength: 2 } }, { ...MASTERY, lesson: { ...MASTERY.lesson, strength: "0.5" } },
    { ...MASTERY, course: { ...MASTERY.course, key: 7 } }, { ...MASTERY, course: { ...MASTERY.course, faded: null } },
  ]) await expect(explain(db, { encounter: e, mastery: bad }), JSON.stringify(bad)).rejects.toThrow("questions_mastery");
  expect(await counts(db)).toEqual({ conversations: 0, questions: 0, exposures: 0 });
  // The boundaries the read accepts: zero counts, strength 0, 1 or null.
  for (const strength of [0, 1, null, 0.25]) {
    expect(await explain(db, { encounter: e, mastery: { ...MASTERY, scope: { ...MASTERY.scope, strength } } })).toBe("stored");
  }
});

test("a request's exposure is an ai-help exposure of its own encounter, with a smaller seq, and its conversation is an explain one with no passage", async () => {
  const db = await fresh();
  const e = await tracked(db);
  await explain(db, { encounter: e });
  const rows = (await db.query<{ ok: boolean }>(`
    SELECT x.kind = 'ai-help' AND x.block_id IS NULL AND x.encounter_id = q.encounter_id AND x.seq < q.seq
       AND c.kind = 'explain' AND c.passage IS NULL AND q.text IS NULL AND q.pitch = 'first' AS ok
    FROM school.questions q JOIN school.exposures x ON x.seq = q.exposure_seq JOIN school.conversations c ON c.conversation_id = q.conversation_id`)).rows;
  expect(rows).toEqual([{ ok: true }]);
});

// It serialises on advisory locks as ask does (0017), so it needs READ COMMITTED (0005).
test("explain_more refuses to run under REPEATABLE READ, and stores nothing", async () => {
  const db = await fresh();
  const e = await tracked(db);
  await as(db, "school_app", async () => {
    await db.exec("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await expect(db.query("SELECT school.explain_more($1, $2, $3, 'p1', 'first', $4, $5)", [uuid(), uuid(), e, MASTERY, at(1)]))
        .rejects.toThrow("READ COMMITTED");
    } finally {
      await db.exec("ROLLBACK");
    }
  });
  expect(await counts(db)).toEqual({ conversations: 0, questions: 0, exposures: 0 });
});

// Baker Street blind pass of flyingrobots/school#454, M-F-1: 0017's ask stored any time, and the
// tables refuse delete, so a record holding one the read cannot show must still take 0018; only new
// rows are held to conversations_at, questions_at and replies_at.
test("0018 applies over a record whose 0017 rows hold a time the read cannot show, and refuses such a time after it", async () => {
  const before = mkdtempSync(join(tmpdir(), "school-0017-"));
  dirs.push(before);
  const shipped = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const f of shipped.filter((f) => f < "0018")) copyFileSync(join(MIGRATIONS, f), join(before, f));
  const db = new PGlite();
  opened.push(db);
  await migrate(db, before);
  const e = await tracked(db);
  const ask = (t: string) => as(db, "school_app", async () => (await db.query<{ s: string }>(
    "SELECT school.ask($1, $2, $3, 'p1', 'the metal vibrates', 'Why?', $4) AS s", [uuid(), uuid(), e, t])).rows[0]!.s);
  for (const t of ["infinity", "10000-01-01T00:00:00.000Z", "0001-12-31 23:59:59+00 BC"]) expect(await ask(t)).toBe("stored");
  const file = shipped.find((f) => f.startsWith("0018_"));
  copyFileSync(join(MIGRATIONS, file!), join(before, file!));
  expect(await migrate(db, before)).toEqual({ applied: [18] });
  await expect(ask("infinity")).rejects.toThrow("conversations_at");
  expect(await ask(at(2))).toBe("stored");
  expect((await counts(db)).conversations).toBe(4);
});

test("an ask conversation opened before 0018 reads back as kind ask", async () => {
  const before = mkdtempSync(join(tmpdir(), "school-0017-"));
  dirs.push(before);
  const shipped = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const f of shipped.filter((f) => f < "0018")) copyFileSync(join(MIGRATIONS, f), join(before, f));
  const db = new PGlite();
  opened.push(db);
  await migrate(db, before);
  const e = await tracked(db);
  await as(db, "school_app", () => db.query("SELECT school.ask($1, $2, $3, 'p1', 'the metal vibrates', 'Why?', $4)", [uuid(), uuid(), e, at(1)]));
  // Then 0018 alone, so the case keeps proving exactly that step whatever later migrations ship.
  const file = shipped.find((f) => f.startsWith("0018_"));
  expect(file).toBeString();
  copyFileSync(join(MIGRATIONS, file!), join(before, file!));
  expect(await migrate(db, before)).toEqual({ applied: [18] });
  const [row] = (await as(db, "school_app", () => db.query<{ conversation: { kind: string; passage: string; questions: { text: string; pitch: null; mastery: null }[] } }>(
    "SELECT * FROM school.lesson_conversations('c', 'l1')"))).rows;
  expect([row!.conversation.kind, row!.conversation.passage, row!.conversation.questions.map((q) => [q.text, q.pitch, q.mastery])])
    .toEqual(["ask", "the metal vibrates", [["Why?", null, null]]]);
});
