// Drafts in the course store (RFC 9 §5.4, Listing 5.2, task 5; flyingrobots/school#261).
//
// A draft is a changed copy of an installed course, built from the files an authoring agent returned
// through the bridge, and kept apart from the live course in a third folder of RFC 7's store:
//
//   <store>/drafts/<draft id>/
//     repo.git/   a bare repository: refs/heads/base and refs/heads/draft
//     course/     the draft as RFC 7's extractor wrote it, for review
//
// `buildDraft` takes the bridge's `files` list as received (`[{ "path", "base64" }]`) and, in order:
//
// 1. Checks the list before anything is written (stage `files`): its shape and base64; every path a
//    relative path of names `extractCommit` accepts (no `.`, `..`, empty name, `.git` prefix in any
//    case, `\` or control character, well-formed Unicode), under `course.json`, `lessons/`,
//    `reference/`, `OBJECTIVES.md` or `RESOURCES.md` (RFC 9 Table 5.2, layer 4), each named once and
//    never both a file and a folder; and RFC 7 Table 6.2's limits over every file, not only the ones
//    School installs. A path that passes holds no newline or quote git could read as a command.
// 2. Reads the base, the course's current install in `courses/<install id>/`, which must be a real
//    folder of regular files (stage `base`).
// 3. Makes `drafts/<draft id>/repo.git` (SHA-1, no template) and writes two commits with one
//    `git fast-import`, under the hardened runner (git-run.ts). The base commit holds the install's
//    files, by `School <school@localhost>` at the install's time, with a message naming the install,
//    so the same install always gives the same base commit. The draft commit's parent is the base and
//    its tree is exactly the returned files, so a file the agent removed is removed; its message is
//    RFC 9 Listing 5.3's: the request's first line, the request quoted as JSON, and the trailers
//    `School-Authoring-Request`, `School-Agent` and `School-Skill`, at the draft's time.
// 4. Runs RFC 7's extractor (`extractCommit`, server/extract-tree.ts) on the draft commit into
//    `course/` (stage `extract`), so every refusal RFC 7 tests applies again: case collisions, LFS
//    pointers, the limits on what School installs.
// 5. Runs `checkCourse` on `course/` and takes its content digest (RFC 7 §7). A draft the check
//    refuses is still built and kept, as `refused` with the check's message, for the author to see.
//
// A refusal at stage `files`, `base` or `extract`, or any failure, deletes the draft's folder, so a
// refusal leaves nothing behind. Nothing outside `drafts/<draft id>/` is written: not `courses/`,
// not `staging/`, and not the record, which the caller writes (`school.record_draft`).
//
// `draftDiff` answers the change between the two commits by file. `sweepDrafts` and
// `undecidedDrafts` are the start sweep: School keeps the folders of drafts the record holds
// undecided and deletes every other entry of `drafts/` (RFC 9 Table 5.4).
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { z } from "zod";
import { checkCourse } from "./check-course.ts";
import type { LearningRecord } from "./core/ports.ts";
import { contentDigest, installFolder } from "./course-registry.ts";
import { DEFAULT_LIMITS, extractCommit, unsafeName, type Limits } from "./extract-tree.ts";
import { GitRunError, runGit, type GitSpec } from "./git-run.ts";

/** The install a draft is based on: the course's current install, as the record lists it. */
export type DraftBase = { id: string; course: string; at: string };
/** Who asked for the draft and what wrote it, carried in the draft commit's message and trailers. */
export type DraftProvenance = { requestId: string; text: string; agent: string; skillSha256: string };
export type DraftRequest = {
  /** The course store, `SCHOOL_COURSE_STORE`, at its real path. */
  store: string;
  /** The draft's id, a lowercase UUID: it names the draft's folder and its row in the record. */
  draftId: string;
  base: DraftBase;
  provenance: DraftProvenance;
  /** The bridge's `files` line's list as received: `[{ "path", "base64" }]`. Hostile until checked. */
  files: unknown;
  /** When the draft was made, ISO 8601: the draft commit's time. */
  at: string;
  /** RFC 7 Table 6.2's limits, for tests to lower; `DEFAULT_LIMITS` otherwise. */
  limits?: Partial<Limits>;
  /** The git executable; `git` from PATH by default. */
  git?: string;
};
/** Where a draft was refused: the returned files, the base install, or RFC 7's extractor. */
export type DraftStage = "base" | "files" | "extract";
/** Why a draft was not built: its stage, a stable reason, the path it concerns (or null), and a sentence for a person. */
export type DraftRefusal = { stage: DraftStage; reason: string; path: string | null; message: string };
/** A built draft: `ready` when `checkCourse` passes, `refused` with its message when not. Both are kept in the store. */
export type BuiltDraft = {
  status: "ready" | "refused";
  draftId: string;
  baseCommit: string;
  commit: string;
  /** RFC 7 §7's content digest of the draft's `course/`. */
  contentSha256: string;
  checkMessage: string | null;
};
export type DraftOutcome = { ok: true; draft: BuiltDraft } | { ok: false; refusal: DraftRefusal };
/** One file the draft changed, with its patch as `git diff` prints it. */
export type FileChange = { path: string; change: "added" | "modified" | "deleted"; patch: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/**
 * Padded standard base64, as the bridge writes it (bridge/author.ts checks its input by the same
 * rule). A loop, not a regular expression: a repeated group over a file of megabytes fails in the
 * regular expression engine, and a good file would be refused.
 */
function isBase64(s: string): boolean {
  if (s.length % 4 !== 0) return false;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  for (let i = 0; i < s.length - pad; i++) {
    const c = s.charCodeAt(i);
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47)) return false;
  }
  return true;
}
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const AUTHOR = "School <school@localhost>";
const Wire = z.array(z.object({ path: z.string(), base64: z.string() }).strict());

/** The folder that holds one draft in the course store (RFC 9 Listing 5.2). */
export function draftFolder(store: string, draftId: string): string {
  return join(store, "drafts", draftId);
}

class Refused extends Error {
  constructor(readonly refusal: DraftRefusal) {
    super(refusal.message);
  }
}
const refuse = (stage: DraftStage, reason: string, path: string | null, message: string): never => {
  throw new Refused({ stage, reason, path, message });
};
const quoted = (path: string) => JSON.stringify(path);

/** Whether the bridge may return `path` (RFC 9 Table 5.2, layer 4): what School installs, and the two notes the skill writes. */
const courseFile = (path: string) =>
  path === "course.json" || path === "OBJECTIVES.md" || path === "RESOURCES.md" || path.startsWith("lessons/") || path.startsWith("reference/");

type File = { path: string; bytes: Uint8Array };

/** Step 1: the returned list, checked whole before anything is written. */
function returnedFiles(list: unknown, limits: Limits): File[] {
  const parsed = Wire.safeParse(list);
  if (!parsed.success) return refuse("files", "malformed", null, "the bridge's files are not a list of { \"path\", \"base64\" }");
  const out: File[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const { path, base64 } of parsed.data) {
    if (path === "" || path.startsWith("/")) refuse("files", "unsafe-name", path, `${quoted(path)} is not a path inside the course`);
    if (!path.isWellFormed()) refuse("files", "unsafe-name", path, `${quoted(path)} is not well-formed Unicode`);
    for (const name of path.split("/")) {
      const why = unsafeName(name);
      if (why) refuse("files", "unsafe-name", path, `${quoted(path)} holds ${why}`);
    }
    if (!courseFile(path)) refuse("files", "not-course-file", path, `${quoted(path)} is not a course file; a draft holds only course.json, lessons/, reference/, OBJECTIVES.md and RESOURCES.md`);
    if (Buffer.byteLength(path) > limits.pathBytes) refuse("files", "path-too-long", path, `${quoted(path)} is longer than ${limits.pathBytes} bytes`);
    if (path.split("/").length - 1 > limits.depth) refuse("files", "too-deep", path, `${quoted(path)} is more than ${limits.depth} folders deep`);
    if (seen.has(path)) refuse("files", "case-collision", path, `${quoted(path)} is returned twice`);
    seen.add(path);
    if (!isBase64(base64)) refuse("files", "malformed", path, `${quoted(path)} is not given as base64`);
    if (out.length + 1 > limits.files) refuse("files", "too-many-files", path, `the draft holds more than ${limits.files} files`);
    const bytes = new Uint8Array(Buffer.from(base64, "base64"));
    if (bytes.length > limits.fileBytes) refuse("files", "file-too-large", path, `${quoted(path)} is ${bytes.length} bytes, more than ${limits.fileBytes}`);
    total += bytes.length;
    if (total > limits.totalBytes) refuse("files", "total-too-large", path, `the draft's files come to more than ${limits.totalBytes} bytes`);
    out.push({ path, bytes });
  }
  for (const { path } of out) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (seen.has(folder)) refuse("files", "unsafe-name", folder, `${quoted(folder)} is returned both as a file and as a folder`);
    }
  }
  return out;
}

/** Step 2: the base install's files, read without following a link. */
function baseFiles(store: string, base: DraftBase): File[] {
  const folder = installFolder(store, base.id);
  const unavailable = () => refuse("base", "unavailable", null, `the install ${base.id} of ${quoted(base.course)} has no folder in the course store, so no draft can be built on it`);
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return unavailable();
  const out: File[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const path = prefix === "" ? name : `${prefix}/${name}`;
      const s = lstatSync(join(dir, name));
      if (s.isDirectory()) walk(join(dir, name), path);
      else if (s.isFile()) out.push({ path, bytes: new Uint8Array(readFileSync(join(dir, name))) });
      else refuse("base", "unavailable", path, `the install ${base.id}'s ${quoted(path)} is not a regular file`);
    }
  };
  walk(folder, "");
  return out;
}

const encode = (s: string) => new TextEncoder().encode(s);
const byPath = (a: File, b: File) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));
/** fast-import's raw date: seconds since the epoch, in UTC. */
function rawDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`${quoted(iso)} is not a time`);
  return `${Math.floor(ms / 1000)} +0000`;
}

/** One commit of fast-import's stream; every path is quoted, and step 1 refused any newline, backslash or control character. */
function commitCommand(ref: string, when: string, message: string, parent: string | null, files: File[]): Uint8Array[] {
  const msg = encode(message);
  const out: Uint8Array[] = [encode(`commit ${ref}\nauthor ${AUTHOR} ${when}\ncommitter ${AUTHOR} ${when}\ndata ${msg.length}\n`), msg, encode("\n")];
  if (parent !== null) out.push(encode(`from ${parent}\ndeleteall\n`));
  for (const f of [...files].sort(byPath)) {
    out.push(encode(`M 100644 inline "${f.path.replaceAll('"', '\\"')}"\ndata ${f.bytes.length}\n`), f.bytes, encode("\n"));
  }
  return out;
}

/** RFC 9 Listing 5.3: the request's first line, the request quoted, and the provenance as trailers. */
function draftMessage(p: DraftProvenance): string {
  const first = p.text.split("\n").map((l) => l.replace(CONTROL, " ").trim()).find((l) => l !== "") ?? "Draft from School";
  const subject = [...first].length > 72 ? `${[...first].slice(0, 71).join("")}…` : first;
  const agent = p.agent.replace(CONTROL, " ").trim() || "unknown";
  return `${subject}\n\nRequested in School: ${JSON.stringify(p.text)}\n\nSchool-Authoring-Request: ${p.requestId}\nSchool-Agent: ${agent}\nSchool-Skill: sha256:${p.skillSha256}\n`;
}

/** Runs one git command for a draft; a runner failure is an Error, never a refusal: School wrote the input. */
async function git(spec: GitSpec, args: string[], input?: Uint8Array, maxStdout = 1024): Promise<string> {
  try {
    const r = await runGit(spec, args, { input, maxStdout });
    if (r.code !== 0) throw new Error(`git ${args[0]} exited ${r.code}: ${r.stderr}`);
    return new TextDecoder().decode(r.stdout);
  } catch (e) {
    if (e instanceof GitRunError) throw new Error(`git ${args[0]} failed: ${e.message}`);
    throw e;
  }
}

/** Builds and checks one draft in `<store>/drafts/<draft id>/`, or says why it will not. See the header for each step. */
export async function buildDraft(r: DraftRequest): Promise<DraftOutcome> {
  if (!UUID.test(r.draftId)) throw new Error(`${quoted(r.draftId)} is not a draft id`);
  if (!UUID.test(r.provenance.requestId)) throw new Error(`${quoted(r.provenance.requestId)} is not a request id`);
  if (!SHA256.test(r.provenance.skillSha256)) throw new Error(`${quoted(r.provenance.skillSha256)} is not a skill digest`);
  const limits: Limits = { ...DEFAULT_LIMITS, ...r.limits };
  const baseWhen = rawDate(r.base.at);
  const draftWhen = rawDate(r.at);
  const drafts = join(r.store, "drafts");
  const folder = draftFolder(r.store, r.draftId);
  let created = false;
  try {
    const files = returnedFiles(r.files, limits);
    const base = baseFiles(r.store, r.base);

    mkdirSync(drafts, { recursive: true });
    if (!lstatSync(drafts).isDirectory()) throw new Error("the course store's drafts/ is not a folder; School builds no draft through it");
    mkdirSync(folder);
    created = true;
    const repo = join(folder, "repo.git");
    const spec: GitSpec = { bin: r.git ?? "git", home: folder, cwd: folder, ceiling: drafts, ms: limits.gitMs };
    await git(spec, ["init", "--bare", "--quiet", "--template=", "--object-format=sha1", repo]);
    const stream = new Uint8Array(Buffer.concat([
      ...commitCommand("refs/heads/base", baseWhen, `Install ${r.base.id} of ${r.base.course}\n`, null, base),
      ...commitCommand("refs/heads/draft", draftWhen, draftMessage(r.provenance), "refs/heads/base", files),
      encode("done\n"),
    ]));
    const inRepo: GitSpec = { ...spec, repository: repo };
    await git(inRepo, ["fast-import", "--quiet", "--date-format=raw", "--done"], stream);
    const [baseCommit = "", commit = ""] = (await git(inRepo, ["rev-parse", "refs/heads/base", "refs/heads/draft"])).trim().split("\n");

    const course = join(folder, "course");
    const plain = (message: string) => message.replaceAll(course + sep, "").replaceAll(folder + sep, "").replaceAll(course, ".").replaceAll(folder, ".");
    const extracted = await extractCommit({ repository: repo, commit, into: course, limits, ...(r.git ? { git: r.git } : {}) });
    if (!extracted.ok) refuse("extract", extracted.refusal.reason, extracted.refusal.path, plain(extracted.refusal.message));
    const check = checkCourse(course);
    const digest = contentDigest(course);
    if (!digest.ok) throw new Error(`the extracted draft has no content digest: ${digest.message}`);
    created = false; // kept from here: the draft is built
    return {
      ok: true,
      draft: {
        status: check.ok ? "ready" : "refused", draftId: r.draftId, baseCommit, commit, contentSha256: digest.digest,
        checkMessage: check.ok ? null : plain(`${check.file === null ? "" : `${check.file}: `}${check.message}`),
      },
    };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, refusal: e.refusal };
    throw e;
  } finally {
    if (created) rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * The change from a draft's base commit to its draft commit, one entry per file in path order:
 * added, modified or deleted (renames are shown as a deletion and an addition), each with its patch.
 */
export async function draftDiff(store: string, draftId: string, gitBin = "git"): Promise<FileChange[]> {
  if (!UUID.test(draftId)) throw new Error(`${quoted(draftId)} is not a draft id`);
  const folder = draftFolder(store, draftId);
  const repo = join(folder, "repo.git");
  if (!lstatSync(repo, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`draft ${draftId} has no repository in the course store`);
  const spec: GitSpec = { bin: gitBin, home: folder, cwd: folder, ceiling: join(store, "drafts"), ms: DEFAULT_LIMITS.gitMs, repository: repo };
  const listed = await git(spec, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", "refs/heads/base", "refs/heads/draft"], undefined, 1 << 24);
  const fields = listed.split("\0");
  const out: FileChange[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i] ?? "";
    const path = fields[i + 1] ?? "";
    const change = status === "A" ? "added" : status === "D" ? "deleted" : "modified";
    const patch = await git(spec, ["diff-tree", "-r", "-p", "--no-renames", "--no-color", "refs/heads/base", "refs/heads/draft", "--", path], undefined,
      3 * DEFAULT_LIMITS.fileBytes + 65_536);
    out.push({ path, change, patch });
  }
  return out;
}

/**
 * Deletes every entry of `<store>/drafts/` that is not the folder of a draft in `keep`, as School does
 * at start (RFC 9 Table 5.4): a decided draft, or one a crash left between building it and recording
 * it. A symlink is removed, never followed; a `drafts/` that is not a real folder is not swept.
 * Nothing else in the store is touched.
 */
export function sweepDrafts(store: string, keep: ReadonlySet<string>): void {
  const drafts = join(store, "drafts");
  if (!lstatSync(drafts, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(drafts)) {
    const entry = join(drafts, name);
    const s = lstatSync(entry, { throwIfNoEntry: false });
    if (s === undefined) continue;
    if (s.isDirectory() && keep.has(name)) continue;
    if (s.isDirectory()) rmSync(entry, { recursive: true, force: true });
    else unlinkSync(entry);
  }
}

/**
 * The drafts the record holds with no decision, under the names currently installed: the folders
 * the start sweep keeps. A request is only ever made on a current install, so a draft under a name no
 * longer installed can never be accepted (its base is not current); its folder is swept, and its
 * record row stays.
 */
export async function undecidedDrafts(record: Pick<LearningRecord, "installedCourses" | "courseAuthoring">): Promise<Set<string>> {
  const keep = new Set<string>();
  for (const installed of await record.installedCourses()) {
    for (const request of await record.courseAuthoring(installed.course)) {
      for (const d of request.drafts) if (d.decision === null) keep.add(d.id);
    }
  }
  return keep;
}
