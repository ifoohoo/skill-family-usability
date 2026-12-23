#!/usr/bin/env node

import { readFileSync } from "node:fs";
import {
  disposeFinding,
  draftJourney,
  evaluateGate,
  EXIT_CODES,
  runAutonomousBlindwalk,
  runBlindwalk,
  skipRun,
} from "../src/index.mjs";

const majorNode = Number.parseInt(String(process.versions.node).split(".")[0], 10);
if (!Number.isFinite(majorNode) || majorNode < 22) {
  console.error(
    `[blindwalk-run] 需要 Node.js >= 22，当前版本为 ${process.versions.node}。请升级 Node.js 后重试。`,
  );
  process.exit(EXIT_CODES.CONFIG_ERROR);
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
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

function parseRequiredBooleanFlag(flags, name) {
  const raw = flags[name];
  if (raw === "true") return { ok: true, value: true };
  if (raw === "false") return { ok: true, value: false };
  return {
    ok: false,
    message: `必须显式传入 --${name} <true|false>（当前值: ${JSON.stringify(raw ?? null)}）`,
  };
}

function printHelp() {
  console.log(`blindwalk-run —— Web 可用性无头盲测编排 CLI

用法:
  blindwalk-run run --project <root> --target <id> [--scenario <id>] [--goal <id>] --out-dir <dir> --walker <mock|adapterPath> [--web-capture-bin <path>] [--mock-script <path>] [--stage <id>] [--gate-mode <off|advisory|required-p0>] [--ack-data-egress]
  blindwalk-run autonomous --url <loopback-url> --goal-text <text> [--user-background <text>] --out-dir <dir> --walker <mock|adapterPath> [--web-capture-bin <path>] [--max-steps <1..10>] [--sandbox-verified] [--allow-destructive-in-sandbox] [--ack-data-egress]
  blindwalk-run dispose --out-dir <dir> --finding <id> --status <fixed-pending-rerun|false-positive-waived> --reason <text> --approver <name> --approver-is-author <true|false>
  blindwalk-run skip --out-dir <dir> --reason <text> --approver <name> --approver-is-author <true|false>
  blindwalk-run gate --out-dir <dir>
  blindwalk-run draft-journey --project <root> --target <id> [--scenario <id>] [--goal <id>] --steps-file <json> [--entry <rel>] [--url <url>] [--drafted-by <model>] --confirm-preview
`);
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    printHelp();
    process.exit(EXIT_CODES.OK);
  }

  const { flags } = parseFlags(rest);

  if (subcommand === "autonomous") {
    const result = await runAutonomousBlindwalk({
      url: flags.url,
      goalText: flags["goal-text"],
      userBackground: flags["user-background"] || "",
      targetId: flags.target || "autonomous-target",
      scenarioId: flags.scenario || "autonomous-scenario",
      goalId: flags.goal || "autonomous-goal",
      outDir: flags["out-dir"],
      walker: flags.walker || "mock",
      webCaptureBin: flags["web-capture-bin"],
      browserPath: flags["browser-path"] || "",
      mockScriptPath: flags["mock-script"],
      stage: flags.stage || "adhoc",
      maxSteps: flags["max-steps"] ? Number(flags["max-steps"]) : 8,
      waitForGoneSelector: flags["wait-for-gone"] || "",
      ackDataEgress: Boolean(flags["ack-data-egress"]),
      sandboxVerified: Boolean(flags["sandbox-verified"]),
      allowDestructiveInSandbox: Boolean(flags["allow-destructive-in-sandbox"]),
      blindwalkSkillSha256: flags["skill-sha256"] || null,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode ?? (result.ok ? EXIT_CODES.OK : EXIT_CODES.GATE_BLOCKED));
  }

  if (subcommand === "run") {
    const result = await runBlindwalk({
      projectRoot: flags.project,
      targetId: flags.target,
      scenarioId: flags.scenario,
      goalId: flags.goal,
      outDir: flags["out-dir"],
      walker: flags.walker || "mock",
      webCaptureBin: flags["web-capture-bin"],
      mockScriptPath: flags["mock-script"],
      stage: flags.stage,
      gateMode: flags["gate-mode"],
      ackDataEgress: Boolean(flags["ack-data-egress"]),
      blindwalkSkillSha256: flags["skill-sha256"],
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode ?? (result.ok ? EXIT_CODES.OK : EXIT_CODES.GATE_BLOCKED));
  }

  if (subcommand === "dispose") {
    const authorFlag = parseRequiredBooleanFlag(flags, "approver-is-author");
    if (!authorFlag.ok) {
      console.log(JSON.stringify({ ok: false, exitCode: EXIT_CODES.CONFIG_ERROR, message: authorFlag.message }, null, 2));
      process.exit(EXIT_CODES.CONFIG_ERROR);
    }
    const result = disposeFinding({
      outDir: flags["out-dir"],
      findingId: flags.finding,
      status: flags.status,
      reason: flags.reason,
      approver: flags.approver,
      approverIsAuthor: authorFlag.value,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode ?? (result.ok ? EXIT_CODES.OK : EXIT_CODES.CONFIG_ERROR));
  }

  if (subcommand === "skip") {
    const authorFlag = parseRequiredBooleanFlag(flags, "approver-is-author");
    if (!authorFlag.ok) {
      console.log(JSON.stringify({ ok: false, exitCode: EXIT_CODES.CONFIG_ERROR, message: authorFlag.message }, null, 2));
      process.exit(EXIT_CODES.CONFIG_ERROR);
    }
    const result = skipRun({
      outDir: flags["out-dir"],
      reason: flags.reason,
      approver: flags.approver,
      approverIsAuthor: authorFlag.value,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode ?? (result.ok ? EXIT_CODES.OK : EXIT_CODES.CONFIG_ERROR));
  }

  if (subcommand === "gate") {
    const result = evaluateGate({ outDir: flags["out-dir"] });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode ?? (result.blocked ? EXIT_CODES.GATE_BLOCKED : EXIT_CODES.OK));
  }

  if (subcommand === "draft-journey") {
    let steps = [];
    if (flags["steps-file"]) {
      const raw = JSON.parse(readFileSync(flags["steps-file"], "utf8"));
      steps = Array.isArray(raw) ? raw : Array.isArray(raw.steps) ? raw.steps : [];
    }
    const result = draftJourney({
      projectRoot: flags.project,
      targetId: flags.target,
      scenarioId: flags.scenario,
      goalId: flags.goal,
      steps,
      entry: flags.entry,
      url: flags.url,
      waitForGoneSelector: flags["wait-for-gone"],
      draftedByModel: flags["drafted-by"] || "manual",
      previewConfirmed: Boolean(flags["confirm-preview"]),
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.exitCode ?? (result.ok ? EXIT_CODES.OK : EXIT_CODES.CONFIG_ERROR));
  }

  console.error(`[blindwalk-run] 未知子命令: ${subcommand}`);
  printHelp();
  process.exit(EXIT_CODES.CONFIG_ERROR);
}

main().catch((err) => {
  console.error(`[blindwalk-run] 运行异常: ${err.message}`);
  process.exit(EXIT_CODES.CONFIG_ERROR);
});
