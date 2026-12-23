import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  VISUAL_CRITIQUE_EXIT_CODES,
  VISUAL_CRITIQUE_SEVERITIES,
  VISUAL_CRITIQUE_ZONES,
} from "./critique-constants.mjs";
export class CritiqueIsolationError extends Error {
  constructor(message, adapterId) {
    super(message);
    this.name = "CritiqueIsolationError";
    this.code = "HOST_ISOLATION_UNSUPPORTED";
    this.exitCode = VISUAL_CRITIQUE_EXIT_CODES.HOST_ISOLATION_UNSUPPORTED;
    this.adapterId = adapterId ?? null;
  }
}
export const CRITIQUE_HOST_CAPABILITY_MATRIX = Object.freeze({
  "openai-compatible-vision": Object.freeze({
    host: "openai-compatible",
    physicalShellDisable: true,
    shellDisableMechanism: "HTTP chat/completions 请求体不含 tools 或 functions 字段，模型协议层无工具执行能力",
    pathWhitelistMechanism: "仅读取单帧临时目录 frame.png 并编码为 base64 data URL，不提供任何文件系统工具",
    maxFramesPerCall: 1,
    perCallFreshTmpDir: true,
    eligibleForRequiredGate: true,
  }),
  "agy-readonly": Object.freeze({
    host: "agy",
    physicalShellDisable: true,
    shellDisableMechanism: "只读打印模式且不传危险跳过权限参数，子进程无交互式命令执行入口",
    pathWhitelistMechanism: "cwd 固定为单帧临时目录且仅以 --add-dir 暴露该目录",
    maxFramesPerCall: 1,
    perCallFreshTmpDir: true,
    eligibleForRequiredGate: true,
  }),
  "claude-readonly": Object.freeze({
    host: "claude",
    physicalShellDisable: true,
    shellDisableMechanism: "工具白名单仅启用 Read 并显式禁用 Bash、Edit、Write、Glob、Grep 等全部写入与检索工具",
    pathWhitelistMechanism: "cwd 固定为单帧临时目录，唯一可读目标为 frame.png",
    maxFramesPerCall: 1,
    perCallFreshTmpDir: true,
    eligibleForRequiredGate: true,
  }),
  "kimi-readonly": Object.freeze({
    host: "kimi",
    physicalShellDisable: true,
    shellDisableMechanism: "独立只读临时目录中的最小 agent 配置仅允许媒体读工具，不包含 Shell 或写入工具",
    pathWhitelistMechanism: "cwd 固定为单帧临时目录，agent 配置仅暴露媒体读取能力",
    maxFramesPerCall: 1,
    perCallFreshTmpDir: true,
    eligibleForRequiredGate: true,
  }),
  mock: Object.freeze({
    host: "mock",
    physicalShellDisable: true,
    shellDisableMechanism: "进程内确定性函数，无任何子进程、网络或文件写入工具调用",
    pathWhitelistMechanism: "测试适配器仅观察当前临时目录，不读取外部路径",
    maxFramesPerCall: 1,
    perCallFreshTmpDir: true,
    eligibleForRequiredGate: false,
  }),
});
export function assertCritiqueAdapterIsolation(adapterId, cap) {
  const matrixEntry =
    typeof adapterId === "string" ? CRITIQUE_HOST_CAPABILITY_MATRIX[adapterId] : undefined;
  if (!matrixEntry) {
    throw new CritiqueIsolationError(`未知或未登记的视觉评审宿主适配器: ${String(adapterId)}`, adapterId);
  }
  const effective = cap === undefined ? matrixEntry : cap;
  if (!effective || typeof effective !== "object" || Array.isArray(effective)) {
    throw new CritiqueIsolationError(`适配器 ${adapterId} 缺少隔离能力声明`, adapterId);
  }
  if (effective.host !== undefined && effective.host !== matrixEntry.host) {
    throw new CritiqueIsolationError(
      `适配器 ${adapterId} 的宿主声明 ${String(effective.host)} 与能力矩阵不符`,
      adapterId,
    );
  }
  if (effective.physicalShellDisable !== true) {
    throw new CritiqueIsolationError(
      `适配器 ${adapterId} 未满足进程级物理禁 Shell 要求，拒绝运行`,
      adapterId,
    );
  }
  if (
    typeof effective.shellDisableMechanism !== "string" ||
    effective.shellDisableMechanism.trim().length === 0
  ) {
    throw new CritiqueIsolationError(
      `适配器 ${adapterId} 缺少 shellDisableMechanism 声明，拒绝运行`,
      adapterId,
    );
  }
  if (
    typeof effective.pathWhitelistMechanism !== "string" ||
    effective.pathWhitelistMechanism.trim().length === 0
  ) {
    throw new CritiqueIsolationError(
      `适配器 ${adapterId} 缺少 pathWhitelistMechanism 声明，拒绝运行`,
      adapterId,
    );
  }
  if (effective.maxFramesPerCall !== undefined && effective.maxFramesPerCall !== 1) {
    throw new CritiqueIsolationError(`适配器 ${adapterId} 的 maxFramesPerCall 必须为 1`, adapterId);
  }
  if (effective.perCallFreshTmpDir === false) {
    throw new CritiqueIsolationError(`适配器 ${adapterId} 必须声明每次调用新建随机空目录`, adapterId);
  }
  return {
    maxFramesPerCall: 1,
    physicalShellDisable: true,
    shellDisableMechanism: effective.shellDisableMechanism.trim(),
    pathWhitelistMechanism: effective.pathWhitelistMechanism.trim(),
    perCallFreshTmpDir: true,
  };
}
function parseRawJson(rawOutput) {
  if (rawOutput && typeof rawOutput === "object" && !Array.isArray(rawOutput)) {
    return { ok: true, value: rawOutput };
  }
  if (typeof rawOutput !== "string") {
    return { ok: false, error: "视觉评审输出不是字符串或 JSON 对象" };
  }
  let text = rawOutput.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) text = fenced[1].trim();
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    const first = text.indexOf("{");
    const last = text.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try { return { ok: true, value: JSON.parse(text.slice(first, last + 1)) }; } catch {}
    }
    return { ok: false, error: `JSON 解析失败: ${err.message}` };
  }
}
function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : "";
}
export function parseCritiqueJsonOutput(rawOutput) {
  const parsedResult = parseRawJson(rawOutput);
  if (!parsedResult.ok) return parsedResult;
  const parsed = parsedResult.value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "视觉评审 JSON 顶层必须是对象" };
  }
  const firstEyeFocus = nonEmptyString(parsed.firstEyeFocus);
  if (!firstEyeFocus) return { ok: false, error: "缺少非空 firstEyeFocus 字段" };
  if (!Array.isArray(parsed.findings)) return { ok: false, error: "缺少 findings 数组字段" };
  if (!Array.isArray(parsed.tasteNotes)) return { ok: false, error: "缺少 tasteNotes 数组字段" };
  const findings = [];
  const tasteNotes = [];
  for (let i = 0; i < parsed.tasteNotes.length; i += 1) {
    const note = parsed.tasteNotes[i];
    if (!note || typeof note !== "object" || Array.isArray(note)) {
      return { ok: false, error: `tasteNotes[${i}] 必须是对象` };
    }
    if (!VISUAL_CRITIQUE_ZONES.includes(note.zone)) {
      return { ok: false, error: `tasteNotes[${i}].zone 必须是合法空间分区` };
    }
    const text = nonEmptyString(note.note);
    if (!text) return { ok: false, error: `tasteNotes[${i}].note 必须是非空字符串` };
    tasteNotes.push({ zone: note.zone, note: text });
  }
  for (let i = 0; i < parsed.findings.length; i += 1) {
    const finding = parsed.findings[i];
    if (!finding || typeof finding !== "object" || Array.isArray(finding)) {
      return { ok: false, error: `findings[${i}] 必须是对象` };
    }
    if (!VISUAL_CRITIQUE_SEVERITIES.includes(finding.severity)) {
      return { ok: false, error: `findings[${i}].severity 必须是 P0|P1|P2` };
    }
    if (!VISUAL_CRITIQUE_ZONES.includes(finding.zone)) {
      return { ok: false, error: `findings[${i}].zone 必须是合法空间分区` };
    }
    const symptom = nonEmptyString(finding.symptom);
    if (!symptom) return { ok: false, error: `findings[${i}].symptom 必须是非空字符串` };
    const visibleEvidence = nonEmptyString(finding.visibleEvidence);
    if (!visibleEvidence) return { ok: false, error: `findings[${i}].visibleEvidence 必须是非空字符串` };
    const userConsequence = nonEmptyString(finding.userConsequence);
    if (!userConsequence) {
      tasteNotes.push({ zone: finding.zone, note: symptom });
      continue;
    }
    findings.push({
      severity: finding.severity,
      zone: finding.zone,
      symptom,
      visibleEvidence,
      userConsequence,
    });
  }
  return { ok: true, value: { firstEyeFocus, findings, tasteNotes } };
}
function runProcess(bin, args, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 60000;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore already-exited child
      }
      reject(new Error(`视觉评审适配器调用超时: ${bin}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`视觉评审适配器启动失败 (${bin}): ${err.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`视觉评审适配器退出码 ${code}: ${stderr.slice(-400)}`));
        return;
      }
      resolve({ rawOutput: stdout, stdout, stderr, durationMs: Date.now() - started });
    });
    if (options.stdin !== undefined) child.stdin.write(options.stdin);
    child.stdin.end();
  });
}
function resolveOpenAiEndpoint(options) {
  const raw = options.apiBaseUrl || process.env.CRITIQUE_API_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  const trimmed = String(raw).replace(/\/+$/, "");
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}
function resolveOpenAiApiKey(options) {
  const name = options.apiKeyEnv || options.apiKeyEnvName;
  if (typeof name === "string" && name.length > 0) {
    if (process.env[name] !== undefined) return process.env[name];
    if (!/^[A-Z0-9_]+$/.test(name)) return name;
  }
  return options.apiKey || process.env.CRITIQUE_API_KEY || process.env.OPENAI_API_KEY || "";
}
function extractChatContent(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  throw new Error("OpenAI 兼容响应缺少 choices[0].message.content");
}
function resolveModel(options, fallback) {
  return options.model || process.env.CRITIQUE_MODEL || process.env.OPENAI_MODEL || fallback;
}
function createOpenAiCompatibleVisionAdapter(options, isolationProof) {
  const model = resolveModel(options, "default-vision-model");
  return {
    id: "openai-compatible-vision",
    host: "openai-compatible",
    model,
    eligibleForRequiredGate: true,
    isolationProof,
    async critique(ctx) {
      const started = Date.now();
      const imagePath = path.join(ctx.tmpDir, "frame.png");
      const base64 = readFileSync(imagePath).toString("base64");
      const body = {
        model: ctx.model || model,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: ctx.prompt },
              { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
            ],
          },
        ],
      };
      const apiKey = resolveOpenAiApiKey(options);
      const timeoutMs = Number(ctx.timeoutMs ?? options.timeoutMs) > 0 ? Number(ctx.timeoutMs ?? options.timeoutMs) : 60000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = { "Content-Type": "application/json" };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const response = await fetch(resolveOpenAiEndpoint(options), {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`OpenAI 兼容接口 HTTP ${response.status}: ${detail.slice(0, 200)}`);
        }
        const payload = await response.json();
        return { rawOutput: extractChatContent(payload), durationMs: Date.now() - started };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
function buildCliPrompt(ctx) {
  const framePath = ctx.framePath || path.join(ctx.tmpDir, "frame.png");
  return `请只读取 ${framePath}（严禁执行终端命令或读取其他文件），并严格按以下指令输出 JSON：\n\n${ctx.prompt}`;
}
function createAgyReadonlyAdapter(options, isolationProof) {
  const model = resolveModel(options, "default");
  const bin = options.bin || process.env.AGY_BIN || "agy";
  return {
    id: "agy-readonly",
    host: "agy",
    model,
    eligibleForRequiredGate: true,
    isolationProof,
    async critique(ctx) {
      const timeoutMs = Number(ctx.timeoutMs ?? options.timeoutMs) > 0 ? Number(ctx.timeoutMs ?? options.timeoutMs) : 60000;
      const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
      const args = [
        "--model",
        ctx.model || model,
        "--disable-slash-commands",
        "--add-dir",
        ctx.tmpDir,
        "--print-timeout",
        `${timeoutSec}s`,
        `--print=${buildCliPrompt(ctx)}`,
      ];
      return runProcess(bin, args, { cwd: ctx.tmpDir, timeoutMs });
    },
  };
}
function createClaudeReadonlyAdapter(options, isolationProof) {
  const model = resolveModel(options, "default");
  const bin = options.bin || process.env.CLAUDE_BIN || "claude";
  return {
    id: "claude-readonly",
    host: "claude",
    model,
    eligibleForRequiredGate: true,
    isolationProof,
    async critique(ctx) {
      const timeoutMs = Number(ctx.timeoutMs ?? options.timeoutMs) > 0 ? Number(ctx.timeoutMs ?? options.timeoutMs) : 60000;
      const args = [
        "-p",
        "--tools",
        "Read",
        "--disallowedTools",
        "Bash,Edit,Write,Glob,Grep,WebFetch,WebSearch,NotebookEdit,Agent",
      ];
      return runProcess(bin, args, { cwd: ctx.tmpDir, timeoutMs, stdin: buildCliPrompt(ctx) });
    },
  };
}
function createKimiReadonlyAdapter(options, isolationProof) {
  const model = resolveModel(options, "default");
  const bin = options.bin || process.env.KIMI_BIN || "kimi";
  return {
    id: "kimi-readonly",
    host: "kimi",
    model,
    eligibleForRequiredGate: true,
    isolationProof,
    async critique(ctx) {
      const timeoutMs = Number(ctx.timeoutMs ?? options.timeoutMs) > 0 ? Number(ctx.timeoutMs ?? options.timeoutMs) : 60000;
      const agentDir = mkdtempSync(path.join(os.tmpdir(), "vc-kimi-agent-"));
      const agentFile = path.join(agentDir, "critique-agent.json");
      const agentConfig = {
        name: "visual-critique-readonly",
        description: "只允许读取当前单帧媒体内容并输出严格 JSON",
        allowedTools: ["ReadMedia"],
        tools: ["ReadMedia"],
        disallowedTools: ["Bash", "Shell", "Edit", "Write", "Glob", "Grep", "WebFetch", "WebSearch", "NotebookEdit", "Agent"],
        workingDirectory: ctx.tmpDir,
      };
      try {
        writeFileSync(agentFile, `${JSON.stringify(agentConfig, null, 2)}\n`, "utf8");
        const args = ["--print", "--agent-file", agentFile];
        return await runProcess(bin, args, { cwd: ctx.tmpDir, timeoutMs, stdin: buildCliPrompt(ctx) });
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  };
}
export function createMockCritiqueAdapter(options = {}) {
  const isolationProof = assertCritiqueAdapterIsolation("mock", options.capability);
  const responses = Array.isArray(options.responses) ? options.responses : [];
  const handler = options.handler ?? options.onCall ?? (typeof options.response === "function" ? options.response : null);
  const model = options.model || "mock-critique-v1";
  let callIndex = 0;
  const recordedCalls = [];
  const defaultRaw = JSON.stringify({ firstEyeFocus: "Mock 首眼视觉重心位于主内容区，与本屏主要任务一致。", findings: [], tasteNotes: [] });
  return {
    id: "mock",
    host: "mock",
    model,
    eligibleForRequiredGate: false,
    isolationProof,
    recordedCalls,
    async critique(ctx) {
      const idx = callIndex;
      callIndex += 1;
      const record = {
        callIndex: idx,
        tmpDir: ctx.tmpDir,
        framePath: ctx.framePath,
        frameId: ctx.frameId ?? null,
        frameHash: ctx.frameHash ?? null,
        phase: ctx.phase ?? "initial",
        attempt: ctx.attempt ?? 1,
        filesAtCall: ctx.tmpDir ? readdirSync(ctx.tmpDir).sort() : [],
      };
      recordedCalls.push(record);
      let result;
      if (typeof handler === "function") result = await handler(ctx, record);
      else if (responses.length > 0) result = responses[Math.min(idx, responses.length - 1)];
      if (result === undefined) return { rawOutput: defaultRaw, durationMs: 0 };
      if (typeof result === "string") return { rawOutput: result, durationMs: options.durationMs ?? 0 };
      if (result && typeof result === "object") {
        if (typeof result.rawOutput === "string") {
          return { rawOutput: result.rawOutput, durationMs: result.durationMs ?? options.durationMs ?? 0 };
        }
        if (result.value !== undefined) {
          return {
            rawOutput: typeof result.value === "string" ? result.value : JSON.stringify(result.value),
            durationMs: result.durationMs ?? options.durationMs ?? 0,
          };
        }
        return { rawOutput: JSON.stringify(result), durationMs: result.durationMs ?? options.durationMs ?? 0 };
      }
      return { rawOutput: String(result), durationMs: options.durationMs ?? 0 };
    },
  };
}
export function createCritiqueAdapter(adapterId, options = {}) {
  const capability = options.capability;
  const isolationProof = assertCritiqueAdapterIsolation(adapterId, capability);
  if (adapterId === "openai-compatible-vision") return createOpenAiCompatibleVisionAdapter(options, isolationProof);
  if (adapterId === "agy-readonly") return createAgyReadonlyAdapter(options, isolationProof);
  if (adapterId === "claude-readonly") return createClaudeReadonlyAdapter(options, isolationProof);
  if (adapterId === "kimi-readonly") return createKimiReadonlyAdapter(options, isolationProof);
  return createMockCritiqueAdapter({ ...options, capability });
}
export function resolveCritiqueAdapter(adapterOrId, options = {}) {
  if (typeof adapterOrId === "string") return createCritiqueAdapter(adapterOrId, options);
  if (adapterOrId && typeof adapterOrId === "object" && typeof adapterOrId.critique === "function") {
    const adapterId = adapterOrId.id ?? adapterOrId.adapterId;
    const proofSource = adapterOrId.capability ?? adapterOrId.isolationProof ?? {};
    const capability = {
      host: adapterOrId.host ?? CRITIQUE_HOST_CAPABILITY_MATRIX[adapterId]?.host,
      physicalShellDisable: proofSource.physicalShellDisable,
      shellDisableMechanism: proofSource.shellDisableMechanism,
      pathWhitelistMechanism: proofSource.pathWhitelistMechanism,
      maxFramesPerCall: proofSource.maxFramesPerCall,
      perCallFreshTmpDir: proofSource.perCallFreshTmpDir,
    };
    const isolationProof = assertCritiqueAdapterIsolation(adapterId, capability);
    const matrix = CRITIQUE_HOST_CAPABILITY_MATRIX[adapterId];
    return {
      ...adapterOrId,
      id: adapterId,
      model: adapterOrId.model || "unknown",
      eligibleForRequiredGate:
        adapterOrId.eligibleForRequiredGate ?? matrix.eligibleForRequiredGate,
      isolationProof,
    };
  }
  throw new CritiqueIsolationError("无法识别视觉评审适配器，拒绝软降级运行", adapterOrId);
}
