// The start sweep of drafts/ (RFC 9 Table 5.4, "Sweeping"; flyingrobots/school#261): School, when it
// starts, keeps each drafts/ folder whose draft the record holds undecided and deletes the rest. The
// record decides, never anything kept in the store or in memory (RFC 9 C1). The record here is a real
// PGlite record on disk, written before School starts and then opened by School itself.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPglite, pgliteSql } from "./adapters/pglite.ts";
import { postgresRecord } from "./adapters/postgres.ts";
import { contentDigest, installFolder } from "./course-registry.ts";
import { buildDraft, draftFolder, type BuiltDraft } from "./drafts.ts";
import { migratedRecord, startSchool, timeout, type Started } from "./testing/processes.ts";

setDefaultTimeout(timeout(1) + 30_000);

const root = mkdtempSync(join(tmpdir(), "school-drafts-restart-"));
const store = join(root, "store");
const dir = join(root, "record");
const EXAMPLE = join(import.meta.dir, "..", ".agents", "skills", "school", "example");
const INSTALL = "11111111-1111-4111-8111-111111111111";
const COURSE = "counting-in-binary";
const AT = "2026-11-26T10:00:00.000Z";
const UNDECIDED = "33333333-3333-4333-8333-000000000001";
const DISCARDED = "33333333-3333-4333-8333-000000000002";
const UNRECORDED = "33333333-3333-4333-8333-000000000003";
let school: Started | null = null;

const b64 = (p: string) => readFileSync(join(EXAMPLE, p)).toString("base64");
const FILES = ["course.json", "lessons/0001-places-worth-twice.json", "lessons/0002-adding-with-carries.json", "reference/glossary.html"];

/** A draft of the install built in the store by the real buildDraft, for request `requestId`. */
async function built(draftId: string, requestId: string): Promise<BuiltDraft> {
  const got = await buildDraft({
    store, draftId, base: { id: INSTALL, course: COURSE, at: AT },
    provenance: { requestId, text: "Keep the course as it is.", agent: "claude", skillSha256: "ab".repeat(32) },
    files: FILES.map((path) => ({ path, base64: b64(path) })), at: AT,
  });
  if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
  return got.draft;
}

beforeAll(async () => {
  for (const d of ["staging", "courses", "drafts"]) mkdirSync(join(store, d), { recursive: true });
  for (const p of ["course.json", "lessons", "reference"]) cpSync(join(EXAMPLE, p), join(installFolder(store, INSTALL), p), { recursive: true });
  const digest = contentDigest(installFolder(store, INSTALL));
  if (!digest.ok) throw new Error(digest.message);

  cpSync(await migratedRecord(), dir, { recursive: true });
  const db = await openPglite(dir);
  try {
    await db.exec("SET ROLE school_app");
    const record = postgresRecord(pgliteSql(db));
    const ok = (got: { status: string }, want: string) => { if (got.status !== want) throw new Error(`the record answered ${got.status}, not ${want}`); };
    ok(await record.installCourse({
      id: INSTALL, course: COURSE, source: "git", url: "https://example.com/counting-in-binary.git", bundleSha256: null,
      commit: "c".repeat(40), contentSha256: digest.digest, title: "Counting in Binary", format: 1,
    }, AT), "installed");
    for (const [draftId, requestId] of [[UNDECIDED, "44444444-4444-4444-8444-000000000001"], [DISCARDED, "44444444-4444-4444-8444-000000000002"]] as const) {
      ok(await record.requestAuthoring({ id: requestId, course: COURSE, baseInstallId: INSTALL, text: "Keep the course as it is.", skillSha256: "ab".repeat(32), schoolVersion: "test" }, AT), "stored");
      const d = await built(draftId, requestId);
      ok(await record.recordDraft({ id: draftId, requestId, round: 1, status: "ready", agent: "claude", commit: d.commit, contentSha256: d.contentSha256, checkMessage: null, inputTokens: null, outputTokens: null }, AT), "stored");
    }
    ok(await record.decideDraft({ id: "55555555-5555-4555-8555-000000000001", draftId: DISCARDED, decision: "discarded", installId: null, patch: null }, AT), "stored");
  } finally {
    await db.close();
  }
  // A draft folder no row names: a crash between building a draft and recording it.
  mkdirSync(join(draftFolder(store, UNRECORDED), "course"), { recursive: true });
  writeFileSync(join(draftFolder(store, UNRECORDED), "course", "course.json"), "{}");
  expect(readdirSync(join(store, "drafts")).sort()).toEqual([UNDECIDED, DISCARDED, UNRECORDED].sort());

  mkdirSync(join(root, "course", "lessons"), { recursive: true });
  const env: Record<string, string | undefined> = {
    ...process.env, SCHOOL_COURSES: `c=${join(root, "course")}`, SCHOOL_STATE: join(root, "state"), SCHOOL_DATABASE_URL: `pglite:${dir}`,
    SCHOOL_WEB: join(root, "no-web"), SCHOOL_COURSE_STORE: store, HOST: "127.0.0.1",
  };
  delete env.SCHOOL_BRIDGE_URL;
  delete env.SCHOOL_BRIDGE_TOKEN;
  school = await startSchool(env);
});

afterAll(async () => {
  if (school !== null) {
    school.proc.kill();
    await school.proc.exited;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("School's start sweeps drafts/ by the record", () => {
  test("DRAFT-RESTART-1: a restart keeps the undecided draft and sweeps the decided one and the one no row names", () => {
    expect(readdirSync(join(store, "drafts"))).toEqual([UNDECIDED]);
    expect(readdirSync(draftFolder(store, UNDECIDED)).sort()).toEqual(["course", "repo.git"]);
  });

  test("DRAFT-RESTART-2: the install a draft was based on is still served after the sweep", async () => {
    const listed = (await (await fetch(`${school!.url}/api/courses`)).json()) as { name: string; lessons: number | null; lessonsError?: string }[];
    const entry = listed.find((c) => c.name === COURSE);
    // Served, not listed as unavailable: both of the example course's lessons, and no error.
    expect({ lessons: entry?.lessons, lessonsError: entry?.lessonsError }).toEqual({ lessons: 2, lessonsError: undefined });
  });
});
