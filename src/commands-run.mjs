import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseWalkerJsonOutput, resolveWalkerAdapter } from "./adapters.mjs";
import { invokeWebCapture } from "./capture.mjs";
import { EXIT_CODES, getPackageVersion, SEVERITY_TO_CATEGORY } from "./constants.mjs";
import { computeDirectoryDigest, computeInputsDigest, sha256Prefixed } from "./digest.mjs";
import { isPathContainedWithin, validateFrozenJourney } from "./validation.mjs";
import {
  buildNotRunDeterministicChecks,
  buildReceipt,
  defaultEnvironment,
  finalizeImmutableReceipt,
  isEligibleForRequiredP0Gate,
  normalizeIsolation,
  readJsonFile,
  renderPersonaText,
  renderWalkerPrompt,
  resolveFrozenJourneyPath,
  resolveProjectTargetSelection,
  writeJsonFile,
} from "./commands-shared.mjs";

const execFileAsync = promisify(execFile);

function formatPriorAnswersText(priorAnswers) {
  if (priorAnswers.length === 0) return "";
  return priorAnswers
    .map(
      (a) =>
        `第 ${a.hop} 跳理解：${a.screenUnderstanding}\n第 ${a.hop} 跳预期下一步：${a.expectedNextStep}`,
    )
    .join("\n---\n");
}

async function runSingleHopWithRetry({
  hop,
  personaText,
  personaTextPath,
  priorAnswersText,
  revealedFramePath,
  hopTimeoutMs,
  adapter,
  hostEnv,
  promptsAudit,
}) {
  let hopFinishedOutcome = null;
  let hopRetries = 0;
  let hopDurationMs = 0;
  let hopDetail;
  let parsedPayload = null;
  let finalAttemptArgsList = [];

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const basePrompt = renderWalkerPrompt({
      hop,
      personaText,
      priorAnswersText,
      frameImagePath: revealedFramePath,
    });
    const promptText =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\n【格式纠正重试】你上一次输出不是合法 JSON 对象。请严格仅输出单个合法 JSON 对象，不得包含多余解释文本。`;

    let callRes;
    try {
      callRes = await adapter.runHop({
        hop,
        attempt,
        personaTextPath,
        priorAnswersText,
        frameImagePath: revealedFramePath,
        timeoutMs: hopTimeoutMs,
        hostEnv,
        promptText,
      });
    } catch (err) {
      callRes = {
        outcome: "TIMEOUT",
        rawOutput: "",
        launchArgsSummary: [],
        durationMs: 0,
        detail: err.message,
      };
    }

    hopDurationMs += Number(callRes?.durationMs || 0);
    const argsList = Array.isArray(callRes?.launchArgsSummary)
      ? callRes.launchArgsSummary.filter((s) => typeof s === "string" && s.trim().length > 0)
      : [];
    finalAttemptArgsList = argsList;

    const rawOutcome = callRes?.outcome || "OK";
    if (rawOutcome === "TIMEOUT" || rawOutcome === "AUTH_REQUIRED" || rawOutcome === "APPROVAL_BLOCKED") {
      hopFinishedOutcome = rawOutcome;
      hopDetail = callRes?.detail || `第 ${hop} 跳盲测中断: ${rawOutcome}`;
      promptsAudit.push({
        hop,
        attempt,
        outcome: rawOutcome,
        launchArgsSummary: argsList,
        detail: hopDetail,
      });
      break;
    }

    if (rawOutcome === "INVALID_JSON") {
      if (attempt === 1) {
        hopRetries = 1;
        promptsAudit.push({
          hop,
          attempt,
          outcome: "INVALID_JSON",
          launchArgsSummary: argsList,
          retried: true,
        });
        continue;
      }
      hopFinishedOutcome = "INVALID_JSON";
      hopDetail = callRes?.detail || `第 ${hop} 跳连续两次返回非法 JSON`;
      promptsAudit.push({
        hop,
        attempt,
        outcome: "INVALID_JSON",
        launchArgsSummary: argsList,
        retried: false,
      });
      break;
    }

    const parseCheck = parseWalkerJsonOutput(callRes?.parsed ?? callRes?.rawOutput);
    if (!parseCheck.ok) {
      if (attempt === 1) {
        hopRetries = 1;
        promptsAudit.push({
          hop,
          attempt,
          outcome: "INVALID_JSON",
          launchArgsSummary: argsList,
          error: parseCheck.error,
          retried: true,
        });
        continue;
      }
      hopFinishedOutcome = "INVALID_JSON";
      hopDetail = `第 ${hop} 跳连续两次 JSON 校验失败: ${parseCheck.error}`;
      promptsAudit.push({
        hop,
        attempt,
        outcome: "INVALID_JSON",
        launchArgsSummary: argsList,
        error: parseCheck.error,
        retried: false,
      });
      break;
    }

    parsedPayload = parseCheck.value;
    hopFinishedOutcome = "OK";
    promptsAudit.push({
      hop,
      attempt,
      outcome: "OK",
      launchArgsSummary: argsList,
      screenUnderstanding: parsedPayload.screenUnderstanding,
      expectedNextStep: parsedPayload.expectedNextStep,
      findingsCount: parsedPayload.findings.length,
    });
    break;
  }

  return {
    hopFinishedOutcome,
    hopRetries,
    hopDurationMs,
    hopDetail,
    parsedPayload,
    finalAttemptArgsList,
  };
}

async function executeBlindwalkHops({ frames, sealedDir, personaText, hopTimeoutMs, adapter, hostEnv }) {
  const walkerOutcome = [];
  const walkerLaunchArgsSummary = [];
  const allFindings = [];
  const promptsAudit = [];
  const priorAnswers = [];
  let completedHops = 0;
  let abortedReason = null;
  let findingCounter = 0;

  for (let i = 0; i < frames.length; i += 1) {
    const hop = i + 1;
    const frame = frames[i];
    const sealedFramePath = path.join(sealedDir, frame.file);
    const hopTempDir = path.join(os.tmpdir(), `bw-hop-${randomUUID()}`);
    mkdirSync(hopTempDir, { recursive: false });
    const revealedFramePath = path.join(hopTempDir, "frame.png");
    const personaTextPath = path.join(hopTempDir, "persona.md");

    try {
      copyFileSync(sealedFramePath, revealedFramePath);
      writeFileSync(personaTextPath, personaText, "utf8");

      const priorAnswersText = formatPriorAnswersText(priorAnswers);
      const hopResult = await runSingleHopWithRetry({
        hop,
        personaText,
        personaTextPath,
        priorAnswersText,
        revealedFramePath,
        hopTimeoutMs,
        adapter,
        hostEnv,
        promptsAudit,
      });

      const {
        hopFinishedOutcome,
        hopRetries,
        hopDurationMs,
        hopDetail,
        parsedPayload,
        finalAttemptArgsList,
      } = hopResult;

      if (hopFinishedOutcome === "OK") {
        walkerLaunchArgsSummary.push(
          finalAttemptArgsList.length > 0
            ? `hop-${String(hop).padStart(2, "0")}: ${finalAttemptArgsList.join(" ")}`
            : "",
        );
      } else if (finalAttemptArgsList.length > 0) {
        walkerLaunchArgsSummary.push(
          `hop-${String(hop).padStart(2, "0")}: ${finalAttemptArgsList.join(" ")}`,
        );
      }

      walkerOutcome.push({
        hop,
        outcome: hopFinishedOutcome,
        retries: hopRetries,
        durationMs: hopDurationMs,
        ...(hopDetail ? { detail: hopDetail } : {}),
      });

      if (hopFinishedOutcome !== "OK") {
        abortedReason = hopDetail || `第 ${hop} 跳盲测未能完成（${hopFinishedOutcome}）`;
        break;
      }

      completedHops += 1;
      priorAnswers.push({
        hop,
        screenUnderstanding: parsedPayload.screenUnderstanding,
        expectedNextStep: parsedPayload.expectedNextStep,
      });

      for (const f of parsedPayload.findings) {
        findingCounter += 1;
        allFindings.push({
          id: `BW-${String(findingCounter).padStart(3, "0")}`,
          hop,
          severity: f.severity,
          category: f.category || SEVERITY_TO_CATEGORY[f.severity],
          ...(f.verdictCode ? { verdictCode: f.verdictCode } : {}),
          symptom: f.symptom,
          evidence: f.evidence,
          frameFile: `walker-reveal/hop-${String(hop).padStart(2, "0")}/frame.png`,
        });
      }
    } finally {
      // 本跳结束立即删除随机临时目录，确保下一跳开始前已删除
      rmSync(hopTempDir, { recursive: true, force: true });
    }
  }

  return {
    walkerOutcome,
    walkerLaunchArgsSummary,
    allFindings,
    promptsAudit,
    completedHops,
    abortedReason,
  };
}

export async function runBlindwalk(options = {}) {
  const projectRoot = path.resolve(options.projectRoot || ".");
  const outDir = path.resolve(options.outDir || path.join(projectRoot, ".runs", `blindwalk-${Date.now()}`));
  const targetId = options.targetId;
  const scenarioId = options.scenarioId;
  const goalId = options.goalId;
  const ackDataEgress = Boolean(options.ackDataEgress);
  const hopTimeoutMs = Number.isInteger(options.hopTimeoutMs) && options.hopTimeoutMs > 0 ? options.hopTimeoutMs : 60000;

  if (!targetId) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "缺少必填参数 --target <id>",
    };
  }

  if (existsSync(path.join(outDir, "receipt.json"))) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `输出目录已存在不可变 receipt.json，拒绝覆盖: ${path.join(outDir, "receipt.json")}`,
    };
  }

  const selection = resolveProjectTargetSelection(projectRoot, { targetId, scenarioId, goalId });
  if (!selection.ok) return selection;

  const { config, target, scenario, goal } = selection;
  const stage =
    options.stage ||
    (Array.isArray(config.webUsabilityGate?.stages) && config.webUsabilityGate.stages[0]) ||
    "adhoc";
  const gateMode = options.gateMode || config.webUsabilityGate?.mode || "advisory";

  // 1. 先检查冻结旅程；缺失直接返回配置错误 JOURNEY_MISSING，绝不生成收据
  const frozenJourneyPath = resolveFrozenJourneyPath(projectRoot, target.id, scenario.id, goal.id);
  if (!existsSync(frozenJourneyPath)) {
    return {
      ok: false,
      errorCode: "JOURNEY_MISSING",
      exitCode: EXIT_CODES.JOURNEY_MISSING,
      message: `请先草拟体验路径：未找到冻结旅程 ${frozenJourneyPath}`,
      journeyPath: frozenJourneyPath,
    };
  }

  let frozenJourney;
  try {
    frozenJourney = readJsonFile(frozenJourneyPath);
  } catch (err) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `冻结旅程 JSON 解析失败: ${err.message}`,
    };
  }

  const journeyValidation = validateFrozenJourney(frozenJourney, target.entryType);
  if (!journeyValidation.valid) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `冻结旅程校验失败: ${journeyValidation.errors.join("; ")}`,
      errors: journeyValidation.errors,
    };
  }

  const personaText =
    typeof options.personaText === "string" && options.personaText.trim().length > 0
      ? options.personaText
      : renderPersonaText(goal.text, scenario);
  const personaDigest = sha256Prefixed(personaText);
  const inputsDigest = computeInputsDigest({
    projectRoot,
    targetConfig: target,
    journeyObject: frozenJourney,
    personaText,
  });
  const blindwalkRunVersion = getPackageVersion();
  const blindwalkSkillSha256 =
    typeof options.blindwalkSkillSha256 === "string" ? options.blindwalkSkillSha256 : null;

  let adapter;
  try {
    adapter = await resolveWalkerAdapter(options.walker ?? "mock", {
      mockScriptPath: options.mockScriptPath,
      mockResponses: options.mockResponses,
      mockMeta: options.mockMeta,
      adapterOptions: options.adapterOptions,
    });
  } catch (err) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: err.message,
    };
  }

  const walkerMeta = {
    hostName: adapter.meta?.hostName || "unknown",
    modelProvider: adapter.meta?.modelProvider || "unknown",
    modelId: adapter.meta?.modelId || "unknown",
    ...normalizeIsolation(adapter.meta),
  };

  mkdirSync(outDir, { recursive: true });

  const baseReceiptCtx = {
    target,
    scenario,
    goal,
    stage,
    gateMode,
    inputsDigest,
    personaDigest,
    blindwalkRunVersion,
    blindwalkSkillSha256,
    walkerMeta,
  };

  const emitEarlyReceipt = (receipt, exitCode) => {
    const { receiptPath, receiptSha256 } = finalizeImmutableReceipt(outDir, receipt);
    return {
      ok: false,
      gateOutcome: receipt.gateOutcome,
      exitCode,
      receipt,
      receiptPath,
      receiptSha256,
      message: receipt.reason,
    };
  };

  // 2. 无 --ack-data-egress 直接写/返回 ENV_NOT_RUN
  if (!ackDataEgress) {
    const reason = "未确认数据出境合规：非交互无头运行必须显式携带 --ack-data-egress";
    return emitEarlyReceipt(
      buildReceipt({
        ...baseReceiptCtx,
        dataEgressAcknowledged: false,
        deterministicChecks: buildNotRunDeterministicChecks(reason),
        gateOutcome: "ENV_NOT_RUN",
        reason,
      }),
      EXIT_CODES.ENV_NOT_RUN,
    );
  }

  // 3. 可选最小探针验证
  if (typeof adapter.probe === "function") {
    const probe = await adapter.probe({ timeoutMs: hopTimeoutMs, hostEnv: options.hostEnv });
    if (probe && probe.ok === false) {
      const reason = probe.reason || "盲测宿主最小探针失败，请检查登录态或宿主可用性";
      return emitEarlyReceipt(
        buildReceipt({
          ...baseReceiptCtx,
          dataEgressAcknowledged: true,
          deterministicChecks: buildNotRunDeterministicChecks(reason),
          gateOutcome: "ENV_NOT_RUN",
          reason,
        }),
        EXIT_CODES.ENV_NOT_RUN,
      );
    }
  }

  // 4. 准备 Fixture（若声明 prepareCommand，注入独立临时目录 {FIXTURE_OUT} 执行）
  let preparedTempFixtureDir = null;
  let effectiveFixtureDir = scenario.fixtureDir ? path.resolve(projectRoot, scenario.fixtureDir) : null;

  try {
    if (target.prepareCommand) {
      const pc = target.prepareCommand;
      const cwdAbs = path.resolve(projectRoot, pc.cwd || ".");
      if (!existsSync(cwdAbs) || !isPathContainedWithin(projectRoot, cwdAbs)) {
        return {
          ok: false,
          errorCode: "CONFIG_ERROR",
          exitCode: EXIT_CODES.CONFIG_ERROR,
          message: `prepareCommand.cwd 越出项目根目录边界: ${pc.cwd}`,
        };
      }
      preparedTempFixtureDir = path.join(os.tmpdir(), `bw-fixture-${randomUUID()}`);
      mkdirSync(preparedTempFixtureDir, { recursive: true });
      const resolvedArgs = pc.args.map((arg) => arg.replaceAll("{FIXTURE_OUT}", preparedTempFixtureDir));
      try {
        await execFileAsync(pc.command, resolvedArgs, {
          cwd: realpathSync(cwdAbs),
          timeout: pc.timeoutMs,
          encoding: "utf8",
          env: { ...process.env, FIXTURE_OUT: preparedTempFixtureDir },
        });
      } catch (err) {
        const reason = `prepareCommand 执行失败: ${err.stderr?.trim() || err.message}`;
        return emitEarlyReceipt(
          buildReceipt({
            ...baseReceiptCtx,
            fixtureDigest: computeDirectoryDigest(preparedTempFixtureDir),
            dataEgressAcknowledged: true,
            deterministicChecks: buildNotRunDeterministicChecks(reason, "FAILED"),
            gateOutcome: "BLOCKED_DETERMINISTIC",
            reason,
          }),
          EXIT_CODES.GATE_BLOCKED,
        );
      }
      effectiveFixtureDir = preparedTempFixtureDir;
    }

    const fixtureDigest = effectiveFixtureDir ? computeDirectoryDigest(effectiveFixtureDir) : null;

    // 5. 保存当次运行旅程副本并调用 web-capture
    const orchestratorDir = path.join(outDir, "orchestrator");
    mkdirSync(orchestratorDir, { recursive: true });
    const runJourneyCopyPath = path.join(orchestratorDir, "journey.frozen.json");
    writeJsonFile(runJourneyCopyPath, frozenJourney);

    const captureResult = await invokeWebCapture({
      webCaptureBin: options.webCaptureBin,
      projectRoot,
      journeyPath: frozenJourneyPath,
      outDir,
      fixtureDir: preparedTempFixtureDir || undefined,
    });

    if (captureResult.status === "ENV_BLOCKED") {
      return emitEarlyReceipt(
        buildReceipt({
          ...baseReceiptCtx,
          fixtureDigest,
          webCaptureVersion: captureResult.webCaptureVersion,
          environment: defaultEnvironment(captureResult.environment),
          dataEgressAcknowledged: true,
          deterministicChecks: captureResult.deterministicChecks,
          gateOutcome: "ENV_BLOCKED",
          reason: captureResult.reason,
        }),
        EXIT_CODES.ENV_BLOCKED,
      );
    }

    if (captureResult.status === "JOURNEY_DRIFT" || captureResult.status === "FAILED") {
      return emitEarlyReceipt(
        buildReceipt({
          ...baseReceiptCtx,
          fixtureDigest,
          webCaptureVersion: captureResult.webCaptureVersion,
          environment: defaultEnvironment(captureResult.environment),
          dataEgressAcknowledged: true,
          deterministicChecks: captureResult.deterministicChecks,
          gateOutcome: "BLOCKED_DETERMINISTIC",
          reason: captureResult.reason,
        }),
        captureResult.status === "JOURNEY_DRIFT" ? EXIT_CODES.JOURNEY_DRIFT : EXIT_CODES.GATE_BLOCKED,
      );
    }

    // 6. 物理防剧透逐跳揭晓循环
    const sealedDir = path.join(orchestratorDir, "sealed");
    const frames = captureResult.frames;
    const {
      walkerOutcome,
      walkerLaunchArgsSummary,
      allFindings,
      promptsAudit,
      completedHops,
      abortedReason,
    } = await executeBlindwalkHops({
      frames,
      sealedDir,
      personaText,
      hopTimeoutMs,
      adapter,
      hostEnv: options.hostEnv,
    });

    // 7. 全部跳数完成后，归档审计副本至 <out-dir>/walker-reveal/hop-NN/frame.png
    const revealRoot = path.join(outDir, "walker-reveal");
    for (let i = 0; i < frames.length; i += 1) {
      const hopDirName = `hop-${String(i + 1).padStart(2, "0")}`;
      const destDir = path.join(revealRoot, hopDirName);
      mkdirSync(destDir, { recursive: true });
      copyFileSync(path.join(sealedDir, frames[i].file), path.join(destDir, "frame.png"));
    }

    writeJsonFile(path.join(orchestratorDir, "walker-prompts-audit.json"), {
      schemaVersion: "1.0",
      personaDigest,
      hops: promptsAudit,
    });

    const p0Count = allFindings.filter((f) => f.severity === "P0").length;
    const p1Count = allFindings.filter((f) => f.severity === "P1").length;
    const p2Count = allFindings.filter((f) => f.severity === "P2").length;

    const draftReceipt = buildReceipt({
      ...baseReceiptCtx,
      fixtureDigest,
      webCaptureVersion: captureResult.webCaptureVersion || "0.0.0",
      environment: defaultEnvironment(captureResult.environment),
      dataEgressAcknowledged: true,
      walkerLaunchArgsSummary,
      walkerOutcome,
      deterministicChecks: captureResult.deterministicChecks,
      blindwalkSummary: {
        totalHops: frames.length,
        completedHops,
        p0Count,
        p1Count,
        p2Count,
        findings: allFindings,
      },
      gateOutcome: "ADVISORY_ONLY",
      reason: abortedReason,
    });

    // 严格执行 V2.2 P0-4 门禁结果判定
    if (abortedReason !== null) {
      draftReceipt.gateOutcome = "ENV_NOT_RUN";
    } else if (!isEligibleForRequiredP0Gate(draftReceipt)) {
      draftReceipt.gateOutcome = "ADVISORY_ONLY";
      draftReceipt.reason =
        walkerMeta.hostName === "mock"
          ? "Mock 宿主仅用于链路验证，结果固定记为 ADVISORY_ONLY，不可计入 required-p0 卡点"
          : `当前隔离等级（${walkerMeta.isolationLevel} / ${walkerMeta.fsIsolation}）或启动参数摘要不满足 required-p0 准入条件，结果记为 ADVISORY_ONLY`;
    } else if (p0Count > 0) {
      draftReceipt.gateOutcome = "BLOCKED_P0_UNRESOLVED";
      draftReceipt.reason = `检出 ${p0Count} 项未处置 P0 体验缺陷`;
    } else {
      draftReceipt.gateOutcome = "PASS";
      draftReceipt.reason = null;
    }

    const { receiptPath, receiptSha256 } = finalizeImmutableReceipt(outDir, draftReceipt);
    const exitCode =
      draftReceipt.gateOutcome === "ENV_NOT_RUN"
        ? EXIT_CODES.ENV_NOT_RUN
        : draftReceipt.gateOutcome === "BLOCKED_P0_UNRESOLVED" && gateMode === "required-p0"
          ? EXIT_CODES.GATE_BLOCKED
          : EXIT_CODES.OK;

    return {
      ok: draftReceipt.gateOutcome === "PASS" || draftReceipt.gateOutcome === "ADVISORY_ONLY",
      gateOutcome: draftReceipt.gateOutcome,
      exitCode,
      receipt: draftReceipt,
      receiptPath,
      receiptSha256,
      message: draftReceipt.reason || "盲测走查完成",
    };
  } finally {
    if (preparedTempFixtureDir) {
      rmSync(preparedTempFixtureDir, { recursive: true, force: true });
    }
  }
}
