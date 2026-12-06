# AGENTS.md — Hathor Project Rules

This file is read by general-purpose coding agents at the start of every session
on this repository. Follow these rules without exception. If a user instruction
conflicts with a rule here, flag the conflict before proceeding.

---

## What This Project Is

Hathor is an autonomous clinical reasoning agent for cross-border vaccination schedule
reconciliation. See README.md for the full context. The project was built by Ahmed Zayed,
an Egyptian physician, as a hackathon submission and as the foundation for ongoing research.

**Current scope — Phase 1 (hackathon):** intra-Africa reconciliation. The validated source
country is Nigeria; the validated destination country is Egypt. Other African country pairs
are future work within Phase 1.

**Phase 2 (post-hackathon):** Africa → Europe reconciliation. Phase 2 schedule and tool rules have been removed from the Phase 1 branch to prevent prompt drift and agent confusion.

---

## Model Defaults

The code is the source of truth. Current defaults, each overridable by its env var:

| Role | Default | Override |
|---|---|---|
| Orchestrator agent, API server, vision extraction | `claude-opus-4-7` | `HATHOR_MODEL`, `HATHOR_VISION_MODEL` |
| Specialist sub-agents, extraction enrichment | `claude-sonnet-4-6` | `HATHOR_SPECIALIST_MODEL`, `HATHOR_ENRICH_MODEL` |
| Web `/api/parse-card` vision call | `claude-opus-4-7` | `HATHOR_CARD_MODEL` |
| Web `/api/chat` intake, antigen normalizer | `claude-haiku-4-5-20251001` | `HATHOR_CHAT_MODEL`, `HATHOR_NORMALIZER_MODEL` |

Defined in `run_agent.py`, `server.py`, `tools/card_extraction.py`,
`tools/card_extraction_subagent.py` and `specialists/_base.py` (all under `api/src/hathor/`),
plus `web/app/api/parse-card/route.ts`, `web/app/api/chat/route.ts` and
`web/lib/antigen-normalizer.ts`. `HATHOR_VISION_MODEL` does not affect the web route. Change a default
there, then update this table. Repo safety rules win over model-specific assumptions.

Use the orchestrator default for development, demos and evaluation runs. Run Sonnet
as the orchestrator only for side-by-side comparisons Ahmed asks for.

---

## Scope Discipline

No feature is added without Ahmed's explicit approval. When in doubt:

1. Describe what you're considering and why.
2. Ask whether to proceed.
3. **Default answer is no.**

This applies to new dependencies, new files, new endpoints, UI additions, and refactors.
A bug fix does not justify surrounding cleanup unless separately approved.

---

## Architectural Rule: No Hardcoded Pipeline

Hathor's agent must decide its own path. You must never write orchestration code like:

```python
result1 = pass_one(input)
result2 = pass_two(result1)
result3 = pass_three(result2)
```

That is a script, not an agent. The agent decides which tools to call, in what
order, based on what it discovers. Your job is to provide good tools and a good
system prompt — not to orchestrate the reasoning.

---

## Architectural Rule: Two Safety Loops

The no-hardcoded-pipeline rule governs **agent reasoning**. It does not apply to the
**input and output boundaries** of the system. Those boundaries have two mandatory gates.
See `docs/SAFETY_LOOPS.md` for the full design.

**Phase D — Vision Safety Loop (per-field).** If any field extracted from a vaccination
card has confidence `< 0.85`, that field must not be auto-committed. It routes to the
HITL review UI where the clinician confirms or corrects it. Per-field, not per-document.
Confidence scores must propagate end-to-end; do not silently drop them.

**Phase E — Reasoning Safety Loop (per-recommendation).** Every clinical recommendation
in agent output must pass `rules_engine.validate()` before reaching the UI or the FHIR
bundle. The agent reasons freely; the output layer is gated. The rules engine is
deterministic Python derived from the WHO DAK — it is the ground truth for
*correctness*, while the agent is the ground truth for *reasoning and explanation*.

A "clinical recommendation" is anything actionable about the child's care (dose due,
dose overdue, catch-up visit, dose-validity verdict, contraindication flag). Narrative
and summary text is not gated.

**Clinician final authority.** The clinician can override any Phase E `fail` verdict.
Every override must capture a reason from the clinician and must be logged to the
FHIR Provenance resource with the DAK rule ID, the agent's original proposal, the
override reason, and a timestamp. The rules engine rejects; the clinician decides.

Neither gate is optional. Code paths that bypass them are a bug.

The rules engine is exposed over HTTP via `POST /validate-schedule` on the FastAPI app in `api/src/hathor/server.py` (thin wrapper, no engine logic — delegates to `hathor.tools.dose_validation.validate_dose`).

---

## Tool Granularity Principle

Each custom tool must answer **one specific clinical sub-question**. The test:

- `reconcile_everything(card, dob, country)` — **too chunky.** One tool cannot do the whole job.
- `read_single_pixel(x, y)` — **too granular.** Not a clinical decision.
- `lookup_vaccine_equivalence(source_vaccine, target_schedule)` — **correct grain.**
  One clinical decision: does this vaccine count under this schedule?

When designing tools, ask: "What is the one question this answers?" If the answer is more
than one sentence, split the tool.

---

## Secrets

- `ANTHROPIC_API_KEY` lives **only** in the shell environment. Never write it to a file.
- `.env.example` contains only placeholder values.
- If you need to verify the key is loaded, print only the first 8 characters + `...`.
- Never log, print, or commit any real credentials.

---

## Before Large Changes

For any change that touches more than two files, adds a dependency, modifies the agent
system prompt, or changes the tool interface: **describe the change and ask first.**
Ahmed will approve or redirect.

---

## Repository Layout

```
hathor/
├── api/          Python backend (FastAPI + Claude Agent SDK)
├── web/          Next.js frontend
├── data/         Vaccination schedule JSON files
├── cards/        Synthetic test card images
├── docs/         REFERENCES.md and methods documents
├── evaluation/   Evaluation logs and harness
```

---

## Next.js 16 in `web/`

`web/` runs Next.js 16 + React 19 + Tailwind 4. Follow `web/AGENTS.md`: read the
version-matched guide in `web/node_modules/next/dist/docs/` before writing App
Router code, and keep `web/AGENTS.md` in place. Hathor-specific points:

- Long handlers set `export const maxDuration = N`: `/api/chat` (SSE intake, 60) and
  `/api/parse-card` (vision call, 90).
- Use the Node runtime for SSE routes, not `runtime = 'edge'`.
- `RouteContext` / `PageProps` / `LayoutProps` are generated globals; run
  `npx next typegen` before `npm run typecheck`.
