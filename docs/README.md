# School documentation

Start here. Each page has one job; this page routes to all of them.

| Page | Job |
| --- | --- |
| [Glossary](glossary.md) | The vocabulary. The authority on every term. Read it first. |
| [Architecture](topics/architecture/README.md) | Reference: how School is built today, on the default branch; with its [test plan](topics/architecture/test-plan.md) for the bridge's output, the course store and fetching a commit. |
| [App shell](topics/app-shell/README.md) | Reference: the web app's routes, keys, theme switch and layout. |
| [Home page](topics/home-page/README.md) | Reference: what Home shows: a question from a course still ahead, the lessons still ahead with their pictures, and what happened since the learner was last here; and the page's states. |
| [Settings page](topics/settings-page/README.md) | Reference: what `/settings` shows and does, state by state. |
| [A course's folder](topics/course-format/README.md) | Reference: what School reads from a course's folder (`course.json` and its title, `lessons/`, `reference/`) and [the blocks a lesson is written in](topics/course-format/blocks.md), `school check`, which says whether School would serve one, the `school` skill that writes one, and `extractCommit`, which copies a course safely out of a git commit; with its [test plan](topics/course-format/test-plan.md). |
| [Course page](topics/course-page/README.md) | Reference: a course's lessons, the learner's progress in words, and the page's states. |
| [Reference page](topics/reference-page/README.md) | Reference: a course's reference documents, how each opens, and the page's states. |
| [Lesson page](topics/lesson-page/README.md) | Reference: what the lesson page shows, records and reloads. |
| [Back up and restore](workflows/backup-and-restore/README.md) | How-to: check the scheduled `pg_dump` backups, drill a restore, and restore the record for real. |
| [School's secrets](topics/secrets/README.md) | Reference: the three secrets in the macOS Keychain, `./school up`, and how each reaches its process as a compose secret file; with its [test plan](topics/secrets/test-plan.md). |
| [Upgrade a compose deployment](workflows/upgrade/README.md) | How-to: take a new version into a running deployment, including the first upgrades to the migrate job and to the Keychain (`./school import`), and what each failure means. |
| [The migrate job's output](topics/migrate-job/README.md) | Reference: what `server/migrate.ts` prints, its message types and schemas, `--help`, `--schema` and `--human`, and what the contract cannot cover; with its [test plan](topics/migrate-job/test-plan.md). |
| [The programs' output](topics/program-output/README.md) | Reference: what the backup job, the Postgres gate and the bridge print, their message types and schemas, `--help`, `--schema` and `--human`, and what the contract cannot cover; with its [test plan](topics/program-output/test-plan.md). |
| [Due review](topics/due-review/README.md) | Reference: which quizzes come back for delayed review, why, and where they are shown; with its [test plan](topics/due-review/test-plan.md). |
| [Mastery](topics/mastery/README.md) | Reference: how well each quiz is held at a given time, its stability and strength, how each kind of first try moves them, and how a lesson's or course's quizzes roll up into four states; with its [test plan](topics/mastery/test-plan.md). |
| [Learning path test plan](topics/learning-path/test-plan.md) | Planned: RFC 14's learning path as 87 planned cases written before its code (task 0), each with the RFC 14 task that proves it and an exact oracle: met and retention, the five classes, the goal, the features and weights, the plan's parts, revisions, the path session, testing out and empty frontiers. Nothing in it is built yet. |
| [Reading aloud](topics/reading-aloud/README.md) | Reference: how School reads a lesson or the latest feedback aloud through AI-TTS, what it never says, the playback bar and its keys; with its [test plan](topics/reading-aloud/test-plan.md). |
| [School's voice](topics/voice/README.md) | Reference: how School speaks to the learner, in the app and in course prompts: encouraging or neutral, inviting rather than commanding. |
| [Working notes](working-notes.md) | How-to notes for anyone changing the framework. |
| [RFC 1: School](rfc/0001-school.md) | The original design and the learning record contract. Draft. |
| [RFC 2: Lessons written for each learner](rfc/0002-lessons-written-for-each-learner.md) | Proposal: courses as curricula, lessons and quizzes prepared per learner, exams, completion. Draft; its step 3 (lessons prepared per learner) is replaced by RFC 14, decided 2026-11-28. |
| [RFC 3: Postgres functions and generated types](rfc/0003-postgres-functions-and-generated-types.md) | Decided, in progress: the server as a hexagon, the record in Postgres functions, PGlite in tests, types from Wesley. Draft. |
| [RFC 4: Publishing courses](rfc/0004-publishing-courses.md) | Decided 2026-11-26 as the Library: a public index of course repositories and a static catalog built from it; School stays private. |
| [RFC 5: Mastery that fades](rfc/0005-mastery-that-fades.md) | Decided 2026-11-26: a per-quiz mastery measure with a growing half-life, derived by a database function, and one added due-review rule for quizzes that have faded. |
| [RFC 6: Ask about a passage](rfc/0006-ask-about-a-passage.md) | Decided 2026-11-26: select text in a lesson and ask an agent about it through the bridge; answers from the course's sources, streamed, saved to the record, and every question counted as aid for the encounter. |
| [RFC 7: Installing courses](rfc/0007-installing-courses.md) | Decided 2026-11-26: a course store of write-once installs, added from Settings by git URL at a pinned commit or by git bundle, checked as hostile input and recorded in the database. |
| [RFC 8: Explain mode](rfc/0008-explain-mode.md) | Decided 2026-11-26: Explain more on a section or block, pitched from the learner's recorded mastery (RFC 5) through the ask path (RFC 6), and recorded as help. |
| [RFC 9: Authoring a course in the browser](rfc/0009-authoring-in-the-browser.md) | Decided 2026-11-26: a confined agent drafts a course change from a request; the author previews the diff and accepts it as a new write-once install. |
| [RFC 10: Bridge controls in Settings](rfc/0010-bridge-controls-in-settings.md) | Decided 2026-11-27: LaunchAgents and a token-guarded control agent start the bridge from Settings, which also shows its output, School's AI-TTS voice, every agent list and four default agents, with a playback chip and drawer on phones. |
| [RFC 11: Asking the teacher, who can change the lesson](rfc/0011-asking-the-teacher.md) | Proposed 2026-11-27: a chat with a teacher from any lesson that reads the course and the learner's record through key-scoped tools, keeps notes the learner can see, and proposes lesson changes the learner may take as their own version, with every answer the teacher saw counted as help. |
| [RFC 12: Adapting to the learner](rfc/0012-adapting-to-the-learner.md) | Proposed 2026-11-27: six teaching styles the learner chooses within the course's bounds, a four-level ladder per idea moved by mastery, each answer recorded with its level so mastery says where an idea is holding, and suggestions stored and shown in words. |
| [RFC 13: Homeroom](rfc/0013-homeroom.md) | Proposed 2026-11-27: a chat on the home page with the same teacher as RFC 11, on a learner-wide key checked in Postgres by `school.teacher_*` functions under a `school_teacher` role, with ten jobs from answering about the learner's learning to starting a course from a conversation. |
| [RFC 14: Learning Path](rfc/0014-learning-path.md) | Partly decided 2026-11-28 (Q1 to Q3), v0.3.1: a course that opts in is a graph of concepts, sections that declare the concepts they `needs`; a concept once met stays met while due review looks after retention; the learner may set a goal concept; a pure scheduler ranks the frontier by a weighted score whose weights School, the operator, the course and the learner can set, and stores each plan with its reasons; School assembles sessions from authored blocks, replacing RFC 2's step 3. |
| [ADRs](adr/) | The decisions, in order, with what each cost. |

Living pages describe only what exists on the default branch. Proposals live in RFCs until they are built.
