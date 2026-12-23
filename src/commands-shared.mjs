import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES, loadPersonaTemplate, loadWalkerPromptTemplate } from "./constants.mjs";
import { hashFileHex } from "./digest.mjs";
import { isSafeIdSegment, validateReceipt, validateWebUsabilityConfig } from "./validation.mjs";

export function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

export function writeJsonFile(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function defaultEnvironment(captureEnv = null) {
  const cjkDefault = process.platform === "linux" ? "unknown" : "not-applicable";
  const rawCjk = captureEnv?.cjkFontStatus;
  const normalizedCjk = rawCjk === "available" ? "ok" : rawCjk || cjkDefault;
  return {
    os: captureEnv?.os || `${process.platform}-${process.arch}`,
    nodeVersion: captureEnv?.nodeVersion || process.version,
    browserName: captureEnv?.browserName ?? null,
    browserVersion: captureEnv?.browserVersion ?? null,
    cjkFontStatus: normalizedCjk,
  };
}

export function normalizeIsolation(meta) {
  const level = meta?.isolationLevel || "L-C";
  let fsIsolation = meta?.fsIsolation || "cwd-only";
  if (level === "L-A" || level === "L-B") {
    fsIsolation = "cwd-only";
  } else if (level === "L-D") {
    fsIsolation = "n/a";
  } else if (fsIsolation === "n/a") {
    fsIsolation = "cwd-only";
  }
  return { isolationLevel: level, fsIsolation };
}

export function isEligibleForRequiredP0Gate(receipt) {
  if (!receipt || typeof receipt !== "object") return false;
  if (receipt.hostName === "mock") return false;
  if (receipt.isolationLevel !== "L-C") return false;
  if (receipt.fsIsolation !== "attachment-only" && receipt.fsIsolation !== "read-restricted") return false;
  if (!Array.isArray(receipt.walkerLaunchArgsSummary) || receipt.walkerLaunchArgsSummary.length === 0) {
    return false;
  }
  const completedHops = Number.isInteger(receipt.blindwalkSummary?.completedHops)
    ? receipt.blindwalkSummary.completedHops
    : 0;
  if (completedHops > 0 && receipt.walkerLaunchArgsSummary.length < completedHops) {
    return false;
  }
  if (!receipt.walkerLaunchArgsSummary.every((s) => typeof s === "string" && s.trim().length > 0)) {
    return false;
  }
  return true;
}

export function renderPersonaText(goalText, scenario) {
  const template = loadPersonaTemplate();
  const materials =
    Array.isArray(scenario?.assets) && scenario.assets.length > 0
      ? `系统已为你准备脱敏样例材料（共 ${scenario.assets.length} 份）`
      : "无额外前置附件，直接从当前页面开展工作";
  return template
    .replace("{{goalText}}", String(goalText || "").trim())
    .replace("{{availableMaterials}}", materials);
}

export function renderWalkerPrompt({ hop, personaText, priorAnswersText, frameImagePath }) {
  const template = loadWalkerPromptTemplate();
  return template
    .replace("{{hop}}", String(hop))
    .replace("{{personaText}}", personaText)
    .replace("{{priorAnswersText}}", priorAnswersText || "（第 1 跳，无上一跳记录）")
    .replace("{{frameImagePath}}", frameImagePath);
}

export function resolveProjectTargetSelection(projectRoot, { targetId, scenarioId, goalId }) {
  const configPath = path.join(projectRoot, "web-usability.json");
  if (!existsSync(configPath)) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `项目根目录缺少 web-usability.json: ${configPath}`,
    };
  }
  let config;
  try {
    config = readJsonFile(configPath);
  } catch (err) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `web-usability.json JSON 解析失败: ${err.message}`,
    };
  }
  const configCheck = validateWebUsabilityConfig(config, projectRoot);
  if (!configCheck.valid) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `web-usability.json 校验失败: ${configCheck.errors.join("; ")}`,
      errors: configCheck.errors,
    };
  }

  const target = config.webTargets.find((t) => t.id === targetId);
  if (!target) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `web-usability.json 中未找到目标 target: ${targetId}`,
    };
  }

  const scenario = scenarioId
    ? target.scenarios.find((s) => s.id === scenarioId)
    : target.scenarios[0];
  if (!scenario) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `目标 ${target.id} 中未找到场景 scenario: ${scenarioId}`,
    };
  }

  const goal = goalId
    ? scenario.goals.find((g) => g.id === goalId)
    : scenario.goals[0];
  if (!goal) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `场景 ${scenario.id} 中未找到目标 goal: ${goalId}`,
    };
  }

  return { ok: true, config, target, scenario, goal };
}

export function resolveFrozenJourneyPath(projectRoot, targetId, scenarioId, goalId) {
  for (const seg of [targetId, scenarioId, goalId]) {
    if (!isSafeIdSegment(seg)) {
      throw new Error(`非法旅程路径标识段: ${String(seg)}`);
    }
  }
  return path.join(projectRoot, ".web-usability", "journeys", targetId, scenarioId, `${goalId}.frozen.json`);
}

export function finalizeImmutableReceipt(outDir, receipt) {
  const check = validateReceipt(receipt);
  if (!check.valid) {
    throw new Error(`生成的 receipt.json 未通过 Schema 校验: ${check.errors.join("; ")}`);
  }
  const receiptPath = path.join(outDir, "receipt.json");
  if (existsSync(receiptPath)) {
    throw new Error(`不可变收据已存在，拒绝覆盖: ${receiptPath}`);
  }
  mkdirSync(path.dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return {
    receiptPath,
    receiptSha256: hashFileHex(receiptPath),
  };
}

export function buildNotRunDeterministicChecks(failureReason, captureStatus = "NOT_RUN") {
  return {
    passed: false,
    captureStatus,
    framesCount: 0,
    consoleErrorsCount: 0,
    pageErrorsCount: 0,
    skeletonResidualCount: 0,
    protoMetaUiHazardDetected: false,
    driftMessage: null,
    failureReason,
  };
}

export function buildReceipt({
  target,
  scenario,
  goal,
  stage,
  gateMode,
  inputsDigest,
  fixtureDigest = null,
  personaDigest,
  webCaptureVersion = null,
  blindwalkRunVersion,
  blindwalkSkillSha256 = null,
  environment = defaultEnvironment(),
  walkerMeta,
  dataEgressAcknowledged,
  walkerLaunchArgsSummary = [],
  walkerOutcome = [],
  deterministicChecks,
  blindwalkSummary = {
    totalHops: 0,
    completedHops: 0,
    p0Count: 0,
    p1Count: 0,
    p2Count: 0,
    findings: [],
  },
  gateOutcome,
  reason,
}) {
  return {
    schemaVersion: "1.0",
    targetId: target.id,
    scenarioId: scenario.id,
    goalId: goal.id,
    stage,
    gateMode,
    inputsDigest,
    fixtureDigest,
    personaDigest,
    webCaptureVersion,
    blindwalkRunVersion,
    ...(blindwalkSkillSha256 ? { blindwalkSkillSha256 } : {}),
    tier: 0,
    environment,
    isolationLevel: walkerMeta.isolationLevel,
    fsIsolation: walkerMeta.fsIsolation,
    hostName: walkerMeta.hostName,
    modelProvider: walkerMeta.modelProvider,
    modelId: walkerMeta.modelId,
    dataEgressAcknowledged,
    walkerLaunchArgsSummary,
    walkerOutcome,
    reviewMedia: "frames+metrics",
    deterministicChecks,
    blindwalkSummary,
    gateOutcome,
    reason,
    recordedAt: new Date().toISOString(),
  };
}
