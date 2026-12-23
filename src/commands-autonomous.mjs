// 单主画像自主模拟用户 E2E 闭环编排器（blindwalk-run autonomous）
// 兼容 receipt.schema.json v1.0，侧车落盘 autonomous-trajectory.json 与 Explore->Freeze 草案。
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseWalkerJsonOutput, resolveWalkerAdapter } from "./adapters.mjs";
import {
  buildAntiCueingManifest,
  formatSlidingActionLedger,
  groundAndCapAutonomousFindings,
  renderAutonomousPersona,
  renderAutonomousWalkerPrompt,
} from "./autonomous-prompt.mjs";
import { resolveWebCaptureInvocation } from "./capture.mjs";
import {
  DESTRUCTIVE_VERB_PATTERN,
  EXIT_CODES,
  getPackageVersion,
  SEVERITY_TO_CATEGORY,
} from "./constants.mjs";
import { hashFileHex, sha256Prefixed } from "./digest.mjs";
import {
  buildNotRunDeterministicChecks,
  buildReceipt,
  defaultEnvironment,
  finalizeImmutableReceipt,
  normalizeIsolation,
  writeJsonFile,
} from "./commands-shared.mjs";

const HIGH_COST_TRIGGER_RE = /(启动.*(?:评审|审阅|运行|驱动)|独立评审|冷读审阅|执行驱动|publish|release)/i;

function isLoopbackOrFileUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (s.startsWith("file://")) return true;
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && ["127.0.0.1", "localhost", "::1"].includes(u.hostname);
  } catch {
    return false;
  }
}

export function spawnWebCaptureSessionClient({ webCaptureBin, browserPath = "", timeoutMs = 20000 } = {}) {
  const resolved = resolveWebCaptureInvocation(webCaptureBin);
  if (!resolved.ok) {
    throw new Error(resolved.reason);
  }
  const args = [...resolved.prefixArgs, "session", "--timeout", String(timeoutMs)];
  if (browserPath) args.push("--browser-path", browserPath);

  const child = spawn(resolved.command, args, { stdio: ["pipe", "pipe", "pipe"] });
  let reqSeq = 0;
  let stdoutBuf = "";
  let stderrTail = "";
  const pending = new Map();

  child.stderr.on("data", (chunk) => {
    stderrTail += chunk.toString("utf8");
    if (stderrTail.length > 4000) stderrTail = stderrTail.slice(-2000);
  });

  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    const lines = stdoutBuf.split("\n");
    stdoutBuf = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const entry = pending.get(String(msg.id));
      if (entry) {
        pending.delete(String(msg.id));
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    }
  });

  child.on("exit", (code) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`web-capture session 提前退出 (code=${code}): ${stderrTail.slice(-300)}`));
    }
    pending.clear();
  });

  const call = (cmd, payload = {}, callTimeoutMs = timeoutMs + 5000) => {
    reqSeq += 1;
    const id = `req-${reqSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`web-capture session ${cmd} 超时 (${callTimeoutMs}ms)`));
      }, callTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
    });
  };

  return {
    start: (opts) => call("start", opts, Math.max(25000, timeoutMs + 5000)),
    observe: (opts) => call("observe", opts),
    act: (opts) => call("act", opts),
    async close() {
      try {
        if (child.exitCode === null) {
          await call("close", {}, 5000).catch(() => {});
        }
      } finally {
        try { child.stdin.end(); } catch {}
        if (child.exitCode === null) {
          try { child.kill("SIGTERM"); } catch {}
        }
      }
    },
  };
}

function buildFreezeDraftSteps(trajectorySteps, url) {
  const steps = [];
  for (const st of trajectorySteps) {
    const act = st.nextAction;
    if (!act || ["complete", "abandon", "clickAt"].includes(act.type)) continue;
    if (act.type === "click" && st.targetVisibleText) {
      steps.push({
        action: "click",
        label: `第 ${st.step} 步点击「${st.targetVisibleText.slice(0, 40)}」`,
        name: st.targetVisibleText.slice(0, 60),
      });
    } else if (act.type === "fill" && st.targetPlaceholder) {
      steps.push({
        action: "fill",
        label: `第 ${st.step} 步填写「${st.targetPlaceholder.slice(0, 30)}」`,
        name: st.targetPlaceholder.slice(0, 60),
        value: act.value || "",
      });
    } else if (act.type === "scroll") {
      steps.push({
        action: "scroll",
        label: `第 ${st.step} 步滚动页面`,
        direction: act.direction || "down",
      });
    }
    steps.push({ action: "capture", label: `第 ${st.step} 步画面快照` });
  }
  return {
    note: "由 blindwalk-run autonomous 探索轨迹自动导出的候选步骤；须经人工核对并运行 blindwalk-run draft-journey --confirm-preview 冻结后方可进入 required-p0",
    url,
    steps,
  };
}

export async function runAutonomousBlindwalk({
  url,
  goalText,
  userBackground = "",
  targetId = "autonomous-target",
  scenarioId = "autonomous-scenario",
  goalId = "autonomous-goal",
  outDir,
  walker = "mock",
  mockScriptPath,
  mockResponses,
  mockMeta,
  adapterOptions,
  webCaptureBin,
  browserPath = "",
  stage = "adhoc",
  maxSteps = 8,
  viewport = { width: 1280, height: 800, deviceScaleFactor: 1 },
  hideSelectors = [],
  waitForGoneSelector = "",
  ackDataEgress = false,
  sandboxVerified = false,
  allowDestructiveInSandbox = false,
  blindwalkSkillSha256 = null,
  hopTimeoutMs = 90000,
  hostEnv,
  sessionClientFactory = null,
} = {}) {
  if (!outDir || !url || !goalText) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "autonomous 模式必须提供 --url、--goal-text 与 --out-dir",
    };
  }
  const absOutDir = path.resolve(outDir);
  if (existsSync(path.join(absOutDir, "receipt.json"))) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `不可变收据已存在，拒绝覆盖: ${path.join(absOutDir, "receipt.json")}`,
    };
  }
  if (!isLoopbackOrFileUrl(url)) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `拒绝访问非回环外部地址: ${url}（仅允许 127.0.0.1 / localhost / file://）`,
    };
  }
  if (!String(url).startsWith("file://") && !sandboxVerified) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "针对 HTTP 回环服务运行自主探索必须显式确认隔离沙箱（--sandbox-verified），防止污染真实工作区",
    };
  }

  const effectiveMaxSteps = Math.max(1, Math.min(10, Math.floor(Number(maxSteps) || 8)));
  const personaText = renderAutonomousPersona({ goalText, userBackground });
  const personaDigest = sha256Prefixed(personaText);
  const inputsDigest = sha256Prefixed(JSON.stringify({ mode: "autonomous", url, goalText, userBackground, effectiveMaxSteps }));
  const blindwalkRunVersion = getPackageVersion();

  let adapter;
  try {
    adapter = await resolveWalkerAdapter(walker, { mockScriptPath, mockResponses, mockMeta, adapterOptions });
  } catch (err) {
    return {
      ok: false,
      errorCode: "CONFIG_ERROR",
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: err.message,
    };
  }

  const rawMeta = adapter.meta || {};
  const isolation = normalizeIsolation(rawMeta);
  const walkerMeta = {
    hostName: rawMeta.hostName || "unknown",
    modelProvider: rawMeta.modelProvider || "unknown",
    modelId: rawMeta.modelId || "unknown",
    isolationLevel: isolation.isolationLevel,
    fsIsolation: isolation.fsIsolation,
  };
  const targetObj = { id: targetId };
  const scenarioObj = { id: scenarioId };
  const goalObj = { id: goalId };

  if (!ackDataEgress) {
    const receipt = buildReceipt({
      target: targetObj,
      scenario: scenarioObj,
      goal: goalObj,
      stage,
      gateMode: "advisory",
      inputsDigest,
      personaDigest,
      blindwalkRunVersion,
      blindwalkSkillSha256,
      walkerMeta,
      dataEgressAcknowledged: false,
      deterministicChecks: buildNotRunDeterministicChecks("未提供 --ack-data-egress 数据出境确认"),
      gateOutcome: "ENV_NOT_RUN",
      reason: "未携带 --ack-data-egress，已停止发送截图并落盘 ENV_NOT_RUN 收据",
    });
    const finalized = finalizeImmutableReceipt(absOutDir, receipt);
    return {
      ok: false,
      errorCode: "ENV_NOT_RUN",
      exitCode: EXIT_CODES.ENV_NOT_RUN,
      receiptPath: finalized.receiptPath,
      receiptSha256: finalized.receiptSha256,
      receipt,
    };
  }

  if (typeof adapter.probe === "function") {
    const probeRes = await adapter.probe({ hostEnv });
    if (!probeRes?.ok) {
      const receipt = buildReceipt({
        target: targetObj,
        scenario: scenarioObj,
        goal: goalObj,
        stage,
        gateMode: "advisory",
        inputsDigest,
        personaDigest,
        blindwalkRunVersion,
        blindwalkSkillSha256,
        walkerMeta,
        dataEgressAcknowledged: true,
        deterministicChecks: buildNotRunDeterministicChecks(probeRes?.reason || "盲测宿主适配器探针失败"),
        gateOutcome: "ENV_NOT_RUN",
        reason: probeRes?.reason || "盲测宿主适配器探针失败",
      });
      const finalized = finalizeImmutableReceipt(absOutDir, receipt);
      return {
        ok: false,
        errorCode: "ENV_NOT_RUN",
        exitCode: EXIT_CODES.ENV_NOT_RUN,
        receiptPath: finalized.receiptPath,
        receiptSha256: finalized.receiptSha256,
        receipt,
      };
    }
  }

  const revealDir = path.join(absOutDir, "walker-reveal");
  const sealedWorkDir = path.join(absOutDir, "orchestrator", "sealed");
  mkdirSync(revealDir, { recursive: true });
  mkdirSync(sealedWorkDir, { recursive: true });

  let sessionClient = null;
  let browserInfo = null;
  try {
    sessionClient = typeof sessionClientFactory === "function"
      ? await sessionClientFactory({ webCaptureBin, browserPath })
      : spawnWebCaptureSessionClient({ webCaptureBin, browserPath });
    browserInfo = await sessionClient.start({
      url,
      viewport,
      hideSelectors,
      waitForGoneSelector,
    });
    if (!browserInfo?.ok) {
      throw new Error(browserInfo?.error || "启动 web-capture 交互会话失败");
    }
  } catch (err) {
    try { await sessionClient?.close(); } catch {}
    const receipt = buildReceipt({
      target: targetObj,
      scenario: scenarioObj,
      goal: goalObj,
      stage,
      gateMode: "advisory",
      inputsDigest,
      personaDigest,
      blindwalkRunVersion,
      blindwalkSkillSha256,
      walkerMeta,
      dataEgressAcknowledged: true,
      deterministicChecks: buildNotRunDeterministicChecks(err.message, "ENV_BLOCKED"),
      gateOutcome: "ENV_BLOCKED",
      reason: err.message,
    });
    const finalized = finalizeImmutableReceipt(absOutDir, receipt);
    return {
      ok: false,
      errorCode: "ENV_BLOCKED",
      exitCode: EXIT_CODES.ENV_BLOCKED,
      receiptPath: finalized.receiptPath,
      receiptSha256: finalized.receiptSha256,
      receipt,
    };
  }

  const walkerOutcome = [];
  const walkerLaunchArgsSummary = [];
  const trajectorySteps = [];
  const receiptFindings = [];
  const richFindings = [];
  const actionLedger = [];
  let findingSeq = 0;
  let totalPageErrors = 0;
  let totalConsoleErrors = 0;
  let totalHttp5xx = 0;
  let totalSkeletonResiduals = 0;
  let completedGoal = false;
  let abandonedAtStep = null;
  let stopReason = "MAX_STEPS_REACHED";
  let walkerAbortedReason = null;
  let highCostTriggerCount = 0;
  let unchangedStreak = 0;
  let prevStateKey = null;

  try {
    for (let step = 1; step <= effectiveMaxSteps; step += 1) {
      const obs = await sessionClient.observe({ step, saveDir: sealedWorkDir });
      if (!obs?.ok) {
        stopReason = "OBSERVE_FAILED";
        break;
      }
      const stepTag = String(step).padStart(2, "0");
      const archivedCleanRel = `walker-reveal/hop-${stepTag}-clean.png`;
      const archivedSomRel = `walker-reveal/hop-${stepTag}-som.png`;
      copyFileSync(obs.cleanFramePath, path.join(absOutDir, archivedCleanRel));
      copyFileSync(obs.somFramePath, path.join(absOutDir, archivedSomRel));

      const tel = obs.telemetry || {};
      totalPageErrors += Array.isArray(tel.newPageErrors) ? tel.newPageErrors.length : 0;
      totalConsoleErrors += Array.isArray(tel.newConsoleErrors) ? tel.newConsoleErrors.length : 0;
      totalHttp5xx += Array.isArray(tel.newHttpErrors)
        ? tel.newHttpErrors.filter((e) => Number(e.status) >= 500).length
        : 0;
      if (tel.skeletonResidualDetected) totalSkeletonResiduals += 1;

      const curStateKey = `${tel.domDigest || ""}|${obs.cleanFrameSha256}`;
      const manifest = buildAntiCueingManifest(obs.marks);
      const recentLedgerText = formatSlidingActionLedger(actionLedger, 5);

      // 每跳独立临时空目录，跳末即删（严格遵循 L-C 物理隔离）
      const hopTempDir = path.join(os.tmpdir(), `bw-hop-${randomUUID()}`);
      let hopOutcome = null;
      let hopRetries = 0;
      let hopDurationMs = 0;
      let hopDetail = null;
      let parsed = null;
      let argsSummary = [];

      try {
        mkdirSync(hopTempDir, { recursive: true, mode: 0o700 });
        const revealedCleanPath = path.join(hopTempDir, "frame-clean.png");
        const revealedSomPath = path.join(hopTempDir, "frame-som.png");
        const personaTextPath = path.join(hopTempDir, "persona.md");
        copyFileSync(obs.cleanFramePath, revealedCleanPath);
        copyFileSync(obs.somFramePath, revealedSomPath);
        writeFileSync(personaTextPath, personaText, "utf8");

        for (let attempt = 1; attempt <= 2; attempt += 1) {
          const basePrompt = renderAutonomousWalkerPrompt({
            step,
            maxSteps: effectiveMaxSteps,
            personaText,
            recentLedgerText,
            cleanFramePath: revealedCleanPath,
            somFramePath: revealedSomPath,
            manifest,
          });
          const promptText =
            attempt === 1
              ? basePrompt
              : `${basePrompt}\n\n【格式纠正重试】上一次输出未通过 JSON 校验，请严格仅输出单个合法 JSON 对象。`;

          let callRes;
          try {
            callRes = await adapter.runHop({
              hop: step,
              attempt,
              personaTextPath,
              priorAnswersText: recentLedgerText,
              frameImagePath: revealedCleanPath,
              somFrameImagePath: revealedSomPath,
              timeoutMs: hopTimeoutMs,
              hostEnv,
              promptText,
            });
          } catch (err) {
            callRes = { outcome: "TIMEOUT", rawOutput: "", launchArgsSummary: [], durationMs: 0, detail: err.message };
          }

          hopDurationMs += Number(callRes?.durationMs || 0);
          argsSummary = Array.isArray(callRes?.launchArgsSummary)
            ? callRes.launchArgsSummary.filter((s) => typeof s === "string" && s.trim().length > 0)
            : [];

          const rawOut = callRes?.outcome || "OK";
          if (["TIMEOUT", "AUTH_REQUIRED", "APPROVAL_BLOCKED"].includes(rawOut)) {
            hopOutcome = rawOut;
            hopDetail = callRes?.detail || `第 ${step} 步中断: ${rawOut}`;
            break;
          }
          const check = parseWalkerJsonOutput(callRes?.parsed ?? callRes?.rawOutput);
          if (!check.ok || rawOut === "INVALID_JSON") {
            if (attempt === 1) {
              hopRetries = 1;
              continue;
            }
            hopOutcome = "INVALID_JSON";
            hopDetail = check.ok ? (callRes?.detail || "连续两次非法 JSON") : `连续两次 JSON 校验失败: ${check.error}`;
            break;
          }
          parsed = check.value;
          hopOutcome = "OK";
          break;
        }
      } finally {
        rmSync(hopTempDir, { recursive: true, force: true });
      }

      if (argsSummary.length > 0) {
        walkerLaunchArgsSummary.push(argsSummary.join(" "));
      }
      walkerOutcome.push({
        hop: step,
        outcome: hopOutcome || "INVALID_JSON",
        retries: hopRetries,
        durationMs: hopDurationMs,
        ...(hopDetail ? { detail: hopDetail } : {}),
      });

      if (hopOutcome !== "OK" || !parsed) {
        walkerAbortedReason = hopDetail || `第 ${step} 步自主探索中断: ${hopOutcome}`;
        stopReason = `WALKER_${hopOutcome || "FAILED"}`;
        break;
      }

      const nextAction = parsed.nextAction || { type: "wait", ms: 1000, reason: "未显式给出动作，默认观察" };
      const isAbandoned = nextAction.type === "abandon";
      const isCompleted = nextAction.type === "complete";

      const grounded = groundAndCapAutonomousFindings({
        rawFindings: parsed.findings,
        step,
        screenshotSha256: obs.cleanFrameSha256,
        validMarkIds: (obs.marks || []).map((m) => m.markId),
        attemptedSteps: actionLedger.length,
        abandoned: isAbandoned,
      });

      for (const gf of grounded) {
        findingSeq += 1;
        const fid = `BW-${String(findingSeq).padStart(3, "0")}`;
        richFindings.push({ id: fid, ...gf, frameFile: archivedCleanRel });
        receiptFindings.push({
          id: fid,
          hop: gf.hop,
          severity: gf.severity,
          category: gf.category || SEVERITY_TO_CATEGORY[gf.severity],
          ...(gf.verdictCode ? { verdictCode: gf.verdictCode } : {}),
          symptom: gf.symptom,
          evidence: gf.evidence,
          frameFile: archivedCleanRel,
        });
      }

      const stepRecord = {
        step,
        url: tel.url || "",
        title: tel.title || "",
        cleanFrameFile: archivedCleanRel,
        cleanFrameSha256: obs.cleanFrameSha256,
        somFrameFile: archivedSomRel,
        somFrameSha256: obs.somFrameSha256,
        marksCount: (obs.marks || []).length,
        screenUnderstanding: parsed.screenUnderstanding,
        priorExpectationCheck: parsed.priorExpectationCheck,
        expectedNextStep: parsed.expectedNextStep,
        nextAction,
        findings: grounded,
        telemetry: tel,
        actionResult: null,
        blockedReason: null,
        targetVisibleText: null,
        targetPlaceholder: null,
      };

      if (isCompleted) {
        completedGoal = true;
        stopReason = "GOAL_COMPLETED";
        trajectorySteps.push(stepRecord);
        break;
      }
      if (isAbandoned) {
        abandonedAtStep = step;
        stopReason = "USER_ABANDONED";
        trajectorySteps.push(stepRecord);
        break;
      }

      // 运行态破坏性动作与高成本递归调用护栏
      const targetMark = nextAction.markId
        ? (obs.marks || []).find((m) => m.markId === Number(nextAction.markId))
        : null;
      const targetText = targetMark?.visibleText || "";
      stepRecord.targetVisibleText = targetText || null;
      stepRecord.targetPlaceholder = targetMark?.placeholder || null;

      let blockedReason = null;
      if (nextAction.type === "click" && targetText) {
        if (!allowDestructiveInSandbox && DESTRUCTIVE_VERB_PATTERN.test(targetText)) {
          blockedReason = `运行态破坏性动作护栏拦截点击「${targetText.slice(0, 30)}」（未开启 allowDestructiveInSandbox）`;
        } else if (HIGH_COST_TRIGGER_RE.test(targetText)) {
          highCostTriggerCount += 1;
          if (highCostTriggerCount > 1) {
            blockedReason = `防递归风暴护栏拦截重复点击高成本后台任务「${targetText.slice(0, 30)}」`;
          }
        }
      }

      if (blockedReason) {
        stepRecord.blockedReason = blockedReason;
        trajectorySteps.push(stepRecord);
        actionLedger.push({
          step,
          actionSummary: `${nextAction.type}(#${nextAction.markId || ""}) [已拦截]`,
          msToFirstFeedback: null,
          feedbackKind: "none",
          domChanged: false,
          blockedReason,
          expectedNextStep: parsed.expectedNextStep,
        });
        continue;
      }

      const actRes = await sessionClient.act({ action: nextAction });
      stepRecord.actionResult = actRes;
      trajectorySteps.push(stepRecord);

      if (Array.isArray(actRes?.newPageErrors)) totalPageErrors += actRes.newPageErrors.length;
      if (Array.isArray(actRes?.newConsoleErrors)) totalConsoleErrors += actRes.newConsoleErrors.length;
      if (Array.isArray(actRes?.newHttpErrors)) {
        totalHttp5xx += actRes.newHttpErrors.filter((e) => Number(e.status) >= 500).length;
      }

      actionLedger.push({
        step,
        actionSummary: actRes?.actionExecuted || nextAction.type,
        msToFirstFeedback: actRes?.msToFirstFeedback ?? null,
        feedbackKind: actRes?.feedbackKind || "none",
        domChanged: Boolean(actRes?.domChanged),
        blockedReason: actRes?.ok === false ? (actRes.error || "动作执行失败") : null,
        expectedNextStep: parsed.expectedNextStep,
      });

      // 零 LLM 消耗死循环短路（连续 2 次非 wait 动作状态完全不变）
      if (nextAction.type !== "wait" && !actRes?.domChanged && prevStateKey === curStateKey) {
        unchangedStreak += 1;
        if (unchangedStreak >= 2) {
          stopReason = "STUCK_LOOP";
          break;
        }
      } else {
        unchangedStreak = 0;
      }
      prevStateKey = curStateKey;
    }
  } finally {
    await sessionClient.close();
  }

  const trajectoryFile = "autonomous-trajectory.json";
  const trajectoryPath = path.join(absOutDir, trajectoryFile);
  writeJsonFile(trajectoryPath, {
    schemaVersion: "1.0-autonomous-sidecar",
    url,
    goalText,
    userBackground: userBackground || null,
    maxSteps: effectiveMaxSteps,
    completedGoal,
    abandonedAtStep,
    stopReason,
    totalSteps: trajectorySteps.length,
    deterministicSummary: {
      pageErrorsCount: totalPageErrors,
      consoleErrorsCount: totalConsoleErrors,
      http5xxCount: totalHttp5xx,
      skeletonResidualCount: totalSkeletonResiduals,
    },
    richFindings,
    steps: trajectorySteps,
    recordedAt: new Date().toISOString(),
  });
  const trajectorySha256 = `sha256:${hashFileHex(trajectoryPath)}`;

  const freezeDraftFile = "discovered-journey.draft.json";
  writeJsonFile(path.join(absOutDir, freezeDraftFile), buildFreezeDraftSteps(trajectorySteps, url));

  const p0Count = receiptFindings.filter((f) => f.severity === "P0").length;
  const p1Count = receiptFindings.filter((f) => f.severity === "P1").length;
  const p2Count = receiptFindings.filter((f) => f.severity === "P2").length;

  const hasFatalCrash = totalPageErrors > 0 || totalHttp5xx > 0;
  let gateOutcome;
  let exitCode;
  let reason;
  if (walkerAbortedReason) {
    gateOutcome = "ENV_NOT_RUN";
    exitCode = EXIT_CODES.ENV_NOT_RUN;
    reason = walkerAbortedReason;
  } else if (hasFatalCrash) {
    gateOutcome = "BLOCKED_DETERMINISTIC";
    exitCode = EXIT_CODES.GATE_BLOCKED;
    reason = `自主探索期间触发确定性运行崩溃（pageErrors=${totalPageErrors}, http5xx=${totalHttp5xx}）`;
  } else {
    // 严格遵守 Carbon P0-3：非确定性自主探索固定走 ADVISORY_ONLY，不污染 required-p0 硬门禁
    gateOutcome = "ADVISORY_ONLY";
    exitCode = EXIT_CODES.OK;
    reason = `自主模拟用户探索完成（stopReason=${stopReason}, completedGoal=${completedGoal}, steps=${trajectorySteps.length}, P0=${p0Count}, P1=${p1Count}, P2=${p2Count}）`;
  }

  const receipt = buildReceipt({
    target: targetObj,
    scenario: scenarioObj,
    goal: goalObj,
    stage,
    gateMode: "advisory",
    inputsDigest,
    personaDigest,
    blindwalkRunVersion,
    blindwalkSkillSha256,
    environment: defaultEnvironment({
      browserName: browserInfo?.browserName || "chromium",
      browserVersion: browserInfo?.browserVersion || null,
    }),
    walkerMeta,
    dataEgressAcknowledged: true,
    walkerLaunchArgsSummary,
    walkerOutcome,
    deterministicChecks: {
      passed: !hasFatalCrash,
      captureStatus: hasFatalCrash ? "FAILED" : "OK",
      framesCount: trajectorySteps.length,
      consoleErrorsCount: totalConsoleErrors,
      pageErrorsCount: totalPageErrors,
      skeletonResidualCount: totalSkeletonResiduals,
      protoMetaUiHazardDetected: false,
      driftMessage: null,
      failureReason: hasFatalCrash ? reason : null,
      advisoryMetrics: {
        executionMode: "autonomous",
        trajectoryFile,
        trajectorySha256,
        freezeDraftFile,
        completedGoal,
        abandonedAtStep,
        stopReason,
        totalSteps: trajectorySteps.length,
        http5xxCount: totalHttp5xx,
      },
    },
    blindwalkSummary: {
      totalHops: trajectorySteps.length,
      completedHops: walkerOutcome.filter((w) => w.outcome === "OK").length,
      p0Count,
      p1Count,
      p2Count,
      findings: receiptFindings,
    },
    gateOutcome,
    reason,
  });

  const finalized = finalizeImmutableReceipt(absOutDir, receipt);
  return {
    ok: exitCode === EXIT_CODES.OK,
    exitCode,
    receiptPath: finalized.receiptPath,
    receiptSha256: finalized.receiptSha256,
    trajectoryPath,
    trajectorySha256,
    completedGoal,
    abandonedAtStep,
    stopReason,
    receipt,
  };
}
