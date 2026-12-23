// Entry module of @ifoohoo/skill-family-usability.
// Handwritten source material: the engineering kit never overwrites files under src/.

export {
  ASSETS_DIR,
  DESTRUCTIVE_VERB_PATTERN,
  DISPOSITION_STATUSES,
  DISPOSITIONS_SCHEMA_PATH,
  EXIT_CODES,
  FS_ISOLATIONS,
  GATE_MODES,
  GATE_OUTCOMES,
  getPackageVersion,
  ISOLATION_LEVELS,
  loadPersonaTemplate,
  loadTriageRules,
  loadWalkerPromptTemplate,
  PACKAGE_ROOT,
  PERSONA_TEMPLATE_PATH,
  PROJECT_ID,
  RECEIPT_SCHEMA_PATH,
  RECEIPT_STAGES,
  SCHEMAS_DIR,
  SEVERITY_TO_CATEGORY,
  SUPPORTED_STAGES,
  TRIAGE_RULES_PATH,
  VALID_JOURNEY_ACTIONS,
  WALKER_OUTCOMES,
  WALKER_PROMPT_TEMPLATE_PATH,
} from "./constants.mjs";

export {
  canonicalJson,
  computeDirectoryDigest,
  computeInputsDigest,
  computeJourneyDigest,
  hashFileHex,
  matchGlob,
  sha256Hex,
  sha256Prefixed,
} from "./digest.mjs";

export {
  isAbsolutePathLike,
  isPathContainedWithin,
  isSafeIdSegment,
  validateDispositions,
  validateFrozenJourney,
  validateReceipt,
  validateWebUsabilityConfig,
} from "./validation.mjs";

export {
  createMockWalkerAdapter,
  parseWalkerJsonOutput,
  resolveWalkerAdapter,
  VALID_AUTONOMOUS_ACTION_TYPES,
} from "./adapters.mjs";

export {
  assertPromptZeroLeakage,
  buildAntiCueingManifest,
  formatSlidingActionLedger,
  groundAndCapAutonomousFindings,
  renderAutonomousPersona,
  renderAutonomousWalkerPrompt,
} from "./autonomous-prompt.mjs";

export { invokeWebCapture, resolveWebCaptureInvocation } from "./capture.mjs";

export {
  computeStageDecision,
  disposeFinding,
  draftJourney,
  evaluateGate,
  isEligibleForRequiredP0Gate,
  resolveFrozenJourneyPath,
  runAutonomousBlindwalk,
  runBlindwalk,
  skipRun,
  spawnWebCaptureSessionClient,
} from "./commands.mjs";

export {
  CRITIQUE_EXIT_CODES,
  DEFAULT_CRITIQUE_CONCURRENCY,
  DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY,
  MAX_CRITIQUE_CONCURRENCY,
  MIN_CRITIQUE_CONCURRENCY,
  VISUAL_CRITIQUE_EXIT_CODES,
  VISUAL_CRITIQUE_KIND,
  VISUAL_CRITIQUE_PACKAGE_NAME,
  VISUAL_CRITIQUE_PROMPT_HARD_MAX_CHARS,
  VISUAL_CRITIQUE_PROMPT_PATH,
  VISUAL_CRITIQUE_PROMPT_SOFT_MAX_CHARS,
  VISUAL_CRITIQUE_RECEIPT_FILENAME,
  VISUAL_CRITIQUE_RECEIPT_SCHEMA_PATH,
  VISUAL_CRITIQUE_SCHEMA_VERSION,
  VISUAL_CRITIQUE_SEVERITIES,
  VISUAL_CRITIQUE_SKILL_ID,
  VISUAL_CRITIQUE_ZONES,
  buildVisualCritiqueMethodIdentity,
  loadVisualCritiquePromptTemplate,
  resolveVisualCritiqueSkillPath,
} from "./critique-constants.mjs";

export {
  CRITIQUE_HOST_CAPABILITY_MATRIX,
  CritiqueIsolationError,
  assertCritiqueAdapterIsolation,
  createCritiqueAdapter,
  createMockCritiqueAdapter,
  parseCritiqueJsonOutput,
  resolveCritiqueAdapter,
} from "./critique-adapters.mjs";

export { selectCritiqueFrames } from "./critique-selector.mjs";

export {
  evaluateCritiqueGate,
  normalizeCritiqueConcurrency,
  runCritiqueHarness,
  runCritiqueRun,
  runVisualCritique,
  runWithConcurrency,
  writeImmutableCritiqueReceipt,
} from "./critique-runner.mjs";
