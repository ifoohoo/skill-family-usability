import { canonicalJson, sha256Hex, sha256Prefixed } from "./digest.mjs";
import { DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY } from "./critique-constants.mjs";

const DEFAULT_CAPACITY_STATES = ["max", "rich", "conflict"];
const lower = (value) => String(value ?? "").trim().toLowerCase();

function normalizeViewportTier(frame) {
  const raw = frame.viewportTier ?? frame.viewport?.tier ?? frame.viewportClass ?? frame.deviceTier;
  if (typeof raw === "string" && raw.trim()) return lower(raw);
  const width = Number(frame.viewport?.width ?? frame.width ?? frame.viewportWidth);
  if (Number.isFinite(width)) {
    if (width <= 768) return "narrow";
    if (width <= 1024) return "tablet";
  }
  return "desktop";
}

function normalizeTheme(frame) {
  return lower(frame.theme ?? frame.colorScheme ?? frame.colorMode ?? frame.mode ?? "light") || "light";
}

function isNarrowFrame(frame) {
  return (
    frame.viewportTier === "narrow" ||
    frame.viewportTier === "mobile" ||
    /narrow|mobile|xs|sm/.test(frame.viewportTier) ||
    (Number.isFinite(frame.viewportWidth) && frame.viewportWidth <= 768)
  );
}

const isDarkFrame = (frame) => /dark|dim|night/.test(frame.theme);
const isZeroState = (frame) => /zero|empty|blank|0state/.test(lower(frame.state));
const isCoreFrame = (frame) => {
  const raw = frame.isCorePage ?? frame.corePage ?? frame.isCoreMainPage ?? frame.coreMainPage ?? frame.core;
  return raw === true || raw === "main" || raw === "core" || raw === "true";
};
const getCoreKey = (frame) =>
  String(frame.pageId ?? frame.corePageId ?? frame.routeId ?? frame.page ?? frame.pageKey ?? "core");

function addCoverageKey(keys, zone, state) {
  if (typeof zone !== "string") return;
  const z = lower(zone);
  if (!z) return;
  if (state !== undefined && state !== null) {
    const s = lower(state);
    if (s) keys.add(`${z}:${s}`);
    return;
  }
  keys.add(z);
}

function extractFrameCoverage(frame) {
  const keys = new Set();
  const sources = [
    frame.capacityCoverage, frame.coverage, frame.coverageKeys, frame.tags,
    frame.capacities, frame.capacityStates, frame.regionStates, frame.zoneStates,
    frame.regions, frame.capacity,
  ];
  for (const source of sources) {
    if (source === undefined || source === null) continue;
    if (typeof source === "string") {
      addCoverageKey(keys, source);
    } else if (Array.isArray(source)) {
      for (const item of source) {
        if (typeof item === "string") addCoverageKey(keys, item);
        else if (item && typeof item === "object") {
          if (typeof item.key === "string") addCoverageKey(keys, item.key);
          else addCoverageKey(keys, item.zone ?? item.region ?? item.area ?? item.name, item.state ?? item.capacity ?? item.level ?? item.value);
        }
      }
    } else if (typeof source === "object") {
      for (const [zone, value] of Object.entries(source)) {
        if (Array.isArray(value)) for (const state of value) addCoverageKey(keys, zone, state);
        else if (typeof value === "string") addCoverageKey(keys, zone, value);
        else if (value === true) addCoverageKey(keys, zone);
        else if (value && typeof value === "object") addCoverageKey(keys, zone, value.state ?? value.level ?? value.value);
      }
    }
  }
  const zoneState = frame.capacityState ?? frame.capacityLevel ?? (typeof frame.capacity === "string" ? frame.capacity : undefined);
  if (frame.zone !== undefined) addCoverageKey(keys, frame.zone, zoneState);
  return keys;
}

function contractCoverageKeys(capacityContract) {
  const keys = new Set();
  if (!capacityContract) return keys;
  const addZone = (zone, states) => {
    if (typeof zone !== "string") return;
    const value = lower(zone);
    if (!value) return;
    if (value.includes(":")) keys.add(value);
    else for (const state of states) addCoverageKey(keys, value, state);
  };
  if (Array.isArray(capacityContract)) {
    for (const item of capacityContract) {
      if (typeof item === "string") addZone(item, DEFAULT_CAPACITY_STATES);
      else if (item && typeof item === "object") addZone(item.zone ?? item.region ?? item.id ?? item.name, Array.isArray(item.states) ? item.states : DEFAULT_CAPACITY_STATES);
    }
    return keys;
  }
  if (typeof capacityContract !== "object") return keys;
  const explicitKeys = capacityContract.coverageKeys ?? capacityContract.keys;
  if (Array.isArray(explicitKeys)) for (const key of explicitKeys) addCoverageKey(keys, key);
  const states = Array.isArray(capacityContract.states)
    ? capacityContract.states
    : Array.isArray(capacityContract.capacityStates)
      ? capacityContract.capacityStates
      : Array.isArray(capacityContract.requiredStates)
        ? capacityContract.requiredStates
        : DEFAULT_CAPACITY_STATES;
  const rawRegions = capacityContract.regions ?? capacityContract.zones ?? capacityContract.areas ?? capacityContract.requiredRegions ?? capacityContract.regionNames;
  if (Array.isArray(rawRegions)) {
    for (const item of rawRegions) {
      if (typeof item === "string") addZone(item, states);
      else if (item && typeof item === "object") addZone(item.zone ?? item.region ?? item.id ?? item.name, Array.isArray(item.states) ? item.states : states);
    }
  } else if (rawRegions && typeof rawRegions === "object") {
    for (const [zone, value] of Object.entries(rawRegions)) addZone(zone, Array.isArray(value) ? value : states);
  }
  return keys;
}

function normalizeFrame(frame) {
  const frameId = String(frame.frameId ?? frame.id ?? frame.file ?? frame.filename ?? "");
  const file = String(frame.file ?? frame.filename ?? frame.frameId ?? frame.id ?? "");
  const frameHash = String(frame.frameHash ?? frame.hash ?? frame.sha256 ?? "");
  const viewportWidth = Number(frame.viewport?.width ?? frame.width ?? frame.viewportWidth);
  const entropyValue = Number(frame.entropy ?? frame.complexity ?? frame.density ?? frame.coverageScore ?? 0);
  return {
    raw: frame,
    frameId,
    file,
    frameHash,
    viewportTier: normalizeViewportTier(frame),
    viewportWidth,
    theme: normalizeTheme(frame),
    state: String(frame.state ?? frame.uiState ?? frame.stateTag ?? frame.lifecycle ?? "normal"),
    isCorePage: isCoreFrame(frame),
    coreKey: getCoreKey(frame),
    entropy: Number.isFinite(entropyValue) ? entropyValue : 0,
    coverage: extractFrameCoverage(frame),
    exemptionId: frame.exemptionId ?? frame.exemptionKey ?? null,
    sourcePath: frame.framePath ?? frame.path ?? frame.filePath ?? null,
  };
}

function baselineLookup(baselineHashes) {
  const map = new Map();
  const extractHash = (value) => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") return value.frameHash ?? value.hash ?? value.sha256 ?? null;
    return null;
  };
  const entries = baselineHashes instanceof Map
    ? [...baselineHashes.entries()]
    : Array.isArray(baselineHashes)
      ? baselineHashes.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const hash = extractHash(item);
          if (hash === null) return [];
          return [item.frameId, item.id, item.file, item.filename]
            .filter((key) => typeof key === "string" && key)
            .map((key) => [key, String(hash)]);
        })
      : baselineHashes && typeof baselineHashes === "object"
        ? Object.entries(baselineHashes).map(([key, value]) => [key, extractHash(value)])
        : [];
  for (const [key, value] of entries) {
    if (value !== null && value !== undefined) map.set(String(key), String(value));
  }
  return map;
}

function resolveExemptionCandidates(exemption, frames) {
  const refs = [];
  const pushRef = (value) => {
    if (typeof value === "string" && value) refs.push(value);
    else if (value && typeof value === "object") pushRef(value.frameId ?? value.file ?? value.id);
  };
  for (const value of [exemption.frameId, exemption.frame, exemption.file, exemption.frameFile]) pushRef(value);
  if (Array.isArray(exemption.frameIds)) for (const ref of exemption.frameIds) pushRef(ref);
  if (refs.length > 0) {
    return frames.filter((frame) =>
      refs.includes(frame.frameId) || refs.includes(frame.file) ||
      refs.includes(String(frame.raw.id ?? "")) || refs.includes(String(frame.raw.filename ?? "")),
    );
  }
  if (typeof exemption.frameHash === "string" && exemption.frameHash) {
    return frames.filter((frame) => frame.frameHash === exemption.frameHash);
  }
  return frames.filter((frame) => frame.exemptionId === (exemption.exemptionId ?? exemption.id));
}

function pickRepresentative(candidates) {
  return [...candidates].sort((a, b) =>
    b.entropy !== a.entropy ? b.entropy - a.entropy : a.frameId.localeCompare(b.frameId) || a.frameHash.localeCompare(b.frameHash),
  )[0] ?? null;
}

function resolveNearThreshold(item, frames) {
  if (typeof item === "string") return frames.find((candidate) => candidate.frameId === item || candidate.file === item) ?? null;
  if (!item || typeof item !== "object") return null;
  const ratio = item.distanceRatio ?? item.ratioToThreshold ?? item.thresholdDistance ?? item.distanceToThreshold ?? item.ratio ?? item.distance;
  if (typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0.2 + 1e-9) return null;
  const ref = item.frameId ?? item.id ?? item.file ?? item.filename;
  let frame = typeof ref === "string" && ref
    ? frames.find((candidate) => candidate.frameId === ref || candidate.file === ref) ?? null
    : null;
  if (!frame && typeof item.frameHash === "string") {
    frame = frames.find((candidate) => candidate.frameHash === item.frameHash) ?? null;
  }
  return frame;
}

function findPrevRecord(prevReceipt, frame) {
  if (!prevReceipt || typeof prevReceipt !== "object") return null;
  for (const key of ["executedFrames", "carriedOverFrames"]) {
    const records = prevReceipt[key];
    if (!Array.isArray(records)) continue;
    for (const record of records) {
      if (!record || typeof record !== "object") continue;
      if (record.frameId === frame.frameId || record.file === frame.file || record.file === frame.frameId) return record;
    }
  }
  return null;
}

function isValidPrevRecord(record) {
  return Boolean(
    record && typeof record === "object" &&
    typeof record.frameId === "string" && record.frameId.length > 0 &&
    typeof record.frameHash === "string" && record.frameHash.length > 0 &&
    typeof record.firstEyeFocus === "string" && record.firstEyeFocus.trim().length > 0 &&
    Array.isArray(record.confirmedFindings) && Array.isArray(record.pendingTriage) &&
    Array.isArray(record.p2Findings) && Array.isArray(record.tasteNotes) &&
    Array.isArray(record.confirmationPasses),
  );
}

function hasUnresolvedForFrame(prevReceipt, record, frame) {
  if (record.confirmedFindings.length > 0 || record.pendingTriage.length > 0) return true;
  const topConfirmed = Array.isArray(prevReceipt?.confirmedFindings) ? prevReceipt.confirmedFindings : [];
  const topPending = Array.isArray(prevReceipt?.pendingTriage) ? prevReceipt.pendingTriage : [];
  const matches = (finding) =>
    finding && (finding.frameId === frame.frameId || finding.frameHash === frame.frameHash || finding.frameId === record.frameId);
  return topConfirmed.some(matches) || topPending.some(matches);
}

function pickMethodIdentity(identity) {
  return {
    packageName: identity?.packageName ?? null,
    exactVersion: identity?.exactVersion ?? null,
    skillId: identity?.skillId ?? null,
    skillSha256: identity?.skillSha256 ?? null,
    promptTemplateSha256: identity?.promptTemplateSha256 ?? null,
  };
}

function buildRecordFromPrev(record, frame, layers) {
  return {
    frameId: record.frameId,
    file: record.file ?? frame.file,
    frameHash: record.frameHash,
    firstEyeFocus: record.firstEyeFocus,
    confirmedFindings: record.confirmedFindings,
    pendingTriage: record.pendingTriage,
    p2Findings: record.p2Findings,
    tasteNotes: record.tasteNotes,
    confirmationPasses: record.confirmationPasses,
    callCount: Number.isInteger(record.callCount) && record.callCount > 0 ? record.callCount : 1,
    latencyMs: Number.isFinite(Number(record.latencyMs)) ? Number(record.latencyMs) : 0,
    carriedOver: true,
    layers: [...layers],
  };
}

export function selectCritiqueFrames(input = {}) {
  const framesInput = Array.isArray(input.frames) ? input.frames : [];
  const policy = input.selectionPolicy ?? DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY;
  const selectionPolicyDigest = sha256Prefixed(canonicalJson(policy));
  const frames = framesInput.map(normalizeFrame)
    .filter((frame) => frame.frameId && frame.file && frame.frameHash)
    .sort((a, b) => a.frameId.localeCompare(b.frameId) || a.file.localeCompare(b.file) || a.frameHash.localeCompare(b.frameHash));

  const selected = new Map();
  const addSelection = (frame, layer) => {
    const existing = selected.get(frame.frameId);
    if (existing) {
      if (!existing.layers.includes(layer)) existing.layers.push(layer);
      return;
    }
    selected.set(frame.frameId, { frame, layers: [layer] });
  };

  const baseline = baselineLookup(input.baselineHashes);
  for (const frame of frames) {
    let previousHash;
    for (const key of [frame.file, frame.frameId, frame.raw.id, frame.raw.filename]) {
      if (typeof key === "string" && baseline.has(key)) { previousHash = baseline.get(key); break; }
    }
    if (previousHash === undefined || previousHash !== frame.frameHash) addSelection(frame, "delta");
  }

  const contractKeys = contractCoverageKeys(input.capacityContract);
  const coreKeys = new Set(frames.filter((frame) => frame.isCorePage).map((frame) => frame.coreKey));
  const zeroAvailable = frames.some((frame) => isZeroState(frame));
  const narrowAvailableCount = frames.filter((frame) => isNarrowFrame(frame)).length;
  const narrowPolicy = Number(policy?.narrowMinFrames ?? 2) > 0 ? Number(policy.narrowMinFrames ?? 2) : 2;
  const narrowTarget = Math.min(narrowPolicy, narrowAvailableCount);
  const darkAvailable = frames.some((frame) => isDarkFrame(frame));

  const computeState = () => {
    const coveredCoverage = new Set();
    const coveredCore = new Set();
    let zeroCovered = false;
    let narrowCount = 0;
    let darkCount = 0;
    for (const entry of selected.values()) {
      for (const key of entry.frame.coverage) coveredCoverage.add(key);
      if (entry.frame.isCorePage) coveredCore.add(entry.frame.coreKey);
      if (isZeroState(entry.frame)) zeroCovered = true;
      if (isNarrowFrame(entry.frame)) narrowCount += 1;
      if (isDarkFrame(entry.frame)) darkCount += 1;
    }
    return { coveredCoverage, coveredCore, zeroCovered, narrowCount, darkCount };
  };

  const computeGain = (frame, state) => {
    let gain = 0;
    for (const key of contractKeys) if (!state.coveredCoverage.has(key) && frame.coverage.has(key)) gain += 1;
    if (coreKeys.has(frame.coreKey) && !state.coveredCore.has(frame.coreKey)) gain += 1;
    if (zeroAvailable && !state.zeroCovered && isZeroState(frame)) gain += 1;
    if (state.narrowCount < narrowTarget && isNarrowFrame(frame)) gain += 1;
    if (darkAvailable && state.darkCount * 3 < selected.size && isDarkFrame(frame)) gain += 1;
    return gain;
  };

  while (true) {
    const state = computeState();
    const candidates = frames.filter((frame) => !selected.has(frame.frameId));
    let bestFrame = null;
    let bestGain = 0;
    for (const candidate of candidates) {
      const gain = computeGain(candidate, state);
      if (gain <= 0) continue;
      if (!bestFrame || gain > bestGain || (gain === bestGain && (candidate.entropy > bestFrame.entropy || (candidate.entropy === bestFrame.entropy && candidate.frameId < bestFrame.frameId)))) {
        bestFrame = candidate;
        bestGain = gain;
      }
    }
    if (!bestFrame) break;
    addSelection(bestFrame, "entropy");
  }

  const unusedExemptions = [];
  const exemptions = Array.isArray(input.exemptions) ? input.exemptions : [];
  const exemptionGroups = new Map();
  for (const rawExemption of exemptions) {
    if (!rawExemption || typeof rawExemption !== "object") continue;
    const exemptionId = String(rawExemption.exemptionId ?? rawExemption.id ?? rawExemption.key ?? `exemption-${exemptionGroups.size}`);
    const candidates = resolveExemptionCandidates(rawExemption, frames);
    const viewportTier = String(rawExemption.viewportTier ?? candidates[0]?.viewportTier ?? "default");
    const groupKey = `${exemptionId}::${viewportTier}`;
    if (!exemptionGroups.has(groupKey)) exemptionGroups.set(groupKey, []);
    exemptionGroups.get(groupKey).push({ raw: rawExemption, exemptionId, viewportTier, candidates });
  }
  for (const groupKey of [...exemptionGroups.keys()].sort()) {
    const entries = exemptionGroups.get(groupKey);
    entries.sort((a, b) => canonicalJson(a.raw).localeCompare(canonicalJson(b.raw)));
    const representativeIndex = entries.findIndex((entry) => entry.candidates.length > 0);
    if (representativeIndex < 0) {
      for (const entry of entries) {
        unusedExemptions.push({
          exemptionId: entry.exemptionId,
          viewportTier: entry.viewportTier,
          frameId: entry.raw.frameId ?? entry.raw.file ?? null,
          reason: "frame_not_found",
        });
      }
      continue;
    }
    const representative = entries[representativeIndex];
    const frame = pickRepresentative(representative.candidates);
    if (frame) addSelection(frame, "exemption");
    entries.forEach((entry, index) => {
      if (index === representativeIndex) return;
      unusedExemptions.push({
        exemptionId: entry.exemptionId,
        viewportTier: entry.viewportTier,
        frameId: entry.raw.frameId ?? entry.raw.file ?? null,
        reason: "exemption_group_limited_to_one",
      });
    });
  }

  for (const item of Array.isArray(input.nearThresholdFrames) ? input.nearThresholdFrames : []) {
    let frame = resolveNearThreshold(item, frames);
    if (!frame && item && typeof item === "object" && (item.frameId ?? item.id) && (item.frameHash ?? item.hash)) {
      frame = normalizeFrame(item);
      if (frame.frameId && frame.file && frame.frameHash) frames.push(frame);
    }
    if (frame) addSelection(frame, "near-threshold");
  }

  const digests = input.digests ?? {};
  const seedMaterial = String(digests.uiSourceDigest ?? "") + String(digests.fixtureDigest ?? "") +
    String(digests.capacityContractDigest ?? "") + String(digests.probeRulesetDigest ?? "");
  const canarySeed = sha256Hex(seedMaterial);
  const canaryCount = Math.max(1, Number(policy?.canaryFrames ?? 1) || 1);
  const canaryPool = frames.filter((frame) => !selected.has(frame.frameId))
    .sort((a, b) => sha256Hex(`${canarySeed}:${a.frameHash}:${a.frameId}`)
      .localeCompare(sha256Hex(`${canarySeed}:${b.frameHash}:${b.frameId}`)) || a.frameId.localeCompare(b.frameId));
  const canaryCandidates = canaryPool.length > 0 ? canaryPool : [...frames].sort((a, b) => a.frameId.localeCompare(b.frameId));
  const selectedCanaries = [];
  for (let i = 0; i < Math.min(canaryCount, canaryCandidates.length); i += 1) {
    addSelection(canaryCandidates[i], "canary");
    selectedCanaries.push(canaryCandidates[i].frameId);
  }

  while (darkAvailable) {
    let darkCount = 0;
    for (const entry of selected.values()) if (isDarkFrame(entry.frame)) darkCount += 1;
    if (darkCount * 3 >= selected.size) break;
    const nextDark = frames
      .filter((frame) => !selected.has(frame.frameId) && isDarkFrame(frame))
      .sort((a, b) => b.entropy - a.entropy || a.frameId.localeCompare(b.frameId))[0];
    if (!nextDark) break;
    addSelection(nextDark, "entropy");
  }

  const selectedList = [...selected.values()].sort((a, b) =>
    a.frame.frameId.localeCompare(b.frame.frameId) || a.frame.file.localeCompare(b.frame.file));
  const manifest = selectedList.map((entry) => ({
    frameId: entry.frame.frameId,
    file: entry.frame.file,
    frameHash: entry.frame.frameHash,
    viewportTier: entry.frame.viewportTier,
    theme: entry.frame.theme,
    state: entry.frame.state,
    isCorePage: entry.frame.isCorePage,
    entropy: entry.frame.entropy,
    layers: [...entry.layers].sort(),
  }));
  const selectedFramesManifestDigest = sha256Prefixed(canonicalJson(manifest));

  const prevReceipt = input.prevReceipt;
  const samePolicy = Boolean(prevReceipt && prevReceipt.selectionPolicyDigest === selectionPolicyDigest);
  const sameIdentity = Boolean(
    prevReceipt && input.methodIdentity && prevReceipt.methodIdentity &&
    canonicalJson(pickMethodIdentity(prevReceipt.methodIdentity)) === canonicalJson(pickMethodIdentity(input.methodIdentity)) &&
    input.reviewerHostAndModel && prevReceipt.reviewerHostAndModel &&
    canonicalJson(prevReceipt.reviewerHostAndModel) === canonicalJson(input.reviewerHostAndModel),
  );

  const toExecute = [];
  const carriedOver = [];
  for (const entry of selectedList) {
    const frame = entry.frame;
    const previousRecord = findPrevRecord(prevReceipt, frame);
    const cleanCarry = samePolicy && sameIdentity && isValidPrevRecord(previousRecord) &&
      previousRecord.frameHash === frame.frameHash && !hasUnresolvedForFrame(prevReceipt, previousRecord, frame);
    if (cleanCarry) {
      carriedOver.push(buildRecordFromPrev(previousRecord, frame, entry.layers));
      continue;
    }
    toExecute.push({
      frameId: frame.frameId,
      file: frame.file,
      frameHash: frame.frameHash,
      viewportTier: frame.viewportTier,
      theme: frame.theme,
      state: frame.state,
      isCorePage: frame.isCorePage,
      entropy: frame.entropy,
      layers: [...entry.layers].sort(),
      ...(frame.sourcePath ? { sourcePath: frame.sourcePath } : {}),
    });
  }

  return {
    selectionPolicyDigest,
    selectedFramesManifestDigest,
    selectedFrames: manifest,
    toExecute,
    carriedOver,
    unusedExemptions,
    canarySeed,
    canaryFrameId: selectedCanaries[0] ?? null,
  };
}
