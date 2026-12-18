# Working with the team: coordinator helper roles

The coordinator **leads and does analysis**; implementation and heavy investigations are
handed to helpers. A role is set by the **brief**, not by a separate agent type:
any helper is the same Claude agent in its own orca workspace. The delegation
mechanics — [process/coordinator.md](process/coordinator.md) and
[process/workspaces.md](process/workspaces.md); here — the role model.

The researcher / analyst / architect roles have **agent definitions**
`.claude/agents/{researcher,analyst,architect}.md`: the harness mechanically restricts
tools (Edit/Write are unavailable, Bash — a read-only allowlist via a hook). The brief
does not replace them — it sets the question, scope and report format. The developer is a regular agent
in a workspace with a brief (code edits are their job).

## Principle

- Coordinator: leadership, ticket management, review/merges, gate acceptance, light
  analysis. **Does not implement tickets** — the ticket's code goes through a helper. The exception is
  a small edit and the owner's direct "do it yourself" (coordinator.md §1).
- Helper: a narrow role for one ticket/question, a fresh agent in a fresh workspace.
  Unrelated tasks — as many helpers; dependencies — relations in Linear.

## Roles

| Role | What it does | Output | Reading profile | Agent definition |
|---|---|---|---|---|
| **Developer** | implements a ticket vertically (worker/panel/manifest/docs per scope) | a diff in the workspace, the full gate, a completion comment, status In Review | `plugin-dev` + `worker` from [index.md](index.md) | — |
| **Researcher** | read-only investigation of code/a question (Orca API, Sentry API, the Git Control reference); does not edit code | an answer in the ticket/dialog; a research doc in `docs/research/YYYY-MM-DD-<slug>.md` — on request | `researcher` | [../agents/researcher.md](../agents/researcher.md) |
| **Analyst** | root-cause analysis of bugs, ticket decomposition, comparing options with arguments; an implementation plan | analysis in the ticket, a doc if large | `coordinator`/`delivery-reviewer` | [../agents/analyst.md](../agents/analyst.md) |
| **Architect** | design of contracts (worker handlers ↔ panel, connection model, storage format), guardrails review | a review doc in `docs/reviews/YYYY-MM-DD-<slug>.md` | `delivery-reviewer` + [decisions/](decisions/README.md) | [../agents/architect.md](../agents/architect.md) |

Notes:

- **A role is a scope filter, not a set of skills**: the developer does not write specs,
  the researcher does not edit code, the architect does not merge.
- Roles are combined in one agent only within **one ticket**.
- A decision that requires the owner's choice is prepared by the analyst/coordinator as options with
  arguments; AskUserQuestion is the coordinator's tool, not the helper's.
- **The architect and analyst lead researchers**: they point them at adjacent
  systems (other Orca plugins, the Sentry UI, API clients) — to adopt the best and
  propose their own on an evidence base; the criterion — as flexible and as simple
  as possible. Each researcher gets their own question.

## Typical briefs

The skeleton of any brief — [process/coordinator.md](process/coordinator.md) §2.1 and
[../templates/brief.md](../templates/brief.md). Role additions:

- **Developer**: the full ticket (statement + criteria + relations), the order of work,
  "rebuild the panel with `node tools/build.mjs` if you changed panel/*", whether `dev load` is allowed,
  the report format (what changed, the gate result, limitations).
- **Researcher**: the question, where to look (a profile from index.md), where to write the conclusion,
  "do not edit code". **A status protocol in the brief**: after each step —
  a short status line; do not go into long tool loops without statuses.
- **Analyst**: the ticket/bug to analyse, known facts and owner decisions, the output
  format (options with arguments, a recommendation, risks); "do not create a research doc,
  record only on request".
- **Architect**: the design scope, decisions that must not be broken (guardrails,
  [decisions/](decisions/README.md)), the review doc format; which adjacent systems to
  send researchers to and which questions for each.

## Acceptance

Independent of role: report → the coordinator's review of the diff and gate → for the developer
commit/merge, for the others — recording the output (a doc in main, a conclusion in the ticket) → ticket
Done → workspace teardown. Details — [process/coordinator.md](process/coordinator.md) §3.
