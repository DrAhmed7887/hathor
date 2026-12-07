# Hathor — Cross-Border Vaccination Schedule Reconciliation

**Autonomous clinical reasoning bracketed by deterministic WHO-aligned safety gates**

---

## The Problem

Paper home-based records (HBRs) are used in more than 163 countries and remain the primary longitudinal immunization record across MENA, Sub-Saharan Africa, and South Asia. When families cross borders, clinicians have 7–10 minutes per patient to interpret torn, handwritten, or foreign-language cards across divergent national schedules (different combination products, ages, and strict rotavirus age cutoffs). In WHO EMRO, DTP3 coverage fell from 84% (2019) to 79% (2024), with ~14.3 million cumulative zero-dose children across 2019–2024. Manual transcription errors run from ~3.7% in supervised outpatient entry to ~24.2% in batched rural logbook digitization, and a Jordan EMRO study reported 63% missed vaccination opportunities when a card is absent versus 24% when present.

## What Hathor Does

Hathor is an open-source (MIT-licensed) clinical decision support prototype—not a medical device—that reads paper vaccination cards (English and Arabic/Eastern Arabic digits) and reconciles a child's prior doses against a destination national schedule. It outputs a visit-by-visit catch-up plan, printable clinical letter, and HL7 FHIR R4 `Immunization` bundle (IMMZ-aligned) with a `Provenance` audit trail. A licensed clinician must confirm all outputs before administration.

## How It Works

As illustrated in [`workflow.svg`](workflow.svg), Hathor combines autonomous agent reasoning (`claude-opus-4-7` with extended thinking and eight custom clinical MCP tools) with two mandatory deterministic safety gates:

1. **Vision Extraction & Phase D (AMBER Gate):** Card extraction decomposes layout regions and assigns per-field confidence and ambiguity reasons. Any field with confidence `< 0.85` or flagged for review routes to a two-pane clinician Human-in-the-Loop (HITL) UI (`Edit`, `Keep`, or `Skip`) before downstream reasoning runs.
2. **Five Parallel Specialist Agents:** `consult_specialists` runs five stateless `claude-sonnet-4-6` sub-agents concurrently via `asyncio.gather`: `source_country`, `attending_physician`, `who_baseline`, `translator` (skipped if English), and `catch_up_planner`.
3. **Orchestrator & Phase E (RED Gate):** The orchestrator synthesizes specialist verdicts and emits structured recommendations. Every actionable recommendation passes through a deterministic Python rules engine derived from the WHO Digital Adaptation Kit (DAK) for Immunizations (`pass`, `warn`, or `fail`). Clinicians retain final authority to override any `fail` verdict with a logged reason in FHIR `Provenance`.

## Evidence So Far

- **Unit test suite:** 255 tests and 101 subtests pass in `api/`.
- **Phase E scenario harness:** all 10 integrated clinical-defect fixtures pass (`evaluation/run_phase_e_eval.py`), covering minimum age, interval and grace-period rules, live-vaccine spacing, the rotavirus age cut-off and Egypt-vs-WHO contraindication conflicts.
- **Synthetic card OCR benchmark:** Evaluating Clairic Flash on 14 synthetic cards (244 fields) yielded 85.7% overall field accuracy (90% dates, 81% lots; 88–100% on printed/synthetic-handwritten cards vs. 17–28% on Arabic handwritten cards; confidence AUROC 0.814), reinforcing why Phase D HITL review is mandatory.

## Current Scope & The Ask

- **Current scope (Phase 1):** Intra-Africa reconciliation with **Nigeria (NPI) → Egypt (MoHP EPI)** validated. Additional African country pairs and Phase 2 (Africa → Europe) are future work.
- **The ask:** Technical and normative review of Hathor's WHO SMART DAK IMMZ v1.1 alignment and Phase E rule coverage, plus guidance on evaluation pathways with partner ministries of health.

**Contact:** Dr Ahmed Zayed
