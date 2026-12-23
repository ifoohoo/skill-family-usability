import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalJson, sha256Prefixed } from "./digest.mjs";
import {
  DEFAULT_CRITIQUE_CONCURRENCY,
  MAX_CRITIQUE_CONCURRENCY,
  MIN_CRITIQUE_CONCURRENCY,
  VISUAL_CRITIQUE_EXIT_CODES,
  VISUAL_CRITIQUE_KIND,
  VISUAL_CRITIQUE_RECEIPT_FILENAME,
  VISUAL_CRITIQUE_SCHEMA_VERSION,
  buildVisualCritiqueMethodIdentity,
  loadVisualCritiquePromptTemplate,
} from "./critique-constants.mjs";
import { parseCritiqueJsonOutput, resolveCritiqueAdapter } from "./critique-adapters.mjs";
import { selectCritiqueFrames } from "./critique-selector.mjs";

function configError(message, code = "CONFIG_ERROR") {
  const err = new Error(message);
  err.code = code;
  err.exitCode = VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR;
  return err;
}

export function normalizeCritiqueConcurrency(value) {
  const parsed =
    value === undefined || value === null || value === ""
      ? DEFAULT_CRITIQUE_CONCURRENCY
      : Number(value);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_CRITIQUE_CONCURRENCY ||
    parsed > MAX_CRITIQUE_CONCURRENCY
  ) {
    throw configError(
      `并发数必须是 ${MIN_CRITIQUE_CONCURRENCY}..${MAX_CRITIQUE_CONCURRENCY} 的整数，实际: ${String(value)}`,
    );
  }
  return parsed;
}

export async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const results = new Array(list.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, list.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function createTracker() {
  const state = { initialCalls: 0, confirmationCalls: 0, latencies: [] };
  return {
    state,
    recordCall(phase, durationMs) {
      if (phase === "confirmation") state.confirmationCalls += 1;
      else state.initialCalls += 1;
      const ms = Number(durationMs);
      if (Number.isFinite(ms)) state.latencies.push(Math.max(0, ms));
    },
  };
}

function createFreshFrameDir(sourcePath) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "vc-frame-"));
  const framePath = path.join(tmpDir, "frame.png");
  try {
    if (!sourcePath || !existsSync(sourcePath)) {
      throw configError(`找不到单帧图像源文件: ${String(sourcePath)}`);
    }
    copyFileSync(sourcePath, framePath);
    const entries = readdirSync(tmpDir);
    if (entries.length !== 1 || entries[0] !== "frame.png") {
      const err = new Error(`单帧临时目录必须且只能包含 frame.png，实际: ${entries.join(",")}`);
      err.code = "FRAME_DIR_NOT_CLEAN";
      err.exitCode = VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR;
      throw err;
    }
    return { tmpDir, framePath };
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

async function callAdapterOnce({ adapter, frame, prompt, phase, attempt, timeoutMs, tracker }) {
  const sourcePath =
    frame.sourcePath ?? (frame.file && existsSync(frame.file) ? frame.file : null);
  const { tmpDir, framePath } = createFreshFrameDir(sourcePath);
  const started = Date.now();
  try {
    const result = await adapter.critique({
      tmpDir,
      framePath,
      prompt,
      maxFramesPerCall: 1,
      phase,
      attempt,
      frameId: frame.frameId,
      frameHash: frame.frameHash,
      model: adapter.model,
      timeoutMs,
    });
    const durationMs = Number.isFinite(Number(result?.durationMs))
      ? Math.max(0, Number(result.durationMs))
      : Math.max(0, Date.now() - started);
    tracker.recordCall(phase, durationMs);
    return { rawOutput: result?.rawOutput, durationMs };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function callWithRetry({ adapter, frame, prompt, phase, timeoutMs, tracker }) {
  let lastError = null;
  let latencyMs = 0;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const call = await callAdapterOnce({
      adapter,
      frame,
      prompt,
      phase,
      attempt,
      timeoutMs,
      tracker,
    });
    latencyMs += call.durationMs;
    const parsed = parseCritiqueJsonOutput(call.rawOutput);
    if (parsed.ok) {
      return { parsed: parsed.value, callCount: attempt, latencyMs };
    }
    lastError = parsed.error;
  }
  const err = new Error(`视觉评审输出在重试后仍非合法 JSON: ${lastError}`);
  err.code = "INVALID_JSON";
  err.exitCode = VISUAL_CRITIQUE_EXIT_CODES.ENV_NOT_RUN;
  throw err;
}

function normalizeCompareText(value) {
  return String(value ?? "").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

function bigrams(text) {
  const chars = [...text];
  if (chars.length < 2) return new Set(chars);
  const pairs = new Set();
  for (let i = 0; i < chars.length - 1; i += 1) pairs.add(chars[i] + chars[i + 1]);
  return pairs;
}

function findConfirmationMatch(candidate, confirmationFindings) {
  const candidateSymptom = normalizeCompareText(candidate.symptom);
  const candidateGrams = bigrams(candidateSymptom + normalizeCompareText(candidate.visibleEvidence));
  return confirmationFindings.find((finding) => {
    if (finding.severity !== "P0" && finding.severity !== "P1") return false;
    const sameZone = finding.zone === candidate.zone;
    const symptom = normalizeCompareText(finding.symptom);
    if (sameZone && symptom === candidateSymptom) return true;
    const otherGrams = bigrams(symptom + normalizeCompareText(finding.visibleEvidence));
    let shared = 0;
    for (const gram of candidateGrams) if (otherGrams.has(gram)) shared += 1;
    const total = candidateGrams.size + otherGrams.size;
    const dice = total === 0 ? 0 : (2 * shared) / total;
    return (sameZone && (dice >= 0.15 || shared >= 3)) || (!sameZone && dice >= 0.30 && shared >= 5);
  }) ?? null;
}

function findingRecord(finding, frame, extra = {}) {
  return {
    frameId: frame.frameId,
    frameHash: frame.frameHash,
    severity: finding.severity,
    zone: finding.zone,
    symptom: finding.symptom,
    visibleEvidence: finding.visibleEvidence,
    userConsequence: finding.userConsequence,
    ...extra,
  };
}

function tasteNoteRecord(note, frame) {
  return {
    frameId: frame.frameId,
    frameHash: frame.frameHash,
    zone: note.zone,
    note: note.note,
  };
}

async function reviewFrame({ frame, adapter, prompt, timeoutMs, tracker }) {
  const initial = await callWithRetry({
    adapter,
    frame,
    prompt,
    phase: "initial",
    timeoutMs,
    tracker,
  });
  let callCount = initial.callCount;
  let latencyMs = initial.latencyMs;
  const confirmedFindings = [];
  const pendingTriage = [];
  const p2Findings = [];
  const suspectFindings = [];
  const confirmationPasses = [];
  const tasteNotes = initial.parsed.tasteNotes.map((note) => tasteNoteRecord(note, frame));
  for (const finding of initial.parsed.findings) {
    if (finding.severity === "P2") p2Findings.push(findingRecord(finding, frame));
    else suspectFindings.push(finding);
  }
  let confirmation = null;
  if (suspectFindings.length > 0) {
    try {
      confirmation = await callWithRetry({
        adapter,
        frame,
        prompt,
        phase: "confirmation",
        timeoutMs,
        tracker,
      });
      callCount += confirmation.callCount;
      latencyMs += confirmation.latencyMs;
    } catch {
      confirmation = null;
    }
  }
  for (const finding of suspectFindings) {
    const matched = confirmation
      ? findConfirmationMatch(finding, confirmation.parsed.findings)
      : null;
    if (matched) {
      confirmedFindings.push(findingRecord(finding, frame, { confirmations: 2 }));
      confirmationPasses.push({
        frameId: frame.frameId,
        frameHash: frame.frameHash,
        severity: finding.severity,
        zone: finding.zone,
        symptom: finding.symptom,
        confirmations: 2,
        outcome: "confirmed",
      });
    } else {
      pendingTriage.push(
        findingRecord(finding, frame, { confirmations: 1, confirmationStatus: "pending_triage" }),
      );
      confirmationPasses.push({
        frameId: frame.frameId,
        frameHash: frame.frameHash,
        severity: finding.severity,
        zone: finding.zone,
        symptom: finding.symptom,
        confirmations: 1,
        outcome: "pending_triage",
      });
    }
  }

  return {
    frameId: frame.frameId,
    file: frame.file,
    frameHash: frame.frameHash,
    firstEyeFocus: initial.parsed.firstEyeFocus,
    confirmedFindings,
    pendingTriage,
    p2Findings,
    tasteNotes,
    confirmationPasses,
    callCount,
    latencyMs,
    carriedOver: false,
  };
}

function summarizeCost(tracker, startedAt, concurrency) {
  const samples = tracker.state.latencies;
  const totalCalls = tracker.state.initialCalls + tracker.state.confirmationCalls;
  const sum = samples.reduce((acc, value) => acc + value, 0);
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted.length > 0 ? sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] : 0;
  return {
    totalCalls,
    initialCalls: tracker.state.initialCalls,
    confirmationCalls: tracker.state.confirmationCalls,
    totalWallClockMs: Math.max(0, Date.now() - startedAt),
    avgFrameLatencyMs: Number((samples.length > 0 ? sum / samples.length : 0).toFixed(3)),
    p95FrameLatencyMs: Number(p95.toFixed(3)),
    maxFrameLatencyMs: Number((sorted.length > 0 ? sorted[sorted.length - 1] : 0).toFixed(3)),
    concurrency,
  };
}

export function evaluateCritiqueGate(receipt) {
  if (
    !receipt ||
    typeof receipt !== "object" ||
    !Array.isArray(receipt.confirmedFindings) ||
    !Array.isArray(receipt.pendingTriage)
  ) {
    return {
      decision: "BLOCKED",
      passed: false,
      blocked: true,
      reason: "收据缺少 confirmedFindings 或 pendingTriage 数组，失败关闭",
      confirmedFindingsCount: 0,
      pendingTriageCount: 0,
    };
  }
  const confirmedCount = receipt.confirmedFindings.length;
  const pendingCount = receipt.pendingTriage.length;
  const blocked = confirmedCount > 0 || pendingCount > 0;
  return {
    decision: blocked ? "BLOCKED" : "PASS",
    passed: !blocked,
    blocked,
    reason: blocked
      ? `存在 ${confirmedCount} 条已确认 P0/P1 与 ${pendingCount} 条 pending_triage，视觉秩序门禁阻断`
      : "无已确认 P0/P1 且无 pending_triage，视觉秩序门禁放行",
    confirmedFindingsCount: confirmedCount,
    pendingTriageCount: pendingCount,
  };
}

function pickMethodIdentity(identity) {
  const fields = [
    "packageName",
    "exactVersion",
    "skillId",
    "skillSha256",
    "promptTemplateSha256",
  ];
  const result = {};
  for (const field of fields) {
    const value = identity?.[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw configError(`methodIdentity 缺少有效字段: ${field}`);
    }
    result[field] = value;
  }
  return result;
}

export function writeImmutableCritiqueReceipt(outDir, receipt) {
  if (!outDir || typeof outDir !== "string") {
    throw configError("写入视觉挑刺收据必须提供 outDir");
  }
  const resolvedDir = path.resolve(outDir);
  mkdirSync(resolvedDir, { recursive: true });
  const receiptPath = path.join(resolvedDir, VISUAL_CRITIQUE_RECEIPT_FILENAME);
  if (existsSync(receiptPath)) {
    throw configError(`不可变收据已存在，拒绝覆盖: ${receiptPath}`, "RECEIPT_EXISTS");
  }
  try {
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
  } catch (err) {
    if (err && err.code === "EEXIST") {
      throw configError(`不可变收据已存在，拒绝覆盖: ${receiptPath}`, "RECEIPT_EXISTS");
    }
    throw err;
  }
  return receiptPath;
}

function toCarriedRecord(entry) {
  return {
    frameId: entry.frameId,
    file: entry.file,
    frameHash: entry.frameHash,
    firstEyeFocus: entry.firstEyeFocus,
    confirmedFindings: entry.confirmedFindings ?? [],
    pendingTriage: entry.pendingTriage ?? [],
    p2Findings: entry.p2Findings ?? [],
    tasteNotes: entry.tasteNotes ?? [],
    confirmationPasses: entry.confirmationPasses ?? [],
    callCount: Number.isInteger(entry.callCount) && entry.callCount > 0 ? entry.callCount : 1,
    latencyMs: Number.isFinite(Number(entry.latencyMs)) ? Number(entry.latencyMs) : 0,
    carriedOver: true,
  };
}

export async function runVisualCritique(options = {}) {
  const startedAt = Date.now();
  const concurrency = normalizeCritiqueConcurrency(options.concurrency);
  const adapterOptions = options.adapterOptions
    ? { ...options, ...options.adapterOptions }
    : options;
  const adapter = resolveCritiqueAdapter(options.adapter ?? options.adapterId ?? "mock", adapterOptions);
  const isolationProof = adapter.isolationProof;
  const reviewerHostAndModel = {
    adapterId: adapter.id,
    host: adapter.host,
    model: adapter.model,
    isolationProof,
  };
  const methodIdentity = pickMethodIdentity(
    options.methodIdentity ?? buildVisualCritiqueMethodIdentity(options.methodIdentityOptions ?? {}),
  );
  const prompt = options.prompt ?? loadVisualCritiquePromptTemplate(options.promptPath);
  const selection = selectCritiqueFrames({
    frames: options.frames,
    baselineHashes: options.baselineHashes,
    capacityContract: options.capacityContract,
    exemptions: options.exemptions,
    nearThresholdFrames: options.nearThresholdFrames,
    digests: options.digests,
    prevReceipt: options.prevReceipt,
    methodIdentity,
    reviewerHostAndModel,
    selectionPolicy: options.selectionPolicy,
  });
  const tracker = createTracker();
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 60000;
  const executed = await runWithConcurrency(selection.toExecute, concurrency, (entry) =>
    reviewFrame({ frame: entry, adapter, prompt, timeoutMs, tracker }),
  );
  executed.sort(
    (a, b) => a.frameId.localeCompare(b.frameId) || a.file.localeCompare(b.file),
  );
  const carriedOverFrames = selection.carriedOver.map(toCarriedRecord);
  const allFrameRecords = [...executed, ...carriedOverFrames];
  const confirmationPasses = allFrameRecords.flatMap((record) => record.confirmationPasses);
  const confirmedFindings = allFrameRecords.flatMap((record) => record.confirmedFindings);
  const pendingTriage = allFrameRecords.flatMap((record) => record.pendingTriage);
  const p2Findings = allFrameRecords.flatMap((record) => record.p2Findings);
  const tasteNotes = allFrameRecords.flatMap((record) => record.tasteNotes);
  const costSummary = summarizeCost(tracker, startedAt, concurrency);
  const gateDecision = evaluateCritiqueGate({ confirmedFindings, pendingTriage });
  const receiptBase = {
    schemaVersion: VISUAL_CRITIQUE_SCHEMA_VERSION,
    kind: VISUAL_CRITIQUE_KIND,
    methodIdentity,
    reviewerHostAndModel,
    selectionPolicyDigest: selection.selectionPolicyDigest,
    selectedFramesManifestDigest: selection.selectedFramesManifestDigest,
    executedFrames: executed,
    carriedOverFrames,
    confirmationPasses,
    confirmedFindings,
    pendingTriage,
    p2Findings,
    tasteNotes,
    costSummary,
    gateDecision,
  };
  const receiptDigest = sha256Prefixed(canonicalJson(receiptBase));
  const receipt = { ...receiptBase, receiptDigest };
  let receiptPath = null;
  if (options.outDir) receiptPath = writeImmutableCritiqueReceipt(options.outDir, receipt);
  return {
    ok: gateDecision.passed,
    exitCode: gateDecision.passed
      ? VISUAL_CRITIQUE_EXIT_CODES.OK
      : VISUAL_CRITIQUE_EXIT_CODES.GATE_BLOCKED,
    receipt,
    receiptPath,
    selection,
  };
}

export const runCritiqueHarness = runVisualCritique;
export const runCritiqueRun = runVisualCritique;
