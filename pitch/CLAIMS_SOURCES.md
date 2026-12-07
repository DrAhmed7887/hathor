# Claims & Sources Mapping

Every factual claim in [`ONE_PAGER.md`](ONE_PAGER.md), [`workflow.svg`](workflow.svg), and [`workflow.mmd`](workflow.mmd) is mapped below to its exact repository file and line(s).

| Claim | Source File | Line(s) |
|---|---|---|
| Paper HBRs are used in more than 163 countries across MENA, Sub-Saharan Africa, and South Asia | `PRD.md` | L32 |
| Clinicians typically have 7–10 minutes per patient | `PRD.md` | L121 |
| Divergent national schedules: combination products, ages of administration, routine vaccines, and strict rotavirus age windows | `README.md` | L11 |
| WHO EMRO DTP3 coverage fell from 84% (2019) to 79% (2024) | `PRD.md` | L23 |
| Cumulative zero-dose children in EMRO (2019–2024): ~14.3 million | `PRD.md` | L24 |
| Manual transcription error rates range from ~3.7% (supervised outpatient entry) to ~24.2% (batched rural logbook digitization) | `PRD.md` | L53–L55 |
| Jordan EMRO study: 63% missed vaccination opportunity when card absent vs. 24% when present | `PRD.md` | L49 |
| Hathor is an MIT-licensed research prototype / clinical decision support tool, not a medical device; requires licensed clinician confirmation | `README.md` | L155 |
| Built by Dr Ahmed Zayed, an Egyptian physician | `CLAUDE.md` | L11–L13 |
| Supports English and Arabic / Eastern Arabic digits (٠–٩) | `README.md` | L106–L111 |
| Outputs visit-by-visit catch-up plan, printable clinical letter, HL7 FHIR R4 `Immunization` bundle (IMMZ-aligned), and `Provenance` audit trail | `README.md` | L19, L117–L122 |
| Orchestrator uses `claude-opus-4-7` with extended thinking enabled and eight custom clinical MCP tools; no hardcoded reasoning pipeline | `README.md`, `CLAUDE.md` | `README.md` L19; `CLAUDE.md` L29, L58–L69 |
| Vision extraction decomposes layout regions and records per-field confidence and uncertainty/ambiguity reasons | `README.md`, `docs/SAFETY_LOOPS.md` | `README.md` L37–L48; `docs/SAFETY_LOOPS.md` L60–L75 |
| Phase D (AMBER gate): per-field `confidence < 0.85` or `needs_review` routes to two-pane clinician HITL UI (`Edit`, `Keep`, `Skip`); confirmed fields set to `1.0` | `CLAUDE.md`, `docs/SAFETY_LOOPS.md` | `CLAUDE.md` L80–L83; `docs/SAFETY_LOOPS.md` L79–L87, L129–L141 |
| Five stateless specialist sub-agents (`source_country`, `attending_physician`, `who_baseline`, `translator`, `catch_up_planner`) run in parallel via `asyncio.gather(return_exceptions=True)` using `claude-sonnet-4-6` default | `api/src/hathor/specialists/__init__.py`, `api/src/hathor/specialists/_base.py`, `api/src/hathor/tools/consult_specialists.py` | `__init__.py` L11–L15, L35–L41; `_base.py` L26; `consult_specialists.py` L80–L94 |
| `translator` specialist is skipped when the card language is English | `api/src/hathor/specialists/translator.py` | L11–L13 |
| Phase E (RED gate): every actionable recommendation passes deterministic Python rules engine derived from WHO DAK (`pass`, `warn`, `fail`) | `CLAUDE.md`, `docs/SAFETY_LOOPS.md` | `CLAUDE.md` L85–L93; `docs/SAFETY_LOOPS.md` L188–L226 |
| Clinician retains final authority to override any Phase E `fail` verdict, with reason and DAK rule ID logged to FHIR `Provenance` | `CLAUDE.md`, `docs/SAFETY_LOOPS.md` | `CLAUDE.md` L95–L98; `docs/SAFETY_LOOPS.md` L228–L242 |
| Backend unit test suite: 255 passed, 101 subtests passed | `api/tests/` (pytest run in this session) | — |
| Phase E scenario harness: 10 of 10 integrated clinical-defect fixtures pass (after the Q13 Hexavalent fix, 7 Dec 2026) | `evaluation/run_phase_e_eval.py` output; fixtures in `evaluation/fixtures/phase_e/` 01–10 | run output "10/10 passed" |
| Clairic Flash synthetic card benchmark (14 synthetic cards, 244 fields): 85.7% overall field accuracy (90% dates, 81% lots; 88–100% on printed/synthetic-handwritten cards; 17–28% on Arabic handwritten cards; AUROC 0.814) | `evaluation/clairic/results_2026-11-19/RESULTS.md` | L2–L9 |
| Current scope (Phase 1): Nigeria (NPI) → Egypt (MoHP EPI) validated; other African country pairs and Phase 2 (Africa → Europe) are future work | `CLAUDE.md`, `README.md` | `CLAUDE.md` L15–L19; `README.md` L128–L130, L155 |
| Ask: review of WHO SMART DAK IMMZ v1.1 alignment, Phase E rule coverage, and partner ministry evaluation pathways | `docs/who-dak-alignment.md`, `PRD.md` | `who-dak-alignment.md` L3–L49; `PRD.md` L99–L100 |
