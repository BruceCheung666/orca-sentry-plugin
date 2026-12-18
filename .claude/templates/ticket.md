<!--
Template for a ticket statement in Linear (the description). Sections are collapsibles +++ ###
(see .claude/docs/process/linear.md), the order is fixed, optional sections are
omitted, not left empty. Capacity discipline: a section is 3–7 lines, one
meaning — one line, the important thing first. One ticket = one executable outcome = one
agent session. The ticket is read by a machine executor: unambiguity, verifiable
criteria, explicit boundaries. Formatting — linear.md (collapsibles, no H1 duplicate,
links as relations, code in fenced blocks, readback after writing).
The ticket text is written in Russian (owner decision); the section headings below stay as they are.
-->

+++ ### Goal
<!-- 1–3 lines, declarative, no recipe: what must exist/work
     at the end and why. -->
+++

+++ ### Problem/Context
<!-- Only when not obvious from the goal: pointers (file paths, pitfalls.md items,
     ADRs, owner decisions with a date), not prose and not code. A bug: what is broken,
     expected vs actual. -->
+++

+++ ### Scope (allowed to touch)
<!-- Files (worker/main.mjs, panel/app.js, panel/styles/*.css, panel/views/*.css, orca-plugin.json,
     tests/…), expected deliverables. Remind about node tools/build.mjs if
     panel/* is touched, and about the changeset `.changeset/<slug>.md` with a level if
     the change is user-visible or changes a contract (ADR 0002). -->
+++

+++ ### FORBIDDEN to touch
<!-- Negative scope + boundaries: gray cases / lack of data — stop and
     ask the coordinator. Typical: the version in the manifest, capabilities without a decision,
     the built panel/*.html by hand. -->
+++

+++ ### Out of scope
<!-- Optional: what we deliberately do not do — by meaning, not by paths. -->
+++

+++ ### Acceptance criteria
<!-- A flat checklist of 3–10 verifiable statements `- [ ]`, where possible with a
     verification command (node --test …, orca plugin validate ., dev request …).
     Epithets ("works correctly") are forbidden. -->
+++

+++ ### Work order
<!-- Optional: only if the order is critical. -->
+++

+++ ### Contracts
<!-- Optional, for parallel tasks: the names of the panels.handle handlers, the shape of
     input/output, storage/secrets keys — frozen before the start. -->
+++

+++ ### Links
<!-- Native relations (`orca linear relation add … --type blocks|blocked-by|related`);
     here — the meaning of the relation in one line. -->
+++

+++ ### Overlaps
<!-- Files touched by other parallel tickets: "the whole line —
     sequentially, by one worker", etc. -->
+++
