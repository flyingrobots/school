// The LearningRecord contract (RFC 1, "The learning record contract"; RFC 3, §4). Every adapter
// of the port must pass this suite, so PGlite and real Postgres cannot drift apart.
// It speaks only through the port; storage-level rules (append-only triggers, privileges) are
// tested beside each adapter, since how they are enforced is the adapter's business.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  ExposureKind, type AskQuestion, type AuthoringDecision, type AuthoringDraft, type AuthoringRequest, type Block, type CourseInstall, type DecisionNoteInput, type DueItem, type GradingRecord,
  type ExplainRequest, type InstalledCourse, type LessonHelp, type Mastery, type MasteryRollup, type ReplyRecord, type RecordedDecision, type RecordedDraft, type RecordedRequest,
  type TeacherTurn, type ToolCallRecord,
} from "../core/model.ts";
import type { LearningRecord } from "../core/ports.ts";

/**
 * Six hours: `school.open_encounter`'s resume window. 0001_init.sql's comment calls it
 * server/record.ts RESUME_WINDOW_MS; that module went with SQLite (flyingrobots/school#49).
 */
export const RESUME_WINDOW_MS = 6 * 60 * 60 * 1000;

const quiz = (id: string): Block => ({
  type: "quiz", id, q: "Which?", why: "Because.",
  choices: [{ id: "wrong", text: "Wrong one", correct: false }, { id: "right", text: "Right one", correct: true }],
});
const explain: Block = {
  type: "explain", id: "e1", prompt: "Say why.", model: "Because it is so.",
  sources: [{ id: "src", title: "Source", text: "It is so because of reasons." }],
};
const lesson = (id: string, children: Block[], subtitle = ""): Block => ({ type: "page", id, title: id, subtitle, children });

const T0 = Date.parse("2026-11-21T10:00:00Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const uuid = () => crypto.randomUUID();

const failed = (submissionId: string, error: string): GradingRecord => ({
  status: "failed", findings: null, error, submissionId, rubricVersion: "rubric-v1", promptVersion: "prompt-v1",
  adapter: "test", model: null, sources: [], raw: null,
});
const succeeded = (submissionId: string): GradingRecord => ({
  status: "succeeded", error: null, submissionId, rubricVersion: "rubric-v1", promptVersion: "prompt-v1",
  adapter: "test", model: "m", sources: [], raw: "{}",
  findings: {
    insufficient_evidence: false, summary: "Good.", contradictions: [],
    fidelity: { verdict: "meets", note: "" }, completeness: { verdict: "partly", note: "" }, accessibility: { verdict: "meets", note: "" },
  },
});

// Installs (RFC 7 §7). A hash here is any lowercase hex of the right length: the record checks shapes, not content.
const hex = (n: number, c: string) => c.repeat(n);
const gitInstall = (o: Partial<Extract<CourseInstall, { source: "git" }>> = {}): CourseInstall => ({
  id: uuid(), course: "bells", source: "git", url: "https://github.com/flyingrobots/school-bells.git", bundleSha256: null,
  commit: hex(40, "a"), contentSha256: hex(64, "c"), title: "Bells", format: 1, ...o,
});
const bundleInstall = (o: Partial<Extract<CourseInstall, { source: "bundle" }>> = {}): CourseInstall => ({
  id: uuid(), course: "bells", source: "bundle", url: null, bundleSha256: hex(64, "b"),
  commit: hex(64, "d"), contentSha256: hex(64, "e"), title: "Bells", format: null, ...o,
});
const current = (i: CourseInstall, now: string, trusted = false): InstalledCourse => ({ ...i, at: now, trusted });

// Authoring (RFC 9 §5.5). The record checks shapes and order; what a draft holds is the course store's.
type Ready = Extract<AuthoringDraft, { status: "ready" }>;
type Refused = Extract<AuthoringDraft, { status: "refused" }>;
type Failed = Extract<AuthoringDraft, { status: "failed" }>;
const authoringRequest = (base: CourseInstall, o: Partial<AuthoringRequest> = {}): AuthoringRequest => ({
  id: uuid(), course: base.course, baseInstallId: base.id, text: "Add a lesson on rounds after the plain hunt lesson.",
  skillSha256: hex(64, "5"), schoolVersion: "0.1.0", ...o,
});
const readyDraft = (req: AuthoringRequest, o: Partial<Ready> = {}): Ready => ({
  id: uuid(), requestId: req.id, round: 1, status: "ready", agent: "claude", commit: hex(40, "7"), contentSha256: hex(64, "8"),
  checkMessage: null, inputTokens: 1200, outputTokens: 340, ...o,
});
const refusedDraft = (req: AuthoringRequest, o: Partial<Refused> = {}): Refused => ({
  id: uuid(), requestId: req.id, round: 1, status: "refused", agent: "claude", commit: hex(40, "9"), contentSha256: hex(64, "6"),
  checkMessage: "lessons/0002-rounds.json > q1: exactly one choice must be correct", inputTokens: 1100, outputTokens: 300, ...o,
});
const failedDraft = (req: AuthoringRequest, o: Partial<Failed> = {}): Failed => ({
  id: uuid(), requestId: req.id, round: 1, status: "failed", agent: null, commit: null, contentSha256: null, checkMessage: null,
  inputTokens: null, outputTokens: null, ...o,
});
/** The `authored` install a ready draft becomes, on the install its request was based on. */
const authoredInstall = (base: CourseInstall, d: Ready, o: Partial<Extract<CourseInstall, { source: "authored" }>> = {}): CourseInstall => ({
  id: uuid(), course: base.course, source: "authored", url: null, bundleSha256: null, parentInstallId: base.id, draftId: d.id,
  commit: d.commit, contentSha256: d.contentSha256, title: base.title, format: base.format, ...o,
});
const PATCH = "From 7777777777777777777777777777777777777777 Mon Sep 17 00:00:00 2001\nSubject: [PATCH] Add a lesson on rounds\n";
const accept = (d: AuthoringDraft, install: CourseInstall, patch = PATCH): Extract<AuthoringDecision, { decision: "accepted" }> =>
  ({ id: uuid(), draftId: d.id, decision: "accepted", installId: install.id, patch });
const discard = (d: AuthoringDraft): AuthoringDecision => ({ id: uuid(), draftId: d.id, decision: "discarded", installId: null, patch: null });
const recordedRequest = (req: AuthoringRequest, now: string, drafts: RecordedDraft[] = []): RecordedRequest => ({ ...req, at: now, drafts });
const recordedDraft = (d: AuthoringDraft, now: string, decision: RecordedDecision | null = null): RecordedDraft => {
  const { requestId: _, ...rest } = d;
  return { ...rest, at: now, decision };
};
const recordedDecision = (d: AuthoringDecision, now: string): RecordedDecision => {
  const { draftId: _, ...rest } = d;
  return { ...rest, at: now };
};

/** A small seeded generator (mulberry32), so a fuzz case replays from its seed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** CI's fixed seed; SCHOOL_TEST_SEED replays or explores another. */
const FUZZ_SEED = Number(process.env.SCHOOL_TEST_SEED ?? 232);

/**
 * Register the contract's tests for one adapter. `make` returns a fresh, empty record each time.
 * Every adapter records exposures and must pass the aid cases (RFC 2 §3).
 */
export function learningRecordContract(name: string, make: () => Promise<LearningRecord>): void {
  const t = (title: string, fn: (r: LearningRecord) => Promise<void>) => test(`${name}: ${title}`, async () => fn(await make()));
  /** An aid case (RFC 2 §3). */
  const tx = (title: string, fn: (r: LearningRecord) => Promise<void>) => test(`${name}: aid: ${title}`, async () => fn(await make()));

  t("wrong, then right, then a resend: correctness and first try are derived, and the resend is a duplicate", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    expect(e.resumed).toBe(false);
    const rightId = uuid();
    expect(await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1000 }, at(1000)))
      .toEqual({ status: "stored", correct: false, firstTry: true });
    expect(await r.submit({ submissionId: rightId, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 2000 }, at(2000)))
      .toEqual({ status: "stored", correct: true, firstTry: false });
    expect(await r.submit({ submissionId: rightId, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 2000 }, at(3000)))
      .toEqual({ status: "duplicate", correct: true, firstTry: false });
    expect(await r.encounterAnswers(e.id)).toEqual([
      { blockId: "q1", choiceId: "wrong", correct: false },
      { blockId: "q1", choiceId: "right", correct: true },
    ]);
  });

  t("correctness comes from the snapshot, not from the client", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    const forged = { submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 5, correct: true };
    expect(await r.submit(forged, at(1))).toMatchObject({ status: "stored", correct: false });
  });

  t("a reload inside the resume window resumes the encounter, so first try does not reset", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1000));
    const e2 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(60_000) });
    expect(e2).toEqual({ id: e1.id, hash: e1.hash, resumed: true });
    expect(await r.submit({ submissionId: uuid(), encounterId: e2.id, blockId: "q1", choiceId: "right", ms: 1 }, at(61_000)))
      .toMatchObject({ firstTry: false });
  });

  t("the resume window runs from the last answer, and past it a new encounter starts afresh", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(RESUME_WINDOW_MS - 1000));
    expect((await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(RESUME_WINDOW_MS + 1000) })).id).toBe(e1.id);
    const later = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(3 * RESUME_WINDOW_MS) });
    expect(later.id).not.toBe(e1.id);
    expect(later.resumed).toBe(false);
    expect(await r.submit({ submissionId: uuid(), encounterId: later.id, blockId: "q1", choiceId: "right", ms: 1 }, at(3 * RESUME_WINDOW_MS + 1)))
      .toMatchObject({ firstTry: true });
  });

  t("an explanation is activity: one written late in the window keeps the encounter open past it", async (r) => {
    const page = lesson("l1", [quiz("q1"), explain]);
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    await r.saveExplanation({ submissionId: uuid(), encounterId: e1.id, blockId: "e1", text: "Because.", ms: 1 }, at(RESUME_WINDOW_MS - 1000));
    expect(await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(RESUME_WINDOW_MS + 1000) }))
      .toEqual({ id: e1.id, hash: e1.hash, resumed: true });
  });

  t("grading is not the learner's activity: a late grading does not keep the encounter open", async (r) => {
    const page = lesson("l1", [explain]);
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    const id = uuid();
    await r.saveExplanation({ submissionId: id, encounterId: e1.id, blockId: "e1", text: "Because.", ms: 1 }, at(1000));
    await r.recordGrading(succeeded(id), at(2 * RESUME_WINDOW_MS));
    const later = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(2 * RESUME_WINDOW_MS + 1000) });
    expect(later.id).not.toBe(e1.id);
    expect(later.resumed).toBe(false);
  });

  t("an edited lesson is a new snapshot and a new encounter; the old answers stay with the old one", async (r) => {
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "right", ms: 1 }, at(1));
    const e2 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")], "edited"), now: at(2) });
    expect(e2.hash).not.toBe(e1.hash);
    expect(e2.id).not.toBe(e1.id);
    expect(await r.encounterAnswers(e1.id)).toHaveLength(1);
    expect(await r.encounterAnswers(e2.id)).toEqual([]);
  });

  t("the same content in any key order is the same snapshot", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const shuffled = JSON.parse(JSON.stringify({ children: page.type === "page" ? page.children : [], subtitle: "", title: "l1", id: "l1", type: "page" }));
    const a = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    const b = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: shuffled, now: at(1) });
    expect(b).toEqual({ id: a.id, hash: a.hash, resumed: true });
  });

  t("a choice, block or encounter that is not in the snapshot is rejected and stores nothing", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    expect(await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "nope", ms: 1 }, at(1))).toEqual({ status: "rejected" });
    expect(await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q9", choiceId: "right", ms: 1 }, at(1))).toEqual({ status: "rejected" });
    expect(await r.submit({ submissionId: uuid(), encounterId: uuid(), blockId: "q1", choiceId: "right", ms: 1 }, at(1))).toEqual({ status: "rejected" });
    expect(await r.encounterAnswers(e.id)).toEqual([]);
  });

  t("reusing a submission id for a different answer is a conflict, and the first answer stands", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    const id = uuid();
    await r.submit({ submissionId: id, encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    expect(await r.submit({ submissionId: id, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(2))).toEqual({ status: "conflict" });
    expect((await r.encounterAnswers(e.id)).map((a) => a.choiceId)).toEqual(["wrong"]);
  });

  t("a submission resent fifty times is stored once", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    const s = { submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 };
    for (let i = 0; i < 50; i++) await r.submit(s, at(i));
    expect(await r.encounterAnswers(e.id)).toHaveLength(1);
  });

  t("course progress lists each lesson's quizzes ever answered correctly, across encounters", async (r) => {
    const page = lesson("l1", [quiz("q1"), quiz("q2")]);
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "right", ms: 1 }, at(1));
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q2", choiceId: "wrong", ms: 1 }, at(2));
    const e2 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(10 * RESUME_WINDOW_MS) });
    await r.submit({ submissionId: uuid(), encounterId: e2.id, blockId: "q1", choiceId: "right", ms: 1 }, at(10 * RESUME_WINDOW_MS + 1));
    expect(await r.lessonProgress("c")).toEqual({ l1: ["q1"] });
    expect(await r.lessonProgress("other")).toEqual({});
  });

  // Since the learner was last here (flyingrobots/school#165).
  t("study days are the local days with an answer or a saved explanation, per course, in the window (flyingrobots/school#177)", async (r) => {
    const DAY = 24 * 3600 * 1000;
    expect(await r.studyDays({ from: at(-DAY), to: at(4 * DAY), tz: "UTC" })).toEqual([]);
    const page = lesson("l1", [quiz("q1"), explain]);
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) }); // 21 Nov, 10:00 UTC
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(90 * 60_000)); // 11:30 UTC
    await r.saveExplanation({ submissionId: uuid(), encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(DAY)); // 22 Nov
    // A visit is not study: a view on the 23rd, and a lesson opened on the 24th with nothing answered.
    await r.recordView({ course: "d", lesson: "x" }, at(2 * DAY));
    await r.openEncounter({ course: "d", lesson: "x", aidTracking: null, page: lesson("x", [quiz("q1")]), now: at(3 * DAY) });
    expect(await r.studyDays({ from: at(-DAY), to: at(4 * DAY), tz: "UTC" })).toEqual([
      { course: "c", day: "2026-11-21" },
      { course: "c", day: "2026-11-22" },
    ]);
    // In Auckland (UTC+13) the answer at 11:30 UTC falls on the 22nd; the opening on the 21st is no study.
    expect(await r.studyDays({ from: at(-DAY), to: at(DAY / 2), tz: "Pacific/Auckland" })).toEqual([{ course: "c", day: "2026-11-22" }]);
    // The window is half-open: [from, to).
    expect(await r.studyDays({ from: at(DAY), to: at(2 * DAY), tz: "UTC" })).toEqual([{ course: "c", day: "2026-11-22" }]);
  });

  // The learner's chosen time zone (flyingrobots/school#181): appended, never edited; the newest wins.
  t("no time zone is chosen at first; each choice is kept, the newest wins, and null goes back to automatic", async (r) => {
    expect(await r.timeZone()).toBeNull();
    await r.chooseTimeZone("Pacific/Auckland", at(0));
    expect(await r.timeZone()).toBe("Pacific/Auckland");
    await r.chooseTimeZone("America/Los_Angeles", at(1000));
    expect(await r.timeZone()).toBe("America/Los_Angeles");
    await r.chooseTimeZone(null, at(2000));
    expect(await r.timeZone()).toBeNull();
  });

  t("the latest feedback is the newest succeeded grading, with where its explanation was written; none before one", async (r) => {
    expect(await r.latestFeedback()).toBeNull();
    const page = lesson("l1", [explain]);
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page, now: at(0) });
    const first = uuid(), second = uuid();
    await r.saveExplanation({ submissionId: first, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(1000));
    await r.recordGrading(failed(first, "the bridge could not be reached"), at(2000));
    expect(await r.latestFeedback()).toBeNull();
    await r.recordGrading(succeeded(first), at(3000));
    await r.saveExplanation({ submissionId: second, encounterId: e.id, blockId: "e1", text: "Because, again.", ms: 1 }, at(4000));
    await r.recordGrading(succeeded(second), at(5000));
    expect(await r.latestFeedback()).toEqual({
      submissionId: second, course: "c", lesson: "l1", blockId: "e1", model: "m", findings: succeeded(second).findings!, at: at(5000),
    });
    // A failed retry of an earlier submission does not hide the newest success.
    await r.recordGrading(failed(first, "the bridge could not be reached"), at(6000));
    expect((await r.latestFeedback())?.submissionId).toBe(second);
  });

  t("where the learner left off is null on an empty record", async (r) => {
    expect(await r.lastStudied()).toBeNull();
  });

  t("where the learner left off is the lesson of their latest opening, answer, explanation or view", async (r) => {
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1"), explain]), now: at(0) });
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l1", at: at(0) });
    const e2 = await r.openEncounter({ course: "c", lesson: "l2", aidTracking: null, page: lesson("l2", [quiz("q2")]), now: at(1000) });
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l2", at: at(1000) });
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(2000));
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l1", at: at(2000) });
    await r.submit({ submissionId: uuid(), encounterId: e2.id, blockId: "q2", choiceId: "right", ms: 1 }, at(3000));
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l2", at: at(3000) });
    await r.saveExplanation({ submissionId: uuid(), encounterId: e1.id, blockId: "e1", text: "Because.", ms: 1 }, at(4000));
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l1", at: at(4000) });
    await r.recordView({ course: "d", lesson: "x" }, at(5000));
    expect(await r.lastStudied()).toEqual({ course: "d", lesson: "x", at: at(5000) });
  });

  t("an answer the record refuses does not move where the learner left off", async (r) => {
    const e1 = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(0) });
    await r.openEncounter({ course: "c", lesson: "l2", aidTracking: null, page: lesson("l2", [quiz("q2")]), now: at(1000) });
    expect(await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "no-such-quiz", choiceId: "right", ms: 1 }, at(2000)))
      .toEqual({ status: "rejected" });
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l2", at: at(1000) });
  });

  t("an explanation is saved once; a resend is a duplicate and different text under its id a conflict", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [explain]), now: at(0) });
    const s = { submissionId: uuid(), encounterId: e.id, blockId: "e1", text: "Because reasons.", ms: 10 };
    expect(await r.saveExplanation(s, at(1))).toEqual({ status: "stored" });
    expect(await r.saveExplanation(s, at(2))).toEqual({ status: "duplicate" });
    expect(await r.saveExplanation({ ...s, text: "Other." }, at(3))).toEqual({ status: "conflict" });
    const saved = await r.explanation(s.submissionId);
    expect(saved?.block).toEqual(explain as never);
    expect(saved?.state).toEqual({ submissionId: s.submissionId, blockId: "e1", text: "Because reasons.", at: at(1), grading: null });
  });

  t("an explanation for a block that is not an explain block in the snapshot, or no encounter, is rejected", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1"), explain]), now: at(0) });
    expect(await r.saveExplanation({ submissionId: uuid(), encounterId: e.id, blockId: "q1", text: "x", ms: 1 }, at(1))).toEqual({ status: "rejected" });
    expect(await r.saveExplanation({ submissionId: uuid(), encounterId: uuid(), blockId: "e1", text: "x", ms: 1 }, at(1))).toEqual({ status: "rejected" });
    expect(await r.explanation(uuid())).toBeNull();
  });

  t("each grading attempt is stored; a retry supersedes the latest, and nothing is overwritten", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [explain]), now: at(0) });
    const id = uuid();
    await r.saveExplanation({ submissionId: id, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(1));
    const first = await r.recordGrading(failed(id, "the bridge could not be reached"), at(2));
    expect(first).toMatchObject({ status: "failed", error: "the bridge could not be reached", supersedes: null, model: null, at: at(2) });
    const second = await r.recordGrading(succeeded(id), at(3));
    expect(second).toMatchObject({ status: "succeeded", supersedes: first.id, model: "m", at: at(3) });
    expect(second.status === "succeeded" && second.findings.summary).toBe("Good.");
    expect((await r.explanation(id))?.state.grading).toEqual(second);
  });

  t("a reload sees the latest explanation per block, each with its latest grading", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", aidTracking: null, page: lesson("l1", [explain]), now: at(0) });
    const old = uuid();
    const latest = uuid();
    await r.saveExplanation({ submissionId: old, encounterId: e.id, blockId: "e1", text: "First go.", ms: 1 }, at(1));
    await r.saveExplanation({ submissionId: latest, encounterId: e.id, blockId: "e1", text: "Second go.", ms: 1 }, at(2));
    const g = await r.recordGrading(succeeded(latest), at(3));
    expect(await r.encounterExplanations(e.id)).toEqual([{ submissionId: latest, blockId: "e1", text: "Second go.", at: at(2), grading: g }]);
  });

  t("a view is recorded without error", async (r) => {
    await r.recordView({ course: "c", lesson: "l1" }, at(0));
  });

  // ---- Exposures and derived aid (RFC 2 §3, Listing 1; flyingrobots/school#29) ----------------

  const exposure = (encounterId: string, blockId: string, kind: ExposureKind = "model-answer") =>
    ({ exposureId: uuid(), encounterId, blockId, kind });
  const tracked = (r: LearningRecord, page: Block, now = at(0)) => r.openEncounter({ course: "c", lesson: "l1", page, now, aidTracking: 1 });

  tx("RFC 2 Figure 4: submit, reveal, revise is no recorded aid, then aided", async (r) => {
    const e = await tracked(r, lesson("l1", [explain]));
    const a = uuid();
    const b = uuid();
    expect(await r.saveExplanation({ submissionId: a, encounterId: e.id, blockId: "e1", text: "First go.", ms: 1 }, at(1))).toEqual({ status: "stored" });
    expect(await r.aid(a)).toBe("no-recorded-aid");
    expect(await r.recordExposure(exposure(e.id, "e1", "model-answer"), at(2))).toEqual({ status: "stored" });
    expect(await r.saveExplanation({ submissionId: b, encounterId: e.id, blockId: "e1", text: "Revised.", ms: 1 }, at(3))).toEqual({ status: "stored" });
    expect(await r.aid(b)).toBe("aided");
    // A later exposure never reclassifies earlier work.
    expect(await r.aid(a)).toBe("no-recorded-aid");
  });

  for (const kind of ExposureKind.options) {
    tx(`a ${kind} exposure is recorded, and makes the next answer to its block aided`, async (r) => {
      const e = await tracked(r, lesson("l1", [quiz("q1")]));
      const before = uuid();
      const after = uuid();
      await r.submit({ submissionId: before, encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
      expect(await r.recordExposure(exposure(e.id, "q1", kind), at(2))).toEqual({ status: "stored" });
      await r.submit({ submissionId: after, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(3));
      expect(await r.aid(before)).toBe("no-recorded-aid");
      expect(await r.aid(after)).toBe("aided");
    });
  }

  tx("an untracked encounter's aid is unknown, and it refuses exposures", async (r) => {
    const e = await r.openEncounter({ course: "c", lesson: "l1", page: lesson("l1", [quiz("q1"), explain]), now: at(0), aidTracking: null });
    const answer = uuid();
    const explanation = uuid();
    await r.submit({ submissionId: answer, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(1));
    expect(await r.recordExposure(exposure(e.id, "e1"), at(2))).toEqual({ status: "rejected" });
    await r.saveExplanation({ submissionId: explanation, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(3));
    expect(await r.aid(answer)).toBe("unknown");
    expect(await r.aid(explanation)).toBe("unknown");
  });

  tx("a tracked open does not resume an untracked encounter, or the reverse", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const untracked = await r.openEncounter({ course: "c", lesson: "l1", page, now: at(0), aidTracking: null });
    const on = await tracked(r, page, at(1));
    expect(on.id).not.toBe(untracked.id);
    expect(on.resumed).toBe(false);
    expect(await tracked(r, page, at(2))).toEqual({ id: on.id, hash: on.hash, resumed: true });
    expect((await r.openEncounter({ course: "c", lesson: "l1", page, now: at(3), aidTracking: null })).id).not.toBe(on.id);
  });

  tx("an exposure aids only its own block in its own encounter", async (r) => {
    const page = lesson("l1", [quiz("q1"), quiz("q2")]);
    const e1 = await tracked(r, page);
    await r.recordExposure(exposure(e1.id, "q1", "feedback"), at(1));
    const other = uuid();
    await r.submit({ submissionId: other, encounterId: e1.id, blockId: "q2", choiceId: "right", ms: 1 }, at(2));
    expect(await r.aid(other)).toBe("no-recorded-aid");
    const e2 = await tracked(r, page, at(10 * RESUME_WINDOW_MS));
    expect(e2.id).not.toBe(e1.id);
    const later = uuid();
    await r.submit({ submissionId: later, encounterId: e2.id, blockId: "q1", choiceId: "right", ms: 1 }, at(10 * RESUME_WINDOW_MS + 1));
    expect(await r.aid(later)).toBe("no-recorded-aid");
  });

  tx("before and after are the record's order, never the clock's", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2")]));
    // Shown first, though its clock reads later than the answer after it.
    await r.recordExposure(exposure(e.id, "q1"), at(9000));
    const aided = uuid();
    await r.submit({ submissionId: aided, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(1000));
    expect(await r.aid(aided)).toBe("aided");
    // Answered first, though its clock reads later than the exposure after it.
    const unaided = uuid();
    await r.submit({ submissionId: unaided, encounterId: e.id, blockId: "q2", choiceId: "right", ms: 1 }, at(9000));
    await r.recordExposure(exposure(e.id, "q2"), at(1000));
    expect(await r.aid(unaided)).toBe("no-recorded-aid");
  });

  tx("an exposure is stored once: a resend is a duplicate, and its id naming something else a conflict", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), explain]));
    const x = exposure(e.id, "e1", "model-answer");
    expect(await r.recordExposure(x, at(1))).toEqual({ status: "stored" });
    for (let i = 0; i < 5; i++) expect(await r.recordExposure(x, at(2 + i))).toEqual({ status: "duplicate" });
    expect(await r.recordExposure({ ...x, kind: "hint" }, at(8))).toEqual({ status: "conflict" });
    expect(await r.recordExposure({ ...x, blockId: "q1" }, at(8))).toEqual({ status: "conflict" });
    // The conflicting resend stored nothing: q1 still has no recorded aid.
    const answer = uuid();
    await r.submit({ submissionId: answer, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(9));
    expect(await r.aid(answer)).toBe("no-recorded-aid");
  });

  tx("an exposure for a block that is not a quiz or explain block in the snapshot, or for no encounter, is rejected", async (r) => {
    const page = lesson("l1", [{ type: "prose", id: "p1", html: "<p>Hi</p>" }, quiz("q1")]);
    const e = await tracked(r, page);
    expect(await r.recordExposure(exposure(e.id, "q9"), at(1))).toEqual({ status: "rejected" });
    expect(await r.recordExposure(exposure(e.id, "p1"), at(1))).toEqual({ status: "rejected" });
    expect(await r.recordExposure(exposure(e.id, "right"), at(1))).toEqual({ status: "rejected" }); // a choice id, not a block
    expect(await r.recordExposure(exposure(uuid(), "q1"), at(1))).toEqual({ status: "rejected" });
    // None of the rejected exposures was stored.
    const answer = uuid();
    await r.submit({ submissionId: answer, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(2));
    expect(await r.aid(answer)).toBe("no-recorded-aid");
  });

  tx("an exposure after the resume window is still its encounter's, and aids a later answer there", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    expect(await r.recordExposure(exposure(e.id, "q1", "feedback"), at(2 * RESUME_WINDOW_MS))).toEqual({ status: "stored" });
    const late = uuid();
    await r.submit({ submissionId: late, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(2 * RESUME_WINDOW_MS + 1));
    expect(await r.aid(late)).toBe("aided");
  });

  tx("the aid of a submission that does not exist is null", async (r) => {
    expect(await r.aid(uuid())).toBeNull();
  });
  // ---- Decision notes (RFC 2 §3 and §5; flyingrobots/school#31) --------------------------------

  const note = (o: Partial<DecisionNoteInput> & Pick<DecisionNoteInput, "evidence">): DecisionNoteInput => ({
    noteId: uuid(), choice: { course: "c", lesson: "l1", blockId: "q1" }, encounterId: null,
    rule: "due-review/wrong-first-try", reason: "The model answer helped you find this one. It's back so you can answer it from memory.", ...o,
  });
  const seqs = async (r: LearningRecord, encounterId: string, kind: string) =>
    (await r.encounterEvidence(encounterId)).filter((x) => x.kind === kind).map((x) => x.seq);

  tx("an encounter's evidence is every row it holds, by seq, with its kind and block", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), explain]));
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    await r.recordExposure(exposure(e.id, "q1", "feedback"), at(2));
    const x = uuid();
    await r.saveExplanation({ submissionId: x, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(3));
    await r.recordGrading(failed(x, "down"), at(4));
    const rows = await r.encounterEvidence(e.id);
    expect(rows.map((row) => [row.kind, row.blockId])).toEqual([
      ["encounter", null], ["answer", "q1"], ["exposure", "q1"], ["explanation", "e1"], ["grading", "e1"],
    ]);
    expect(rows.map((row) => row.seq)).toEqual(rows.map((row) => row.seq).sort((a, b) => a - b));
    expect(new Set(rows.map((row) => row.seq)).size).toBe(rows.length);
    expect(await r.encounterEvidence(uuid())).toEqual([]);
  });

  tx("decision note, golden: it cites a wrong first try and a later aided correction, and reads back for its choice and encounter", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const first = await tracked(r, page);
    const wrong = uuid();
    const fixed = uuid();
    await r.submit({ submissionId: wrong, encounterId: first.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    await r.recordExposure(exposure(first.id, "q1", "feedback"), at(2));
    await r.submit({ submissionId: fixed, encounterId: first.id, blockId: "q1", choiceId: "right", ms: 1 }, at(3));
    expect(await r.aid(fixed)).toBe("aided");
    const [wrongSeq, fixedSeq] = await seqs(r, first.id, "answer");
    const [shownSeq] = await seqs(r, first.id, "exposure");
    // The review is a later encounter, past the resume window, that the note was made for.
    const review = await tracked(r, page, at(4 * RESUME_WINDOW_MS));
    expect(review.id).not.toBe(first.id);
    const n = note({ encounterId: review.id, evidence: [wrongSeq!, shownSeq!, fixedSeq!] });
    const stored = await r.recordDecisionNote(n, at(4 * RESUME_WINDOW_MS + 1));
    expect(stored).toEqual({ status: "stored", note: {
      id: n.noteId, seq: expect.any(Number), choice: n.choice, encounterId: review.id, rule: n.rule, reason: n.reason,
      evidence: [wrongSeq!, shownSeq!, fixedSeq!], at: at(4 * RESUME_WINDOW_MS + 1),
    } });
    if (stored.status !== "stored") throw new Error("not stored");
    // Its evidence precedes it in the record's order.
    expect(Math.max(...stored.note.evidence)).toBeLessThan(stored.note.seq);
    expect(await r.decisionNotes(n.choice)).toEqual([stored.note]);
    expect(await r.encounterDecisionNotes(review.id)).toEqual([stored.note]);
    expect(await r.encounterDecisionNotes(first.id)).toEqual([]);
  });

  tx("a decision note citing a row that does not exist is refused, and stores nothing", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const [answer] = await seqs(r, e.id, "answer");
    const missing = 1_000_000_000;
    expect(await r.recordDecisionNote(note({ evidence: [missing] }), at(2))).toEqual({ status: "rejected" });
    expect(await r.recordDecisionNote(note({ evidence: [answer!, missing] }), at(3))).toEqual({ status: "rejected" });
    expect(await r.decisionNotes({ course: "c", lesson: "l1", blockId: "q1" })).toEqual([]);
  });

  tx("a decision note citing another course's evidence is refused", async (r) => {
    const mine = await tracked(r, lesson("l1", [quiz("q1")]));
    const theirs = await r.openEncounter({ course: "other", lesson: "l1", page: lesson("l1", [quiz("q1")]), now: at(1), aidTracking: 1 });
    await r.submit({ submissionId: uuid(), encounterId: mine.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(2));
    await r.submit({ submissionId: uuid(), encounterId: theirs.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(3));
    const [own] = await seqs(r, mine.id, "answer");
    const [foreign] = await seqs(r, theirs.id, "answer");
    expect(await r.recordDecisionNote(note({ evidence: [foreign!] }), at(4))).toEqual({ status: "rejected" });
    expect(await r.recordDecisionNote(note({ evidence: [own!, foreign!] }), at(5))).toEqual({ status: "rejected" });
    expect(await r.recordDecisionNote(note({ evidence: [own!] }), at(6))).toMatchObject({ status: "stored" });
    expect((await r.decisionNotes({ course: "c", lesson: "l1", blockId: "q1" })).map((x) => x.evidence)).toEqual([[own!]]);
  });

  tx("a decision note cites evidence, not notes: citing another note is refused", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const first = await r.recordDecisionNote(note({ evidence: await seqs(r, e.id, "answer") }), at(2));
    if (first.status !== "stored") throw new Error("not stored");
    expect(await r.recordDecisionNote(note({ evidence: [first.note.seq] }), at(3))).toEqual({ status: "rejected" });
  });

  tx("a decision note for an encounter of another course or lesson, or one without its block, is refused", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const e = await tracked(r, page);
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const evidence = await seqs(r, e.id, "answer");
    const otherLesson = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [quiz("q1")]), now: at(2), aidTracking: 1 });
    const otherCourse = await r.openEncounter({ course: "other", lesson: "l1", page, now: at(3), aidTracking: 1 });
    for (const encounterId of [otherLesson.id, otherCourse.id, uuid()]) {
      expect(await r.recordDecisionNote(note({ encounterId, evidence }), at(4))).toEqual({ status: "rejected" });
    }
    expect(await r.recordDecisionNote(note({ encounterId: e.id, choice: { course: "c", lesson: "l1", blockId: "q9" }, evidence }), at(5)))
      .toEqual({ status: "rejected" });
    // A course-level choice may be made for any encounter of the course.
    expect(await r.recordDecisionNote(note({ encounterId: otherLesson.id, choice: { course: "c", lesson: null, blockId: null }, evidence }), at(6)))
      .toMatchObject({ status: "stored" });
  });

  tx("a decision note is stored once: a resend is a duplicate, and its id naming another note a conflict", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const n = note({ evidence: await seqs(r, e.id, "answer") });
    const stored = await r.recordDecisionNote(n, at(2));
    if (stored.status !== "stored") throw new Error("not stored");
    expect(await r.recordDecisionNote(n, at(3))).toEqual({ status: "duplicate", note: stored.note });
    expect(await r.recordDecisionNote({ ...n, reason: "Another reason." }, at(4))).toEqual({ status: "conflict" });
    expect(await r.recordDecisionNote({ ...n, rule: "due-review/other-rule" }, at(4))).toEqual({ status: "conflict" });
    expect(await r.recordDecisionNote({ ...n, evidence: [...n.evidence, ...(await seqs(r, e.id, "encounter"))] }, at(4))).toEqual({ status: "conflict" });
    expect(await r.decisionNotes(n.choice)).toEqual([stored.note]);
  });

  tx("decision notes are read for exactly their choice: a course, a lesson and a block are different choices", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2")]));
    const evidence = await seqs(r, e.id, "encounter");
    const choices = [
      { course: "c", lesson: null, blockId: null }, { course: "c", lesson: "l1", blockId: null },
      { course: "c", lesson: "l1", blockId: "q1" }, { course: "c", lesson: "l1", blockId: "q2" },
    ];
    const ids: string[] = [];
    for (const [i, choice] of choices.entries()) {
      const n = note({ choice, evidence });
      ids.push(n.noteId);
      expect(await r.recordDecisionNote(n, at(10 + i))).toMatchObject({ status: "stored" });
    }
    for (const [i, choice] of choices.entries()) expect((await r.decisionNotes(choice)).map((x) => x.id)).toEqual([ids[i]!]);
    expect(await r.decisionNotes({ course: "other", lesson: null, blockId: null })).toEqual([]);
  });

  tx("a decision note keeps citing the rows it named after a reinterpretation: a later grading supersedes, the note does not move", async (r) => {
    const e = await tracked(r, lesson("l1", [explain]));
    const x = uuid();
    await r.saveExplanation({ submissionId: x, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(1));
    const judged = await r.recordGrading(failed(x, "down"), at(2));
    const evidence = [...await seqs(r, e.id, "explanation"), ...await seqs(r, e.id, "grading")];
    expect(evidence).toHaveLength(2);
    const stored = await r.recordDecisionNote(note({ choice: { course: "c", lesson: "l1", blockId: "e1" }, evidence }), at(3));
    if (stored.status !== "stored") throw new Error("not stored");
    const regraded = await r.recordGrading(succeeded(x), at(4));
    expect(regraded.supersedes).toBe(judged.id);
    const [again] = await r.decisionNotes({ course: "c", lesson: "l1", blockId: "e1" });
    expect(again).toEqual(stored.note);
    expect(again!.evidence).not.toContain(regraded.id);
    // The cited grading is still in the record, though no longer the latest.
    expect(await seqs(r, e.id, "grading")).toEqual([evidence[1]!, regraded.id]);
  });

  // ---- Due review (RFC 2 §5; flyingrobots/school#32) -------------------------------------------
  // The selector reads answers, first tries, exposures and the time each block was last answered,
  // all by seq, and returns the blocks due with the rule that chose each and the rows it cites.

  /** A case of the selector or of opening a lesson with review. */
  const dr = (title: string, fn: (r: LearningRecord) => Promise<void>) =>
    test(`${name}: due review: ${title}`, async () => fn(await make()));
  const DELAY = 20 * 60 * 60 * 1000;
  const due = (r: LearningRecord, blocks: string[], now: string, limit = 10) =>
    r.dueReview({ course: "c", blocks, now, delayMs: DELAY, limit });
  const answer = (r: LearningRecord, encounterId: string, blockId: string, choiceId: "right" | "wrong", now: string) =>
    r.submit({ submissionId: uuid(), encounterId, blockId, choiceId, ms: 1 }, now);
  /** The seqs of an encounter's rows of one kind for one block, oldest first. */
  const rowsOf = async (r: LearningRecord, encounterId: string, kind: string, blockId: string | null) =>
    (await r.encounterEvidence(encounterId)).filter((x) => x.kind === kind && x.blockId === blockId).map((x) => x.seq);

  dr("an item answered wrong first returns after its delay, citing the wrong answer, the help shown and the correction", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2")]));
    await answer(r, e.id, "q1", "wrong", at(1));
    await r.recordExposure(exposure(e.id, "q1", "feedback"), at(2));
    await answer(r, e.id, "q1", "right", at(3));
    await answer(r, e.id, "q2", "right", at(4)); // right first try, nothing shown before it: not due
    const [wrong, right] = await rowsOf(r, e.id, "answer", "q1");
    const [shown] = await rowsOf(r, e.id, "exposure", "q1");
    expect(await due(r, ["q1", "q2"], at(4 + DELAY - 2))).toEqual([]); // q1 was last seen less than the delay ago
    const items = await due(r, ["q1", "q2"], at(3 + DELAY));
    expect(items).toEqual([{
      blockId: "q1", rule: "due-review/wrong-first-try", answeredAt: at(1), corrected: true, shown: ["feedback"],
      lastSeen: at(3), evidence: [wrong!, shown!, right!],
    }]);
    // Reading is all it does: asking again gives the same answer.
    expect(await due(r, ["q1", "q2"], at(3 + DELAY))).toEqual(items);
  });

  dr("an item never put right returns, citing every answer in that encounter", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await answer(r, e.id, "q1", "wrong", at(1));
    await answer(r, e.id, "q1", "wrong", at(2));
    expect(await due(r, ["q1"], at(2 + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/wrong-first-try", answeredAt: at(1), corrected: false, shown: [],
      lastSeen: at(2), evidence: await rowsOf(r, e.id, "answer", "q1"),
    }]);
  });

  dr("an item answered right only after an exposure returns as aided, citing the exposure and the answer", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await r.recordExposure(exposure(e.id, "q1", "hint"), at(1));
    await answer(r, e.id, "q1", "right", at(2));
    await r.recordExposure(exposure(e.id, "q1", "feedback"), at(3)); // after the answer: no part of the reason
    const [hint] = await rowsOf(r, e.id, "exposure", "q1");
    expect(await due(r, ["q1"], at(2 + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/aided-first-try", answeredAt: at(2), corrected: false, shown: ["hint"],
      lastSeen: at(2), evidence: [hint!, ...await rowsOf(r, e.id, "answer", "q1")],
    }]);
  });

  dr("unknown aid: a right first try School was not watching returns, citing its untracked encounter, and never clears an item", async (r) => {
    const old = await r.openEncounter({ course: "c", lesson: "l1", page: lesson("l1", [quiz("q1"), quiz("q2")]), now: at(0), aidTracking: null });
    await answer(r, old.id, "q1", "right", at(1));
    const [opened] = await rowsOf(r, old.id, "encounter", null);
    expect(await due(r, ["q1"], at(1 + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/unknown-aid", answeredAt: at(1), corrected: false, shown: [],
      lastSeen: at(1), evidence: [opened!, ...await rowsOf(r, old.id, "answer", "q1")],
    }]);
    // q2 was answered wrong while School watched; a right first try a delay later, unwatched, does not clear it.
    const e = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [quiz("q2")]), now: at(2), aidTracking: 1 });
    await answer(r, e.id, "q2", "wrong", at(3));
    const late = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [quiz("q2")]), now: at(3 + DELAY), aidTracking: null });
    await answer(r, late.id, "q2", "right", at(4 + DELAY));
    const [item] = await due(r, ["q2"], at(4 + 2 * DELAY));
    expect(item).toMatchObject({ blockId: "q2", rule: "due-review/unknown-aid", answeredAt: at(4 + DELAY) });
  });

  dr("no items due: an empty record, right first tries, items seen within the delay, and blocks not asked about", async (r) => {
    expect(await due(r, ["q1", "q2"], at(0))).toEqual([]);
    expect(await due(r, [], at(0))).toEqual([]);
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2"), quiz("q3")]));
    await answer(r, e.id, "q1", "right", at(1));
    await answer(r, e.id, "q2", "wrong", at(2));
    expect(await due(r, ["q1", "q2"], at(1 + DELAY))).toEqual([]); // q2 was seen 1 ms less than the delay ago
    expect(await due(r, ["q1", "q3"], at(2 + DELAY))).toEqual([]); // q2 is due, but was not asked about; q1 is within its stability (RFC 5 §4.6)
    // Another course's record is not this course's.
    expect(await r.dueReview({ course: "other", blocks: ["q2"], now: at(10 * DELAY), delayMs: DELAY, limit: 10 })).toEqual([]);
  });

  dr("a right first try with no recorded aid clears an item only once the delay has passed since it was last wrong", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const first = await tracked(r, page);
    await answer(r, first.id, "q1", "wrong", at(1));
    // Within the delay, a new encounter of an edited lesson answers it right first try: memory of a minute ago, not a review.
    const soon = await tracked(r, lesson("l1", [quiz("q1")], "edited"), at(60_000));
    await answer(r, soon.id, "q1", "right", at(60_001));
    expect((await due(r, ["q1"], at(60_001 + DELAY))).map((x) => [x.blockId, x.rule, x.lastSeen])).toEqual([["q1", "due-review/wrong-first-try", at(60_001)]]);
    // A delay after it was last wrong, right first try with nothing shown: cleared.
    const later = await tracked(r, page, at(1 + DELAY + 60_000));
    await answer(r, later.id, "q1", "right", at(1 + DELAY + 60_001));
    expect(await due(r, ["q1"], at(1 + 2 * DELAY + 60_001))).toEqual([]); // a delay on, within its stability (RFC 5 §4.6)
    // Wrong again in a later encounter: due again.
    const again = await tracked(r, page, at(20 * DELAY));
    await answer(r, again.id, "q1", "wrong", at(20 * DELAY + 1));
    expect((await due(r, ["q1"], at(30 * DELAY))).map((x) => x.answeredAt)).toEqual([at(20 * DELAY + 1)]);
  });

  dr("order is the record's, by seq, never by `at`: first try, prior help, last seen and the order of items", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2"), quiz("q3")]));
    // Sent in this order, with clocks that disagree: an outbox flush, or a clock stepped back.
    await answer(r, e.id, "q2", "wrong", at(5000));
    await answer(r, e.id, "q1", "wrong", at(1000));
    await r.recordExposure(exposure(e.id, "q3", "hint"), at(9000)); // before q3's answer by seq, after it by `at`
    await answer(r, e.id, "q3", "right", at(2000));
    await answer(r, e.id, "q1", "right", at(900)); // q1's last answer by seq, earliest by `at`
    const items = await due(r, ["q1", "q2", "q3"], at(5000 + DELAY));
    expect(items.map((x) => [x.blockId, x.rule])).toEqual([
      ["q2", "due-review/wrong-first-try"], ["q1", "due-review/wrong-first-try"], ["q3", "due-review/aided-first-try"],
    ]);
    expect(items.map((x) => x.lastSeen)).toEqual([at(5000), at(900), at(2000)]);
  });

  dr("items rank by rule, wrong first tries, then aided, then unknown aid, oldest first within a rule, bounded by the limit", async (r) => {
    const untracked = await r.openEncounter({ course: "c", lesson: "l0", page: lesson("l0", [quiz("u1")]), now: at(0), aidTracking: null });
    await answer(r, untracked.id, "u1", "right", at(1));
    const e = await tracked(r, lesson("l1", [quiz("a1"), quiz("w1"), quiz("w2")]), at(2));
    await r.recordExposure(exposure(e.id, "a1", "hint"), at(3));
    await answer(r, e.id, "a1", "right", at(4));
    await answer(r, e.id, "w1", "wrong", at(5));
    await answer(r, e.id, "w2", "wrong", at(6));
    const all = ["u1", "a1", "w1", "w2"];
    expect((await due(r, all, at(6 + DELAY))).map((x) => x.blockId)).toEqual(["w1", "w2", "a1", "u1"]);
    expect((await due(r, all, at(6 + DELAY), 2)).map((x) => x.blockId)).toEqual(["w1", "w2"]);
    expect(await due(r, all, at(6 + DELAY), 0)).toEqual([]);
  });

  // Opening a lesson with review: the review is snapshotted with the lesson, and its notes with the encounter.
  const reviewSection = (blocks: Block[]): Block => ({ type: "section", id: "school:review", title: "Review", children: blocks });
  const withReview = (page: Block, blocks: Block[]): Block =>
    page.type === "page" ? { ...page, children: [reviewSection(blocks), ...page.children] } : page;

  dr("opening a lesson with review snapshots the review and stores one note per item for the encounter", async (r) => {
    const first = await tracked(r, lesson("l1", [quiz("q1")]));
    await answer(r, first.id, "q1", "wrong", at(1));
    await answer(r, first.id, "q1", "right", at(2));
    const [item] = await due(r, ["q1"], at(2 + DELAY));
    const l2 = lesson("l2", [quiz("q9")]);
    const shown = withReview(l2, [quiz("q1")]);
    const reason = "It's back so you can answer it from memory.";
    const opened = await r.openLessonEncounter({
      course: "c", lesson: "l2", lessonPage: l2, page: shown, now: at(2 + DELAY), aidTracking: 1,
      notes: [{ blockId: "q1", rule: item!.rule, reason, evidence: item!.evidence }],
    });
    expect(opened.encounter.resumed).toBe(false);
    expect(opened.page).toEqual(shown);
    const notes = await r.encounterDecisionNotes(opened.encounter.id);
    expect(notes).toEqual([{
      id: expect.any(String), seq: expect.any(Number), choice: { course: "c", lesson: "l2", blockId: "q1" },
      encounterId: opened.encounter.id, rule: "due-review/wrong-first-try", reason, evidence: item!.evidence, at: at(2 + DELAY),
    }]);
    // The review block is the encounter's: it is answered there, and reads back with it.
    expect(await answer(r, opened.encounter.id, "q1", "right", at(3 + DELAY))).toEqual({ status: "stored", correct: true, firstTry: true });
    expect(await r.encounterAnswers(opened.encounter.id)).toEqual([{ blockId: "q1", choiceId: "right", correct: true }]);
  });

  dr("a reload inside the resume window shows the same review, whatever the selector says now", async (r) => {
    const first = await tracked(r, lesson("l1", [quiz("q1")]));
    await answer(r, first.id, "q1", "wrong", at(1));
    const [item] = await due(r, ["q1"], at(1 + DELAY));
    const l2 = lesson("l2", [quiz("q9")]);
    const shown = withReview(l2, [quiz("q1")]);
    const open = (page: Block, notes: { blockId: string; rule: string; reason: string; evidence: number[] }[], now: string, lessonPage = l2) =>
      r.openLessonEncounter({ course: "c", lesson: "l2", lessonPage, page, now, aidTracking: 1, notes });
    const opened = await open(shown, [{ blockId: "q1", rule: item!.rule, reason: "Back.", evidence: item!.evidence }], at(1 + DELAY));
    await answer(r, opened.encounter.id, "q1", "right", at(2 + DELAY));
    // Now nothing is due (q1 was just seen), so the page asked for has no review; the encounter still resumes, as it was.
    const reload = await open(l2, [], at(3 + DELAY));
    expect(reload).toEqual({ encounter: { ...opened.encounter, resumed: true }, page: shown });
    expect(await r.encounterDecisionNotes(opened.encounter.id)).toHaveLength(1);
    // So does a reload offered other review: its notes are not stored.
    const other = await open(withReview(l2, [quiz("q8")]), [{ blockId: "q8", rule: item!.rule, reason: "Other.", evidence: item!.evidence }], at(4 + DELAY));
    expect(other).toEqual({ encounter: { ...opened.encounter, resumed: true }, page: shown });
    expect(await r.encounterDecisionNotes(opened.encounter.id)).toHaveLength(1);
    // An edited lesson is a new encounter, and so is a reload past the window.
    const edited = lesson("l2", [quiz("q9")], "edited");
    expect((await open(edited, [], at(5 + DELAY), edited)).encounter.resumed).toBe(false);
    const past = await open(l2, [], at(5 + DELAY + 2 * RESUME_WINDOW_MS));
    expect(past.encounter.resumed).toBe(false);
    expect(past.page).toEqual(l2);
  });

  dr("an encounter opened without review resumes when the lesson is opened with review machinery and nothing due", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const e = await tracked(r, page);
    const opened = await r.openLessonEncounter({ course: "c", lesson: "l1", lessonPage: page, page, now: at(1), aidTracking: 1, notes: [] });
    expect(opened).toEqual({ encounter: { ...e, resumed: true }, page });
    // The capture version still decides, as for any encounter.
    expect((await r.openLessonEncounter({ course: "c", lesson: "l1", lessonPage: page, page, now: at(2), aidTracking: null, notes: [] })).encounter.resumed).toBe(false);
  });

  dr("opening with a note the record refuses opens nothing: the encounter and its notes are one write", async (r) => {
    const l2 = lesson("l2", [quiz("q9")]);
    const shown = withReview(l2, [quiz("q1")]);
    await expect(r.openLessonEncounter({
      course: "c", lesson: "l2", lessonPage: l2, page: shown, now: at(1), aidTracking: 1,
      notes: [{ blockId: "q1", rule: "due-review/wrong-first-try", reason: "Back.", evidence: [1_000_000_000] }],
    })).rejects.toThrow();
    // Nothing was opened, so the next open is a new encounter, not a resumed one.
    expect((await r.openLessonEncounter({ course: "c", lesson: "l2", lessonPage: l2, page: l2, now: at(2), aidTracking: 1, notes: [] })).encounter.resumed).toBe(false);
    expect(await r.lastStudied()).toEqual({ course: "c", lesson: "l2", at: at(2) });
  });

  // ---- Mastery (RFC 5 §4.1, §4.2; flyingrobots/school#217) ------------------------------------
  // The measure reads each quiz's episodes as due review does, by seq, and returns its stability
  // and its strength at the time asked. Oracle: RFC 5 Table 4.1, Table 4.2 and the worked example
  // of §4.3; a strength is compared to 4 decimal places, a stability exactly while it is a whole
  // number of milliseconds.

  /** A case of the mastery measure. */
  const mm = (title: string, fn: (r: LearningRecord) => Promise<void>, timeoutMs?: number) =>
    test(`${name}: mastery: ${title}`, async () => fn(await make()), timeoutMs);
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const measure = (r: LearningRecord, blocks: string[], now: string) => r.mastery({ course: "c", blocks, now, delayMs: DELAY });
  const held = async (r: LearningRecord, now: string, blockId = "q1") => {
    const [m] = await measure(r, [blockId], now);
    if (m === undefined) throw new Error(`no row for ${blockId}`);
    return m;
  };
  type FirstTry = "clean" | "aided" | "unknown" | "wrong";
  /**
   * One episode: a new encounter of a lesson of its own holding `blockId`, answered once at `t`:
   * right with nothing shown, right after a hint, right while aid is not tracked, or wrong.
   * Returns the first try's seq.
   */
  const episode = async (r: LearningRecord, kind: FirstTry, t: number, blockId = "q1", course = "c") => {
    const id = `l-${uuid()}`;
    const e = await r.openEncounter({ course, lesson: id, page: lesson(id, [quiz(blockId)]), now: at(t), aidTracking: kind === "unknown" ? null : 1 });
    if (kind === "aided") await r.recordExposure(exposure(e.id, blockId, "hint"), at(t));
    await answer(r, e.id, blockId, kind === "wrong" ? "wrong" : "right", at(t));
    const [first] = await rowsOf(r, e.id, "answer", blockId);
    return { encounterId: e.id, first: first! };
  };

  mm("a clean answer has strength 1 at once, 0.7071 twelve hours later and 0.5 at one day, with a stability of one day", async (r) => {
    const { first } = await episode(r, "clean", 0);
    expect(await held(r, at(0))).toEqual({ blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(0), settled: true, evidence: [first] });
    expect((await held(r, at(12 * HOUR))).strength).toBeCloseTo(Math.SQRT1_2, 4); // 0.5^(1/2)
    expect((await held(r, at(DAY))).strength).toBeCloseTo(0.5, 4);
    expect((await held(r, at(2 * DAY))).strength).toBeCloseTo(0.25, 4);
  });

  mm("RFC 5 Table 4.3: answered cleanly each time it fades, stability grows by 2.5 at each answer", async (r) => {
    const first = await episode(r, "clean", 0);
    expect(await held(r, at(0))).toMatchObject({ strength: 1, stabilityMs: DAY });
    const later = [[1, 2.5], [3.5, 6.25], [9.75, 15.625], [25.375, 39.0625], [64.4375, 97.65625]] as const;
    const firsts = [first.first];
    for (const [day, stability] of later) {
      expect({ day, strength: (await held(r, at(day * DAY))).strength! }).toEqual({ day, strength: expect.closeTo(0.5, 4) }); // just before: one stability has passed
      firsts.push((await episode(r, "clean", day * DAY)).first);
      expect({ day, ...await held(r, at(day * DAY)) }).toMatchObject({ day, strength: 1, stabilityMs: stability * DAY, refreshedAt: at(day * DAY), settled: true });
    }
    expect((await held(r, at(64.4375 * DAY))).evidence).toEqual(firsts);
  });

  mm("a clean answer exactly the delay after the last answer grows stability; one 1 ms sooner only restarts the clock", async (r) => {
    const q1 = await episode(r, "clean", 0, "q1");
    const q2 = await episode(r, "clean", 0, "q2");
    const q2Soon = await episode(r, "clean", DELAY - 1, "q2");
    const q1Spaced = await episode(r, "clean", DELAY, "q1");
    expect(await measure(r, ["q1", "q2"], at(DELAY))).toEqual([
      { blockId: "q1", strength: 1, stabilityMs: 2.5 * DAY, refreshedAt: at(DELAY), settled: true, evidence: [q1.first, q1Spaced.first] },
      { blockId: "q2", strength: expect.closeTo(0.5 ** (1 / DAY), 4), stabilityMs: DAY, refreshedAt: at(DELAY - 1), settled: true, evidence: [q2.first, q2Soon.first] },
    ]);
  });

  mm("unknown aid restarts the clock and keeps stability, though it comes after the delay, and the quiz has not settled", async (r) => {
    const a = await episode(r, "clean", 0);
    const b = await episode(r, "clean", DAY);
    const unknown = await episode(r, "unknown", 2 * DAY);
    expect(await held(r, at(2 * DAY))).toEqual({
      blockId: "q1", strength: 1, stabilityMs: 2.5 * DAY, refreshedAt: at(2 * DAY), settled: false, evidence: [a.first, b.first, unknown.first],
    });
    expect((await held(r, at(4.5 * DAY))).strength).toBeCloseTo(0.5, 4);
  });

  mm("an aided first try restarts the clock and returns stability to one day; a clean answer a delay later grows it again", async (r) => {
    await episode(r, "clean", 0);
    await episode(r, "clean", DAY);
    const aided = await episode(r, "aided", 2 * DAY);
    expect(await held(r, at(2 * DAY))).toEqual({ blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(2 * DAY), settled: false, evidence: [aided.first] });
    expect((await held(r, at(3 * DAY))).strength).toBeCloseTo(0.5, 4);
    const clean = await episode(r, "clean", 3 * DAY);
    expect(await held(r, at(3 * DAY))).toEqual({
      blockId: "q1", strength: 1, stabilityMs: 2.5 * DAY, refreshedAt: at(3 * DAY), settled: true, evidence: [aided.first, clean.first],
    });
  });

  mm("a wrong first try gives strength 0 until the next right first try, though it was put right in the same encounter", async (r) => {
    await episode(r, "clean", 0);
    const before = await episode(r, "clean", DAY);
    const wrong = await episode(r, "wrong", 2 * DAY);
    await answer(r, wrong.encounterId, "q1", "right", at(2 * DAY + 1000)); // after the first try: the episode's, it moves nothing
    const zero = { blockId: "q1", strength: 0, stabilityMs: DAY, refreshedAt: at(DAY), settled: false, evidence: [before.first, wrong.first] };
    expect(await held(r, at(2 * DAY + HOUR))).toEqual(zero);
    expect(await held(r, at(30 * DAY))).toEqual(zero);
    const next = await episode(r, "clean", 2 * DAY + 2 * HOUR); // the chain starts again here: one day, and this first try is its anchor
    expect(await held(r, at(2 * DAY + 2 * HOUR))).toEqual({
      blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(2 * DAY + 2 * HOUR), settled: false, evidence: [next.first],
    });
  });

  mm("after a wrong first try the next right first try starts again: wrong, then right a day later, gives one day and strength 1 at once", async (r) => {
    await episode(r, "wrong", 0);
    const right = await episode(r, "clean", DAY); // a spaced clean answer, but not 2.5 of anything: the wrong one is no anchor to grow from
    expect(await held(r, at(DAY))).toEqual({ blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(DAY), settled: true, evidence: [right.first] });
    expect((await held(r, at(2 * DAY))).strength).toBeCloseTo(0.5, 4);
    const grown = await episode(r, "clean", 2 * DAY); // and from there it grows as usual
    expect(await held(r, at(2 * DAY))).toMatchObject({ strength: 1, stabilityMs: 2.5 * DAY, evidence: [right.first, grown.first] });
  });

  mm("spacing is measured from the previous episode's last answer, not its first", async (r) => {
    const a = await episode(r, "clean", 0);
    await answer(r, a.encounterId, "q1", "right", at(15 * HOUR)); // the same episode again, 15 h on
    const b = await episode(r, "clean", 30 * HOUR); // 30 h after the first answer, but 15 h after the last: not a delay
    expect(await held(r, at(30 * HOUR))).toEqual({ blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(30 * HOUR), settled: true, evidence: [a.first, b.first] });
    const c = await episode(r, "clean", 30 * HOUR + DELAY); // a delay after b's only answer
    expect(await held(r, at(30 * HOUR + DELAY))).toMatchObject({ stabilityMs: 2.5 * DAY, evidence: [a.first, c.first] });
  });

  mm("settled: a clean answer exactly the delay after a weak episode's last answer settles the quiz; 1 ms sooner does not", async (r) => {
    const wrong = await episode(r, "wrong", 0);
    await answer(r, wrong.encounterId, "q1", "right", at(HOUR)); // the weak episode's last answer
    await episode(r, "clean", HOUR + DELAY - 1);
    expect((await held(r, at(HOUR + DELAY))).settled).toBe(false);
    await episode(r, "clean", HOUR + DELAY);
    expect((await held(r, at(HOUR + DELAY))).settled).toBe(true);
  });

  mm("a quiz never answered is null; rows follow the order asked, each block once; another course's answers are not this one's", async (r) => {
    const q1 = await episode(r, "clean", 0, "q1");
    await episode(r, "clean", 0, "q2", "other");
    const never = (blockId: string) => ({ blockId, strength: null, stabilityMs: null, refreshedAt: null, settled: false, evidence: [] });
    expect(await measure(r, ["q2", "q1", "q2", "q3"], at(DAY))).toEqual([
      never("q2"),
      { blockId: "q1", strength: expect.closeTo(0.5, 4), stabilityMs: DAY, refreshedAt: at(0), settled: true, evidence: [q1.first] },
      never("q3"),
    ]);
    expect(await measure(r, [], at(DAY))).toEqual([]);
  });

  mm("order is the record's, by seq, never by `at`: the latest first try, the refresh and the delay are read in seq order", async (r) => {
    // Sent in this order, with clocks that disagree: an outbox flush, or a clock stepped back.
    await episode(r, "clean", DAY, "q1");
    const q1Latest = await episode(r, "clean", 0, "q1"); // latest by seq, earliest by `at`: not a delay after the one before
    await episode(r, "wrong", DAY, "q2");
    await episode(r, "clean", 0, "q2"); // right after the wrong one by seq: strength comes back
    await episode(r, "clean", DAY, "q3");
    await episode(r, "wrong", 0, "q3"); // wrong after the right one by seq: strength 0
    const [q1, q2, q3] = await measure(r, ["q1", "q2", "q3"], at(12 * HOUR));
    expect(q1).toMatchObject({ strength: expect.closeTo(Math.SQRT1_2, 4), stabilityMs: DAY, refreshedAt: at(0) });
    expect(q1!.evidence.at(-1)).toBe(q1Latest.first);
    expect(q2).toMatchObject({ strength: expect.closeTo(Math.SQRT1_2, 4), stabilityMs: DAY, refreshedAt: at(0), settled: false });
    expect(q3).toMatchObject({ strength: 0, stabilityMs: DAY, refreshedAt: at(DAY), settled: false });
  });

  mm("strength is 1 at a time before the refresh, and reaches 0, not an error, ten years after it", async (r) => {
    await episode(r, "clean", DAY);
    expect((await held(r, at(0))).strength).toBe(1);
    expect((await held(r, at(3650 * DAY))).strength).toBeCloseTo(0, 10);
  });

  // Generated: a fixed number of random first tries for one quiz, up to three days apart, each
  // measured at a random time after it, against a model that moves step by step as RFC 5 Table 4.2
  // says. Oracle: Table 4.2; the record computes Table 4.1's closed form, which RFC 5 states is the
  // same measure.
  //
  // The work is bounded by the count, not by a span of time, and the case's budget is derived from
  // it, so its outcome does not depend on the machine's speed (flyingrobots/school#354). A year of
  // first tries was about 250 of them, each five round trips, which outran Bun's default 5 s on a
  // local Postgres. 64 reaches every kind of first try for every seed from 0 to 1999 (at most 50
  // were needed); the witnesses below say so for the seed in use.
  const FIRST_TRIES = 64;
  /** A first try's budget: its five round trips at 100 ms each, many times their time on a loaded machine. */
  const PER_FIRST_TRY_MS = 500;
  mm(`under ${FIRST_TRIES} random first tries, strength stays in [0, 1], stability never falls on a spaced clean answer, and both follow Table 4.2`, async (r) => {
    const seed = FUZZ_SEED;
    const random = seeded(seed);
    const replay = `replay: SCHOOL_TEST_SEED=${seed} bun test server/adapters/postgres.test.ts -t "mastery: under ${FIRST_TRIES} random first tries"`;
    const kinds = ["clean", "clean", "clean", "aided", "unknown", "wrong"] as const;
    const seen = { spaced: 0, soon: 0, aided: 0, unknown: 0, wrong: 0 };
    let model = { stabilityMs: DAY, refreshedAt: 0, zero: false };
    let afterWrong = false; // the previous first try was wrong: the next right one starts again
    let last: number | null = null;
    let previous: number | null = null;
    for (let t = 0, step = 0; step < FIRST_TRIES; t += Math.floor(random() * 3 * DAY), step++) {
      const kind = kinds[Math.floor(random() * kinds.length)]!;
      const spaced = last === null || t - last >= DELAY;
      // Table 4.2, one row per kind of first try; the first answer starts at one day.
      if (last === null) model = { stabilityMs: DAY, refreshedAt: t, zero: kind === "wrong" };
      else if (kind === "wrong") model = { ...model, stabilityMs: DAY, zero: true };
      else if (kind === "aided" || afterWrong) model = { stabilityMs: DAY, refreshedAt: t, zero: false };
      else if (kind === "unknown" || !spaced) model = { ...model, refreshedAt: t, zero: false };
      else model = { stabilityMs: model.stabilityMs * 2.5, refreshedAt: t, zero: false };
      seen[kind === "clean" ? (spaced ? "spaced" : "soon") : kind]++;
      afterWrong = kind === "wrong";
      await episode(r, kind, t);
      last = t;
      const probe = t + Math.floor(random() * 2 * DAY);
      const m = await held(r, at(probe));
      const strength = model.zero ? 0 : 0.5 ** ((probe - model.refreshedAt) / model.stabilityMs);
      expect({ step, kind, inRange: m.strength! >= 0 && m.strength! <= 1 }, replay).toEqual({ step, kind, inRange: true });
      expect({ step, kind, strength: m.strength }, replay).toEqual({ step, kind, strength: expect.closeTo(strength, 4) });
      expect({ step, kind, stability: m.stabilityMs! / model.stabilityMs }, replay).toEqual({ step, kind, stability: expect.closeTo(1, 12) });
      if (kind === "clean" && spaced && previous !== null) expect({ step, grew: m.stabilityMs! >= previous }, replay).toEqual({ step, grew: true });
      previous = m.stabilityMs;
    }
    // Witnesses: the fixed seed reaches every kind of first try.
    for (const [kind, n] of Object.entries(seen)) expect(`${kind}: ${n > 0}`, replay).toBe(`${kind}: true`);
  }, 5_000 + FIRST_TRIES * PER_FIRST_TRY_MS); // Bun's default for opening the record, then each first try's budget

  // ---- Mastery rollup (RFC 5 §4.5; flyingrobots/school#218) -----------------------------------
  // Per group of quizzes, the four counts of Table 4.5 and the mean strength. Oracle: RFC 5 Table
  // 4.5 and §4.7 for the states, with the strengths of Table 4.1 at the fixed clocks below.

  /** A case of the mastery rollup. */
  const mr = (title: string, fn: (r: LearningRecord) => Promise<void>) =>
    test(`${name}: mastery rollup: ${title}`, async () => fn(await make()));
  const rollup = (r: LearningRecord, groups: Record<string, string[]>, now: string) =>
    r.masteryRollup({ course: "c", groups, now, delayMs: DELAY });
  const group = (key: string, quizzes: number, notStarted: number, settling: number, holding: number, faded: number, strength: number | null) =>
    ({ key, quizzes, notStarted, settling, holding, faded, strength });

  mr("golden: one lesson with a quiz in each state counts one of each, and the mean counts the quiz not started as 0", async (r) => {
    await episode(r, "clean", 0, "holding");
    await episode(r, "clean", DAY, "holding"); // spaced: stability 2.5 days, refreshed at one day
    await episode(r, "clean", 0, "faded"); // stability one day, refreshed at 0
    await episode(r, "wrong", 0, "settling"); // weak, not cleared: strength 0
    // At two days: holding is 0.5^(1/2.5), faded 0.5^2; settling and the quiz not started are 0.
    expect(await rollup(r, { l1: ["holding", "faded", "settling", "new"] }, at(2 * DAY))).toEqual([
      group("l1", 4, 1, 1, 1, 1, expect.closeTo((0.5 ** (1 / 2.5) + 0.25) / 4, 4)),
    ]);
  });

  mr("a quiz still settling counts its strength in the mean, not 0", async (r) => {
    await episode(r, "unknown", 0); // right, aid unknown: strength like any right answer, but not settled
    expect(await rollup(r, { l1: ["q1"] }, at(DAY))).toEqual([group("l1", 1, 0, 1, 0, 0, expect.closeTo(0.5, 4))]);
  });

  mr("strength exactly one half is holding; 1 ms later it is ready for another look", async (r) => {
    await episode(r, "clean", 0); // stability one day: strength 0.5 at exactly one day
    expect(await rollup(r, { l1: ["q1"] }, at(DAY))).toEqual([group("l1", 1, 0, 0, 1, 0, 0.5)]);
    expect(await rollup(r, { l1: ["q1"] }, at(DAY + 1))).toEqual([group("l1", 1, 0, 0, 0, 1, expect.closeTo(0.5, 4))]);
  });

  mr("an empty group has no quizzes and a null strength; no groups gives no rows", async (r) => {
    await episode(r, "clean", 0);
    expect(await rollup(r, { empty: [], l1: ["q1"] }, at(0))).toEqual([group("empty", 0, 0, 0, 0, 0, null), group("l1", 1, 0, 0, 1, 0, 1)]);
    expect(await rollup(r, {}, at(0))).toEqual([]);
  });

  mr("a block in two groups counts in both, a block twice in one group counts once, and rows are in byte order of the key", async (r) => {
    await episode(r, "clean", 0, "q1"); // holding at twelve hours: 0.5^(1/2)
    await episode(r, "wrong", 0, "q2"); // settling
    // jsonb keeps shorter keys first (l1, l2, course): the rows must still come in byte order.
    expect(await rollup(r, { l1: ["q1", "q2"], l2: ["q2", "q3"], course: ["q1", "q2", "q3", "q2"] }, at(12 * HOUR))).toEqual([
      group("course", 3, 1, 1, 1, 0, expect.closeTo(Math.SQRT1_2 / 3, 4)),
      group("l1", 2, 0, 1, 1, 0, expect.closeTo(Math.SQRT1_2 / 2, 4)),
      group("l2", 2, 1, 1, 0, 0, 0),
    ]);
  });

  mr("another course's answers are not this one's", async (r) => {
    await episode(r, "clean", 0, "q1", "other");
    expect(await rollup(r, { l1: ["q1"] }, at(0))).toEqual([group("l1", 1, 1, 0, 0, 0, 0)]);
  });

  // Generated: random histories for a pool of quizzes, then random groups (empty ones, shared
  // blocks, repeats) probed at random times. Oracle: relational, against school.mastery for the
  // same blocks, with each quiz placed in its state by Table 4.5's definitions.
  mr("under random groups, the four counts always sum to the group's distinct quizzes, and each count and the mean agree with mastery", async (r) => {
    const seed = FUZZ_SEED;
    const random = seeded(seed);
    const replay = `replay: SCHOOL_TEST_SEED=${seed} bun test server/adapters/postgres.test.ts -t "mastery rollup: under random groups"`;
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!;
    const pool = ["q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8"];
    const kinds = ["clean", "clean", "clean", "clean", "aided", "unknown", "wrong"] as const;
    for (let t = 0; t < 20 * DAY; t += Math.floor(random() * DAY)) await episode(r, pick(kinds), t, pick(pool.slice(0, 7))); // q8 is never answered
    const state = (m: Mastery) => m.strength === null ? "notStarted" : !m.settled ? "settling" : m.strength >= 0.5 ? "holding" : "faded";
    const seen = { notStarted: 0, settling: 0, holding: 0, faded: 0, empty: 0, shared: 0 };
    for (let round = 0; round < 40; round++) {
      const groups: Record<string, string[]> = {};
      const n = 1 + Math.floor(random() * 4);
      for (let g = 0; g < n; g++) groups[`g${g}`] = Array.from({ length: Math.floor(random() * 6) }, () => pick(pool));
      const now = at(Math.floor(random() * 30 * DAY)); // during the history, and up to ten days after it
      const rows = await rollup(r, groups, now);
      expect({ round, keys: rows.map((row) => row.key) }, replay).toEqual({ round, keys: Object.keys(groups).sort() });
      const members = Object.values(groups).flat();
      if (new Set(members).size < members.length) seen.shared++;
      for (const row of rows) {
        const blocks = [...new Set(groups[row.key]!)];
        const held = await measure(r, blocks, now);
        const expected = { notStarted: 0, settling: 0, holding: 0, faded: 0 };
        for (const m of held) expected[state(m)]++;
        for (const [s, k] of Object.entries(expected)) seen[s as keyof typeof expected] += k;
        if (blocks.length === 0) seen.empty++;
        const sum = row.notStarted + row.settling + row.holding + row.faded;
        expect({ round, key: row.key, quizzes: row.quizzes, sum }, replay).toEqual({ round, key: row.key, quizzes: blocks.length, sum: blocks.length });
        expect({ round, key: row.key, counts: { notStarted: row.notStarted, settling: row.settling, holding: row.holding, faded: row.faded } }, replay)
          .toEqual({ round, key: row.key, counts: expected });
        const mean = blocks.length === 0 ? null : held.reduce((a, m) => a + (m.strength ?? 0), 0) / blocks.length;
        expect({ round, key: row.key, strength: row.strength }, replay)
          .toEqual({ round, key: row.key, strength: mean === null ? null : expect.closeTo(mean, 10) });
      }
    }
    // Witnesses: the fixed seed reaches every state, an empty group and a block in more than one place.
    for (const [what, k] of Object.entries(seen)) expect(`${what}: ${k > 0}`, replay).toBe(`${what}: true`);
  });

  // ---- Faded review (RFC 5 §4.6; flyingrobots/school#219) -------------------------------------
  // Due review's fourth rule: a quiz none of the three weak rules chose, settled, whose mastery
  // strength at `at` is below one half, and last answered at least the delay before `at`. Oracle:
  // RFC 5 Table 4.6 and the worked example of §4.3: a clean answer's stability is one day, and each
  // clean answer a delay later multiplies it by 2.5, so strength is exactly one half one stability
  // after the refresh, and below it a millisecond later.

  dr("faded, golden (RFC 5 §4.3): a quiz answered cleanly comes back once a whole stability has passed, citing mastery's evidence", async (r) => {
    const first = await episode(r, "clean", 0);
    expect(await due(r, ["q1"], at(DAY))).toEqual([]); // strength exactly one half: not below it
    const back: DueItem = {
      blockId: "q1", rule: "due-review/faded", answeredAt: at(0), corrected: false, shown: [], lastSeen: at(0), evidence: [first.first],
    };
    expect(await due(r, ["q1"], at(DAY + 1))).toEqual([back]);
    expect((await held(r, at(DAY + 1))).evidence).toEqual(back.evidence);
    // Answered cleanly when it comes back: stability is now 2.5 days, so it returns 2.5 days on.
    const second = await episode(r, "clean", DAY + 1);
    expect(await due(r, ["q1"], at(DAY + 1 + 2.5 * DAY))).toEqual([]);
    const again = { ...back, answeredAt: at(DAY + 1), lastSeen: at(DAY + 1), evidence: [first.first, second.first] };
    expect(await due(r, ["q1"], at(DAY + 2 + 2.5 * DAY))).toEqual([again]);
    expect((await held(r, at(DAY + 2 + 2.5 * DAY))).evidence).toEqual(again.evidence);
  });

  dr("faded: a settled quiz still within one stability of its refresh does not come back, though the delay has passed", async (r) => {
    await episode(r, "clean", 0);
    await episode(r, "clean", DAY); // spaced: stability 2.5 days from here
    const now = at(3 * DAY);
    expect(await held(r, now)).toMatchObject({ settled: true, stabilityMs: 2.5 * DAY, strength: expect.closeTo(0.5 ** 0.8, 4) });
    expect(await due(r, ["q1"], now)).toEqual([]);
  });

  dr("faded: items rank after the three weak rules, lowest strength first, then by seq, and fill only what the weak ones leave of the limit", async (r) => {
    const untracked = await r.openEncounter({ course: "c", lesson: "l0", page: lesson("l0", [quiz("u1")]), now: at(0), aidTracking: null });
    await answer(r, untracked.id, "u1", "right", at(1));
    const e = await tracked(r, lesson("l1", [quiz("a1"), quiz("w1"), quiz("f1"), quiz("f2")]), at(2));
    await r.recordExposure(exposure(e.id, "a1", "hint"), at(3));
    await answer(r, e.id, "a1", "right", at(4));
    await answer(r, e.id, "w1", "wrong", at(5));
    await answer(r, e.id, "f2", "right", at(6)); // f2 and f1 are equally faded at any later time; f2's seq is the smaller
    await answer(r, e.id, "f1", "right", at(6));
    await episode(r, "clean", 5 * DAY, "f3"); // refreshed later: less faded than f1 and f2
    const all = ["u1", "a1", "w1", "f1", "f2", "f3"];
    const now = at(10 * DAY);
    const ranked = async (limit: number) => (await due(r, all, now, limit)).map((x) => [x.blockId, x.rule]);
    const weak = [["w1", "due-review/wrong-first-try"], ["a1", "due-review/aided-first-try"], ["u1", "due-review/unknown-aid"]];
    const faded = [["f2", "due-review/faded"], ["f1", "due-review/faded"], ["f3", "due-review/faded"]];
    expect(await ranked(10)).toEqual([...weak, ...faded]);
    expect(await ranked(5)).toEqual([...weak, ...faded.slice(0, 2)]);
    expect(await ranked(4)).toEqual([...weak, ...faded.slice(0, 1)]);
    expect(await ranked(3)).toEqual(weak); // the limit already filled by the weak rules
    expect(await ranked(2)).toEqual(weak.slice(0, 2));
    expect(await ranked(0)).toEqual([]);
  });

  dr("faded: a quiz both weak and below one half in strength comes back once, under its weak rule", async (r) => {
    await episode(r, "aided", 0, "a1");
    await episode(r, "unknown", 0, "u1");
    const now = at(10 * DAY);
    expect(await measure(r, ["a1", "u1"], now)).toMatchObject([
      { blockId: "a1", settled: false, strength: expect.closeTo(0.5 ** 10, 6) },
      { blockId: "u1", settled: false, strength: expect.closeTo(0.5 ** 10, 6) },
    ]);
    expect((await due(r, ["a1", "u1"], now)).map((x) => [x.blockId, x.rule])).toEqual([
      ["a1", "due-review/aided-first-try"], ["u1", "due-review/unknown-aid"],
    ]);
  });

  dr("faded: a faded quiz answered again within the delay, after its first try, waits for the delay from that answer", async (r) => {
    const { encounterId, first } = await episode(r, "clean", 0);
    await answer(r, encounterId, "q1", "right", at(3 * DAY)); // the same episode: it refreshes nothing, but the quiz was seen
    expect((await held(r, at(3 * DAY + HOUR))).strength).toBeCloseTo(0.5 ** (3 + 1 / 24), 6);
    expect(await due(r, ["q1"], at(3 * DAY + DELAY - 1))).toEqual([]);
    expect(await due(r, ["q1"], at(3 * DAY + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/faded", answeredAt: at(0), corrected: false, shown: [], lastSeen: at(3 * DAY), evidence: [first],
    }]);
  });

  // ---- Help for a whole encounter (RFC 6 §5.1, Table 5.2; flyingrobots/school#224) -------------
  // When a model shows the learner more about a lesson, the server records one `ai-help` exposure
  // for the whole encounter. Oracle: RFC 6 §5.1's rule: a quiz answer or explanation in that
  // encounter with a larger seq is aided, whichever block it belongs to; every reader of aid
  // (submission_aid, due_review, mastery) reads it so.

  const help = (encounterId: string): LessonHelp => ({ exposureId: uuid(), encounterId, kind: "ai-help" });

  tx("ai-help, golden: help for the whole encounter before a first try makes every quiz and explain block in it aided", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2"), explain]));
    expect(await r.recordLessonHelp(help(e.id), at(1))).toEqual({ status: "stored" });
    const right = uuid();
    const wrong = uuid();
    const said = uuid();
    await r.submit({ submissionId: right, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(2));
    await r.submit({ submissionId: wrong, encounterId: e.id, blockId: "q2", choiceId: "wrong", ms: 1 }, at(3));
    await r.saveExplanation({ submissionId: said, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(4));
    expect([await r.aid(right), await r.aid(wrong), await r.aid(said)]).toEqual(["aided", "aided", "aided"]);
  });

  tx("ai-help: help after a first try leaves it unaided, and aids the answers after it", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), explain]));
    const before = uuid();
    const saidBefore = uuid();
    const after = uuid();
    await r.submit({ submissionId: before, encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    await r.saveExplanation({ submissionId: saidBefore, encounterId: e.id, blockId: "e1", text: "First go.", ms: 1 }, at(2));
    expect(await r.recordLessonHelp(help(e.id), at(3))).toEqual({ status: "stored" });
    await r.submit({ submissionId: after, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(4));
    expect([await r.aid(before), await r.aid(saidBefore), await r.aid(after)]).toEqual(["no-recorded-aid", "no-recorded-aid", "aided"]);
  });

  tx("ai-help: help in one encounter aids nothing in another", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const e1 = await tracked(r, page);
    await r.recordLessonHelp(help(e1.id), at(1));
    const e2 = await tracked(r, page, at(10 * RESUME_WINDOW_MS));
    expect(e2.id).not.toBe(e1.id);
    const later = uuid();
    await r.submit({ submissionId: later, encounterId: e2.id, blockId: "q1", choiceId: "right", ms: 1 }, at(10 * RESUME_WINDOW_MS + 1));
    expect(await r.aid(later)).toBe("no-recorded-aid");
  });

  tx("ai-help: an untracked or unknown encounter is rejected, and nothing is stored", async (r) => {
    const untracked = await r.openEncounter({ course: "c", lesson: "l1", page: lesson("l1", [quiz("q1")]), now: at(0), aidTracking: null });
    expect(await r.recordLessonHelp(help(untracked.id), at(1))).toEqual({ status: "rejected" });
    expect(await r.recordLessonHelp(help(uuid()), at(1))).toEqual({ status: "rejected" });
    expect((await r.encounterEvidence(untracked.id)).map((x) => x.kind)).toEqual(["encounter"]);
  });

  tx("ai-help: help is stored once: a resend is a duplicate, and its id naming something else a conflict", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const e = await tracked(r, page);
    const other = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [quiz("q1")]), now: at(0), aidTracking: 1 });
    const h = help(e.id);
    expect(await r.recordLessonHelp(h, at(1))).toEqual({ status: "stored" });
    for (let i = 0; i < 3; i++) expect(await r.recordLessonHelp(h, at(2 + i))).toEqual({ status: "duplicate" });
    expect(await r.recordLessonHelp({ ...h, encounterId: other.id }, at(8))).toEqual({ status: "conflict" });
    // An id a block's exposure holds is not free for help, nor the reverse.
    const shown = exposure(e.id, "q1", "hint");
    expect(await r.recordExposure(shown, at(9))).toEqual({ status: "stored" });
    expect(await r.recordLessonHelp({ ...h, exposureId: shown.exposureId }, at(10))).toEqual({ status: "conflict" });
    expect(await r.recordExposure({ ...shown, exposureId: h.exposureId }, at(11))).toEqual({ status: "conflict" });
    // The conflicts stored nothing: the other encounter has only itself.
    expect((await r.encounterEvidence(other.id)).map((x) => x.kind)).toEqual(["encounter"]);
  });

  tx("ai-help: help is evidence of its encounter with no block, and two helps are two rows", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await r.recordLessonHelp(help(e.id), at(1));
    await r.recordLessonHelp(help(e.id), at(2));
    expect((await r.encounterEvidence(e.id)).map((x) => [x.kind, x.blockId])).toEqual([["encounter", null], ["exposure", null], ["exposure", null]]);
  });

  dr("ai-help: every quiz answered right after help returns as aided, citing the help and its first try", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2")]));
    await r.recordLessonHelp(help(e.id), at(1));
    await answer(r, e.id, "q1", "right", at(2));
    await answer(r, e.id, "q2", "right", at(3));
    const [helped] = await rowsOf(r, e.id, "exposure", null);
    const [q1] = await rowsOf(r, e.id, "answer", "q1");
    const [q2] = await rowsOf(r, e.id, "answer", "q2");
    expect(await due(r, ["q1", "q2"], at(3 + DELAY))).toEqual([
      { blockId: "q1", rule: "due-review/aided-first-try", answeredAt: at(2), corrected: false, shown: ["ai-help"], lastSeen: at(2), evidence: [helped!, q1!] },
      { blockId: "q2", rule: "due-review/aided-first-try", answeredAt: at(3), corrected: false, shown: ["ai-help"], lastSeen: at(3), evidence: [helped!, q2!] },
    ]);
  });

  dr("ai-help: help after a right first try does not bring it back; a quiz first tried after it does come back", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1"), quiz("q2")]));
    await answer(r, e.id, "q1", "right", at(1));
    await r.recordLessonHelp(help(e.id), at(2));
    await answer(r, e.id, "q1", "right", at(3)); // a second answer, after the help: the first try stands
    await answer(r, e.id, "q2", "right", at(4));
    expect((await due(r, ["q1", "q2"], at(4 + DELAY))).map((x) => [x.blockId, x.rule])).toEqual([["q2", "due-review/aided-first-try"]]);
  });

  dr("ai-help: help in one encounter does not make a clean first try in another due as aided", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const a = await tracked(r, page);
    await r.recordLessonHelp(help(a.id), at(1));
    const b = await tracked(r, page, at(10 * RESUME_WINDOW_MS));
    expect(b.id).not.toBe(a.id);
    await answer(r, b.id, "q1", "right", at(10 * RESUME_WINDOW_MS + 1));
    expect(await due(r, ["q1"], at(10 * RESUME_WINDOW_MS + 1 + DELAY))).toEqual([]);
  });

  dr("ai-help: two helps before a first try are both cited, and named once", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await r.recordLessonHelp(help(e.id), at(1));
    await r.recordExposure(exposure(e.id, "q1", "hint"), at(2));
    await r.recordLessonHelp(help(e.id), at(3));
    await answer(r, e.id, "q1", "right", at(4));
    const helps = await rowsOf(r, e.id, "exposure", null);
    const [hint] = await rowsOf(r, e.id, "exposure", "q1");
    const [first] = await rowsOf(r, e.id, "answer", "q1");
    expect(await due(r, ["q1"], at(4 + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/aided-first-try", answeredAt: at(4), corrected: false, shown: ["ai-help", "hint"],
      lastSeen: at(4), evidence: [helps[0]!, hint!, helps[1]!, first!],
    }]);
  });

  dr("ai-help: a wrong first try cites the help shown before its correction", async (r) => {
    const e = await tracked(r, lesson("l1", [quiz("q1")]));
    await answer(r, e.id, "q1", "wrong", at(1));
    await r.recordLessonHelp(help(e.id), at(2));
    await answer(r, e.id, "q1", "right", at(3));
    const [wrong, right] = await rowsOf(r, e.id, "answer", "q1");
    const [helped] = await rowsOf(r, e.id, "exposure", null);
    expect(await due(r, ["q1"], at(3 + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/wrong-first-try", answeredAt: at(1), corrected: true, shown: ["ai-help"],
      lastSeen: at(3), evidence: [wrong!, helped!, right!],
    }]);
  });

  dr("ai-help: a wrong first try in one encounter does not cite help from another", async (r) => {
    const page = lesson("l1", [quiz("q1")]);
    const a = await tracked(r, page);
    await r.recordLessonHelp(help(a.id), at(1));
    const b = await tracked(r, page, at(10 * RESUME_WINDOW_MS));
    await answer(r, b.id, "q1", "wrong", at(10 * RESUME_WINDOW_MS + 1));
    await answer(r, b.id, "q1", "right", at(10 * RESUME_WINDOW_MS + 2));
    const [wrong, right] = await rowsOf(r, b.id, "answer", "q1");
    expect(await due(r, ["q1"], at(10 * RESUME_WINDOW_MS + 2 + DELAY))).toEqual([{
      blockId: "q1", rule: "due-review/wrong-first-try", answeredAt: at(10 * RESUME_WINDOW_MS + 1), corrected: true, shown: [],
      lastSeen: at(10 * RESUME_WINDOW_MS + 2), evidence: [wrong!, right!],
    }]);
  });

  mm("ai-help: a first try after help for the whole encounter is aided there too: stability returns to one day", async (r) => {
    await episode(r, "clean", 0);
    await episode(r, "clean", DAY);
    const e = await r.openEncounter({ course: "c", lesson: "l-help", page: lesson("l-help", [quiz("q1")]), now: at(2 * DAY), aidTracking: 1 });
    await r.recordLessonHelp(help(e.id), at(2 * DAY));
    await answer(r, e.id, "q1", "right", at(2 * DAY));
    const [first] = await rowsOf(r, e.id, "answer", "q1");
    expect(await held(r, at(2 * DAY))).toEqual({ blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(2 * DAY), settled: false, evidence: [first!] });
  });

  mm("ai-help: help in one encounter does not make a first try in another aided", async (r) => {
    const page = lesson("l-help", [quiz("q1")]);
    const a = await r.openEncounter({ course: "c", lesson: "l-help", page, now: at(0), aidTracking: 1 });
    await r.recordLessonHelp(help(a.id), at(0));
    const b = await r.openEncounter({ course: "c", lesson: "l-help", page, now: at(10 * RESUME_WINDOW_MS), aidTracking: 1 });
    expect(b.id).not.toBe(a.id);
    await answer(r, b.id, "q1", "right", at(10 * RESUME_WINDOW_MS));
    const [first] = await rowsOf(r, b.id, "answer", "q1");
    expect(await held(r, at(10 * RESUME_WINDOW_MS))).toEqual({
      blockId: "q1", strength: 1, stabilityMs: DAY, refreshedAt: at(10 * RESUME_WINDOW_MS), settled: true, evidence: [first!],
    });
  });

  // Generated: random interleavings of help and answers in one encounter. Oracle: RFC 6 §5.1, as a
  // model that remembers only whether a help has been recorded yet.
  tx("ai-help: under random interleavings of help and answers, a submission is aided exactly when a help precedes it", async (r) => {
    const seed = FUZZ_SEED;
    const random = seeded(seed);
    const replay = `replay: SCHOOL_TEST_SEED=${seed} bun test server/adapters/postgres.test.ts -t "ai-help: under random"`;
    const seen = { help: 0, aided: 0, unaided: 0 };
    for (let round = 0; round < 6; round++) {
      const e = await tracked(r, lesson(`l${round}`, [quiz("q1"), quiz("q2"), explain]), at(round * 10 * RESUME_WINDOW_MS));
      let helped = false;
      for (let step = 0; step < 8; step++) {
        const t = at(round * 10 * RESUME_WINDOW_MS + step + 1);
        const move = Math.floor(random() * 4);
        if (move === 0) {
          expect(await r.recordLessonHelp(help(e.id), t), replay).toEqual({ status: "stored" });
          helped = true;
          seen.help++;
          continue;
        }
        const id = uuid();
        if (move === 3) await r.saveExplanation({ submissionId: id, encounterId: e.id, blockId: "e1", text: `Go ${step}.`, ms: 1 }, t);
        else await r.submit({ submissionId: id, encounterId: e.id, blockId: move === 1 ? "q1" : "q2", choiceId: random() < 0.5 ? "right" : "wrong", ms: 1 }, t);
        const expected = helped ? "aided" : "no-recorded-aid";
        expect({ round, step, move, aid: await r.aid(id) }, replay).toEqual({ round, step, move, aid: expected });
        seen[helped ? "aided" : "unaided"]++;
      }
    }
    // Witnesses: the fixed seed reaches helps, aided answers and unaided ones.
    for (const [kind, n] of Object.entries(seen)) expect(`${kind}: ${n > 0}`, replay).toBe(`${kind}: true`);
  });

  // ---- Conversations about a passage (RFC 6 §5.2, Figure 5.1, Table 5.3; flyingrobots/school#225) -
  // A question is stored with its own `ai-help` exposure in one write, before any model is asked;
  // its reply after. Oracle: RFC 6 Table 5.3 for each function's statuses, and §5.1 for the aid.

  const cv = (title: string, fn: (r: LearningRecord) => Promise<void>) => t(`conversations: ${title}`, fn);
  const prose = (id: string): Block => ({ type: "prose", id, html: "<p>Bells ring because the metal vibrates.</p>" });
  const passagePage = lesson("l1", [prose("p1"), quiz("q1"), explain]);
  const opening = (encounterId: string, o: Partial<AskQuestion> = {}): AskQuestion => ({
    conversationId: uuid(), questionId: uuid(), encounterId, blockId: "p1", passage: "the metal vibrates", text: "Why does metal vibrate?", ...o,
  });
  const followUp = (encounterId: string, conversationId: string, text = "And then?"): AskQuestion => ({
    conversationId, questionId: uuid(), encounterId, blockId: null, passage: null, text,
  });
  const answered = (questionId: string, text = "Because it is struck."): ReplyRecord => ({
    questionId, status: "succeeded", text, error: null, sources: [{ sourceId: "p1", quote: "the metal vibrates", checked: true }],
    agent: "claude", model: "claude-sonnet-5-5", usage: { input_tokens: 812, output_tokens: 95 },
  });
  const failedReply = (questionId: string): ReplyRecord => ({
    questionId, status: "failed", text: "Because", error: "the agent stopped", sources: [], agent: "claude", model: null, usage: null,
  });
  /** A reply as the read gives it back: what was stored, at its time and place in the record. */
  const asStored = (x: ReplyRecord, when: string) => {
    const { questionId, ...stored } = x;
    expect(questionId).toBeString();
    return { ...stored, seq: expect.any(Number), at: when };
  };
  /** What the record holds for a lesson, as (question text, reply text or null) per conversation. */
  const turns = async (r: LearningRecord, lessonId = "l1") =>
    (await r.lessonConversations("c", lessonId)).map((c) => c.questions.map((q) => [q.text, q.reply?.text ?? null]));

  cv("golden: one question and its reply round-trip, the question with its own ai-help exposure", async (r) => {
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    expect(await r.ask(q, at(1))).toEqual({ status: "stored" });
    expect(await r.recordReply(answered(q.questionId), at(2))).toEqual({ status: "stored" });
    const [helped] = await rowsOf(r, e.id, "exposure", null);
    const [c] = await r.lessonConversations("c", "l1");
    expect(c).toEqual({
      kind: "ask", conversationId: q.conversationId, blockId: "p1", passage: "the metal vibrates", seq: expect.any(Number), at: at(1),
      questions: [{
        questionId: q.questionId, encounterId: e.id, text: "Why does metal vibrate?", pitch: null, mastery: null, seq: expect.any(Number), exposureSeq: helped!, at: at(1),
        reply: asStored(answered(q.questionId), at(2)),
      }],
    });
    // The record's order: the conversation, then the question's exposure, then the question, then its reply.
    const question = c!.questions[0]!;
    expect([c!.seq < helped!, helped! < question.seq, question.seq < question.reply!.seq]).toEqual([true, true, true]);
  });

  cv("a failed reply is kept with whatever text reached the learner and the reason", async (r) => {
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    await r.ask(q, at(1));
    expect(await r.recordReply(failedReply(q.questionId), at(2))).toEqual({ status: "stored" });
    const [c] = await r.lessonConversations("c", "l1");
    expect(c!.questions[0]!.reply).toEqual(asStored(failedReply(q.questionId), at(2)));
  });

  cv("a question with no reply is read back with reply null", async (r) => {
    const e = await tracked(r, passagePage);
    await r.ask(opening(e.id), at(1));
    expect(await turns(r)).toEqual([[["Why does metal vibrate?", null]]]);
  });

  cv("a question is stored once: a resend is a duplicate, and stores no second exposure", async (r) => {
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    expect(await r.ask(q, at(1))).toEqual({ status: "stored" });
    for (let i = 0; i < 3; i++) expect(await r.ask(q, at(2 + i))).toEqual({ status: "duplicate" });
    const f = followUp(e.id, q.conversationId);
    expect(await r.ask(f, at(5))).toEqual({ status: "stored" });
    expect(await r.ask(f, at(6))).toEqual({ status: "duplicate" });
    expect(await turns(r)).toEqual([[["Why does metal vibrate?", null], ["And then?", null]]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(2);
  });

  cv("a question id holding another question is a conflict; the first stands and nothing more is stored", async (r) => {
    const e = await tracked(r, passagePage);
    const other = await r.openEncounter({ course: "c", lesson: "l1", page: passagePage, now: at(10 * RESUME_WINDOW_MS), aidTracking: 1 });
    expect(other.id).not.toBe(e.id);
    const q = opening(e.id);
    await r.ask(q, at(1));
    const f = followUp(e.id, q.conversationId);
    await r.ask(f, at(2));
    for (const changed of [
      { ...q, text: "Something else?" }, { ...q, passage: "metal" }, { ...q, blockId: "q1" }, { ...q, encounterId: other.id },
      { ...q, conversationId: uuid() }, { ...f, text: "Something else?" }, { ...f, encounterId: other.id },
      { ...f, conversationId: uuid(), blockId: "p1", passage: "the metal vibrates" },
    ]) expect(await r.ask(changed, at(3)), JSON.stringify(changed)).toEqual({ status: "conflict" });
    expect(await turns(r)).toEqual([[["Why does metal vibrate?", null], ["And then?", null]]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(2);
    expect((await r.encounterEvidence(other.id)).map((x) => x.kind)).toEqual(["encounter"]);
  });

  cv("the question's exposure has a smaller seq than any later answer, which is aided; an earlier one is not", async (r) => {
    const e = await tracked(r, passagePage);
    const before = uuid();
    const after = uuid();
    const saidAfter = uuid();
    await r.submit({ submissionId: before, encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const q = opening(e.id);
    await r.ask(q, at(2));
    await r.recordReply(answered(q.questionId), at(3));
    await r.submit({ submissionId: after, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(4));
    await r.saveExplanation({ submissionId: saidAfter, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(5));
    const [exposureSeq] = await rowsOf(r, e.id, "exposure", null);
    const [, answerSeq] = await rowsOf(r, e.id, "answer", "q1");
    const [c] = await r.lessonConversations("c", "l1");
    expect(c!.questions[0]!.exposureSeq).toBe(exposureSeq!);
    expect(exposureSeq! < answerSeq!).toBe(true);
    expect([await r.aid(before), await r.aid(after), await r.aid(saidAfter)]).toEqual(["no-recorded-aid", "aided", "aided"]);
  });

  cv("the first question needs a passage and a block in the encounter's snapshot; a later one may give neither", async (r) => {
    const e = await tracked(r, passagePage);
    const conversationId = uuid();
    expect(await r.ask(followUp(e.id, conversationId), at(1))).toEqual({ status: "rejected" });
    expect(await r.ask(opening(e.id, { conversationId, blockId: "nowhere" }), at(2))).toEqual({ status: "rejected" });
    expect(await r.ask(opening(e.id, { conversationId, blockId: "l1" }), at(3))).toEqual({ status: "rejected" }); // the page is not a block of itself
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual([]);
    // A passage may begin in any block of the lesson: prose, a quiz, an explain block.
    for (const [k, block] of ["p1", "q1", "e1"].entries()) {
      expect(await r.ask(opening(e.id, { blockId: block, text: `About ${block}?` }), at(4 + k))).toEqual({ status: "stored" });
    }
    const first = (await r.lessonConversations("c", "l1"))[0]!;
    expect(await r.ask({ ...followUp(e.id, first.conversationId), blockId: "p1", passage: "again" }, at(8))).toEqual({ status: "rejected" });
    expect(await r.ask(followUp(e.id, first.conversationId), at(9))).toEqual({ status: "stored" });
    expect((await r.lessonConversations("c", "l1")).map((c) => [c.blockId, c.questions.length])).toEqual([["p1", 2], ["q1", 1], ["e1", 1]]);
  });

  cv("asking in an untracked or unknown encounter is rejected, and stores nothing", async (r) => {
    const untracked = await r.openEncounter({ course: "c", lesson: "l1", page: passagePage, now: at(0), aidTracking: null });
    expect(await r.ask(opening(untracked.id), at(1))).toEqual({ status: "rejected" });
    expect(await r.ask(opening(uuid()), at(2))).toEqual({ status: "rejected" });
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect((await r.encounterEvidence(untracked.id)).map((x) => x.kind)).toEqual(["encounter"]);
  });

  cv("a later question in an encounter of another lesson is rejected; one in a later encounter of the same lesson is stored", async (r) => {
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    await r.ask(q, at(1));
    const elsewhere = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [prose("p1")]), now: at(2), aidTracking: 1 });
    const otherCourse = await r.openEncounter({ course: "d", lesson: "l1", page: passagePage, now: at(3), aidTracking: 1 });
    expect(await r.ask(followUp(elsewhere.id, q.conversationId), at(4))).toEqual({ status: "rejected" });
    expect(await r.ask(followUp(otherCourse.id, q.conversationId), at(5))).toEqual({ status: "rejected" });
    const later = await tracked(r, passagePage, at(10 * RESUME_WINDOW_MS));
    expect(later.id).not.toBe(e.id);
    expect(await r.ask(followUp(later.id, q.conversationId, "Back again?"), at(10 * RESUME_WINDOW_MS + 1))).toEqual({ status: "stored" });
    const [c] = await r.lessonConversations("c", "l1");
    expect(c!.questions.map((x) => [x.text, x.encounterId])).toEqual([["Why does metal vibrate?", e.id], ["Back again?", later.id]]);
    expect(await rowsOf(r, later.id, "exposure", null)).toEqual([c!.questions[1]!.exposureSeq]);
  });

  cv("a malformed question is refused and stores neither it nor an exposure", async (r) => {
    const e = await tracked(r, passagePage);
    for (const bad of [
      opening(e.id, { text: "" }), opening(e.id, { text: "   " }), opening(e.id, { text: "x".repeat(4001) }),
      opening(e.id, { passage: "x".repeat(2001) }), opening(e.id, { passage: "" }), opening(e.id, { passage: null }),
      opening(e.id, { questionId: "not-a-uuid" }),
    ]) await expect(r.ask(bad, at(1)), JSON.stringify(bad).slice(0, 120)).rejects.toThrow();
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual([]);
    // The longest allowed passage and question are stored.
    expect(await r.ask(opening(e.id, { passage: "x".repeat(2000), text: "y".repeat(4000) }), at(2))).toEqual({ status: "stored" });
  });

  cv("a reply is stored once: a resend is a duplicate, and another reply a conflict; the first stands", async (r) => {
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    await r.ask(q, at(1));
    const reply = answered(q.questionId);
    expect(await r.recordReply(reply, at(2))).toEqual({ status: "stored" });
    expect(await r.recordReply(reply, at(3))).toEqual({ status: "duplicate" });
    for (const changed of [
      { ...reply, text: "Another answer." }, failedReply(q.questionId), { ...reply, sources: [] }, { ...reply, agent: "codex" },
      { ...reply, model: null }, { ...reply, usage: { input_tokens: 1 } },
    ]) expect(await r.recordReply(changed, at(4)), JSON.stringify(changed)).toEqual({ status: "conflict" });
    expect(await turns(r)).toEqual([[["Why does metal vibrate?", "Because it is struck."]]]);
    expect((await r.lessonConversations("c", "l1"))[0]!.questions[0]!.reply!.at).toBe(at(2));
  });

  cv("a reply to an unknown question is rejected, and stores nothing", async (r) => {
    expect(await r.recordReply(answered(uuid()), at(1))).toEqual({ status: "rejected" });
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    await r.ask(q, at(2));
    expect(await r.recordReply(answered(uuid()), at(3))).toEqual({ status: "rejected" });
    expect(await turns(r)).toEqual([[["Why does metal vibrate?", null]]]);
    expect(await r.recordReply(answered(q.questionId), at(4))).toEqual({ status: "stored" });
  });

  cv("a malformed reply is refused and stores nothing", async (r) => {
    const e = await tracked(r, passagePage);
    const q = opening(e.id);
    await r.ask(q, at(1));
    const bads: ReplyRecord[] = [
      { ...answered(q.questionId), text: "" }, { ...failedReply(q.questionId), status: "failed", error: "" },
      { ...answered(q.questionId), error: "both" } as unknown as ReplyRecord, { ...answered(q.questionId), status: "maybe" } as unknown as ReplyRecord,
      { ...answered(q.questionId), usage: { input_tokens: -1 } },
    ];
    for (const bad of bads) await expect(r.recordReply(bad, at(2)), JSON.stringify(bad)).rejects.toThrow();
    expect(await turns(r)).toEqual([[["Why does metal vibrate?", null]]]);
  });

  cv("a lesson's conversations are read in seq order, each question in seq order with its reply, and no other lesson's", async (r) => {
    const e = await tracked(r, passagePage);
    const a = opening(e.id, { text: "A1?" });
    const b = opening(e.id, { blockId: "q1", passage: "Which?", text: "B1?" });
    await r.ask(a, at(1));
    await r.ask(b, at(2));
    const a2 = followUp(e.id, a.conversationId, "A2?");
    await r.ask(a2, at(3));
    await r.recordReply(answered(b.questionId, "B1."), at(4));
    await r.recordReply(answered(a2.questionId, "A2."), at(5));
    await r.recordReply(answered(a.questionId, "A1."), at(6)); // replies may come in any order; turns stay in question order
    const b2 = followUp(e.id, b.conversationId, "B2?");
    await r.ask(b2, at(7));
    const elsewhere = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [prose("p1")]), now: at(8), aidTracking: 1 });
    await r.ask(opening(elsewhere.id, { text: "Other lesson?" }), at(9));
    const read = await r.lessonConversations("c", "l1");
    expect(read.map((c) => c.conversationId)).toEqual([a.conversationId, b.conversationId]);
    expect(await turns(r)).toEqual([[["A1?", "A1."], ["A2?", "A2."]], [["B1?", "B1."], ["B2?", null]]]);
    for (const c of read) {
      const seqs = c.questions.map((q) => q.seq);
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
      for (const q of c.questions) expect(q.exposureSeq < q.seq).toBe(true);
    }
    expect(await turns(r, "l2")).toEqual([[["Other lesson?", null]]]);
    expect(await r.lessonConversations("c", "l3")).toEqual([]);
    expect(await r.lessonConversations("d", "l1")).toEqual([]);
  });

  // Stress: many questions at once in one encounter. Oracle: RFC 6 §5.1 and §5.2: each question is
  // stored once with its own exposure, before it in seq, and the read is in seq order. On Bun.SQL
  // the calls run on a pool; the proof that they overlap is the race in bunsql.concurrency.test.ts.
  cv("many questions at once in one encounter are each stored once, with their own exposure before them, and read in seq order", async (r) => {
    const e = await tracked(r, passagePage);
    const first = opening(e.id, { text: "Q0?" });
    await r.ask(first, at(1));
    const asked = Array.from({ length: 16 }, (_, k) => k % 2 === 0
      ? opening(e.id, { text: `Q${k + 1}?` })
      : followUp(e.id, first.conversationId, `Q${k + 1}?`));
    const told = await Promise.all([...asked, ...asked.slice(0, 4)].map((q, k) => r.ask(q, at(2 + k))));
    expect(told.slice(0, 16).every((x) => x.status === "stored" || x.status === "duplicate")).toBe(true);
    expect(told.filter((x) => x.status === "stored")).toHaveLength(16);
    expect(told.filter((x) => x.status === "duplicate")).toHaveLength(4);
    const read = await r.lessonConversations("c", "l1");
    const questions = read.flatMap((c) => c.questions);
    expect(questions.map((q) => q.text).sort()).toEqual(Array.from({ length: 17 }, (_, k) => `Q${k}?`).sort());
    const exposures = await rowsOf(r, e.id, "exposure", null);
    expect(exposures).toHaveLength(17);
    expect(new Set(questions.map((q) => q.exposureSeq))).toEqual(new Set(exposures));
    for (const q of questions) expect(q.exposureSeq < q.seq).toBe(true);
    const conversationSeqs = read.map((c) => c.seq);
    expect(conversationSeqs).toEqual([...conversationSeqs].sort((x, y) => x - y));
    for (const c of read) {
      const seqs = c.questions.map((q) => q.seq);
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    }
  });

  // ---- Explanations kept in the record (RFC 8 §4.5, Table 4.5; flyingrobots/school#248) ----------
  // An Explain more request opens an `explain` conversation on a block, with no passage and no text,
  // and is stored with its pitch, its mastery and its own `ai-help` exposure in one write, before any
  // model is asked. Oracle: RFC 8 Table 4.5 for the shape and the statuses, and RFC 8 §4.4 (RFC 6
  // §5.1 applied as written) for the aid.

  const ex = (title: string, fn: (r: LearningRecord) => Promise<void>) => t(`explanations: ${title}`, fn);
  const explainPage = lesson("l1", [{ type: "section", id: "s1", title: "Bells", children: [prose("p1"), quiz("q1"), quiz("q2")] }, explain]);
  const rolled = (key: string, o: Partial<MasteryRollup> = {}): MasteryRollup =>
    ({ key, quizzes: 2, notStarted: 2, settling: 0, holding: 0, faded: 0, strength: 0, ...o });
  /** A first look at s1: nothing in its scope answered yet, so the pitch is `first` (RFC 8 Table 4.2). */
  const request = (encounterId: string, o: Partial<ExplainRequest> = {}): ExplainRequest => ({
    conversationId: uuid(), requestId: uuid(), encounterId, blockId: "s1", pitch: "first",
    mastery: { scope: rolled("scope"), lesson: rolled("lesson"), course: rolled("course", { quizzes: 5, notStarted: 5 }), evidence: [] }, ...o,
  });
  /** `request`, pitched `deeper` to a scope with one quiz still settling, citing `evidence`. */
  const settlingRequest = (encounterId: string, evidence: number[]): ExplainRequest => request(encounterId, {
    pitch: "deeper",
    mastery: { scope: rolled("scope", { notStarted: 1, settling: 1, strength: 0.5 }), lesson: rolled("lesson", { notStarted: 1, settling: 1, strength: 0.5 }),
      course: rolled("course", { quizzes: 5, notStarted: 4, settling: 1, strength: 0.2 }), evidence },
  });

  ex("golden: an explain request round-trips as an explain conversation with no passage, its pitch, its mastery and its own ai-help exposure", async (r) => {
    const e = await tracked(r, explainPage);
    const q = request(e.id);
    expect(await r.explainMore(q, at(1))).toEqual({ status: "stored" });
    expect(await r.recordReply(answered(q.requestId, "Bells ring because..."), at(2))).toEqual({ status: "stored" });
    const [helped] = await rowsOf(r, e.id, "exposure", null);
    const [c] = await r.lessonConversations("c", "l1");
    expect(c).toEqual({
      kind: "explain", conversationId: q.conversationId, blockId: "s1", passage: null, seq: expect.any(Number), at: at(1),
      questions: [{
        questionId: q.requestId, encounterId: e.id, text: null, pitch: "first", mastery: q.mastery, seq: expect.any(Number), exposureSeq: helped!, at: at(1),
        reply: asStored(answered(q.requestId, "Bells ring because..."), at(2)),
      }],
    });
    // The record's order: the conversation, then the request's exposure, then the request, then its reply.
    const stored = c!.questions[0]!;
    expect([c!.seq < helped!, helped! < stored.seq, stored.seq < stored.reply!.seq]).toEqual([true, true, true]);
  });

  ex("an ask conversation reads back as kind ask, its questions with no pitch and no mastery", async (r) => {
    const e = await tracked(r, passagePage);
    await r.ask(opening(e.id), at(1));
    const [c] = await r.lessonConversations("c", "l1");
    expect([c!.kind, c!.passage, c!.questions.map((x) => [x.text, x.pitch, x.mastery])])
      .toEqual(["ask", "the metal vibrates", [["Why does metal vibrate?", null, null]]]);
  });

  ex("a request is stored once: a resend is a duplicate, whatever its time, and stores no second exposure", async (r) => {
    const e = await tracked(r, explainPage);
    const q = request(e.id);
    expect(await r.explainMore(q, at(1))).toEqual({ status: "stored" });
    for (let i = 0; i < 3; i++) expect(await r.explainMore(q, at(2 + i))).toEqual({ status: "duplicate" });
    const read = await r.lessonConversations("c", "l1");
    expect(read.map((c) => c.questions.map((x) => x.questionId))).toEqual([[q.requestId]]);
    expect(read[0]!.questions[0]!.at).toBe(at(1));
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(1);
  });

  ex("a request id holding another request or a question is a conflict; the first stands and nothing more is stored", async (r) => {
    const e = await tracked(r, explainPage);
    const other = await r.openEncounter({ course: "c", lesson: "l1", page: explainPage, now: at(10 * RESUME_WINDOW_MS), aidTracking: 1 });
    expect(other.id).not.toBe(e.id);
    const q = request(e.id);
    await r.explainMore(q, at(1));
    const asked = opening(e.id, { blockId: "p1" });
    await r.ask(asked, at(2));
    for (const changed of [
      { ...q, blockId: "q1" }, { ...q, encounterId: other.id }, { ...q, conversationId: uuid() },
      { ...settlingRequest(e.id, []), conversationId: q.conversationId, requestId: q.requestId },
      { ...q, mastery: { ...q.mastery, course: rolled("course", { quizzes: 6, notStarted: 6 }) } },
      { ...request(e.id), requestId: asked.questionId }, // an ask question's id
    ]) expect(await r.explainMore(changed, at(3)), JSON.stringify(changed).slice(0, 160)).toEqual({ status: "conflict" });
    // A question under the request's id is a conflict too.
    expect(await r.ask(opening(e.id, { questionId: q.requestId }), at(4))).toEqual({ status: "conflict" });
    expect((await r.lessonConversations("c", "l1")).map((c) => [c.kind, c.questions.map((x) => x.questionId)]))
      .toEqual([["explain", [q.requestId]], ["ask", [asked.questionId]]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(2);
    expect((await r.encounterEvidence(other.id)).map((x) => x.kind)).toEqual(["encounter"]);
  });

  ex("the request's exposure has a smaller seq than any later answer, and makes every quiz and explanation in the encounter aided; an earlier answer is not", async (r) => {
    const e = await tracked(r, explainPage);
    const before = uuid();
    await r.submit({ submissionId: before, encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const q = request(e.id, { blockId: "q2" });
    expect(await r.explainMore(q, at(2))).toEqual({ status: "stored" });
    const after = [uuid(), uuid()];
    await r.submit({ submissionId: after[0]!, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(3));
    await r.submit({ submissionId: after[1]!, encounterId: e.id, blockId: "q2", choiceId: "right", ms: 1 }, at(4));
    const said = uuid();
    await r.saveExplanation({ submissionId: said, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(5));
    const [exposureSeq] = await rowsOf(r, e.id, "exposure", null);
    const [c] = await r.lessonConversations("c", "l1");
    expect(c!.questions[0]!.exposureSeq).toBe(exposureSeq!);
    const later = [...await rowsOf(r, e.id, "answer", "q1"), ...await rowsOf(r, e.id, "answer", "q2"), ...await rowsOf(r, e.id, "explanation", "e1")].slice(1);
    expect(later).toHaveLength(3);
    expect(later.every((seq) => exposureSeq! < seq)).toBe(true);
    // The explanation was about q2, yet the exposure is the whole encounter's: q1 is aided too.
    expect([await r.aid(before), await r.aid(after[0]!), await r.aid(after[1]!), await r.aid(said)])
      .toEqual(["no-recorded-aid", "aided", "aided", "aided"]);
  });

  ex("a request in an untracked or unknown encounter, or on a block not in the encounter's snapshot, is rejected and stores nothing", async (r) => {
    const untracked = await r.openEncounter({ course: "c", lesson: "l1", page: explainPage, now: at(0), aidTracking: null });
    expect(await r.explainMore(request(untracked.id), at(1))).toEqual({ status: "rejected" });
    expect(await r.explainMore(request(uuid()), at(2))).toEqual({ status: "rejected" });
    const e = await tracked(r, explainPage, at(10 * RESUME_WINDOW_MS));
    expect(await r.explainMore(request(e.id, { blockId: "nowhere" }), at(10 * RESUME_WINDOW_MS + 1))).toEqual({ status: "rejected" });
    // The page is not a block of itself, and a choice is not a block.
    expect(await r.explainMore(request(e.id, { blockId: "l1" }), at(10 * RESUME_WINDOW_MS + 2))).toEqual({ status: "rejected" });
    expect(await r.explainMore(request(e.id, { blockId: "right" }), at(10 * RESUME_WINDOW_MS + 3))).toEqual({ status: "rejected" });
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect([...await rowsOf(r, untracked.id, "exposure", null), ...await rowsOf(r, e.id, "exposure", null)]).toEqual([]);
    // Any other block of the lesson may be explained: a section, prose, a quiz, an explain block.
    for (const [k, block] of ["s1", "p1", "q1", "e1"].entries()) {
      expect(await r.explainMore(request(e.id, { blockId: block }), at(10 * RESUME_WINDOW_MS + 4 + k)), block).toEqual({ status: "stored" });
    }
    expect((await r.lessonConversations("c", "l1")).map((c) => [c.kind, c.blockId])).toEqual([["explain", "s1"], ["explain", "p1"], ["explain", "q1"], ["explain", "e1"]]);
  });

  ex("a request opens its conversation: one naming a conversation already in the record, ask or explain, is rejected and stores nothing", async (r) => {
    const e = await tracked(r, explainPage);
    const first = request(e.id);
    await r.explainMore(first, at(1));
    const asked = opening(e.id);
    await r.ask(asked, at(2));
    expect(await r.explainMore(request(e.id, { conversationId: first.conversationId }), at(3))).toEqual({ status: "rejected" });
    expect(await r.explainMore(request(e.id, { conversationId: asked.conversationId }), at(4))).toEqual({ status: "rejected" });
    expect((await r.lessonConversations("c", "l1")).map((c) => c.questions.length)).toEqual([1, 1]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(2);
  });

  ex("a request's evidence must be rows of the encounter's course; the seqs the mastery cites are stored as given", async (r) => {
    const e = await tracked(r, explainPage);
    await answer(r, e.id, "q1", "wrong", at(1));
    const [wrong] = await rowsOf(r, e.id, "answer", "q1");
    const elsewhere = await r.openEncounter({ course: "d", lesson: "l1", page: explainPage, now: at(2), aidTracking: 1 });
    await answer(r, elsewhere.id, "q1", "right", at(3));
    const [foreign] = await rowsOf(r, elsewhere.id, "answer", "q1");
    expect(await r.explainMore(settlingRequest(e.id, [wrong!, foreign!]), at(4))).toEqual({ status: "rejected" });
    expect(await r.explainMore(settlingRequest(e.id, [wrong!, 999_999_999]), at(5))).toEqual({ status: "rejected" });
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual([]);
    const q = settlingRequest(e.id, [wrong!]);
    expect(await r.explainMore(q, at(6))).toEqual({ status: "stored" });
    const [c] = await r.lessonConversations("c", "l1");
    expect(c!.questions[0]!.mastery).toEqual(q.mastery);
    expect([c!.questions[0]!.pitch, wrong! < c!.questions[0]!.seq]).toEqual(["deeper", true]);
  });

  ex("a question follows up an explanation in its conversation with no passage, and is read after the request", async (r) => {
    const e = await tracked(r, explainPage);
    const q = request(e.id);
    await r.explainMore(q, at(1));
    await r.recordReply(answered(q.requestId, "Bells ring because..."), at(2));
    expect(await r.ask({ ...followUp(e.id, q.conversationId), blockId: "p1", passage: "the metal vibrates" }, at(3))).toEqual({ status: "rejected" });
    const f = followUp(e.id, q.conversationId, "And the pitch?");
    expect(await r.ask(f, at(4))).toEqual({ status: "stored" });
    const [c] = await r.lessonConversations("c", "l1");
    expect([c!.kind, c!.passage]).toEqual(["explain", null]);
    expect(c!.questions.map((x) => [x.questionId, x.text, x.pitch])).toEqual([[q.requestId, null, "first"], [f.questionId, "And the pitch?", null]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual(c!.questions.map((x) => x.exposureSeq));
  });

  ex("a malformed request is refused and stores neither it nor an exposure", async (r) => {
    const e = await tracked(r, explainPage);
    const q = request(e.id);
    for (const bad of [
      { ...q, pitch: "onward" }, { ...q, pitch: "louder" }, { ...q, requestId: "not-a-uuid" }, { ...q, blockId: "" },
      { ...q, mastery: { ...q.mastery, evidence: [0] } }, { ...q, mastery: { ...q.mastery, evidence: [7, 7] } },
      { ...q, mastery: { scope: q.mastery.scope, lesson: q.mastery.lesson, evidence: [] } },
      { ...q, mastery: { ...q.mastery, scope: { ...q.mastery.scope, settling: -1 } } },
    ] as ExplainRequest[]) await expect(r.explainMore(bad, at(1)), JSON.stringify(bad).slice(0, 160)).rejects.toThrow();
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual([]);
  });

  // Stress: many requests at once in one encounter. Oracle: RFC 8 Table 4.5 and RFC 6 §5.1: each
  // request opens its own conversation once, with its own exposure before it. The proof that the
  // calls overlap is the race in bunsql.concurrency.test.ts.
  ex("many requests at once in one encounter are each stored once, with their own exposure before them, and read in seq order", async (r) => {
    const e = await tracked(r, explainPage);
    const all = Array.from({ length: 12 }, () => request(e.id));
    const told = await Promise.all([...all, ...all.slice(0, 4)].map((q, k) => r.explainMore(q, at(1 + k))));
    expect(told.filter((x) => x.status === "stored")).toHaveLength(12);
    expect(told.filter((x) => x.status === "duplicate")).toHaveLength(4);
    const read = await r.lessonConversations("c", "l1");
    expect(read.map((c) => c.conversationId).sort()).toEqual(all.map((q) => q.conversationId).sort());
    const exposures = await rowsOf(r, e.id, "exposure", null);
    expect(new Set(read.map((c) => c.questions[0]!.exposureSeq))).toEqual(new Set(exposures));
    expect(exposures).toHaveLength(12);
    const seqs = read.map((c) => c.seq);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(read.every((c) => c.questions.length === 1 && c.seq < c.questions[0]!.exposureSeq && c.questions[0]!.exposureSeq < c.questions[0]!.seq)).toBe(true);
  });

  // ---- Teacher conversations, their keys and tool calls (RFC 11 §5.4, §5.6; flyingrobots/school#385)
  // A teacher conversation is about a whole lesson: no block, an optional passage. Each turn is stored
  // with its own `ai-help` exposure in one write, before any model is asked, and the first turn also
  // records the hash of the conversation's key. Oracle: RFC 11 §5.6 and Table 5.7 row 1 for the shape,
  // flyingrobots/school#385 §2b and §2d for the statuses (as `school.ask`'s, RFC 6 Table 5.3), RFC 11
  // Table 5.8 R1 (RFC 6 §5.1 unchanged) for the aid, and Figure 5.2 for a key's life.

  const tc = (title: string, fn: (r: LearningRecord) => Promise<void>) => t(`teacher: ${title}`, fn);
  const teacherPage = lesson("l1", [prose("p1"), quiz("q1"), quiz("q2"), explain]);
  let minted = 0;
  /** A key as the server would mint one: 32 bytes, base64url. Derived from a counter, so no test reads randomness. */
  const mintKey = () => createHash("sha256").update(`teacher-key-${++minted}`).digest("base64url");
  /** A key's SHA-256, as the record keeps it (RFC 11 Table 5.5). */
  const sha256 = (key: string) => createHash("sha256").update(key).digest("hex");
  const firstTurn = (encounterId: string, o: Partial<TeacherTurn> = {}): TeacherTurn => ({
    conversationId: uuid(), questionId: uuid(), encounterId, passage: null, keySha256: sha256(mintKey()), text: "Can you help me with ring three?", ...o,
  });
  const nextTurn = (encounterId: string, conversationId: string, o: Partial<TeacherTurn> = {}): TeacherTurn => ({
    conversationId, questionId: uuid(), encounterId, passage: null, keySha256: null, text: "And in the second lead?", ...o,
  });
  const toolCall = (questionId: string, ordinal: number, o: Partial<ToolCallRecord> = {}): ToolCallRecord => ({
    callId: uuid(), questionId, ordinal, tool: "read_progress", arguments: { lesson: "l1" }, status: "ok",
    result: { content: [{ type: "text", text: "q1: settling" }], isError: false }, agent: "claude", ms: 12, ...o,
  });
  /** A tool call as the read gives it back: what was stored, at its time and place in the record. */
  const asCall = (x: ToolCallRecord, when: string) => {
    const { questionId, ...stored } = x;
    expect(questionId).toBeString();
    return { ...stored, seq: expect.any(Number), at: when };
  };
  /** What the record holds for a lesson's teacher conversations, as turn ids per conversation. */
  const teacherTurns = async (r: LearningRecord, lessonId = "l1") =>
    (await r.teacherConversations("c", lessonId)).map((c) => c.turns.map((x) => x.questionId));

  tc("golden: a conversation of two turns, each with its tool calls and reply, round-trips in seq order", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    expect(await r.askTeacher(first, at(1))).toEqual({ status: "stored" });
    const calls1 = [toolCall(first.questionId, 1), toolCall(first.questionId, 2, { tool: "read_course", arguments: {}, result: { outline: ["l1"] } })];
    for (const [k, c] of calls1.entries()) expect(await r.recordToolCall(c, at(2 + k))).toEqual({ status: "stored" });
    expect(await r.recordReply(answered(first.questionId, "Ring three makes thirds."), at(4))).toEqual({ status: "stored" });
    const second = nextTurn(e.id, first.conversationId);
    expect(await r.askTeacher(second, at(5))).toEqual({ status: "stored" });
    const calls2 = [toolCall(second.questionId, 1, { tool: "read_notes", arguments: {}, status: "limit", result: { reason: "twelve calls this turn" }, agent: null, ms: 0 })];
    expect(await r.recordToolCall(calls2[0]!, at(6))).toEqual({ status: "stored" });
    expect(await r.recordReply(failedReply(second.questionId), at(7))).toEqual({ status: "stored" });
    const exposures = await rowsOf(r, e.id, "exposure", null);
    expect(exposures).toHaveLength(2);
    const read = await r.teacherConversations("c", "l1");
    expect(read).toEqual([{
      conversationId: first.conversationId, passage: null, seq: expect.any(Number), at: at(1),
      turns: [
        { questionId: first.questionId, encounterId: e.id, text: first.text, seq: expect.any(Number), exposureSeq: exposures[0]!, at: at(1),
          calls: calls1.map((c, k) => asCall(c, at(2 + k))), reply: asStored(answered(first.questionId, "Ring three makes thirds."), at(4)) },
        { questionId: second.questionId, encounterId: e.id, text: second.text, seq: expect.any(Number), exposureSeq: exposures[1]!, at: at(5),
          calls: calls2.map((c) => asCall(c, at(6))), reply: asStored(failedReply(second.questionId), at(7)) },
      ],
    }]);
    // The record's order is the order things happened: the conversation, then for each turn its
    // exposure, the turn, its calls and its reply.
    const [c] = read;
    const order = [c!.seq, ...c!.turns.flatMap((x) => [x.exposureSeq, x.seq, ...x.calls.map((k) => k.seq), x.reply!.seq])];
    expect(order).toHaveLength(10);
    expect(order).toEqual([...new Set(order)].sort((x, y) => x - y));
  });

  tc("a conversation may open with a passage the learner selected, or without one", async (r) => {
    const e = await tracked(r, teacherPage);
    const withPassage = firstTurn(e.id, { passage: "the metal vibrates" });
    const without = firstTurn(e.id);
    expect(await r.askTeacher(withPassage, at(1))).toEqual({ status: "stored" });
    expect(await r.askTeacher(without, at(2))).toEqual({ status: "stored" });
    expect((await r.teacherConversations("c", "l1")).map((c) => [c.conversationId, c.passage]))
      .toEqual([[withPassage.conversationId, "the metal vibrates"], [without.conversationId, null]]);
  });

  tc("teacher conversations are not among a lesson's ask and explain conversations, nor those among its teacher conversations", async (r) => {
    const e = await tracked(r, teacherPage);
    const asked = opening(e.id);
    expect(await r.ask(asked, at(1))).toEqual({ status: "stored" });
    const first = firstTurn(e.id);
    expect(await r.askTeacher(first, at(2))).toEqual({ status: "stored" });
    expect((await r.lessonConversations("c", "l1")).map((c) => c.conversationId)).toEqual([asked.conversationId]);
    expect((await r.teacherConversations("c", "l1")).map((c) => c.conversationId)).toEqual([first.conversationId]);
  });

  tc("a block id given for a teacher conversation is rejected: ask cannot continue one, with a block and passage or without", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    expect(await r.ask({ ...followUp(e.id, first.conversationId), blockId: "p1", passage: "the metal vibrates" }, at(2))).toEqual({ status: "rejected" });
    expect(await r.ask(followUp(e.id, first.conversationId), at(3))).toEqual({ status: "rejected" });
    expect(await teacherTurns(r)).toEqual([[first.questionId]]);
    expect(await r.lessonConversations("c", "l1")).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(1);
  });

  tc("a teacher turn cannot continue an ask or explain conversation: it is rejected and stores nothing", async (r) => {
    const e = await tracked(r, teacherPage);
    const asked = opening(e.id);
    await r.ask(asked, at(1));
    const explained: ExplainRequest = {
      conversationId: uuid(), requestId: uuid(), encounterId: e.id, blockId: "p1", pitch: "first",
      mastery: { scope: rolled("scope"), lesson: rolled("lesson"), course: rolled("course"), evidence: [] },
    };
    expect(await r.explainMore(explained, at(2))).toEqual({ status: "stored" });
    for (const conversationId of [asked.conversationId, explained.conversationId]) {
      expect(await r.askTeacher(nextTurn(e.id, conversationId), at(3)), `later turn in ${conversationId}`).toEqual({ status: "rejected" });
      expect(await r.askTeacher(firstTurn(e.id, { conversationId }), at(4)), `first turn in ${conversationId}`).toEqual({ status: "rejected" });
    }
    expect(await r.teacherConversations("c", "l1")).toEqual([]);
    expect((await r.lessonConversations("c", "l1")).map((c) => c.questions.length)).toEqual([1, 1]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(2);
  });

  tc("a turn's ai-help exposure has a smaller seq than the turn and than any later answer, which is aided; an earlier answer is not", async (r) => {
    const e = await tracked(r, teacherPage);
    const before = uuid();
    await r.submit({ submissionId: before, encounterId: e.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(1));
    const first = firstTurn(e.id);
    expect(await r.askTeacher(first, at(2))).toEqual({ status: "stored" });
    const after = [uuid(), uuid()];
    await r.submit({ submissionId: after[0]!, encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(3));
    await r.submit({ submissionId: after[1]!, encounterId: e.id, blockId: "q2", choiceId: "right", ms: 1 }, at(4));
    const said = uuid();
    await r.saveExplanation({ submissionId: said, encounterId: e.id, blockId: "e1", text: "Because.", ms: 1 }, at(5));
    const [exposureSeq] = await rowsOf(r, e.id, "exposure", null);
    const [turn] = (await r.teacherConversations("c", "l1"))[0]!.turns;
    expect([turn!.exposureSeq, exposureSeq! < turn!.seq]).toEqual([exposureSeq!, true]);
    const later = [...await rowsOf(r, e.id, "answer", "q1"), ...await rowsOf(r, e.id, "answer", "q2"), ...await rowsOf(r, e.id, "explanation", "e1")].slice(1);
    expect(later).toHaveLength(3);
    expect(later.every((seq) => exposureSeq! < seq)).toBe(true);
    expect([await r.aid(before), await r.aid(after[0]!), await r.aid(after[1]!), await r.aid(said)])
      .toEqual(["no-recorded-aid", "aided", "aided", "aided"]);
  });

  tc("a turn is stored once: a resend is a duplicate, whatever its time, and stores no second exposure", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id, { passage: "the metal vibrates" });
    expect(await r.askTeacher(first, at(1))).toEqual({ status: "stored" });
    const second = nextTurn(e.id, first.conversationId);
    expect(await r.askTeacher(second, at(2))).toEqual({ status: "stored" });
    for (let i = 0; i < 3; i++) {
      expect(await r.askTeacher(first, at(3 + i)), `first, resend ${i}`).toEqual({ status: "duplicate" });
      expect(await r.askTeacher(second, at(3 + i)), `second, resend ${i}`).toEqual({ status: "duplicate" });
    }
    const [c] = await r.teacherConversations("c", "l1");
    expect(c!.turns.map((x) => [x.questionId, x.at])).toEqual([[first.questionId, at(1)], [second.questionId, at(2)]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(2);
  });

  tc("a turn id holding another turn or a question is a conflict; the first stands and nothing more is stored", async (r) => {
    const e = await tracked(r, teacherPage);
    const other = await r.openEncounter({ course: "c", lesson: "l1", page: teacherPage, now: at(10 * RESUME_WINDOW_MS), aidTracking: 1 });
    expect(other.id).not.toBe(e.id);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const second = nextTurn(e.id, first.conversationId);
    await r.askTeacher(second, at(2));
    const asked = opening(e.id);
    await r.ask(asked, at(3));
    for (const changed of [
      { ...first, text: "Something else?" }, { ...first, encounterId: other.id }, { ...first, conversationId: uuid() },
      { ...first, passage: "the metal vibrates" }, { ...first, keySha256: sha256(mintKey()) }, { ...first, keySha256: null },
      { ...second, text: "Something else?" }, { ...second, passage: "the metal vibrates" }, { ...second, keySha256: sha256(mintKey()) },
      firstTurn(e.id, { questionId: asked.questionId }), // a question about a passage holds this id
    ]) expect(await r.askTeacher(changed, at(4)), JSON.stringify(changed).slice(0, 160)).toEqual({ status: "conflict" });
    // A question about a passage, or an explain request, under a turn's id is a conflict too.
    expect(await r.ask(opening(e.id, { questionId: first.questionId }), at(5))).toEqual({ status: "conflict" });
    expect(await r.ask({ ...followUp(e.id, first.conversationId, second.text), questionId: second.questionId }, at(6))).toEqual({ status: "conflict" });
    expect(await r.explainMore({
      conversationId: uuid(), requestId: first.questionId, encounterId: e.id, blockId: "p1", pitch: "first",
      mastery: { scope: rolled("scope"), lesson: rolled("lesson"), course: rolled("course"), evidence: [] },
    }, at(7))).toEqual({ status: "conflict" });
    expect(await teacherTurns(r)).toEqual([[first.questionId, second.questionId]]);
    expect((await r.lessonConversations("c", "l1")).map((c) => c.questions.map((x) => x.questionId))).toEqual([[asked.questionId]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(3);
    expect((await r.encounterEvidence(other.id)).map((x) => x.kind)).toEqual(["encounter"]);
  });

  tc("a turn in an untracked or unknown encounter is rejected, and stores no conversation, key or exposure", async (r) => {
    const untracked = await r.openEncounter({ course: "c", lesson: "l1", page: teacherPage, now: at(0), aidTracking: null });
    expect(await r.askTeacher(firstTurn(untracked.id), at(1))).toEqual({ status: "rejected" });
    expect(await r.askTeacher(firstTurn(uuid()), at(2))).toEqual({ status: "rejected" });
    const e = await tracked(r, teacherPage, at(10 * RESUME_WINDOW_MS));
    const first = firstTurn(e.id);
    expect(await r.askTeacher(first, at(10 * RESUME_WINDOW_MS + 1))).toEqual({ status: "stored" });
    expect(await r.askTeacher(nextTurn(untracked.id, first.conversationId), at(10 * RESUME_WINDOW_MS + 2))).toEqual({ status: "rejected" });
    expect(await r.askTeacher(nextTurn(uuid(), first.conversationId), at(10 * RESUME_WINDOW_MS + 3))).toEqual({ status: "rejected" });
    expect(await teacherTurns(r)).toEqual([[first.questionId]]);
    expect(await rowsOf(r, untracked.id, "exposure", null)).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(1);
  });

  tc("the first turn needs a key hash not yet issued; a later turn gives neither a passage nor a key hash, or it is rejected", async (r) => {
    const e = await tracked(r, teacherPage);
    expect(await r.askTeacher(firstTurn(e.id, { keySha256: null }), at(1))).toEqual({ status: "rejected" });
    const first = firstTurn(e.id);
    expect(await r.askTeacher(first, at(2))).toEqual({ status: "stored" });
    expect(await r.askTeacher(firstTurn(e.id, { keySha256: first.keySha256 }), at(3))).toEqual({ status: "rejected" });
    expect(await r.askTeacher(nextTurn(e.id, first.conversationId, { passage: "the metal vibrates" }), at(4))).toEqual({ status: "rejected" });
    expect(await r.askTeacher(nextTurn(e.id, first.conversationId, { keySha256: sha256(mintKey()) }), at(5))).toEqual({ status: "rejected" });
    expect(await r.askTeacher(nextTurn(e.id, first.conversationId, { keySha256: first.keySha256 }), at(6))).toEqual({ status: "rejected" });
    expect(await teacherTurns(r)).toEqual([[first.questionId]]);
    expect(await rowsOf(r, e.id, "exposure", null)).toHaveLength(1);
  });

  tc("a later turn in an encounter of another lesson is rejected; one in a later encounter of the same lesson is stored", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const elsewhere = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [quiz("q1")]), now: at(2), aidTracking: 1 });
    expect(await r.askTeacher(nextTurn(elsewhere.id, first.conversationId), at(3))).toEqual({ status: "rejected" });
    const later = await tracked(r, teacherPage, at(10 * RESUME_WINDOW_MS));
    expect(later.id).not.toBe(e.id);
    const next = nextTurn(later.id, first.conversationId);
    expect(await r.askTeacher(next, at(10 * RESUME_WINDOW_MS + 1))).toEqual({ status: "stored" });
    const [c] = await r.teacherConversations("c", "l1");
    expect(c!.turns.map((x) => [x.questionId, x.encounterId])).toEqual([[first.questionId, e.id], [next.questionId, later.id]]);
    expect(await r.teacherConversations("c", "l2")).toEqual([]);
    expect(await rowsOf(r, elsewhere.id, "exposure", null)).toEqual([]);
  });

  tc("a malformed turn is refused, and stores neither it nor an exposure", async (r) => {
    const e = await tracked(r, teacherPage);
    const plain = mintKey();
    const q = firstTurn(e.id);
    for (const bad of [
      { ...q, text: "" }, { ...q, text: "   " }, { ...q, text: "x".repeat(4001) }, { ...q, passage: "" }, { ...q, passage: "x".repeat(2001) },
      { ...q, keySha256: plain }, { ...q, keySha256: sha256(plain).toUpperCase() }, { ...q, keySha256: sha256(plain).slice(1) },
      { ...q, questionId: "not-a-uuid" }, { ...q, encounterId: "" },
    ]) await expect(r.askTeacher(bad, at(1)), JSON.stringify(bad).slice(0, 160)).rejects.toThrow();
    expect(await r.teacherConversations("c", "l1")).toEqual([]);
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual([]);
  });

  tc("a tool call names an existing teacher turn: one for an unknown turn or a question about a passage is rejected and stores nothing", async (r) => {
    const e = await tracked(r, teacherPage);
    const asked = opening(e.id);
    await r.ask(asked, at(1));
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(2));
    expect(await r.recordToolCall(toolCall(uuid(), 1), at(3))).toEqual({ status: "rejected" });
    expect(await r.recordToolCall(toolCall(asked.questionId, 1), at(4))).toEqual({ status: "rejected" });
    expect((await r.teacherConversations("c", "l1"))[0]!.turns[0]!.calls).toEqual([]);
    const c = toolCall(first.questionId, 1);
    expect(await r.recordToolCall(c, at(5))).toEqual({ status: "stored" });
    expect((await r.teacherConversations("c", "l1"))[0]!.turns[0]!.calls).toEqual([asCall(c, at(5))]);
  });

  tc("a tool call is stored once: a resend is a duplicate, the same id with anything changed a conflict, and another call with its ordinal is rejected", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const second = nextTurn(e.id, first.conversationId);
    await r.askTeacher(second, at(2));
    const c = toolCall(first.questionId, 1);
    expect(await r.recordToolCall(c, at(3))).toEqual({ status: "stored" });
    for (let i = 0; i < 3; i++) expect(await r.recordToolCall(c, at(4 + i)), `resend ${i}`).toEqual({ status: "duplicate" });
    for (const changed of [
      { ...c, questionId: second.questionId }, { ...c, ordinal: 2 }, { ...c, tool: "read_course" as const }, { ...c, arguments: {} },
      { ...c, status: "refused" as const }, { ...c, result: {} }, { ...c, agent: null }, { ...c, agent: "codex" }, { ...c, ms: 13 },
    ]) expect(await r.recordToolCall(changed, at(7)), JSON.stringify(changed).slice(0, 160)).toEqual({ status: "conflict" });
    expect(await r.recordToolCall(toolCall(first.questionId, 1), at(8))).toEqual({ status: "rejected" });
    // The ordinal is per turn: the second turn's first call is stored.
    const d = toolCall(second.questionId, 1);
    expect(await r.recordToolCall(d, at(9))).toEqual({ status: "stored" });
    const [conversation] = await r.teacherConversations("c", "l1");
    expect(conversation!.turns.map((x) => x.calls)).toEqual([[asCall(c, at(3))], [asCall(d, at(9))]]);
  });

  tc("a malformed tool call is refused, and stores nothing", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const c = toolCall(first.questionId, 1);
    for (const bad of [
      { ...c, ordinal: 0 }, { ...c, ordinal: 1.5 }, { ...c, ordinal: 2 ** 31 }, { ...c, tool: "read_files" }, { ...c, status: "stopped" },
      { ...c, arguments: [] }, { ...c, arguments: "lesson" }, { ...c, result: null }, { ...c, result: [1] }, { ...c, agent: "" },
      { ...c, ms: -1 }, { ...c, ms: 0.5 }, { ...c, callId: "not-a-uuid" },
    ] as ToolCallRecord[]) await expect(r.recordToolCall(bad, at(2)), JSON.stringify(bad).slice(0, 160)).rejects.toThrow();
    expect((await r.teacherConversations("c", "l1"))[0]!.turns[0]!.calls).toEqual([]);
  });

  tc("a lesson's teacher conversations, their turns and each turn's calls are read in seq order, with each reply under its turn whatever order they came in, and no other lesson's", async (r) => {
    const e = await tracked(r, teacherPage);
    const a = firstTurn(e.id);
    await r.askTeacher(a, at(1));
    const b = firstTurn(e.id, { passage: "the metal vibrates" });
    await r.askTeacher(b, at(2));
    const a2 = nextTurn(e.id, a.conversationId);
    await r.askTeacher(a2, at(3));
    // Calls in another order than their ordinals: the read follows the record, by seq.
    const late = toolCall(a.questionId, 2, { tool: "read_course", arguments: {} });
    const early = toolCall(a.questionId, 1);
    await r.recordToolCall(late, at(4));
    await r.recordToolCall(early, at(5));
    await r.recordReply(answered(a2.questionId, "Second."), at(6));
    await r.recordReply(answered(a.questionId, "First."), at(7));
    const elsewhere = await r.openEncounter({ course: "c", lesson: "l2", page: lesson("l2", [quiz("q1")]), now: at(8), aidTracking: 1 });
    await r.askTeacher(firstTurn(elsewhere.id), at(9));
    const read = await r.teacherConversations("c", "l1");
    expect(read.map((c) => c.conversationId)).toEqual([a.conversationId, b.conversationId]);
    expect(read.map((c) => c.turns.map((x) => [x.questionId, x.reply?.text ?? null])))
      .toEqual([[[a.questionId, "First."], [a2.questionId, "Second."]], [[b.questionId, null]]]);
    expect(read[0]!.turns[0]!.calls.map((x) => x.callId)).toEqual([late.callId, early.callId]);
    const seqs = read.flatMap((c) => [c.seq, ...c.turns.map((x) => x.seq)]);
    expect(read.map((c) => c.seq)).toEqual(read.map((c) => c.seq).sort((x, y) => x - y));
    expect(read[0]!.turns.map((x) => x.seq)).toEqual(read[0]!.turns.map((x) => x.seq).sort((x, y) => x - y));
    expect(seqs).toHaveLength(5);
    expect((await r.teacherConversations("c", "l2")).map((c) => c.turns.length)).toEqual([1]);
    expect(await r.teacherConversations("d", "l1")).toEqual([]);
  });

  tc("a key event for an unknown conversation, or for one that is not a teacher conversation, is rejected", async (r) => {
    const e = await tracked(r, teacherPage);
    const asked = opening(e.id);
    await r.ask(asked, at(1));
    for (const event of ["issued", "revoked", "expired"] as const) {
      expect(await r.teacherKeyEvent({ conversationId: uuid(), keySha256: sha256(mintKey()), event }, at(2)), `unknown, ${event}`).toEqual({ status: "rejected" });
      expect(await r.teacherKeyEvent({ conversationId: asked.conversationId, keySha256: sha256(mintKey()), event }, at(3)), `ask, ${event}`)
        .toEqual({ status: "rejected" });
    }
  });

  tc("a key ends once: its first revocation is stored, a resend a duplicate, and an expiry after it a conflict; ending a key not issued to the conversation is rejected", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const other = firstTurn(e.id);
    await r.askTeacher(other, at(2));
    const key = first.keySha256!;
    // The first turn issued the key: issuing it again is a duplicate.
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: key, event: "issued" }, at(3))).toEqual({ status: "duplicate" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: sha256(mintKey()), event: "revoked" }, at(4))).toEqual({ status: "rejected" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: other.keySha256!, event: "revoked" }, at(5))).toEqual({ status: "rejected" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: key, event: "revoked" }, at(6))).toEqual({ status: "stored" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: key, event: "revoked" }, at(7))).toEqual({ status: "duplicate" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: key, event: "expired" }, at(8))).toEqual({ status: "conflict" });
    expect(await r.teacherKeyEvent({ conversationId: other.conversationId, keySha256: other.keySha256!, event: "expired" }, at(9))).toEqual({ status: "stored" });
    expect(await r.teacherKeyEvent({ conversationId: other.conversationId, keySha256: other.keySha256!, event: "revoked" }, at(10))).toEqual({ status: "conflict" });
  });

  tc("a conversation is issued a new key only once its last has ended, and a hash issued to another conversation is a conflict", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const other = firstTurn(e.id);
    await r.askTeacher(other, at(2));
    const fresh = sha256(mintKey());
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: fresh, event: "issued" }, at(3))).toEqual({ status: "rejected" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: first.keySha256!, event: "expired" }, at(4))).toEqual({ status: "stored" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: other.keySha256!, event: "issued" }, at(5))).toEqual({ status: "conflict" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: fresh, event: "issued" }, at(6))).toEqual({ status: "stored" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: fresh, event: "issued" }, at(7))).toEqual({ status: "duplicate" });
    expect(await r.teacherKeyEvent({ conversationId: other.conversationId, keySha256: fresh, event: "issued" }, at(8))).toEqual({ status: "conflict" });
    // An ended key's issue resent is a duplicate: it stores nothing, and the key stays ended.
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: first.keySha256!, event: "issued" }, at(9))).toEqual({ status: "duplicate" });
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: fresh, event: "revoked" }, at(10))).toEqual({ status: "stored" });
  });

  tc("a malformed key event is refused: a plain key is never sent to the record", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(1));
    const plain = mintKey();
    for (const bad of [
      { conversationId: first.conversationId, keySha256: plain, event: "revoked" },
      { conversationId: first.conversationId, keySha256: first.keySha256!.toUpperCase(), event: "revoked" },
      { conversationId: first.conversationId, keySha256: first.keySha256!, event: "lost" },
      { conversationId: "not-a-uuid", keySha256: first.keySha256!, event: "revoked" },
    ] as Parameters<LearningRecord["teacherKeyEvent"]>[0][]) await expect(r.teacherKeyEvent(bad, at(2)), JSON.stringify(bad)).rejects.toThrow();
    expect(await r.teacherKeyEvent({ conversationId: first.conversationId, keySha256: first.keySha256!, event: "revoked" }, at(3))).toEqual({ status: "stored" });
  });

  // Stress: many turns at once on one conversation (flyingrobots/school#385, 2e). Oracle: RFC 11
  // Table 5.8 R1 and RFC 6 §5.1: one order, in which each turn's exposure comes just before it, so no
  // other turn falls between a turn and its exposure. The proof that the calls overlap is the race in
  // bunsql.concurrency.test.ts.
  tc("many turns at once on one conversation are each stored once, and agree on one order: each turn's exposure just before it", async (r) => {
    const e = await tracked(r, teacherPage);
    const first = firstTurn(e.id);
    await r.askTeacher(first, at(0));
    const all = Array.from({ length: 12 }, (_, k) => nextTurn(e.id, first.conversationId, { text: `Turn ${k + 1}?` }));
    const told = await Promise.all([...all, ...all.slice(0, 4)].map((x, k) => r.askTeacher(x, at(1 + k))));
    expect(told.filter((x) => x.status === "stored")).toHaveLength(12);
    expect(told.filter((x) => x.status === "duplicate")).toHaveLength(4);
    const [c] = await r.teacherConversations("c", "l1");
    expect(c!.turns.map((x) => x.questionId).sort()).toEqual([first, ...all].map((x) => x.questionId).sort());
    const order = c!.turns.flatMap((x) => [x.exposureSeq, x.seq]);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(await rowsOf(r, e.id, "exposure", null)).toEqual(c!.turns.map((x) => x.exposureSeq));
  });

  // ---- Installed courses (RFC 7 §7; flyingrobots/school#232) ----------------------------------

  t("installs: nothing is installed at first", async (r) => {
    expect(await r.installedCourses()).toEqual([]);
  });

  t("installs: an install from a repository is recorded and read back as its name's current install, untrusted", async (r) => {
    const i = gitInstall();
    expect(await r.installCourse(i, at(0))).toEqual({ status: "installed" });
    expect(await r.installedCourses()).toEqual([current(i, at(0))]);
  });

  t("installs: an install from a bundle keeps the bundle's SHA-256 and no URL", async (r) => {
    const i = bundleInstall();
    expect(await r.installCourse(i, at(0))).toEqual({ status: "installed" });
    expect(await r.installedCourses()).toEqual([current(i, at(0))]);
  });

  t("installs: a resent install is a duplicate, and its id with another install is a conflict; the first stands", async (r) => {
    const i = gitInstall();
    await r.installCourse(i, at(0));
    expect(await r.installCourse(i, at(1000))).toEqual({ status: "duplicate" });
    expect(await r.installCourse({ ...i, commit: hex(40, "f") }, at(2000))).toEqual({ status: "conflict" });
    expect(await r.installCourse({ ...i, course: "other" }, at(3000))).toEqual({ status: "conflict" });
    expect(await r.installedCourses()).toEqual([current(i, at(0))]);
  });

  t("installs: a later install under the same name is an update and becomes current; the earlier is not listed", async (r) => {
    const first = gitInstall();
    const second = gitInstall({ commit: hex(40, "b") });
    await r.installCourse(first, at(0));
    expect(await r.installCourse(second, at(1000))).toEqual({ status: "updated" });
    expect(await r.installedCourses()).toEqual([current(second, at(1000))]);
  });

  t("installs: each name has its own current install, listed by name", async (r) => {
    const bells = gitInstall();
    const aion = bundleInstall({ course: "aion", title: "Aion" });
    await r.installCourse(bells, at(0));
    await r.installCourse(aion, at(1000));
    expect(await r.installedCourses()).toEqual([current(aion, at(1000)), current(bells, at(0))]);
  });

  t("installs: a trust choice is kept per install, and the latest wins", async (r) => {
    const i = gitInstall();
    await r.installCourse(i, at(0));
    expect(await r.chooseCourseTrust(i.id, true, at(1000))).toEqual({ status: "stored" });
    expect(await r.installedCourses()).toEqual([current(i, at(0), true)]);
    expect(await r.chooseCourseTrust(i.id, false, at(2000))).toEqual({ status: "stored" });
    expect(await r.installedCourses()).toEqual([current(i, at(0), false)]);
  });

  t("installs: a trust choice for no install is rejected", async (r) => {
    expect(await r.chooseCourseTrust(uuid(), true, at(0))).toEqual({ status: "rejected" });
  });

  t("installs: an update starts untrusted, whatever the learner chose for the install it replaces", async (r) => {
    const first = gitInstall();
    const second = gitInstall({ commit: hex(40, "b") });
    await r.installCourse(first, at(0));
    await r.chooseCourseTrust(first.id, true, at(1000));
    await r.installCourse(second, at(2000));
    expect(await r.installedCourses()).toEqual([current(second, at(2000))]);
  });

  t("installs: a removal ends the name's current install, and leaves its progress as it was", async (r) => {
    const i = gitInstall();
    await r.installCourse(i, at(0));
    const e = await r.openEncounter({ course: "bells", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(1000) });
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(2000));
    expect(await r.removeInstalledCourse("bells", at(3000))).toEqual({ status: "removed" });
    expect(await r.installedCourses()).toEqual([]);
    expect(await r.lessonProgress("bells")).toEqual({ l1: ["q1"] });
  });

  // ---- What the record holds under a name (RFC 7 §5.2; flyingrobots/school#237) -----------------

  t("course progress: a name nothing was ever filed under has none", async (r) => {
    expect(await r.courseProgress("bells")).toEqual({ encounters: 0, answers: 0, explanations: 0, views: 0 });
  });

  t("course progress: counts the encounters, answers, explanations and views filed under the name, and none of another name's", async (r) => {
    const e1 = await r.openEncounter({ course: "bells", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1"), explain]), now: at(0) });
    const e2 = await r.openEncounter({ course: "bells", lesson: "l2", aidTracking: null, page: lesson("l2", [quiz("q2")]), now: at(1000) });
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "wrong", ms: 1 }, at(2000));
    await r.submit({ submissionId: uuid(), encounterId: e1.id, blockId: "q1", choiceId: "right", ms: 1 }, at(3000));
    await r.submit({ submissionId: uuid(), encounterId: e2.id, blockId: "q2", choiceId: "right", ms: 1 }, at(4000));
    await r.saveExplanation({ submissionId: uuid(), encounterId: e1.id, blockId: "e1", text: "Because.", ms: 1 }, at(5000));
    await r.recordView({ course: "bells", lesson: "l1" }, at(6000));
    const other = await r.openEncounter({ course: "aion", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(7000) });
    await r.submit({ submissionId: uuid(), encounterId: other.id, blockId: "q1", choiceId: "right", ms: 1 }, at(8000));
    await r.recordView({ course: "aion", lesson: "l1" }, at(9000));
    // Oracle: the writes above, counted by hand: two encounters, three answers, one explanation, one view under bells.
    expect(await r.courseProgress("bells")).toEqual({ encounters: 2, answers: 3, explanations: 1, views: 1 });
  });

  t("course progress: a view alone is progress under its name", async (r) => {
    await r.recordView({ course: "bells", lesson: "l1" }, at(0));
    expect(await r.courseProgress("bells")).toEqual({ encounters: 0, answers: 0, explanations: 0, views: 1 });
  });

  t("course progress: a removed install's progress stays under its name", async (r) => {
    await r.installCourse(gitInstall(), at(0));
    const e = await r.openEncounter({ course: "bells", lesson: "l1", aidTracking: null, page: lesson("l1", [quiz("q1")]), now: at(1000) });
    await r.submit({ submissionId: uuid(), encounterId: e.id, blockId: "q1", choiceId: "right", ms: 1 }, at(2000));
    await r.removeInstalledCourse("bells", at(3000));
    expect(await r.courseProgress("bells")).toEqual({ encounters: 1, answers: 1, explanations: 0, views: 0 });
  });

  t("installs: removing a name with no current install is refused, never installed or already removed", async (r) => {
    expect(await r.removeInstalledCourse("bells", at(0))).toEqual({ status: "not-installed" });
    await r.installCourse(gitInstall(), at(1000));
    await r.removeInstalledCourse("bells", at(2000));
    expect(await r.removeInstalledCourse("bells", at(3000))).toEqual({ status: "not-installed" });
  });

  t("installs: a name installed, removed and installed again is current with its new install, untrusted", async (r) => {
    const first = gitInstall();
    const again = gitInstall({ commit: hex(40, "b") });
    await r.installCourse(first, at(0));
    await r.chooseCourseTrust(first.id, true, at(1000));
    await r.removeInstalledCourse("bells", at(2000));
    expect(await r.installCourse(again, at(3000))).toEqual({ status: "installed" });
    expect(await r.installedCourses()).toEqual([current(again, at(3000))]);
  });

  // The model trims a title; a record that kept it padded would hold a row the model then refuses to read.
  t("installs: a padded title is stored trimmed, and the install still lists and resends as a duplicate", async (r) => {
    for (const [k, padded] of ["  Bells  ", "\tBells\n", "\u00a0Bells\u00a0"].entries()) {
      const course = `padded-${k}`;
      const i = gitInstall({ course, title: padded });
      expect(await r.installCourse(i, at(0))).toEqual({ status: "installed" });
      expect(await r.installCourse(i, at(1000))).toEqual({ status: "duplicate" });
      expect((await r.installedCourses()).find((x) => x.course === course)).toEqual(current({ ...i, title: "Bells" }, at(0)));
    }
  });

  t("installs: a malformed install is refused and stores nothing", async (r) => {
    for (const bad of [
      gitInstall({ course: "Not A Name" }), gitInstall({ course: "api" }), gitInstall({ url: "http://example.com/c.git" }),
      gitInstall({ commit: hex(39, "a") }), gitInstall({ commit: hex(40, "A") }), gitInstall({ contentSha256: hex(63, "c") }),
      gitInstall({ title: "" }), gitInstall({ title: "\t" }), gitInstall({ title: "\u00a0" }), gitInstall({ title: " \n " }), gitInstall({ format: 0 }), bundleInstall({ bundleSha256: hex(64, "g") }),
      { ...gitInstall(), bundleSha256: hex(64, "b") } as unknown as CourseInstall,
      { ...bundleInstall(), url: "https://example.com/c.git" } as unknown as CourseInstall,
      { ...gitInstall(), source: "authored" } as unknown as CourseInstall,
    ]) await expect(r.installCourse(bad, at(0)), JSON.stringify(bad)).rejects.toThrow();
    expect(await r.installedCourses()).toEqual([]);
  });

  // Generated: random install, update, remove and trust sequences over three names, against a model
  // that holds each name's current install. Oracle: RFC 7 §7, a name's current install is its latest
  // install with no later removal, trusted by its own latest trust choice.
  t("installs: under any sequence of installs, removals and trust choices, each name has at most one current install, the model's", async (r) => {
    const seed = FUZZ_SEED;
    const random = seeded(seed);
    const replay = `replay: SCHOOL_TEST_SEED=${seed} bun test server/adapters/postgres.test.ts -t "installs: under any sequence"`;
    const names = ["bells", "aion", "c-3"] as const;
    const model = new Map<string, InstalledCourse>();
    const ids: string[] = [];
    const kinds = { install: 0, update: 0, remove: 0, refused: 0, trust: 0 };
    for (let step = 0; step < 60; step++) {
      const name = names[Math.floor(random() * names.length)]!;
      const now = at(step * 1000);
      const roll = random();
      if (roll < 0.45) {
        const i = random() < 0.5
          ? gitInstall({ course: name, commit: Math.floor(random() * 2 ** 32).toString(16).padStart(40, "0") })
          : bundleInstall({ course: name, bundleSha256: Math.floor(random() * 2 ** 32).toString(16).padStart(64, "0") });
        const expected = model.has(name) ? "updated" : "installed";
        kinds[expected === "updated" ? "update" : "install"]++;
        expect({ step, ...(await r.installCourse(i, now)) }, replay).toEqual({ step, status: expected });
        model.set(name, current(i, now));
        ids.push(i.id);
      } else if (roll < 0.75) {
        const expected = model.has(name) ? "removed" : "not-installed";
        kinds[expected === "removed" ? "remove" : "refused"]++;
        expect({ step, ...(await r.removeInstalledCourse(name, now)) }, replay).toEqual({ step, status: expected });
        model.delete(name);
      } else if (ids.length > 0) {
        const id = ids[Math.floor(random() * ids.length)]!;
        const trusted = random() < 0.5;
        kinds.trust++;
        expect({ step, ...(await r.chooseCourseTrust(id, trusted, now)) }, replay).toEqual({ step, status: "stored" });
        for (const [n, c] of model) if (c.id === id) model.set(n, { ...c, trusted });
      }
      const listed = await r.installedCourses();
      expect(new Set(listed.map((c) => c.course)).size, replay).toBe(listed.length);
      expect({ step, listed }, replay).toEqual({ step, listed: [...model.values()].sort((a, b) => (a.course < b.course ? -1 : 1)) });
    }
    // Witnesses: the fixed seed reaches every kind of step.
    for (const [kind, n] of Object.entries(kinds)) expect(`${kind}: ${n > 0}`, replay).toBe(`${kind}: true`);
  });

  // ---- Authoring (RFC 9 §5.5; flyingrobots/school#258) ----------------------------------------
  // Oracle: RFC 9 §5.4's draft states (Figure 5.2) and §5.5's tables and functions.

  /** `bells` installed from git at at(0), and a request on it at at(1000). */
  const requested = async (r: LearningRecord) => {
    const base = gitInstall();
    await r.installCourse(base, at(0));
    const req = authoringRequest(base);
    expect(await r.requestAuthoring(req, at(1000))).toEqual({ status: "stored" });
    return { base, req };
  };

  t("authoring: nothing is recorded at first", async (r) => {
    expect(await r.courseAuthoring("bells")).toEqual([]);
  });

  t("authoring: a request on the course's current install is stored, and read back with no drafts", async (r) => {
    const { req } = await requested(r);
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000))]);
  });

  t("authoring: a resent request is a duplicate, and its id with another request is a conflict; the first stands", async (r) => {
    const { req } = await requested(r);
    expect(await r.requestAuthoring(req, at(2000))).toEqual({ status: "duplicate" });
    expect(await r.requestAuthoring({ ...req, text: "Something else." }, at(3000))).toEqual({ status: "conflict" });
    expect(await r.requestAuthoring({ ...req, skillSha256: hex(64, "4") }, at(4000))).toEqual({ status: "conflict" });
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000))]);
  });

  t("authoring: a request whose base is not the course's current install is refused, and stores nothing", async (r) => {
    const old = gitInstall();
    const now = gitInstall({ commit: hex(40, "b") });
    const aion = gitInstall({ course: "aion", title: "Aion" });
    const gone = gitInstall({ course: "gone", title: "Gone" });
    await r.installCourse(old, at(0));
    await r.installCourse(now, at(1000));
    await r.installCourse(aion, at(2000));
    await r.installCourse(gone, at(3000));
    await r.removeInstalledCourse("gone", at(4000));
    for (const [why, req] of [
      ["an earlier install of the course", authoringRequest(old)],
      ["another course's install", authoringRequest(aion, { course: "bells" })],
      ["a removed course's last install", authoringRequest(gone)],
      ["no install at all", authoringRequest(now, { baseInstallId: uuid() })],
    ] as const) expect({ why, ...(await r.requestAuthoring(req, at(5000))) }).toEqual({ why, status: "refused" });
    for (const course of ["bells", "aion", "gone"]) expect(await r.courseAuthoring(course)).toEqual([]);
  });

  t("authoring: a draft is read back under its request with its agent, commit, digest and token counts", async (r) => {
    const { req } = await requested(r);
    const d = readyDraft(req);
    expect(await r.recordDraft(d, at(2000))).toEqual({ status: "stored" });
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000), [recordedDraft(d, at(2000))])]);
  });

  t("authoring: a refused first draft keeps the check's message, and its repair round is stored after it", async (r) => {
    const { req } = await requested(r);
    const first = refusedDraft(req);
    const second = readyDraft(req, { round: 2, inputTokens: null, outputTokens: null });
    expect(await r.recordDraft(first, at(2000))).toEqual({ status: "stored" });
    expect(await r.recordDraft(second, at(3000))).toEqual({ status: "stored" });
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000), [recordedDraft(first, at(2000)), recordedDraft(second, at(3000))])]);
  });

  t("authoring: a failed round is stored with no commit, digest or message, and may name no agent", async (r) => {
    const { req } = await requested(r);
    const d = failedDraft(req);
    expect(await r.recordDraft(d, at(2000))).toEqual({ status: "stored" });
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000), [recordedDraft(d, at(2000))])]);
  });

  t("authoring: a resent draft is a duplicate, and its id with another draft is a conflict; the first stands", async (r) => {
    const { req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    expect(await r.recordDraft(d, at(3000))).toEqual({ status: "duplicate" });
    expect(await r.recordDraft({ ...d, commit: hex(40, "3") }, at(4000))).toEqual({ status: "conflict" });
    expect(await r.recordDraft({ ...d, outputTokens: 1 }, at(5000))).toEqual({ status: "conflict" });
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000), [recordedDraft(d, at(2000))])]);
  });

  t("authoring: a draft out of turn is rejected and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const unrecorded = authoringRequest(base);
    const ready = readyDraft(req);
    await r.recordDraft(ready, at(2000));
    const other = authoringRequest(base);
    await r.requestAuthoring(other, at(2500));
    await r.recordDraft(failedDraft(other), at(2600));
    for (const [why, d] of [
      ["no request has its id", readyDraft(unrecorded)],
      ["the request already has a first round", refusedDraft(req)],
      ["a repair round after a ready first round", readyDraft(req, { round: 2 })],
      ["a repair round after a failed first round", readyDraft(other, { round: 2 })],
    ] as const) expect({ why, ...(await r.recordDraft(d, at(3000))) }).toEqual({ why, status: "rejected" });
    expect((await r.courseAuthoring("bells")).map((q) => q.drafts.map((x) => x.id))).toEqual([[ready.id], [expect.any(String)]]);
  });

  t("authoring: a request has at most two rounds; a third is rejected", async (r) => {
    const { req } = await requested(r);
    await r.recordDraft(refusedDraft(req), at(2000));
    await r.recordDraft(refusedDraft(req, { round: 2 }), at(3000));
    expect(await r.recordDraft(readyDraft(req, { round: 2 }), at(4000))).toEqual({ status: "rejected" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts.map((x) => [x.round, x.status])).toEqual([[1, "refused"], [2, "refused"]]);
  });

  t("authoring: an authored install of a ready draft updates the course, and is listed with its parent and draft, untrusted", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const i = authoredInstall(base, d);
    expect(await r.installCourse(i, at(3000))).toEqual({ status: "updated" });
    expect(await r.installCourse(i, at(4000))).toEqual({ status: "duplicate" });
    expect(await r.installedCourses()).toEqual([current(i, at(3000))]);
  });

  t("authoring: an authored install whose parent is no longer the course's current install is stale, and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const update = gitInstall({ commit: hex(40, "b") });
    await r.installCourse(update, at(3000));
    expect(await r.installCourse(authoredInstall(base, d), at(4000))).toEqual({ status: "stale" });
    await r.removeInstalledCourse("bells", at(5000));
    expect(await r.installCourse(authoredInstall(base, d), at(6000))).toEqual({ status: "stale" });
    expect(await r.installedCourses()).toEqual([]);
  });

  t("authoring: an authored install of a draft that is not an undecided ready draft on its parent is rejected, and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const refused = refusedDraft(req);
    await r.recordDraft(refused, at(2000));
    const ready = readyDraft(req, { round: 2 });
    await r.recordDraft(ready, at(2100));
    const other = authoringRequest(base);
    await r.requestAuthoring(other, at(2200));
    const failed = failedDraft(other);
    await r.recordDraft(failed, at(2300));
    const discarded = authoringRequest(base);
    await r.requestAuthoring(discarded, at(2400));
    const thrown = readyDraft(discarded);
    await r.recordDraft(thrown, at(2500));
    await r.decideDraft(discard(thrown), at(2600));
    const aion = gitInstall({ course: "aion", title: "Aion" });
    await r.installCourse(aion, at(2700));
    for (const [why, i] of [
      ["a refused draft", authoredInstall(base, { ...ready, id: refused.id })],
      ["a failed draft", authoredInstall(base, { ...ready, id: failed.id })],
      ["a discarded draft", authoredInstall(base, thrown)],
      ["no draft at all", authoredInstall(base, { ...ready, id: uuid() })],
      ["a parent that is not the request's base", authoredInstall(aion, ready, { course: "bells", title: "Bells" })],
      ["another course's name", authoredInstall(aion, ready)],
    ] as const) expect({ why, ...(await r.installCourse(i, at(3000))) }).toEqual({ why, status: "rejected" });
    expect(await r.installedCourses()).toEqual([current(aion, at(2700)), current(base, at(0))]);
  });

  t("authoring: an authored install must name its draft's own commit and content digest, or it is rejected and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    for (const [why, o] of [
      ["another commit", { commit: hex(40, "a") }],
      ["another content digest", { contentSha256: hex(64, "b") }],
    ] as const) expect({ why, ...(await r.installCourse(authoredInstall(base, d, o), at(3000))) }).toEqual({ why, status: "rejected" });
    expect(await r.installedCourses()).toEqual([current(base, at(0))]);
  });

  t("authoring: a draft that has become an install cannot be discarded before its accept is recorded; nothing is stored", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const i = authoredInstall(base, d);
    await r.installCourse(i, at(3000));
    expect(await r.decideDraft(discard(d), at(4000))).toEqual({ status: "rejected" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toBeNull();
    const decision = accept(d, i);
    expect(await r.decideDraft(decision, at(5000))).toEqual({ status: "stored" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toEqual(recordedDecision(decision, at(5000)));
  });

  t("authoring: round 2 is refused once round 1 has any decision, and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const refused = refusedDraft(req);
    await r.recordDraft(refused, at(2000));
    const decision = discard(refused);
    await r.decideDraft(decision, at(3000));
    expect(await r.recordDraft(readyDraft(req, { round: 2 }), at(4000))).toEqual({ status: "rejected" });
    expect(await r.recordDraft(failedDraft(req, { round: 2 }), at(4100))).toEqual({ status: "rejected" });
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000), [recordedDraft(refused, at(2000), recordedDecision(decision, at(3000)))])]);
    expect(await r.installedCourses()).toEqual([current(base, at(0))]);
  });

  t("authoring: a draft installed once cannot be installed again under another install id", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const first = authoredInstall(base, d);
    await r.installCourse(first, at(3000));
    expect(await r.installCourse(authoredInstall(first, d, { parentInstallId: first.id }), at(4000))).toEqual({ status: "rejected" });
    expect(await r.installedCourses()).toEqual([current(first, at(3000))]);
  });

  t("authoring: an accepted draft keeps its install and patch, and is read back with its decision", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const i = authoredInstall(base, d);
    await r.installCourse(i, at(3000));
    const decision = accept(d, i);
    expect(await r.decideDraft(decision, at(4000))).toEqual({ status: "stored" });
    expect(await r.courseAuthoring("bells")).toEqual([
      recordedRequest(req, at(1000), [recordedDraft(d, at(2000), recordedDecision(decision, at(4000)))])]);
  });

  t("authoring: a discarded draft is read back with its decision, and the course's current install is unchanged", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const decision = discard(d);
    expect(await r.decideDraft(decision, at(3000))).toEqual({ status: "stored" });
    expect(await r.courseAuthoring("bells")).toEqual([
      recordedRequest(req, at(1000), [recordedDraft(d, at(2000), recordedDecision(decision, at(3000)))])]);
    expect(await r.installedCourses()).toEqual([current(base, at(0))]);
  });

  t("authoring: a resent decision is a duplicate, and its id with another decision is a conflict; the first stands", async (r) => {
    const { req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const decision = discard(d);
    await r.decideDraft(decision, at(3000));
    expect(await r.decideDraft(decision, at(4000))).toEqual({ status: "duplicate" });
    const elsewhere = refusedDraft(authoringRequest(gitInstall()));
    expect(await r.decideDraft({ ...decision, draftId: elsewhere.id }, at(5000))).toEqual({ status: "conflict" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toEqual(recordedDecision(decision, at(3000)));
  });

  t("authoring: a second decision on a draft is refused, whichever came first; the first stands", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const i = authoredInstall(base, d);
    await r.installCourse(i, at(3000));
    const first = accept(d, i);
    await r.decideDraft(first, at(4000));
    expect(await r.decideDraft(discard(d), at(5000))).toEqual({ status: "already-decided" });
    expect(await r.decideDraft(accept(d, i), at(6000))).toEqual({ status: "already-decided" });
    const other = authoringRequest(i);
    await r.requestAuthoring(other, at(7000));
    const thrown = refusedDraft(other);
    await r.recordDraft(thrown, at(8000));
    const discarded = discard(thrown);
    await r.decideDraft(discarded, at(9000));
    expect(await r.decideDraft(discard(thrown), at(10_000))).toEqual({ status: "already-decided" });
    const decisions = (await r.courseAuthoring("bells")).map((q) => q.drafts[0]!.decision);
    expect(decisions).toEqual([recordedDecision(first, at(4000)), recordedDecision(discarded, at(9000))]);
  });

  t("authoring: accepting a draft that is not ready is refused, and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const refused = refusedDraft(req);
    await r.recordDraft(refused, at(2000));
    const other = authoringRequest(base);
    await r.requestAuthoring(other, at(2100));
    const failed = failedDraft(other);
    await r.recordDraft(failed, at(2200));
    for (const d of [refused, failed]) {
      expect({ draft: d.status, ...(await r.decideDraft(accept(d, base), at(3000))) }).toEqual({ draft: d.status, status: "not-ready" });
    }
    expect((await r.courseAuthoring("bells")).flatMap((q) => q.drafts.map((x) => x.decision))).toEqual([null, null]);
  });

  t("authoring: accepting after the course has moved on from the draft's install is refused as stale, and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    const i = authoredInstall(base, d);
    await r.installCourse(i, at(3000));
    await r.installCourse(gitInstall({ commit: hex(40, "b") }), at(4000));
    expect(await r.decideDraft(accept(d, i), at(5000))).toEqual({ status: "stale" });
    await r.removeInstalledCourse("bells", at(6000));
    expect(await r.decideDraft(accept(d, i), at(7000))).toEqual({ status: "stale" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toBeNull();
  });

  t("authoring: a failed draft may be discarded (an extension beyond RFC 9 Figure 5.2, for the 14-day sweep)", async (r) => {
    const { req } = await requested(r);
    const d = failedDraft(req);
    await r.recordDraft(d, at(2000));
    const decision = discard(d);
    expect(await r.decideDraft(decision, at(3000))).toEqual({ status: "stored" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toEqual(recordedDecision(decision, at(3000)));
  });

  t("authoring: a draft whose base is stale can still be discarded", async (r) => {
    const { req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    await r.installCourse(gitInstall({ commit: hex(40, "b") }), at(3000));
    const decision = discard(d);
    expect(await r.decideDraft(decision, at(4000))).toEqual({ status: "stored" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toEqual(recordedDecision(decision, at(4000)));
  });

  t("authoring: an accept naming an install that is not the draft's, or a decision on no draft, is rejected", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    expect(await r.decideDraft(accept(d, base), at(3000))).toEqual({ status: "rejected" });
    expect(await r.decideDraft({ ...accept(d, base), installId: uuid() }, at(3000))).toEqual({ status: "rejected" });
    expect(await r.decideDraft(discard({ ...d, id: uuid() }), at(3000))).toEqual({ status: "rejected" });
    expect((await r.courseAuthoring("bells"))[0]!.drafts[0]!.decision).toBeNull();
  });

  t("authoring: a malformed request, draft or decision is refused and stores nothing", async (r) => {
    const { base, req } = await requested(r);
    const d = readyDraft(req);
    await r.recordDraft(d, at(2000));
    for (const bad of [
      authoringRequest(base, { text: "" }), authoringRequest(base, { text: "x".repeat(20_001) }), authoringRequest(base, { skillSha256: hex(63, "5") }),
      authoringRequest(base, { schoolVersion: "" }), authoringRequest(base, { course: "Not A Name" }),
    ]) await expect(r.requestAuthoring(bad, at(3000)), JSON.stringify(bad)).rejects.toThrow();
    const other = authoringRequest(base);
    await r.requestAuthoring(other, at(3500));
    for (const bad of [
      { ...readyDraft(other), round: 3 }, { ...readyDraft(other), commit: null }, { ...readyDraft(other), checkMessage: "No." },
      { ...refusedDraft(other), checkMessage: null }, { ...refusedDraft(other), checkMessage: "" }, { ...failedDraft(other), commit: hex(40, "7") },
      { ...readyDraft(other), agent: "" }, { ...readyDraft(other), inputTokens: -1 },
    ] as unknown as AuthoringDraft[]) await expect(r.recordDraft(bad, at(4000)), JSON.stringify(bad)).rejects.toThrow();
    for (const bad of [
      { ...discard(d), decision: "accepted" }, { ...accept(d, base), patch: null }, { ...accept(d, base), patch: "" }, { ...discard(d), installId: base.id },
    ] as unknown as AuthoringDecision[]) await expect(r.decideDraft(bad, at(5000)), JSON.stringify(bad)).rejects.toThrow();
    expect(await r.courseAuthoring("bells")).toEqual([recordedRequest(req, at(1000), [recordedDraft(d, at(2000))]), recordedRequest(other, at(3500))]);
  });

  // RFC 9 Table 5.5: "at most 20,000 characters". A character is a code point, as Postgres counts
  // them, so text outside the Basic Multilingual Plane (two UTF-16 units each) counts once.
  t("authoring: a request of exactly 20,000 characters is stored, counted in code points", async (r) => {
    const base = gitInstall();
    await r.installCourse(base, at(0));
    const req = authoringRequest(base, { text: "\u{1F514}".repeat(20_000) });
    expect(await r.requestAuthoring(req, at(1000))).toEqual({ status: "stored" });
    expect((await r.courseAuthoring("bells"))[0]!.text).toBe(req.text);
  });

  t("authoring: each course lists only its own requests, in the record's order, each with its drafts in order", async (r) => {
    const bells = gitInstall();
    const aion = gitInstall({ course: "aion", title: "Aion" });
    await r.installCourse(bells, at(0));
    await r.installCourse(aion, at(100));
    const first = authoringRequest(bells);
    const onAion = authoringRequest(aion);
    const second = authoringRequest(bells, { text: "Make the second quiz harder." });
    await r.requestAuthoring(first, at(1000));
    await r.requestAuthoring(onAion, at(1100));
    await r.requestAuthoring(second, at(1200));
    const d1 = refusedDraft(first);
    const d2 = readyDraft(second);
    const d3 = readyDraft(first, { round: 2 });
    await r.recordDraft(d1, at(2000));
    await r.recordDraft(d2, at(2100));
    await r.recordDraft(d3, at(2200));
    expect(await r.courseAuthoring("bells")).toEqual([
      recordedRequest(first, at(1000), [recordedDraft(d1, at(2000)), recordedDraft(d3, at(2200))]),
      recordedRequest(second, at(1200), [recordedDraft(d2, at(2100))]),
    ]);
    expect(await r.courseAuthoring("aion")).toEqual([recordedRequest(onAion, at(1100))]);
  });
}
