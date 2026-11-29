# Learning path test plan

The contract ledger for the learning path of [RFC 14](../../rfc/0014-learning-path.md), written before any code as its task 0 (flyingrobots/school#447). Every case is **planned**: none is implemented yet, and each names the RFC 14 task (Table 7.1) whose pull request proves it, then gains its real test name there. Task 2's cases are contract cases in `server/contract/learning-record.ts`, on PGlite and on Postgres through `Bun.SQL`, as the [mastery test plan](../mastery/test-plan.md) runs them. Task 3's are unit cases of the pure scheduler with no database. Task 4's are contract and SQL-level cases on the record. Tasks 6 to 8 are browser tests in `web/test/`. Task 1's format cases live in the [course format test plan](../course-format/test-plan.md); this page holds only the one witness Table 7.2 gives task 1. Every oracle is exact: a class, an ordered list of ids, a score to two places with its arithmetic, or a stored field.

## Contents

1. [Fixtures](#fixtures)
2. [Met and retention](#met-and-retention)
3. [Classes and the frontier](#classes-and-the-frontier)
4. [The goal](#the-goal)
5. [Features and scores](#features-and-scores)
6. [Weights, layers and presets](#weights-layers-and-presets)
7. [The plan's parts](#the-plans-parts)
8. [Course revisions](#course-revisions)
9. [The path session](#the-path-session)
10. [Testing out](#testing-out)
11. [Empty frontiers and completion](#empty-frontiers-and-completion)
12. [The plan record](#the-plan-record)
13. [Readings this plan fixes](#readings-this-plan-fixes)
14. [Coverage of RFC 14](#coverage-of-rfc-14)

## Fixtures

Every case runs on one of three concept graphs and on a record written at fixed clocks. The golden graph is RFC 14 Figure 5.1, Back to School's sections read as 16 concepts. A diamond with a chain beside it covers the graph edges, and a graph with no needs covers the sparse case. Each concept's quizzes are fixture ids, not the shipped course's: task 9 decides which real quiz each concept owns.

| # | Concept id | Title | Needs | `authorOrder` |
| --- | --- | --- | --- | --- |
| 0 | `finding-home` | The home page | none | 15/15 = 1 |
| 1 | `finding-course` | A course and its lessons | `finding-home` | 14/15 = 0.9333 |
| 2 | `finding-lesson` | A lesson | `finding-course` | 13/15 = 0.8667 |
| 3 | `answers-verdict` | Who decides | `finding-lesson` | 12/15 = 0.8 |
| 4 | `answers-kept` | Kept for good | `answers-verdict` | 11/15 = 0.7333 |
| 5 | `explain-block` | The explain block | `finding-lesson` | 10/15 = 0.6667 |
| 6 | `explain-feedback` | Reading the feedback | `explain-block` | 9/15 = 0.6 |
| 7 | `holding-first-try` | What counts | `answers-verdict` | 8/15 = 0.5333 |
| 8 | `holding-measure` | Stability and strength | `holding-first-try` | 7/15 = 0.4667 |
| 9 | `holding-states` | Four states | `holding-measure` | 6/15 = 0.4 |
| 10 | `review-which` | Which questions come back | `holding-states` | 5/15 = 0.3333 |
| 11 | `review-where` | Where you meet them | `review-which`, `finding-lesson` | 4/15 = 0.2667 |
| 12 | `tools-around` | Reference, slides, reading aloud, settings | `finding-lesson` | 3/15 = 0.2 |
| 13 | `making-folder` | The folder | `finding-course` | 2/15 = 0.1333 |
| 14 | `making-blocks` | Blocks | `making-folder`, `answers-verdict`, `explain-block` | 1/15 = 0.0667 |
| 15 | `making-check` | Checking it | `making-blocks` | 0/15 = 0 |

_Table 1. Fixture F, Figure 5.1 as data. The ids are the course's own section ids, except `tools-around`, which stands for the four merged sections. Each concept owns two quizzes, `<concept>-q1` and `<concept>-q2`. Order is lesson file order, then position, so `authorOrder` is (15 − #) / 15. `review-where`'s need on `finding-lesson` is already implied through `review-which`, so task 1's rule 9 warns on it; the warning leaves the graph as drawn._

The small graphs and the records follow. A record is a list of first tries at fixed times; each answer gets the next `seq` in the order listed. Unless a row says otherwise, every encounter has `aid_tracking` 1 and no exposure, so a right first try is clean.

| Name | What it is |
| --- | --- |
| D | Concepts `a`, `b`, `c`, `d`, `e`, `f`, `g`, `h` in that author order (N = 8, so `authorOrder` is (7 − index) / 7: 1, 0.8571, 0.7143, 0.5714, 0.4286, 0.2857, 0.1429, 0). `b` and `c` need `a`; `d` needs `b` and `c`; `e` needs nothing; `f` needs `e`, `g` needs `f`, `h` needs `g`. Each owns one quiz, `<concept>-q`. Met means its quiz was answered cleanly once |
| P | Concepts `p1`, `p2`, `p3`, `p4`, none with needs (`authorOrder` 1, 0.6667, 0.3333, 0). `p2` owns four quizzes, `p2-q1` to `p2-q4`; the others own two each |
| T0 | `2026-01-05T09:00:00Z`. The delay is `REVIEW_DELAY_MS`, 20 hours (`server/core/school.ts`); review takes at most `REVIEW_LIMIT`, 3 |
| "put right" | A wrong first try followed one minute later by a right answer in the same encounter. The episode's last answer is the right one |
| R0 | No answers |
| RS2 | Clean first tries one minute apart from T0: `finding-home-q1` at T0, `finding-home-q2` T0+1m, `finding-course-q1` +2m, `finding-course-q2` +3m, `finding-lesson-q1` +4m, `finding-lesson-q2` +5m, `answers-verdict-q1` +6m, `answers-verdict-q2` +7m. Met, in order: home, course, lesson, verdict |
| RS1 | RS2, then `holding-first-try-q1` clean at T0+8m and `holding-first-try-q2` at T0+9m. Met, in order: home, course, lesson, verdict, first try |
| RS3 | RS2, then `explain-block-q1` clean at T0+8m (`explain-block-q2` never answered) |
| RS4 | RS2, then `answers-kept-q1` clean at T0+8m and `answers-kept-q2` wrong at T0+9m, put right at T0+10m |
| RS5 | RS2, then `explain-block-q1` wrong at T0+8m, put right at T0+9m |
| RL | Clean first tries for home, course and lesson as in RS2 (T0 to T0+5m); then `answers-verdict-q1` wrong at T0+6m, put right at T0+7m; `answers-verdict-q2` clean at T0+8m |
| RD | RL's first six answers, then `holding-first-try-q1` clean at T0+6m and `holding-first-try-q2` at T0+7m, in a lesson opened directly. `answers-verdict` is never answered |
| RT | RS2; then `answers-kept` served folded with `"probe": true`, `answers-kept-q1` clean at T0+1h and `answers-kept-q2` at T0+1h+1m, before its teaching was opened; then, in a lesson encounter, `answers-kept-q1` wrong at T0+2h, put right at T0+2h+1m |

_Table 2. The small graphs, the clock and the records. A strength is RFC 5's: one clean answer has stability one day, so its strength is exactly 0.5 one day later and faded 1 ms after that._

In short: one golden graph from the RFC, two small graphs for the edges, and named records that every oracle below is computed from.

## Met and retention

Met and retention are task 2's: `firstSettledSeq` in `school.mastery`, met per concept, and retention as `school.mastery_rollup` with the concept's id as the group's key. The oracle is RFC 14 §5.3 and Tables 5.4 and 5.5, read against `server/db/migrations/0011_mastery.sql` (`settled`: no weak episode, or a clean episode whose first try came at least the delay after the latest weak episode's **last** answer) and `0013_mastery_rollup.sql` (not started, settling, holding, faded). A concept's single retention word, where a row gives one, is the weakest state present in `choosePitch`'s order (`server/core/explain-pitch.ts`): settling, then not started, then faded, then holding.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-1 | Golden: a clean first episode | RS2: `finding-home-q1`'s `firstSettledSeq` is the seq of its T0 answer; `settled` true | 2 | planned |
| PATH-2 | Weak, then clean after the delay from the episode's last answer (edge; mutant: measured from the first try) | RL, then `answers-verdict-q1` clean at T0+20h+7m: `firstSettledSeq` is that answer's seq. Instead clean at T0+20h+7m − 1 ms: null. Instead clean at T0+20h+6m (20 hours after the wrong first try, 19h59m after the last answer): null | 2 | planned |
| PATH-3 | It never moves later (known failure mode: met reversing) | RS2, then `finding-home-q1` wrong at T0+1d+1m, put right at T0+1d+2m, then clean at T0+1d+22h+2m: `firstSettledSeq` is the T0 answer's seq at every point; `settled` is false from T0+1d+1m until the last answer, then true | 2 | planned |
| PATH-4 | Unknown aid | A right first try at T0 in an encounter with `aid_tracking` null: null. Then a clean first try at T0+20h in a tracked encounter: that answer's seq | 2 | planned |
| PATH-5 | Aided | A right first try at T0 after an exposure to the block in that encounter: null. Then clean at T0+20h: that answer's seq | 2 | planned |
| PATH-6 | A clean answer too soon, then weak again (mutant: any clean after any weak) | Wrong at T0, put right T0+1m; clean at T0+10h; wrong at T0+12h, put right T0+12h+1m; clean at T0+32h+1m: `firstSettledSeq` is the T0+32h+1m answer's seq, not the T0+10h one | 2 | planned |
| PATH-7 | Never answered, and another course (edge) | A quiz never answered: null and `settled` false. A quiz answered cleanly only in another course: null | 2 | planned |
| PATH-8 | Order is `seq` (known failure mode) | Two episodes whose `at` is out of step with their `seq`: "first" and "after" follow `seq`, as MA-6 | 2 | planned |
| PATH-9 | Random histories agree with `settled` (fuzz) | Seeded (`SCHOOL_TEST_SEED`): 40 random histories of up to 12 first tries of every kind over 3 days. `firstSettledSeq` equals the seq of the first first try after which `school.mastery` over that prefix says `settled`, or null if none does; `settled` now implies it is not null | 2 | planned |
| PATH-10 | Table 5.5 row 1: every quiz clean, first time | RS2, then `answers-kept-q1` clean at T0+8m and `answers-kept-q2` at T0+9m: `answers-kept` met, met at the T0+9m answer's seq. Rollup at T0+1h: quizzes 2, holding 2, others 0 (Holding). Class Met, so it is off the frontier | 2, 3 | planned |
| PATH-11 | Table 5.5 row 2: one quiz wrong first time | RL at T0+1h: `answers-verdict` not met; rollup quizzes 2, settling 1, holding 1 (Still settling); class Waiting; `answers-kept` and `holding-first-try` Blocked; due review empty. At T0+20h+7m: due review is [`answers-verdict-q1`, `due-review/wrong-first-try`]. Both times new concepts are [`explain-block`, `tools-around`] (PATH-25) | 2, 3 | planned |
| PATH-12 | Row 2, then settled: the dependents stop waiting | RL, then `answers-verdict-q1` clean at T0+20h+7m: `answers-verdict` met; `answers-kept` and `holding-first-try` Ready; at T0+20h+8m new concepts are [`answers-kept`, `holding-first-try`] with RS2's scores, 4.73 and 4.53 (PATH-33) | 2, 3 | planned |
| PATH-13 | Table 5.5 row 3: a met concept's quiz fades | RS2. At T0+1d exactly: `finding-home` rollup holding 2 (strength exactly 0.5 is holding). At T0+1d+1ms: holding 1, faded 1 (Ready for another look); still met; due review is [`finding-home-q1`, `due-review/faded`]; `finding-course` still met, and new concepts are RS2's [`answers-kept`, `holding-first-try`] | 2, 3 | planned |
| PATH-14 | Table 5.5 row 4: a met concept's quiz answered wrong on review | RS2, then `finding-home-q1` wrong at T0+1d+1m, put right T0+1d+2m. `finding-home` still met. Rollup at T0+1d+3m: settling 1, faded 1 (Still settling). Due review at T0+1d+3m: [`finding-home-q2`, `finding-course-q1`], both faded (`finding-course-q2`, refreshed at T0+3m, is at exactly 0.5). At T0+1d+20h+2m − 1 ms: [`finding-home-q2`, `finding-course-q1`, `finding-course-q2`], all faded. At T0+1d+20h+2m, 20 hours after the wrong episode's last answer: [`finding-home-q1` wrong-first-try, `finding-home-q2` faded, `finding-course-q1` faded]. At both instants new concepts are [`answers-kept`] (3 + 2 = 5; a second, 2 more, would make 7) | 2, 3 | planned |
| PATH-15 | Table 5.5 row 5: the same, for a concept met by testing out | See PATH-56: the remediation part offers `answers-kept` | 3, 7 | planned |
| PATH-16 | Retention reads owned quizzes only | RS2 with `answers-kept` also placing `{ "ref": "holding-first-try-q1" }`: the `answers-kept` group holds `answers-kept-q1` and `answers-kept-q2` only (quizzes 2) | 2 | planned |
| PATH-17 | Variants of one idea (Table 7.2) | Once flyingrobots/school#414 builds `variantOf`: a concept with quizzes `v1`, `v2` (`variantOf` `v1`) and `w`. `v1` and `w` clean: met. Adding `v3` (`variantOf` `v1`): still met. Adding a new idea `x`: In progress. Until then this case cannot run | 2 | planned; needs flyingrobots/school#414 |

_Table 3. Met and retention. Every row of Table 5.5 has a case, and every way a first try can be weak is held to the settled rule it shares with due review._

In short: met is fixed by the first time each quiz settles, it never moves later, and retention is the rollup over the concept's own quizzes.

## Classes and the frontier

Classes are task 3's: each concept is in exactly one of Table 5.7's five classes at evaluation time, and the frontier is every Ready or In progress concept in the goal's scope, in rank order. Met is read first, so a concept met before its needs is Met, not Blocked (§5.10). Scores and their arithmetic are in [Features and scores](#features-and-scores).

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-18 | Golden: nothing answered | F, R0: `finding-home` Ready; the other 15 Blocked; frontier [`finding-home`], features {inProgress 0, locality 0, authorOrder 1, unlocks 1, reach 1}, score 1 × 1 = 1.00; plan new [`finding-home`], review [], remediation [] | 3 | planned |
| PATH-19 | Golden: four concepts met | F, RS2 at T0+1h: Met `finding-home`, `finding-course`, `finding-lesson`, `answers-verdict`; Ready `answers-kept`, `explain-block`, `holding-first-try`, `tools-around`, `making-folder`; Blocked the other seven. The ranked frontier is PATH-33's | 3 | planned |
| PATH-20 | In progress ranks first | F, RS3 at T0+1h: `explain-block` In progress, score 8 × 1 + 4 × 0.5 + 1 × 0.6667 = 10.67; ranked [`explain-block` 10.67, `answers-kept` 4.73, `holding-first-try` 4.53, `tools-around` 2.20, `making-folder` 1.47]; plan new [`explain-block`, `answers-kept`]; `explain-block`'s `top` is `inProgress` | 3 | planned |
| PATH-21 | Independent branches: Waiting does not hold the slot (Table 7.2) | F, RS4 at T0+1h: `answers-kept` Waiting. Ranked [`holding-first-try` 4 × 1 + 0.5333 = 4.53, `explain-block` 4 × 0.5 + 0.6667 = 2.67, `tools-around` 4 × 0.5 + 0.2 = 2.20, `making-folder` 4 × 0.3333 + 0.1333 = 1.47]; new [`holding-first-try`, `explain-block`]. At T0+20h+10m: review [`answers-kept-q2`], `answers-kept` still Waiting, new the same (1 + 2 + 2 = 5 quizzes) | 3 | planned |
| PATH-22 | Waiting covers a weak quiz that is due (edge) | F, RL at T0+20h+7m: `answers-verdict` has every quiz answered and its weak quiz due. Class Waiting, not Ready or In progress; it is in review, not in new | 3 | planned |
| PATH-23 | Met before its needs (direct lesson navigation) | F, RD at T0+1h: `holding-first-try` Met though `answers-verdict` is not; `answers-verdict` Ready; `holding-measure` Ready, since its one need is met. Ranked [`holding-measure` 4 × 1 + 0.4667 = 4.47, `answers-verdict` 4 × 0.5 + 0.8 = 2.80, `explain-block` 4 × 0.5 + 0.6667 = 2.67, `tools-around` 4 × 0.5 + 0.2 = 2.20, `making-folder` 4 × 0.3333 + 0.1333 = 1.47]; new [`holding-measure`, `answers-verdict`] | 3 | planned |
| PATH-24 | Diamond: D is Blocked until both B and C are met, and appears once (Table 7.2) | D, met by clean answers one minute apart. Nothing met: frontier [`a`, `e`]. `a` met: ranked [`b` 4 × 1 + 0.8571 = 4.86, `c` 4 × 1 + 0.7143 = 4.71, `e` 0.4286 = 0.43], `d` Blocked, new [`b`, `c`]. `a`, `b` met: `d` Blocked; ranked [`c` 4 × 0.5 + 0.7143 = 2.71, `e` 0.43]. `a`, `b`, `c` met: frontier [`d`, `e`] with `d` once; `d` 4 × 1 + 0.5714 = 4.57, `metNeeds` [`b`, `c`], `lastMet` `c` | 3 | planned |
| PATH-25 | Waiting with dependents | F, RL at T0+1h: ranked [`explain-block` 4 × 1 + 0.6667 = 4.67, `tools-around` 4 × 1 + 0.2 = 4.20, `making-folder` 4 × 0.5 + 0.1333 = 2.13]; new [`explain-block`, `tools-around`]; `answers-kept` and `holding-first-try` on no list | 3 | planned |

_Table 4. Classes and the frontier. Each of Table 5.7's five classes is reached, and the diamond, the waiting branch and direct navigation each have a case._

In short: Met first, then Blocked, then Ready, In progress or Waiting by what has been answered, and only Ready and In progress concepts in scope take a slot.

## The goal

The goal's scope is task 3's: the ancestor closure through `needs`, computed when the course loads (Table 5.6, §5.4). Due review is never limited by the goal. Storing the goal is task 4's.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-26 | Closures (golden; known failure mode: a concept counted twice through two paths) | F: `making-check`'s closure is [`finding-home`, `finding-course`, `finding-lesson`, `answers-verdict`, `explain-block`, `making-folder`, `making-blocks`, `making-check`], 8 of 16. `finding-home`'s is [`finding-home`]. `review-where`'s is [`finding-home`, `finding-course`, `finding-lesson`, `answers-verdict`, `holding-first-try`, `holding-measure`, `holding-states`, `review-which`, `review-where`], with `finding-lesson` once though two paths reach it. D: `d`'s is [`a`, `b`, `c`, `d`] | 3 | planned |
| PATH-27 | A goal, nothing answered | F, R0, goal `making-check`: frontier [`finding-home`]; plan new [`finding-home`] | 3 | planned |
| PATH-28 | A goal leaves out what it does not need (Table 7.2) | F, RS2 at T0+1h, goal `making-check`: frontier [`explain-block`, `making-folder`]; `answers-kept`, `holding-first-try` and `tools-around` are Ready but out of scope. Scores 2.67 and 1.47 as PATH-33; unlocks 0 and 0 (the largest is 0); reach 1 and 1 (2 each: `making-blocks`, `making-check`). Plan new [`explain-block`, `making-folder`] | 3 | planned |
| PATH-29 | Due review still comes from the whole course (Table 7.2) | F, RS2, then `answers-verdict-q1` wrong at T0+10m, put right T0+11m; at T0+20h+11m, goal `making-folder` (scope `finding-home`, `finding-course`, `making-folder`): review [`answers-verdict-q1` wrong-first-try], though `answers-verdict` is out of scope; new [`making-folder`]. With no goal at the same time: the same review, new [`answers-kept`, `holding-first-try`] | 3 | planned |
| PATH-30 | The latest goal is the goal | Two `school.path_goals` rows for one course, `making-check` then `complete-course`: the current goal is `{ "kind": "complete-course" }` | 4 | planned |

_Table 5. The goal. The closure is checked on a diamond-shaped path, and the review witness uses a quiz the goal leaves out._

In short: a goal cuts new study to its ancestor closure and leaves due review alone.

## Features and scores

The features and their default weights are task 3's (Tables 5.8 and 5.9). Each feature is computed by its definition in [Readings this plan fixes](#readings-this-plan-fixes); a score is the weighted sum, rounded to two places for ranking and for the plan. Table 6 gives every feature of the golden frontier, so the score cases can cite it.

| Concept | inProgress | locality | authorOrder | unlocks | reach |
| --- | --- | --- | --- | --- | --- |
| `answers-kept` | 0 | 1 / (1 + 0) = 1 | 0.7333 | 0 / 1 = 0 | 0 / 4 = 0 |
| `explain-block` | 0 | 1 / (1 + 1) = 0.5 | 0.6667 | 1 / 1 = 1 (`explain-feedback`) | 3 / 4 = 0.75 (`explain-feedback`, `making-blocks`, `making-check`) |
| `holding-first-try` | 0 | 1 / (1 + 0) = 1 | 0.5333 | 1 / 1 = 1 (`holding-measure`) | 4 / 4 = 1 (`holding-measure`, `holding-states`, `review-which`, `review-where`) |
| `tools-around` | 0 | 1 / (1 + 1) = 0.5 | 0.2 | 0 | 0 |
| `making-folder` | 0 | 1 / (1 + 2) = 0.3333 | 0.1333 | 0 / 1 = 0 (`making-blocks` still needs `explain-block`) | 2 / 4 = 0.5 (`making-blocks`, `making-check`) |

_Table 6. Every feature of the RS2 frontier. k for `explain-block` and `tools-around` is 1, because `answers-verdict` was met after `finding-lesson`; for `making-folder` it is 2 (`finding-lesson`, `answers-verdict` after `finding-course`)._

The cases below hold each feature and the default score to these values.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-31 | Features on the golden frontier | F, RS2 at T0+1h: every value in Table 6, to four places | 3 | planned |
| PATH-32 | Default weights (Table 5.9) | With no other layer, the resolved weights are inProgress 8, locality 4, authorOrder 1, unlocks 0, reach 0, each from `school` | 3 | planned |
| PATH-33 | Golden: default scores | F, RS2 at T0+1h: `answers-kept` 4 × 1 + 1 × 0.7333 = 4.73; `holding-first-try` 4 × 1 + 0.5333 = 4.53; `explain-block` 4 × 0.5 + 0.6667 = 2.67; `tools-around` 4 × 0.5 + 0.2 = 2.20; `making-folder` 4 × 0.3333 + 0.1333 = 1.47. Ranked in that order; plan new [`answers-kept`, `holding-first-try`], 4 quizzes; both `top` `locality`; `answers-kept`'s `metNeeds` [`answers-verdict`], `lastMet` `answers-verdict` | 3 | planned |
| PATH-34 | Listing 5.5's concept | F, RS1 at T0+1h: `holding-measure` features {0, 1, 0.4667, 1, 1}, score 4 × 1 + 0.4667 = 4.47, the score in Listing 5.5 (the listing's unlocks 0.5 and reach 0.33 are illustrative and come from another record). Ranked [`holding-measure` 4.47, `answers-kept` 4 × 0.5 + 0.7333 = 2.73, `explain-block` 4 × 0.3333 + 0.6667 = 2.00, `tools-around` 4 × 0.3333 + 0.2 = 1.53, `making-folder` 4 × 0.25 + 0.1333 = 1.13]; new [`holding-measure`, `answers-kept`] | 3 | planned |
| PATH-35 | Locality: the most recently met need (mutant: the first or last need as written) | D with `a`, `c`, `b` met in that order: `d`'s `lastMet` is `b`, locality 1, score 4 × 1 + 0.5714 = 4.57 (taking `c`, the last need as written, would give k 1 and 2.57) | 3 | planned |
| PATH-36 | Locality counts concepts met on other branches | D with `a`, `e`, `b` met in that order: `c` k 2 (`e`, `b`), 4 × 0.3333 + 0.7143 = 2.05; `f` k 1 (`b`), 4 × 0.5 + 0.2857 = 2.29. Ranked [`f`, `c`]; new [`f`, `c`] | 3 | planned |
| PATH-37 | Unlocks and reach count distinct concepts (mutant: counting `d` once per path) | D, nothing met: `a` unlocks 2 (`b`, `c`) / 2 = 1, reach 3 (`b`, `c`, `d`) / 3 = 1; `e` unlocks 1 / 2 = 0.5, reach 3 (`f`, `g`, `h`) / 3 = 1. Counting `d` twice would give `a` 4 and `e` 0.75 | 3 | planned |
| PATH-38 | Locality 0 with no needs; authorOrder over the whole course; one concept | P, R0: every locality 0. RS2: authorOrder divides by 15, the course's concepts less one, not by the frontier's size. A course of one concept: authorOrder 1, score 1.00 | 3 | planned |
| PATH-39 | A sparse graph follows the author's order (Table 7.2) | P, R0: ranked [`p1` 1.00, `p2` 0.67, `p3` 0.33, `p4` 0.00]; new [`p1`, `p2`], 2 + 4 = 6 quizzes. P with `p3-q1` clean at T0: `p3` In progress, 8 + 0.3333 = 8.33; ranked [`p3`, `p1`, `p2`, `p4`]; new [`p3`, `p1`] | 3 | planned |
| PATH-40 | Identical inputs, identical plans (Table 7.2) | F, RS2 at T0+1h, scheduled twice, the second time with every input map's keys inserted in reverse: the two plans' canonical JSON is byte for byte the same | 3 | planned |

_Table 7. Features and scores. Each oracle is a number with its arithmetic, so a test that restates the rule cannot pass in its place._

In short: five features from the graph and the record, a weighted sum, two places, and the same plan for the same inputs.

## Weights, layers and presets

The weight layers and presets are task 3's (Tables 5.10 and 5.11), with `SCHOOL_PATH_WEIGHTS` parsed there; course `weights` are checked by task 1, and the learner's preset is stored by task 4. The most specific layer that sets a weight wins, per weight.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-41 | Every layer, the learner choosing **Stay on one thread** (Table 7.2) | Operator `SCHOOL_PATH_WEIGHTS=locality=6,authorOrder=0`, course `"weights": { "reach": 5 }`: resolved `{ "inProgress": { "value": 8, "from": "school" }, "locality": { "value": 6, "from": "operator" }, "authorOrder": { "value": 0, "from": "operator" }, "unlocks": { "value": 0, "from": "school" }, "reach": { "value": 5, "from": "course" } }`. F, RS2: `holding-first-try` 6 × 1 + 5 × 1 = 11.00; `explain-block` 6 × 0.5 + 5 × 0.75 = 6.75; `answers-kept` 6 × 1 = 6.00; `making-folder` 6 × 0.3333 + 5 × 0.5 = 4.50; `tools-around` 6 × 0.5 = 3.00; new [`holding-first-try`, `explain-block`] | 3 | planned |
| PATH-42 | **Follow the author's order** over the same layers (Table 7.2) | Resolved inProgress 8 from `school`, locality 0, authorOrder 6, unlocks 0 and reach 0 from `learner`. F, RS2: `answers-kept` 6 × 0.7333 = 4.40, `explain-block` 6 × 0.6667 = 4.00, `holding-first-try` 6 × 0.5333 = 3.20, `tools-around` 1.20, `making-folder` 0.80; new [`answers-kept`, `explain-block`], the author's order, where the default (PATH-33) puts `holding-first-try` second | 3 | planned |
| PATH-43 | **Open up the most** with School's defaults below (Table 7.2) | Resolved inProgress 10, locality 0, unlocks 4, reach 4 from `learner`; authorOrder 1 from `school`. F, RS2: `holding-first-try` 4 × 1 + 4 × 1 + 0.5333 = 8.53; `explain-block` 4 × 1 + 4 × 0.75 + 0.6667 = 7.67; `making-folder` 4 × 0 + 4 × 0.5 + 0.1333 = 2.13; `answers-kept` 0.7333 = 0.73; `tools-around` 0.2 = 0.20. First is `holding-first-try`, with the most dependents (4), though the default puts `answers-kept` first | 3 | planned |
| PATH-44 | **Open up the most** over the operator and course layers | Resolved inProgress 10, locality 0, unlocks 4, reach 4 (`learner`), authorOrder 0 (`operator`). F, RS2: `holding-first-try` 4 + 4 = 8.00, `explain-block` 4 + 3 = 7.00, `making-folder` 4 × 0.5 = 2.00, `answers-kept` 0.00 and `tools-around` 0.00, tied and in author order; ranked [`holding-first-try`, `explain-block`, `making-folder`, `answers-kept`, `tools-around`] | 3 | planned |
| PATH-45 | **Follow the author's order** keeps the layers' inProgress | F, RS3 with **Follow the author's order**: `explain-block` 8 + 6 × 0.6667 = 12.00, `answers-kept` 4.40, `holding-first-try` 3.20, `tools-around` 1.20, `making-folder` 0.80; new [`explain-block`, `answers-kept`] | 3 | planned |
| PATH-46 | **Open up the most** keeps started work first | F, RS2 with `answers-kept-q1` clean at T0+8m, so `answers-kept` is In progress and has no dependents. **Open up the most**: `answers-kept` 10 × 1 + 1 × 0.7333 = 10.73, first, above `holding-first-try` 4 + 4 + 0.5333 = 8.53, `explain-block` 7.67, `making-folder` 2.13, `tools-around` 0.20; new [`answers-kept`, `holding-first-try`]. A Ready concept scores at most 4 + 4 + 1 = 9 under this preset with School's authorOrder, less than 10 (mutant: the v0.3.0 weights, inProgress 8, locality 1, unlocks 4, reach 6, put `holding-first-try` 11.53 above `answers-kept` 9.73) | 3 | planned |
| PATH-47 | Ties go to the author's order | P, R0, operator `locality=0,authorOrder=0`: every score 0.00; ranked [`p1`, `p2`, `p3`, `p4`]; each `top` is `authorOrder`. With no operator layer, P under **Follow the author's order**: 6.00, 4.00, 2.00, 0.00; under **Open up the most**: 1.00, 0.67, 0.33, 0.00 (unlocks and reach are 0 with no needs); both [`p1`, `p2`, `p3`, `p4`] | 3 | planned |
| PATH-48 | `SCHOOL_PATH_WEIGHTS` is parsed strictly (refusal) | Unset or empty: no operator layer. `locality=6,authorOrder=0`: those two. Each of `locality=11`, `locality=-1`, `locality=6.5`, `speed=1`, `locality=6,locality=2`, `locality = 6` and `locality` is refused: School exits 2 before serving, naming `SCHOOL_PATH_WEIGHTS` and the entry | 3 | planned |
| PATH-49 | The learner's latest preset is theirs | Two `school.path_preferences` rows for one course, **Open up the most** then **Stay on one thread**: the learner layer sets nothing | 4 | planned |

_Table 8. Weights, layers and presets. Every layer sets at least one weight that wins, and every preset is shown changing the order on a graph where it can._

In short: the most specific layer wins per weight, the plan says which layer each weight came from, and each preset changes the order where it can.

## The plan's parts

The plan's three parts and the session size are task 3's (Table 5.12, `path/v1`): review first, then at most one remediation concept, then at most two new concepts, the second only if the session stays within six quizzes. How the parts are filled, where Table 5.12 leaves it open, is in [Readings this plan fixes](#readings-this-plan-fixes).

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-50 | Exactly six quizzes is within the size (edge) | F, RS2 at T0+1d+1m+1ms: review [`finding-home-q1`, `finding-home-q2`], both faded; new [`answers-kept`, `holding-first-try`]; 2 + 2 + 2 = 6 | 3 | planned |
| PATH-51 | Past six, the second concept stops | F, RS2 at T0+1d+2m+1ms: review [`finding-home-q1`, `finding-home-q2`, `finding-course-q1`]; new [`answers-kept`]; 3 + 2 = 5, and 2 more would make 7 | 3 | planned |
| PATH-52 | The second slot does not skip to a smaller concept (mutant) | P, `p3` met at T0 and T0+1m; at T0+1d+1ms: review [`p3-q1`]; ranked [`p1`, `p2`, `p4`]; new [`p1`]: `p2` would make 1 + 2 + 4 = 7, and `p4`, which would fit, is not taken | 3 | planned |
| PATH-53 | Always one new concept when the frontier has one (edge) | P, `p1` met at T0 and T0+1m, `p3` at T0+2m and T0+3m; at T0+3d: review [`p1-q1`, `p1-q2`, `p3-q1`]; new [`p2`], 3 + 4 = 7 quizzes | 3 | planned |
| PATH-54 | Review leaves out planned quizzes before its limit (mutant: limit first) | F, RS5 at T0+3d: due review in order is [`explain-block-q1` wrong-first-try, `finding-home-q1`, `finding-home-q2`, `finding-course-q1`, …]. `explain-block` is In progress (10.67) and first. Review [`finding-home-q1`, `finding-home-q2`, `finding-course-q1`]; new [`explain-block`], since `answers-kept` would make 7. At T0+20h+9m: review [], new [`explain-block`, `answers-kept`], 4 quizzes. Taking the limit first would give 2 review items | 3 | planned |
| PATH-55 | At most three review items | F, RS2 at T0+3d: eight faded quizzes are due; review [`finding-home-q1`, `finding-home-q2`, `finding-course-q1`], lowest strength first | 3 | planned |
| PATH-56 | Remediation, for a concept met by testing out (Table 7.2, Table 5.5 row 5) | F, RT at T0+22h+1m: `answers-kept` met by testing out, `answers-kept-q1` weak and due. Remediation [`answers-kept`]; review [], since `answers-kept-q1` is placed by remediation. Met in order home, course, lesson, verdict, kept, so new are ranked [`holding-first-try` 4 × 0.5 + 0.5333 = 2.53, `explain-block` 4 × 0.3333 + 0.6667 = 2.00, `tools-around` 1.53, `making-folder` 1.13]; new [`holding-first-try`, `explain-block`]; 2 + 2 + 2 = 6 | 3, 7 | planned |
| PATH-57 | Remediation waits until the quiz is due (edge) | F, RT at T0+22h+1m − 1 ms: remediation [], review [], new [`holding-first-try`, `explain-block`] | 3 | planned |
| PATH-58 | No remediation for a concept met with its teaching | RT, but `answers-kept` served unfolded with no probe: at T0+22h+1m remediation []; review [`answers-kept-q1` wrong-first-try]; new [`holding-first-try`, `explain-block`]. The same when only `answers-kept-q1` was settled in a probe and `answers-kept-q2` after its teaching | 3, 7 | planned |
| PATH-59 | At most one remediation concept | RS2; `answers-kept` probed clean at T0+1h and T0+1h+1m, `holding-first-try` at T0+1h+2m and +3m; `answers-kept-q1` wrong at T0+2h, put right +1m; `holding-first-try-q1` wrong at T0+2h+2m, put right +3m. At T0+22h+3m: remediation [`answers-kept`], whose quiz is first in due review's order; review [`holding-first-try-q1`]; new [`holding-measure`] (4 × 1 + 0.4667 = 4.47), since `explain-block` (4 × 0.25 + 0.6667 = 1.67) would make 1 + 2 + 2 + 2 = 7 | 3 | planned |

_Table 9. The plan's parts. The session size is held at six, at seven, at the first slot and at the second, and review's exclusion is held before its limit._

In short: review, then one remediation concept when one is due, then new concepts by rank within six quizzes, never fewer than one.

## Course revisions

How a revision is read is §5.9 (Table 5.16): history is judged against the snapshot it was served with, and current state is derived from the current course. Met per concept is task 2's, the frontier task 3's, and task 9 proves that a regrouping keeps retention.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-60 | A quiz added to a met concept (Table 7.2) | F, RS1, then `answers-verdict-q3` added to `answers-verdict`: `answers-verdict` In progress; `holding-first-try` still Met; `answers-kept` Blocked. Ranked [`answers-verdict` 8 + 4 × 0.5 + 0.8 = 10.80, `holding-measure` 4.47, `explain-block` 4 × 0.5 + 0.6667 = 2.67, `tools-around` 2.20, `making-folder` 4 × 0.3333 + 0.1333 = 1.47]; new [`answers-verdict`, `holding-measure`], 3 + 2 = 5 quizzes | 2, 3, 9 | planned |
| PATH-61 | A quiz moves to another concept | F, RS2, then `answers-verdict-q2` moved into `answers-kept`: `answers-verdict` still met (met at `answers-verdict-q1`'s seq); `answers-kept` In progress, 8 + 4 + 0.7333 = 12.73, first; rollup for `answers-kept` at T0+1h quizzes 3, holding 1, not started 2; new [`answers-kept`, `holding-first-try`], 3 + 2 = 5 | 2, 3 | planned |
| PATH-62 | A need added to a met concept | F, RS1, then `answers-kept` added to `holding-first-try`'s needs: `holding-first-try` still Met; the ranked list, the scores and the new concepts are PATH-34's. Only reach moves, at weight 0: `answers-kept` 4 / 4 = 1 (now through `holding-first-try`), `holding-measure` 3 / 4 = 0.75, `explain-block` 0.75, `making-folder` 2 / 4 = 0.5 | 3 | planned |
| PATH-63 | A need removed | F, RS2, then `holding-first-try` removed from `holding-measure`'s needs: `holding-measure` Ready, locality 0, score 1 × 0.4667 = 0.47; ranked [`answers-kept` 4.73, `holding-first-try` 4.53, `explain-block` 2.67, `tools-around` 2.20, `making-folder` 1.47, `holding-measure` 0.47] | 3 | planned |
| PATH-64 | A choice's correct answer changes under the same id | RS2, then `answers-verdict-q1`'s correct choice changed: its answer keeps `correct` from its snapshot; `firstSettledSeq` unchanged; `answers-verdict` still met | 2 | planned |
| PATH-65 | A concept deleted | F, RS2, then `answers-kept` and its quizzes deleted: 15 concepts, so authorOrder is (14 − #) / 14. Ranked [`holding-first-try` 4 + 8/14 = 4.57, `explain-block` 2 + 10/14 = 2.71, `tools-around` 2 + 3/14 = 2.21, `making-folder` 4/3 + 2/14 = 1.48]; new [`holding-first-try`, `explain-block`]. A stored plan that named `answers-kept` still names it | 3, 4 | planned |

_Table 10. Course revisions. Each row of Table 5.16 that changes current state has a case; the refusal of a need on a deleted concept is task 1's rule 2._

In short: only new material can reopen a concept, and the past keeps the ids it was served with.

## The path session

The path session is task 6's (Table 5.13): a page with id `school:path` assembled from the plan and opened through `school.open_lesson_encounter` with a written key that does not depend on the plan. Each case checks the stored snapshot, the encounter and the plan rows; copy is checked against the voice reference, not here.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-66 | Golden: the page as assembled | F, RS4 at T0+20h+10m: the encounter's lesson is `school:path`; the snapshot's children are a `school:review` section holding `answers-kept-q2`, then `holding-first-try`, then `explain-block`, each section as written | 6 | planned |
| PATH-67 | Review and a planned concept own the same quiz (Table 7.2) | F, RS5 at T0+20h+9m: children [`explain-block`, `answers-kept`], no review section; `explain-block-q1` appears once, in `explain-block`; one first try is recorded for it | 3, 6 | planned |
| PATH-68 | Concept B `ref`s A's quiz, both planned (Table 7.2) | F, RS2 with `answers-kept` placing `{ "ref": "holding-first-try-q1" }`: plan new [`answers-kept`, `holding-first-try`], 4 distinct quizzes; the snapshot's `answers-kept` holds `answers-kept-q1`, `answers-kept-q2`; `holding-first-try` holds `holding-first-try-q1`, `holding-first-try-q2`. The quiz appears once, in its owner | 3, 6 | planned |
| PATH-69 | Direct lesson navigation counts (Table 7.2) | F, RS2, then the lesson holding `holding-first-try` opened directly and both its quizzes answered cleanly: **Continue your path** plans RS1's [`holding-measure`, `answers-kept`] | 6 | planned |
| PATH-70 | Reloading mid-session (Table 7.2) | Open at T, answer one quiz at T+5m, reload at T+1h: the same encounter id and snapshot hash, `resumed` true, one `school.path_plans` row. The written key is the canonical JSON of `{ "path": <graph hash>, "policy": "path/v1" }`. Reload exactly six hours after the last answer: resumed. Six hours and 1 ms after it: a new encounter and a second plan row | 6 | planned |
| PATH-71 | A graph change replans; a prose change does not | After PATH-70's open, a need added to a concept: the next open is a new encounter. A prose block's text changed instead: the next open resumes | 6 | planned |
| PATH-72 | Two tabs at once (Table 7.2) | Two opens of the same course's path started together, held by `race()`: one encounter id for both, one `resumed` false and one true, and one `school.path_plans` row | 6 | planned |
| PATH-73 | Two courses | Path sessions of two courses opened in turn: two encounters, each with its own course, neither resumed | 6 | planned |

_Table 11. The path session. The stable key, the two collisions and the two-tab race each have a case on the stored record._

In short: one encounter per session, resumed for six idle hours, with each quiz shown once and in its owner.

## Testing out

Testing out is task 7's (Table 5.15): with **Answer first when I can** on, a concept is served folded with `"probe": true` on its section in the snapshot. A concept is met by testing out when every answer that gave its quizzes their `firstSettledSeq` was given in an encounter whose snapshot shows it folded with `probe`.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-74 | Table 5.15 row 1: the default | F, RS2, answer first off: `answers-kept`'s section in the snapshot has no `probe` and its teaching is unfolded; met as PATH-10 | 7 | planned |
| PATH-75 | Row 2: every quiz clean before the teaching | Answer first on: the section has `"probe": true`; both quizzes clean: met by testing out; the next plan has `answers-kept` in no part | 7 | planned |
| PATH-76 | Row 3: one quiz weak | F, RS2, answer first on: `answers-kept` served folded with `probe`; `answers-kept-q1` clean at T0+1h, `answers-kept-q2` wrong at T0+1h+1m, put right T0+1h+2m. Not met, Waiting. At T0+21h+2m: remediation [`answers-kept`], unfolded with no `probe` and holding both its quizzes; review []; new [`holding-first-try` 4.53, `explain-block` 2.67], 2 + 2 + 2 = 6. At T0+21h+2m − 1 ms: remediation [], review [], the same new concepts. Instead, with `answers-kept-q1` wrong at T0+1h, put right T0+1h+1m, and `answers-kept-q2` never answered: In progress, so at T0+21h+1m it is a new concept, not remediation: remediation [], review [] (its quiz is placed), new [`answers-kept` 8 + 4 + 0.7333 = 12.73, `holding-first-try` 4.53], with `answers-kept` served unfolded and no `probe` | 3, 7 | planned |
| PATH-77 | Row 4: met by testing out, then a quiz missed on review | F, RT at T0+22h+1m: the snapshot's children are `answers-kept`, unfolded with no `probe` and holding both its quizzes, then `holding-first-try`, then `explain-block`; no review section (PATH-56) | 7 | planned |

_Table 12. Testing out. Every row of Table 5.15 has a case, read from the snapshot as served._

In short: the fold is in the snapshot, met by testing out is read from it, and the teaching comes back when the evidence says it did not hold.

## Empty frontiers and completion

The plan for an empty frontier is task 3's, and what **Continue your path** shows is task 8's (Table 5.18). No case may end in a blank page or a completion message the record does not support.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-78 | A completed course with a review due (Table 7.2) | D, every concept met by clean answers at T0 to T0+7m; at T0+1d+1ms: plan review [`a-q`], remediation [], new []; the page is a review-only session | 3, 8 | planned |
| PATH-79 | A completed course with nothing due (Table 7.2) | D as PATH-78, at T0+1h: plan review [], remediation [], new []; the page shows the reached state and asks whether the learner wants a new goal or the whole course | 3, 8 | planned |
| PATH-80 | A goal reached | F, goal `making-folder`, `finding-home`, `finding-course` and `making-folder` met by clean answers at T0 to T0+5m; at T0+1h: plan empty, the page the reached state naming *The folder* | 3, 8 | planned |
| PATH-81 | Everything left is Waiting or Blocked behind it | D, goal `d`, `a-q` wrong at T0, put right T0+1m: at T0+1h plan review [], new [], and the page says when `a` comes back, with no new concept. At T0+20h+1m: review [`a-q`], new [] | 3, 8 | planned |
| PATH-82 | The path cannot be read | A record whose rollup call fails: the page shows the state that says the path can't be shown and every lesson is still open; the server logs a diagnostic; no completion state is shown | 8 | planned |

_Table 13. Empty frontiers. Each row of Table 5.18 that can happen has a case; the fourth row cannot happen in a checked course, which task 1's rule 2 ensures._

In short: nothing new to study is a state with its reason, never a blank page or a false finish.

## The plan record

The plan record is task 4's (§5.7, Table 5.14): `school.path_plans`, append-only, written only through `school.record_path_plan`. Its cases are contract cases on both drivers, with SQL-level privilege cases as the mastery plan's.

| ID | Case | Oracle | Task | Status |
| --- | --- | --- | --- | --- |
| PATH-83 | A plan with no prior evidence is stored | A fresh record, F, R0, the first open: one row with the `school:path` encounter's id, `policy` `path/v1`, `basis_seq` null, `goal` `{ "kind": "complete-course" }`, `weights` all from `school`, and `plan` new [`finding-home`] with class `ready` and score 1.00 | 4 | planned |
| PATH-84 | The resolved weights and their layers | PATH-41's open: the row's `weights` is PATH-41's resolved object, exactly | 3, 4 | planned |
| PATH-85 | The graph hash | Two configured courses with the same concepts, needs and owned quizzes and different prose: the same `graph_hash`. One need added: a different one | 4 | planned |
| PATH-86 | Append-only, function-only (known failure mode) | `school_app` cannot insert, update or delete a `school.path_plans` row except through `school.record_path_plan`; an update or delete as the owner is refused by the record's triggers; the function is in `GRANTED_FUNCTIONS` | 4 | planned |
| PATH-87 | A course that does not opt in (Table 7.2) | The bells course and the AIΩN course: `school check` output and exit code, and each lesson's opened snapshot, are byte for byte what they were before task 1; the course page shows no **Continue your path** | 1 | planned |

_Table 14. The plan record, and the legacy witness. A stored plan holds its inputs and weights, and only its own function can write it._

In short: every plan served is one row, readable later, with its weights' layers and a hash of the graph it was made from.

## Readings this plan fixes

RFC 14 leaves some points open or says them two ways. The cases above take one reading of each, so that tasks 2, 3 and 6 cannot read them differently. Each is recorded on flyingrobots/school#450; a later RFC decision replaces it. Readings 18 to 20 were decided by the maintainer's delegate and are written into RFC 14 v0.4.0.

| # | Point | Reading the cases take |
| --- | --- | --- |
| 1 | `firstSettledSeq` | The seq of the first try of the first episode after which `settled`, computed over the episodes up to and including it, is true. A concept is met at the largest `firstSettledSeq` of its quizzes (of its ideas, once variants exist) |
| 2 | Retention as one word (Table 5.5) | The rollup's counts are the oracle; the one word is the weakest state present in `choosePitch`'s order. Met, classes and retention read only the quizzes a concept owns, never those it places by `ref` |
| 3 | Table 5.7's gap: every quiz answered and a weak one already due | Waiting. Its quiz comes back through review; Waiting is "not met, every need met, every quiz answered" |
| 4 | Class order | Met first, then Blocked, then Ready, In progress or Waiting |
| 5 | `locality` | k counts concepts met (in the whole course) strictly after the need met last, by met seq. A concept with no needs has 0 |
| 6 | `authorOrder` | (N − 1 − i) / (N − 1) over all N concepts of the course; 1 when N is 1 |
| 7 | `unlocks` and `reach` | Both count distinct concepts inside the goal's scope. `unlocks` counts concepts with no quiz answered whose only unmet need is this one (they would become Ready). Each is divided by the largest value on the frontier, and is 0 when that largest value is 0 |
| 8 | Score precision and ties | A score is the weighted sum in double precision, recorded as `Math.round(score × 100) / 100`. The ranking compares recorded scores, then author order, so the stored plan alone explains its order |
| 9 | `top` | The feature with the largest weight × value; on a tie, the first in Table 5.8's order; `authorOrder` when every contribution is 0 |
| 10 | Filling the parts | (a) Remediation: of the concepts that skipped their teaching (met by testing out, or served folded with `probe` and not yet met) with a weak quiz due at `at`, the one whose quiz comes first in due review's order. A concept met with a quiz settled after its teaching is not one, and a concept on the frontier is never remediation: it is planned as a new concept, unfolded once it has a weak probe answer. (b) The first new concept is always taken. (c) Review is the first three due items, in due review's order, whose quiz is not placed (owned or by `ref`) by a planned concept. (d) The second new concept is the next ranked one, taken only if the distinct quizzes of every part stay at six or fewer; no later concept is tried |
| 11 | Remediation's timing and content (Table 5.5 says "that quiz", Table 5.12 "its quizzes") | Offered only once the weak quiz is due, as §5.5's reason for Waiting applies to it too; the whole concept is placed, with all its quizzes |
| 12 | A `ref`'d quiz with its owner in the session (§5.6 says "in A", step 3 "at its first place") | Shown in its owner; the `ref` elsewhere is dropped. Otherwise the first place in page order wins |
| 13 | Page order | The review section (left out when empty), then remediation, then new concepts in rank order |
| 14 | Recording a plan | Only when the open made a new encounter (`resumed` false), so a resumed or raced open stores no second plan |
| 15 | `SCHOOL_PATH_WEIGHTS` | Comma-separated `feature=n`, no spaces, n a whole number 0 to 10, each feature once; anything else stops School at start (exit 2) |
| 16 | Layer names in `weights` | `school`, `operator`, `course`, `learner` |
| 17 | `basis_seq` before any record row | Null |
| 18 | "New in this concept" (Table 5.16 row 1) | Decided by the maintainer's delegate, 2026-11-29: dropped. A concept with a quiz added is In progress and gets the In progress reason (PATH-60); RFC 14 v0.4.0 amends the row |
| 19 | Table 5.15 row 3, "the next time the concept is planned" | Decided by the maintainer's delegate, 2026-11-29: a concept answered first with a weak answer gets its teaching through the remediation part once that quiz is due (reading 11), whether or not it is met yet (PATH-76). RFC 14 v0.4.0 amends Tables 5.12 and 5.15 |
| 20 | **Open up the most** (Table 5.11) | Decided by the maintainer's delegate, 2026-11-29: it sets inProgress 10, locality 0, unlocks 4, reach 4, leaving authorOrder to the layers below, so started work stays first (PATH-46). Table 5.8's inProgress exists so work that can be finished now comes first, and a learner choosing breadth should not strand what they started |

_Table 15. Readings this plan fixes. Readings 1 to 17 are the smallest readings that make an oracle exact; 18 to 20 change RFC 14 by the delegate's decision._

In short: where the RFC is silent or says a thing twice, the cases pick one reading and say so here.

## Coverage of RFC 14

Every row of Table 7.2 and of Tables 5.5 and 5.7 to 5.12, and each rule of §5.9, has at least one case. Table 16 maps them, so a reviewer can find the case for any row.

| RFC 14 row | Cases |
| --- | --- |
| Table 5.5, rows 1 to 5 | PATH-10, PATH-11 and PATH-12, PATH-13, PATH-14, PATH-15 and PATH-56 |
| Table 5.6, both goals | PATH-26 to PATH-29 |
| Table 5.7: Blocked, Ready, In progress, Waiting, Met | PATH-18 and PATH-24; PATH-18 and PATH-19; PATH-20; PATH-21 and PATH-22; PATH-10 and PATH-23 |
| Table 5.8: inProgress, locality, authorOrder, unlocks, reach | PATH-20; PATH-35, PATH-36 and PATH-38; PATH-38; PATH-37; PATH-37 |
| Table 5.9 | PATH-32, PATH-33 |
| Table 5.10: school, operator, course, learner | PATH-32; PATH-41 and PATH-48; PATH-41; PATH-42 and PATH-49 |
| Table 5.11: the three presets | PATH-41, PATH-42, PATH-43 to PATH-47 |
| Table 5.12: review, remediation, new concepts | PATH-54 and PATH-55; PATH-56 to PATH-59; PATH-50 to PATH-53 |
| §5.9: the six revisions | PATH-60 to PATH-65 |
| Table 7.2: diamond; independent branches; faded prerequisite | PATH-24; PATH-21; PATH-13 |
| Table 7.2: met quiz wrong on review; met by testing out | PATH-14; PATH-56 and PATH-77 |
| Table 7.2: review and concept share a quiz; B `ref`s A's quiz | PATH-67; PATH-68 |
| Table 7.2: variants; identical inputs; sparse graph; a goal | PATH-17; PATH-40; PATH-39; PATH-28 and PATH-29 |
| Table 7.2: revision adding a quiz; completed course; direct navigation | PATH-60; PATH-78 and PATH-79; PATH-69 |
| Table 7.2: reload; two tabs; every layer; each preset; legacy course | PATH-70; PATH-72; PATH-41; PATH-42, PATH-43 and PATH-46; PATH-87 |

_Table 16. Coverage. Every row the issue names maps to at least one planned case with its task._

In short: 87 planned cases cover every row RFC 14 asks task 0 to plan, and each says which task proves it.
