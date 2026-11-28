# 10. Work is not gated on evidence of real use

Date: 2026-11-28 · Status: Accepted

## Context
Since RFC 2 (2026-11-22), School has ordered its work behind **learner gates**: a step, a decision or the filing of a task waits until the learner has studied for real and the record shows it. RFC 2 made it a rule, "work is gated on evidence of real use, not on the calendar" (Table 0.1 and §6). The plan of 2026-11-27 extended it. Milestone M5, "Use it" (flyingrobots/school#428), holds flyingrobots/school#423, three weeks of study after milestones M1 to M4 before any deferred RFC task is filed or any of six open questions is decided. RFC 12's stage 3 waits on flyingrobots/school#52 and flyingrobots/school#223. RFC 14 v0.2.0 staged its learning path behind M5's shadow plans.

The gates assume there is something to study and someone whose study measures it. There is not, yet. School has one learner and courses still being written: AIΩN Foundations has two lessons, and Back to School has not been served. RFC 12 says it itself (§5.8): "One learner gives a tiny sample." Three weeks of one person's study through unfinished courses produces little evidence about anything, and in the meantime every gated design sits still. The maintainer decided on 2026-11-28 that the idea was wrong and that it blocks the project.

## Decision
- **No work, decision or task filing waits on evidence of real use, or on a period of study.** A task is ready when the work it depends on is done. Only work can be a prerequisite.
- **Open questions are decided when the maintainer chooses to decide them,** with whatever evidence exists at the time. No question is held open for a study period.
- **Deferred RFC tasks may be filed and built now.** That covers the deferred rows of RFC 11, 12 and 13's §7 tables, and RFC 14's serving stage.
- **Evidence still shapes behaviour where a feature needs data to work.** Examples are RFC 5's constants and RFC 12's evidence-backed suggestions (task 15). Such a feature is built now, and shows its defaults or nothing until the record holds enough data. Needing data is part of what the feature does. It is not a gate on building it.

## Alternatives
- **Keep the gates.** Rejected. They wait for evidence that one learner on unfinished courses cannot produce, and they stop design and build work that does not depend on it.
- **Shorter gates, such as one week instead of three.** Rejected. The problem is the gate, not its length: a shorter study period yields a smaller sample of the same tiny population.
- **Gates only for risky work.** Not adopted. Risk is handled by review in proportion to blast radius (the maintainer's workflow rules), not by waiting for study.

## Consequences
- **RFC 2's evidence-gates rule is superseded.** So are its §6 gates on the order of work, RFC 12's wait on the learner gates for stage 3, and RFC 14's staging behind M5. Each document carries an amendment pointing here.
- **flyingrobots/school#423 stops being a gate.** Its six open questions are listed for the maintainer to decide at will, and it closes as superseded once this ADR is merged. Milestone M5 keeps only what is real work.
- **flyingrobots/school#52 and #223 stay open** as records that a feature has been used for real. Nothing waits on them.
- Some built features may go unused for a while. That costs less than the design and build time the gates held back, and the maintainer chooses what to build.
- Evidence from real use, when it exists, is still the best reason to change a constant or reverse a design. It now informs a decision instead of preceding one.
