#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  evaluateCritiqueGate,
  EXIT_CODES,
  runVisualCritique,
  selectCritiqueFrames,
  VISUAL_CRITIQUE_EXIT_CODES,
  VISUAL_CRITIQUE_RECEIPT_FILENAME,
} from "../src/index.mjs";

const majorNode = Number.parseInt(String(process.versions.node).split(".")[0], 10);
if (!Number.isFinite(majorNode) || majorNode < 22) {
  console.error(
    `[critique-run] 需要 Node.js >= 22，当前版本为 ${process.versions.node}。请升级 Node.js 后重试。`,
  );
  process.exit(VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR);
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const equalIndex = token.indexOf("=");
      if (equalIndex > 2) {
        flags[token.slice(2, equalIndex)] = token.slice(equalIndex + 1);
        continue;
      }
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function readJsonArg(value, label) {
  if (value === undefined || value === null || value === true) return undefined;
  const text = String(value);
  if (existsSync(text)) return JSON.parse(readFileSync(text, "utf8"));
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`无法解析 ${label} 的 JSON: ${err.message}`);
  }
}

function readFrames(value) {
  const parsed = readJsonArg(value, "frames");
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.frames)) return parsed.frames;
  throw new Error("frames 输入必须是数组或包含 frames 数组的对象");
}

function printHelp() {
  console.log(`critique-run —— 单帧零上下文视觉秩序挑刺编排 CLI

用法:
  critique-run select --frames-file <path> [--baseline-hashes <json|path>] [--capacity-contract <json|path>] [--exemptions <json|path>] [--near-threshold-frames <json|path>] [--digests <json|path>] [--prev-receipt <path>] [--selection-policy <json|path>] [--method-identity <json|path>] [--reviewer-host-and-model <json|path>]
  critique-run run --frames-file <path> --out-dir <dir> [--adapter <openai-compatible-vision|agy-readonly|claude-readonly|kimi-readonly|mock>] [--model <model>] [--api-base-url <url>] [--api-key-env <envName>] [--concurrency <1..16>] [--timeout-ms <ms>] [选择层参数同 select]
  critique-run gate --out-dir <dir> | --receipt <path>
  critique-run --help
`);
}

function buildSelectionInput(flags) {
  let input = {};
  if (flags.input) {
    const parsed = readJsonArg(flags.input, "input");
    if (Array.isArray(parsed)) input = { frames: parsed };
    else if (parsed && typeof parsed === "object") input = { ...parsed };
  }
  if (flags["frames-file"] || flags.frames) input.frames = readFrames(flags["frames-file"] ?? flags.frames);
  if (flags["baseline-hashes"]) input.baselineHashes = readJsonArg(flags["baseline-hashes"], "baseline-hashes");
  if (flags["capacity-contract"]) input.capacityContract = readJsonArg(flags["capacity-contract"], "capacity-contract");
  if (flags.exemptions) input.exemptions = readJsonArg(flags.exemptions, "exemptions");
  if (flags["near-threshold-frames"]) {
    input.nearThresholdFrames = readJsonArg(flags["near-threshold-frames"], "near-threshold-frames");
  }
  if (flags.digests) input.digests = readJsonArg(flags.digests, "digests");
  if (flags["prev-receipt"]) input.prevReceipt = readJsonArg(flags["prev-receipt"], "prev-receipt");
  if (flags["selection-policy"]) input.selectionPolicy = readJsonArg(flags["selection-policy"], "selection-policy");
  if (flags["method-identity"]) input.methodIdentity = readJsonArg(flags["method-identity"], "method-identity");
  if (flags["reviewer-host-and-model"] || flags.reviewer) {
    input.reviewerHostAndModel = readJsonArg(
      flags["reviewer-host-and-model"] ?? flags.reviewer,
      "reviewer-host-and-model",
    );
  }
  return input;
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (
    !subcommand ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help" ||
    rest.includes("--help")
  ) {
    printHelp();
    process.exit(EXIT_CODES.OK);
  }
  const { flags } = parseFlags(rest);

  if (subcommand === "select") {
    if (!(flags["frames-file"] || flags.frames || flags.input)) {
      throw new Error("select 必须提供 --frames-file 或 --input");
    }
    const selection = selectCritiqueFrames(buildSelectionInput(flags));
    console.log(JSON.stringify(selection, null, 2));
    process.exit(VISUAL_CRITIQUE_EXIT_CODES.OK);
  }

  if (subcommand === "run") {
    if (!flags["out-dir"]) throw new Error("run 必须提供 --out-dir");
    if (!(flags["frames-file"] || flags.frames || flags.input)) {
      throw new Error("run 必须提供 --frames-file 或 --input");
    }
    const input = buildSelectionInput(flags);
    const options = {
      ...input,
      outDir: flags["out-dir"],
      adapter: flags.adapter || "mock",
      model: flags.model,
      apiBaseUrl: flags["api-base-url"],
      apiKeyEnv: flags["api-key-env"],
      timeoutMs: flags["timeout-ms"] ? Number(flags["timeout-ms"]) : undefined,
      concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
      bin: flags.bin,
    };
    if (flags["mock-script"] || flags.responses) {
      const parsed = readJsonArg(flags["mock-script"] ?? flags.responses, "mock-script");
      options.responses = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.responses)
          ? parsed.responses
          : [];
    }
    const result = await runVisualCritique(options);
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode);
  }

  if (subcommand === "gate") {
    let receiptPath = flags.receipt;
    if (!receiptPath && flags["out-dir"]) {
      receiptPath = path.join(flags["out-dir"], VISUAL_CRITIQUE_RECEIPT_FILENAME);
    }
    if (!receiptPath) throw new Error("gate 必须提供 --out-dir 或 --receipt");
    if (!existsSync(receiptPath)) throw new Error(`找不到视觉挑刺收据: ${receiptPath}`);
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    const gate = evaluateCritiqueGate(receipt);
    const result = {
      ok: gate.passed,
      exitCode: gate.passed ? VISUAL_CRITIQUE_EXIT_CODES.OK : VISUAL_CRITIQUE_EXIT_CODES.GATE_BLOCKED,
      receiptPath,
      ...gate,
    };
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode);
  }

  console.error(`[critique-run] 未知子命令: ${subcommand}`);
  printHelp();
  process.exit(VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR);
}

main().catch((err) => {
  const exitCode = err?.exitCode ?? VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR;
  console.error(`[critique-run] ${err.message}`);
  console.log(
    JSON.stringify(
      {
        ok: false,
        errorCode: err?.code ?? "CONFIG_ERROR",
        exitCode,
        message: err?.message ?? String(err),
      },
      null,
      2,
    ),
  );
  process.exit(exitCode);
});
