// Drafts in the course store (RFC 9 §5.4, Listing 5.2, task 5; flyingrobots/school#261).
// Not implemented yet: this commit holds the module's names and types so its tests compile and fail
// on behaviour (the red commit).
import type { LearningRecord } from "./core/ports.ts";
import type { Limits } from "./extract-tree.ts";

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
export type DraftStage = "base" | "files" | "extract";
export type DraftRefusal = { stage: DraftStage; reason: string; path: string | null; message: string };
export type BuiltDraft = {
  status: "ready" | "refused";
  draftId: string;
  baseCommit: string;
  commit: string;
  contentSha256: string;
  checkMessage: string | null;
};
export type DraftOutcome = { ok: true; draft: BuiltDraft } | { ok: false; refusal: DraftRefusal };
export type FileChange = { path: string; change: "added" | "modified" | "deleted"; patch: string };

export function draftFolder(_store: string, _draftId: string): string {
  throw new Error("not implemented");
}

export async function buildDraft(_r: DraftRequest): Promise<DraftOutcome> {
  throw new Error("not implemented");
}

export async function draftDiff(_store: string, _draftId: string, _git?: string): Promise<FileChange[]> {
  throw new Error("not implemented");
}

export function sweepDrafts(_store: string, _keep: ReadonlySet<string>): void {
  throw new Error("not implemented");
}

export async function undecidedDrafts(_record: Pick<LearningRecord, "installedCourses" | "courseAuthoring">): Promise<Set<string>> {
  throw new Error("not implemented");
}
