import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ASSETS_DIR, PACKAGE_ROOT, SCHEMAS_DIR, getPackageVersion } from "./constants.mjs";
import { hashFileHex, sha256Hex } from "./digest.mjs";

export const VISUAL_CRITIQUE_PROMPT_PATH = path.join(ASSETS_DIR, "visual-critique-prompt-template.md");
export const VISUAL_CRITIQUE_RECEIPT_SCHEMA_PATH = path.join(
  SCHEMAS_DIR,
  "visual-critique-receipt.schema.json",
);
export const VISUAL_CRITIQUE_SCHEMA_VERSION = "1.0";
export const VISUAL_CRITIQUE_KIND = "skill-family-usability.visual-critique-receipt";
export const VISUAL_CRITIQUE_SKILL_ID = "skill-family-usability-visual-critique";
export const VISUAL_CRITIQUE_PACKAGE_NAME = "@ifoohoo/skill-family-usability";
export const VISUAL_CRITIQUE_PROMPT_SOFT_MAX_CHARS = 1000;
export const VISUAL_CRITIQUE_PROMPT_HARD_MAX_CHARS = 1800;
export const VISUAL_CRITIQUE_RECEIPT_FILENAME = "visual-critique.receipt.json";

export const VISUAL_CRITIQUE_SEVERITIES = Object.freeze(["P0", "P1", "P2"]);
export const VISUAL_CRITIQUE_ZONES = Object.freeze([
  "top",
  "left",
  "center",
  "right",
  "bottom",
  "overlay",
]);

export const VISUAL_CRITIQUE_EXIT_CODES = Object.freeze({
  OK: 0,
  GATE_BLOCKED: 1,
  HOST_ISOLATION_UNSUPPORTED: 2,
  CONFIG_ERROR: 2,
  ENV_NOT_RUN: 4,
  ENV_BLOCKED: 5,
});
export const CRITIQUE_EXIT_CODES = VISUAL_CRITIQUE_EXIT_CODES;

export const DEFAULT_CRITIQUE_CONCURRENCY = 6;
export const MIN_CRITIQUE_CONCURRENCY = 1;
export const MAX_CRITIQUE_CONCURRENCY = 16;

export const DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY = Object.freeze({
  policyVersion: "1.0",
  narrowMinFrames: 2,
  darkMinRatio: 1 / 3,
  nearThresholdRatio: 0.2,
  canaryFrames: 1,
  canaryCoverage: ["max", "rich", "conflict"],
});

export function loadVisualCritiquePromptTemplate(promptPath = VISUAL_CRITIQUE_PROMPT_PATH) {
  const text = readFileSync(promptPath, "utf8");
  if (text.trim().length === 0) {
    const err = new Error(`视觉挑刺提示词模板为空: ${promptPath}`);
    err.code = "PROMPT_TEMPLATE_EMPTY";
    throw err;
  }
  if (text.length > VISUAL_CRITIQUE_PROMPT_HARD_MAX_CHARS) {
    const err = new Error(
      `视觉挑刺提示词模板超出硬上限 ${VISUAL_CRITIQUE_PROMPT_HARD_MAX_CHARS} 字符，实际 ${text.length}`,
    );
    err.code = "PROMPT_TEMPLATE_TOO_LONG";
    err.exitCode = VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR;
    throw err;
  }
  return text;
}

export function resolveVisualCritiqueSkillPath(skillPath) {
  const candidates = [
    skillPath,
    process.env.CRITIQUE_SKILL_PATH,
    path.resolve(PACKAGE_ROOT, "../../skills", VISUAL_CRITIQUE_SKILL_ID, "SKILL.md"),
    path.resolve(PACKAGE_ROOT, "skills", VISUAL_CRITIQUE_SKILL_ID, "SKILL.md"),
  ].filter((candidate) => typeof candidate === "string" && candidate.length > 0);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const err = new Error(`找不到视觉挑刺技能文档 SKILL.md: ${VISUAL_CRITIQUE_SKILL_ID}`);
  err.code = "SKILL_MD_MISSING";
  err.exitCode = VISUAL_CRITIQUE_EXIT_CODES.CONFIG_ERROR;
  throw err;
}

export function buildVisualCritiqueMethodIdentity(options = {}) {
  const promptTemplate = loadVisualCritiquePromptTemplate(options.promptPath);
  const skillFile = resolveVisualCritiqueSkillPath(options.skillPath);
  return {
    packageName: VISUAL_CRITIQUE_PACKAGE_NAME,
    exactVersion: getPackageVersion(),
    skillId: VISUAL_CRITIQUE_SKILL_ID,
    skillSha256: hashFileHex(skillFile),
    promptTemplateSha256: sha256Hex(promptTemplate),
  };
}
