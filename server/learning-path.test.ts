// The learning path's course format (RFC 14 §5.2 and §5.5, flyingrobots/school#448): `learningPath` in
// course.json, `needs` on a section, and the rules `school check` and the server hold an opted-in course
// to. docs/topics/course-format/test-plan.md lists these cases by ID (PATHFMT-n).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastValidLoader, loadLibrary } from "./blocks.ts";
import { checkCourse } from "./check-course.ts";
import { checkLearningPath, MAX_CONCEPTS, MAX_NEEDS } from "./learning-path.ts";

const EXAMPLE = join(import.meta.dir, "..", ".agents", "skills", "school", "example");
const root = mkdtempSync(join(tmpdir(), "school-learning-path-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const quiz = (id: string) => ({ type: "quiz", id, q: "Which?", why: "Because.",
  choices: [{ id: "c0", text: "Choice 0", correct: true }, { id: "c1", text: "Choice 1", correct: false }] });
const prose = (id: string) => ({ type: "prose", id, html: "<p>Words.</p>" });
const page = (id: string, children: unknown[]) => ({ type: "page", id, title: `Lesson ${id}`, subtitle: "", children });
/** A concept: a section with `needs`, holding a quiz of its own named `<id>-q` unless `children` says otherwise. */
const concept = (id: string, needs: string[], children: unknown[] = [prose(`${id}-p`), quiz(`${id}-q`)]) =>
  ({ type: "section", id, title: `Concept ${id}`, needs, children });
const section = (id: string, children: unknown[]) => ({ type: "section", id, title: `Section ${id}`, children });

const OPTED = JSON.stringify({ title: "Paths", format: 1, learningPath: { version: 1 } });

let n = 0;
/** A course folder: `course` is course.json's text (none when undefined), `lessons` file name to JSON value. */
function course(o: { course?: string; lessons?: Record<string, unknown> }) {
  const dir = join(root, `c${++n}`);
  mkdirSync(join(dir, "lessons"), { recursive: true });
  if (o.course !== undefined) writeFileSync(join(dir, "course.json"), o.course);
  for (const [file, v] of Object.entries(o.lessons ?? {})) writeFileSync(join(dir, "lessons", file), JSON.stringify(v));
  return dir;
}

/** The diamond of RFC 14 Table 7.2: B and C need A, D needs B and C. */
const DIAMOND = {
  "0001-a.json": page("one", [concept("a", []), concept("b", ["a"])]),
  "0002-b.json": page("two", [concept("c", ["a"]), concept("d", ["b", "c"])]),
};

function refused(dir: string) {
  const r = checkCourse(dir);
  if (r.ok) throw new Error(`expected a refusal, got ${JSON.stringify(r)}`);
  return r;
}

describe("a course that does not opt in", () => {
  test("PATHFMT-1: is checked exactly as before, with no path in the result", () => {
    const r = checkCourse(EXAMPLE);
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty("path");
  });
});

describe("an opted-in course", () => {
  test("PATHFMT-2: a diamond passes, listing its concepts in the author's order with their needs and the quizzes they own", () => {
    const r = checkCourse(course({ course: OPTED, lessons: DIAMOND }));
    expect(r.ok).toBe(true);
    expect(r.ok && r.path).toEqual({
      version: 1, weights: {},
      concepts: [
        { id: "a", title: "Concept a", file: "0001-a.json", needs: [], quizzes: ["a-q"] },
        { id: "b", title: "Concept b", file: "0001-a.json", needs: ["a"], quizzes: ["b-q"] },
        { id: "c", title: "Concept c", file: "0002-b.json", needs: ["a"], quizzes: ["c-q"] },
        { id: "d", title: "Concept d", file: "0002-b.json", needs: ["b", "c"], quizzes: ["d-q"] },
      ],
      findings: [],
    });
  });

  test("PATHFMT-3: a quiz in a plain section inside a concept is owned by the concept", () => {
    const r = checkCourse(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", [], [section("inner", [quiz("deep")])])]) } }));
    expect(r.ok && r.path?.concepts).toEqual([{ id: "a", title: "Concept a", file: "0001.json", needs: [], quizzes: ["deep"] }]);
  });

  test("PATHFMT-4: declared weights are carried as written", () => {
    const decl = JSON.stringify({ title: "Paths", learningPath: { version: 1, weights: { reach: 5, authorOrder: 0, locality: 10 } } });
    const r = checkCourse(course({ course: decl, lessons: DIAMOND }));
    expect(r.ok && r.path?.weights).toEqual({ reach: 5, authorOrder: 0, locality: 10 });
  });
});

describe("course.json's learningPath", () => {
  const bad: [string, unknown][] = [
    ["a weight above 10", { version: 1, weights: { reach: 11 } }],
    ["a negative weight", { version: 1, weights: { reach: -1 } }],
    ["a weight that is not a whole number", { version: 1, weights: { reach: 2.5 } }],
    ["a weight that is a string", { version: 1, weights: { reach: "3" } }],
    ["an unknown feature", { version: 1, weights: { breadth: 3 } }],
    ["an unknown version", { version: 2 }],
    ["no version", {}],
    ["an unknown key", { version: 1, policy: "path/v1" }],
    ["not an object", true],
  ];
  test.each(bad)("PATHFMT-5: %s is refused, naming course.json and learningPath", (_, learningPath) => {
    const r = refused(course({ course: JSON.stringify({ title: "Paths", learningPath }), lessons: DIAMOND }));
    expect(r.file).toBe("course.json");
    expect(r.message).toContain('"learningPath');
  });
});

describe("needs on a block", () => {
  test.each([
    ["not an array", "a"],
    ["holding a number", [1]],
    ["holding an empty id", [""]],
    ["naming a concept twice", ["a", "a"]],
  ])("PATHFMT-6: needs %s is refused, naming the file and the section", (_, needs) => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", []), { ...concept("b", []), needs }]) } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain("b");
    expect(r.message).toContain('"needs"');
  });

  test("PATHFMT-7: needs on a block that is not a section is refused", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": { ...page("p", [concept("a", [])]), needs: [] } } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain("only a section");
  });
});

describe("the rules that refuse (RFC 14 Table 5.2)", () => {
  test("PATHFMT-8 (rule 1): a concept written inside a section is refused, naming its file and id", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", []), section("s", [concept("b", ["a"])])]) } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain("b");
    expect(r.message).toContain("directly inside a lesson's page");
  });

  test("PATHFMT-9 (rule 1): a concept placed inside another concept by ref is refused", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", []), concept("b", [], [quiz("b-q"), { ref: "a" }])]) } }));
    expect(r.message).toContain("a");
    expect(r.message).toContain("directly inside a lesson's page");
  });

  test.each([
    ["an unknown id", ["nowhere"], "nowhere"],
    ["a section that is not a concept", ["plain"], "plain"],
    ["a quiz", ["a-q"], "a-q"],
  ])("PATHFMT-10 (rule 2): a need naming %s is refused, naming the concept and the need", (_, needs, need) => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", []), section("plain", [prose("x")]), concept("b", needs)]) } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain(`"${need}"`);
    expect(r.message).toContain("b");
  });

  test("PATHFMT-11 (rule 3): a concept that needs itself is refused", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", ["a"])]) } }));
    expect(r.message).toContain("needs cycle: a > a");
  });

  test("PATHFMT-12 (rule 3): a cycle through three concepts is refused, naming the cycle", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", ["c"]), concept("b", ["a"]), concept("c", ["b"])]) } }));
    expect(r.message).toContain("needs cycle: a > c > b > a");
  });

  test("PATHFMT-13 (rule 4): a concept with no quiz of its own is refused, even when it shows another's by ref", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", []), concept("b", ["a"], [prose("b-p"), { ref: "a-q" }])]) } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain("b");
    expect(r.message).toContain("no quiz of its own");
  });

  test.each([
    ["directly on the page", page("p", [concept("a", []), quiz("loose")])],
    ["in a section that is not a concept", page("p", [concept("a", []), section("s", [quiz("loose")])])],
  ])("PATHFMT-14 (rule 5): a quiz written %s is refused, naming it", (_, lesson) => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": lesson } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain("loose");
    expect(r.message).toContain("inside a concept");
  });

  test("PATHFMT-15 (rule 6): needs in a course that does not opt in is refused, naming the first section with needs", () => {
    const r = refused(course({ course: JSON.stringify({ title: "Plain" }), lessons: DIAMOND }));
    expect(r.file).toBe("0001-a.json");
    expect(r.message).toContain('"a"');
    expect(r.message).toContain("learningPath");
  });

  test("PATHFMT-15 (rule 6): needs in a course with no course.json is refused too", () => {
    const r = refused(course({ lessons: DIAMOND }));
    expect(r.message).toContain("learningPath");
  });

  test("PATHFMT-16 (rule 6): learningPath with no concept is refused, naming course.json", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", [section("s", [quiz("q")])]) } }));
    expect(r.file).toBe("course.json");
    expect(r.message).toContain("no concept");
  });
});

describe("the limits (rule 7, RFC 14 Table 5.3)", () => {
  test("PATHFMT-17: the limits are 1,000 concepts and 10,000 needs", () => {
    expect(MAX_CONCEPTS).toBe(1000);
    expect(MAX_NEEDS).toBe(10000);
  });

  const chain = (count: number) => Array.from({ length: count }, (_, i) => concept(`k${i}`, i === 0 ? [] : [`k${i - 1}`]));
  test("PATHFMT-18: a course of exactly 1,000 concepts passes, and one more is refused naming the limit", () => {
    expect(checkCourse(course({ course: OPTED, lessons: { "0001.json": page("p", chain(MAX_CONCEPTS)) } })).ok).toBe(true);
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", chain(MAX_CONCEPTS + 1)) } }));
    expect(r.message).toContain("1001 concepts");
    expect(r.message).toContain("1000");
  });

  /** `count` needs among 150 concepts, each concept needing every earlier one until the count is reached. */
  function dense(count: number) {
    const needs: string[][] = Array.from({ length: 150 }, () => []);
    let left = count;
    for (let i = 1; i < 150 && left > 0; i++) for (let j = 0; j < i && left > 0; j++, left--) needs[i]!.push(`k${j}`);
    return page("p", needs.map((ns, i) => concept(`k${i}`, ns)));
  }
  test("PATHFMT-19: a course of exactly 10,000 needs passes, and one more is refused naming the limit", () => {
    expect(checkCourse(course({ course: OPTED, lessons: { "0001.json": dense(MAX_NEEDS) } })).ok).toBe(true);
    const r = refused(course({ course: OPTED, lessons: { "0001.json": dense(MAX_NEEDS + 1) } }));
    expect(r.message).toContain("10001 needs");
    expect(r.message).toContain("10000");
  });
});

describe("the rules that warn or note", () => {
  test("PATHFMT-20 (rule 8): a concept that shows, by ref, a quiz whose owner it does not need is warned about, and passes", () => {
    const r = checkCourse(course({ course: OPTED, lessons: { "0001.json": page("p", [concept("a", []), concept("b", [], [quiz("b-q"), { ref: "a-q" }])]) } }));
    expect(r.ok && r.path?.findings).toEqual([{ severity: "warning", rule: 8, file: "0001.json", id: "b",
      message: 'concept "b" shows quiz "a-q", which concept "a" owns, but does not need "a"' }]);
  });

  test("PATHFMT-21 (rule 8): no warning when the owner is needed directly or through another need", () => {
    const lessons = { "0001.json": page("p", [concept("a", []), concept("b", ["a"]), concept("c", ["b"], [quiz("c-q"), { ref: "a-q" }])]) };
    const r = checkCourse(course({ course: OPTED, lessons }));
    expect(r.ok && r.path?.findings).toEqual([]);
  });

  test("PATHFMT-22 (rule 9): a need another need already implies is warned about, naming both", () => {
    const lessons = { "0001.json": page("p", [concept("a", []), concept("b", ["a"]), concept("c", ["a", "b"])]) };
    const r = checkCourse(course({ course: OPTED, lessons }));
    expect(r.ok && r.path?.findings).toEqual([{ severity: "warning", rule: 9, file: "0001.json", id: "c",
      message: 'concept "c" needs "a", which its need "b" already needs' }]);
  });

  test("PATHFMT-23 (rule 10): a section with no needs directly on a page is noted, and passes", () => {
    const lessons = { "0001.json": page("p", [section("intro", [prose("hello")]), concept("a", [])]) };
    const r = checkCourse(course({ course: OPTED, lessons }));
    expect(r.ok && r.path?.findings).toEqual([{ severity: "note", rule: 10, file: "0001.json", id: "intro",
      message: 'section "intro" is not a concept, so a learner on the path will not see it; make it part of a concept, or ref its blocks from one' }]);
  });
});

describe("the server's loader", () => {
  test("PATHFMT-24: a lesson set whose path is refused falls back to the last valid set and returns the refusal", () => {
    const dir = course({ course: OPTED, lessons: DIAMOND });
    const load = lastValidLoader();
    const validate = (lib: Parameters<typeof checkLearningPath>[0]) => void checkLearningPath(lib, { version: 1, weights: {} });
    const first = load(join(dir, "lessons"), validate);
    expect(first.error).toBeNull();
    writeFileSync(join(dir, "lessons", "0003-c.json"), JSON.stringify(page("three", [concept("e", ["nowhere"])])));
    const second = load(join(dir, "lessons"), validate);
    expect(second.error?.message).toContain('"nowhere"');
    expect(second.library).toBe(first.library);
  });

  test("PATHFMT-25: the loader keeps the file each page came from and where each block is written", () => {
    const dir = course({ course: OPTED, lessons: DIAMOND });
    const lib = loadLibrary(join(dir, "lessons"));
    expect(lib.files).toEqual(["0001-a.json", "0002-b.json"]);
    expect(lib.writtenIn.get("a-q")).toBe("a");
    expect(lib.writtenIn.get("a")).toBe("one");
    expect(lib.writtenIn.has("one")).toBe(false);
  });
});

describe("review fixes (Baker Street F-1, F-2, F-7)", () => {
  // F-1: rule 1 holds whatever container a concept reaches, written or placed by ref.
  const nested = (id: string, children: unknown[]) => ({ type: "page", id, title: `Page ${id}`, subtitle: "", children });
  test.each([
    ["a concept inside a page nested in a concept", { "0001.json": page("p", [concept("a", [], [quiz("a-q"), nested("inner", [concept("b", [])])])]) }, "b"],
    ["another lesson's page, holding a concept, placed in a concept by ref", { "0001.json": page("p", [concept("a", [], [quiz("a-q"), { ref: "p2" }])]), "0002.json": page("p2", [concept("b", [])]) }, "b"],
    ["a concept inside a page nested in a page", { "0001.json": page("p", [concept("a", []), nested("inner", [concept("b", [])])]) }, "b"],
    ["a concept inside a page nested in a plain section", { "0001.json": page("p", [concept("a", []), section("s", [nested("inner", [concept("b", [])])])]) }, "b"],
  ])("PATHFMT-29 (rule 1): %s is refused", (_, lessons, id) => {
    const r = refused(course({ course: OPTED, lessons }));
    expect(r.message).toContain(`concept "${id}"`);
    expect(r.message).toContain("directly inside a lesson's page");
  });

  // F-2: the limits name the first concept past them, and its file.
  const chain = (count: number) => Array.from({ length: count }, (_, i) => concept(`k${i}`, i === 0 ? [] : [`k${i - 1}`]));
  test("PATHFMT-30 (rule 7): a refusal for too many concepts names the first one past the limit and its file", () => {
    const r = refused(course({ course: OPTED, lessons: { "0001.json": page("p", chain(MAX_CONCEPTS + 1)) } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain(`concept "k${MAX_CONCEPTS}"`);
  });

  test("PATHFMT-31 (rule 7): a refusal for too many needs names the concept whose needs pass the limit and its file", () => {
    // 150 concepts, each needing every earlier one: the needs reach 10,000 within concept k141 (141 * 142 / 2 = 10,011).
    const lesson = page("p", Array.from({ length: 150 }, (_, i) => concept(`k${i}`, Array.from({ length: i }, (_, j) => `k${j}`))));
    const r = refused(course({ course: OPTED, lessons: { "0001.json": lesson } }));
    expect(r.file).toBe("0001.json");
    expect(r.message).toContain('concept "k141"');
  });

  // F-7: one note per section, however many places it is shown.
  test("PATHFMT-32 (rule 10): a plain section shown on two pages is noted once", () => {
    const lessons = { "0001.json": page("p", [section("intro", [prose("hello")]), concept("a", [])]), "0002.json": page("p2", [{ ref: "intro" }, concept("b", ["a"])]) };
    const r = checkCourse(course({ course: OPTED, lessons }));
    expect(r.ok && r.path?.findings.map((f) => [f.rule, f.id])).toEqual([[10, "intro"]]);
  });
});

describe("review fixes, round 2 (Baker Street F-14, F-7)", () => {
  // F-14: a block written in a page and placed again in that same page by ref is one block, met once.
  test("PATHFMT-37: a concept also placed on its own page by ref is listed once, with its quizzes once", () => {
    const lessons = { "0001.json": page("p", [concept("a", [], [quiz("a-q"), { ref: "a-q" }]), { ref: "a" }, concept("b", ["a"])]) };
    const r = checkCourse(course({ course: OPTED, lessons }));
    expect(r.ok && r.path?.concepts.map((c) => [c.id, c.quizzes])).toEqual([["a", ["a-q"]], ["b", ["b-q"]]]);
  });

  test("PATHFMT-38: a course of exactly 1,000 concepts, one also placed again by ref, passes", () => {
    const chain = Array.from({ length: MAX_CONCEPTS }, (_, i) => concept(`k${i}`, i === 0 ? [] : [`k${i - 1}`]));
    const r = checkCourse(course({ course: OPTED, lessons: { "0001.json": page("p", [...chain, { ref: "k0" }]) } }));
    expect(r.ok && r.path?.concepts).toHaveLength(MAX_CONCEPTS);
  });

  // F-7: a note names the file the section is written in, not the page that places it.
  test("PATHFMT-39: a note on a section placed by ref on an earlier page names the file it is written in", () => {
    const lessons = { "0001.json": page("p", [{ ref: "intro" }, concept("a", [])]), "0002.json": page("p2", [section("intro", [prose("hello")]), concept("b", ["a"])]) };
    const r = checkCourse(course({ course: OPTED, lessons }));
    expect(r.ok && r.path?.findings.map((f) => [f.rule, f.id, f.file])).toEqual([[10, "intro", "0002.json"]]);
  });
});
