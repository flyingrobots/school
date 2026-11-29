---
title: "RFC 14: Learning Path"
author: "Claude (Opus 5.5), agent-written at the maintainer's request. Not yet reviewed by a human."
created: 2026-11-28
updated: 2026-11-29
version: 0.3.1
status: "Partly decided, on flyingrobots/school#433. The maintainer named the idea, Learning Path, on 2026-11-28, and on the same day decided Q1 (it replaces RFC 2 step 3), Q2 (explicit opt-in) and Q3 (ranking, with weights that School, the operator, the course and the learner can set). Q4 to Q10 remain open. v0.2.0 answered three external reviews of v0.1.0 (Appendix A); v0.3.0 records the decisions, adds weighted ranking (§5.5), and removes the wait for M5's study under ADR 10. Builds on flyingrobots/school at commit 6763d1c. v0.3.1 corrects three factual slips found while writing task 0's test plan (flyingrobots/school#447): a quiz id in Listing 5.5, Table 5.11's claim about started work, and §5.5's closing summary. It also records three decisions made on 2026-11-29 by the maintainer's delegate on flyingrobots/school#450 (§11)."
---

# RFC 14: Learning Path

> **How to read this.** **Built** means it exists at commit `6763d1c`, with the file that shows it. **Proposed** means this RFC asks for it. **Decided** means the maintainer has chosen it; the RFC records the choice. **Open** means it still needs the maintainer's decision; §10 lists those. It builds on [RFC 2](0002-lessons-written-for-each-learner.md) (concepts, prerequisites, decision notes), [RFC 5](0005-mastery-that-fades.md) (mastery and its four states), [RFC 12](0012-adapting-to-the-learner.md) (ideas, levels and variants) and [RFC 13](0013-homeroom.md) (job 10, a course written one lesson at a time). How School works today is in the [architecture reference](../topics/architecture/README.md), the [course format](../topics/course-format/README.md), the [mastery reference](../topics/mastery/README.md) and the [due-review reference](../topics/due-review/README.md); this RFC describes only what would change.

## Executive summary

A course today is a fixed list of lessons, and every learner walks it in the same order. School measures each quiz per learner, but the order ignores that measure. A learner who already holds lesson 2 still reads it, and a learner who wants only what lesson 5 teaches still reads lessons 1 to 4. This RFC makes a course a graph and each learner's way through it a **learning path**. The author marks sections of their lessons as **concepts** and says which concepts each one needs. The learner may choose a **goal**: the whole course, or one concept. School then plans each study session from the concepts the learner is ready for that lead to the goal. It serves them as authored blocks with the same ids, so the record, mastery and due review read the session unchanged.

The architecture in one line: **the curriculum is the graph, the lesson is a view, the path is a derivation, the session is an encounter, and the record is the evidence.** The author writes knowledge and its dependencies. The learner produces evidence. The record keeps what happened, mastery derives state from it, a pure **scheduler** turns state into a plan, and School presents the plan as a page.

| Change | Status | Why |
| --- | --- | --- |
| A course opts in with `"learningPath": { "version": 1 }` in `course.json`; inside it, a `section` that declares `needs` is a **concept** | Decided (Q2) | A local key should not change a whole course's rules by surprise (§5.2) |
| A concept is **met** once every one of its ideas has been settled at least once; learning events never take that back | Proposed | Having learned something and still remembering it are different facts (§5.3) |
| Retention stays RFC 5's: a met concept's faded or missed quizzes come back through due review, which already exists | Built, reused | Remediation is work to do, not progress to undo (§5.3) |
| The learner may set a **goal**: the whole course, or one concept, which limits new study to that concept and its unmet prerequisites | Proposed | "Reach c in 3 lessons, not 5" needs a destination (§5.4) |
| The **scheduler** is a pure function from the course graph, concept states, goal, time and policy version to an ordered **plan** | Proposed | A small core that can be tested alone, and a plan that can be stored as evidence (§5.5) |
| Ranking is a weighted score over five features of each concept; School's default weights favour unfinished work, then the branch the learner is on, then the author's order; the operator, the course and the learner can each change the weights | Decided (Q3) | One learner works serially, so the default stays on a branch; but which path is best depends on the course and the learner, so the weights are settings, not code (§5.5) |
| Every plan School serves is stored in a new append-only table, with its inputs and its reasons as data | Proposed | Decision notes as built cannot name a concept or a choice with no prior evidence (§3, §5.7) |
| A **path session** is a page School assembles from a plan: review first, then up to two concepts, each quiz shown once | Proposed | One encounter and one snapshot, so nothing downstream changes (§5.6) |
| Lessons stay as the author's default path and as groups on the course page; `needs` orders and never locks | Proposed | The learner chooses; School suggests (RFC 12 decision 2) |
| School assembles authored blocks; it does not write lessons | Decided (Q1): replaces RFC 2 step 3 | Every word the learner reads was written by the author (§4) |

_Table 0.1. What this RFC proposes and what is decided. The last row replaces RFC 2 step 3, which RFC 2 now says._

The work is ten tasks in [§7](#7-order-of-work), ordered by what each needs and by nothing else ([ADR 10](../adr/0010-no-evidence-gates.md)). In short: the author writes concepts and what each needs, the learner says where they are going, and School walks them there in the order their record says they are ready for.

## Contents

1. [The problem and who it serves](#1-the-problem-and-who-it-serves)
2. [Constraints](#2-constraints)
3. [What exists today](#3-what-exists-today)
4. [Options](#4-options)
5. [Design](#5-design)
6. [Threat model](#6-threat-model)
7. [Order of work](#7-order-of-work)
8. [Out of scope](#8-out-of-scope)
9. [Risks](#9-risks)
10. [Open questions](#10-open-questions)
11. [Decision](#11-decision)
12. [Appendix A: Review response](#appendix-a-review-response)

## 1. The problem and who it serves

The maintainer put the problem in one line on 2026-11-28: "It might take someone 5 lessons to reach c, whereas you could do it in 3." Two things are in that sentence. A fixed lesson list is the author's guess at one learner's path, so it misses everyone who is faster, slower or already part of the way there. And "reach c" names a destination: the learner may not want the whole course, only what one concept needs. This section names who a learning path serves and what each needs.

| Who | What they need |
| --- | --- |
| A **learner** new to a subject | The author's order, with a second look at whatever is still settling before what builds on it |
| A **learner** who already knows part of it | To show that with clean answers and skip what they hold, without being made to read it first |
| A **learner** with one goal | Only the concepts that goal needs, and to know how many remain |
| A **learner** coming back after weeks | What has faded, then the next new concept, not lesson 1 again; and never to lose what they had reached |
| A **course author** | To write each concept once and say what it needs, without writing a lesson order for every kind of learner |
| The **maintainer** | No new trust problem: nothing a model wrote is served as course content, the record means what it means today, and every choice School made can be read back later |

_Table 1.1. Who a learning path serves. With one learner these are one person at different times; the path has to be right in each._

In short: the order should come from the learner's record, the destination from the learner, and the content from the author.

## 2. Constraints

These are the rules a learning path must keep. Each comes from an earlier RFC or from the record's own design, and §5 shows where each is met. C8 is new in v0.2.0: it is the reviews' common thread.

| # | Constraint | Source |
| --- | --- | --- |
| C1 | The record is append-only, and correctness and first try are derived from the snapshot as served, never from the client | `server/db/migrations/0001_init.sql`, `school.snapshots` and `school.answers` |
| C2 | Mastery is read from the record every time and never stored | RFC 5 §4.1; the [mastery reference](../topics/mastery/README.md) |
| C3 | A block id names one history; `ref` places the same block, never a copy | [Lesson blocks](../topics/course-format/blocks.md#reuse-by-ref) |
| C4 | The learner chooses and School suggests; School never overrides a learner's choice, and no prerequisite is an access control | RFC 12 decision 2 |
| C5 | Every choice School makes for a learner is stored with its reason and shown in words | RFC 2 (decision notes); `openLessonEncounter`'s notes in `server/core/school.ts` |
| C6 | Copy is encouraging or neutral; never "wrong", "fail", "mistake", "attempt" or "retry"; no score | The [voice reference](../topics/voice/README.md) |
| C7 | A course School already serves keeps working, with its learners' history, after the change | The course format's `format: 1` contract |
| C8 | Every derived state says how it reverses, or that it does not | The three reviews of v0.1.0 (Appendix A) |

_Table 2.1. Constraints on a learning path. C1 to C3 are why the design assembles blocks rather than copying or writing them; C8 is why §5.3 exists._

In short: keep the record's meaning, keep block ids, let the learner choose, say every choice in words, and say how every derived state can change.

## 3. What exists today

Most of what a learning path needs is already built, and v0.2.0 checked each claim against the code. School already builds a different page for each learner, keys everything by block id and counts any group of quizzes. Two things v0.1.0 relied on do not work as it assumed: decision notes cannot record a path choice, and a lesson's encounter resumes by the hash of the page as written, which a recomputed plan would change.

| Piece | Built at `6763d1c` | What a learning path takes from it |
| --- | --- | --- |
| A page assembled per learner | `openLesson` (`server/core/school.ts:152`) prepends a `school:review` section of up to `REVIEW_LIMIT` (3) due quizzes from the rest of the course, leaving out every quiz already in the page (`quizIdsIn`), and stores the page as shown | A path session is the same move applied to a whole page; the exclusion already stops a quiz showing in both review and a concept (§5.6) |
| Resuming an encounter | `school.open_lesson_encounter` (`0006_due_review.sql:155`) resumes the latest encounter of `(course, lesson)` whose **written** lesson hash matches, within six hours of its last activity | A path session must pass a written key that stays stable while the plan changes, or every reload would plan again (§5.6) |
| The snapshot of what was shown | `school.snapshots` and `encounters.snapshot_hash`; `school.submit` judges answers against it | Answers in a path session are judged exactly as in a lesson |
| Decision notes | `school.decision_notes` (`0004_decision_notes.sql:20`): `reason` is text; `evidence` is one or more earlier record `seq`s, all of the course; `block_id`, when given, must be a quiz or explain block in the encounter's snapshot | **Not enough for a path.** A concept is a section, so it cannot be the note's block, and a learner's first concept has no earlier evidence to cite. §5.7 adds a table for plans |
| Settling and its delay | `school.mastery` (`0011_mastery.sql`): a quiz with a weak episode is settled only by a clean episode at least `REVIEW_DELAY_MS` (20 hours, `server/core/school.ts:35`) later; `school.due_review` brings it back once that delay has passed | A settling concept cannot be finished today however often it is served; due review already returns it on time (§5.5) |
| Mastery by any group | `school.mastery_rollup` (`0013_mastery_rollup.sql`) counts any groups of quiz blocks into not started, settling, holding and faded | A concept's current retention, for the course page and the plan's reasons |
| Ever settled | Not built. `school.mastery` says whether a quiz is settled **now**, and it reads the whole record rather than the record as of a time | Met needs "settled at least once", which one added field can say (§5.3) |
| Reserved ids | `server/blocks.ts:133` refuses author ids that start `school:` | The path session's page id cannot collide with a lesson's |
| `ref` across lessons | The loader resolves `{ "ref": "<id>" }` anywhere in a course; a block may appear under several parents | A concept may place another concept's block; assembly shows each quiz once (§5.6) |
| Unknown keys | `course.json` is a strict object (`server/course-file.ts:19`), so an unknown key is refused; a block ignores keys its type does not list | An older School refuses a course that opts in, rather than serving it wrongly; `needs` alone would be silently ignored (§5.2) |
| A course revision | Only an installed course has one, its `content_sha256` (`server/course-registry.ts`); a configured course has none | The plan records a hash of the concept graph instead (§5.7) |
| A graph of concepts | Not built. RFC 2 §1 proposes concepts with prerequisites in a separate `curriculum/` folder, and step 3 of its order of work writes lessons from them | §4 compares that with this RFC |

_Table 3.1. What a learning path reuses, verified against the code at `6763d1c`. The decision-note and resume rows are the two places v0.1.0 was wrong about what it could reuse._

In short: School can already assemble a page and record it faithfully; it lacks the graph, a "settled at least once" reading, a record for plans, and a resume key that survives replanning.

## 4. Options

Three designs answer the problem: keep fixed lessons and adjust only review, have a model write each learner's next lesson (RFC 2 step 3, and RFC 13 job 10 part 3), or assemble each session from authored concepts. This section compares them; all three reviews of v0.1.0 chose C.

| Option | For | Against |
| --- | --- | --- |
| A. Fixed lessons, smarter review | No format change; due review already brings back what has faded | Does nothing for the learner who is faster, already knows part of the course, or wants one concept |
| B. A model writes each lesson from a curriculum (RFC 2 step 3) | Any order and any wording, fitted to one learner | Every lesson is untrusted content: RFC 2 needs inert blocks, an answer-key quote on every quiz and a preparation that can fail; RFC 13 keeps such quizzes out of mastery entirely. The external review of 2026-11-27 found job 10 hard to justify for this reason |
| C. Assemble each session from authored concepts (this RFC) | Every word is the author's; block ids, mastery and due review are unchanged; the order fits the learner and the goal | Authors write concepts that stand alone, which is harder than writing lessons that flow; the order is only as good as the author's `needs` |

_Table 4.1. Three ways to fit a course to a learner. C keeps the record honest and needs the least new machinery; B stays possible later, on top of C, for material the author never wrote._

The recommendation is C. B is not ruled out: a concept the author never wrote could one day be drafted by a model and proposed through RFC 9's **Accept**, which would make it authored. That is outside this RFC (§8). In short: assemble, don't generate.

## 5. Design

A learning path has eight working parts and six rules around them. §5.1 defines the words, §5.2 the course format, §5.3 what a concept's state is and how it changes, §5.4 the goal, §5.5 the scheduler, §5.6 the path session, §5.7 the plan record, and §5.8 testing out. §5.9 says how course revisions are read, §5.10 what happens to lessons, §5.11 what the learner reads, §5.12 what an empty frontier shows, §5.13 how this fits RFCs 2 and 12, and §5.14 how to write a concept.

### 5.1 Terms

The design needs nine words. "Concept" is RFC 2's word, kept so the two RFCs speak the same language. "Idea" is RFC 12's word for one quiz and its variants. Until RFC 12's `variantOf` is built, every quiz is its own idea.

| Term | Meaning |
| --- | --- |
| **Concept** | A `section` that declares `needs`, in a course that opts in: its teaching, the quizzes that show it is held, and the concepts it builds on. A concept holds one or more ideas |
| **Need** | A knowledge dependency: concept B needs A when B cannot be understood without A. Never an editorial preference about order |
| **Met** | Every idea of the concept has been settled at least once. A historical milestone, derived from the record |
| **Retention** | How the concept is holding now: RFC 5's four states over its quizzes. Independent of met |
| **Goal** | What the learner is working towards: the whole course, or one concept |
| **Learning path** | One learner's way through a course's concepts towards their goal, derived from their record every time it is asked for and never stored |
| **Frontier** | The concepts the learner can usefully start now: not met, every need met, inside the goal |
| **Plan** | The scheduler's ordered choice for one session, with its inputs and reasons; stored when School serves it |
| **Path session** | A page School assembles from a plan and serves as one encounter |

_Table 5.1. The terms of this RFC. Met and retention are kept apart on purpose: one says what the learner reached, the other what they hold today._

In short: authors write concepts and needs, the learner picks a goal, School derives the path and stores each plan it acts on.

### 5.2 The course format

A course opts in as a whole, in `course.json`, and each concept declares its needs locally. A course that does not opt in is checked and served exactly as today (C7). The opt-in is explicit because opting in brings rules for the whole course, chiefly rule 5 below. v0.1.0 inferred it from the first `needs` anywhere, so one key on one section silently changed what every other quiz had to obey. The version gives path-specific behaviour room to change without a new course format.

```json
{
  "title": "Back to School",
  "format": 1,
  "learningPath": { "version": 1 }
}
```

_Listing 5.1. A course that opts into the learning path (abridged: the summary, author and license are cut). `version` is the path contract's version, separate from `format`, the block language's._

```json
{
  "type": "section",
  "id": "holding-measure",
  "title": "Stability and strength",
  "needs": ["holding-first-try"],
  "children": [
    { "type": "prose", "id": "holding-stability", "html": "<p><strong>Stability</strong> is a quiz's half-life. It starts at one day. …</p>" },
    { "type": "quiz", "id": "holding-q-stability-grows", "q": "What makes a quiz's stability grow?", "choices": [
      { "id": "clean-after-delay", "text": "A clean first try given at least a delay after the previous answer", "correct": true },
      { "id": "answer-again-at-once", "text": "Answering it again straight away, several times", "correct": false },
      { "id": "aided-answer", "text": "A right answer after help was shown", "correct": false }
    ], "why": "Only a clean first try after the delay multiplies stability by 2.5. An aided one returns it to one day." }
  ]
}
```

_Listing 5.2. A concept from Back to School, regrouped so its quiz sits with its teaching (abridged: the prose is cut and the section's quote and card are left out; the ids are the course's own). The shipped course keeps every quiz in a Practice section at the end of its lesson, so it needs task 9's regrouping before it can opt in. `needs: []` marks a concept with no prerequisites._

`course.json` is a strict object (§3), so a School older than this RFC refuses a course that opts in, naming the unknown key, instead of serving it as a plain lesson list. That is the right failure. `school check` holds an opted-in course to these rules:

| # | Rule | Severity | Why |
| --- | --- | --- | --- |
| 1 | A concept is a direct child of a lesson's `page` | Refused | One level is enough, and a concept inside a concept would be met twice |
| 2 | Every entry in `needs` is the id of a concept in the same course | Refused | An unknown or non-concept id is refused, as `ref` refuses an unknown id |
| 3 | `needs` has no cycle, directly or through other concepts | Refused | A cycle would leave its concepts off every frontier for ever |
| 4 | Every concept defines at least one quiz of its own | Refused | Without one it could never be met |
| 5 | Every quiz is defined inside exactly one concept, its **owner** | Refused | A quiz outside every concept would count towards no state on the path; a quiz used elsewhere is placed there by `ref` |
| 6 | `needs` without `learningPath` in `course.json`, or `learningPath` with no concept | Refused | Each half without the other is a mistake, and the message names the first section with `needs` |
| 7 | The course stays within the limits of Table 5.3 | Refused | A frontier is computed on every lesson open |
| 8 | A concept `ref`s a quiz whose owner is not among its needs, directly or through them | Warned | It is a hint that the author left out a need |
| 9 | A need that another need already implies (C needs A and B, and B already needs A) | Warned | The graph stays readable, and the session's reason does not name A twice |
| 10 | A section with no `needs` between concepts | Noted | It is shown only in the lesson view; a learner on the path never sees it, so the author may want to make it part of a concept or `ref` its blocks from one |

_Table 5.2. What `school check` adds for an opted-in course. Refusals fail with the concept's file and id, as the loader's other errors do; warnings and notes print on their own lines and leave the exit code 0._

| Limit | Starting value | Why |
| --- | --- | --- |
| Concepts per course | 1,000 | Bounds the graph the frontier walks |
| `needs` entries per course | 10,000 | Bounds the closures computed at load |
| Quizzes in one assembled session | 12 | Bounds the page, including review and `ref`s expanded |

_Table 5.3. Limits for an opted-in course (starting values for task 1 to confirm against Back to School and the AIΩN course)._

A prose-only section, such as an introduction or a transition, stays legal; rule 10 only tells the author where it will not be seen. A concept can bring such material with it by placing the block by `ref` among its own children, which `ref` already allows. In short: one opt-in in `course.json`, one optional key on `section`, seven refusals, two warnings and a note, and courses that do not opt in unchanged.

### 5.3 Concept state: met and retention

A concept has two independent properties, and v0.1.0 conflated them. **Met** answers "has the learner shown enough to build on this?", and it is a milestone. **Retention** answers "how is it holding today?", and it moves every day. Both are derived from the record and neither is stored (C2). This section defines each and, as C8 asks, says how each can change.

| Property | Defined as | Read from | Can it reverse? |
| --- | --- | --- | --- |
| Met | Every idea of the concept has at least one quiz that has been settled at least once | `school.mastery`'s new `firstSettledSeq` (below) | Not through learning: fading, a missed review or an aided answer never unmeets a concept. Only a course revision can, by giving the concept an idea the learner has not met yet (§5.9) |
| Retention | RFC 5's four states over the concept's quizzes: not started, still settling, holding, ready for another look | `school.mastery_rollup`, with the concept's id as the group's key | Yes, every day: that is what it measures |

_Table 5.4. The two properties of a concept. Met depends only on the concept's own ideas, never on its needs, so adding a need to a met concept leaves it met._

"Settled at least once" needs one new field. `school.mastery` already computes `settled`, due review's clearing rule, from the episodes it reads. A migration adds `firstSettledSeq`: the `seq` of the first try that first made the quiz settled, or null if it never was. A quiz whose first episode was clean has it at that first try. A quiz that started weak has it at the first clean episode at least `REVIEW_DELAY_MS` after its weak one. It is read from the same episodes in the same function, so met can never disagree with the measure. No flag is stored, and no "met" row is written.

Retention problems become work, not lost progress. A met concept whose quiz fades, or whose quiz is missed on review, stays met. Its dependents stay on the frontier, and RFC 5's due review brings that quiz back when it is due, as it does today. The one addition is for concepts met by testing out (§5.8): if a quiz of such a concept is answered weakly before it is next settled, the plan offers the concept's teaching with it, because the learner never read it.

| Event | Met | Retention | What the next session does |
| --- | --- | --- | --- |
| Every quiz answered cleanly, first time | Met | Holding | Moves on |
| One quiz answered wrong first time, the others cleanly | Not met | Still settling | Moves on to other concepts; due review brings the quiz back after 20 hours; its dependents wait |
| A met concept's quiz fades below half strength | Met | Ready for another look | Due review brings it back; dependents unaffected |
| A met concept's quiz is answered wrong on review | Met | Still settling | Due review brings it back again after 20 hours; dependents unaffected |
| The same, for a concept met by testing out | Met | Still settling | The plan's remediation slot offers the concept's teaching, unfolded, with that quiz (§5.5) |

_Table 5.5. How each event moves each property. The second row is the only way a concept's dependents wait, and it waits on evidence that can arrive tomorrow, not on a slot in today's session._

In short: met is what the learner reached and stays reached; retention is what they hold today, and due review looks after it.

### 5.4 The goal

A goal is the learner's destination, and it is what lets the path be shorter than the course. Without one, every learner still meets every concept and the path only reorders them. With one, School restricts new study to the goal concept and its unmet prerequisites. The learner chooses the goal, and School never sets one (C4).

```ts
type Goal =
  | { kind: "complete-course" }
  | { kind: "reach-concept"; conceptId: string };
```

_Listing 5.3. The goal, as the scheduler takes it (illustrative TypeScript; the Zod schema in `server/core/model.ts` is task 4's)._

| Goal | Concepts in scope for new study |
| --- | --- |
| Complete the course (the default) | Every concept |
| Reach concept *c* | *c* and its ancestors through `needs`, the **ancestor closure**, computed when the course loads |

_Table 5.6. What each goal puts in scope. Due review is never limited by the goal: a faded quiz from anywhere in the course still comes back._

```mermaid
flowchart LR
  home["The home page"] --> course["A course and its lessons"] --> lesson["A lesson"]
  lesson --> verdict["Who decides"] --> kept["Kept for good"]
  lesson --> block["The explain block"] --> feedback["Reading the feedback"]
  verdict --> firsttry["What counts"] --> measure["Stability and strength"] --> states["Four states"]
  states --> which["Which questions come back"] --> where["Where you meet them"]
  lesson --> where
  lesson --> tools["Reference, slides, reading aloud, settings"]
  course --> folder["The folder"] --> blocks["Blocks"] --> check["Checking it"]
  verdict --> blocks
  block --> blocks
```

_Figure 5.1. Back to School's sections as 16 concepts (illustrative: the edges are this RFC's reading of the lessons, not written into the course, and four of the course's 20 teaching sections are merged into "Reference, slides, reading aloud, settings" while "Fluency and storage" is left out). With the goal "Checking it", the scope is that concept's ancestor closure: the home page, a course and its lessons, a lesson, who decides, the explain block, the folder, blocks and checking it. That is 8 of 16, and none of the four concepts on measuring. Without a goal, the ranking alone could not leave those out._

A goal is a learner choice, so it is an append-only row (`school.path_goals`: course, goal, at), written through a `school.*` function like every other choice. The latest row is the current goal. When a reached goal's concept is met, the course page asks whether the learner wants a new goal or the whole course; it does not choose for them. The course page shows the goal in counts: "You hold 4 of the 7 concepts *Checking it* needs. Two are ready now." In short: the learner says where they are going, and the graph's value is that School can then leave out everything that destination does not need.

### 5.5 The scheduler

The scheduler is a pure function, and it knows nothing about pages, HTML or copy. Given its inputs, it returns an ordered plan, and the same inputs always give the same plan. v0.1.0 claimed that "the same record always gives the same session". That is not true, because mastery depends on the time, and the course and the policy can change. The contract is now over every input that matters.

```ts
plan = schedule({
  graph,        // concepts, needs, owners and closures, with the graph's hash (§5.7)
  states,       // per concept: met, and its quizzes' retention and settled times, read at `at`
  due,          // due review's items at `at`, with their rules and evidence
  goal,         // §5.4
  at,           // the evaluation time
  policy,       // "path/v1": the ranking and session rules below
});
```

_Listing 5.4. The scheduler's signature (illustrative). The server reads `states` and `due` from the record at `at`; everything after that is computation, tested without a database._

Each concept is in one of five classes at evaluation time. The first three are about the graph. The last two are about when evidence can arrive, which is where v0.1.0's rank rule 1 went wrong: it put a settling concept first in every session, though no answer given before its 20-hour delay can settle it.

| Class | When | In a session as |
| --- | --- | --- |
| Blocked | A need is not met | Nothing |
| Ready | Not met, every need met, no quiz answered yet | A new concept |
| In progress | Not met, every need met, some quiz never answered | A new concept, ranked before Ready: the unanswered quizzes can be answered now |
| Waiting | Not met, every quiz answered, a weak one not yet due | Nothing: due review brings it back when its delay has passed |
| Met | §5.3 | Nothing, unless a quiz is due for review, or the concept needs remediation |

_Table 5.7. The five classes of a concept. Dependency readiness and the chance to study productively now are different things, and only Ready and In progress concepts take a slot._

The frontier is every Ready or In progress concept inside the goal's scope. The scheduler ranks it by a **score**: a weighted sum of five features, each computed from the graph and the concept states and scaled to between 0 and 1. The features are fixed by the policy version, and the weights are settings. Ties go to the author's order, so the ranking is always total and always deterministic.

| Feature | Value for a frontier concept | Favours |
| --- | --- | --- |
| `inProgress` | 1 if In progress, else 0 | Finishing what is started, when it can be finished now |
| `locality` | 1 / (1 + *k*), where *k* is how many concepts the learner has met since the most recently met of this concept's needs; 0 for a concept with no needs | Staying on the branch the learner is already on |
| `authorOrder` | 1 for the author's first concept down to 0 for the last, by lesson file order and then position | The path the author wrote |
| `unlocks` | How many concepts would become Ready if this one were met, divided by the largest such count on the frontier | Opening the most next steps at once |
| `reach` | How many distinct unmet concepts depend on this one, directly or through others, divided by the largest such count | Fundamentals the rest of the graph rests on |

_Table 5.8. The five features of policy `path/v1`. Each is derived from the record and the graph at evaluation time, so a score is never stored, only recorded in a plan._

| Weight | School's default | Why |
| --- | --- | --- |
| `inProgress` | 8 | More than every other default weight together, so started work always comes first |
| `locality` | 4 | One learner works on one thing at a time; switching branches costs the context just built |
| `authorOrder` | 1 | With no other signal, the author's order |
| `unlocks` | 0 | A throughput heuristic: many workers gain from unblocking breadth, one learner does not |
| `reach` | 0 | The same, for the whole graph; the goal (§5.4) does the pruning breadth stood in for |

_Table 5.9. School's default weights. With no needs declared, only `inProgress` and `authorOrder` vary, so a course with a sparse graph follows the author's order, as §9 relies on._

The weights come in four layers, and the most specific layer that sets a weight wins. A weight is a whole number from 0 to 10. A layer may set some weights and leave the rest to the layer below.

| Layer | Set by | Where | Example |
| --- | --- | --- | --- |
| 1. School | The framework | `path/v1` in code, Table 5.9 | The defaults |
| 2. Operator | Whoever runs this School | `SCHOOL_PATH_WEIGHTS` in `server/.env`, such as `locality=6,authorOrder=0` | A School that prefers branches over the author's order for every course that does not say otherwise |
| 3. Course | The course author | `"learningPath": { "version": 1, "weights": { "reach": 5 } }` in `course.json`, checked by `school check` | A reference course whose fundamentals should come first |
| 4. Learner | The learner, per course | An append-only choice row, `school.path_preferences`, chosen on the course page as one of the presets in Table 5.11 | A learner who wants the author's order exactly |

_Table 5.10. The four layers of weights. The learner's choice is never overridden (C4), and the course layer sits above the operator's because the author knows their graph._

| Preset (the learner reads) | Weights it sets |
| --- | --- |
| **Stay on one thread** | None: the layers below decide; with School's defaults, this is Table 5.9 |
| **Follow the author's order** | `locality` 0, `authorOrder` 6, `unlocks` 0, `reach` 0 |
| **Open up the most** | `inProgress` 10, `locality` 0, `unlocks` 4, `reach` 4 |

_Table 5.11. What a learner can choose. Presets are said in words, never as numbers (C6). With School's defaults below, started work comes first under every preset: under **Stay on one thread** and **Follow the author's order** the other weights sum to at most 6, less than `inProgress`'s 8; **Open up the most** raises `inProgress` to 10 because its other weights, with School's `authorOrder` of 1, sum to 9. An operator or course `authorOrder` above 1 can still outweigh it under that preset._

The weights are data, not a function anyone can supply. A course is hostile input (RFC 7), so it cannot run code in School. And every choice must be explainable in words (C5), which a fixed set of features allows: the reason names the feature that contributed most to the winning score ("Picked because it builds on *What counts*, which you just reached"). A new feature, or a new kind of preset, is a new policy version, `path/v2`, so a plan always says which rules made it. The plan records the resolved weights and the layer each came from (§5.7).

v0.1.0 ranked "opens the most other concepts" second, after Taskalisk's ranking by descendants. That rule survives as the `unlocks` and `reach` features with a default weight of 0, so a course or a learner who wants it can turn it on. It is off by default because it suits many workers in parallel, not one learner, and because it moves even a sparse graph away from the author's order.

A plan has three parts, filled in this order, under `path/v1`'s session size: at most two new concepts, stopping before a second one would take the session past six quizzes, review items included, but always at least one new concept when the frontier has one.

| Part | Holds |
| --- | --- |
| Review | Due review's items at `at`, at most `REVIEW_LIMIT` (3), leaving out every quiz the plan's concepts own |
| Remediation | At most one concept that skipped its teaching, either met by testing out (§5.8) or served folded and not yet met, with a weak quiz now due: its teaching, unfolded, with its quizzes |
| New concepts | The top of the ranked frontier, within the session size |

_Table 5.12. The parts of a plan. Two sources of work, one that acquires knowledge and one that keeps it, are reconciled in one ordered plan; the counts are `path/v1`'s and a later policy may change them._

The closures are computed once per course load; the classes depend on the learner's record, so they are computed per plan. Eligibility is then one pass over the concepts and one rollup call per plan. v0.1.0 claimed that for the whole frontier, ranking included, which needed transitive descendants. In short: a pure function over stated inputs, five classes, a weighted score over five features, three parts, and a session size that is a policy, not part of the format.

### 5.6 The path session

A path session is a page School assembles from a plan and serves through the lesson path, the same way it adds the review section today. Its page id is `school:path`, which no author can use (`server/blocks.ts:133`). Encounters already carry their course (`school.encounters.course`), so two courses' path sessions never meet.

| Step | What happens | Constraint |
| --- | --- | --- |
| 1 | If the course has a `school:path` encounter whose last activity is within the six-hour resume window, School resumes it with its snapshot and plans nothing | Stops a reload from replanning mid-session |
| 2 | Otherwise the server reads states and due items at `at` and calls the scheduler | C2: derived, never stored |
| 3 | It builds a `page` whose children are the review section, then each planned concept by `{ "ref": "<concept id>" }`, resolved; each quiz appears once, at its first place in that order, and a later repeat is dropped | C3: one block, one history, one first try |
| 4 | It opens the encounter with `lesson = 'school:path'`, storing the page as shown | C1: answers are judged against this snapshot |
| 5 | It records the plan with the encounter's id (§5.7) | C5 |
| 6 | The learner studies it like any lesson; answers, explanations and aid are recorded as today | Nothing downstream changes |

_Table 5.13. Opening a path session. Every step but the scheduler and step 5 reuses a built function._

Step 1 matters because of how resume works today. `school.open_lesson_encounter` resumes by the hash of the page **as written** (§3). A path page is replanned from the record, so answering the first concept cleanly would change the next plan, and a reload would open a new encounter halfway through. For `school:path`, the server passes a written key that does not depend on the plan: the canonical JSON of `{ "path": <graph hash>, "policy": "path/v1" }`. The function then resumes the open session for as long as it is active, with no migration. After six idle hours, or once the course or the policy changes, the next open plans afresh. The previous encounter stays in the record as it was.

Step 3's rule covers both collisions the reviews found. A quiz in the review section that a planned concept owns is already left out by `openLesson`'s own-quiz exclusion, once the page is resolved. A quiz that concept B places by `ref` from concept A, with both in the session, is shown once, in A. Lessons keep today's rule: an author may place a block twice in a lesson, and it is one history and one first try. The **Continue your path** button on the course page opens a path session, and the home page's resume points at it. In short: a path session is a lesson School put together, resumed like one and recorded like one, with every quiz shown once.

### 5.7 The plan record

A plan School acts on is historical evidence, so it is stored, and its reasons are data rather than prose. Decision notes cannot hold it, as §3 found: their block must be a quiz or explain block in the snapshot, and they must cite at least one earlier record row, which a learner's first concept does not have. So a migration adds one append-only table, `school.path_plans`, written only through a `school.record_path_plan` function and protected by the record's usual triggers.

| Column | Holds |
| --- | --- |
| `seq` | Its place in the record, from `school.record_seq` like every row |
| `course` | The course name |
| `encounter_id` | The `school:path` encounter it was served as |
| `graph_hash` | SHA-256 of the canonical concept graph: each concept's id, needs and owned quizzes. It identifies the graph for a configured course too, which has no other revision |
| `policy` | `path/v1` |
| `at` | The evaluation time |
| `basis_seq` | The record's latest `seq` when the states were read: the evidence the plan saw |
| `goal` | The goal, as Listing 5.3's JSON |
| `weights` | The resolved weights, each with the layer it came from (Table 5.10), such as `{ "locality": { "value": 4, "from": "school" }, "reach": { "value": 5, "from": "course" } }` |
| `plan` | The ordered parts and, for each item, a structured reason (Listing 5.5) |

_Table 5.14. `school.path_plans`. The plan is a derivation at the time it was made; this row is what makes that derivation readable later._

```json
{
  "rule": "path/v1",
  "new": [
    { "concept": "holding-measure", "class": "ready", "score": 4.47,
      "features": { "inProgress": 0, "locality": 1, "authorOrder": 0.47, "unlocks": 0.5, "reach": 0.33 },
      "top": "locality", "metNeeds": ["holding-first-try"], "lastMet": "holding-first-try" }
  ],
  "remediation": [],
  "review": [{ "blockId": "answers-q-who-decides", "rule": "due-review/faded" }]
}
```

_Listing 5.5. A plan's `plan` column (illustrative; the score is 4 × 1 + 1 × 0.47 under School's default weights). `top` is the feature that contributed most, and the page's words are rendered from it and the other fields, so the page never says something the plan does not._

The learner reads the reason in words: "Picked because you hold *What counts*, and it's the next step on that branch." The review items keep their decision notes, written exactly as today, because those do name a quiz and cite evidence. One limit is stated plainly: `school.mastery` reads the whole record, not the record as of a `seq`, so a stored plan cannot be recomputed later from `basis_seq`. The stored row is the explanation of what was chosen. Replaying old plans under a new policy would need mastery as of a `seq`, and that is out of scope (§8). In short: every plan served is a row with its inputs, its weights and its reasons as data, and the words are made from the data.

### 5.8 Testing out

A learner who already knows a concept can show it, but only if they choose to. v0.1.0 folded every new concept's teaching by default, which met a beginner with a quiz on material they had never seen. So the default is now the author's order within a concept: teaching first. A learner may switch on **Answer first when I can** for a course, a choice stored as an append-only row like the goal (C4).

| Case | What the page and record show | What happens next |
| --- | --- | --- |
| Default: teaching shown, then quizzes | The page as written; answers as today | Met as in §5.3 |
| Answer first, every quiz answered cleanly before opening the teaching | The concept was served folded, with `"probe": true` on its section in the snapshot | Met by testing out; the next session moves on |
| Answer first, one quiz answered weakly | Folded, with `probe` | Not met; the concept is Waiting; once that quiz is due, the remediation part offers the concept's teaching, unfolded, with its quizzes (Table 5.12) |
| Met by testing out, then a quiz missed on review | Met | The remediation slot offers its teaching, unfolded, with that quiz (Table 5.12) |

_Table 5.15. Testing out. The fold is decided when the page is served, so it is in the snapshot and the record knows which answers came before any teaching (C1)._

A concept is **met by testing out** when every answer that gave its ideas their `firstSettledSeq` was given in an encounter whose snapshot shows the concept folded with `probe`. That is read from the record and the snapshots, like everything else here, and nothing is flagged. A probe answer is a different measurement from a first try after teaching, so the snapshot keeps that fact. It keeps it without changing what the answer means today. Mastery reads probe answers exactly as it reads other first tries, and whether it should weigh them differently is a question for real use (Q7). A lucky guess still settles a quiz, as it does in a lesson today. What v0.1.0 missed is that with testing out a guess also skips the teaching. The remediation rule is the answer: a concept met without its teaching gets that teaching back the first time the evidence says it has not held. In short: teaching first unless the learner asks otherwise, the fold recorded in the snapshot, and teaching returned the moment a skipped concept stops holding.

### 5.9 Course revisions

Keeping block and choice ids preserves history, but it does not preserve meaning, so this section says how each kind of revision is read. Two rules cover every case. Historical encounters are judged against the snapshot they were served with, as today. Current state is derived from the current course. The table follows from those two rules.

| Revision | Effect |
| --- | --- |
| A quiz is added to a met concept | The concept now has an idea the learner has not met, so it is In progress until that quiz is settled once. Its met dependents stay met; its unstarted dependents wait for that one quiz. The plan gives it the In progress reason, since its inputs cannot tell an added quiz from one not yet answered |
| A quiz moves to another concept | Its history moves with its id; both concepts are re-derived |
| A need is added to a met concept | Nothing: met depends only on the concept's own ideas |
| A need is removed | Its dependents may become Ready sooner |
| A choice's correct answer changes under the same choice id | Old answers keep the correctness recorded from their snapshot, as today; the author rule "keep a choice's id tied to its meaning" already forbids it |
| A concept is deleted | Its plans keep its id as history; current state no longer has it; `school check` refuses any remaining need on it (rule 2) |

_Table 5.16. How course revisions are read. A revision is the only thing that can make a met concept unmet, and only by adding something new to learn._

The graph hash in every plan (§5.7) says which graph each plan was made from. In short: the past is read against what was served, the present against what is installed, and only new material can reopen a concept.

### 5.10 Lessons

Lessons stay. They are the author's default path, the course page still lists them, and any lesson can be opened at any time, so `needs` orders and never locks (C4). On the course page a lesson becomes a group of concepts, as a Taskalisk container groups issues without blocking any: it shows how many of its concepts are met and never gates what comes after it.

A learner who opens a lesson directly gets the lesson as written, with the review section as today, and their answers count towards the same concepts, because the blocks and ids are the same. That is how a learner can meet a concept before its declared needs; met is about its own ideas, so it counts. In short: lessons become views the author wrote, and the path is a view School writes from the record.

### 5.11 What the learner reads

Every new line is in School's voice (C6), says a count and never a score, and invites with a question where it asks anything. Each line is rendered from the plan's structured reasons, so the page never says something the record does not.

| Where | Words (illustrative) |
| --- | --- |
| Course page, no goal | "You hold 6 of 16 concepts. Two are ready for you next." |
| Course page, with a goal | "You hold 4 of the 7 concepts *Checking it* needs. Two are ready now." |
| A path session's heading note | "Picked because you hold *What counts*, and it's the next step on that branch." |
| A concept folded for testing out | "Know this already? Answer first, or read it first." |
| Remediation | "You moved past this one quickly. Here it is again, teaching first." |
| Waiting | "*Stability and strength* is still settling. It comes back tomorrow; here is something else for today." |

_Table 5.17. What a learning path says (illustrative; 16 is the concept count in Figure 5.1, Back to School's sections as this RFC reads them)._

In short: counts of concepts, reasons in plain words, and questions rather than orders.

### 5.12 Empty frontiers and completion

An empty frontier means different things, and the path session must not require a concept to exist. Completing a course is also not the end of its retention: a met concept's quizzes keep coming back as they fade.

| Condition | What **Continue your path** shows |
| --- | --- |
| Every concept in scope met, reviews due | A review-only session |
| Every concept in scope met, nothing due | "You've reached *goal*." The next day a review is due, and a question: a new goal, or the whole course? |
| Concepts unmet in scope, all Waiting or Blocked behind Waiting | Any due review, then "*Stability and strength* comes back tomorrow." No new concept is invented |
| Concepts unmet in scope, all Blocked behind concepts outside the learner's reach | Not possible in a checked course: every concept's ancestors are in its own scope |
| The graph cannot be read, or the state is inconsistent | A diagnostic on the server and an honest "Your path can't be shown right now; every lesson is still open", never a completion message |

_Table 5.18. Empty frontiers. Each one says why there is nothing new and what comes next._

In short: nothing new to study is a state with a reason and a next step, never a blank page or a false "done".

### 5.13 How this fits RFCs 2 and 12

RFC 2 proposes concepts with prerequisites in a separate `curriculum/` folder, and a model that writes lessons from them. This RFC keeps RFC 2's concepts, prerequisites and decision notes, writes the concepts inside the lessons instead of beside them, and assembles instead of writing. RFC 2's exams, aid recording and delayed review are untouched.

| RFC | Part | Effect |
| --- | --- | --- |
| RFC 2 | Step 3: the curriculum format and preparation through the bridge | Replaced by this RFC, if the maintainer agrees (Q1) |
| RFC 2 | Q2: the curriculum's file format | Answered: no separate file; a concept is a section with `needs` in a course that opts in |
| RFC 2 | Step 4: exams and completion | Unchanged; an exam can name concepts by id |
| RFC 12 | Ideas and variants (§5.5) | A concept is met by ideas, not quizzes: an idea counts once any one of its variants is settled once, so adding a variant never adds an obligation. RFC 12's `variantOf` check moves from "same lesson" to "same concept" for an opted-in course. flyingrobots/school#414 should be built with this in mind |
| RFC 12 | The ladder (§5.3, §5.4) | Independent: the ladder chooses how hard to ask an idea, the path chooses which concept comes next |
| RFC 13 | Job 10 part 3: each next lesson written on arrival | Not needed for an authored course; still possible for a course a model drafts, outside this RFC |

_Table 5.19. Where this RFC touches earlier ones. The only reversal is RFC 2 step 3, which is not built; the RFC 12 row is a constraint on work not yet built._

In short: RFC 2's graph, written inside the lessons and walked by School instead of written out by a model, and met by RFC 12's ideas rather than raw quizzes.

### 5.14 Writing concepts

A concept is a different thing to write from a section of a lesson, and the `school` skill must teach it. Five properties make a good one, and the first slice ships them in `.agents/skills/school/SKILL.md` (task 9).

| Property | Means |
| --- | --- |
| Cohesive | It establishes one meaningful piece of understanding |
| Independent | It makes sense after its needs, whatever came before them: no "as above" or "in the last section" |
| Assessable | Its own quizzes show it is held |
| Reusable | It does not assume a particular lesson came first |
| Small | Small enough that progress is visible |

_Table 5.20. The authoring contract for a concept. A need is a knowledge dependency, not an editorial preference; writing one for order alone makes the graph a list again._

In short: a concept is a small, self-standing piece of understanding with its own evidence, and a need says what it cannot be understood without.

## 6. Threat model

A learning path adds no new source of content: every block in a path session is one the author wrote and `school check` accepted. The new surfaces are the order, the goal and the plan record. A course is already hostile input under RFC 7, and the plan record is written only through a `school.*` function. This section lists what could go wrong and what stops it.

| Threat | Effect | Control |
| --- | --- | --- |
| A course with a `needs` cycle | Its concepts never reach a frontier | `school check` rule 3 refuses it at install |
| A very large or deep graph | A slow frontier on every visit | Table 5.3's limits; closures computed once per load |
| A `needs` that names an id in another course | A path that depends on progress elsewhere | Rule 2 allows only ids in the same course |
| A learner gaming the order with guesses | Concepts met that are not held | No worse than a lesson, where a guess also settles a quiz; testing out is opt-in, recorded as a probe, and a skipped concept gets its teaching back on its first weak answer (§5.8) |
| A forged or altered plan | A misleading explanation of a past choice | Plans are append-only and written only by `school.record_path_plan` under `school_app`'s function-only grant |

_Table 6.1. Threats a learning path adds. None of them reaches the meaning of an answer, because a path session is recorded exactly like a lesson._

In short: the content is the author's and already checked, the order is checked at install and derived from the record, and the plan is append-only.

## 7. Order of work

The work is ten tasks, ordered only by what each one needs ([ADR 10](../adr/0010-no-evidence-gates.md)): nothing waits for a period of study. Task 0 writes the semantic contract down before code, and every other task can be filed once this RFC is decided. Each task is one pull request that leaves `main` working, filed with `issue-dag/2` frontmatter.

| # | Task | Needs | Acceptance |
| --- | --- | --- | --- |
| 0 | The contract: §5.3's met and retention, Table 5.7's classes, Tables 5.8 to 5.11's features and weights, Table 5.12's parts and §5.9's revision rules, as test-plan cases in `docs/topics/learning-path/test-plan.md` | None | Every row of Table 7.2 is a planned case with an id and an oracle |
| 1 | The format: `learningPath` with its optional `weights`, `needs`, `school check` rules 1 to 10, the limits, and the [course format reference](../topics/course-format/blocks.md) | 0 | A course that does not opt in loads unchanged; each refusal's failing course is refused naming its file and id; a weight outside 0 to 10 or an unknown feature is refused; each warning prints and exits 0; the bells and AIΩN courses still pass |
| 2 | `firstSettledSeq` in `school.mastery`, and met per concept | 0 | Contract cases on PGlite and Postgres for each row of Table 5.5 |
| 3 | The scheduler: classes, frontier, goal scope, the five features, the four weight layers (including `SCHOOL_PATH_WEIGHTS`), the parts, as a pure function | 1, 2 | Unit cases for every row of Tables 5.7 to 5.12 and Table 7.2's graph cases, with no database |
| 4 | `school.path_plans`, `school.path_goals`, `school.path_preferences` and the answer-first choice, with their functions | 0 | Append-only like the rest of the record; a plan with no prior evidence is stored, with its resolved weights |
| 5 | `school path <course> [--goal <concept>] [--weights <list>] --explain`, which prints the plan, its scores and its reasons from the live record without storing anything | 3, 4 | The CLI keeps the programs' output contract; `--weights` overrides the layers for that run only, so an author can try weights before writing them into `course.json` |
| 6 | The path session: Table 5.13, the stable resume key, **Continue your path**, the goal picker and the preset picker, Table 5.17's copy | 5 | Browser tests for Table 7.2's session cases |
| 7 | Testing out: **Answer first when I can**, the fold with `probe`, remediation | 6 | Browser tests for every row of Table 5.15 |
| 8 | Empty frontiers and completion, Table 5.18 | 6 | Browser tests for every row |
| 9 | Back to School regrouped into concepts as the worked example, and §5.14 in the `school` skill | 1 | `school check` passes; every block and choice id is kept; a fixture record from before the regrouping reads the same retention after it |

_Table 7.1. Order of work. Task 0 comes first; tasks 1, 2 and 4 can run side by side; task 9 can run beside 2 to 5 and will surface the authoring cost early._

The acceptance cases below are the witnesses the reviews asked for. Each is a planned case in task 0's test plan and is proved by the task named.

| Scenario | Witness | Task |
| --- | --- | --- |
| A diamond graph (B and C need A, D needs B and C) | D is Blocked until both B and C are met, and appears once | 3 |
| Independent branches | A Waiting concept on one branch does not stop a Ready one on another taking the slot | 3 |
| A faded prerequisite | Its dependents stay on the frontier | 2, 3 |
| A met concept's quiz answered wrong on review | The concept stays met; due review returns the quiz after the delay | 2, 3 |
| A met-by-testing-out concept's quiz answered wrong | The remediation slot offers its teaching | 3, 7 |
| Review and a planned concept own the same quiz | It appears once, in the concept, with one first try | 6 |
| Concept B `ref`s A's quiz, both planned | It appears once, in A | 6 |
| Variants of one idea (once RFC 12 lands) | Settling one variant counts the idea; adding a variant adds no obligation | 2 |
| Identical scheduler inputs | Identical plans, byte for byte | 3 |
| A sparse graph (no needs at all) | The plan follows the author's order | 3 |
| A goal | Only the goal's ancestor closure is planned; due review still comes from the whole course | 3 |
| A course revision adding a quiz to a met concept | The concept becomes In progress; met dependents stay met | 2, 9 |
| A completed course | Review-only and nothing-due states as Table 5.18 | 8 |
| Direct lesson navigation | A concept met in a lesson counts as met on the path | 6 |
| Reloading mid-session | The same encounter and snapshot, no new plan | 6 |
| Two tabs opening a path session at once | One encounter, one plan: `open_lesson_encounter`'s advisory lock already serialises them | 6 |
| Weights from every layer | The most specific layer wins per weight; the plan records each weight's layer | 3 |
| Each preset | **Follow the author's order** gives the author's order on a graph where locality would differ; **Open up the most** puts the concept with the most dependents first | 3 |
| A course that does not opt in | Behaviour, output and `school check` unchanged | 1 |

_Table 7.2. Acceptance witnesses. They cover the shapes a happy-path test misses: diamonds, waiting branches, contradictory evidence, collisions, determinism, revisions and legacy courses._

In short: write the contract, then build the format, the measure, the scheduler, the record, the CLI and the session, each when what it needs is done.

## 8. Out of scope

These are related and deliberately left out, so the first build stays small. Several came from the reviews as ideas worth keeping; Appendix A says which.

| Left out | Why |
| --- | --- |
| A model writing concepts the author did not | That is RFC 2 step 3 or RFC 13 job 10 under another name; it can be proposed later as drafts through RFC 9's **Accept** |
| Paths across courses | `needs` stays inside one course (§6) |
| The learner editing the graph | The learner already chooses by opening any lesson; editing `needs` is the author's |
| A picture of the graph for the learner, and "what would this open?" previews | Useful, and a separate design; the course page's counts come first |
| Placement tests that probe many concepts at once | Testing out covers one concept at a time; a sweep is a later design once path sessions are in use |
| Interleaving concepts from different branches | `path/v1` deliberately stays on a branch; interleaving would be a new feature, and so a new policy version |
| A study budget measured in minutes | `path/v1` counts concepts and quizzes; estimating study cost needs data |
| Replaying old plans under a new policy | Needs `school.mastery` as of a `seq`, which does not exist (§5.7) |
| A curriculum report from `school check` (depth, width, bottlenecks, a Mermaid graph) | Rules 8 to 10 come first; a report is a separate tool |
| Exams on the path | RFC 2 step 4 owns exams |

_Table 8.1. What this RFC leaves out. Each could follow as its own design._

In short: authored concepts, one course, a goal, weights a learner can choose, and counts on the course page.

## 9. Risks

The main risk is authoring. A concept has to make sense when it arrives after any of its needs, not only after the section above it in the file, and prose that says "as above" breaks that. The second is that a default ranking will suit some courses and learners badly, which the weights exist for.

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Concepts written as if read in file order | A session that refers to something the learner has not seen | §5.14 in the `school` skill; rule 8's missing-need warning; task 9 surfaces the cost early |
| `needs` too sparse | The path jumps ahead of what the learner is ready for | With no other signal, `path/v1` follows the author's order (Table 5.9), so a sparse graph degrades to today's order |
| `needs` too dense | The path is as linear as a lesson list, and nothing is gained | Nothing breaks; rule 9 flags redundant needs; the course is no worse than today |
| Two places to study one course | A learner unsure whether to open a lesson or the path | Both record to the same concepts; the course page offers the path first and the lessons below it |
| The default ranking suits a course or a learner badly | A path that feels wrong | The course sets weights, the learner picks a preset, and `school path --explain --weights` lets an author try weights first |
| Weights that make the path hard to predict | A learner surprised by what comes next | Every reason names the feature that decided it; presets are few and said in words |

_Table 9.1. Risks of a learning path. Each falls back to today's behaviour or to a setting someone can change._

In short: the cost is in writing good concepts, a poor graph is no worse than a fixed list, and the gain is measured before it is built.

## 10. Open questions

The maintainer decided Q1 to Q3 on 2026-11-28; they stay in the table so the record of the choice is in one place. Q4 to Q10 have recommendations and are open, to be decided whenever the maintainer chooses ([ADR 10](../adr/0010-no-evidence-gates.md)).

| # | Question | Decision or recommendation |
| --- | --- | --- |
| Q1 | Replace RFC 2 step 3, a model writing each lesson from a curriculum, with assembly from authored concepts? | **Decided, yes** (2026-11-28). RFC 2's status says so |
| Q2 | Opt in explicitly in `course.json`, or infer concept mode from any `needs`? | **Decided: explicitly**, with `"learningPath": { "version": 1 }` (§5.2) |
| Q3 | How is the frontier ranked? | **Decided: by a weighted score** (§5.5), School's defaults favouring in progress, then locality, then author order; the operator, the course and the learner can each change the weights |
| Q4 | Session size: two new concepts, at most six quizzes with review, as policy `path/v1` and not part of the format? | Yes |
| Q5 | Should a faded or missed need ever hold back what depends on it? | No: met is a milestone and never reversed by learning (§5.3) |
| Q6 | Is "concept" the right word for a learner to read? | Keep "concept" in the format and the docs; the voice reference decides the page's word |
| Q7 | Should mastery weigh a probe answer differently from a first try after teaching? | Not now: record `probe` in the snapshot, and decide when the maintainer wants it to count differently |
| Q8 | Is testing out opt-in per course (**Answer first when I can**), with teaching first by default? | Yes (§5.8) |
| Q9 | Should a course be able to limit which presets its learners see, as RFC 12 lets a course limit teaching styles? | No: a course sets default weights; the learner may always choose any preset (C4) |
| Q10 | Are the three presets of Table 5.11 the right ones, and should a learner ever set raw weights? | These three to start; raw weights only through the CLI, for authors |

_Table 10.1. Decisions and open questions. Q3's decision is what made the weights a setting rather than a debate about one ranking._

In short: the direction, the opt-in and the ranking are decided; the rest are smaller choices with recommendations.

## 11. Decision

Partly decided, on 2026-11-28, by the maintainer. Q1: a learning path replaces RFC 2 step 3, and RFC 2 says so. Q2: courses opt in explicitly. Q3: the frontier is ranked by a weighted score whose weights School, the operator, the course and the learner can each set, which the maintainer proposed in answer to the ranking question. [ADR 10](../adr/0010-no-evidence-gates.md) removed v0.2.0's wait for M5's study, so the tasks in §7 can be filed now. Q4 to Q10 are open. The decisions are recorded on flyingrobots/school#433.

On 2026-11-29 the maintainer's delegate decided three points found while writing task 0's test plan, recorded on flyingrobots/school#450. First, a concept with a quiz added (Table 5.16) gets the In progress reason, not "new in this concept", which the scheduler's inputs cannot derive. Second, a concept tested out with a weak answer gets its teaching through the remediation part once that quiz is due (Tables 5.12 and 5.15), rather than "the next time it is planned", which a Waiting concept never is. Third, **Open up the most** sets `inProgress` 10, `locality` 0, `unlocks` 4 and `reach` 4 (Table 5.11), so it keeps started work first: Table 5.8's `inProgress` exists so work that can be finished now comes first, and a learner choosing breadth should not strand what they started.

## Appendix A: Review response

Three external reviews of v0.1.0 arrived on 2026-11-28. All three said ENHANCE: approve the direction (assemble, don't generate), revise the semantics before implementation. None checked its claims against the repository; v0.2.0 did (§3), and two of v0.1.0's own reuse claims turned out wrong. The tables below list every finding and what became of it. Review 1 is the long review with ratings, review 2 the one with numbered MUSTs and a shadow-path idea, review 3 the short one with goal cones.

| Finding | Reviews | Outcome |
| --- | --- | --- |
| Q1: assemble, don't generate | 1, 2, 3 | Kept, and decided by the maintainer in v0.3.0. v0.2.0 split it into Q1a and Q1b as review 2 suggested; Q1b, waiting for M5, was dropped under ADR 10 |
| Explicit opt-in instead of inferring it from `needs` | 1, 2 | Adopted as `learningPath: { version: 1 }` (§5.2). Review 3 preferred inference with a clearer error; not adopted, since one local key changing every quiz's rules is the surprise to avoid. Review 2's `format: 2` alternative was not adopted: the format versions the block language, and the path is an optional contract within it |
| Met versus retention; is met monotonic? | 1, 2 | Adopted: met is a milestone that only a course revision can reverse (§5.3) |
| Rank rule 1 serves a settling concept that cannot settle today | 1, 2 | Adopted, verified against the 20-hour delay: the five classes (Table 5.7), with settling quizzes returning through due review |
| A goal, or drop the "5 vs 3" claim | 1, 2, 3 | Adopted (§5.4) |
| An evaluation context; "same record, same session" is false | 1, 2 | Adopted: the scheduler's inputs (Listing 5.4) and the plan record (§5.7). Review 1 assumed a stored plan could be recomputed; it cannot, because mastery does not read as of a `seq`, and §5.7 says so |
| Empty frontier and completion | 1, 2 | Adopted (§5.12) |
| A quiz shown twice through review and `ref` | 1, 2 | Adopted (§5.6); the code already excludes a page's own quizzes from review, and assembly drops later repeats |
| Ideas and variants, not raw quizzes | 1, 2 | Adopted (§5.13), with RFC 12's work still to build |
| Course revisions and migration | 1, 2 | Adopted (§5.9) and in task 9's acceptance |
| One-pass complexity and the sparse-graph fallback were overclaimed | 1 | Adopted: closures at load, Table 5.3's limits; dropping "opens the most" makes the fallback true |
| Stronger acceptance tests | 1 | Adopted (Table 7.2) |
| Contradictory frontmatter status | 1 | Fixed |
| Testing out lets a guess skip teaching for good | 2 | Adopted with the remediation rule (§5.8). Review 2's alternative, at least two quizzes per concept to test out, was not adopted: it pushes authors to add quizzes for the rule's sake |
| Record the probe in the snapshot | 2 | Adopted (Table 5.15); weighting left to Q7 |
| Testing out folded by default ambushes beginners | 3 | Adopted: teaching first by default, answer first by choice (§5.8) |
| The `school:path` encounter's lifecycle | 3 | Adopted, and found to be a real defect: resume keys on the written page, so a replan would start a new encounter (§5.6) |
| Prose-only sections | 2, 3 | Adopted as rule 10, a note, and `ref` composition (§5.2). Review 2's warning on concepts with fewer than two quizzes was not adopted, for the reason above |
| Rank by locality, not breadth | 2, 3 | Adopted as School's default weights (Table 5.9). Review 1's alternative, distinct unmet descendants, is the `reach` feature, weight 0 by default and on in the **Open up the most** preset (v0.3.0) |
| Quiz-count cap on session size | 2, 3 | Adopted in `path/v1` (Table 5.12). Review 1's study budget is out of scope until there is data |
| Structured reasons, rendered into words | 1 | Adopted (Listing 5.5) |
| A pure scheduler apart from page assembly | 1 | Adopted (§5.5) |
| Transitive-redundancy warning | 3 | Adopted as rule 9 |
| The authoring contract for concepts | 1 | Adopted (§5.14) |
| Don't lean on Taskalisk for ranking | 2 | Adopted: the analogy now holds for structure only (§5.5) |
| Figure and table disagree (16 nodes, 22 concepts) | 2 | Fixed: Back to School has 20 teaching sections and 7 Practice sections; the figure reads 16 concepts, and Table 5.17 uses 16 |
| Shadow path and `school path --explain` | 2 | `school path --explain` adopted (task 5). Shadow plans were adopted in v0.2.0 and removed in v0.3.0 under ADR 10: with no course data, they would have measured nothing |
| Don't file tasks 2 to 4 before M5 | 2 | Adopted in v0.2.0 as staging; reversed in v0.3.0 by ADR 10, which drops every wait for study |
| Encounters must carry the course | 2 | Verified: they do (§5.6) |
| Graph picture, counterfactual previews, placement sweeps, interleaving, curriculum report, replaying policies, "as above" lint, `school check --graph` | 1, 2, 3 | Kept as later ideas (§8) |

_Table A.1. Every finding in the three reviews and its outcome. Where reviews disagreed, the row says which way v0.2.0 went and why._

In short: every MUST was adopted or answered with a verified reason, and the ideas not built now are listed in §8 rather than dropped.
