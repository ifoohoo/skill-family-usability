import { existsSync } from "node:fs";
import path from "node:path";
import { DISPOSITION_STATUSES, EXIT_CODES } from "./constants.mjs";
import { hashFileHex } from "./digest.mjs";
import { validateDispositions } from "./validation.mjs";
import { readJsonFile, writeJsonFile } from "./commands-shared.mjs";

function loadOrInitDispositionsContext(outDir) {
  const absOutDir = path.resolve(outDir);
  const receiptPath = path.join(absOutDir, "receipt.json");
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      error: {
        ok: false,
        exitCode: EXIT_CODES.CONFIG_ERROR,
        message: `未找到 receipt.json: ${receiptPath}`,
      },
    };
  }

  const receipt = readJsonFile(receiptPath);
  const receiptSha256 = hashFileHex(receiptPath);
  const dispPath = path.join(absOutDir, "p0-dispositions.json");
  let doc = {
    schemaVersion: "1.0",
    receiptSha256,
    dispositions: [],
    skip: null,
  };
  if (existsSync(dispPath)) {
    doc = readJsonFile(dispPath);
    if (doc.receiptSha256 !== receiptSha256) {
      return {
        ok: false,
        error: {
          ok: false,
          exitCode: EXIT_CODES.CONFIG_ERROR,
          message: "已有 p0-dispositions.json 的 receiptSha256 与当前 receipt.json 不一致，拒绝写入",
        },
      };
    }
  }

  return { ok: true, receipt, receiptSha256, dispPath, doc };
}

export function disposeFinding({
  outDir,
  findingId,
  status,
  reason,
  approver,
  approverIsAuthor = false,
}) {
  const absOutDir = path.resolve(outDir);
  const receiptPath = path.join(absOutDir, "receipt.json");
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `未找到 receipt.json: ${receiptPath}`,
    };
  }
  if (!DISPOSITION_STATUSES.includes(status)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `非法处置状态 status: ${status}（允许值: ${DISPOSITION_STATUSES.join(", ")}）`,
    };
  }
  if (!reason || !String(reason).trim()) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "处置理由 --reason 必填",
    };
  }
  if (!approver || !String(approver).trim()) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "审批人 --approver 必填",
    };
  }

  const receipt = readJsonFile(receiptPath);
  const receiptSha256 = hashFileHex(receiptPath);

  const finding = receipt.blindwalkSummary?.findings?.find((f) => f.id === findingId);
  if (!finding) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `receipt.json 中不存在 findingId=${findingId}`,
    };
  }
  if (finding.severity !== "P0") {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `仅 P0 缺陷支持门禁处置，${findingId} 的严重度为 ${finding.severity}`,
    };
  }

  const ctx = loadOrInitDispositionsContext(outDir);
  if (!ctx.ok) return ctx.error;
  const { dispPath, doc } = ctx;

  const entry = {
    findingId,
    status,
    reason: String(reason).trim(),
    approver: String(approver).trim(),
    approverIsAuthor: Boolean(approverIsAuthor),
    at: new Date().toISOString(),
  };
  doc.dispositions = [...(Array.isArray(doc.dispositions) ? doc.dispositions : []), entry];

  const check = validateDispositions(doc);
  if (!check.valid) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `p0-dispositions.json 校验失败: ${check.errors.join("; ")}`,
    };
  }

  writeJsonFile(dispPath, doc);
  return {
    ok: true,
    exitCode: EXIT_CODES.OK,
    dispositionsPath: dispPath,
    receiptSha256,
    entry,
    dispositions: doc,
  };
}

export function skipRun({
  outDir,
  reason,
  approver,
  approverIsAuthor = false,
}) {
  const absOutDir = path.resolve(outDir);
  const receiptPath = path.join(absOutDir, "receipt.json");
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `未找到 receipt.json: ${receiptPath}`,
    };
  }
  if (!reason || !String(reason).trim()) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "跳过理由 --reason 必填",
    };
  }
  if (!approver || !String(approver).trim()) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "审批人 --approver 必填",
    };
  }

  const receipt = readJsonFile(receiptPath);
  if (receipt.gateOutcome !== "ENV_NOT_RUN" && receipt.gateOutcome !== "ENV_BLOCKED") {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `仅允许在 gateOutcome 为 ENV_NOT_RUN 或 ENV_BLOCKED 时写入跳过记录，当前为 ${receipt.gateOutcome}`,
    };
  }

  const ctx = loadOrInitDispositionsContext(outDir);
  if (!ctx.ok) return ctx.error;
  const { receiptSha256, dispPath, doc } = ctx;

  doc.skip = {
    reason: String(reason).trim(),
    approver: String(approver).trim(),
    approverIsAuthor: Boolean(approverIsAuthor),
    at: new Date().toISOString(),
  };

  const check = validateDispositions(doc);
  if (!check.valid) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `p0-dispositions.json 校验失败: ${check.errors.join("; ")}`,
    };
  }

  writeJsonFile(dispPath, doc);
  return {
    ok: true,
    exitCode: EXIT_CODES.OK,
    dispositionsPath: dispPath,
    receiptSha256,
    skip: doc.skip,
    dispositions: doc,
  };
}
