import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ID = "skill-family-usability";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(MODULE_DIR, "..");
export const SCHEMAS_DIR = path.join(PACKAGE_ROOT, "schemas");
export const ASSETS_DIR = path.join(PACKAGE_ROOT, "assets");

export const RECEIPT_SCHEMA_PATH = path.join(SCHEMAS_DIR, "receipt.schema.json");
export const DISPOSITIONS_SCHEMA_PATH = path.join(SCHEMAS_DIR, "p0-dispositions.schema.json");
export const PERSONA_TEMPLATE_PATH = path.join(ASSETS_DIR, "persona-template.md");
export const WALKER_PROMPT_TEMPLATE_PATH = path.join(ASSETS_DIR, "walker-prompt-template.md");
export const TRIAGE_RULES_PATH = path.join(ASSETS_DIR, "triage-rules.json");

export const SUPPORTED_STAGES = Object.freeze([
  "reverse_and_contract",
  "build_test_and_verify",
  "activate_or_publish",
]);

export const RECEIPT_STAGES = Object.freeze([
  ...SUPPORTED_STAGES,
  "adhoc",
]);

export const GATE_MODES = Object.freeze([
  "off",
  "advisory",
  "required-p0",
]);

export const VALID_JOURNEY_ACTIONS = Object.freeze([
  "goto",
  "click",
  "fill",
  "type",
  "scroll",
  "waitForGoneSelector",
  "setFileInput",
  "expectDownload",
  "capture",
]);

export const GATE_OUTCOMES = Object.freeze([
  "PASS",
  "BLOCKED_DETERMINISTIC",
  "BLOCKED_P0_UNRESOLVED",
  "ADVISORY_ONLY",
  "ENV_NOT_RUN",
  "ENV_BLOCKED",
]);

export const ISOLATION_LEVELS = Object.freeze([
  "L-A",
  "L-B",
  "L-C",
  "L-D",
]);

export const FS_ISOLATIONS = Object.freeze([
  "attachment-only",
  "read-restricted",
  "cwd-only",
  "n/a",
]);

export const WALKER_OUTCOMES = Object.freeze([
  "OK",
  "AUTH_REQUIRED",
  "APPROVAL_BLOCKED",
  "TIMEOUT",
  "INVALID_JSON",
]);

export const DISPOSITION_STATUSES = Object.freeze([
  "fixed-pending-rerun",
  "false-positive-waived",
]);

export const SEVERITY_TO_CATEGORY = Object.freeze({
  P0: "会卡死/误操作",
  P1: "会看懵/找半天",
  P2: "仅界面观感",
});

export const DESTRUCTIVE_VERB_PATTERN =
  /(删除|清空|重置|提交|发送|覆盖|移除|销毁|注销|\b(?:delete|clear|reset|submit|send|overwrite|remove|destroy|purge)\b)/i;

export const EXIT_CODES = Object.freeze({
  OK: 0,
  GATE_BLOCKED: 1,
  CONFIG_ERROR: 2,
  JOURNEY_MISSING: 3,
  ENV_NOT_RUN: 4,
  ENV_BLOCKED: 5,
  JOURNEY_DRIFT: 6,
});

export function getPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function loadTriageRules() {
  return JSON.parse(readFileSync(TRIAGE_RULES_PATH, "utf8"));
}

export function loadPersonaTemplate() {
  return readFileSync(PERSONA_TEMPLATE_PATH, "utf8");
}

export function loadWalkerPromptTemplate() {
  return readFileSync(WALKER_PROMPT_TEMPLATE_PATH, "utf8");
}
