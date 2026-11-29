// A course's learning path (RFC 14 §5.2, flyingrobots/school#448): a course that opts in with
// `"learningPath": { "version": 1 }` in course.json is a graph of concepts, each a `section` that
// declares the concepts it `needs`. This module checks that graph once the lessons have loaded, for
// `school check` and for the server alike, and says what it holds: its concepts in the author's order,
// the quizzes each owns, and the findings that warn without refusing. It reads only the loaded library.
import { BlockError, quizIds, type Block, type Library } from "./blocks.ts";

/** The features a policy `path/v1` weight can name (RFC 14 Table 5.8). */
export const PATH_FEATURES = ["inProgress", "locality", "authorOrder", "unlocks", "reach"] as const;
export type PathFeature = (typeof PATH_FEATURES)[number];

/** The most concepts an opted-in course may have (RFC 14 Table 5.3). */
export const MAX_CONCEPTS = 1000;
/** The most `needs` entries an opted-in course may have, counted over all its concepts. */
export const MAX_NEEDS = 10000;

/** What course.json declares under `learningPath`. */
export type LearningPathDecl = { version: 1; weights: Partial<Record<PathFeature, number>> };

/** A concept: a section that declares `needs`, with the quizzes written inside it (the ones it owns). */
export type Concept = { id: string; title: string; file: string; needs: string[]; quizzes: string[] };

/** A finding that does not refuse the course: rules 8 and 9 warn, rule 10 notes (RFC 14 Table 5.2). */
export type PathFinding = { severity: "warning" | "note"; rule: 8 | 9 | 10; file: string; id: string; message: string };

/** An opted-in course's path: its declaration, its concepts in the author's order, and what the check found. */
export type LearningPath = { version: 1; weights: Partial<Record<PathFeature, number>>; concepts: Concept[]; findings: PathFinding[] };

/** A refusal of the course's path, naming the file it is in: a lesson's file name, `course.json`, or null when it spans the course. */
export class PathError extends BlockError {
  constructor(readonly file: string | null, message: string) {
    super(message);
  }
}

type Section = Extract<Block, { type: "section" }>;
const isConcept = (b: Block | undefined): b is Section & { needs: string[] } => b?.type === "section" && b.needs !== undefined;
const childrenOf = (b: Block): Block[] => (b.type === "page" || b.type === "section" ? b.children : []);

/**
 * Checks the learning path of a loaded course against RFC 14 Table 5.2 and Table 5.3. Returns null for a
 * course that does not opt in (`decl` null) and declares no `needs`, and the path otherwise. Throws a
 * PathError when School would refuse the course under rules 1 to 7, for the first problem found. They are checked
 * in the order 6, 7, 1, 2, 3, 5, 4: the opt-in, then the limits before anything walks the graph, then the graph.
 */
export function checkLearningPath(library: Library, decl: LearningPathDecl | null): LearningPath | null {
  const { pages, files, writtenIn, byId } = library;
  const fileOfPage = new Map(pages.map((p, i) => [p.id, files[i] ?? p.id]));
  /** The file a block is written in, found by climbing to its page. */
  const fileOf = (id: string): string => {
    let at = id;
    for (let up = writtenIn.get(at); up !== undefined; up = writtenIn.get(at)) at = up;
    return fileOfPage.get(at) ?? at;
  };
  function refuse(file: string | null, message: string): never {
    throw new PathError(file, file === null || file === "course.json" ? message : `${file} > ${message}`);
  }

  // The concepts in the author's order: lesson file order, then position in the tree as written.
  const concepts: (Section & { needs: string[] })[] = [];
  const walk = (b: Block): void => {
    if (isConcept(b)) concepts.push(b);
    for (const c of childrenOf(b)) if (writtenIn.get(c.id) === b.id) walk(c);
  };
  for (const p of pages) walk(p);

  // Rule 6: each half of the opt-in without the other.
  if (decl === null) {
    const first = concepts[0];
    if (first === undefined) return null;
    refuse(fileOf(first.id), `${first.id}: section "${first.id}" declares "needs", which makes it a concept, but course.json does not opt into the learning path; add "learningPath": { "version": 1 } to course.json`);
  }
  if (concepts.length === 0) refuse("course.json", `"learningPath" is declared, but no section declares "needs", so the course has no concept; give each concept a "needs" list ([] for none)`);

  // Rule 7: the limits, before anything walks the graph.
  // Each refusal names the first concept past the limit, in the author's order.
  const past = concepts[MAX_CONCEPTS];
  if (past !== undefined) {
    refuse(fileOf(past.id), `${past.id}: the course has ${concepts.length} concepts, more than the ${MAX_CONCEPTS} an opted-in course may have; concept "${past.id}" is the first past the limit`);
  }
  const needCount = concepts.reduce((n, c) => n + c.needs.length, 0);
  if (needCount > MAX_NEEDS) {
    let running = 0;
    // The total is past the limit, so some concept's needs take the running count past it.
    const over = concepts.find((c) => (running += c.needs.length) > MAX_NEEDS);
    if (over !== undefined) refuse(fileOf(over.id), `${over.id}: the course's concepts declare ${needCount} needs, more than the ${MAX_NEEDS} an opted-in course may have; concept "${over.id}"'s needs pass the limit`);
  }

  // Rule 1: a concept sits directly in a lesson's page, wherever it is written or placed by ref. First, no
  // container but a lesson's own page holds one: not a section, and not a page nested in a lesson.
  const roots = new Set<Block>(pages);
  for (const container of byId.values()) {
    if ((container.type !== "page" && container.type !== "section") || roots.has(container)) continue;
    for (const c of container.children) {
      if (isConcept(c)) refuse(fileOf(container.id), `${c.id}: concept "${c.id}" must be directly inside a lesson's page, not inside "${container.id}"`);
    }
  }
  // Then no concept reaches another through what it holds, as when a lesson's page is placed in a concept by ref.
  const reached = new Set<Block>();
  const within = (b: Block, outer: string): void => {
    if (reached.has(b)) return;
    reached.add(b);
    for (const c of childrenOf(b)) {
      if (isConcept(c)) refuse(fileOf(outer), `${c.id}: concept "${c.id}" must be directly inside a lesson's page, not inside concept "${outer}"`);
      within(c, outer);
    }
  };
  for (const c of concepts) within(c, c.id);

  // Rule 2: every need names a concept.
  for (const c of concepts) {
    for (const need of c.needs) {
      const target = byId.get(need);
      if (target === undefined) refuse(fileOf(c.id), `${c.id}: concept "${c.id}" needs "${need}", which is not a block in this course`);
      if (!isConcept(target)) refuse(fileOf(c.id), `${c.id}: concept "${c.id}" needs "${need}", which is not a concept: a need names a section that declares "needs"`);
    }
  }

  // Rule 3: no cycle. Depth-first in the author's order, with the path kept so the refusal names the cycle.
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): void => {
    if (done.has(id)) return;
    const at = path.indexOf(id);
    if (at !== -1) refuse(fileOf(id), `${id}: needs cycle: ${[...path.slice(at), id].join(" > ")}`);
    path.push(id);
    const c = byId.get(id);
    if (isConcept(c)) for (const need of c.needs) visit(need);
    path.pop();
    done.add(id);
  };
  for (const c of concepts) visit(c.id);

  // Rule 5: every quiz is written inside exactly one concept, its owner. Concepts do not nest (rule 1), so the
  // nearest concept above a quiz, as written, is its only one.
  const owner = new Map<string, string>();
  for (const b of byId.values()) {
    if (b.type !== "quiz") continue;
    let up = writtenIn.get(b.id);
    while (up !== undefined && !isConcept(byId.get(up))) up = writtenIn.get(up);
    if (up === undefined) refuse(fileOf(b.id), `${b.id}: quiz "${b.id}" must be written inside a concept, so the path knows which concept it counts towards; show it elsewhere with ref`);
    owner.set(b.id, up);
  }
  // Every quiz has an owner now; a missing one is a bug here, not a problem with the course.
  const ownerOf = (q: string): string => {
    const o = owner.get(q);
    if (o === undefined) throw new Error(`learning path: quiz "${q}" has no owner`);
    return o;
  };
  const owned = new Map<string, string[]>(concepts.map((c) => [c.id, []]));
  const ownedBy = (id: string): string[] => owned.get(id) ?? [];
  // Quizzes in document order, so each concept lists its own in the order they are written.
  const inOrder = (b: Block, into: string[] = []): string[] => {
    if (b.type === "quiz") into.push(b.id);
    for (const c of childrenOf(b)) if (writtenIn.get(c.id) === b.id) inOrder(c, into);
    return into;
  };
  for (const p of pages) for (const q of inOrder(p)) owned.get(ownerOf(q))?.push(q);

  // Rule 4: every concept has a quiz of its own, or it could never be met.
  for (const c of concepts) {
    if (ownedBy(c.id).length === 0) refuse(fileOf(c.id), `${c.id}: concept "${c.id}" has no quiz of its own, so it could never be met; write a quiz inside it (one shown by ref belongs to its own concept)`);
  }

  // Each concept's ancestors: every concept it needs, directly or through others. The graph is acyclic now.
  const ancestors = new Map<string, Set<string>>();
  const ancestorsOf = (id: string): Set<string> => {
    const known = ancestors.get(id);
    if (known !== undefined) return known;
    const all = new Set<string>();
    const c = byId.get(id);
    if (isConcept(c)) for (const need of c.needs) {
      all.add(need);
      for (const a of ancestorsOf(need)) all.add(a);
    }
    ancestors.set(id, all);
    return all;
  };

  const findings: PathFinding[] = [];
  for (const c of concepts) {
    const file = fileOf(c.id);
    // Rule 8: a quiz shown here whose owner this concept does not need.
    for (const q of quizIds(c)) {
      const o = ownerOf(q);
      if (o !== c.id && !ancestorsOf(c.id).has(o)) {
        findings.push({ severity: "warning", rule: 8, file, id: c.id, message: `concept "${c.id}" shows quiz "${q}", which concept "${o}" owns, but does not need "${o}"` });
      }
    }
    // Rule 9: a need that another of its needs already implies. The graph is acyclic, so a need is never its own
    // ancestor: it is redundant exactly when it is an ancestor of the needs taken together, and only then is the
    // need that implies it looked for.
    const implied = new Set<string>();
    for (const need of c.needs) for (const a of ancestorsOf(need)) implied.add(a);
    for (const need of c.needs) {
      if (!implied.has(need)) continue;
      const via = c.needs.find((other) => other !== need && ancestorsOf(other).has(need));
      if (via !== undefined) findings.push({ severity: "warning", rule: 9, file, id: c.id, message: `concept "${c.id}" needs "${need}", which its need "${via}" already needs` });
    }
  }
  // Rule 10: a section on a page that is not a concept is seen only in the lesson view. Noted once, at the first
  // page it is on, however many pages show it.
  const noted = new Set<string>();
  for (const p of pages) {
    for (const s of childrenOf(p)) {
      if (s.type === "section" && !isConcept(s) && !noted.has(s.id)) {
        noted.add(s.id);
        findings.push({ severity: "note", rule: 10, file: fileOf(p.id), id: s.id,
          message: `section "${s.id}" is not a concept, so a learner on the path will not see it; make it part of a concept, or ref its blocks from one` });
      }
    }
  }

  return {
    version: decl.version, weights: decl.weights,
    concepts: concepts.map((c) => ({ id: c.id, title: c.title, file: fileOf(c.id), needs: c.needs, quizzes: ownedBy(c.id) })),
    findings,
  };
}
