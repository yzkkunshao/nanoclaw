# NanoClaw 规格说明

一个支持多频道的个人 Claude 助手，具有每对话持久化记忆、定时任务和容器隔离的 agent 执行能力。

---

## 目录

1. [架构](#架构)
2. [架构：频道系统](#架构频道系统)
3. [文件夹结构](#文件夹结构)
4. [配置](#配置)
5. [记忆系统](#记忆系统)
6. [会话管理](#会话管理)
7. [消息流](#消息流)
8. [命令](#命令)
9. [定时任务](#定时任务)
10. [MCP 服务器](#mcp-服务器)
11. [部署](#部署)
12. [安全注意事项](#安全注意事项)

---

## 架构

```
┌──────────────────────────────────────────────────────────────────────┐
│                        宿主机 (macOS / Linux)                         │
│                     (主 Node.js 进程)                                 │
├──────────────────────────────────────────────────────────────────────┤
│                                                                       │
│  ┌──────────────────┐                  ┌────────────────────┐        │
│  │ 频道             │─────────────────▶│   SQLite 数据库    │        │
│  │ (启动时          │◀────────────────│   (messages.db)    │        │
│  │  自注册)         │  存储/发送       └─────────┬──────────┘        │
│  └──────────────────┘                            │                   │
│                                                   │                   │
│         ┌─────────────────────────────────────────┘                   │
│         │                                                             │
│         ▼                                                             │
│  ┌──────────────────┐    ┌──────────────────┐    ┌───────────────┐   │
│  │  消息循环        │    │  调度器循环      │    │  IPC 监听器    │   │
│  │  (轮询 SQLite)   │    │  (检查任务)      │    │  (基于文件)    │   │
│  └────────┬─────────┘    └────────┬─────────┘    └───────────────┘   │
│           │                       │                                   │
│           └───────────┬───────────┘                                   │
│                       │ 生成容器                                      │
│                       ▼                                               │
├──────────────────────────────────────────────────────────────────────┤
│                     容器 (Linux 虚拟机)                                │
├──────────────────────────────────────────────────────────────────────┤
│  ┌──────────────────────────────────────────────────────────────┐    │
│  │                    AGENT RUNNER                               │    │
│  │                                                                │    │
│  │  工作目录: /workspace/group (从宿主机挂载)                     │    │
│  │  卷挂载:                                                      │    │
│  │    • groups/{name}/ → /workspace/group                        │    │
│  │    • groups/global/ → /workspace/global/ (非 main 群组)       │    │
│  │    • data/sessions/{group}/.claude/ → /home/node/.claude/      │    │
│  │    • 额外目录 → /workspace/extra/*                            │    │
│  │                                                                │    │
│  │  工具 (所有群组):                                              │    │
│  │    • Bash (安全 - 在容器中沙箱化!)                            │    │
│  │    • Read, Write, Edit, Glob, Grep (文件操作)                 │    │
│  │    • WebSearch, WebFetch (网络访问)                            │    │
│  │    • agent-browser (浏览器自动化)                              │    │
│  │    • mcp__nanoclaw__* (通过 IPC 的调度器工具)                 │    │
│  │                                                                │    │
│  └──────────────────────────────────────────────────────────────┘    │
│                                                                       │
└───────────────────────────────────────────────────────────────────────┘
```

### 技术栈

| 组件 | 技术 | 用途 |
|------|------|------|
| 频道系统 | 频道注册表 (`src/channels/registry.ts`) | 频道在启动时自注册 |
| 消息存储 | SQLite (better-sqlite3) | 存储消息以供轮询 |
| 容器运行时 | 容器 (Linux 虚拟机) | agent 执行的隔离环境 |
| Agent | @anthropic-ai/claude-agent-sdk (0.2.29) | 运行带工具和 MCP 服务器的 Claude |
| 浏览器自动化 | agent-browser + Chromium | 网页交互和截图 |
| 运行时 | Node.js 20+ | 路由和调度的宿主进程 |

---

## 架构：频道系统

核心不内置任何频道——每个频道（WhatsApp、Telegram、Slack、Discord、Gmail）作为 [Claude Code skill](https://code.claude.com/docs/en/skills) 安装，将频道代码添加到你的 fork 中。频道在启动时自注册；已安装但缺少凭证的频道会发出 WARN 日志并被跳过。

### 系统图

```mermaid
graph LR
    subgraph 频道["频道"]
        WA[WhatsApp]
        TG[Telegram]
        SL[Slack]
        DC[Discord]
        New["其他频道 (Signal, Gmail...)"]
    end

    subgraph 编排器["编排器 — index.ts"]
        ML[消息循环]
        GQ[群组队列]
        RT[路由器]
        TS[任务调度器]
        DB[(SQLite)]
    end

    subgraph 执行["容器执行"]
        CR[容器运行器]
        LC["Linux 容器"]
        IPC[IPC 监听器]
    end

    WA & TG & SL & DC & New -->|onMessage| ML
    ML --> GQ
    GQ -->|并发| CR
    CR --> LC
    LC -->|文件系统 IPC| IPC
    IPC -->|任务和消息| RT
    RT -->|Channel.sendMessage| 频道
    TS -->|到期任务| CR

    DB <--> ML
    DB <--> TS
```

### 频道注册表

频道系统建立在 `src/channels/registry.ts` 中的工厂注册表上：

```typescript
export type ChannelFactory = (opts: ChannelOpts) => Channel | null;

const registry = new Map<string, ChannelFactory>();

export function registerChannel(name: string, factory: ChannelFactory): void {
  registry.set(name, factory);
}

export function getChannelFactory(name: string): ChannelFactory | undefined {
  return registry.get(name);
}

export function getRegisteredChannelNames(): string[] {
  return [...registry.keys()];
}
```

每个工厂接收 `ChannelOpts`（`onMessage`、`onChatMetadata` 和 `registeredGroups` 的回调），如果该频道的凭证未配置则返回 `null`，否则返回 `Channel` 实例。

### 频道接口

每个频道实现此接口（定义在 `src/types.ts` 中）：

```typescript
interface Channel {
  name: string;
  connect(): Promise<void>;
  sendMessage(jid: string, text: string): Promise<void>;
  isConnected(): boolean;
  ownsJid(jid: string): boolean;
  disconnect(): Promise<void>;
  setTyping?(jid: string, isTyping: boolean): Promise<void>;
  syncGroups?(force: boolean): Promise<void>;
}
```

### 自注册模式

频道使用桶导入（barrel-import）模式进行自注册：

1. 每个 channel skill 在 `src/channels/` 中添加一个文件（如 `whatsapp.ts`、`telegram.ts`），在模块加载时调用 `registerChannel()`：

   ```typescript
   // src/channels/whatsapp.ts
   import { registerChannel, ChannelOpts } from './registry.js';

   export class WhatsAppChannel implements Channel { /* ... */ }

   registerChannel('whatsapp', (opts: ChannelOpts) => {
     // 如果缺少凭证则返回 null
     if (!existsSync(authPath)) return null;
     return new WhatsAppChannel(opts);
   });
   ```

2. 桶文件 `src/channels/index.ts` 导入所有频道模块，触发注册：

   ```typescript
   import './whatsapp.js';
   import './telegram.js';
   // ... 每个 skill 在此添加其导入
   ```

3. 启动时，编排器（`src/index.ts`）循环遍历已注册的频道并连接返回有效实例的频道：

   ```typescript
   for (const name of getRegisteredChannelNames()) {
     const factory = getChannelFactory(name);
     const channel = factory?.(channelOpts);
     if (channel) {
       await channel.connect();
       channels.push(channel);
     }
   }
   ```

### 关键文件

| 文件 | 用途 |
|------|------|
| `src/channels/registry.ts` | 频道工厂注册表 |
| `src/channels/index.ts` | 触发频道自注册的桶导入 |
| `src/types.ts` | `Channel` 接口、`ChannelOpts`、消息类型 |
| `src/index.ts` | 编排器——实例化频道，运行消息循环 |
| `src/router.ts` | 查找 JID 的所属频道，格式化消息 |

### 添加新频道

要添加新频道，贡献一个 skill 到 `.claude/skills/add-<name>/`，需要：

1. 添加实现 `Channel` 接口的 `src/channels/<name>.ts` 文件
2. 在模块加载时调用 `registerChannel(name, factory)`
3. 如果凭证缺失，从工厂返回 `null`
4. 在 `src/channels/index.ts` 中添加导入行

参阅现有 skills（`/add-whatsapp`、`/add-telegram`、`/add-slack`、`/add-discord`、`/add-gmail`）了解模式。

---

## 文件夹结构

```
nanoclaw/
├── CLAUDE.md                      # Claude Code 的项目上下文
├── docs/
│   ├── SPEC.md                    # 本规格说明文档
│   ├── REQUIREMENTS.md            # 架构决策
│   └── SECURITY.md                # 安全模型
├── README.md                      # 用户文档
├── package.json                   # Node.js 依赖
├── tsconfig.json                  # TypeScript 配置
├── .mcp.json                      # MCP 服务器配置（参考）
├── .gitignore
│
├── src/
│   ├── index.ts                   # 编排器：状态、消息循环、agent 调用
│   ├── channels/
│   │   ├── registry.ts            # 频道工厂注册表
│   │   └── index.ts               # 频道自注册的桶导入
│   ├── ipc.ts                     # IPC 监听器和任务处理
│   ├── router.ts                  # 消息格式化和出站路由
│   ├── config.ts                  # 配置常量
│   ├── types.ts                   # TypeScript 接口（包括 Channel）
│   ├── logger.ts                  # Pino 日志设置
│   ├── db.ts                      # SQLite 数据库初始化和查询
│   ├── group-queue.ts             # 带全局并发限制的每群组队列
│   ├── mount-security.ts          # 容器挂载允许列表验证
│   ├── whatsapp-auth.ts           # 独立的 WhatsApp 认证
│   ├── task-scheduler.ts          # 定时任务到期时运行
│   └── container-runner.ts        # 在容器中生成 agent
│
├── container/
│   ├── Dockerfile                 # 容器镜像（以 'node' 用户运行，包含 Claude Code CLI）
│   ├── build.sh                   # 容器镜像构建脚本
│   ├── agent-runner/              # 在容器内运行的代码
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts           # 入口点（查询循环、IPC 轮询、会话恢复）
│   │       └── ipc-mcp-stdio.ts   # 基于 stdio 的 MCP 服务器，用于宿主通信
│   └── skills/
│       └── agent-browser.md       # 浏览器自动化 skill
│
├── dist/                          # 编译后的 JavaScript (gitignored)
│
├── .claude/
│   └── skills/
│       ├── setup/SKILL.md              # /setup - 首次安装
│       ├── customize/SKILL.md          # /customize - 添加功能
│       ├── debug/SKILL.md              # /debug - 容器调试
│       ├── add-telegram/SKILL.md       # /add-telegram - Telegram 频道
│       ├── add-gmail/SKILL.md          # /add-gmail - Gmail 集成
│       ├── add-voice-transcription/    # /add-voice-transcription - Whisper
│       ├── x-integration/SKILL.md      # /x-integration - X/Twitter
│       ├── convert-to-apple-container/ # /convert-to-apple-container - Apple Container 运行时
│       └── add-parallel/SKILL.md       # /add-parallel - 并行 agent
│
├── groups/
│   ├── CLAUDE.md                  # 全局记忆（所有群组读取）
│   ├── {channel}_main/             # Main 控制频道（如 whatsapp_main/）
│   │   ├── CLAUDE.md              # Main 频道记忆
│   │   └── logs/                  # 任务执行日志
│   └── {channel}_{group-name}/    # 每群组文件夹（注册时创建）
│       ├── CLAUDE.md              # 群组特定记忆
│       ├── logs/                  # 此群组的任务日志
│       └── *.md                   # agent 创建的文件
│
├── store/                         # 本地数据 (gitignored)
│   ├── auth/                      # WhatsApp 认证状态
│   └── messages.db                # SQLite 数据库（消息、聊天、定时任务、任务运行日志、注册群组、会话、路由器状态）
│
├── data/                          # 应用状态 (gitignored)
│   ├── sessions/                  # 每群组会话数据（.claude/ 目录和 JSONL 记录）
│   ├── env/env                    # .env 副本用于容器挂载
│   └── ipc/                       # 容器 IPC（messages/、tasks/）
│
├── logs/                          # 运行时日志 (gitignored)
│   ├── nanoclaw.log               # 宿主机 stdout
│   └── nanoclaw.error.log         # 宿主机 stderr
│   # 注意：每个容器的日志在 groups/{folder}/logs/container-*.log
│
└── launchd/
    └── com.nanoclaw.plist         # macOS 服务配置
```

---

## 配置

配置常量在 `src/config.ts` 中：

```typescript
import path from 'path';

export const ASSISTANT_NAME = process.env.ASSISTANT_NAME || 'Andy';
export const POLL_INTERVAL = 2000;
export const SCHEDULER_POLL_INTERVAL = 60000;

// 路径为绝对路径（容器挂载所需）
const PROJECT_ROOT = process.cwd();
export const STORE_DIR = path.resolve(PROJECT_ROOT, 'store');
export const GROUPS_DIR = path.resolve(PROJECT_ROOT, 'groups');
export const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');

// 容器配置
export const CONTAINER_IMAGE = process.env.CONTAINER_IMAGE || 'nanoclaw-agent:latest';
export const CONTAINER_TIMEOUT = parseInt(process.env.CONTAINER_TIMEOUT || '1800000', 10); // 默认 30 分钟
export const IPC_POLL_INTERVAL = 1000;
export const IDLE_TIMEOUT = parseInt(process.env.IDLE_TIMEOUT || '1800000', 10); // 30 分钟 — 最后结果后保持容器存活
export const MAX_CONCURRENT_CONTAINERS = Math.max(1, parseInt(process.env.MAX_CONCURRENT_CONTAINERS || '5', 10) || 5);

export const TRIGGER_PATTERN = new RegExp(`^@${ASSISTANT_NAME}\\b`, 'i');
```

**注意：** 路径必须是绝对路径，以便容器卷挂载正常工作。

### 容器配置

群组可以通过 SQLite `registered_groups` 表中的 `containerConfig`（以 JSON 存储在 `container_config` 列中）挂载额外目录。示例注册：

```typescript
setRegisteredGroup("1234567890@g.us", {
  name: "Dev Team",
  folder: "whatsapp_dev-team",
  trigger: "@Andy",
  added_at: new Date().toISOString(),
  containerConfig: {
    additionalMounts: [
      {
        hostPath: "~/projects/webapp",
        containerPath: "webapp",
        readonly: false,
      },
    ],
    timeout: 600000,
  },
});
```

文件夹名称遵循 `{channel}_{group-name}` 约定（如 `whatsapp_family-chat`、`telegram_dev-team`）。Main 群组在注册时设置 `isMain: true`。

额外挂载出现在容器内的 `/workspace/extra/{containerPath}`。

**挂载语法注意：** 读写挂载使用 `-v host:container`，但只读挂载需要 `--mount "type=bind,source=...,target=...,readonly"`（`:ro` 后缀可能不适用于所有运行时）。

### Claude 认证

在项目根目录的 `.env` 文件中配置认证。两个选项：

**选项 1：Claude 订阅 (OAuth token)**
```bash
CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-...
```
如果你已登录 Claude Code，可以从 `~/.claude/.credentials.json` 中提取 token。

**选项 2：按量付费 API Key**
```bash
ANTHROPIC_API_KEY=sk-ant-api03-...
```

只有认证变量（`CLAUDE_CODE_OAUTH_TOKEN` 和 `ANTHROPIC_API_KEY`）从 `.env` 中提取并写入 `data/env/env`，然后挂载到容器的 `/workspace/env-dir/env` 并由入口脚本 source。这确保 `.env` 中的其他环境变量不会暴露给 agent。这个变通方案是必要的，因为某些容器运行时在使用 `-i`（带管道 stdin 的交互模式）时会丢失 `-e` 环境变量。

### 更改助手名称

设置 `ASSISTANT_NAME` 环境变量：

```bash
ASSISTANT_NAME=Bot npm start
```

或编辑 `src/config.ts` 中的默认值。这会更改：
- 触发模式（消息必须以 `@YourName` 开头）
- 响应前缀（自动添加 `YourName:`）

### launchd 中的占位符值

包含 `{{PLACEHOLDER}}` 值的文件需要配置：
- `{{PROJECT_ROOT}}` - nanoclaw 安装的绝对路径
- `{{NODE_PATH}}` - node 二进制文件路径（通过 `which node` 检测）
- `{{HOME}}` - 用户主目录

---

## 记忆系统

NanoClaw 使用基于 CLAUDE.md 文件的层级记忆系统。

### 记忆层级

| 层级 | 位置 | 读取者 | 写入者 | 用途 |
|------|------|--------|--------|------|
| **全局** | `groups/CLAUDE.md` | 所有群组 | 仅 Main | 偏好、事实、所有对话共享的上下文 |
| **群组** | `groups/{name}/CLAUDE.md` | 该群组 | 该群组 | 群组特定上下文、对话记忆 |
| **文件** | `groups/{name}/*.md` | 该群组 | 该群组 | 对话期间创建的笔记、研究、文档 |

### 记忆如何工作

1. **Agent 上下文加载**
   - Agent 以 `cwd` 设置为 `groups/{group-name}/` 运行
   - Claude Agent SDK 配置 `settingSources: ['project']` 自动加载：
     - `../CLAUDE.md`（父目录 = 全局记忆）
     - `./CLAUDE.md`（当前目录 = 群组记忆）

2. **写入记忆**
   - 当用户说"记住这个"时，agent 写入 `./CLAUDE.md`
   - 当用户说"全局记住这个"时（仅 main 频道），agent 写入 `../CLAUDE.md`
   - Agent 可以在群组文件夹中创建 `notes.md`、`research.md` 等文件

3. **Main 频道特权**
   - 只有"main"群组（自聊）可以写入全局记忆
   - Main 可以管理注册群组并为任何群组安排任务
   - Main 可以为任何群组配置额外的目录挂载
   - 所有群组都有 Bash 访问权限（安全，因为在容器中运行）

---

## 会话管理

会话实现对话连续性——Claude 记住你讨论过什么。

### 会话如何工作

1. 每个群组有一个存储在 SQLite 中的会话 ID（`sessions` 表，以 `group_folder` 为键）
2. 会话 ID 传递给 Claude Agent SDK 的 `resume` 选项
3. Claude 以完整上下文继续对话
4. 会话记录存储为 `data/sessions/{group}/.claude/` 中的 JSONL 文件

---

## 消息流

### 入站消息流

```
1. 用户通过任何已连接的频道发送消息
   │
   ▼
2. 频道接收消息（如 WhatsApp 的 Baileys，Telegram 的 Bot API）
   │
   ▼
3. 消息存储在 SQLite 中 (store/messages.db)
   │
   ▼
4. 消息循环轮询 SQLite（每 2 秒）
   │
   ▼
5. 路由器检查：
   ├── chat_jid 是否在注册群组中（SQLite）？→ 否：忽略
   └── 消息是否匹配触发模式？→ 否：存储但不处理
   │
   ▼
6. 路由器补齐对话：
   ├── 获取自上次 agent 交互以来的所有消息
   ├── 带时间戳和发送者名称格式化
   └── 构建包含完整对话上下文的提示
   │
   ▼
7. 路由器调用 Claude Agent SDK：
   ├── cwd: groups/{group-name}/
   ├── prompt: 对话历史 + 当前消息
   ├── resume: session_id（用于连续性）
   └── mcpServers: nanoclaw（调度器）
   │
   ▼
8. Claude 处理消息：
   ├── 读取 CLAUDE.md 文件获取上下文
   └── 按需使用工具（搜索、邮件等）
   │
   ▼
9. 路由器在响应前添加助手名称前缀，并通过所属频道发送
   │
   ▼
10. 路由器更新最后 agent 时间戳并保存会话 ID
```

### 触发词匹配

消息必须以触发模式开头（默认：`@Andy`）：
- `@Andy 今天天气怎么样？` → ✅ 触发 Claude
- `@andy 帮帮我` → ✅ 触发（不区分大小写）
- `嘿 @Andy` → ❌ 忽略（触发词不在开头）
- `怎么样？` → ❌ 忽略（无触发词）

### 对话补齐

当触发消息到达时，agent 接收该聊天中自上次交互以来的所有消息。每条消息带时间戳和发送者名称格式化：

```
[1月31日 下午2:32] John: 大家今晚吃披萨怎么样？
[1月31日 下午2:33] Sarah: 我觉得行
[1月31日 下午2:35] John: @Andy 你推荐什么配料？
```

这让 agent 即使不是每条消息都提到它，也能理解对话上下文。

---

## 命令

### 任何群组中可用的命令

| 命令 | 示例 | 效果 |
|------|------|------|
| `@Assistant [消息]` | `@Andy 今天天气怎么样？` | 与 Claude 对话 |

### 仅 Main 频道可用的命令

| 命令 | 示例 | 效果 |
|------|------|------|
| `@Assistant add group "Name"` | `@Andy add group "Family Chat"` | 注册新群组 |
| `@Assistant remove group "Name"` | `@Andy remove group "Work Team"` | 注销群组 |
| `@Assistant list groups` | `@Andy list groups` | 显示已注册群组 |
| `@Assistant remember [事实]` | `@Andy remember 我喜欢暗色模式` | 添加到全局记忆 |

---

## 定时任务

NanoClaw 有一个内置调度器，以完整 agent 身份在群组上下文中运行任务。

### 调度如何工作

1. **群组上下文**：在群组中创建的任务使用该群组的工作目录和记忆运行
2. **完整 Agent 能力**：定时任务可以访问所有工具（WebSearch、文件操作等）
3. **可选消息发送**：任务可以使用 `send_message` 工具向其群组发送消息，或静默完成
4. **Main 频道特权**：Main 频道可以为任何群组安排任务并查看所有任务

### 调度类型

| 类型 | 值格式 | 示例 |
|------|--------|------|
| `cron` | Cron 表达式 | `0 9 * * 1`（每周一上午 9 点） |
| `interval` | 毫秒 | `3600000`（每小时） |
| `once` | ISO 时间戳 | `2024-12-25T09:00:00Z` |

### 创建任务

```
用户: @Andy 每周一上午 9 点提醒我查看周指标

Claude: [调用 mcp__nanoclaw__schedule_task]
        {
          "prompt": "发送提醒查看周指标。语气要鼓励！",
          "schedule_type": "cron",
          "schedule_value": "0 9 * * 1"
        }

Claude: 搞定！我会在每周一上午 9 点提醒你。
```

### 一次性任务

```
用户: @Andy 今天下午 5 点，给我发一份今天邮件的摘要

Claude: [调用 mcp__nanoclaw__schedule_task]
        {
          "prompt": "搜索今天的邮件，总结重要的，并把摘要发送到群组。",
          "schedule_type": "once",
          "schedule_value": "2024-01-31T17:00:00Z"
        }
```

### 管理任务

从任何群组：
- `@Andy list my scheduled tasks` - 查看此群组的任务
- `@Andy pause task [id]` - 暂停任务
- `@Andy resume task [id]` - 恢复暂停的任务
- `@Andy cancel task [id]` - 删除任务

从 main 频道：
- `@Andy list all tasks` - 查看所有群组的任务
- `@Andy schedule task for "Family Chat": [提示]` - 为其他群组安排任务

---

## MCP 服务器

### NanoClaw MCP（内置）

`nanoclaw` MCP 服务器在每次 agent 调用时动态创建，带有当前群组的上下文。

**可用工具：**
| 工具 | 用途 |
|------|------|
| `schedule_task` | 安排定期或一次性任务 |
| `list_tasks` | 显示任务（群组的任务，或 main 则显示全部） |
| `get_task` | 获取任务详情和运行历史 |
| `update_task` | 修改任务提示或调度 |
| `pause_task` | 暂停任务 |
| `resume_task` | 恢复暂停的任务 |
| `cancel_task` | 删除任务 |
| `send_message` | 通过频道向群组发送消息 |

---

## 部署

NanoClaw 作为单个 macOS launchd 服务运行。

### 启动顺序

当 NanoClaw 启动时，它：
1. **确保容器运行时正在运行** - 必要时自动启动；杀死之前运行中遗留的孤立 NanoClaw 容器
2. 初始化 SQLite 数据库（如果存在 JSON 文件则迁移）
3. 从 SQLite 加载状态（注册群组、会话、路由器状态）
4. **连接频道** — 循环遍历已注册的频道，实例化有凭证的频道，对每个调用 `connect()`
5. 至少一个频道连接后：
   - 启动调度器循环
   - 启动容器消息的 IPC 监听器
   - 用 `processGroupMessages` 设置每群组队列
   - 恢复关机前未处理的消息
   - 启动消息轮询循环

### 服务：com.nanoclaw

**launchd/com.nanoclaw.plist:**
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST//1.0//EN" "...">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.nanoclaw</string>
    <key>ProgramArguments</key>
    <array>
        <string>{{NODE_PATH}}</string>
        <string>{{PROJECT_ROOT}}/dist/index.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>{{PROJECT_ROOT}}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>{{HOME}}/.local/bin:/usr/local/bin:/usr/bin:/bin</string>
        <key>HOME</key>
        <string>{{HOME}}</string>
        <key>ASSISTANT_NAME</key>
        <string>Andy</string>
    </dict>
    <key>StandardOutPath</key>
    <string>{{PROJECT_ROOT}}/logs/nanoclaw.log</string>
    <key>StandardErrorPath</key>
    <string>{{PROJECT_ROOT}}/logs/nanoclaw.error.log</string>
</dict>
</plist>
```

### 管理服务

```bash
# 安装服务
cp launchd/com.nanoclaw.plist ~/Library/LaunchAgents/

# 启动服务
launchctl load ~/Library/LaunchAgents/com.nanoclaw.plist

# 停止服务
launchctl unload ~/Library/LaunchAgents/com.nanoclaw.plist

# 检查状态
launchctl list | grep nanoclaw

# 查看日志
tail -f logs/nanoclaw.log
```

---

## 安全注意事项

### 容器隔离

所有 agent 在容器（轻量级 Linux 虚拟机）中运行，提供：
- **文件系统隔离**：Agent 只能访问挂载的目录
- **安全的 Bash 访问**：命令在容器内运行，不在你的 Mac 上
- **网络隔离**：可按需为每个容器配置
- **进程隔离**：容器进程不影响宿主机
- **非 root 用户**：容器以非特权 `node` 用户运行 (uid 1000)

### Prompt 注入风险

WhatsApp 消息可能包含恶意指令，试图操纵 Claude 的行为。

**缓解措施：**
- 容器隔离限制影响范围
- 只处理已注册的群组
- 需要触发词（减少意外处理）
- Agent 只能访问其群组的挂载目录
- Main 可以按群组配置额外目录
- Claude 内置的安全训练

**建议：**
- 只注册可信群组
- 仔细审查额外的目录挂载
- 定期审查定时任务
- 监控日志中的异常活动

### 凭证存储

| 凭证 | 存储位置 | 备注 |
|------|----------|------|
| Claude CLI 认证 | data/sessions/{group}/.claude/ | 每群组隔离，挂载到 /home/node/.claude/ |
| WhatsApp 会话 | store/auth/ | 自动创建，持续约 20 天 |

### 文件权限

groups/ 文件夹包含个人记忆，应受保护：
```bash
chmod 700 groups/
```

---

## 故障排除

### 常见问题

| 问题 | 原因 | 解决方案 |
|------|------|----------|
| 消息无响应 | 服务未运行 | 检查 `launchctl list \| grep nanoclaw` |
| "Claude Code process exited with code 1" | 容器运行时启动失败 | 检查日志；NanoClaw 自动启动容器运行时但可能失败 |
| "Claude Code process exited with code 1" | 会话挂载路径错误 | 确保挂载到 `/home/node/.claude/` 而不是 `/root/.claude/` |
| 会话不连续 | 会话 ID 未保存 | 检查 SQLite：`sqlite3 store/messages.db "SELECT * FROM sessions"` |
| 会话不连续 | 挂载路径不匹配 | 容器用户是 `node`，HOME=/home/node；会话必须在 `/home/node/.claude/` |
| "QR code expired" | WhatsApp 会话过期 | 删除 store/auth/ 并重启 |
| "No groups registered" | 未添加群组 | 在 main 中使用 `@Andy add group "Name"` |

### 日志位置

- `logs/nanoclaw.log` - stdout
- `logs/nanoclaw.error.log` - stderr

### 调试模式

手动运行以获取详细输出：
```bash
npm run dev
# 或
node dist/index.js
```
