import { existsSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "./constants.mjs";
import { hashFileHex } from "./digest.mjs";
import { validateDispositions, validateReceipt } from "./validation.mjs";
import { isEligibleForRequiredP0Gate, readJsonFile } from "./commands-shared.mjs";

function blockedDecision(gateMode, gateOutcome, reason, extra = {}) {
  return {
    ok: false,
    blocked: true,
    stageDecision: "BLOCKED",
    gateMode,
    gateOutcome,
    sftMapping: null,
    ...extra,
    reason,
  };
}

/**
 * 纯函数计算唯一门禁结论 stageDecision（完整实现 V2.2 第 2.5 节判定表）
 */
export function computeStageDecision({ receipt, receiptSha256, dispositionsDoc = null }) {
  const receiptCheck = validateReceipt(receipt);
  if (!receiptCheck.valid) {
    return blockedDecision(
      receipt?.gateMode ?? "required-p0",
      receipt?.gateOutcome ?? null,
      `receipt.json Schema 校验失败: ${receiptCheck.errors.join("; ")}`,
    );
  }

  let validDispositions = null;
  if (dispositionsDoc !== null && dispositionsDoc !== undefined) {
    const dispCheck = validateDispositions(dispositionsDoc);
    if (!dispCheck.valid) {
      return blockedDecision(
        receipt.gateMode,
        receipt.gateOutcome,
        `p0-dispositions.json Schema 校验失败: ${dispCheck.errors.join("; ")}`,
      );
    }
    if (receiptSha256 && dispositionsDoc.receiptSha256 !== receiptSha256) {
      return blockedDecision(
        receipt.gateMode,
        receipt.gateOutcome,
        "p0-dispositions.json 的 receiptSha256 与 receipt.json 实际摘要不匹配，判定失效",
      );
    }
    validDispositions = dispositionsDoc;
  }

  const gateMode = receipt.gateMode;
  const gateOutcome = receipt.gateOutcome;

  // off / advisory 模式下，任何运行事实均不阻断
  if (gateMode === "off") {
    return {
      ok: true,
      blocked: false,
      stageDecision: "ALLOW_OFF",
      gateMode,
      gateOutcome,
      sftMapping: null,
      reason: "gateMode 为 off，体验门禁未启用，直接放行",
    };
  }
  if (gateMode === "advisory") {
    return {
      ok: true,
      blocked: false,
      stageDecision: "ALLOW_ADVISORY",
      gateMode,
      gateOutcome,
      sftMapping: null,
      reason: "advisory 模式下仅记录建议，不阻断阶段推进",
    };
  }

  // 以下为 required-p0 模式严格判定表
  if (gateOutcome === "PASS") {
    if (!isEligibleForRequiredP0Gate(receipt)) {
      return blockedDecision(
        gateMode,
        gateOutcome,
        "收据不满足 L-C + attachment-only/read-restricted + 非空启动参数摘要要求，禁止放行",
      );
    }
    return {
      ok: true,
      blocked: false,
      stageDecision: "ALLOW",
      gateMode,
      gateOutcome,
      sftMapping: null,
      reason: "盲测走查通过，满足 required-p0 放行条件",
    };
  }

  if (gateOutcome === "BLOCKED_P0_UNRESOLVED") {
    if (!isEligibleForRequiredP0Gate(receipt)) {
      return blockedDecision(
        gateMode,
        gateOutcome,
        "BLOCKED_P0_UNRESOLVED 收据不满足 L-C + 有效隔离 + 非空启动参数要求，禁止经豁免混过 required-p0",
      );
    }

    const p0Findings = (receipt.blindwalkSummary?.findings || []).filter((f) => f.severity === "P0");
    if (p0Findings.length !== receipt.blindwalkSummary?.p0Count) {
      return blockedDecision(
        gateMode,
        gateOutcome,
        `收据 P0 计数不一致（findings 中 P0=${p0Findings.length}，p0Count=${receipt.blindwalkSummary?.p0Count}），拒绝豁免放行`,
      );
    }

    const dispositions = validDispositions?.dispositions || [];

    // 严防绕过：存在任意一条处置为 fixed-pending-rerun 的 P0，必须修改后重跑生成新收据
    const hasFixedPendingRerun = dispositions.some((d) => d.status === "fixed-pending-rerun");
    if (hasFixedPendingRerun) {
      return blockedDecision(
        gateMode,
        gateOutcome,
        "存在标记为 fixed-pending-rerun 的 P0 缺陷，必须修复后重跑生成新收据重新判定",
      );
    }

    if (p0Findings.length > 0) {
      const waivedIds = new Set(
        dispositions.filter((d) => d.status === "false-positive-waived").map((d) => d.findingId),
      );
      const unresolved = p0Findings.filter((f) => !waivedIds.has(f.id));
      if (unresolved.length === 0) {
        return {
          ok: true,
          blocked: false,
          stageDecision: "PASS_WITH_WAIVER",
          gateMode,
          gateOutcome,
          sftMapping: null,
          reason: "全部 P0 均已按误报豁免（false-positive-waived），按 PASS_WITH_WAIVER 放行",
        };
      }
      return blockedDecision(
        gateMode,
        gateOutcome,
        `仍有 ${unresolved.length} 项未处置 P0 缺陷: ${unresolved.map((f) => f.id).join(", ")}`,
        { unresolvedP0Ids: unresolved.map((f) => f.id) },
      );
    }

    return blockedDecision(
      gateMode,
      gateOutcome,
      "BLOCKED_P0_UNRESOLVED 收据未附带可核验的 P0 缺陷列表，默认阻断",
    );
  }

  if (gateOutcome === "ENV_NOT_RUN" || gateOutcome === "ENV_BLOCKED") {
    if (validDispositions?.skip) {
      return {
        ok: true,
        blocked: false,
        stageDecision: "SKIPPED_NOT_EVALUATED",
        gateMode,
        gateOutcome,
        sftMapping: "explicitly_skipped",
        displayBanner: "未评估放行",
        skip: validDispositions.skip,
        reason: `已登记环境跳过（${gateOutcome}），按 SKIPPED_NOT_EVALUATED（未评估放行）处理`,
      };
    }
    return blockedDecision(
      gateMode,
      gateOutcome,
      `运行状态为 ${gateOutcome}，在 required-p0 模式下阻断；如需放行请显式执行 blindwalk-run skip`,
    );
  }

  // BLOCKED_DETERMINISTIC 与 ADVISORY_ONLY 在 required-p0 下必阻断
  return blockedDecision(
    gateMode,
    gateOutcome,
    gateOutcome === "ADVISORY_ONLY"
      ? "当前收据仅为 ADVISORY_ONLY（隔离等级不足或使用 Mock 宿主），在 required-p0 模式下阻断"
      : "确定性采集或前置校验失败（BLOCKED_DETERMINISTIC），在 required-p0 模式下阻断",
  );
}

export function evaluateGate({ outDir }) {
  const absOutDir = path.resolve(outDir);
  const receiptPath = path.join(absOutDir, "receipt.json");
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      blocked: true,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      stageDecision: "BLOCKED",
      message: `未找到 receipt.json: ${receiptPath}`,
    };
  }

  const receipt = readJsonFile(receiptPath);
  const receiptSha256 = hashFileHex(receiptPath);
  const dispPath = path.join(absOutDir, "p0-dispositions.json");
  const dispositionsDoc = existsSync(dispPath) ? readJsonFile(dispPath) : null;

  const decision = computeStageDecision({ receipt, receiptSha256, dispositionsDoc });
  return {
    ...decision,
    receiptSha256,
    exitCode: decision.blocked ? EXIT_CODES.GATE_BLOCKED : EXIT_CODES.OK,
  };
}
