# Claude Agent SDK 深入解析

通过逆向工程 `@anthropic-ai/claude-agent-sdk` v0.2.29–0.2.34 的发现，了解 `query()` 的工作原理、为什么 agent teams 子 agent 被杀死，以及如何修复。补充了官方 SDK 参考文档。

## 架构

```
Agent Runner（我们的代码）
  └── query() → SDK (sdk.mjs)
        └── 生成 CLI 子进程 (cli.js)
              └── Claude API 调用，工具执行
              └── Task 工具 → 生成子 agent 子进程
```

SDK 以 `--output-format stream-json --input-format stream-json --print --verbose` 标志将 `cli.js` 作为子进程生成。通信通过 stdin/stdout 上的 JSON-lines 进行。

`query()` 返回一个扩展 `AsyncGenerator<SDKMessage, void>` 的 `Query` 对象。内部：
- SDK 生成 CLI 作为子进程，通过 stdin/stdout JSON lines 通信
- SDK 的 `readMessages()` 从 CLI stdout 读取，排入内部流
- `readSdkMessages()` 异步生成器从该流产出
- `[Symbol.asyncIterator]` 返回 `readSdkMessages()`
- 迭代器仅在 CLI 关闭 stdout 时返回 `done: true`

V1 (`query()`) 和 V2 (`createSession`/`send`/`stream`) 使用完全相同的三层架构：

```
SDK (sdk.mjs)           CLI 进程 (cli.js)
--------------          --------------------
XX Transport  ------>   stdin 读取器 (bd1)
  (生成 cli.js)              |
$X Query      <------   stdout 写入器
  (JSON-lines)              |
                        EZ() 递归生成器
                           |
                        Anthropic Messages API
```

## 核心 Agent 循环 (EZ)

在 CLI 内部，agent 循环是一个**名为 `EZ()` 的递归异步生成器**，而不是迭代的 while 循环：

```
EZ({ messages, systemPrompt, canUseTool, maxTurns, turnCount=1, ... })
```

每次调用 = 对 Claude 的一次 API 调用（一个"回合"）。

### 每回合的流程：

1. **准备消息** — 裁剪上下文，必要时运行压缩
2. **调用 Anthropic API**（通过 `mW1` 流式函数）
3. **从响应中提取 tool_use 块**
4. **分支：**
   - 如果**无 tool_use 块** → 停止（运行停止钩子，返回）
   - 如果**有 tool_use 块** → 执行工具，增加 turnCount，递归

所有复杂逻辑——agent 循环、工具执行、后台任务、队友编排——都在 CLI 子进程中运行。`query()` 是一个轻量级的传输包装器。

## query() 选项

来自官方文档的完整 `Options` 类型：

| 属性 | 类型 | 默认值 | 描述 |
|------|------|--------|------|
| `abortController` | `AbortController` | `new AbortController()` | 取消操作的控制器 |
| `additionalDirectories` | `string[]` | `[]` | Claude 可以访问的额外目录 |
| `agents` | `Record<string, AgentDefinition>` | `undefined` | 以编程方式定义子 agent（非 agent teams——无编排） |
| `allowDangerouslySkipPermissions` | `boolean` | `false` | 使用 `permissionMode: 'bypassPermissions'` 时必需 |
| `allowedTools` | `string[]` | 所有工具 | 允许的工具名称列表 |
| `betas` | `SdkBeta[]` | `[]` | Beta 功能（如 `['context-1m-2025-08-07']` 用于 1M 上下文） |
| `canUseTool` | `CanUseTool` | `undefined` | 工具使用的自定义权限函数 |
| `continue` | `boolean` | `false` | 继续最近的对话 |
| `cwd` | `string` | `process.cwd()` | 当前工作目录 |
| `disallowedTools` | `string[]` | `[]` | 禁止的工具名称列表 |
| `enableFileCheckpointing` | `boolean` | `false` | 启用文件变更跟踪以便回滚 |
| `env` | `Dict<string>` | `process.env` | 环境变量 |
| `executable` | `'bun' \| 'deno' \| 'node'` | 自动检测 | JavaScript 运行时 |
| `fallbackModel` | `string` | `undefined` | 主模型失败时使用的模型 |
| `forkSession` | `boolean` | `false` | 恢复时，分支到新会话 ID 而非继续原始会话 |
| `hooks` | `Partial<Record<HookEvent, HookCallbackMatcher[]>>` | `{}` | 事件钩子回调 |
| `includePartialMessages` | `boolean` | `false` | 包含部分消息事件（流式） |
| `maxBudgetUsd` | `number` | `undefined` | 查询的最大预算（美元） |
| `maxThinkingTokens` | `number` | `undefined` | 思考过程的最大 token 数 |
| `maxTurns` | `number` | `undefined` | 最大对话回合数 |
| `mcpServers` | `Record<string, McpServerConfig>` | `{}` | MCP 服务器配置 |
| `model` | `string` | CLI 默认值 | 要使用的 Claude 模型 |
| `outputFormat` | `{ type: 'json_schema', schema: JSONSchema }` | `undefined` | 结构化输出格式 |
| `pathToClaudeCodeExecutable` | `string` | 使用内置 | Claude Code 可执行文件路径 |
| `permissionMode` | `PermissionMode` | `'default'` | 权限模式 |
| `plugins` | `SdkPluginConfig[]` | `[]` | 从本地路径加载自定义插件 |
| `resume` | `string` | `undefined` | 要恢复的会话 ID |
| `resumeSessionAt` | `string` | `undefined` | 在特定消息 UUID 处恢复会话 |
| `sandbox` | `SandboxSettings` | `undefined` | 沙箱行为配置 |
| `settingSources` | `SettingSource[]` | `[]`（无） | 加载哪些文件系统设置。必须包含 `'project'` 以加载 CLAUDE.md |
| `stderr` | `(data: string) => void` | `undefined` | stderr 输出回调 |
| `systemPrompt` | `string \| { type: 'preset'; preset: 'claude_code'; append?: string }` | `undefined` | 系统提示词。使用 preset 获取 Claude Code 的提示词，可选 `append` |
| `tools` | `string[] \| { type: 'preset'; preset: 'claude_code' }` | `undefined` | 工具配置 |

### PermissionMode

```typescript
type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
```

### SettingSource

```typescript
type SettingSource = 'user' | 'project' | 'local';
// 'user'    → ~/.claude/settings.json
// 'project' → .claude/settings.json (版本控制)
// 'local'   → .claude/settings.local.json (gitignored)
```

省略时，SDK 不加载任何文件系统设置（默认隔离）。优先级：local > project > user。编程选项始终覆盖文件系统设置。

### AgentDefinition

编程子 agent（非 agent teams——这些更简单，无 agent 间协调）：

```typescript
type AgentDefinition = {
  description: string;  // 何时使用此 agent
  tools?: string[];     // 允许的工具（省略则继承全部）
  prompt: string;       // Agent 的系统提示词
  model?: 'sonnet' | 'opus' | 'haiku' | 'inherit';
}
```

### McpServerConfig

```typescript
type McpServerConfig =
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'sdk'; name: string; instance: McpServer }  // 进程内
```

### SdkBeta

```typescript
type SdkBeta = 'context-1m-2025-08-07';
// 为 Opus 4.6、Sonnet 4.5、Sonnet 4 启用 1M token 上下文窗口
```

### CanUseTool

```typescript
type CanUseTool = (
  toolName: string,
  input: ToolInput,
  options: { signal: AbortSignal; suggestions?: PermissionUpdate[] }
) => Promise<PermissionResult>;

type PermissionResult =
  | { behavior: 'allow'; updatedInput: ToolInput; updatedPermissions?: PermissionUpdate[] }
  | { behavior: 'deny'; message: string; interrupt?: boolean };
```

## SDKMessage 类型

`query()` 可以产出 16 种消息类型。官方文档显示了简化的 7 种联合类型，但 `sdk.d.ts` 有完整集合：

| 类型 | 子类型 | 用途 |
|------|--------|------|
| `system` | `init` | 会话初始化，包含 session_id、工具、模型 |
| `system` | `task_notification` | 后台 agent 完成/失败/停止 |
| `system` | `compact_boundary` | 对话已被压缩 |
| `system` | `status` | 状态变更（如压缩中） |
| `system` | `hook_started` | 钩子执行开始 |
| `system` | `hook_progress` | 钩子进度输出 |
| `system` | `hook_response` | 钩子完成 |
| `system` | `files_persisted` | 文件已保存 |
| `assistant` | — | Claude 的响应（文本 + 工具调用） |
| `user` | — | 用户消息（内部） |
| `user` (重放) | — | 恢复时重放的用户消息 |
| `result` | `success` / `error_*` | 提示处理轮次的最终结果 |
| `stream_event` | — | 部分流式（当 includePartialMessages 时） |
| `tool_progress` | — | 长时间运行工具的进度 |
| `auth_status` | — | 认证状态变更 |
| `tool_use_summary` | — | 前面的工具使用摘要 |

### SDKTaskNotificationMessage (sdk.d.ts:1507)

```typescript
type SDKTaskNotificationMessage = {
  type: 'system';
  subtype: 'task_notification';
  task_id: string;
  status: 'completed' | 'failed' | 'stopped';
  output_file: string;
  summary: string;
  uuid: UUID;
  session_id: string;
};
```

### SDKResultMessage (sdk.d.ts:1375)

两种变体，共享字段：

```typescript
// 两种变体共享的字段：
// uuid, session_id, duration_ms, duration_api_ms, is_error, num_turns,
// total_cost_usd, usage: NonNullableUsage, modelUsage, permission_denials

// 成功：
type SDKResultSuccess = {
  type: 'result';
  subtype: 'success';
  result: string;
  structured_output?: unknown;
  // ...共享字段
};

// 错误：
type SDKResultError = {
  type: 'result';
  subtype: 'error_during_execution' | 'error_max_turns' | 'error_max_budget_usd' | 'error_max_structured_output_retries';
  errors: string[];
  // ...共享字段
};
```

结果上的有用字段：`total_cost_usd`、`duration_ms`、`num_turns`、`modelUsage`（按模型分解的 `costUSD`、`inputTokens`、`outputTokens`、`contextWindow`）。

### SDKAssistantMessage

```typescript
type SDKAssistantMessage = {
  type: 'assistant';
  uuid: UUID;
  session_id: string;
  message: APIAssistantMessage; // 来自 Anthropic SDK
  parent_tool_use_id: string | null; // 来自子 agent 时非 null
};
```

### SDKSystemMessage (init)

```typescript
type SDKSystemMessage = {
  type: 'system';
  subtype: 'init';
  uuid: UUID;
  session_id: string;
  apiKeySource: ApiKeySource;
  cwd: string;
  tools: string[];
  mcp_servers: { name: string; status: string }[];
  model: string;
  permissionMode: PermissionMode;
  slash_commands: string[];
  output_style: string;
};
```

## 回合行为：Agent 何时停止 vs 继续

### Agent 停止时（不再进行 API 调用）

**1. 响应中没有 tool_use 块（主要情况）**

Claude 仅以文本响应——它判定任务已完成。API 的 `stop_reason` 将是 `"end_turn"`。SDK 不做此决定——完全由 Claude 的模型输出驱动。

**2. 超过最大回合数** — 导致 `SDKResultError`，子类型为 `"error_max_turns"`。

**3. 中止信号** — 通过 `abortController` 的用户中断。

**4. 超出预算** — `totalCost >= maxBudgetUsd` → `"error_max_budget_usd"`。

**5. 停止钩子阻止继续** — 钩子返回 `{preventContinuation: true}`。

### Agent 继续时（进行另一次 API 调用）

**1. 响应包含 tool_use 块（主要情况）** — 执行工具，增加 turnCount，递归进入 EZ。

**2. max_output_tokens 恢复** — 最多 3 次重试，附带"将工作拆分为更小的部分"上下文消息。

**3. 停止钩子阻塞错误** — 错误作为上下文消息反馈，循环继续。

**4. 模型回退** — 使用回退模型重试（一次性）。

### 决策表

| 条件 | 动作 | 结果类型 |
|------|------|----------|
| 响应有 `tool_use` 块 | 执行工具，递归进入 `EZ` | 继续 |
| 响应无 `tool_use` 块 | 运行停止钩子，返回 | `success` |
| `turnCount > maxTurns` | 产出 max_turns_reached | `error_max_turns` |
| `totalCost >= maxBudgetUsd` | 产出预算错误 | `error_max_budget_usd` |
| `abortController.signal.aborted` | 产出中断消息 | 取决于上下文 |
| `stop_reason === "max_tokens"`（输出） | 最多重试 3x，带恢复提示 | 继续 |
| 停止钩子 `preventContinuation` | 立即返回 | `success` |
| 停止钩子阻塞错误 | 反馈错误，递归 | 继续 |
| 模型回退错误 | 使用回退模型重试（一次性） | 继续 |

## 子 Agent 执行模式

### 情况 1：同步子 Agent (`run_in_background: false`) — 阻塞

父 agent 调用 Task 工具 → `VR()` 为子 agent 运行 `EZ()` → 父等待完整结果 → 工具结果返回给父 → 父继续。

子 agent 运行完整的递归 EZ 循环。父的工具执行通过 `await` 暂停。有一个执行中的"提升"机制：同步子 agent 可以通过 `Promise.race()` 与 `backgroundSignal` promise 竞争，提升为后台。

### 情况 2：后台任务 (`run_in_background: true`) — 不等待

- **Bash 工具：** 命令生成，工具立即返回空结果 + `backgroundTaskId`
- **Task/Agent 工具：** 子 agent 在即发即弃包装器 (`g01()`) 中启动，工具立即返回 `status: "async_launched"` + `outputFile` 路径

在发出 `type: "result"` 消息之前，没有"等待后台任务"的逻辑。当后台任务完成时，会单独发出 `SDKTaskNotificationMessage`。

### 情况 3：Agent Teams (TeammateTool / SendMessage) — 先结果，后轮询

团队领导运行其正常的 EZ 循环，包括生成队友。当领导的 EZ 循环完成时，发出 `type: "result"`。然后领导进入后结果轮询循环：

```javascript
while (true) {
    // 检查是否没有活跃队友且没有运行中任务 → 跳出
    // 检查来自队友的未读消息 → 重新注入为新提示，重启 EZ 循环
    // 如果 stdin 关闭但有活跃队友 → 注入关闭提示
    // 每 500ms 轮询
}
```

从 SDK 消费者的角度：你收到初始的 `type: "result"`，但 AsyncGenerator 可能继续产出更多消息，因为团队领导处理队友响应并重新进入 agent 循环。生成器仅在所有队友关闭后才真正完成。

## isSingleUserTurn 问题

来自 sdk.mjs：

```javascript
QK = typeof X === "string"  // 当 prompt 是字符串时 isSingleUserTurn = true
```

当 `isSingleUserTurn` 为 true 且第一个 `result` 消息到达时：

```javascript
if (this.isSingleUserTurn) {
  this.transport.endInput();  // 关闭到 CLI 的 stdin
}
```

这触发连锁反应：

1. SDK 关闭 CLI stdin
2. CLI 检测到 stdin 关闭
3. 轮询循环看到 `D = true`（stdin 关闭）且有活跃队友
4. 注入关闭提示 → 领导向所有队友发送 `shutdown_request`
5. **队友在研究中途被杀死**

关闭提示（通过 `BGq` 变量在混淆的 cli.js 中找到）：

```
你运行在非交互模式，无法在团队关闭前向用户返回响应。

你必须在准备最终响应之前关闭你的团队：
1. 使用 requestShutdown 要求每个团队成员优雅关闭
2. 等待关闭批准
3. 使用 cleanup 操作清理团队
4. 然后才能向用户提供最终响应
```

### 实际问题

使用 V1 `query()` + 字符串 prompt + agent teams：

1. 领导生成队友，他们开始研究
2. 领导的 EZ 循环结束（"我已经分发了团队，他们正在工作"）
3. 发出 `type: "result"`
4. SDK 看到 `isSingleUserTurn = true` → 立即关闭 stdin
5. 轮询循环检测到 stdin 关闭 + 活跃队友 → 注入关闭提示
6. 领导向所有队友发送 `shutdown_request`
7. **队友可能才进行了 10 秒钟，在一个 5 分钟的研究任务中被要求停止**

## 修复：流式输入模式

不传递字符串 prompt（这会设置 `isSingleUserTurn = true`），而是传递 `AsyncIterable<SDKUserMessage>`：

```typescript
// 之前（agent teams 会出问题）：
query({ prompt: "do something" })

// 之后（保持 CLI 活着）：
query({ prompt: asyncIterableOfMessages })
```

当 prompt 是 `AsyncIterable` 时：
- `isSingleUserTurn = false`
- SDK 不会在第一个结果后关闭 stdin
- CLI 保持运行，继续处理
- 后台 agent 继续运行
- `task_notification` 消息通过迭代器流出
- 我们控制何时结束迭代器

### 额外好处：流式新消息

使用异步迭代器方法，我们可以在 agent 仍在工作时将新的入站 WhatsApp 消息推入迭代器。不再需要将消息排队直到容器退出再生成新容器，而是直接将它们流式传输到正在运行的会话中。

### 使用 Agent Teams 的预期生命周期

使用异步迭代器修复（`isSingleUserTurn = false`），stdin 保持打开，所以 CLI 永远不会触发队友检查或关闭提示注入：

```
1. system/init          → 会话初始化
2. assistant/user       → Claude 推理，工具调用，工具结果
3. ...                  → 更多 assistant/user 回合（生成子 agent 等）
4. result #1            → 领导 agent 的首次响应（捕获）
5. task_notification(s) → 后台 agent 完成/失败/停止
6. assistant/user       → 领导 agent 继续（处理子 agent 结果）
7. result #2            → 领导 agent 的后续响应（捕获）
8. [迭代器完成]         → CLI 关闭 stdout，全部完成
```

所有结果都是有意义的——捕获每一个，不只是第一个。

## V1 vs V2 API

### V1：`query()` — 一次性异步生成器

```typescript
const q = query({ prompt: "...", options: {...} });
for await (const msg of q) { /* 处理事件 */ }
```

- 当 `prompt` 是字符串时：`isSingleUserTurn = true` → stdin 在第一个结果后自动关闭
- 多轮对话：必须传递 `AsyncIterable<SDKUserMessage>` 并自行管理协调

### V2：`createSession()` + `send()` / `stream()` — 持久会话

```typescript
await using session = unstable_v2_createSession({ model: "..." });
await session.send("第一条消息");
for await (const msg of session.stream()) { /* 事件 */ }
await session.send("后续消息");
for await (const msg of session.stream()) { /* 事件 */ }
```

- `isSingleUserTurn` 始终为 `false` → stdin 保持打开
- `send()` 排入异步队列 (`QX`)
- `stream()` 从同一消息生成器产出，在 `result` 类型时停止
- 多轮对话很自然——只需交替调用 `send()` / `stream()`
- V2 不在内部调用 V1 的 `query()`——两者独立创建 Transport + Query

### 对比表

| 方面 | V1 | V2 |
|------|----|----|
| `isSingleUserTurn` | 字符串 prompt 时为 `true` | 始终为 `false` |
| 多轮对话 | 需要管理 `AsyncIterable` | 只需调用 `send()`/`stream()` |
| stdin 生命周期 | 第一个结果后自动关闭 | 直到 `close()` 才关闭 |
| Agent 循环 | 相同的 `EZ()` | 相同的 `EZ()` |
| 停止条件 | 相同 | 相同 |
| 会话持久化 | 必须向新 `query()` 传递 `resume` | 通过会话对象内置 |
| API 稳定性 | 稳定 | 不稳定预览（`unstable_v2_*` 前缀） |

**关键发现：回合行为零差异。** 两者使用相同的 CLI 进程、相同的 `EZ()` 递归生成器和相同的决策逻辑。

## 钩子事件

```typescript
type HookEvent =
  | 'PreToolUse'         // 工具执行前
  | 'PostToolUse'        // 工具成功执行后
  | 'PostToolUseFailure' // 工具执行失败后
  | 'Notification'       // 通知消息
  | 'UserPromptSubmit'   // 用户提示提交
  | 'SessionStart'       // 会话开始（启动/恢复/清除/压缩）
  | 'SessionEnd'         // 会话结束
  | 'Stop'               // Agent 停止
  | 'SubagentStart'      // 子 agent 生成
  | 'SubagentStop'       // 子 agent 停止
  | 'PreCompact'         // 对话压缩前
  | 'PermissionRequest'; // 正在请求权限
```

### 钩子配置

```typescript
interface HookCallbackMatcher {
  matcher?: string;      // 可选的工具名称匹配器
  hooks: HookCallback[];
}

type HookCallback = (
  input: HookInput,
  toolUseID: string | undefined,
  options: { signal: AbortSignal }
) => Promise<HookJSONOutput>;
```

### 钩子返回值

```typescript
type HookJSONOutput = AsyncHookJSONOutput | SyncHookJSONOutput;

type AsyncHookJSONOutput = { async: true; asyncTimeout?: number };

type SyncHookJSONOutput = {
  continue?: boolean;
  suppressOutput?: boolean;
  stopReason?: string;
  decision?: 'approve' | 'block';
  systemMessage?: string;
  reason?: string;
  hookSpecificOutput?:
    | { hookEventName: 'PreToolUse'; permissionDecision?: 'allow' | 'deny' | 'ask'; updatedInput?: Record<string, unknown> }
    | { hookEventName: 'UserPromptSubmit'; additionalContext?: string }
    | { hookEventName: 'SessionStart'; additionalContext?: string }
    | { hookEventName: 'PostToolUse'; additionalContext?: string };
};
```

### 子 Agent 钩子（来自 sdk.d.ts）

```typescript
type SubagentStartHookInput = BaseHookInput & {
  hook_event_name: 'SubagentStart';
  agent_id: string;
  agent_type: string;
};

type SubagentStopHookInput = BaseHookInput & {
  hook_event_name: 'SubagentStop';
  stop_hook_active: boolean;
  agent_id: string;
  agent_transcript_path: string;
  agent_type: string;
};

// BaseHookInput = { session_id, transcript_path, cwd, permission_mode? }
```

## Query 接口方法

`Query` 对象 (sdk.d.ts:931)。官方文档列出了这些公共方法：

```typescript
interface Query extends AsyncGenerator<SDKMessage, void> {
  interrupt(): Promise<void>;                     // 停止当前执行（仅流式输入模式）
  rewindFiles(userMessageUuid: string): Promise<void>; // 恢复文件到消息时的状态（需要 enableFileCheckpointing）
  setPermissionMode(mode: PermissionMode): Promise<void>; // 更改权限（仅流式输入模式）
  setModel(model?: string): Promise<void>;        // 更改模型（仅流式输入模式）
  setMaxThinkingTokens(max: number | null): Promise<void>; // 更改思考 token（仅流式输入模式）
  supportedCommands(): Promise<SlashCommand[]>;   // 可用的斜杠命令
  supportedModels(): Promise<ModelInfo[]>;         // 可用的模型
  mcpServerStatus(): Promise<McpServerStatus[]>;  // MCP 服务器连接状态
  accountInfo(): Promise<AccountInfo>;             // 已认证用户信息
}
```

在 sdk.d.ts 中找到但不在官方文档中（可能是内部的）：
- `streamInput(stream)` — 流式传输额外用户消息
- `close()` — 强制结束查询
- `setMcpServers(servers)` — 动态添加/移除 MCP 服务器

## 沙箱配置

```typescript
type SandboxSettings = {
  enabled?: boolean;
  autoAllowBashIfSandboxed?: boolean;
  excludedCommands?: string[];
  allowUnsandboxedCommands?: boolean;
  network?: {
    allowLocalBinding?: boolean;
    allowUnixSockets?: string[];
    allowAllUnixSockets?: boolean;
    httpProxyPort?: number;
    socksProxyPort?: number;
  };
  ignoreViolations?: {
    file?: string[];
    network?: string[];
  };
};
```

当 `allowUnsandboxedCommands` 为 true 时，模型可以在 Bash 工具输入中设置 `dangerouslyDisableSandbox: true`，这将回退到 `canUseTool` 权限处理程序。

## MCP 服务器辅助工具

### tool()

使用 Zod schema 创建类型安全的 MCP 工具定义：

```typescript
function tool<Schema extends ZodRawShape>(
  name: string,
  description: string,
  inputSchema: Schema,
  handler: (args: z.infer<ZodObject<Schema>>, extra: unknown) => Promise<CallToolResult>
): SdkMcpToolDefinition<Schema>
```

### createSdkMcpServer()

创建进程内 MCP 服务器（我们使用 stdio 以便子 agent 继承）：

```typescript
function createSdkMcpServer(options: {
  name: string;
  version?: string;
  tools?: Array<SdkMcpToolDefinition<any>>;
}): McpSdkServerConfigWithInstance
```

## 内部参考

### 关键混淆标识符 (sdk.mjs)

| 混淆名 | 用途 |
|--------|------|
| `s_` | V1 `query()` 导出 |
| `e_` | `unstable_v2_createSession` |
| `Xx` | `unstable_v2_resumeSession` |
| `Qx` | `unstable_v2_prompt` |
| `U9` | V2 Session 类（`send`/`stream`/`close`） |
| `XX` | ProcessTransport（生成 cli.js） |
| `$X` | Query 类（JSON-line 路由，异步迭代器） |
| `QX` | AsyncQueue（输入流缓冲区） |

### 关键混淆标识符 (cli.js)

| 混淆名 | 用途 |
|--------|------|
| `EZ` | 核心递归 agent 循环（异步生成器） |
| `_t4` | 停止钩子处理器（无 tool_use 块时运行） |
| `PU1` | 流式工具执行器（API 响应期间并行） |
| `TP6` | 标准工具执行器（API 响应之后） |
| `GU1` | 单个工具执行器 |
| `lTq` | SDK 会话运行器（直接调用 EZ） |
| `bd1` | stdin 读取器（来自传输的 JSON-lines） |
| `mW1` | Anthropic API 流式调用器 |

## 关键文件

- `sdk.d.ts` — 所有类型定义（1777 行）
- `sdk-tools.d.ts` — 工具输入 schema
- `sdk.mjs` — SDK 运行时（混淆，376KB）
- `cli.js` — CLI 可执行文件（混淆，作为子进程运行）
