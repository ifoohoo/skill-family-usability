import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  DESTRUCTIVE_VERB_PATTERN,
  DISPOSITION_STATUSES,
  FS_ISOLATIONS,
  GATE_MODES,
  GATE_OUTCOMES,
  ISOLATION_LEVELS,
  RECEIPT_STAGES,
  SUPPORTED_STAGES,
  VALID_JOURNEY_ACTIONS,
  WALKER_OUTCOMES,
} from "./constants.mjs";

const SHA256_PREFIXED_RE = /^sha256:[0-9a-f]{64}$/;
const SHA256_RAW_RE = /^[0-9a-f]{64}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const SAFE_SEGMENT_RE = /^[a-z0-9][a-z0-9._-]*$/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function isAbsolutePathLike(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\\\")) return true;
  if (WINDOWS_DRIVE_RE.test(trimmed)) return true;
  if (/^file:\/\//i.test(trimmed)) return true;
  if (path.isAbsolute(trimmed) || path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed)) {
    return true;
  }
  return false;
}

export function isSafeIdSegment(value) {
  return typeof value === "string" && SAFE_SEGMENT_RE.test(value) && value !== "." && value !== "..";
}

export function isPathContainedWithin(rootDir, candidatePath) {
  const realRoot = realpathSync(rootDir);
  const realCandidate = realpathSync(candidatePath);
  const rel = path.relative(realRoot, realCandidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function validateWebUsabilityConfig(config, projectRoot) {
  const errors = [];
  if (!isPlainObject(config)) {
    return { valid: false, errors: ["web-usability.json 顶层必须是 JSON 对象"] };
  }
  if (config.schemaVersion !== "1.0") {
    errors.push(`schemaVersion 必须为 "1.0"，当前为 ${JSON.stringify(config.schemaVersion)}`);
  }
  if (!Array.isArray(config.webTargets) || config.webTargets.length === 0) {
    errors.push("webTargets 必须是非空数组");
  } else {
    const targetIds = new Set();
    for (let i = 0; i < config.webTargets.length; i += 1) {
      const target = config.webTargets[i];
      const prefix = `webTargets[${i}]`;
      if (!isPlainObject(target)) {
        errors.push(`${prefix} 必须是对象`);
        continue;
      }
      if (!isSafeIdSegment(target.id)) {
        errors.push(`${prefix}.id 必须是非空安全标识（仅允许字母、数字、点、下划线、连字符）`);
      } else if (targetIds.has(target.id)) {
        errors.push(`${prefix}.id 重复: ${target.id}`);
      } else {
        targetIds.add(target.id);
      }
      if (target.entryType !== "file" && target.entryType !== "http") {
        errors.push(`${prefix}.entryType 必须是 "file" 或 "http"`);
      }
      if (target.prepareCommand !== undefined && target.prepareCommand !== null) {
        const pc = target.prepareCommand;
        if (!isPlainObject(pc)) {
          errors.push(`${prefix}.prepareCommand 必须是对象`);
        } else {
          if (!isNonEmptyString(pc.command)) {
            errors.push(`${prefix}.prepareCommand.command 必须是非空字符串`);
          }
          if (!Array.isArray(pc.args) || !pc.args.every((a) => typeof a === "string")) {
            errors.push(`${prefix}.prepareCommand.args 必须是字符串数组`);
          } else if (!pc.args.some((a) => a.includes("{FIXTURE_OUT}"))) {
            errors.push(`${prefix}.prepareCommand.args 必须至少包含一项 {FIXTURE_OUT} 占位符`);
          }
          if (!Number.isInteger(pc.timeoutMs) || pc.timeoutMs <= 0) {
            errors.push(`${prefix}.prepareCommand.timeoutMs 必填且必须是正整数`);
          }
          if (!isNonEmptyString(pc.cwd)) {
            errors.push(`${prefix}.prepareCommand.cwd 必填且必须是非空相对路径字符串`);
          } else {
            const cwdNorm = pc.cwd.replaceAll("\\", "/");
            if (isAbsolutePathLike(pc.cwd)) {
              errors.push(`${prefix}.prepareCommand.cwd 禁止使用绝对路径: ${pc.cwd}`);
            } else if (cwdNorm.split("/").includes("..")) {
              errors.push(`${prefix}.prepareCommand.cwd 禁止包含 .. 路径段: ${pc.cwd}`);
            } else if (projectRoot) {
              const resolvedCwd = path.resolve(projectRoot, pc.cwd);
              if (!existsSync(resolvedCwd)) {
                errors.push(`${prefix}.prepareCommand.cwd 目录不存在: ${pc.cwd}`);
              } else if (!isPathContainedWithin(projectRoot, resolvedCwd)) {
                errors.push(`${prefix}.prepareCommand.cwd 经 realpath 解析后越出项目根边界: ${pc.cwd}`);
              }
            }
          }
        }
      }
      if (!Array.isArray(target.scenarios) || target.scenarios.length === 0) {
        errors.push(`${prefix}.scenarios 必须是非空数组`);
      } else {
        for (let j = 0; j < target.scenarios.length; j += 1) {
          const scenario = target.scenarios[j];
          const sp = `${prefix}.scenarios[${j}]`;
          if (!isPlainObject(scenario)) {
            errors.push(`${sp} 必须是对象`);
            continue;
          }
          if (!isSafeIdSegment(scenario.id)) {
            errors.push(`${sp}.id 必须是非空安全标识`);
          }
          if (scenario.fixtureDir !== undefined && isAbsolutePathLike(scenario.fixtureDir)) {
            errors.push(`${sp}.fixtureDir 禁止使用绝对路径`);
          }
          if (scenario.entry !== undefined && isAbsolutePathLike(scenario.entry)) {
            errors.push(`${sp}.entry 禁止使用绝对路径`);
          }
          if (!Array.isArray(scenario.goals) || scenario.goals.length === 0) {
            errors.push(`${sp}.goals 必须是非空数组`);
          } else {
            for (let k = 0; k < scenario.goals.length; k += 1) {
              const goal = scenario.goals[k];
              if (!isPlainObject(goal) || !isSafeIdSegment(goal.id) || !isNonEmptyString(goal.text)) {
                errors.push(`${sp}.goals[${k}] 必须包含合法的 id 与非空 text`);
              }
            }
          }
        }
      }
    }
  }

  if (config.webUsabilityGate !== undefined) {
    const gate = config.webUsabilityGate;
    if (!isPlainObject(gate)) {
      errors.push("webUsabilityGate 必须是对象");
    } else {
      if (!GATE_MODES.includes(gate.mode)) {
        errors.push(`webUsabilityGate.mode 必须是 ${GATE_MODES.join(" 或 ")}`);
      }
      if (!Array.isArray(gate.stages)) {
        errors.push("webUsabilityGate.stages 必须是数组");
      } else if (gate.mode !== "off" && gate.stages.length === 0) {
        errors.push("webUsabilityGate.mode 非 off 时 stages 必须是非空数组");
      } else {
        const seenStages = new Set();
        for (const stage of gate.stages) {
          if (!SUPPORTED_STAGES.includes(stage)) {
            errors.push(
              `webUsabilityGate.stages 包含未知阶段 ID: ${JSON.stringify(stage)}（允许值: ${SUPPORTED_STAGES.join(", ")}）`,
            );
          } else if (seenStages.has(stage)) {
            errors.push(`webUsabilityGate.stages 包含重复阶段 ID: ${stage}`);
          } else {
            seenStages.add(stage);
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function stepLooksDestructive(step) {
  const candidates = [step?.label, step?.name, step?.targetName, step?.text, step?.description, step?.selector]
    .filter((v) => typeof v === "string")
    .join(" ");
  return DESTRUCTIVE_VERB_PATTERN.test(candidates);
}

export function validateFrozenJourney(journey, entryType = "file") {
  const errors = [];
  if (!isPlainObject(journey)) {
    return { valid: false, errors: ["冻结旅程必须是 JSON 对象"] };
  }

  const allowedTopKeys = new Set([
    "schemaVersion",
    "targetId",
    "scenarioId",
    "goalId",
    "journeyDigest",
    "draftedByModel",
    "entryType",
    "url",
    "viewport",
    "hideSelectors",
    "waitAfterLoadMs",
    "waitForGoneSelector",
    "steps",
  ]);
  for (const key of Object.keys(journey)) {
    if (!allowedTopKeys.has(key)) {
      errors.push(`冻结旅程包含 journey.frozen.schema.json 禁止的额外字段: ${key}`);
    }
  }

  if (journey.schemaVersion !== "1.0") {
    errors.push('journey.schemaVersion 必须为 "1.0"');
  }
  for (const idField of ["targetId", "scenarioId", "goalId"]) {
    if (!isSafeIdSegment(journey[idField])) {
      errors.push(`journey.${idField} 必须是非空小写安全标识`);
    }
  }
  if (!isNonEmptyString(journey.draftedByModel)) {
    errors.push("journey.draftedByModel 必须是非空字符串");
  }
  if (journey.entryType !== "file" && journey.entryType !== "http") {
    errors.push('journey.entryType 必须是 "file" 或 "http"');
  }
  if (!isNonEmptyString(journey.url)) {
    errors.push("journey.url 必填且必须是非空字符串");
  } else if (entryType === "file") {
    if (isAbsolutePathLike(journey.url) || /^(?:file|http|https):/i.test(journey.url.trim())) {
      errors.push(`file 类型旅程禁止绝对路径或协议前缀: ${journey.url}`);
    }
  } else if (entryType === "http") {
    if (!/^http:\/\/(127\.0\.0\.1|localhost):(\d+|\{PORT\})(\/.*)?$/i.test(journey.url)) {
      errors.push(`http 类型旅程 url 必须绑定 127.0.0.1 或 localhost 且包含端口: ${journey.url}`);
    }
  }
  if (!isPlainObject(journey.viewport) || !Number.isInteger(journey.viewport.width) || !Number.isInteger(journey.viewport.height)) {
    errors.push("journey.viewport 必须包含整数 width 与 height");
  }
  if (!Array.isArray(journey.steps) || journey.steps.length === 0) {
    errors.push("journey.steps 必须是非空数组");
  } else {
    const allowedStepKeys = new Set([
      "action",
      "label",
      "description",
      "role",
      "name",
      "selector",
      "url",
      "value",
      "text",
      "deltaX",
      "deltaY",
      "files",
      "filenamePattern",
      "minBytes",
      "confirmDestructive",
      "optional",
      "capture",
      "fullPage",
      "waitAfterMs",
      "timeoutMs",
    ]);
    for (let i = 0; i < journey.steps.length; i += 1) {
      const step = journey.steps[i];
      const sp = `steps[${i}]`;
      if (!isPlainObject(step)) {
        errors.push(`${sp} 必须是对象`);
        continue;
      }
      for (const k of Object.keys(step)) {
        if (!allowedStepKeys.has(k)) {
          errors.push(`${sp} 包含 journey.frozen.schema.json 禁止的额外字段: ${k}`);
        }
      }
      if (!VALID_JOURNEY_ACTIONS.includes(step.action)) {
        errors.push(`${sp}.action 必须是 ${VALID_JOURNEY_ACTIONS.join("|")} 之一`);
      }
      if (typeof step.url === "string" && step.url.length > 0) {
        const isLocalHttp = /^http:\/\/(127\.0\.0\.1|localhost):(\d+|\{PORT\})(\/.*)?$/i.test(step.url);
        if (!isLocalHttp && (isAbsolutePathLike(step.url) || /^(?:file|http|https):/i.test(step.url.trim()))) {
          errors.push(`${sp}.url 禁止使用绝对路径或非本地协议: ${step.url}`);
        }
      }
      if (Array.isArray(step.files)) {
        for (let fIdx = 0; fIdx < step.files.length; fIdx += 1) {
          const fileRel = step.files[fIdx];
          if (typeof fileRel !== "string" || fileRel.trim().length === 0 || isAbsolutePathLike(fileRel) || /^(?:file|http|https):/i.test(fileRel.trim())) {
            errors.push(`${sp}.files[${fIdx}] 必须是非空相对路径`);
          }
        }
      }
      if (stepLooksDestructive(step) && step.confirmDestructive !== true) {
        errors.push(
          `${sp} 包含破坏性操作动词（如删除/清空/重置/提交/发送/覆盖/移除/销毁/注销），必须显式声明 confirmDestructive: true`,
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateReceipt(receipt) {
  const errors = [];
  if (!isPlainObject(receipt)) {
    return { valid: false, errors: ["receipt 必须是 JSON 对象"] };
  }

  const allowedKeys = new Set([
    "schemaVersion",
    "targetId",
    "scenarioId",
    "goalId",
    "stage",
    "gateMode",
    "inputsDigest",
    "fixtureDigest",
    "personaDigest",
    "webCaptureVersion",
    "blindwalkRunVersion",
    "blindwalkSkillSha256",
    "tier",
    "environment",
    "isolationLevel",
    "fsIsolation",
    "hostName",
    "modelProvider",
    "modelId",
    "dataEgressAcknowledged",
    "walkerLaunchArgsSummary",
    "walkerOutcome",
    "reviewMedia",
    "deterministicChecks",
    "blindwalkSummary",
    "gateOutcome",
    "reason",
    "recordedAt",
  ]);
  for (const key of Object.keys(receipt)) {
    if (!allowedKeys.has(key)) {
      errors.push(`receipt 包含未在 Schema 中声明的额外字段: ${key}`);
    }
  }

  if (receipt.schemaVersion !== "1.0") errors.push("schemaVersion 必须为 '1.0'");
  for (const key of ["targetId", "scenarioId", "goalId", "blindwalkRunVersion", "hostName", "modelProvider", "modelId"]) {
    if (!isNonEmptyString(receipt[key])) errors.push(`${key} 必须是非空字符串`);
  }
  if (!RECEIPT_STAGES.includes(receipt.stage)) {
    errors.push(`stage 必须是 ${RECEIPT_STAGES.join("|")}`);
  }
  if (!GATE_MODES.includes(receipt.gateMode)) {
    errors.push(`gateMode 必须是 ${GATE_MODES.join("|")}`);
  }
  if (typeof receipt.inputsDigest !== "string" || !SHA256_PREFIXED_RE.test(receipt.inputsDigest)) {
    errors.push("inputsDigest 必须匹配 sha256:<64位十六进制>");
  }
  if (receipt.fixtureDigest !== null && (typeof receipt.fixtureDigest !== "string" || !SHA256_PREFIXED_RE.test(receipt.fixtureDigest))) {
    errors.push("fixtureDigest 必须是 sha256:<64位十六进制> 或 null");
  }
  if (typeof receipt.personaDigest !== "string" || !SHA256_PREFIXED_RE.test(receipt.personaDigest)) {
    errors.push("personaDigest 必须匹配 sha256:<64位十六进制>");
  }
  if (receipt.webCaptureVersion !== null && !isNonEmptyString(receipt.webCaptureVersion)) {
    errors.push("webCaptureVersion 必须是非空字符串或 null");
  }
  if (
    receipt.blindwalkSkillSha256 !== undefined &&
    receipt.blindwalkSkillSha256 !== null &&
    (typeof receipt.blindwalkSkillSha256 !== "string" || !SHA256_RAW_RE.test(receipt.blindwalkSkillSha256))
  ) {
    errors.push("blindwalkSkillSha256 必须是 64 位十六进制 SHA-256 或 null");
  }
  if (![0, 1, 2].includes(receipt.tier)) {
    errors.push("tier 必须是 0、1 或 2");
  }

  // environment
  if (!isPlainObject(receipt.environment)) {
    errors.push("environment 必须是对象");
  } else {
    const env = receipt.environment;
    const envAllowed = new Set(["os", "nodeVersion", "browserName", "browserVersion", "cjkFontStatus"]);
    for (const k of Object.keys(env)) {
      if (!envAllowed.has(k)) errors.push(`environment 包含额外字段: ${k}`);
    }
    if (!isNonEmptyString(env.os)) errors.push("environment.os 必须是非空字符串");
    if (!isNonEmptyString(env.nodeVersion)) errors.push("environment.nodeVersion 必须是非空字符串");
    if (env.browserName !== null && !isNonEmptyString(env.browserName)) {
      errors.push("environment.browserName 必须是非空字符串或 null");
    }
    if (env.browserVersion !== null && !isNonEmptyString(env.browserVersion)) {
      errors.push("environment.browserVersion 必须是非空字符串或 null");
    }
    if (!["ok", "available", "missing", "not-applicable", "unknown"].includes(env.cjkFontStatus)) {
      errors.push("environment.cjkFontStatus 必须是 ok|available|missing|not-applicable|unknown");
    }
  }

  // isolation rules
  if (!ISOLATION_LEVELS.includes(receipt.isolationLevel)) {
    errors.push(`isolationLevel 必须是 ${ISOLATION_LEVELS.join("|")}`);
  }
  if (!FS_ISOLATIONS.includes(receipt.fsIsolation)) {
    errors.push(`fsIsolation 必须是 ${FS_ISOLATIONS.join("|")}`);
  }
  if (receipt.isolationLevel === "L-D" && receipt.fsIsolation !== "n/a") {
    errors.push("isolationLevel 为 L-D 时 fsIsolation 必须为 n/a");
  }
  if (receipt.isolationLevel !== "L-D" && receipt.fsIsolation === "n/a") {
    errors.push("fsIsolation 为 n/a 仅允许用于 L-D");
  }
  if ((receipt.isolationLevel === "L-A" || receipt.isolationLevel === "L-B") && receipt.fsIsolation !== "cwd-only") {
    errors.push("isolationLevel 为 L-A 或 L-B 时 fsIsolation 必须如实记为 cwd-only");
  }

  if (typeof receipt.dataEgressAcknowledged !== "boolean") {
    errors.push("dataEgressAcknowledged 必须是布尔值");
  }
  if (!Array.isArray(receipt.walkerLaunchArgsSummary) || !receipt.walkerLaunchArgsSummary.every((s) => typeof s === "string")) {
    errors.push("walkerLaunchArgsSummary 必须是字符串数组");
  }
  if (!Array.isArray(receipt.walkerOutcome)) {
    errors.push("walkerOutcome 必须是数组");
  } else {
    for (let i = 0; i < receipt.walkerOutcome.length; i += 1) {
      const item = receipt.walkerOutcome[i];
      if (!isPlainObject(item)) {
        errors.push(`walkerOutcome[${i}] 必须是对象`);
        continue;
      }
      if (!Number.isInteger(item.hop) || item.hop < 1) {
        errors.push(`walkerOutcome[${i}].hop 必须是 >= 1 的整数`);
      }
      if (!WALKER_OUTCOMES.includes(item.outcome)) {
        errors.push(`walkerOutcome[${i}].outcome 非法: ${item.outcome}`);
      }
    }
  }
  if (receipt.reviewMedia !== "frames+metrics") {
    errors.push('reviewMedia 必须固定为 "frames+metrics"');
  }

  // deterministicChecks
  if (!isPlainObject(receipt.deterministicChecks)) {
    errors.push("deterministicChecks 必须是对象");
  } else {
    const dc = receipt.deterministicChecks;
    if (typeof dc.passed !== "boolean") errors.push("deterministicChecks.passed 必须是布尔值");
    if (!["OK", "NOT_RUN", "ENV_BLOCKED", "JOURNEY_DRIFT", "FAILED"].includes(dc.captureStatus)) {
      errors.push("deterministicChecks.captureStatus 非法");
    }
    for (const numKey of ["framesCount", "consoleErrorsCount", "pageErrorsCount", "skeletonResidualCount"]) {
      if (!Number.isInteger(dc[numKey]) || dc[numKey] < 0) {
        errors.push(`deterministicChecks.${numKey} 必须是非负整数`);
      }
    }
    if (typeof dc.protoMetaUiHazardDetected !== "boolean") {
      errors.push("deterministicChecks.protoMetaUiHazardDetected 必须是布尔值");
    }
  }

  // blindwalkSummary
  if (!isPlainObject(receipt.blindwalkSummary)) {
    errors.push("blindwalkSummary 必须是对象");
  } else {
    const bs = receipt.blindwalkSummary;
    for (const numKey of ["totalHops", "completedHops", "p0Count", "p1Count", "p2Count"]) {
      if (!Number.isInteger(bs[numKey]) || bs[numKey] < 0) {
        errors.push(`blindwalkSummary.${numKey} 必须是非负整数`);
      }
    }
    if (!Array.isArray(bs.findings)) {
      errors.push("blindwalkSummary.findings 必须是数组");
    } else {
      for (let i = 0; i < bs.findings.length; i += 1) {
        const f = bs.findings[i];
        if (!isPlainObject(f)) {
          errors.push(`blindwalkSummary.findings[${i}] 必须是对象`);
          continue;
        }
        if (!isNonEmptyString(f.id)) errors.push(`findings[${i}].id 必填`);
        if (!Number.isInteger(f.hop) || f.hop < 1) errors.push(`findings[${i}].hop 必须是正整数`);
        if (!["P0", "P1", "P2"].includes(f.severity)) errors.push(`findings[${i}].severity 必须是 P0|P1|P2`);
        if (!isNonEmptyString(f.category)) errors.push(`findings[${i}].category 必填`);
        if (!isNonEmptyString(f.symptom)) errors.push(`findings[${i}].symptom 必填`);
        if (!isNonEmptyString(f.evidence)) errors.push(`findings[${i}].evidence 必填`);
      }
    }
  }

  if (!GATE_OUTCOMES.includes(receipt.gateOutcome)) {
    errors.push(`gateOutcome 必须是 ${GATE_OUTCOMES.join("|")}`);
  }
  if (receipt.recordedAt !== undefined && (typeof receipt.recordedAt !== "string" || !ISO_DATETIME_RE.test(receipt.recordedAt))) {
    errors.push("recordedAt 必须是合法 ISO-8601 date-time 字符串");
  }

  return { valid: errors.length === 0, errors };
}

export function validateDispositions(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { valid: false, errors: ["p0-dispositions.json 必须是 JSON 对象"] };
  }
  const allowedKeys = new Set(["schemaVersion", "receiptSha256", "dispositions", "skip"]);
  for (const key of Object.keys(doc)) {
    if (!allowedKeys.has(key)) errors.push(`p0-dispositions.json 包含额外字段: ${key}`);
  }
  if (doc.schemaVersion !== "1.0") errors.push("schemaVersion 必须为 '1.0'");
  if (typeof doc.receiptSha256 !== "string" || !SHA256_RAW_RE.test(doc.receiptSha256)) {
    errors.push("receiptSha256 必须是 64 位十六进制 SHA-256");
  }
  if (!Array.isArray(doc.dispositions)) {
    errors.push("dispositions 必须是数组");
  } else {
    const allowedItemKeys = new Set(["findingId", "status", "reason", "approver", "approverIsAuthor", "at"]);
    for (let i = 0; i < doc.dispositions.length; i += 1) {
      const item = doc.dispositions[i];
      if (!isPlainObject(item)) {
        errors.push(`dispositions[${i}] 必须是对象`);
        continue;
      }
      for (const k of Object.keys(item)) {
        if (!allowedItemKeys.has(k)) errors.push(`dispositions[${i}] 包含额外字段: ${k}`);
      }
      if (!isNonEmptyString(item.findingId)) errors.push(`dispositions[${i}].findingId 必填`);
      if (!DISPOSITION_STATUSES.includes(item.status)) {
        errors.push(`dispositions[${i}].status 必须是 ${DISPOSITION_STATUSES.join("|")}`);
      }
      if (!isNonEmptyString(item.reason)) errors.push(`dispositions[${i}].reason 必填`);
      if (!isNonEmptyString(item.approver)) errors.push(`dispositions[${i}].approver 必填`);
      if (typeof item.approverIsAuthor !== "boolean") errors.push(`dispositions[${i}].approverIsAuthor 必须是布尔值`);
      if (typeof item.at !== "string" || !ISO_DATETIME_RE.test(item.at)) {
        errors.push(`dispositions[${i}].at 必须是合法 ISO-8601 date-time`);
      }
    }
  }
  if (doc.skip !== undefined && doc.skip !== null) {
    if (!isPlainObject(doc.skip)) {
      errors.push("skip 必须是对象或 null");
    } else {
      const allowedSkipKeys = new Set(["reason", "approver", "approverIsAuthor", "at"]);
      for (const k of Object.keys(doc.skip)) {
        if (!allowedSkipKeys.has(k)) errors.push(`skip 包含额外字段: ${k}`);
      }
      if (!isNonEmptyString(doc.skip.reason)) errors.push("skip.reason 必填");
      if (!isNonEmptyString(doc.skip.approver)) errors.push("skip.approver 必填");
      if (typeof doc.skip.approverIsAuthor !== "boolean") errors.push("skip.approverIsAuthor 必须是布尔值");
      if (typeof doc.skip.at !== "string" || !ISO_DATETIME_RE.test(doc.skip.at)) {
        errors.push("skip.at 必须是合法 ISO-8601 date-time");
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
