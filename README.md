# Skill Family Usability

`skill-family-usability` 是基于 Foundation 工程骨架初始化的独立**可用性与交互体验评审**技能族工作区（数字员工岗位定位：只读体验与认知评审员；轨道 2 首项落地技能 `skill-family-usability-blindwalk` 前身为用户级独立技能 `cognitive-blind-walk`）。

## 定位、双轨能力与公开双分发路线

- **岗位职责**：聚焦非确定性、零先验的用户体验与可用性评审，提供两条正交质检轨道：
  - **轨道 2 跨帧认知盲走**：`skill-family-usability-blindwalk` 与无头编排 CLI `blindwalk-run`，覆盖零先验冷启动盲测、多栏页面联动因果抽查、不可变收据与纯函数门禁判定以及跨项目体验反模式账本。
  - **轨道 3 单帧视觉秩序挑刺**：`skill-family-usability-visual-critique` 与无头编排 CLI `critique-run`，覆盖单屏视觉主次、信息秩序与同屏状态自洽，采用四层选帧、洁净帧五条件结转、非法 JSON 重试与候选 P0/P1 二次复现确认。
- **公开入口技能**：除两条质检轨道外，提供 `skill-family-usability-help`（能力总览）、`skill-family-usability-quickstart`（自然语言意图分流）与 `skill-family-usability-setup`（默认只读环境体检）。
- **公开双分发路线**：采用“公开 npm 包 `@ifoohoo/skill-family-usability`（提供 `blindwalk-run`、`critique-run` 与包内协议资产 `assets/`、`schemas/`）+ 多宿主统一插件市场（分发 `skills/**` 下的五个公开 Skill）”双分发形态；多宿主 `SKILL.md` 只引用包内唯一协议资产，不重复维护平行模板、归类规则或收据 Schema。
- **公开分发不等于晋升中环**：本技能族即使对外公开分发 npm 包与插件，仍**暂不纳入元生命周期三环核心矩阵，暂不挂载 `agent-method-registry` 中环槽位**；中环晋升条件保持为**至少 2 个独立 Web 业务产品真实采用（Studio 自举不计入该计数）**。
- **职责与边界隔离**：
  - 纯 UI 审美、风格偏好或品牌调性只记 `tasteNotes`，永不进入发布阻断门禁；
  - 严禁兼任 UI 与前端设计实现（防止自审）；
  - 确定性 DOM 状态、几何防遮挡与退役词扫描归目标项目自动化测试；
  - 照用户手册的双夹具冷执行验证归 `skill-family-test` 与产品仓自身，且与本技能零先验盲测保持会话物理隔离；
  - 单一真源与生成谱系详见 [SOURCE-OF-TRUTH.md](./SOURCE-OF-TRUTH.md)，完整 Git 生命周期规范详见 [docs/git-lifecycle.md](./docs/git-lifecycle.md)。

## 安装

需要 Node.js >= 22：

```bash
npm install -g @ifoohoo/skill-family-usability
# 或在项目内作为开发依赖安装：
pnpm add -D @ifoohoo/skill-family-usability
```

<!-- release-skill:safe-first-command -->
## 最短安全首命令（零副作用只读）

```bash
npx --yes @ifoohoo/skill-family-usability --help
# 或查看单帧视觉挑刺编排 CLI 帮助：
critique-run --help
```

<!-- release-skill:external-write-boundary -->
## 外部写入与只读边界

- 默认所有诊断、帮助、选帧（`critique-run select`）与门禁裁决（`critique-run gate`）均不修改受检项目源码，也不发起任何未授权外部写入。
- `critique-run run` 与 `blindwalk-run run` 仅将结构化收据写入调用方显式指定的 `--out-dir` 目录；视觉评审阶段单帧硬隔离（`maxFramesPerCall = 1`），进程级禁用 Shell，不触碰被测源码树。

## 无头编排 CLI

### `blindwalk-run`

- `run`：校验 `web-usability.json` 与冻结旅程，调用 `@ifoohoo/web-capture` 采集密封帧，在独立随机空目录逐跳揭晓并产出不可变 `receipt.json`。
- `dispose`：绝不修改 `receipt.json`，校验 `receiptSha256` 后向同目录 `p0-dispositions.json` 追加 P0 处置记录。
- `skip`：仅允许在收据为 `ENV_NOT_RUN` 或 `ENV_BLOCKED` 时记录环境跳过。
- `gate`：纯函数读取不可变收据与处置台账，输出唯一 `stageDecision`。
- `draft-journey`：预演确认后校验步骤与破坏性操作，写入冻结旅程文件。

完整说明见 [docs/blindwalk-run-cli.md](./docs/blindwalk-run-cli.md)。

### `critique-run`

- `select`：只读执行四层选帧并输出选帧摘要、待执行帧、结转帧与未使用豁免项。
- `run`：在独立随机单帧临时目录执行五类适配器调用，支持非法 JSON 重试与候选 P0/P1 二次复现确认，独占写入不可变 `visual-critique.receipt.json`。
- `gate`：纯函数门禁，仅在无已确认 P0/P1 且无 `pending_triage` 时放行；`p2Findings` 与 `tasteNotes` 永不阻断。

完整说明见 [docs/critique-run-cli.md](./docs/critique-run-cli.md)。

## 常用检查

- 运行全部单测：`pnpm test`（或 `node --test packages/skill-family-usability/test/*.test.mjs`）
- 运行文档检查：`node scripts/check-docs.mjs`
- 运行工作区综合检查：`pnpm check`
- 运行只读工程检查（不含 Git 脏工作区检查）：`npx skill-family-kit check --root . --no-git-spawn`

## 故障排查与退出码诊断（Troubleshooting）

| 退出码 | 含义 | 常见原因与排查步骤 |
|---|---|---|
| `0` | 通过 | 零阻断发现（P2 与 `tasteNotes` 不阻断）。 |
| `1` | 门禁阻断 | 存在已确认 P0/P1（2/2 复现）或 `pending_triage`（1/2）；检查 `visual-critique.receipt.json` 中对应帧并修复后再复跑。 |
| `2` | 配置或隔离错误 | 常见错误码 `HOST_ISOLATION_UNSUPPORTED`（未验证宿主拒绝软降级）或参数缺失；确认 `--adapter` 在已验证列表内且 `Node.js >= 22`。 |
| `3` | 环境未执行（`ENV_NOT_RUN`） | 视觉模型接口超时、证书失败或两次重试仍非合法 JSON；检查网络、端点密钥环境变量及 `--timeout-ms` 设置。 |

## 许可与署名

- 作者：广州市风荷科技有限公司
- 许可证：Licensed under Apache-2.0（详见 `LICENSE` 与 `NOTICE`）。
