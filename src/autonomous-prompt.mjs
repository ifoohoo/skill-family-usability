// 自主模拟用户 E2E 脱敏提示词构造、去喂饭索引、零泄密金丝雀检查与纯函数证据封顶
// 严格遵循 Carbon 评审收敛红线：
// 1. 仅保留 4 条跨产品通用认知不变量 + 项目侧纯正向用户背景声明（零特定产品缺陷硬编码）
// 2. 双图分离（纯净原图 frame-clean.png + 离屏标号辅助图 frame-som.png）与去喂饭极简索引
// 3. 纯函数证据锚定与等级封顶，不新增额外 LLM Critic

import { SEVERITY_TO_CATEGORY } from "./constants.mjs";

const PROMPT_LEAK_PATTERNS = [
  { name: "data-testid", re: /\bdata-testid\s*=/i },
  { name: "css-selector-leak", re: /(?:querySelector|#[a-z]+-[a-z0-9-]+|\.st-[a-z0-9-]+)/i },
];

export function buildAntiCueingManifest(marks) {
  const list = Array.isArray(marks) ? marks : [];
  return list.map((m) => {
    const base = {
      markId: m.markId,
      kind: m.controlKind || "clickable",
      quadrant: m.quadrant || "center",
      ...(m.disabled ? { disabled: true } : {}),
    };
    if (base.kind === "text_input" && m.placeholder) {
      base.placeholder = m.placeholder;
    }
    if (base.kind === "select" && Array.isArray(m.selectOptions) && m.selectOptions.length > 0) {
      base.options = m.selectOptions;
    }
    // 普通按钮与链接严禁复述可见文案，逼迫模拟用户先凭纯净原图自主发现视觉入口
    return base;
  });
}

export function formatSlidingActionLedger(history, windowSize = 5) {
  if (!Array.isArray(history) || history.length === 0) {
    return "（第 1 步，尚未执行任何操作）";
  }
  const recent = history.slice(-windowSize);
  return recent
    .map((h) => {
      const fb =
        h.msToFirstFeedback !== null && h.msToFirstFeedback !== undefined
          ? `首次响应耗时 ${h.msToFirstFeedback}ms（${h.feedbackKind || "none"}）`
          : "动作后未观测到即时界面变化";
      const changeStr = h.domChanged ? "页面内容有变化" : "页面内容无明显变化";
      const blockStr = h.blockedReason ? `；拦截说明：${h.blockedReason}` : "";
      return `第 ${h.step} 步：动作 ${h.actionSummary} -> ${fb}，${changeStr}${blockStr}；你当时的判断：${h.expectedNextStep}`;
    })
    .join("\n");
}

export function renderAutonomousPersona({ goalText, userBackground = "" }) {
  const bg = String(userBackground || "").trim()
    || "你是第一次使用这个工具的普通业务负责人，只带着自己的目标诉求，不了解系统内部文档编号、技术分类术语或目录结构，只会用日常自然语言表达想法。";
  return [
    "【你的身份与前置背景（正向声明）】",
    bg,
    "",
    "【你本次想达成的真实目标】",
    String(goalText || "").trim(),
    "",
    "【你的四项通用人类认知边界】",
    "1. 符号自解释性：如果界面要求你凭空填写某种内部编号、代码或路径语法，却没有提供可读的选择方式或说明，请如实说明你不知道该填什么，不要替系统编造内部编号。",
    "2. 目标与负荷对齐：你只想围绕目标自然推进。如果界面要求你做大量难以理解的底层分类或繁琐填写，请如实记录认知摩擦；若多番尝试仍无法推进，应如实选择 abandon（放弃）并写明原因。",
    "3. 响应可见性：点击或提交动作后，若等待数秒界面仍无可见的进行中指示、状态更新或明确结果反馈，请如实记录卡顿或无响应困惑。",
    "4. 高代价提交可预期：当准备修改、覆盖或提交重要业务内容前，若看不清会影响什么范围或事后如何撤回，请如实提出顾虑。",
  ].join("\n");
}

export function assertPromptZeroLeakage(promptText) {
  const text = String(promptText || "");
  const hits = [];
  for (const rule of PROMPT_LEAK_PATTERNS) {
    if (rule.re.test(text)) {
      hits.push(rule.name);
    }
  }
  return { ok: hits.length === 0, leaks: hits };
}

export function renderAutonomousWalkerPrompt({
  step,
  maxSteps,
  personaText,
  recentLedgerText,
  cleanFramePath,
  somFramePath,
  manifest,
}) {
  const manifestLines = manifest.length > 0
    ? manifest
        .map((m) => {
          const extras = [];
          if (m.placeholder) extras.push(`占位符="${m.placeholder}"`);
          if (Array.isArray(m.options)) extras.push(`可选项=[${m.options.slice(0, 6).join(" | ")}]`);
          if (m.disabled) extras.push("禁用");
          return `- #${m.markId} (${m.kind}, ${m.quadrant}${extras.length > 0 ? `, ${extras.join(", ")}` : ""})`;
        })
        .join("\n")
    : "（当前视口未检出标号控件，如需点击疑似元素可使用 clickAt 归一化坐标）";

  const prompt = `你正在参与一次零先验模拟真实用户自主操作测试（第 ${step} 步，剩余可用步数参考上限 ${maxSteps} 步）。
严禁读取、搜索或列举除下方两张指定截图路径之外的任何本地文件或目录。
严禁替界面找借口或输出“整体清晰”“熟悉两次就会了”等合理化评价。

${personaText}

【最近几步的操作与页面真实反馈】
${recentLedgerText}

【必须严格遵守的双图阅读顺序】
1. **第一步（先只看纯净原图）**：请先打开并仅凭纯净原图 \`${cleanFramePath}\` 判断——第一眼看到什么、是否符合上一步预期、界面排版/文案/状态反馈是否存在让你卡住或看懵的地方，并用自然语言写明你本能想操作的画面位置。
2. **第二步（再对照标号图查编号）**：确定想操作的位置后，再查看带数字角标的辅助图 \`${somFramePath}\` 查出对应数字标号 \`markId\`（若原图上有疑似可点区域但标号图漏标，可用 \`clickAt\` 给出 0..1 归一化坐标 \`xNorm, yNorm\`）。

【当前屏幕交互控件极简索引（仅含编号、控件类型、象限与输入框占位符）】
${manifestLines}

【严格 JSON 输出契约（仅输出单个合法 JSON 对象，禁止包裹多余散文）】
\`\`\`json
{
  "screenUnderstanding": "仅基于纯净原图，第一眼以为当前处于什么场景、能否推进目标",
  "priorExpectationCheck": "第 1 步填 null；第 2 步起核对上一步动作后的真实变化是否符合预期",
  "expectedNextStep": "用自然语言描述你打算操作什么以及预期下一秒发生什么（或为何放弃/已达成）",
  "nextAction": {
    "type": "click | clickAt | fill | select | scroll | pressKey | wait | back | complete | abandon",
    "markId": 1,
    "value": "仅 fill/select 时填写",
    "xNorm": 0.5,
    "yNorm": 0.5,
    "direction": "down",
    "ms": 1500,
    "reason": "简述采取该动作、宣告达成或放弃的直接原因"
  },
  "findings": [
    {
      "severity": "P0 | P1 | P2",
      "category": "会卡死/误操作 | 会看懵/找半天 | 仅界面观感",
      "verdictCode": "[CLIFF] | [COLLISION] | [JARGON] | [DEAD_END] | [AFFORDANCE_BETRAYAL] | [ANATOMY_DRIFT] | [TELEGRAPHIC_JARGON] | [VISUAL_CLIPPING] | [VISUAL_NOISE_OR_FLAT] | [METRIC_CONFLICT]",
      "markId": 1,
      "visualCertainty": "CONFIRMED | UNCERTAIN",
      "symptom": "陌生人在此处为何卡住、看懵或误操作",
      "evidence": "纯净原图上具体可见位置与可见文字证据"
    }
  ]
}
\`\`\``;

  const canary = assertPromptZeroLeakage(prompt);
  if (!canary.ok) {
    throw new Error(`零泄密金丝雀拦截到提示词内部标识泄漏: ${canary.leaks.join(", ")}`);
  }
  return prompt;
}

export function groundAndCapAutonomousFindings({
  rawFindings,
  step,
  screenshotSha256,
  validMarkIds,
  attemptedSteps = 0,
  abandoned = false,
}) {
  const validSet = new Set(Array.isArray(validMarkIds) ? validMarkIds : []);
  const out = [];
  for (const f of Array.isArray(rawFindings) ? rawFindings : []) {
    let severity = f.severity;
    let groundingCapped = false;
    let cappingReason = null;

    const hasEvidenceText = typeof f.evidence === "string" && f.evidence.trim().length >= 6;
    const hasInvalidMark = f.markId !== undefined && f.markId !== null && !validSet.has(Number(f.markId));
    const isUncertain = f.visualCertainty === "UNCERTAIN";

    if (!hasEvidenceText || hasInvalidMark || isUncertain) {
      if (severity !== "P2") {
        severity = "P2";
        groundingCapped = true;
        cappingReason = !hasEvidenceText
          ? "missing_evidence"
          : hasInvalidMark
            ? "invalid_mark_id"
            : "visual_uncertain";
      }
    } else if (severity === "P0" && !(abandoned && attemptedSteps >= 2)) {
      // 单步未尝试多路径即宣称 P0 降级为 P1，防止首屏一惊一乍膨胀 P0
      severity = "P1";
      groundingCapped = true;
      cappingReason = "p0_requires_multi_step_blocked_or_abandon";
    }

    out.push({
      hop: step,
      severity,
      originalSeverity: f.severity,
      category: f.category || SEVERITY_TO_CATEGORY[severity],
      verdictCode: f.verdictCode || "",
      symptom: f.symptom,
      evidence: f.evidence,
      anchor: {
        step,
        screenshotSha256,
        ...(f.markId !== undefined && f.markId !== null && validSet.has(Number(f.markId))
          ? { markId: Number(f.markId) }
          : {}),
      },
      groundingCapped,
      ...(cappingReason ? { cappingReason } : {}),
    });
  }
  return out;
}
