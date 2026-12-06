"use client";

/**
 * /scan — minimal one-shot reconciliation flow.
 *
 *   picture in → live agent reasoning → next dose, missed doses,
 *   source-country rules, Egypt rules, key differences.
 *
 * Style: safe-triage's clean white-card-on-slate medical layout
 * (https://github.com/DrAhmed7887/safe-triage-project), with the
 * Pharos serif/copper accents from the rest of HATHOR. Single
 * column, max-w-3xl, no chat / no redaction step / no 6-phase rail.
 *
 * Data path:
 *   POST /api/parse-card?stream=1 — SSE; the route emits structured
 *   progress events so the agent's actual work shows up as a live
 *   trail. The vision call is unconditional on template recognition;
 *   Opus reads any vaccination card from any country.
 *
 *   GET /api/schedule/EG and /api/schedule/<source-or-WHO> are then
 *   diffed against the parsed rows by lib/schedule-diff.ts to
 *   produce next-dose / missed-doses cards. Source country is a
 *   free-text input — anything we don't have a seeded schedule for
 *   falls back to the WHO 6/10/14-week baseline for the comparison.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";

import { parseSSEChunk } from "@/lib/sse-parser";
import { CountryPair, Eyebrow as PharosEyebrow, HathorSigil, PageHeader } from "@/app/_design/pharos";
import {
  reconcile,
  formatScheduleAge,
  ageMonthsOn,
  type CountrySchedule,
  type DoseCoverage,
  type NextAction,
} from "@/lib/schedule-diff";
import { getScenario, type DemoScenario } from "@/lib/scenarios";
import { CONFIDENCE_THRESHOLD } from "@/lib/trust-gate";
import type { ParsedCardOutput, ParsedCardRow } from "@/lib/types";

// ── Palette: safe-triage clinical + Pharos warmth ───────────────────────────

const C = {
  bg:        "#F7F9FB",
  card:      "#FFFFFF",
  rule:      "#E5E9EE",
  ruleSoft:  "#EEF1F4",
  ink:       "#0F172A",
  ink2:      "#1E293B",
  mute:      "#475569",
  faint:     "#94A3B8",
  // Safe-triage teal
  teal:      "#1A5F7A",
  tealMid:   "#159895",
  tealSoft:  "#57C5B6",
  tealWash:  "#E6F4F1",
  // Pharos copper (kept for serif accent / Hathor mark)
  copper:    "#CC785C",
  copperInk: "#9A5743",
  // Status
  ok:        "#15803D",
  okWash:    "#ECFDF5",
  amber:     "#B45309",
  amberWash: "#FFFBEB",
  bad:       "#B91C1C",
  badWash:   "#FEF2F2",
};

const F = {
  serif:  "Georgia, 'Times New Roman', serif",
  sans:   "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  mono:   "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
  arabic: "'SF Arabic', 'Geeza Pro', 'Noto Naskh Arabic', serif",
};

// ── Live progress event types (mirrors api/parse-card route) ─────────────────

type ProgressEvent =
  | { kind: "status"; label: string; detail?: string }
  | { kind: "vision_start"; bytes: number; mediaType: string }
  | { kind: "vision_done"; rows: number }
  | { kind: "template"; id: string }
  | { kind: "normalize_start"; labels: number; model: string }
  | { kind: "normalize_done"; mapped: number; ms: number }
  | { kind: "result"; body: ParsedCardOutput }
  | { kind: "error"; message: string };

interface TrailItem {
  id: string;
  label: string;
  detail?: string;
  state: "pending" | "running" | "done" | "error";
  startedAt: number;
  finishedAt?: number;
}

// Per-image status row shown above the live trail when more than one
// image is uploaded. Lets the user see at a glance which image is still
// running while the chronological trail interleaves their events.
interface ImageProgress {
  index: number;
  filename: string;
  state: "pending" | "running" | "done" | "error";
  rowCount?: number;
  error?: string;
}

const MAX_FILES = 3;

// ── Source-country resolver ─────────────────────────────────────────────────
//
// The "Card from" field is free-text. The user types whatever country
// the child arrived from — Pakistan, Iraq, Yemen, anywhere. The typed
// string is sent verbatim to /api/parse-card as an advisory hint
// (the model ignores it when the card itself contradicts).
//
// For the schedule comparison view we need a country code to fetch a
// seeded schedule against. `resolveScheduleCode` maps the typed text
// to one of the seeded schedules when there's a clean match (ISO
// alpha-2 or English country name); everything else falls back to the
// WHO 6/10/14-week baseline. The source schedule is a comparison aid,
// not a gate — falling back to WHO never blocks reconciliation.

const SEEDED_SCHEDULE_CODES = new Set([
  "EG",
  "NG",
  "SD",
  "SY",
  "SS",
  "ER",
  "ET",
]);

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  egypt: "EG",
  nigeria: "NG",
  sudan: "SD",
  syria: "SY",
  "south sudan": "SS",
  eritrea: "ER",
  ethiopia: "ET",
};

function resolveScheduleCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "WHO";
  const upper = trimmed.toUpperCase();
  if (SEEDED_SCHEDULE_CODES.has(upper)) return upper;
  const lower = trimmed.toLowerCase();
  const byName = COUNTRY_NAME_TO_CODE[lower];
  if (byName) return byName;
  return "WHO";
}

// Suggested countries — the seeded schedules plus a handful of common
// migration source countries that fall back to WHO baseline. Surfaced
// via a <datalist> so the input still gives autocomplete UX without
// constraining the user to a closed set.
const SUGGESTED_COUNTRIES = [
  "Egypt",
  "Sudan",
  "Syria",
  "South Sudan",
  "Eritrea",
  "Ethiopia",
  "Nigeria",
  "Pakistan",
  "Afghanistan",
  "Iraq",
  "Yemen",
  "Somalia",
  "Libya",
  "Bangladesh",
  "Myanmar",
];

// ── Page ─────────────────────────────────────────────────────────────────────

function subscribeToNothing(): () => void {
  return () => {};
}

function readScenarioId(): string | null {
  return new URLSearchParams(window.location.search).get("scenario");
}

export default function ScanPage() {
  // Patient context
  const [dob, setDob] = useState<string>("2024-06-15");
  const [sourceCountry, setSourceCountry] = useState<string>("Nigeria");
  const sourceScheduleCode = useMemo(
    () => resolveScheduleCode(sourceCountry),
    [sourceCountry],
  );

  // Files — up to MAX_FILES uploaded in one batch and processed in
  // parallel, with their dose rows merged into a single reconciliation.
  // Common use cases: front + back of a single card, multi-page EPI
  // booklets, or multiple cards from different clinics.
  const [files, setFiles] = useState<File[]>([]);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);

  // Parse state
  const [running, setRunning] = useState(false);
  const [trail, setTrail] = useState<TrailItem[]>([]);
  const [parsed, setParsed] = useState<ParsedCardOutput | null>(null);
  const [imageProgress, setImageProgress] = useState<ImageProgress[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);

  // Schedules
  const [destSchedule, setDestSchedule] = useState<CountrySchedule | null>(null);
  const [sourceSchedule, setSourceSchedule] = useState<CountrySchedule | null>(
    null,
  );

  // Scenario prefill (set when /scan is opened with ?scenario=<id>).
  // The id is read from the URL on the client only (null during SSR), and
  // DOB + source country are prefilled during render the first time a
  // scenario id is seen, so the fields stay editable afterwards.
  const scenarioId = useSyncExternalStore(
    subscribeToNothing,
    readScenarioId,
    () => null,
  );
  const activeScenario = useMemo<DemoScenario | null>(
    () => getScenario(scenarioId) ?? null,
    [scenarioId],
  );
  const [prefilledScenarioId, setPrefilledScenarioId] = useState<string | null>(
    null,
  );
  if (activeScenario && prefilledScenarioId !== activeScenario.id) {
    setPrefilledScenarioId(activeScenario.id);
    setSourceCountry(activeScenario.sourceCountry);
    setDob(activeScenario.dob);
  }
  const autoStartedRef = useRef(false);

  const startedAtRef = useRef<number | null>(null);

  // Load schedules once whenever the resolved source-schedule code
  // changes. Free-text countries that don't match a seeded schedule
  // fetch the WHO baseline so the comparison view always renders.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [eg, src] = await Promise.all([
          fetch("/api/schedule/EG").then((r) => r.json()),
          fetch(`/api/schedule/${sourceScheduleCode}`).then((r) => r.json()),
        ]);
        if (cancelled) return;
        setDestSchedule(eg as CountrySchedule);
        setSourceSchedule(src as CountrySchedule);
      } catch (err) {
        if (!cancelled) {
          setError(
            `Could not load schedule data: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceScheduleCode]);

  // Revoke object URLs on swap so we don't leak blob handles.
  useEffect(() => {
    return () => {
      previewUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [previewUrls]);

  const addFiles = useCallback(
    (incoming: File[]) => {
      // Filter to images only and respect the MAX_FILES cap. Existing
      // files are preserved so the user can build a 1-3-image set
      // across multiple drops/clicks.
      const images = incoming.filter((f) => f.type.startsWith("image/"));
      if (images.length === 0) return;
      setFiles((prev) => {
        const room = Math.max(0, MAX_FILES - prev.length);
        const accepted = images.slice(0, room);
        if (accepted.length === 0) return prev;
        const nextFiles = [...prev, ...accepted];
        const newUrls = accepted.map((f) => URL.createObjectURL(f));
        setPreviewUrls((prevUrls) => [...prevUrls, ...newUrls]);
        return nextFiles;
      });
      setParsed(null);
      setError(null);
      setTrail([]);
      setImageProgress([]);
      setElapsedMs(null);
    },
    [],
  );

  // Fetch the demo card image as a File so it goes through the same code
  // path as a user upload. Auto-start happens once schedules load.
  useEffect(() => {
    const sc = activeScenario;
    if (!sc) return;
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch(sc.cardImageUrl);
        if (!r.ok) {
          throw new Error(`HTTP ${r.status}`);
        }
        const blob = await r.blob();
        if (cancelled) return;
        const filename = sc.cardImageUrl.split("/").pop() ?? "card.jpg";
        const f = new File([blob], filename, {
          type: blob.type || "image/jpeg",
        });
        addFiles([f]);
      } catch (err) {
        if (!cancelled) {
          setError(
            `Could not load demo scenario: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeScenario, addFiles]);

  const removeFile = useCallback(
    (index: number) => {
      setFiles((prev) => prev.filter((_, i) => i !== index));
      setPreviewUrls((prev) => {
        const removed = prev[index];
        if (removed) URL.revokeObjectURL(removed);
        return prev.filter((_, i) => i !== index);
      });
      setParsed(null);
      setError(null);
      setTrail([]);
      setImageProgress([]);
      setElapsedMs(null);
    },
    [],
  );

  const start = useCallback(async () => {
    if (files.length === 0) return;
    setRunning(true);
    setError(null);
    setParsed(null);
    setElapsedMs(null);
    setImageProgress(
      files.map((f, i) => ({
        index: i,
        filename: f.name,
        state: "pending",
      })),
    );
    startedAtRef.current = Date.now();

    // Trail helpers — when more than one image is uploaded, every step
    // is namespaced with "Image N/M:" so the chronological feed stays
    // legible even though the per-image SSE events interleave.
    const multi = files.length > 1;
    const tag = (i: number, label: string) =>
      multi ? `Image ${i + 1}/${files.length}: ${label}` : label;
    const stepId = (i: number, key: string) => `i${i}-${key}`;

    const startStep = (id: string, label: string, detail?: string) => {
      setTrail((prev) => {
        const next: TrailItem = {
          id,
          label,
          detail,
          state: "running",
          startedAt: Date.now(),
        };
        // Only close the previous step belonging to the same image — in
        // multi-image mode, each image owns an independent stream so we
        // must not auto-close steps that belong to other images.
        const prefix = id.split("-")[0];
        const closed: TrailItem[] = prev.map((p) =>
          p.state === "running" && p.id.startsWith(prefix + "-")
            ? { ...p, state: "done" as const, finishedAt: Date.now() }
            : p,
        );
        return [...closed, next];
      });
    };
    const updateStep = (id: string, detail: string) => {
      setTrail((prev) =>
        prev.map((p) => (p.id === id ? { ...p, detail } : p)),
      );
    };
    const finishAll = () =>
      setTrail((prev) =>
        prev.map((p) =>
          p.state === "running"
            ? { ...p, state: "done", finishedAt: Date.now() }
            : p,
        ),
      );
    const setImageState = (
      i: number,
      state: ImageProgress["state"],
      patch: Partial<ImageProgress> = {},
    ) => {
      setImageProgress((prev) =>
        prev.map((p) => (p.index === i ? { ...p, state, ...patch } : p)),
      );
    };

    // Fire all uploads in parallel and merge their per-image
    // ParsedCardOutputs into a single one for downstream reconciliation.
    // Each call has its own SSE stream — we walk them concurrently via
    // Promise.allSettled so a single image failing surfaces as an
    // image-scoped error rather than killing the batch.
    const uploadOne = async (
      f: File,
      idx: number,
    ): Promise<ParsedCardOutput | null> => {
      setImageState(idx, "running");
      startStep(
        stepId(idx, "upload"),
        tag(idx, "Uploading card"),
        `${(f.size / 1024).toFixed(0)} KB`,
      );

      const form = new FormData();
      form.append("file", f, f.name);
      form.append("source_country", sourceCountry);
      if (dob) form.append("child_dob", dob);

      const res = await fetch(`/api/parse-card?stream=1`, {
        method: "POST",
        body: form,
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let perImageResult: ParsedCardOutput | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const { events, remainder } = parseSSEChunk(buf);
        buf = remainder;

        for (const ev of events) {
          const data = ev.data as ProgressEvent;
          if (data.kind === "vision_start") {
            startStep(
              stepId(idx, "vision"),
              tag(idx, "Reading the card with Claude vision"),
              `Opus 4.7 · whole-image pass`,
            );
          } else if (data.kind === "vision_done") {
            updateStep(
              stepId(idx, "vision"),
              `${data.rows} row${data.rows === 1 ? "" : "s"} extracted`,
            );
          } else if (data.kind === "template") {
            startStep(
              stepId(idx, "template"),
              tag(idx, "Card layout"),
              templateLabel(data.id),
            );
          } else if (data.kind === "status") {
            startStep(
              stepId(idx, `status-${ev.type}`),
              tag(idx, data.label),
              data.detail,
            );
          } else if (data.kind === "result") {
            perImageResult = data.body;
            setImageState(idx, "done", { rowCount: data.body.rows.length });
            startStep(
              stepId(idx, "done"),
              tag(
                idx,
                `${data.body.rows.length} dose${
                  data.body.rows.length === 1 ? "" : "s"
                } extracted`,
              ),
            );
          } else if (data.kind === "error") {
            setImageState(idx, "error", { error: data.message });
            setTrail((prev) =>
              prev.map((p) =>
                p.state === "running" && p.id.startsWith(`i${idx}-`)
                  ? {
                      ...p,
                      state: "error",
                      finishedAt: Date.now(),
                      detail: data.message,
                    }
                  : p,
              ),
            );
            throw new Error(data.message);
          }
        }
      }
      return perImageResult;
    };

    try {
      const settled = await Promise.allSettled(
        files.map((f, i) => uploadOne(f, i)),
      );
      const perImageOutputs: ParsedCardOutput[] = [];
      const errors: string[] = [];
      settled.forEach((r, i) => {
        if (r.status === "fulfilled" && r.value) {
          perImageOutputs.push(r.value);
        } else if (r.status === "rejected") {
          errors.push(`Image ${i + 1}: ${r.reason?.message ?? r.reason}`);
        }
      });

      if (perImageOutputs.length === 0) {
        throw new Error(
          errors.length > 0
            ? errors.join(" · ")
            : "No images returned a result.",
        );
      }

      // Merge: concatenate all rows from each per-image output. Row IDs
      // are server-issued UUIDs so collisions are not a concern. We keep
      // the metadata block from the first successful response (it's
      // image-level: language, legibility, card_template, etc. — primarily
      // a per-image attribute and we don't combine those).
      const mergedRows: ParsedCardRow[] = perImageOutputs.flatMap(
        (o) => o.rows,
      );
      const mergedOutput: ParsedCardOutput = {
        ...perImageOutputs[0],
        rows: mergedRows,
      };
      setParsed(mergedOutput);

      if (errors.length > 0) {
        setError(errors.join(" · "));
      }
      finishAll();
      if (startedAtRef.current) {
        setElapsedMs(Date.now() - startedAtRef.current);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setRunning(false);
    }
  }, [files, sourceCountry, dob]);

  // Auto-start once a scenario has been prefilled and schedules are ready.
  // The ref guard means a manual re-run from a scenario URL still works
  // (clicking "Read & reconcile" after the auto-run completes).
  // start() resets progress state before its first await, so it runs from
  // a task rather than the effect body; the cleanup cancels it if the
  // inputs change (or the page unmounts) before it fires.
  useEffect(() => {
    if (!activeScenario || autoStartedRef.current) return;
    if (files.length === 0 || running || !destSchedule || !sourceSchedule) return;
    const timer = setTimeout(() => {
      autoStartedRef.current = true;
      void start();
    }, 0);
    return () => clearTimeout(timer);
  }, [activeScenario, files, running, destSchedule, sourceSchedule, start]);

  // Phase D — Vision Safety Loop. Rows with any field below
  // CONFIDENCE_THRESHOLD must NOT auto-commit to reconciliation; the
  // clinician resolves each one (edit or accept-as-read) first. Mirrors
  // web/lib/trust-gate.ts admit rule. While pendingReview > 0, the
  // reconciliation surface below is replaced by a review banner.
  const pendingReview = useMemo(() => {
    if (!parsed) return [] as ParsedCardRow[];
    return parsed.rows.filter((r) => {
      const action = r.clinician_action;
      if (action === "confirmed" || action === "edited") return false;
      if (r.confidence < CONFIDENCE_THRESHOLD) return true;
      const fc = r.fieldConfidences;
      if (fc) {
        if (fc.antigen !== undefined && fc.antigen < CONFIDENCE_THRESHOLD) return true;
        if (fc.date    !== undefined && fc.date    < CONFIDENCE_THRESHOLD) return true;
      }
      return false;
    });
  }, [parsed]);

  const reviewBlocked = !!parsed && parsed.rows.length > 0 && pendingReview.length > 0;

  // Reconciliation — only computed once Phase D is clear.
  const reconciliation = useMemo(() => {
    if (!parsed || !destSchedule || !dob) return null;
    if (reviewBlocked) return null;
    return reconcile(parsed.rows, destSchedule, dob);
  }, [parsed, destSchedule, dob, reviewBlocked]);

  const ageMonths = useMemo(() => {
    if (!dob) return 0;
    return ageMonthsOn(dob, new Date());
  }, [dob]);

  return (
    <div
      style={{
        minHeight: "100vh",
        background: C.bg,
        color: C.ink,
        fontFamily: F.sans,
      }}
    >
      <PageHeader route="SCAN">
        <Link
          href="/demo"
          style={{
            color: C.mute,
            textDecoration: "none",
            fontFamily: F.mono,
            fontSize: 11,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
          }}
        >
          Full demo
        </Link>
        <Link
          href="/"
          style={{
            color: C.mute,
            textDecoration: "none",
            fontFamily: F.mono,
            fontSize: 11,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
          }}
        >
          Home
        </Link>
      </PageHeader>

      <main
        style={{
          maxWidth: 880,
          margin: "0 auto",
          padding: "32px 24px 80px",
          display: "flex",
          flexDirection: "column",
          gap: 20,
        }}
      >
        {/* Demo-scenario banner (only when /scan?scenario=… prefilled state) */}
        {activeScenario && (
          <div
            style={{
              background: C.tealWash,
              border: `1px solid ${C.tealSoft}`,
              borderLeft: `3px solid ${C.teal}`,
              padding: "10px 14px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              fontFamily: F.mono,
              fontSize: 11.5,
              letterSpacing: "0.08em",
              color: C.teal,
            }}
          >
            <span style={{ textTransform: "uppercase", letterSpacing: "0.14em" }}>
              Demo case · {activeScenario.patient} · {activeScenario.routePill}
            </span>
            <Link
              href="/"
              style={{
                color: C.teal,
                textDecoration: "underline",
                textUnderlineOffset: 2,
              }}
            >
              Pick a different case
            </Link>
          </div>
        )}

        {/* Headline */}
        <div>
          <h1
            style={{
              fontFamily: F.serif,
              fontWeight: 400,
              letterSpacing: "-0.02em",
              fontSize: 32,
              color: C.ink,
              margin: 0,
              lineHeight: 1.15,
            }}
          >
            {activeScenario
              ? "Reading the card, live."
              : "Upload a vaccination card."}
          </h1>
          <p
            style={{
              fontFamily: F.serif,
              fontSize: 16,
              color: C.mute,
              margin: "8px 0 0",
              lineHeight: 1.55,
            }}
          >
            Hathor reads the card, finds the next dose due, lists what was
            missed, and shows the source country and Egypt rules side by side.
          </p>
        </div>

        {/* Patient + upload card */}
        <Card accent="teal">
          <SectionHeader title="Patient" eyebrow="Step 1" />
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: 12,
              marginBottom: 16,
            }}
          >
            <Field label="Date of birth">
              <input
                type="date"
                value={dob}
                disabled={running}
                onChange={(e) => setDob(e.target.value)}
                style={inputStyle}
              />
            </Field>
            <Field label="Card from">
              <CountryCombobox
                value={sourceCountry}
                onChange={setSourceCountry}
                disabled={running}
                placeholder="e.g. Pakistan, Iraq, Yemen…"
                options={SUGGESTED_COUNTRIES}
              />
            </Field>
            <Field label="Reconciling against">
              <input
                value="Egypt · MoHP EPI"
                disabled
                style={{ ...inputStyle, color: C.mute, background: C.ruleSoft }}
              />
            </Field>
          </div>

          <SectionHeader
            title="Vaccination card(s)"
            eyebrow={`Step 2 · up to ${MAX_FILES} images`}
          />
          <Dropzone
            files={files}
            previewUrls={previewUrls}
            onAdd={addFiles}
            onRemove={removeFile}
            disabled={running}
            max={MAX_FILES}
          />

          <div
            style={{
              marginTop: 18,
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 16,
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              onClick={start}
              disabled={files.length === 0 || !dob || running}
              style={primaryButton(files.length === 0 || !dob || running)}
            >
              {running
                ? files.length > 1
                  ? `Reading ${files.length} cards…`
                  : "Reading card…"
                : files.length > 1
                  ? `Read ${files.length} cards & reconcile →`
                  : "Read & reconcile →"}
            </button>
          </div>
        </Card>

        {/* Live thinking panel */}
        {(running || trail.length > 0) && (
          <Card accent="teal">
            <SectionHeader
              title="What Hathor is doing"
              eyebrow={running ? "Live" : elapsedMs ? `Done in ${(elapsedMs / 1000).toFixed(1)}s` : "Trace"}
              tone={running ? "running" : "ok"}
            />
            {imageProgress.length > 1 && (
              <ImageProgressStrip items={imageProgress} />
            )}
            <ThinkingTrail items={trail} />
            {error && (
              <div
                role="alert"
                style={{
                  marginTop: 12,
                  padding: "10px 14px",
                  background: C.badWash,
                  border: `1px solid ${C.bad}`,
                  borderLeft: `3px solid ${C.bad}`,
                  color: C.bad,
                  fontFamily: F.mono,
                  fontSize: 12.5,
                  lineHeight: 1.5,
                }}
              >
                {error}
              </div>
            )}
          </Card>
        )}

        {/* Verdict header — sigil + country pair, lights up the moment
            extraction returns rows. Sets the ceremonial frame for everything
            below: "this child arrived from X, we are reconciling against Y." */}
        {parsed && parsed.rows.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 18,
              padding: "8px 4px 4px",
              animation: "hathor-fade-in 0.4s ease-out both",
            }}
          >
            <HathorSigil size={36} />
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <PharosEyebrow>Verdict · cross-border reconciliation</PharosEyebrow>
              <CountryPair origin={sourceCountry} destination="Egypt" />
            </div>
          </div>
        )}

        {/* Doses extracted */}
        {parsed && parsed.rows.length > 0 && (
          <Card accent="teal">
            <SectionHeader
              title="Doses read from the card"
              eyebrow={`${parsed.rows.length} row${parsed.rows.length === 1 ? "" : "s"}`}
            />
            <DoseTable
              rows={parsed.rows}
              onEdit={(rowId, patch) => {
                setParsed((prev) => {
                  if (!prev) return prev;
                  return {
                    ...prev,
                    rows: prev.rows.map((r) =>
                      (r.row_id ?? "") === rowId
                        ? {
                            ...r,
                            ...patch,
                            // Clinician-edited: full confidence + the
                            // "edited" action so the trust gate accepts
                            // the row and the audit log records the
                            // override.
                            confidence: 1,
                            clinician_action: "edited",
                            clinician_action_at: new Date().toISOString(),
                          }
                        : r,
                    ),
                  };
                });
              }}
              onConfirm={(rowId) => {
                setParsed((prev) => {
                  if (!prev) return prev;
                  return {
                    ...prev,
                    rows: prev.rows.map((r) =>
                      (r.row_id ?? "") === rowId
                        ? {
                            ...r,
                            // Clinician kept the value as read. Trust gate
                            // admits on action="confirmed" regardless of
                            // the underlying confidence; the audit log
                            // records the deliberate accept.
                            clinician_action: "confirmed",
                            clinician_action_at: new Date().toISOString(),
                          }
                        : r,
                    ),
                  };
                });
              }}
            />
          </Card>
        )}

        {/* Phase D blocking banner — shown when any row has a field below
            CONFIDENCE_THRESHOLD and the clinician hasn't yet resolved it.
            Replaces the reconciliation surface (next dose, missed, country
            rules, differences) until every flagged row is edited or kept. */}
        {reviewBlocked && (
          <ReviewRequiredBanner
            count={pendingReview.length}
            total={parsed?.rows.length ?? 0}
          />
        )}

        {/* Next dose + missed */}
        {!reviewBlocked && reconciliation && (
          <>
            <NextDoseCard
              nextAction={reconciliation.nextAction}
              ageMonths={ageMonths}
            />
            <MissedDosesCard
              missed={reconciliation.missed}
              partial={reconciliation.partial}
              recommendedMissing={reconciliation.recommendedMissing}
              schedule={destSchedule}
            />
          </>
        )}

        {/* Country rules — source + Egypt */}
        {!reviewBlocked && sourceSchedule && destSchedule && parsed && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 16,
            }}
          >
            <CountryRulesCard
              schedule={sourceSchedule}
              eyebrow="Card origin"
              accent="copper"
            />
            <CountryRulesCard
              schedule={destSchedule}
              eyebrow="Destination"
              accent="teal"
            />
          </div>
        )}

        {/* Differences (only when source ≠ destination and we have them) */}
        {!reviewBlocked &&
          sourceSchedule &&
          parsed &&
          sourceSchedule.country_code !== destSchedule?.country_code &&
          (sourceSchedule.key_differences_vs_egypt ?? []).length > 0 && (
            <DifferencesCard
              differences={sourceSchedule.key_differences_vs_egypt!}
              sourceName={sourceSchedule.country}
              sourceOnlyAntigens={reconciliation?.sourceOnlyAntigens ?? []}
            />
          )}

        {/* Footer */}
        <div
          style={{
            marginTop: 24,
            padding: "12px 14px",
            borderTop: `1px solid ${C.rule}`,
            fontFamily: F.mono,
            fontSize: 11,
            color: C.faint,
            letterSpacing: "0.06em",
            lineHeight: 1.6,
          }}
        >
          Decision support only — not a prescription. Reconciliation is a
          preliminary diff against the published EPI schedule; a clinician
          must confirm before the child receives any dose.
        </div>
      </main>
    </div>
  );
}

// ── UI primitives ────────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "9px 10px",
  border: `1px solid ${C.rule}`,
  borderRadius: 6,
  background: C.card,
  fontFamily: F.sans,
  fontSize: 14,
  color: C.ink,
  outline: "none",
};

function primaryButton(disabled: boolean): React.CSSProperties {
  return {
    background: disabled ? C.faint : C.teal,
    color: "#fff",
    border: "none",
    borderRadius: 6,
    padding: "10px 18px",
    fontFamily: F.sans,
    fontSize: 14,
    fontWeight: 600,
    letterSpacing: "0.02em",
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "background 0.15s ease",
  };
}

function HathorMark() {
  return (
    <div
      style={{
        width: 40,
        height: 40,
        borderRadius: 8,
        background: C.tealWash,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 1,
      }}
    >
      <span
        style={{
          fontFamily: F.arabic,
          fontSize: 13,
          color: C.teal,
          lineHeight: 1,
        }}
      >
        حتحور
      </span>
      <span
        style={{
          width: 14,
          height: 1,
          background: C.copper,
        }}
      />
    </div>
  );
}

function Card({
  children,
  accent = "teal",
}: {
  children: React.ReactNode;
  accent?: "teal" | "copper" | "amber" | "neutral";
}) {
  const accentColor =
    accent === "teal"
      ? C.teal
      : accent === "copper"
        ? C.copper
        : accent === "amber"
          ? C.amber
          : C.faint;
  return (
    <section
      style={{
        background: C.card,
        border: `1px solid ${C.rule}`,
        borderLeft: `4px solid ${accentColor}`,
        borderRadius: 8,
        padding: "20px 22px",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
      }}
    >
      {children}
    </section>
  );
}

function SectionHeader({
  title,
  eyebrow,
  tone = "neutral",
}: {
  title: string;
  eyebrow?: string;
  tone?: "neutral" | "ok" | "running" | "warn";
}) {
  const eyeColor =
    tone === "ok"
      ? C.ok
      : tone === "warn"
        ? C.amber
        : tone === "running"
          ? C.teal
          : C.mute;
  return (
    <div style={{ marginBottom: 14 }}>
      {eyebrow && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontFamily: F.mono,
            fontSize: 10.5,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: eyeColor,
          }}
        >
          {tone === "running" && <PulseDot />}
          {eyebrow}
        </div>
      )}
      <h2
        style={{
          fontFamily: F.serif,
          fontWeight: 400,
          letterSpacing: "-0.01em",
          fontSize: 19,
          color: C.ink,
          margin: "4px 0 0",
        }}
      >
        {title}
      </h2>
    </div>
  );
}

function PulseDot() {
  return (
    <>
      <span
        aria-hidden
        style={{
          display: "inline-block",
          width: 7,
          height: 7,
          borderRadius: "50%",
          background: C.teal,
          animation: "hathor-pulse 1.4s ease-in-out infinite",
        }}
      />
      <style>
        {`@keyframes hathor-pulse { 0%,100% {opacity: 0.35} 50% {opacity: 1} }`}
      </style>
    </>
  );
}

function ReviewRequiredBanner({
  count,
  total,
}: {
  count: number;
  total: number;
}) {
  return (
    <section
      role="alert"
      style={{
        background: C.amberWash,
        border: `1px solid ${C.amber}`,
        borderLeft: `4px solid ${C.amber}`,
        borderRadius: 8,
        padding: "18px 22px",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
      }}
    >
      <div
        style={{
          fontFamily: F.mono,
          fontSize: 10.5,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          color: C.amber,
        }}
      >
        Clinician review required · Phase D
      </div>
      <h2
        style={{
          fontFamily: F.serif,
          fontWeight: 400,
          letterSpacing: "-0.01em",
          fontSize: 19,
          color: C.ink,
          margin: "6px 0 8px",
        }}
      >
        {count} of {total} row{total === 1 ? "" : "s"} below the confidence threshold
      </h2>
      <p
        style={{
          fontFamily: F.serif,
          fontSize: 14,
          color: C.mute,
          lineHeight: 1.55,
          margin: 0,
        }}
      >
        Reconciliation is paused until every flagged row is resolved. In the
        table above, click any date or antigen to correct it, or{" "}
        <strong style={{ color: C.ink }}>Keep as read</strong> to accept the
        extracted value as the clinician&rsquo;s confirmed reading. Rows at or
        above {Math.round(CONFIDENCE_THRESHOLD * 100)}% confidence auto-commit;
        anything below requires an explicit decision.
      </p>
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span
        style={{
          fontFamily: F.mono,
          fontSize: 10.5,
          letterSpacing: "0.12em",
          textTransform: "uppercase",
          color: C.mute,
        }}
      >
        {label}
      </span>
      {children}
    </label>
  );
}

// ── Country combobox ─────────────────────────────────────────────────────────
// Opens reliably on click, filters as the user types, and still allows
// free-text values that aren't in the suggested list. Replaces a native
// <input list> + <datalist>, which Chrome filters to empty when the input
// already contains an exact match.

function CountryCombobox({
  value,
  onChange,
  options,
  disabled,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  disabled?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  const trimmed = value.trim().toLowerCase();
  const exactMatch = options.some((o) => o.toLowerCase() === trimmed);
  const filtered = useMemo(() => {
    if (!trimmed || exactMatch) return options;
    return options.filter((o) => o.toLowerCase().includes(trimmed));
  }, [options, trimmed, exactMatch]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <input
        type="text"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setHighlight((h) => Math.min(filtered.length - 1, h + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight((h) => Math.max(0, h - 1));
          } else if (e.key === "Enter" && open && filtered[highlight]) {
            e.preventDefault();
            pick(filtered[highlight]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls="hathor-country-listbox"
        style={{ ...inputStyle, paddingRight: 30 }}
      />
      <span
        aria-hidden
        onClick={() => {
          if (disabled) return;
          setOpen((o) => !o);
        }}
        style={{
          position: "absolute",
          right: 10,
          top: "50%",
          transform: "translateY(-50%)",
          pointerEvents: disabled ? "none" : "auto",
          color: C.mute,
          fontSize: 10,
          cursor: disabled ? "default" : "pointer",
          userSelect: "none",
        }}
      >
        ▼
      </span>
      {open && filtered.length > 0 && (
        <ul
          id="hathor-country-listbox"
          role="listbox"
          style={{
            position: "absolute",
            zIndex: 20,
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            margin: 0,
            padding: 4,
            listStyle: "none",
            background: C.card,
            border: `1px solid ${C.rule}`,
            borderRadius: 6,
            boxShadow: "0 6px 20px rgba(15, 23, 42, 0.08)",
            maxHeight: 240,
            overflowY: "auto",
            fontFamily: F.sans,
            fontSize: 14,
          }}
        >
          {filtered.map((c, i) => {
            const active = i === highlight;
            const selected = c.toLowerCase() === trimmed;
            return (
              <li
                key={c}
                role="option"
                aria-selected={selected}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(c);
                }}
                onMouseEnter={() => setHighlight(i)}
                style={{
                  padding: "7px 10px",
                  borderRadius: 4,
                  cursor: "pointer",
                  background: active ? C.tealWash : "transparent",
                  color: C.ink,
                  fontWeight: selected ? 600 : 400,
                }}
              >
                {c}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ── Dropzone ─────────────────────────────────────────────────────────────────

function Dropzone({
  files,
  previewUrls,
  onAdd,
  onRemove,
  disabled,
  max,
}: {
  files: File[];
  previewUrls: string[];
  onAdd: (fs: File[]) => void;
  onRemove: (index: number) => void;
  disabled: boolean;
  max: number;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const handle = (incoming: FileList | File[] | null | undefined) => {
    if (!incoming) return;
    const arr = Array.from(incoming);
    if (arr.length === 0) return;
    onAdd(arr);
  };

  const remaining = Math.max(0, max - files.length);
  const isFull = remaining === 0;
  const empty = files.length === 0;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled && !isFull) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (disabled || isFull) return;
        handle(e.dataTransfer.files);
      }}
      onClick={() => !disabled && !isFull && inputRef.current?.click()}
      style={{
        border: `1.5px dashed ${over ? C.teal : C.rule}`,
        borderRadius: 8,
        padding: empty ? 32 : 14,
        background: over ? C.tealWash : C.bg,
        textAlign: "center",
        cursor: disabled || isFull ? "not-allowed" : "pointer",
        transition: "all 0.15s ease",
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => {
          handle(e.target.files);
          // Reset so re-selecting the same file fires onChange again.
          if (e.target) e.target.value = "";
        }}
        style={{ display: "none" }}
      />
      {empty ? (
        <>
          <div style={{ fontFamily: F.serif, fontSize: 17, color: C.ink, marginBottom: 4 }}>
            Drop up to {max} vaccination cards here, or click to choose
          </div>
          <div style={{ fontFamily: F.mono, fontSize: 11, color: C.mute, letterSpacing: "0.05em" }}>
            JPG · PNG · WEBP · up to 5 MB each · processed in parallel
          </div>
        </>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${Math.min(files.length, max)}, 1fr)`,
              gap: 10,
            }}
          >
            {files.map((f, i) => (
              <FileThumb
                key={`${f.name}-${i}`}
                file={f}
                previewUrl={previewUrls[i]}
                index={i}
                onRemove={(e) => {
                  e.stopPropagation();
                  if (!disabled) onRemove(i);
                }}
                disabled={disabled}
              />
            ))}
          </div>
          <div
            style={{
              fontFamily: F.mono,
              fontSize: 11,
              color: isFull ? C.mute : C.teal,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              marginTop: 4,
            }}
          >
            {isFull
              ? `${files.length} of ${max} images — remove one to swap`
              : `Add up to ${remaining} more — click or drop`}
          </div>
        </div>
      )}
    </div>
  );
}

function FileThumb({
  file,
  previewUrl,
  index,
  onRemove,
  disabled,
}: {
  file: File;
  previewUrl: string | undefined;
  index: number;
  onRemove: (e: React.MouseEvent) => void;
  disabled: boolean;
}) {
  return (
    <div
      style={{
        position: "relative",
        background: C.card,
        border: `1px solid ${C.rule}`,
        borderRadius: 6,
        padding: 8,
        textAlign: "left",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      {previewUrl && (
        <div
          style={{
            position: "relative",
            overflow: "hidden",
            borderRadius: 4,
            border: `1px solid ${C.ruleSoft}`,
            aspectRatio: "4 / 3",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewUrl}
            alt={`Card ${index + 1} preview`}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
          {/* Lighthouse beam — sweeps across the card while extraction runs.
              Pharos metaphor: signal across distance, not a spinner. */}
          {disabled && <div className="hathor-beam" aria-hidden="true" />}
        </div>
      )}
      <div
        style={{
          fontSize: 12,
          color: C.ink,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title={file.name}
      >
        <span style={{ color: C.teal, fontFamily: F.mono, marginRight: 6 }}>
          {index + 1}.
        </span>
        {file.name}
      </div>
      <div style={{ fontFamily: F.mono, fontSize: 10.5, color: C.mute }}>
        {(file.size / 1024).toFixed(0)} KB
      </div>
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Remove image ${index + 1}`}
        style={{
          position: "absolute",
          top: 4,
          right: 4,
          width: 22,
          height: 22,
          borderRadius: "50%",
          border: `1px solid ${C.rule}`,
          background: C.card,
          color: C.mute,
          cursor: disabled ? "not-allowed" : "pointer",
          fontSize: 14,
          lineHeight: 1,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 0,
        }}
      >
        ×
      </button>
    </div>
  );
}

function ImageProgressStrip({ items }: { items: ImageProgress[] }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${items.length}, 1fr)`,
        gap: 8,
        marginBottom: 14,
        paddingBottom: 14,
        borderBottom: `1px solid ${C.ruleSoft}`,
      }}
    >
      {items.map((it) => {
        const tone =
          it.state === "done"
            ? { bg: C.okWash, fg: C.ok, border: C.ok }
            : it.state === "error"
              ? { bg: C.badWash, fg: C.bad, border: C.bad }
              : it.state === "running"
                ? { bg: C.tealWash, fg: C.teal, border: C.teal }
                : { bg: C.bg, fg: C.mute, border: C.rule };
        const label =
          it.state === "done"
            ? `${it.rowCount ?? 0} dose${it.rowCount === 1 ? "" : "s"}`
            : it.state === "error"
              ? "failed"
              : it.state === "running"
                ? "reading…"
                : "queued";
        return (
          <div
            key={it.index}
            style={{
              padding: "8px 10px",
              border: `1px solid ${tone.border}`,
              borderLeft: `3px solid ${tone.border}`,
              borderRadius: 6,
              background: tone.bg,
            }}
          >
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: tone.fg,
              }}
            >
              Image {it.index + 1}
            </div>
            <div
              style={{
                fontSize: 13,
                color: C.ink,
                marginTop: 2,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={it.filename}
            >
              {it.filename}
            </div>
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 11,
                color: tone.fg,
                marginTop: 2,
              }}
            >
              {label}
            </div>
            {it.error && (
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10.5,
                  color: C.bad,
                  marginTop: 2,
                  whiteSpace: "normal",
                }}
              >
                {it.error}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Live thinking trail ──────────────────────────────────────────────────────

function ThinkingTrail({ items }: { items: TrailItem[] }) {
  if (items.length === 0) {
    return (
      <div
        style={{
          fontFamily: F.serif,
          fontSize: 14,
          fontStyle: "italic",
          color: C.mute,
          padding: "8px 0",
        }}
      >
        Waiting to start…
      </div>
    );
  }
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {items.map((it, i) => {
        const dur =
          it.finishedAt && it.startedAt
            ? `${((it.finishedAt - it.startedAt) / 1000).toFixed(1)}s`
            : it.state === "running"
              ? "…"
              : "";
        const marker =
          it.state === "done"
            ? { bg: C.ok, fg: "#fff", char: "✓" }
            : it.state === "error"
              ? { bg: C.bad, fg: "#fff", char: "!" }
              : it.state === "running"
                ? { bg: C.teal, fg: "#fff", char: "•" }
                : { bg: C.faint, fg: "#fff", char: "·" };
        return (
          <li
            key={`${it.id}-${i}`}
            style={{
              display: "grid",
              gridTemplateColumns: "22px 1fr auto",
              gap: 10,
              alignItems: "flex-start",
              padding: "8px 0",
              borderBottom:
                i < items.length - 1 ? `1px solid ${C.ruleSoft}` : "none",
            }}
          >
            <span
              aria-hidden
              style={{
                width: 18,
                height: 18,
                borderRadius: "50%",
                background: marker.bg,
                color: marker.fg,
                fontSize: 10,
                fontFamily: F.mono,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                marginTop: 2,
                animation:
                  it.state === "running"
                    ? "hathor-pulse 1.4s ease-in-out infinite"
                    : "none",
              }}
            >
              {marker.char}
            </span>
            <div>
              <div style={{ fontSize: 14, color: C.ink }}>{it.label}</div>
              {it.detail && (
                <div
                  style={{
                    fontFamily: F.mono,
                    fontSize: 11.5,
                    color: C.mute,
                    marginTop: 3,
                  }}
                >
                  {it.detail}
                </div>
              )}
            </div>
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 11,
                color: C.faint,
                paddingTop: 3,
                whiteSpace: "nowrap",
              }}
            >
              {dur}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ── Doses table (inline-editable, clinician-in-the-loop) ────────────────────

type RowPatch = Partial<Pick<ParsedCardRow, "date" | "antigen">>;

function DoseTable({
  rows,
  onEdit,
  onConfirm,
}: {
  rows: ParsedCardRow[];
  onEdit: (rowId: string, patch: RowPatch) => void;
  onConfirm: (rowId: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => {
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date.localeCompare(b.date);
  });
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr>
            {["Date", "Antigen", "Dose", "Confidence", ""].map((h) => (
              <th
                key={h}
                style={{
                  textAlign: "left",
                  padding: "8px 10px",
                  fontFamily: F.mono,
                  fontSize: 10.5,
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  color: C.mute,
                  borderBottom: `1px solid ${C.rule}`,
                  fontWeight: 500,
                }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
            <DoseRow
              key={r.row_id ?? i}
              row={r}
              onEdit={onEdit}
              onConfirm={onConfirm}
            />
          ))}
        </tbody>
      </table>
      <p
        style={{
          marginTop: 10,
          fontSize: 11.5,
          color: C.mute,
          fontStyle: "italic",
        }}
      >
        Click any date or antigen to correct it, or Keep as read to accept the
        extracted value. Reconciliation runs once every flagged row is resolved.
      </p>
    </div>
  );
}

function DoseRow({
  row,
  onEdit,
  onConfirm,
}: {
  row: ParsedCardRow;
  onEdit: (rowId: string, patch: RowPatch) => void;
  onConfirm: (rowId: string) => void;
}) {
  const rowId = row.row_id ?? "";
  const action = row.clinician_action;
  const edited = action === "edited";
  const confirmed = action === "confirmed";
  const resolved = edited || confirmed;
  const fc = row.fieldConfidences;
  const fieldAmber =
    (fc?.antigen !== undefined && fc.antigen < CONFIDENCE_THRESHOLD) ||
    (fc?.date    !== undefined && fc.date    < CONFIDENCE_THRESHOLD);
  const amber = !resolved && (row.confidence < CONFIDENCE_THRESHOLD || fieldAmber);
  return (
    <tr>
      <td style={tdStyle}>
        <EditableCell
          kind="date"
          value={row.date}
          disabled={!rowId}
          onCommit={(next) => onEdit(rowId, { date: next })}
        />
      </td>
      <td style={{ ...tdStyle, fontWeight: 500 }}>
        <EditableCell
          kind="text"
          value={row.antigen}
          disabled={!rowId}
          onCommit={(next) => onEdit(rowId, { antigen: next ?? "" })}
        />
      </td>
      <td style={tdStyle}>
        {row.doseNumber ?? (row.doseKind === "booster" ? "Booster" : "—")}
      </td>
      <td style={tdStyle}>
        <span
          style={{
            fontFamily: F.mono,
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 4,
            background: amber ? C.amberWash : C.okWash,
            color:      amber ? C.amber    : C.ok,
            border:     `1px solid ${amber ? C.amber : C.ok}`,
          }}
        >
          {Math.round(row.confidence * 100)}%
        </span>
      </td>
      <td style={{ ...tdStyle, color: C.faint, fontFamily: F.mono, fontSize: 10.5 }}>
        {amber && rowId ? (
          <button
            type="button"
            onClick={() => onConfirm(rowId)}
            style={{
              fontFamily: F.mono,
              fontSize: 10.5,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              padding: "3px 8px",
              borderRadius: 4,
              background: C.tealWash,
              color: C.teal,
              border: `1px solid ${C.tealSoft}`,
              cursor: "pointer",
            }}
            title="Accept this row as extracted (clinician confirmed)"
          >
            Keep as read
          </button>
        ) : edited ? (
          "edited"
        ) : confirmed ? (
          "kept"
        ) : (
          ""
        )}
      </td>
    </tr>
  );
}

function EditableCell({
  kind,
  value,
  disabled,
  onCommit,
}: {
  kind: "date" | "text";
  value: string | null;
  disabled?: boolean;
  onCommit: (next: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(value ?? "");

  // Seed the draft from the current value each time editing starts, so an
  // external change (e.g. a re-parse) is picked up without an effect.
  const beginEdit = () => {
    setDraft(value ?? "");
    setEditing(true);
  };

  if (editing && !disabled) {
    return (
      <input
        autoFocus
        type={kind === "date" ? "date" : "text"}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const next = draft.trim();
          const nextValue = kind === "date" ? (next || null) : next;
          if ((nextValue ?? "") !== (value ?? "")) {
            onCommit(nextValue);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(value ?? "");
            setEditing(false);
          }
        }}
        style={{
          font: "inherit",
          fontFamily: F.mono,
          fontSize: 12.5,
          padding: "2px 4px",
          border: `1px solid ${C.teal}`,
          borderRadius: 3,
          outline: "none",
          width: kind === "date" ? 130 : 110,
          background: "white",
        }}
      />
    );
  }

  const display = value ?? "—";
  return (
    <span
      role={disabled ? undefined : "button"}
      tabIndex={disabled ? -1 : 0}
      onClick={() => {
        if (!disabled) beginEdit();
      }}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          beginEdit();
        }
      }}
      style={{
        cursor: disabled ? "default" : "pointer",
        borderBottom: disabled ? "none" : `1px dashed ${C.rule}`,
        padding: "1px 2px",
      }}
      title={disabled ? "" : "Click to edit"}
    >
      {display}
    </span>
  );
}

const tdStyle: React.CSSProperties = {
  padding: "8px 10px",
  borderBottom: `1px solid ${C.ruleSoft}`,
  color: C.ink2,
  fontFamily: F.mono,
  fontSize: 12.5,
};

// ── Next-action card ─────────────────────────────────────────────────────────
//
// Distinguishes "catch-up review now" (an overdue compulsory dose has
// no covering source-card row) from "routine upcoming dose" (every
// past-due dose is at least partially covered, so the next dose is
// the one whose recommended age has not yet arrived). The old card
// always picked the next future dose, which surfaced "DT at 54 months"
// to a 3-year-old missing MMR — exactly the failure case the user
// flagged.

function NextDoseCard({
  nextAction,
  ageMonths,
}: {
  nextAction: NextAction;
  ageMonths: number;
}) {
  if (!nextAction) {
    return (
      <Card accent="teal">
        <SectionHeader
          title="No upcoming compulsory dose under Egyptian EPI"
          eyebrow="Next action"
          tone="ok"
        />
        <p
          style={{
            fontFamily: F.serif,
            fontSize: 14.5,
            color: C.mute,
            margin: 0,
            lineHeight: 1.6,
          }}
        >
          Every compulsory dose recommended for this child&apos;s age has been
          covered. The school-age boosters (DT at 4–6 years) are not yet due.
        </p>
      </Card>
    );
  }

  if (nextAction.kind === "catchup_overdue") {
    const dose = nextAction.coverage.dose;
    return (
      <Card accent="amber">
        <SectionHeader
          title="Catch-up review now"
          eyebrow="Next action"
          tone="warn"
        />
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            gap: 16,
            marginBottom: 12,
          }}
        >
          <Stat label="Most overdue" value={dose.antigen} accent="amber" />
          <Stat label="Dose number" value={String(dose.dose_number)} />
          <Stat label="Recommended at" value={formatScheduleAge(dose)} />
        </div>
        <p
          style={{
            fontFamily: F.serif,
            fontSize: 14,
            color: C.ink2,
            margin: 0,
            lineHeight: 1.6,
          }}
        >
          {nextAction.overdueCount > 1
            ? `${nextAction.overdueCount} compulsory Egypt doses are not covered by the source card. `
            : "1 compulsory Egypt dose is not covered by the source card. "}
          Clinician should reconcile catch-up before scheduling the next routine
          booster.
          {dose.notes ? ` ${dose.notes}` : ""}
        </p>
      </Card>
    );
  }

  const dose = nextAction.coverage.dose;
  const recAge = dose.recommended_age_months ?? 0;
  const monthsUntil = Math.max(0, recAge - ageMonths);
  return (
    <Card accent="teal">
      <SectionHeader title="Next routine dose" eyebrow="Next action" tone="running" />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr 1fr",
          gap: 16,
          marginBottom: 12,
        }}
      >
        <Stat label="Antigen" value={dose.antigen} accent="teal" />
        <Stat label="Dose number" value={String(dose.dose_number)} />
        <Stat label="Recommended at" value={formatScheduleAge(dose)} />
      </div>
      <p
        style={{
          fontFamily: F.serif,
          fontSize: 14,
          color: C.ink2,
          margin: 0,
          lineHeight: 1.6,
        }}
      >
        {monthsUntil < 0.5
          ? "Due now."
          : `Due in about ${Math.round(monthsUntil)} month${
              Math.round(monthsUntil) === 1 ? "" : "s"
            }.`}
        {dose.notes ? ` ${dose.notes}` : ""}
      </p>
    </Card>
  );
}

// ── Coverage gaps card ───────────────────────────────────────────────────────
//
// Two-tier display:
//
//   Section A — "Not covered": compulsory destination doses where NO
//     component was delivered by any source-card row. The clinically
//     hard gaps. Triggers the catch-up framing on the next-action card.
//
//   Section B — "Partially covered": compulsory destination doses
//     where SOME components were delivered (e.g. Pentavalent dose 1
//     covers DPT+Hib+HepB but not IPV → Egypt's Hexavalent dose 1
//     lands here with `IPV` in `missingComponents`). Surfaces the
//     component-equivalence nuance the user explicitly asked for.
//
//   Section C — recommended (private) doses missing.
//
// Schedule-version footer makes the destination schedule's source +
// version explicit so the clinician knows what they're being measured
// against — "Egypt MoHP EPI v2.0 · last updated 2026-04-22" — addressing
// the "versioned schedule source required" complaint.

function MissedDosesCard({
  missed,
  partial,
  recommendedMissing,
  schedule,
}: {
  missed: DoseCoverage[];
  partial: DoseCoverage[];
  recommendedMissing: DoseCoverage[];
  schedule: CountrySchedule | null;
}) {
  if (missed.length === 0 && partial.length === 0 && recommendedMissing.length === 0) {
    return (
      <Card accent="teal">
        <SectionHeader title="Nothing missed" eyebrow="Reconciliation" tone="ok" />
        <p
          style={{
            fontFamily: F.serif,
            fontSize: 14.5,
            color: C.mute,
            margin: 0,
            lineHeight: 1.6,
          }}
        >
          Every compulsory Egyptian EPI dose recommended for this age is fully
          covered by the source card.
        </p>
        <ScheduleVersionFooter schedule={schedule} />
      </Card>
    );
  }

  const accent = missed.length > 0 ? "amber" : partial.length > 0 ? "copper" : "teal";
  const headlineCount = missed.length + partial.length;
  const headline =
    missed.length > 0 || partial.length > 0
      ? `${headlineCount} Egypt schedule item${headlineCount === 1 ? "" : "s"} not fully matched`
      : "Recommended doses missing";

  return (
    <Card accent={accent}>
      <SectionHeader
        title={headline}
        eyebrow="Gaps vs Egypt EPI"
        tone={missed.length > 0 ? "warn" : "neutral"}
      />
      {(missed.length > 0 || partial.length > 0) && (
        <p
          style={{
            fontFamily: F.serif,
            fontSize: 13,
            fontStyle: "italic",
            color: C.mute,
            margin: "0 0 12px",
            lineHeight: 1.55,
          }}
        >
          Some items may be covered by component-equivalent vaccines from the
          source country. For example, Pentavalent covers DPT, HepB, and Hib,
          but does not prove a separate HepB birth dose or IPV unless those
          are documented. Clinician confirmation required.
        </p>
      )}

      {missed.length > 0 && (
        <CoverageSection
          eyebrow="Not covered"
          tone="amber"
          coverages={missed}
        />
      )}

      {partial.length > 0 && (
        <CoverageSection
          eyebrow="Partially covered by component-equivalent"
          tone="copper"
          coverages={partial}
        />
      )}

      {recommendedMissing.length > 0 && (
        <>
          <div
            style={{
              fontFamily: F.mono,
              fontSize: 10.5,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: C.mute,
              marginTop: missed.length > 0 || partial.length > 0 ? 16 : 0,
              marginBottom: 6,
            }}
          >
            Recommended (private uptake)
          </div>
          <ul style={listStyle}>
            {recommendedMissing.map((c, i) => (
              <li
                key={`r-${c.dose.antigen}-${c.dose.dose_number}-${i}`}
                style={listItemStyle}
              >
                <span style={{ fontWeight: 500 }}>{c.dose.antigen}</span>
                <span style={{ color: C.mute }}> · dose {c.dose.dose_number}</span>
                <span
                  style={{
                    color: C.faint,
                    marginLeft: 8,
                    fontFamily: F.mono,
                    fontSize: 11.5,
                  }}
                >
                  at {formatScheduleAge(c.dose)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <ScheduleVersionFooter schedule={schedule} />
    </Card>
  );
}

function CoverageSection({
  eyebrow,
  tone,
  coverages,
}: {
  eyebrow: string;
  tone: "amber" | "copper";
  coverages: DoseCoverage[];
}) {
  const chipBg = tone === "amber" ? C.amberWash : "#FBF6EC";
  const chipBorder = tone === "amber" ? C.amber : C.copper;
  const chipColor = tone === "amber" ? C.amber : C.copperInk;
  return (
    <div style={{ marginBottom: 14 }}>
      <div
        style={{
          fontFamily: F.mono,
          fontSize: 10.5,
          letterSpacing: "0.12em",
          textTransform: "uppercase",
          color: tone === "amber" ? C.amber : C.copperInk,
          marginBottom: 8,
        }}
      >
        {eyebrow}
      </div>
      <ul style={listStyle}>
        {coverages.map((cov, i) => (
          <li
            key={`${cov.dose.antigen}-${cov.dose.dose_number}-${i}`}
            style={{ ...listItemStyle, paddingLeft: 0 }}
          >
            <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 6 }}>
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 11,
                  padding: "2px 7px",
                  borderRadius: 4,
                  background: chipBg,
                  border: `1px solid ${chipBorder}`,
                  color: chipColor,
                  whiteSpace: "nowrap",
                }}
              >
                {tone === "amber" ? "Not covered" : "Partial"}
              </span>
              <span style={{ fontWeight: 500 }}>{cov.dose.antigen}</span>
              <span style={{ color: C.mute }}>· dose {cov.dose.dose_number}</span>
              <span
                style={{
                  color: C.faint,
                  fontFamily: F.mono,
                  fontSize: 11.5,
                }}
              >
                at {formatScheduleAge(cov.dose)}
              </span>
            </div>
            {cov.dose.components && cov.dose.components.length > 1 && (
              <div
                style={{
                  marginTop: 4,
                  fontFamily: F.mono,
                  fontSize: 11.5,
                  color: C.mute,
                  lineHeight: 1.5,
                }}
              >
                Components: {cov.dose.components.join(" + ")}
                {cov.delivered.length > 0 && (
                  <>
                    {" · "}
                    <span style={{ color: C.ok }}>
                      delivered: {cov.delivered.map((d) => d.component).join(", ")}
                      {cov.delivered[0]?.rowAntigen
                        ? ` (via ${cov.delivered[0].rowAntigen})`
                        : ""}
                    </span>
                  </>
                )}
                {cov.missingComponents.length > 0 && (
                  <>
                    {" · "}
                    <span style={{ color: chipColor }}>
                      still missing: {cov.missingComponents.join(", ")}
                    </span>
                  </>
                )}
              </div>
            )}
            {cov.clinicalNote && (
              <div
                style={{
                  marginTop: 6,
                  paddingLeft: 10,
                  borderLeft: `2px solid ${chipBorder}`,
                  fontFamily: F.serif,
                  fontSize: 12.5,
                  fontStyle: "italic",
                  color: C.ink2,
                  lineHeight: 1.55,
                }}
              >
                {cov.clinicalNote}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ScheduleVersionFooter({ schedule }: { schedule: CountrySchedule | null }) {
  if (!schedule) return null;
  const parts: string[] = [schedule.country];
  if (schedule.version) parts.push(`schedule v${schedule.version}`);
  if (schedule.last_updated) parts.push(`updated ${schedule.last_updated}`);
  return (
    <div
      style={{
        marginTop: 14,
        paddingTop: 12,
        borderTop: `1px solid ${C.ruleSoft}`,
        fontFamily: F.mono,
        fontSize: 10.5,
        color: C.faint,
        letterSpacing: "0.06em",
        lineHeight: 1.5,
      }}
    >
      Measured against: {parts.join(" · ")}. Schedules change over time and
      between public and private sectors — clinician confirmation required.
    </div>
  );
}

// ── Country rules card ───────────────────────────────────────────────────────

function CountryRulesCard({
  schedule,
  eyebrow,
  accent,
}: {
  schedule: CountrySchedule;
  eyebrow: string;
  accent: "teal" | "copper";
}) {
  const items = (schedule.key_features ?? []).slice(0, 6);
  return (
    <Card accent={accent}>
      <SectionHeader title={schedule.country} eyebrow={eyebrow} />
      {items.length > 0 ? (
        <ul style={listStyle}>
          {items.map((f, i) => (
            <li key={i} style={{ ...listItemStyle, fontFamily: F.serif, fontSize: 13.5 }}>
              {f}
            </li>
          ))}
        </ul>
      ) : (
        <p
          style={{
            fontFamily: F.serif,
            fontSize: 13.5,
            color: C.mute,
            margin: 0,
            lineHeight: 1.6,
          }}
        >
          No country-specific notes are bundled with this schedule.
        </p>
      )}
      {schedule.source_urls && schedule.source_urls.length > 0 && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 12,
            borderTop: `1px solid ${C.ruleSoft}`,
            fontFamily: F.mono,
            fontSize: 10.5,
            color: C.faint,
            letterSpacing: "0.06em",
            lineHeight: 1.5,
          }}
        >
          Source: {schedule.source}
        </div>
      )}
    </Card>
  );
}

// ── Differences card ─────────────────────────────────────────────────────────

function DifferencesCard({
  differences,
  sourceName,
  sourceOnlyAntigens,
}: {
  differences: string[];
  sourceName: string;
  sourceOnlyAntigens: string[];
}) {
  return (
    <Card accent="copper">
      <SectionHeader
        title={`What is different between ${sourceName} and Egypt`}
        eyebrow="Side-by-side"
      />
      <ul style={listStyle}>
        {differences.slice(0, 8).map((d, i) => (
          <li key={i} style={{ ...listItemStyle, fontFamily: F.serif, fontSize: 13.5 }}>
            {d}
          </li>
        ))}
      </ul>
      {sourceOnlyAntigens.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div
            style={{
              fontFamily: F.mono,
              fontSize: 10.5,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: C.copperInk,
              marginBottom: 6,
            }}
          >
            On the {sourceName} card · not on Egypt&apos;s schedule
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {sourceOnlyAntigens.map((a) => (
              <span
                key={a}
                style={{
                  fontFamily: F.mono,
                  fontSize: 11,
                  padding: "3px 8px",
                  background: "#FBF6EC",
                  border: `1px solid ${C.copper}`,
                  color: C.copperInk,
                  borderRadius: 4,
                }}
              >
                {a}
              </span>
            ))}
          </div>
          <p
            style={{
              fontFamily: F.serif,
              fontSize: 12.5,
              fontStyle: "italic",
              color: C.mute,
              margin: "10px 0 0",
              lineHeight: 1.55,
            }}
          >
            Preserve these on the record — Egypt does not require them, but they
            should not be flagged as missing either.
          </p>
        </div>
      )}
    </Card>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "teal" | "amber";
}) {
  const valueColor = accent === "teal" ? C.teal : accent === "amber" ? C.amber : C.ink;
  return (
    <div>
      <div
        style={{
          fontFamily: F.mono,
          fontSize: 10.5,
          letterSpacing: "0.12em",
          textTransform: "uppercase",
          color: C.mute,
          marginBottom: 4,
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontFamily: F.serif,
          fontSize: 22,
          fontWeight: 400,
          letterSpacing: "-0.01em",
          color: valueColor,
          lineHeight: 1.1,
        }}
      >
        {value}
      </div>
    </div>
  );
}

const listStyle: React.CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const listItemStyle: React.CSSProperties = {
  paddingLeft: 14,
  position: "relative",
  color: C.ink2,
  lineHeight: 1.55,
};

function templateLabel(id: string): string {
  switch (id) {
    case "egypt_mohp_mandatory_childhood_immunization":
      return "Egyptian MoHP mandatory childhood immunization card";
    case "who_icvp_international_certificate":
      return "WHO/IHR International Certificate of Vaccination";
    case "unknown_vaccine_card":
      return "Unknown layout — will use whole-image read";
    default:
      return id;
  }
}
