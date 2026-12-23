import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SEVERITY_TO_CATEGORY } from "./constants.mjs";

export const VALID_AUTONOMOUS_ACTION_TYPES = Object.freeze([
  "click",
  "clickAt",
  "fill",
  "select",
  "scroll",
  "pressKey",
  "wait",
  "back",
  "complete",
  "abandon",
]);

function normalizeNextAction(rawAction) {
  if (rawAction === undefined || rawAction === null) return { ok: true, value: null };
  if (typeof rawAction !== "object" || Array.isArray(rawAction)) {
    return { ok: false, error: "nextAction 必须是对象或 null" };
  }
  const type = typeof rawAction.type === "string" ? rawAction.type.trim() : "";
  if (!VALID_AUTONOMOUS_ACTION_TYPES.includes(type)) {
    return { ok: false, error: `nextAction.type 非法: ${String(rawAction.type)}` };
  }
  const normalized = { type };
  if (rawAction.markId !== undefined && rawAction.markId !== null) {
    const n = Number(rawAction.markId);
    if (!Number.isInteger(n) || n < 1) {
      return { ok: false, error: "nextAction.markId 必须是正整数" };
    }
    normalized.markId = n;
  }
  if (type === "click" || type === "fill" || type === "select") {
    if (!normalized.markId) {
      return { ok: false, error: `动作 ${type} 必须提供正整数 markId` };
    }
  }
  if (type === "clickAt") {
    const xNorm = Number(rawAction.xNorm);
    const yNorm = Number(rawAction.yNorm);
    if (!Number.isFinite(xNorm) || !Number.isFinite(yNorm) || xNorm < 0 || xNorm > 1 || yNorm < 0 || yNorm > 1) {
      return { ok: false, error: "动作 clickAt 必须提供 0..1 范围内的 xNorm 与 yNorm" };
    }
    normalized.xNorm = xNorm;
    normalized.yNorm = yNorm;
  }
  if (type === "fill" || type === "select") {
    normalized.value = String(rawAction.value ?? "");
  }
  if (type === "scroll") {
    normalized.direction = rawAction.direction === "up" ? "up" : "down";
    if (rawAction.amountPx !== undefined) {
      const px = Number(rawAction.amountPx);
      if (Number.isFinite(px) && px > 0) normalized.amountPx = Math.floor(px);
    }
  }
  if (type === "pressKey") {
    normalized.key = typeof rawAction.key === "string" && rawAction.key.trim() ? rawAction.key.trim() : "Enter";
  }
  if (type === "wait") {
    const ms = Number(rawAction.ms);
    normalized.ms = Number.isFinite(ms) && ms >= 200 ? Math.min(3000, Math.floor(ms)) : 1500;
  }
  if (typeof rawAction.reason === "string" && rawAction.reason.trim()) {
    normalized.reason = rawAction.reason.trim().slice(0, 400);
  }
  return { ok: true, value: normalized };
}

export function parseWalkerJsonOutput(rawOutput) {
  if (rawOutput && typeof rawOutput === "object" && !Array.isArray(rawOutput)) {
    return validateParsedWalkerPayload(rawOutput);
  }
  if (typeof rawOutput !== "string") {
    return { ok: false, error: "walker 输出不是字符串或 JSON 对象" };
  }
  let text = rawOutput.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) {
    text = fenced[1].trim();
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `JSON 解析失败: ${err.message}` };
  }
  return validateParsedWalkerPayload(parsed);
}

function validateParsedWalkerPayload(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "walker JSON 顶层必须是对象" };
  }
  if (typeof parsed.screenUnderstanding !== "string" || parsed.screenUnderstanding.trim().length === 0) {
    return { ok: false, error: "缺少非空 screenUnderstanding 字段" };
  }
  if (typeof parsed.expectedNextStep !== "string" || parsed.expectedNextStep.trim().length === 0) {
    return { ok: false, error: "缺少非空 expectedNextStep 字段" };
  }
  if (!Array.isArray(parsed.findings)) {
    return { ok: false, error: "缺少 findings 数组字段" };
  }
  const normalizedFindings = [];
  for (let i = 0; i < parsed.findings.length; i += 1) {
    const f = parsed.findings[i];
    if (!f || typeof f !== "object") {
      return { ok: false, error: `findings[${i}] 必须是对象` };
    }
    if (!["P0", "P1", "P2"].includes(f.severity)) {
      return { ok: false, error: `findings[${i}].severity 必须是 P0|P1|P2` };
    }
    if (typeof f.symptom !== "string" || f.symptom.trim().length === 0) {
      return { ok: false, error: `findings[${i}].symptom 必须是非空字符串` };
    }
    if (typeof f.evidence !== "string" || f.evidence.trim().length === 0) {
      return { ok: false, error: `findings[${i}].evidence 必须是非空字符串` };
    }
    normalizedFindings.push({
      severity: f.severity,
      category:
        typeof f.category === "string" && f.category.trim().length > 0
          ? f.category.trim()
          : SEVERITY_TO_CATEGORY[f.severity],
      verdictCode: typeof f.verdictCode === "string" ? f.verdictCode.trim() : "",
      symptom: f.symptom.trim(),
      evidence: f.evidence.trim(),
      ...(Number.isInteger(Number(f.markId)) && Number(f.markId) > 0 ? { markId: Number(f.markId) } : {}),
      ...(typeof f.visualCertainty === "string" && ["CONFIRMED", "UNCERTAIN"].includes(f.visualCertainty)
        ? { visualCertainty: f.visualCertainty }
        : {}),
    });
  }
  const actionCheck = normalizeNextAction(parsed.nextAction);
  if (!actionCheck.ok) {
    return { ok: false, error: actionCheck.error };
  }
  return {
    ok: true,
    value: {
      screenUnderstanding: parsed.screenUnderstanding.trim(),
      priorExpectationCheck:
        typeof parsed.priorExpectationCheck === "string" ? parsed.priorExpectationCheck.trim() : null,
      expectedNextStep: parsed.expectedNextStep.trim(),
      findings: normalizedFindings,
      ...(actionCheck.value ? { nextAction: actionCheck.value } : {}),
    },
  };
}

export function createMockWalkerAdapter(options = {}) {
  const {
    responses = [],
    meta = {},
    probeResult = { ok: true },
    onHop = null,
  } = options;

  let callIndex = 0;
  const recordedCalls = [];

  const resolvedMeta = {
    hostName: meta.hostName ?? "mock",
    modelProvider: meta.modelProvider ?? "mock",
    modelId: meta.modelId ?? "mock-replay-v1",
    isolationLevel: meta.isolationLevel ?? "L-C",
    fsIsolation: meta.fsIsolation ?? "attachment-only",
  };

  return {
    meta: resolvedMeta,
    recordedCalls,
    async probe() {
      return probeResult;
    },
    async runHop(context) {
      const idx = callIndex;
      callIndex += 1;
      const frameExistsAtCall = Boolean(context.frameImagePath && existsSync(context.frameImagePath));
      const record = {
        callIndex: idx,
        hop: context.hop,
        attempt: context.attempt ?? 1,
        frameImagePath: context.frameImagePath,
        somFrameImagePath: context.somFrameImagePath ?? null,
        personaTextPath: context.personaTextPath,
        frameExistsAtCall,
      };
      recordedCalls.push(record);

      if (typeof onHop === "function") {
        const custom = await onHop(context, record);
        if (custom) return custom;
      }

      const scripted = responses[idx];
      if (scripted !== undefined) {
        if (typeof scripted === "function") {
          return scripted(context, record);
        }
        return {
          outcome: scripted.outcome ?? "OK",
          rawOutput: scripted.rawOutput,
          launchArgsSummary: scripted.launchArgsSummary ?? ["mock-walker", "--attachment-only"],
          durationMs: scripted.durationMs ?? 5,
          detail: scripted.detail,
        };
      }

      return {
        outcome: "OK",
        rawOutput: JSON.stringify({
          screenUnderstanding: `Mock 盲测观察第 ${context.hop} 跳画面`,
          priorExpectationCheck: context.hop === 1 ? null : "上一跳预期基本一致",
          expectedNextStep: "继续点击主流程下一步入口",
          findings: [],
        }),
        launchArgsSummary: ["mock-walker", "--attachment-only"],
        durationMs: 5,
      };
    },
  };
}

export async function resolveWalkerAdapter(walkerSpec, options = {}) {
  if (walkerSpec && typeof walkerSpec === "object" && typeof walkerSpec.runHop === "function") {
    return walkerSpec;
  }
  if (!walkerSpec || walkerSpec === "mock") {
    let responses = options.mockResponses ?? [];
    if (options.mockScriptPath) {
      const raw = JSON.parse(readFileSync(options.mockScriptPath, "utf8"));
      responses = Array.isArray(raw) ? raw : Array.isArray(raw.responses) ? raw.responses : [];
    }
    return createMockWalkerAdapter({
      responses,
      meta: options.mockMeta,
    });
  }
  if (typeof walkerSpec === "string") {
    const absPath = path.resolve(walkerSpec);
    if (!existsSync(absPath)) {
      throw new Error(`找不到盲测适配器模块: ${walkerSpec}`);
    }
    const mod = await import(pathToFileURL(absPath).href);
    if (typeof mod.createWalkerAdapter === "function") {
      return mod.createWalkerAdapter(options.adapterOptions ?? {});
    }
    if (mod.default && typeof mod.default.runHop === "function") {
      return mod.default;
    }
    if (typeof mod.default === "function") {
      return mod.default(options.adapterOptions ?? {});
    }
    throw new Error(`盲测适配器模块必须导出 createWalkerAdapter 或含 runHop 方法的默认对象: ${walkerSpec}`);
  }
  throw new Error(`不支持的 walker 适配器参数: ${String(walkerSpec)}`);
}
