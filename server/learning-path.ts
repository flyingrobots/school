// A course's learning path (RFC 14 §5.2, flyingrobots/school#448): a course that opts in with
// `"learningPath": { "version": 1 }` in course.json is a graph of concepts, each a `section` that
// declares the concepts it `needs`. This module checks that graph once the lessons have loaded and
// says what it holds. Not implemented yet: see the red commit's tests.
import type { Library } from "./blocks.ts";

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

/** Checks the learning path of a loaded course. Throws BlockError when School would refuse it; null when it does not opt in. */
export function checkLearningPath(_library: Library, _decl: LearningPathDecl | null): LearningPath | null {
  throw new Error("not implemented");
}
