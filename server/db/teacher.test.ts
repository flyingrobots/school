// Migration 0019 on PGlite: teacher conversations, their keys and tool calls (RFC 11 §5.4, §5.6,
// Table 5.7 row 1; flyingrobots/school#385). What the port makes of them is the contract's
// (server/contract/learning-record.ts, "teacher: ...") and the tables' rules are
// server/contract/conversation-tables.ts; these are the SQL-level facts the port cannot see.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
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
let minted = 0;
const keyHash = () => createHash("sha256").update(`teacher-test-key-${++minted}`).digest("hex");
const PAGE = JSON.stringify({ type: "page", id: "l1", title: "l1", subtitle: "", children: [
  { type: "prose", id: "p1", html: "<p>Bells ring because the metal vibrates.</p>" },
] });

async function as<T>(db: PGlite, role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${role}`);
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
}
const tracked = (db: PGlite) => as(db, "school_app", async () =>
  (await db.query<{ id: string }>("SELECT * FROM school.open_encounter('c', 'l1', $1, $2, 1)", [PAGE, at()])).rows[0]!.id);
const askTeacher = (db: PGlite, o: { encounter: string; conversation?: string; question?: string; passage?: string | null; key?: string | null; text?: string }) =>
  as(db, "school_app", async () => (await db.query<{ s: string }>("SELECT school.ask_teacher($1, $2, $3, $4, $5, $6, $7) AS s", [
    o.conversation ?? uuid(), o.question ?? uuid(), o.encounter, o.passage ?? null, o.key === undefined ? keyHash() : o.key, o.text ?? "Can you help?", at(1),
  ])).rows[0]!.s);
const counts = async (db: PGlite) => (await db.query<{ conversations: number; questions: number; exposures: number; keys: number; calls: number }>(`
  SELECT (SELECT count(*)::int FROM school.conversations) AS conversations, (SELECT count(*)::int FROM school.questions) AS questions,
         (SELECT count(*)::int FROM school.exposures) AS exposures, (SELECT count(*)::int FROM school.teacher_keys) AS keys,
         (SELECT count(*)::int FROM school.teacher_tool_calls) AS calls`)).rows[0]!;
const signatures = async (db: PGlite, name: string) => (await db.query<{ f: string }>(`
  SELECT pg_get_function_identity_arguments(p.oid) AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'school' AND p.proname = $1`, [name])).rows.map((r) => r.f);

test("0019 adds ask_teacher, record_tool_call, teacher_key_event and teacher_conversations, and keeps ask and lesson_conversations as they were", async () => {
  const db = await fresh();
  expect(await signatures(db, "ask_teacher")).toEqual([
    "p_conversation uuid, p_question uuid, p_encounter uuid, p_passage text, p_key_sha256 text, p_text text, p_at timestamp with time zone"]);
  expect(await signatures(db, "record_tool_call")).toEqual([
    "p_call uuid, p_question uuid, p_ordinal integer, p_tool text, p_arguments jsonb, p_status text, p_result jsonb, p_agent text, p_ms integer, p_at timestamp with time zone"]);
  expect(await signatures(db, "teacher_key_event")).toEqual(["p_conversation uuid, p_key_sha256 text, p_event text, p_at timestamp with time zone"]);
  expect(await signatures(db, "teacher_conversations")).toEqual(["p_course text, p_lesson text"]);
  expect(await signatures(db, "ask")).toEqual([
    "p_conversation uuid, p_question uuid, p_encounter uuid, p_block text, p_passage text, p_text text, p_at timestamp with time zone"]);
  expect(await signatures(db, "lesson_conversations")).toEqual(["p_course text, p_lesson text"]);
});

// One transaction (flyingrobots/school#385, 2b): a turn the tables refuse takes its exposure, its
// conversation and its key with it.
test("a turn the tables refuse stores no exposure, opens no conversation and issues no key", async () => {
  const db = await fresh();
  const e = await tracked(db);
  await expect(askTeacher(db, { encounter: e, passage: "x".repeat(2001) })).rejects.toThrow("conversations_passage");
  await expect(askTeacher(db, { encounter: e, text: "x".repeat(4001) })).rejects.toThrow("questions_text");
  await expect(askTeacher(db, { encounter: e, key: "not a hash" })).rejects.toThrow("teacher_keys_sha256");
  expect(await counts(db)).toEqual({ conversations: 0, questions: 0, exposures: 0, keys: 0, calls: 0 });
  expect(await askTeacher(db, { encounter: e, key: null })).toBe("rejected");
  expect(await counts(db)).toEqual({ conversations: 0, questions: 0, exposures: 0, keys: 0, calls: 0 });
  expect(await askTeacher(db, { encounter: e })).toBe("stored");
  expect(await counts(db)).toEqual({ conversations: 1, questions: 1, exposures: 1, keys: 1, calls: 0 });
});

// RFC 11 Figure 5.4 and Table 5.8 R1: the conversation, then its key, then the turn's exposure, then the turn.
test("a first turn's conversation is a teacher one with no block, its key is issued before the turn's exposure, and the exposure is an ai-help exposure of its encounter before the turn", async () => {
  const db = await fresh();
  const e = await tracked(db);
  const key = keyHash();
  expect(await askTeacher(db, { encounter: e, key, passage: "the metal vibrates" })).toBe("stored");
  const rows = (await db.query<{ ok: boolean }>(`
    SELECT c.kind = 'teacher' AND c.block_id IS NULL AND c.passage = 'the metal vibrates'
       AND k.key_sha256 = $1 AND k.event = 'issued' AND c.seq < k.seq AND k.seq < x.seq
       AND x.kind = 'ai-help' AND x.block_id IS NULL AND x.encounter_id = q.encounter_id AND x.seq < q.seq AND q.pitch IS NULL AS ok
    FROM school.questions q JOIN school.exposures x ON x.seq = q.exposure_seq JOIN school.conversations c ON c.conversation_id = q.conversation_id
    JOIN school.teacher_keys k ON k.conversation_id = c.conversation_id`, [key])).rows;
  expect(rows).toEqual([{ ok: true }]);
});

// They serialise on advisory locks as ask does (0017), so they need READ COMMITTED (0005).
test("ask_teacher, record_tool_call and teacher_key_event refuse to run under REPEATABLE READ, and store nothing", async () => {
  const db = await fresh();
  const e = await tracked(db);
  const conversation = uuid();
  const question = uuid();
  const key = keyHash();
  expect(await askTeacher(db, { encounter: e, conversation, question, key })).toBe("stored");
  const before = await counts(db);
  for (const [sql, params] of [
    ["SELECT school.ask_teacher($1, $2, $3, NULL, NULL, 'And?', $4)", [conversation, uuid(), e, at(2)]],
    ["SELECT school.record_tool_call($1, $2, 1, 'read_notes', '{}', 'ok', '{}', NULL, 0, $3)", [uuid(), question, at(3)]],
    ["SELECT school.teacher_key_event($1, $2, 'revoked', $3)", [conversation, key, at(4)]],
  ] as const) {
    await as(db, "school_app", async () => {
      await db.exec("BEGIN ISOLATION LEVEL REPEATABLE READ");
      try {
        await expect(db.query(sql, [...params]), sql).rejects.toThrow("READ COMMITTED");
      } finally {
        await db.exec("ROLLBACK");
      }
    });
  }
  expect(await counts(db)).toEqual(before);
});

// A record that took 0018 holds conversations of both kinds; 0019 widens the kinds and must leave
// every one of them as it was, read back by lesson_conversations as before.
test("0019 applies over a record holding ask and explain conversations, which read back as they did", async () => {
  const before = mkdtempSync(join(tmpdir(), "school-0018-"));
  dirs.push(before);
  const shipped = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const f of shipped.filter((f) => f < "0019")) copyFileSync(join(MIGRATIONS, f), join(before, f));
  const db = new PGlite();
  opened.push(db);
  await migrate(db, before);
  const e = await tracked(db);
  const rolled = (key: string) => ({ key, quizzes: 0, notStarted: 0, settling: 0, holding: 0, faded: 0, strength: null });
  await as(db, "school_app", async () => {
    await db.query("SELECT school.ask($1, $2, $3, 'p1', 'the metal vibrates', 'Why?', $4)", [uuid(), uuid(), e, at(1)]);
    await db.query("SELECT school.explain_more($1, $2, $3, 'p1', 'first', $4, $5)",
      [uuid(), uuid(), e, { scope: rolled("scope"), lesson: rolled("lesson"), course: rolled("course"), evidence: [] }, at(2)]);
  });
  const read = () => as(db, "school_app", async () =>
    (await db.query<{ conversation: unknown }>("SELECT * FROM school.lesson_conversations('c', 'l1')")).rows.map((r) => r.conversation));
  const was = await read();
  expect(was).toHaveLength(2);
  // Then 0019 alone, so the case keeps proving exactly that step whatever later migrations ship.
  const file = shipped.find((f) => f.startsWith("0019_"));
  expect(file).toBeString();
  copyFileSync(join(MIGRATIONS, file!), join(before, file!));
  expect(await migrate(db, before)).toEqual({ applied: [19] });
  expect(await read()).toEqual(was);
  expect(await askTeacher(db, { encounter: e })).toBe("stored");
  expect(await read()).toEqual(was);
});
