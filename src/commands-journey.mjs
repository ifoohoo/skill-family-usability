import { mkdirSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "./constants.mjs";
import { computeJourneyDigest } from "./digest.mjs";
import { isPathContainedWithin, validateFrozenJourney } from "./validation.mjs";
import {
  resolveFrozenJourneyPath,
  resolveProjectTargetSelection,
  writeJsonFile,
} from "./commands-shared.mjs";

export function draftJourney({
  projectRoot,
  targetId,
  scenarioId,
  goalId,
  steps,
  url,
  entry,
  viewport,
  hideSelectors,
  waitAfterLoadMs,
  waitForGoneSelector,
  draftedByModel = "manual",
  previewConfirmed = false,
}) {
  const absProjectRoot = path.resolve(projectRoot || ".");
  if (!previewConfirmed) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "冻结前必须经过预演截图与中文步骤确认（请携带 --confirm-preview / previewConfirmed: true）",
    };
  }

  const selection = resolveProjectTargetSelection(absProjectRoot, { targetId, scenarioId, goalId });
  if (!selection.ok) return selection;

  const { target, scenario, goal } = selection;
  const resolvedUrl =
    url !== undefined
      ? url
      : target.entryType === "file"
        ? entry !== undefined
          ? entry
          : scenario.entry
        : scenario.start?.readyUrl;

  const journeyCore = {
    schemaVersion: "1.0",
    targetId: target.id,
    scenarioId: scenario.id,
    goalId: goal.id,
    draftedByModel,
    entryType: target.entryType,
    url: resolvedUrl,
    viewport: viewport || { width: 1280, height: 800, deviceScaleFactor: 1 },
    ...(Array.isArray(hideSelectors) && hideSelectors.length > 0 ? { hideSelectors } : {}),
    ...(Number.isInteger(waitAfterLoadMs) ? { waitAfterLoadMs } : {}),
    ...(waitForGoneSelector ? { waitForGoneSelector } : {}),
    steps,
  };

  const validation = validateFrozenJourney(journeyCore, target.entryType);
  if (!validation.valid) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: `草拟旅程校验失败: ${validation.errors.join("; ")}`,
      errors: validation.errors,
    };
  }

  const journeyDigest = computeJourneyDigest(journeyCore);
  const frozenDocument = {
    schemaVersion: journeyCore.schemaVersion,
    targetId: journeyCore.targetId,
    scenarioId: journeyCore.scenarioId,
    goalId: journeyCore.goalId,
    journeyDigest,
    draftedByModel: journeyCore.draftedByModel,
    entryType: journeyCore.entryType,
    url: journeyCore.url,
    viewport: journeyCore.viewport,
    ...(journeyCore.hideSelectors ? { hideSelectors: journeyCore.hideSelectors } : {}),
    ...(journeyCore.waitAfterLoadMs !== undefined ? { waitAfterLoadMs: journeyCore.waitAfterLoadMs } : {}),
    ...(journeyCore.waitForGoneSelector ? { waitForGoneSelector: journeyCore.waitForGoneSelector } : {}),
    steps: journeyCore.steps,
  };

  const journeysRoot = path.join(absProjectRoot, ".web-usability", "journeys");
  const targetPath = resolveFrozenJourneyPath(absProjectRoot, target.id, scenario.id, goal.id);
  mkdirSync(path.dirname(targetPath), { recursive: true });
  if (!isPathContainedWithin(journeysRoot, path.dirname(targetPath))) {
    return {
      ok: false,
      exitCode: EXIT_CODES.CONFIG_ERROR,
      message: "冻结旅程落盘路径越出 .web-usability/journeys 边界，拒绝写入",
    };
  }

  writeJsonFile(targetPath, frozenDocument);
  return {
    ok: true,
    exitCode: EXIT_CODES.OK,
    journeyPath: targetPath,
    journeyDigest,
    journey: frozenDocument,
  };
}
