// The conversation tables' storage rules (RFC 6 §5.2, Figure 5.1; flyingrobots/school#225, and their
// extension for explanations, RFC 8 Table 4.5; flyingrobots/school#248), on every
// driver of the Postgres adapter. The contract (./learning-record.ts) speaks only through the port;
// these speak to the tables, as the roles the migrations create, because the promise is the
// tables': the record is append-only, and school_app reaches it only through the functions.
// Registered on PGlite (server/adapters/postgres.test.ts) and on Bun.SQL
// (server/adapters/bunsql.test.ts) under the same titles, so CI's Postgres gate pairs them.
import { expect, test } from "bun:test";
import type { Block, ExplainMastery } from "../core/model.ts";
import type { LearningRecord } from "../core/ports.ts";
import type { Sql } from "../adapters/sql.ts";

/** A fresh, migrated record, and its database as each role the migrations create. */
export type RecordTables = { record: LearningRecord; as(role: "school_app" | "school_owner"): Sql };

/** The three tables RFC 6 Figure 5.1 adds. */
export const CONVERSATION_TABLES = ["conversations", "questions", "replies"] as const;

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
}
