// Building and checking drafts in the course store (RFC 9 §5.4, Listing 5.2, task 5;
// flyingrobots/school#261). Each test makes its own store holding one install of the skill's example
// course, and hands buildDraft what the bridge's `files` line would carry: a fake bridge result, so no
// agent runs. The record, where a test needs one, is a real PGlite record. git is the real git.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { postgresRecord } from "./adapters/postgres.ts";
import { pgliteSql } from "./adapters/pglite.ts";
import { checkCourse } from "./check-course.ts";
import type { LearningRecord } from "./core/ports.ts";
import { contentDigest, installFolder } from "./course-registry.ts";
import { migrate } from "./db/migrate.ts";
import { buildDraft, draftDiff, draftFolder, sweepDrafts, type DraftRequest } from "./drafts.ts";
import { git } from "./testing/git-trees.ts";

setDefaultTimeout(30_000); // PGlite starts a whole Postgres in process.

const root = mkdtempSync(join(tmpdir(), "school-drafts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const EXAMPLE = join(import.meta.dir, "..", ".agents", "skills", "school", "example");
const INSTALL = "11111111-1111-4111-8111-111111111111";
const INSTALLED_AT = "2026-11-26T10:00:00.000Z";
const COURSE = "counting-in-binary";

let stores = 0;
let drafts = 0;
/** A new course store holding one install of the example course, as RFC 7 installs it: only course.json, lessons/ and reference/. */
function newStore(): string {
  const store = join(root, `store-${++stores}`);
  for (const d of ["staging", "courses", "drafts"]) mkdirSync(join(store, d), { recursive: true });
  const folder = installFolder(store, INSTALL);
  for (const p of ["course.json", "lessons", "reference"]) cpSync(join(EXAMPLE, p), join(folder, p), { recursive: true });
  return store;
}
const newDraftId = () => `22222222-2222-4222-8222-${String(++drafts).padStart(12, "0")}`;

/** Every file under `dir`, relative and sorted; folders left out. */
function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true }) as string[]).filter((p) => lstatSync(join(dir, p)).isFile()).map((p) => relative(dir, join(dir, p))).sort();
}
/** Every entry under `dir`, folders included, relative and sorted. */
function entries(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true }) as string[]).sort();
}

const b64 = (s: string | Uint8Array) => Buffer.from(s).toString("base64");
type Wire = { path: string; base64: string };
/** The example course's files as the bridge's `files` line carries them, with `change` applied: a string replaces or adds a file, null removes it. */
function returned(change: Record<string, string | Uint8Array | null> = {}): Wire[] {
  const out = new Map<string, Wire>();
  for (const p of files(EXAMPLE)) if (p === "course.json" || p.startsWith("lessons/") || p.startsWith("reference/") || p === "OBJECTIVES.md") out.set(p, { path: p, base64: b64(readFileSync(join(EXAMPLE, p))) });
  for (const [p, v] of Object.entries(change)) {
    if (v === null) out.delete(p);
    else out.set(p, { path: p, base64: b64(v) });
  }
  return [...out.values()];
}
const RETITLED = readFileSync(join(EXAMPLE, "course.json"), "utf8").replace('"Counting in Binary"', '"Counting in Binary, revised"');

function request(store: string, o: Partial<DraftRequest> = {}): DraftRequest {
  return {
    store, draftId: newDraftId(), base: { id: INSTALL, course: COURSE, at: INSTALLED_AT },
    provenance: { requestId: "7d2f3c1e-0000-4000-8000-000000000000", text: "Retitle the course.\n\nKeep every lesson as it is.", agent: "claude", skillSha256: "ab".repeat(32) },
    files: returned({ "course.json": RETITLED }), at: "2026-11-27T09:00:00.000Z", ...o,
  };
}
const repoOf = (store: string, id: string) => join(draftFolder(store, id), "repo.git");
const inRepo = (store: string, id: string, args: string[]) => git(["--git-dir", repoOf(store, id), ...args]);

describe("buildDraft: a good draft", () => {
  test("DRAFT-1: a good draft is built and checked ready, and its course/ holds exactly the course files it returned", async () => {
    const store = newStore();
    const r = request(store);
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    expect(got.draft).toMatchObject({ status: "ready", draftId: r.draftId, checkMessage: null });
    const course = join(draftFolder(store, r.draftId), "course");
    expect(readdirSync(draftFolder(store, r.draftId)).sort()).toEqual(["course", "repo.git"]);
    // What School installs of what came back (RFC 7 §6): OBJECTIVES.md is in the commit, not in course/.
    expect(files(course)).toEqual(files(installFolder(store, INSTALL)));
    expect(readFileSync(join(course, "course.json"), "utf8")).toBe(RETITLED);
    expect(checkCourse(course)).toMatchObject({ ok: true, title: "Counting in Binary, revised" });
  });

  test("DRAFT-2: the draft's content digest is RFC 7 §7's digest of its course/ folder", async () => {
    const store = newStore();
    const r = request(store);
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    expect(contentDigest(join(draftFolder(store, r.draftId), "course"))).toEqual({ ok: true, digest: got.draft.contentSha256 });
  });

  test("DRAFT-3: the same install always gives the same base commit, whatever the draft", async () => {
    const a = await buildDraft(request(newStore()));
    const b = await buildDraft(request(newStore(), { files: returned({ "reference/notes.md": "Notes\n" }), at: "2026-11-28T12:00:00.000Z" }));
    if (!a.ok || !b.ok) throw new Error("a draft was refused");
    expect(a.draft.baseCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(b.draft.baseCommit).toBe(a.draft.baseCommit);
  });

  test("DRAFT-4: the base commit holds exactly the install's files, by a fixed author at the install's time", async () => {
    const store = newStore();
    const r = request(store);
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    const listed = inRepo(store, r.draftId, ["ls-tree", "-r", "--name-only", got.draft.baseCommit]).trim().split("\n");
    expect(listed).toEqual(files(installFolder(store, INSTALL)));
    // RFC 9 Table 5.4: "made by School with a fixed author and the install's time".
    expect(inRepo(store, r.draftId, ["log", "-1", "--format=%an <%ae> %at|%cn <%ce> %ct|%P", got.draft.baseCommit]).trim())
      .toBe(`School <school@localhost> ${Date.parse(INSTALLED_AT) / 1000}|School <school@localhost> ${Date.parse(INSTALLED_AT) / 1000}|`);
  });

  test("DRAFT-5: the draft commit's parent is the base, its tree is every file returned, and its trailers name the request, agent and skill", async () => {
    const store = newStore();
    const r = request(store);
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    const tree = inRepo(store, r.draftId, ["ls-tree", "-r", "--name-only", got.draft.commit]).trim().split("\n");
    expect(tree).toEqual(returned().map((f) => f.path).sort());
    expect(inRepo(store, r.draftId, ["log", "-1", "--format=%P", got.draft.commit]).trim()).toBe(got.draft.baseCommit);
    // RFC 9 Listing 5.3.
    expect(inRepo(store, r.draftId, ["log", "-1", "--format=%s%n%(trailers:only,unfold)", got.draft.commit]).trim().split("\n")).toEqual([
      "Retitle the course.",
      "School-Authoring-Request: 7d2f3c1e-0000-4000-8000-000000000000",
      "School-Agent: claude",
      `School-Skill: sha256:${"ab".repeat(32)}`,
    ]);
  });
});

describe("buildDraft: a draft the check refuses", () => {
  test("DRAFT-6: a draft School can't play is built as refused, with the check's message, and kept for review", async () => {
    const store = newStore();
    const r = request(store, { files: returned({ "lessons/0001-places-worth-twice.json": "{" }) });
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    expect(got.draft.status).toBe("refused");
    expect(got.draft.checkMessage).toContain("0001-places-worth-twice.json");
    expect(got.draft.checkMessage).not.toContain(store); // named relative to the course, never by its place in the store
    expect(readdirSync(draftFolder(store, r.draftId)).sort()).toEqual(["course", "repo.git"]);
  });
});

describe("buildDraft: hostile files are refused with their reason", () => {
  const LFS = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "0".repeat(64) + "\nsize 12\n";
  test.each([
    ["a path that climbs out of the course", returned({ "../escape.json": "{}" }), "files", "unsafe-name", "../escape.json"],
    ["an absolute path", returned({ "/etc/passwd": "x" }), "files", "unsafe-name", "/etc/passwd"],
    ["a .git folder inside lessons/", returned({ "lessons/.git/config": "x" }), "files", "unsafe-name", "lessons/.git/config"],
    ["a newline in a name", returned({ "lessons/a\nM 100644 inline run.sh": "x" }), "files", "unsafe-name", "lessons/a\nM 100644 inline run.sh"],
    ["a file School does not take", returned({ "run.sh": "#!/bin/sh\n" }), "files", "not-course-file", "run.sh"],
    ["one path twice", [...returned(), { path: "course.json", base64: b64("{}") }], "files", "case-collision", "course.json"],
    ["content that is not base64", [...returned(), { path: "reference/x.md", base64: "not base64!" }], "files", "malformed", "reference/x.md"],
    ["a list that is not a list", "course", "files", "malformed", null],
    ["a file with a field besides path and base64", [{ path: "course.json", base64: b64("{}"), mode: "120000" }], "files", "malformed", null],
    ["two names a case-insensitive filesystem takes as one", returned({ "lessons/A.json": "{}", "lessons/a.json": "{}" }), "extract", "case-collision", expect.any(String)],
    ["a Git LFS pointer", returned({ "reference/big.bin": LFS }), "extract", "lfs-pointer", "reference/big.bin"],
  ] as const)("DRAFT-7: %s is refused, and no draft folder is left", async (_, list, stage, reason, path) => {
    const store = newStore();
    const r = request(store, { files: list });
    const got = await buildDraft(r);
    expect(got).toEqual({ ok: false, refusal: { stage, reason, path, message: expect.any(String) } });
    expect(entries(join(store, "drafts"))).toEqual([]);
  });

  test("DRAFT-8: a file over RFC 7's size limit is refused before anything is written", async () => {
    const store = newStore();
    // RFC 7 Table 6.2: 8 MiB in one installed file.
    const got = await buildDraft(request(store, { files: returned({ "reference/big.md": "x".repeat(8 * 1024 * 1024 + 1) }) }));
    expect(got).toEqual({ ok: false, refusal: { stage: "files", reason: "file-too-large", path: "reference/big.md", message: expect.any(String) } });
    expect(entries(join(store, "drafts"))).toEqual([]);
  });

  test("DRAFT-9: a base whose install folder is missing is refused, and no draft folder is left", async () => {
    const store = newStore();
    rmSync(installFolder(store, INSTALL), { recursive: true, force: true });
    const got = await buildDraft(request(store));
    expect(got).toEqual({ ok: false, refusal: { stage: "base", reason: "unavailable", path: null, message: expect.any(String) } });
    expect(entries(join(store, "drafts"))).toEqual([]);
  });
});

describe("buildDraft: the live course is untouched", () => {
  let db: PGlite;
  let record: LearningRecord;
  beforeAll(async () => {
    db = new PGlite();
    await migrate(db);
    await db.exec("SET ROLE school_app");
    record = postgresRecord(pgliteSql(db));
  });
  afterAll(async () => {
    await db.close();
  });

  test("DRAFT-10: building a good draft and refusing a hostile one change neither courses/ nor the record's installs", async () => {
    const store = newStore();
    const folder = installFolder(store, INSTALL);
    const digest = contentDigest(folder);
    if (!digest.ok) throw new Error(digest.message);
    expect(await record.installCourse({
      id: INSTALL, course: COURSE, source: "git", url: "https://example.com/counting-in-binary.git", bundleSha256: null,
      commit: "c".repeat(40), contentSha256: digest.digest, title: "Counting in Binary", format: 1,
    }, INSTALLED_AT)).toEqual({ status: "installed" });
    const before = { courses: entries(join(store, "courses")), digest: contentDigest(folder), installs: await record.installedCourses() };

    const good = await buildDraft(request(store));
    const hostile = await buildDraft(request(store, { files: returned({ "../escape.json": "{}" }) }));
    expect([good.ok, hostile.ok]).toEqual([true, false]);

    expect({ courses: entries(join(store, "courses")), digest: contentDigest(folder), installs: await record.installedCourses() }).toEqual(before);
  });
});

describe("draftDiff: the change by file", () => {
  test("DRAFT-11: the diff between the base and the draft lists each changed file once, added, modified or deleted, with its patch", async () => {
    const store = newStore();
    const r = request(store, { files: returned({ "course.json": RETITLED, "lessons/0002-adding-with-carries.json": null, "reference/notes.md": "Notes\n", "OBJECTIVES.md": null }) });
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    const diff = await draftDiff(store, r.draftId);
    expect(diff.map((f) => [f.path, f.change])).toEqual([
      ["course.json", "modified"], ["lessons/0002-adding-with-carries.json", "deleted"], ["reference/notes.md", "added"],
    ]);
    expect(diff[0]?.patch).toContain('-  "title": "Counting in Binary",');
    expect(diff[0]?.patch).toContain('+  "title": "Counting in Binary, revised",');
    expect(diff[1]?.patch).toContain('-  "id": "adding-with-carries",');
    expect(diff[2]?.patch).toContain("+Notes");
  });

  test("DRAFT-12: a draft that returned the course unchanged has an empty diff", async () => {
    const store = newStore();
    const r = request(store, { files: returned({ "OBJECTIVES.md": null }) });
    const got = await buildDraft(r);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got.refusal)}`);
    expect(got.draft.commit).not.toBe(got.draft.baseCommit); // a commit of its own, with the request's message
    expect(await draftDiff(store, r.draftId)).toEqual([]);
  });
});

describe("buildDraft: the store", () => {
  test("DRAFT-14: a store with no drafts/ builds nothing and makes nothing: drafts/ is openStore's to make", async () => {
    const store = newStore();
    rmSync(join(store, "drafts"), { recursive: true, force: true });
    await expect(buildDraft(request(store))).rejects.toThrow("drafts/");
    expect(readdirSync(store).sort()).toEqual(["courses", "staging"]);
  });
});

describe("sweepDrafts", () => {
  test("DRAFT-13: the sweep keeps the drafts it is given and deletes every other entry of drafts/, removing a symlink without following it", () => {
    const store = newStore();
    const kept = newDraftId();
    const gone = newDraftId();
    for (const id of [kept, gone]) {
      mkdirSync(join(draftFolder(store, id), "course"), { recursive: true });
      writeFileSync(join(draftFolder(store, id), "course", "course.json"), "{}");
    }
    const outside = join(root, `outside-${stores}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "mine");
    symlinkSync(outside, join(store, "drafts", "link"));
    writeFileSync(join(store, "drafts", "stray"), "x");

    sweepDrafts(store, new Set([kept]));

    expect(readdirSync(join(store, "drafts"))).toEqual([kept]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("mine");
    // Nothing outside drafts/ is swept.
    expect(files(installFolder(store, INSTALL))).toEqual(files(EXAMPLE).filter((p) => p === "course.json" || p.startsWith("lessons/") || p.startsWith("reference/")));
  });
});
