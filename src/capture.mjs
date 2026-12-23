import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { hashFileHex } from "./digest.mjs";

const execFileAsync = promisify(execFile);

function tryParseJson(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // 尝试提取最后一行 JSON 对象
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (candidate.startsWith("{") && candidate.endsWith("}")) {
        try {
          return JSON.parse(candidate);
        } catch {
          // continue
        }
      }
    }
    return null;
  }
}

export function resolveWebCaptureInvocation(webCaptureBin) {
  if (webCaptureBin) {
    const abs = path.resolve(webCaptureBin);
    if (!existsSync(abs)) {
      return {
        ok: false,
        reason: `指定的 web-capture 路径不存在: ${webCaptureBin}`,
      };
    }
    if (/\.(?:m|c)?js$/i.test(abs)) {
      return { ok: true, command: process.execPath, prefixArgs: [abs] };
    }
    return { ok: true, command: abs, prefixArgs: [] };
  }

  // 尝试从依赖解析 @ifoohoo/web-capture
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve("@ifoohoo/web-capture/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const binRel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.["web-capture"];
    if (binRel) {
      const binAbs = path.resolve(path.dirname(pkgPath), binRel);
      if (existsSync(binAbs)) {
        return { ok: true, command: process.execPath, prefixArgs: [binAbs] };
      }
    }
  } catch {
    // fallback to PATH
  }

  return { ok: true, command: "web-capture", prefixArgs: [] };
}

function normalizeCjkFontStatus(raw) {
  if (raw === "available") return "ok";
  if (["ok", "missing", "not-applicable", "unknown"].includes(raw)) return raw;
  return undefined;
}

function mergeCaptureEnvironment(...sources) {
  const merged = {};
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    const envObj = src.environment && typeof src.environment === "object" ? src.environment : {};
    if (!merged.os && typeof envObj.os === "string" && envObj.os) merged.os = envObj.os;
    if (!merged.nodeVersion && typeof envObj.nodeVersion === "string" && envObj.nodeVersion) {
      merged.nodeVersion = envObj.nodeVersion;
    }
    if (!merged.browserName) {
      const bn = envObj.browserName ?? src.browserName;
      if (typeof bn === "string" && bn) merged.browserName = bn;
    }
    if (!merged.browserVersion) {
      const bv = envObj.browserVersion ?? src.browserVersion;
      if (typeof bv === "string" && bv) merged.browserVersion = bv;
    }
    if (!merged.cjkFontStatus) {
      const cjk = normalizeCjkFontStatus(envObj.cjkFontStatus ?? src.cjkFontStatus);
      if (cjk) merged.cjkFontStatus = cjk;
    }
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

export async function invokeWebCapture({
  webCaptureBin,
  projectRoot,
  journeyPath,
  outDir,
  fixtureDir,
  timeoutMs = 120000,
}) {
  const resolved = resolveWebCaptureInvocation(webCaptureBin);
  if (!resolved.ok) {
    return {
      status: "ENV_BLOCKED",
      reason: resolved.reason,
      webCaptureVersion: null,
      environment: null,
      frames: [],
      metrics: null,
      deterministicChecks: {
        passed: false,
        captureStatus: "ENV_BLOCKED",
        framesCount: 0,
        consoleErrorsCount: 0,
        pageErrorsCount: 0,
        skeletonResidualCount: 0,
        protoMetaUiHazardDetected: false,
        driftMessage: null,
        failureReason: resolved.reason,
      },
    };
  }

  const args = [
    ...resolved.prefixArgs,
    "run",
    "--project",
    projectRoot,
    "--journey",
    journeyPath,
    "--out-dir",
    outDir,
  ];
  if (fixtureDir) {
    args.push("--fixture-dir", fixtureDir);
  }

  let stdout = "";
  let stderr = "";
  let exitCode = 0;

  try {
    const res = await execFileAsync(resolved.command, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        NO_PROXY: process.env.NO_PROXY || "127.0.0.1,localhost,::1",
        no_proxy: process.env.no_proxy || "127.0.0.1,localhost,::1",
      },
    });
    stdout = res.stdout ?? "";
    stderr = res.stderr ?? "";
  } catch (err) {
    if (err.code === "ENOENT") {
      const reason =
        "未找到 @ifoohoo/web-capture（web-capture）可执行程序。请先安装 @ifoohoo/web-capture 或通过 --web-capture-bin 指定路径。";
      return {
        status: "ENV_BLOCKED",
        reason,
        webCaptureVersion: null,
        environment: null,
        frames: [],
        metrics: null,
        deterministicChecks: {
          passed: false,
          captureStatus: "ENV_BLOCKED",
          framesCount: 0,
          consoleErrorsCount: 0,
          pageErrorsCount: 0,
          skeletonResidualCount: 0,
          protoMetaUiHazardDetected: false,
          driftMessage: null,
          failureReason: reason,
        },
      };
    }
    stdout = err.stdout ?? "";
    stderr = err.stderr ?? "";
    exitCode = typeof err.code === "number" ? err.code : 1;
  }

  const parsed = tryParseJson(stdout) || tryParseJson(stderr) || {};
  const reportedStatus = String(parsed.category || parsed.status || parsed.errorCode || "").toUpperCase();
  const webCaptureVersion =
    typeof parsed.webCaptureVersion === "string"
      ? parsed.webCaptureVersion
      : typeof parsed.version === "string"
        ? parsed.version
        : null;
  const environment = mergeCaptureEnvironment(parsed);

  if (reportedStatus === "ENV_BLOCKED" || exitCode === 3) {
    const reason =
      parsed.message ||
      parsed.reason ||
      stderr.trim().slice(-600) ||
      "浏览器采集环境受阻（ENV_BLOCKED），请改用人工盲测（L-D）或检查本机浏览器远程调试策略。";
    return {
      status: "ENV_BLOCKED",
      reason,
      webCaptureVersion,
      environment,
      frames: [],
      metrics: null,
      deterministicChecks: {
        passed: false,
        captureStatus: "ENV_BLOCKED",
        framesCount: 0,
        consoleErrorsCount: 0,
        pageErrorsCount: 0,
        skeletonResidualCount: 0,
        protoMetaUiHazardDetected: false,
        driftMessage: null,
        failureReason: reason,
      },
    };
  }

  if (reportedStatus === "JOURNEY_DRIFT" || exitCode === 4) {
    const driftMessage =
      parsed.driftMessage ||
      parsed.message ||
      stderr.trim().slice(-600) ||
      "页面结构已变更，冻结旅程中的必需步骤无法唯一定位，请重新草拟体验路径。";
    return {
      status: "JOURNEY_DRIFT",
      reason: driftMessage,
      driftMessage,
      webCaptureVersion,
      environment,
      frames: [],
      metrics: null,
      deterministicChecks: {
        passed: false,
        captureStatus: "JOURNEY_DRIFT",
        framesCount: 0,
        consoleErrorsCount: 0,
        pageErrorsCount: 0,
        skeletonResidualCount: 0,
        protoMetaUiHazardDetected: false,
        driftMessage,
        failureReason: driftMessage,
      },
    };
  }

  if (exitCode !== 0 || parsed.ok === false) {
    const failureReason =
      parsed.message ||
      parsed.reason ||
      stderr.trim().slice(-600) ||
      `web-capture 采集失败（退出码 ${exitCode}）`;
    return {
      status: "FAILED",
      reason: failureReason,
      webCaptureVersion,
      environment,
      frames: [],
      metrics: null,
      deterministicChecks: {
        passed: false,
        captureStatus: "FAILED",
        framesCount: 0,
        consoleErrorsCount: 0,
        pageErrorsCount: 0,
        skeletonResidualCount: 0,
        protoMetaUiHazardDetected: false,
        driftMessage: null,
        failureReason,
      },
    };
  }

  // 读取 frames-index.json 与 metrics.json，并核验密封帧与 SHA-256
  const orchestratorDir = path.join(outDir, "orchestrator");
  const sealedDir = path.join(orchestratorDir, "sealed");
  const framesIndexPath = path.join(orchestratorDir, "frames-index.json");
  const metricsPath = path.join(orchestratorDir, "metrics.json");

  if (!existsSync(framesIndexPath)) {
    const failureReason = "web-capture 未产出 orchestrator/frames-index.json";
    return {
      status: "FAILED",
      reason: failureReason,
      webCaptureVersion,
      environment,
      frames: [],
      metrics: null,
      deterministicChecks: {
        passed: false,
        captureStatus: "FAILED",
        framesCount: 0,
        consoleErrorsCount: 0,
        pageErrorsCount: 0,
        skeletonResidualCount: 0,
        protoMetaUiHazardDetected: false,
        driftMessage: null,
        failureReason,
      },
    };
  }

  const framesIndex = JSON.parse(readFileSync(framesIndexPath, "utf8"));
  const metrics = existsSync(metricsPath) ? JSON.parse(readFileSync(metricsPath, "utf8")) : {};
  const frames = Array.isArray(framesIndex.frames) ? framesIndex.frames : [];

  if (frames.length === 0) {
    const failureReason = "web-capture 产出的 frames-index.json 不含任何密封帧";
    return {
      status: "FAILED",
      reason: failureReason,
      webCaptureVersion: webCaptureVersion || framesIndex.webCaptureVersion || "0.0.0",
      environment: environment || framesIndex.environment || null,
      frames: [],
      metrics,
      deterministicChecks: {
        passed: false,
        captureStatus: "FAILED",
        framesCount: 0,
        consoleErrorsCount: 0,
        pageErrorsCount: 0,
        skeletonResidualCount: 0,
        protoMetaUiHazardDetected: Boolean(framesIndex.protoMetaUiHazard?.detected),
        driftMessage: null,
        failureReason,
      },
    };
  }

  let skeletonResidualCount = 0;
  for (const frame of frames) {
    const sealedFile = path.join(sealedDir, frame.file);
    if (!existsSync(sealedFile)) {
      const failureReason = `密封帧缺失: orchestrator/sealed/${frame.file}`;
      return {
        status: "FAILED",
        reason: failureReason,
        webCaptureVersion: webCaptureVersion || framesIndex.webCaptureVersion || "0.0.0",
        environment: environment || framesIndex.environment || null,
        frames,
        metrics,
        deterministicChecks: {
          passed: false,
          captureStatus: "FAILED",
          framesCount: frames.length,
          consoleErrorsCount: 0,
          pageErrorsCount: 0,
          skeletonResidualCount,
          protoMetaUiHazardDetected: Boolean(framesIndex.protoMetaUiHazard?.detected),
          driftMessage: null,
          failureReason,
        },
      };
    }
    if (typeof frame.sha256 === "string" && frame.sha256.length > 0) {
      const expected = frame.sha256.replace(/^sha256:/, "");
      const actual = hashFileHex(sealedFile);
      if (actual !== expected) {
        const failureReason = `密封帧 SHA-256 校验失败: ${frame.file}`;
        return {
          status: "FAILED",
          reason: failureReason,
          webCaptureVersion: webCaptureVersion || framesIndex.webCaptureVersion || "0.0.0",
          environment: environment || framesIndex.environment || null,
          frames,
          metrics,
          deterministicChecks: {
            passed: false,
            captureStatus: "FAILED",
            framesCount: frames.length,
            consoleErrorsCount: 0,
            pageErrorsCount: 0,
            skeletonResidualCount,
            protoMetaUiHazardDetected: Boolean(framesIndex.protoMetaUiHazard?.detected),
            driftMessage: null,
            failureReason,
          },
        };
      }
    }
    if (frame.skeletonResidualDetected === true) {
      skeletonResidualCount += 1;
    }
  }

  const consoleErrorsCount = Number.isInteger(metrics.consoleErrorCount)
    ? metrics.consoleErrorCount
    : Number.isInteger(metrics.consoleErrorsCount)
      ? metrics.consoleErrorsCount
      : Array.isArray(metrics.consoleErrors)
        ? metrics.consoleErrors.length
        : 0;
  const pageErrorsCount = Number.isInteger(metrics.pageErrorCount)
    ? metrics.pageErrorCount
    : Number.isInteger(metrics.pageErrorsCount)
      ? metrics.pageErrorsCount
      : Array.isArray(metrics.pageErrors)
        ? metrics.pageErrors.length
        : 0;
  const protoMetaUiHazardDetected = Boolean(framesIndex.protoMetaUiHazard?.detected);
  const deterministicPassed =
    skeletonResidualCount === 0 && pageErrorsCount === 0 && !protoMetaUiHazardDetected;

  const advisoryMetrics = {};
  for (const key of [
    "horizontalOverflowPx",
    "horizontalOverflow",
    "edgeTouching",
    "cls",
    "layoutShift",
    "layoutShiftEntries",
    "blockedExternalRequestCount",
  ]) {
    if (metrics[key] !== undefined) advisoryMetrics[key] = metrics[key];
  }

  const resolvedVersion =
    webCaptureVersion || framesIndex.webCaptureVersion || metrics.webCaptureVersion || "0.0.0";
  const resolvedEnvironment = mergeCaptureEnvironment(parsed, framesIndex, metrics);

  return {
    status: deterministicPassed ? "OK" : "FAILED",
    reason: deterministicPassed
      ? null
      : `确定性采集前置检查未通过（骨架屏残留=${skeletonResidualCount}, 页面未捕获异常=${pageErrorsCount}, 原型元界面污染=${protoMetaUiHazardDetected}）`,
    webCaptureVersion: resolvedVersion,
    environment: resolvedEnvironment,
    frames,
    metrics,
    deterministicChecks: {
      passed: deterministicPassed,
      captureStatus: deterministicPassed ? "OK" : "FAILED",
      framesCount: frames.length,
      consoleErrorsCount,
      pageErrorsCount,
      skeletonResidualCount,
      protoMetaUiHazardDetected,
      driftMessage: null,
      failureReason: deterministicPassed
        ? null
        : `确定性采集前置检查未通过（骨架屏残留=${skeletonResidualCount}, 页面未捕获异常=${pageErrorsCount}, 原型元界面污染=${protoMetaUiHazardDetected}）`,
      ...(Object.keys(advisoryMetrics).length > 0 ? { advisoryMetrics } : {}),
    },
  };
}
