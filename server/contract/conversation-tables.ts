// The conversation tables' storage rules (RFC 6 §5.2, Figure 5.1; flyingrobots/school#225, and their
// extensions for explanations, RFC 8 Table 4.5; flyingrobots/school#248, and for the teacher, RFC 11
// §5.6; flyingrobots/school#385), on every
// driver of the Postgres adapter. The contract (./learning-record.ts) speaks only through the port;
// these speak to the tables, as the roles the migrations create, because the promise is the
// tables': the record is append-only, and school_app reaches it only through the functions.
// Registered on PGlite (server/adapters/postgres.test.ts) and on Bun.SQL
// (server/adapters/bunsql.test.ts) under the same titles, so CI's Postgres gate pairs them.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Block, ExplainMastery } from "../core/model.ts";
import type { LearningRecord } from "../core/ports.ts";
import type { Sql } from "../adapters/sql.ts";

/** A fresh, migrated record, and its database as each role the migrations create. */
export type RecordTables = { record: LearningRecord; as(role: "school_app" | "school_owner"): Sql };

/** The three tables RFC 6 Figure 5.1 adds. */
export const CONVERSATION_TABLES = ["conversations", "questions", "replies"] as const;
/** The two tables RFC 11 Table 5.7's first migration adds. */
export const TEACHER_TABLES = ["teacher_keys", "teacher_tool_calls"] as const;

const page: Block = { type: "page", id: "l1", title: "l1", subtitle: "", children: [
  { type: "prose", id: "p1", html: "<p>Bells ring because the metal vibrates.</p>" },
] };
const at = "2026-11-21T10:00:00.000Z";

/** One row in each conversation table, written through the port. */
async function populate(r: LearningRecord): Promise<void> {
  const e = await r.openEncounter({ course: "c", lesson: "l1", page, now: at, aidTracking: 1 });
  const questionId = crypto.randomUUID();
  expect(await r.ask({ conversationId: crypto.randomUUID(), questionId, encounterId: e.id, blockId: "p1", passage: "the metal vibrates",
    text: "Why?" }, at)).toEqual({ status: "stored" });
  expect(await r.recordReply({ questionId, status: "succeeded", text: "Because.", error: null, sources: [], agent: "a", model: null, usage: null }, at))
    .toEqual({ status: "stored" });
}

const rolled = (key: string) => ({ key, quizzes: 0, notStarted: 0, settling: 0, holding: 0, faded: 0, strength: null });
const MASTERY: ExplainMastery = { scope: rolled("scope"), lesson: rolled("lesson"), course: rolled("course"), evidence: [] };

/** One explain conversation, its request and the request's reply, written through the port. */
async function populateExplain(r: LearningRecord): Promise<void> {
  const e = await r.openEncounter({ course: "c", lesson: "l1", page, now: at, aidTracking: 1 });
  const requestId = crypto.randomUUID();
  expect(await r.explainMore({ conversationId: crypto.randomUUID(), requestId, encounterId: e.id, blockId: "p1", pitch: "first", mastery: MASTERY }, at))
    .toEqual({ status: "stored" });
  expect(await r.recordReply({ questionId: requestId, status: "succeeded", text: "Because.", error: null, sources: [], agent: "a", model: null, usage: null }, at))
    .toEqual({ status: "stored" });
}

let minted = 0;
/** A key as the server would mint one: 32 bytes, base64url, derived from a counter. */
const mintKey = () => createHash("sha256").update(`tables-key-${++minted}`).digest("base64url");
const sha256 = (key: string) => createHash("sha256").update(key).digest("hex");

/** One teacher conversation of one turn, with a tool call and a reply, and its key revoked, written through the port. Returns its key. */
async function populateTeacher(r: LearningRecord): Promise<{ key: string; conversationId: string; questionId: string }> {
  const e = await r.openEncounter({ course: "c", lesson: "l1", page, now: at, aidTracking: 1 });
  const key = mintKey();
  const conversationId = crypto.randomUUID();
  const questionId = crypto.randomUUID();
  expect(await r.askTeacher({ conversationId, questionId, encounterId: e.id, passage: null, keySha256: sha256(key), text: "Can you help?" }, at))
    .toEqual({ status: "stored" });
  expect(await r.recordToolCall({ callId: crypto.randomUUID(), questionId, ordinal: 1, tool: "read_progress", arguments: {}, status: "ok",
    result: { content: [] }, agent: "claude", ms: 3 }, at)).toEqual({ status: "stored" });
  expect(await r.recordReply({ questionId, status: "succeeded", text: "Yes.", error: null, sources: [], agent: "claude", model: null, usage: null }, at))
    .toEqual({ status: "stored" });
  expect(await r.teacherKeyEvent({ conversationId, keySha256: sha256(key), event: "revoked" }, at)).toEqual({ status: "stored" });
  return { key, conversationId, questionId };
}

async function teacherCounts(owner: Sql): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of [...CONVERSATION_TABLES, ...TEACHER_TABLES]) {
    out[t] = (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM school.${t}`, []))[0]!.n;
  }
  return out;
}

async function counts(owner: Sql): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of CONVERSATION_TABLES) out[t] = (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM school.${t}`, []))[0]!.n;
  return out;
}

export function conversationTables(name: string, open: () => Promise<RecordTables>): void {
  // Known failure mode (flyingrobots/school#225, 2e): a direct table write path for school_app.
  test(`${name}: conversations: school_app may not insert, update, delete, read or truncate a conversation table`, async () => {
    const db = await open();
    await populate(db.record);
    const app = db.as("school_app");
    const owner = db.as("school_owner");
    const before = await counts(owner);
    let refused = 0;
    for (const t of CONVERSATION_TABLES) {
      for (const text of [`INSERT INTO school.${t} DEFAULT VALUES`, `UPDATE school.${t} SET at = at`, `DELETE FROM school.${t}`,
        `SELECT * FROM school.${t}`, `TRUNCATE school.${t}`]) {
        await expect(app.query(text, []), `school_app: ${text}`).rejects.toThrow(`permission denied for table ${t}`);
        refused++;
      }
    }
    expect(refused).toBe(15);
    expect(await counts(owner)).toEqual(before);
  });

  test(`${name}: conversations: every conversation table refuses update, delete and truncate, even by its owner`, async () => {
    const db = await open();
    await populate(db.record);
    const owner = db.as("school_owner");
    // A row trigger fires only on a row, so each table holds one.
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 1, replies: 1 });
    for (const t of CONVERSATION_TABLES) {
      for (const text of [`UPDATE school.${t} SET at = at`, `DELETE FROM school.${t}`, `TRUNCATE school.${t} CASCADE`]) {
        await expect(owner.query(text, []), `school_owner: ${text}`).rejects.toThrow(`${t} are append-only`);
      }
    }
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 1, replies: 1 });
  });

  test(`${name}: conversations: an explain conversation's rows refuse update, delete and truncate, even by their owner`, async () => {
    const db = await open();
    await populateExplain(db.record);
    const owner = db.as("school_owner");
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 1, replies: 1 });
    for (const text of [`UPDATE school.conversations SET kind = 'ask', passage = 'x'`, `UPDATE school.questions SET pitch = 'onward'`,
      `UPDATE school.questions SET mastery = '{}'`, `UPDATE school.questions SET text = 'Why?', pitch = NULL, mastery = NULL`]) {
      await expect(owner.query(text, []), `school_owner: ${text}`).rejects.toThrow("are append-only");
    }
    for (const t of CONVERSATION_TABLES) {
      for (const text of [`DELETE FROM school.${t}`, `TRUNCATE school.${t} CASCADE`]) {
        await expect(owner.query(text, []), `school_owner: ${text}`).rejects.toThrow(`${t} are append-only`);
      }
    }
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 1, replies: 1 });
  });

  // RFC 8 Table 4.5, rows 1 and 2: the rules within one table are CHECKs, so they hold even for a
  // direct INSERT by the owner; the rules that span two tables are explain_more's and ask's.
  test(`${name}: conversations: an ask conversation needs a passage and an explain one refuses it, even for the owner`, async () => {
    const db = await open();
    const owner = db.as("school_owner");
    const insert = (kind: string, passage: string | null) => owner.query(
      "INSERT INTO school.conversations (conversation_id, course, lesson, block_id, kind, passage, at) VALUES ($1, 'c', 'l1', 'p1', $2, $3, $4)",
      [crypto.randomUUID(), kind, passage, at]);
    await expect(insert("ask", null), "an ask conversation with no passage").rejects.toThrow("conversations_kind_passage");
    await expect(insert("explain", "the metal vibrates"), "an explain conversation with a passage").rejects.toThrow("conversations_kind_passage");
    await expect(insert("chat", "the metal vibrates"), "another kind").rejects.toThrow("conversations_kind");
    await expect(owner.query("INSERT INTO school.conversations (conversation_id, course, lesson, block_id, passage, at) VALUES ($1, 'c', 'l1', 'p1', 'the metal vibrates', $2)",
      [crypto.randomUUID(), at]), "no kind: a conversation names its own").rejects.toThrow('"kind"');
    expect(await counts(owner)).toEqual({ conversations: 0, questions: 0, replies: 0 });
    await insert("ask", "the metal vibrates");
    await insert("explain", null);
    expect(await counts(owner)).toEqual({ conversations: 2, questions: 0, replies: 0 });
  });

  test(`${name}: conversations: a turn has text and no pitch, or a pitch and mastery and no text, even for the owner`, async () => {
    const db = await open();
    await populate(db.record);
    const owner = db.as("school_owner");
    const [row] = await owner.query<{ conversation_id: string; encounter_id: string }>(
      "SELECT conversation_id::text, encounter_id::text FROM school.questions", []);
    const insert = async (text: string | null, pitch: string | null, mastery: unknown) => {
      const [x] = await owner.query<{ seq: string }>(
        "INSERT INTO school.exposures (exposure_id, encounter_id, block_id, kind, at) VALUES ($1, $2, NULL, 'ai-help', $3) RETURNING seq::text",
        [crypto.randomUUID(), row!.encounter_id, at]);
      return owner.query("INSERT INTO school.questions (question_id, conversation_id, encounter_id, text, pitch, mastery, exposure_seq, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [crypto.randomUUID(), row!.conversation_id, row!.encounter_id, text, pitch, mastery, x!.seq, at]);
    };
    for (const [text, pitch, mastery, constraint] of [
      [null, null, null, "questions_request"], ["Why?", "first", MASTERY, "questions_request"], [null, "first", null, "questions_request"],
      [null, null, MASTERY, "questions_request"], ["Why?", null, MASTERY, "questions_request"], [null, "louder", MASTERY, "questions_pitch"],
      [null, "first", [], "questions_mastery"], [null, "first", { scope: MASTERY.scope, lesson: MASTERY.lesson, course: MASTERY.course }, "questions_mastery"],
      [null, "first", { ...MASTERY, scope: 1 }, "questions_mastery"],
    ] as const) await expect(insert(text, pitch, mastery), JSON.stringify([text, pitch, mastery])).rejects.toThrow(constraint);
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 1, replies: 1 });
    await insert("Why?", null, null);
    await insert(null, "first", MASTERY);
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 3, replies: 1 });
  });

  // Baker Street F-1 (flyingrobots/school#248): every row the table takes must read back through the
  // port, since one the read could not parse would break its lesson's conversations for good.
  test(`${name}: conversations: school_app's direct explain_more call with mastery the read could not parse is refused, and the lesson still reads`, async () => {
    const db = await open();
    await populateExplain(db.record);
    const app = db.as("school_app");
    const [e] = await db.as("school_owner").query<{ id: string }>("SELECT encounter_id::text AS id FROM school.questions", []);
    const call = (mastery: unknown) => app.query("SELECT * FROM school.explain_more($1, $2, $3, 'p1', 'first', $4, $5)",
      [crypto.randomUUID(), crypto.randomUUID(), e!.id, mastery, at]);
    for (const bad of [{ ...MASTERY, scope: {} }, { ...MASTERY, scope: { ...MASTERY.scope, settling: -1 } }]) {
      await expect(call(bad), JSON.stringify(bad)).rejects.toThrow("questions_mastery");
    }
    expect(await call(MASTERY)).toEqual([{ explain_more: "stored" }]);
    expect((await db.record.lessonConversations("c", "l1")).map((c) => c.kind)).toEqual(["explain", "explain"]);
  });

  // Baker Street round 1 of flyingrobots/school#454, F-1: the read shows each turn's time as an ISO
  // instant, with a four-digit year from 1 to 9999. school.iso makes NULL of an infinite time and five
  // digits of a year after 9999, which the read refuses, and drops the era of a year before 1 (Postgres's
  // BC), showing it as year 1 or later, so a call that stored one would break or misdate its lesson's
  // conversations for good.
  test(`${name}: conversations: school_app's direct ask, explain_more and record_reply calls with a time the read cannot show are refused, and the lesson still reads`, async () => {
    const db = await open();
    await populateExplain(db.record);
    const app = db.as("school_app");
    const [e] = await db.as("school_owner").query<{ id: string }>("SELECT encounter_id::text AS id FROM school.questions", []);
    const askAt = (t: string, question = crypto.randomUUID()) => app.query(
      "SELECT * FROM school.ask($1, $2, $3, 'p1', 'the metal vibrates', 'Why?', $4)", [crypto.randomUUID(), question, e!.id, t]);
    const explainAt = (t: string) => app.query("SELECT * FROM school.explain_more($1, $2, $3, 'p1', 'first', $4, $5)",
      [crypto.randomUUID(), crypto.randomUUID(), e!.id, MASTERY, t]);
    const question = crypto.randomUUID();
    expect(await askAt(at, question)).toEqual([{ ask: "stored" }]);
    const replyAt = (t: string) => app.query("SELECT * FROM school.record_reply($1, 'succeeded', 'Because.', '[]', 'a', NULL, NULL, NULL, $2)",
      [question, t]);
    for (const bad of ["infinity", "-infinity", "10000-01-01T00:00:00.000Z", "0001-12-31 23:59:59+00 BC"]) {
      await expect(askAt(bad), `ask at ${bad}`).rejects.toThrow("conversations_at");
      await expect(explainAt(bad), `explain_more at ${bad}`).rejects.toThrow("conversations_at");
      await expect(replyAt(bad), `record_reply at ${bad}`).rejects.toThrow("replies_at");
    }
    expect(await counts(db.as("school_owner"))).toEqual({ conversations: 2, questions: 2, replies: 1 });
    expect(await explainAt("0001-01-01T00:00:00.000Z")).toEqual([{ explain_more: "stored" }]);
    expect(await replyAt("9999-12-31T23:59:59.999Z")).toEqual([{ record_reply: "stored" }]);
    const read = await db.record.lessonConversations("c", "l1");
    expect(read.map((c) => c.at)).toContain("0001-01-01T00:00:00.000Z");
  });

  test(`${name}: conversations: a turn's time is one the read can show, even for the owner`, async () => {
    const db = await open();
    await populate(db.record);
    const owner = db.as("school_owner");
    const [row] = await owner.query<{ conversation_id: string; encounter_id: string }>(
      "SELECT conversation_id::text, encounter_id::text FROM school.questions", []);
    const question = async (t: string) => {
      const [x] = await owner.query<{ seq: string }>(
        "INSERT INTO school.exposures (exposure_id, encounter_id, block_id, kind, at) VALUES ($1, $2, NULL, 'ai-help', $3) RETURNING seq::text",
        [crypto.randomUUID(), row!.encounter_id, at]);
      return owner.query("INSERT INTO school.questions (question_id, conversation_id, encounter_id, text, exposure_seq, at) VALUES ($1, $2, $3, 'Why?', $4, $5)",
        [crypto.randomUUID(), row!.conversation_id, row!.encounter_id, x!.seq, t]);
    };
    for (const bad of ["infinity", "-infinity", "10000-01-01T00:00:00.000Z", "0001-12-31 23:59:59+00 BC"]) {
      await expect(question(bad), bad).rejects.toThrow("questions_at");
    }
    expect(await counts(owner)).toEqual({ conversations: 1, questions: 1, replies: 1 });
  });

  // ---- The teacher's tables (RFC 11 §5.6, Figure 5.4; flyingrobots/school#385) ---------------------

  test(`${name}: teacher: school_app may not insert, update, delete, read or truncate a key or a tool call`, async () => {
    const db = await open();
    await populateTeacher(db.record);
    const app = db.as("school_app");
    const owner = db.as("school_owner");
    const before = await teacherCounts(owner);
    let refused = 0;
    for (const t of TEACHER_TABLES) {
      for (const text of [`INSERT INTO school.${t} DEFAULT VALUES`, `UPDATE school.${t} SET at = at`, `DELETE FROM school.${t}`,
        `SELECT * FROM school.${t}`, `TRUNCATE school.${t}`]) {
        await expect(app.query(text, []), `school_app: ${text}`).rejects.toThrow(`permission denied for table ${t}`);
        refused++;
      }
    }
    expect(refused).toBe(10);
    expect(await teacherCounts(owner)).toEqual(before);
  });

  test(`${name}: teacher: a teacher conversation's rows, its keys and its tool calls refuse update, delete and truncate, even by their owner`, async () => {
    const db = await open();
    await populateTeacher(db.record);
    const owner = db.as("school_owner");
    // A row trigger fires only on a row, so each table holds at least one.
    const held = { conversations: 1, questions: 1, replies: 1, teacher_keys: 2, teacher_tool_calls: 1 };
    expect(await teacherCounts(owner)).toEqual(held);
    for (const text of [`UPDATE school.conversations SET passage = 'x'`, `UPDATE school.teacher_keys SET event = 'expired'`,
      `UPDATE school.teacher_tool_calls SET status = 'refused'`]) {
      await expect(owner.query(text, []), `school_owner: ${text}`).rejects.toThrow("are append-only");
    }
    for (const t of [...CONVERSATION_TABLES, ...TEACHER_TABLES]) {
      for (const text of [`UPDATE school.${t} SET at = at`, `DELETE FROM school.${t}`, `TRUNCATE school.${t} CASCADE`]) {
        await expect(owner.query(text, []), `school_owner: ${text}`).rejects.toThrow(`${t} are append-only`);
      }
    }
    expect(await teacherCounts(owner)).toEqual(held);
  });

  // RFC 11 Figure 5.4: for `teacher`, block_id is NULL and passage optional; every other kind keeps its block.
  test(`${name}: teacher: a teacher conversation has no block and a passage or none; an ask or explain one keeps its block, even for the owner`, async () => {
    const db = await open();
    const owner = db.as("school_owner");
    const insert = (kind: string, block: string | null, passage: string | null) => owner.query(
      "INSERT INTO school.conversations (conversation_id, course, lesson, block_id, kind, passage, at) VALUES ($1, 'c', 'l1', $2, $3, $4, $5)",
      [crypto.randomUUID(), block, kind, passage, at]);
    await expect(insert("teacher", "p1", null), "a teacher conversation with a block").rejects.toThrow("conversations_kind_block");
    await expect(insert("teacher", "p1", "the metal vibrates"), "a teacher conversation with a block and a passage").rejects.toThrow("conversations_kind_block");
    await expect(insert("ask", null, "the metal vibrates"), "an ask conversation with no block").rejects.toThrow("conversations_kind_block");
    await expect(insert("explain", null, null), "an explain conversation with no block").rejects.toThrow("conversations_kind_block");
    await expect(insert("teacher", null, ""), "an empty passage").rejects.toThrow("conversations_passage");
    await expect(insert("tutor", null, null), "another kind").rejects.toThrow("conversations_kind");
    expect((await teacherCounts(owner)).conversations).toBe(0);
    await insert("teacher", null, null);
    await insert("teacher", null, "the metal vibrates");
    await insert("ask", "p1", "the metal vibrates");
    await insert("explain", "p1", null);
    expect((await teacherCounts(owner)).conversations).toBe(4);
  });

  // flyingrobots/school#385, 2e, known failure mode: a plain key stored. The table takes only a
  // SHA-256 in lower-case hex, so even the owner cannot store a key's own text there.
  test(`${name}: teacher: a key is held only as its SHA-256: the table refuses a plain key, even from the owner`, async () => {
    const db = await open();
    const { conversationId } = await populateTeacher(db.record);
    const owner = db.as("school_owner");
    const insert = (hash: string) => owner.query("INSERT INTO school.teacher_keys (conversation_id, key_sha256, event, at) VALUES ($1, $2, 'issued', $3)",
      [conversationId, hash, at]);
    const plain = mintKey();
    for (const bad of [plain, sha256(plain).toUpperCase(), sha256(plain).slice(1), `${sha256(plain)}0`, ""]) {
      await expect(insert(bad), JSON.stringify(bad)).rejects.toThrow("teacher_keys_sha256");
    }
    await expect(owner.query("INSERT INTO school.teacher_keys (conversation_id, key_sha256, event, at) VALUES ($1, $2, 'lost', $3)",
      [conversationId, sha256(plain), at]), "another event").rejects.toThrow("teacher_keys_event");
    expect((await teacherCounts(owner)).teacher_keys).toBe(2);
  });

  test(`${name}: teacher: school_app's direct ask_teacher and teacher_key_event with a plain key raise or are rejected, and store nothing`, async () => {
    const db = await open();
    const { conversationId } = await populateTeacher(db.record);
    const app = db.as("school_app");
    const owner = db.as("school_owner");
    const before = await teacherCounts(owner);
    const [e] = await owner.query<{ id: string }>("SELECT encounter_id::text AS id FROM school.questions", []);
    const plain = mintKey();
    await expect(app.query("SELECT * FROM school.ask_teacher($1, $2, $3, NULL, $4, 'Can you help?', $5)",
      [crypto.randomUUID(), crypto.randomUUID(), e!.id, plain, at]), "ask_teacher").rejects.toThrow("teacher_keys_sha256");
    expect(await app.query("SELECT * FROM school.teacher_key_event($1, $2, 'revoked', $3)", [conversationId, plain, at]))
      .toEqual([{ teacher_key_event: "rejected" }]);
    await expect(app.query("SELECT * FROM school.teacher_key_event($1, $2, 'issued', $3)", [conversationId, plain, at]), "teacher_key_event")
      .rejects.toThrow("teacher_keys_sha256");
    expect(await teacherCounts(owner)).toEqual(before);
  });

  // flyingrobots/school#385, 2d: only a key hash is ever stored. Harvested over every table of the
  // record, so a new column or table cannot slip past a hand-written list.
  test(`${name}: teacher: no table of the record holds a key's text; its hash is in teacher_keys alone`, async () => {
    const db = await open();
    const { key } = await populateTeacher(db.record);
    const owner = db.as("school_owner");
    const tables = (await owner.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'school' ORDER BY 1", [])).map((x) => x.t);
    expect(tables).toEqual(expect.arrayContaining([...CONVERSATION_TABLES, ...TEACHER_TABLES, "exposures", "encounters"]));
    const holding = async (text: string) => {
      const found: Record<string, number> = {};
      for (const t of tables) {
        const [n] = await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM school.${t} x WHERE strpos(x::text, $1) > 0`, [text]);
        if (n!.n > 0) found[t] = n!.n;
      }
      return found;
    };
    expect(tables.length).toBeGreaterThanOrEqual(20);
    expect(await holding(key)).toEqual({});
    expect(await holding(sha256(key))).toEqual({ teacher_keys: 2 });
  });

  test(`${name}: teacher: a tool call's tool, status, arguments, result, ordinal, agent and time are held to the shape the read takes, even for the owner`, async () => {
    const db = await open();
    const { questionId } = await populateTeacher(db.record);
    const owner = db.as("school_owner");
    const insert = (o: { tool?: string; status?: string; arguments?: unknown; result?: unknown; ordinal?: number; agent?: string | null; ms?: number; at?: string }) =>
      owner.query("INSERT INTO school.teacher_tool_calls (call_id, question_id, ordinal, tool, arguments, status, result, agent, ms, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        [crypto.randomUUID(), questionId, o.ordinal ?? 2, o.tool ?? "read_notes", o.arguments ?? {}, o.status ?? "ok", o.result ?? {},
          o.agent === undefined ? "claude" : o.agent, o.ms ?? 1, o.at ?? at]);
    for (const [bad, constraint] of [
      [{ tool: "read_files" }, "teacher_tool_calls_tool"], [{ status: "stopped" }, "teacher_tool_calls_status"],
      [{ arguments: [] }, "teacher_tool_calls_arguments"], [{ result: [1] }, "teacher_tool_calls_result"],
      [{ ordinal: 0 }, "teacher_tool_calls_ordinal"], [{ agent: "" }, "teacher_tool_calls_agent"], [{ ms: -1 }, "teacher_tool_calls_ms"],
      [{ at: "infinity" }, "teacher_tool_calls_at"], [{ ordinal: 1 }, "teacher_tool_calls_turn_ordinal"],
    ] as const) await expect(insert(bad), JSON.stringify(bad)).rejects.toThrow(constraint);
    expect((await teacherCounts(owner)).teacher_tool_calls).toBe(1);
    await insert({ agent: null });
    expect((await teacherCounts(owner)).teacher_tool_calls).toBe(2);
  });
}
