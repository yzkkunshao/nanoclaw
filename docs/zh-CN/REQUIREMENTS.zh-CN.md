# NanoClaw 需求文档

项目创建者的原始需求和设计决策。

---

## 为什么存在这个项目

这是一个轻量级、安全的 OpenClaw（原名 ClawBot）替代方案。那个项目变成了一个庞然大物——4-5 个不同的进程运行不同的网关，无尽的配置文件，无尽的集成。它是一个安全噩梦，agent 不在隔离进程中运行；到处都是试图防止 agent 访问不该访问的系统部分的漏洞百出的权宜之计。任何人都无法真正理解整个代码库。运行它基本就是在赌博。

NanoClaw 在没有那些混乱的情况下提供了核心功能。

---

## 设计理念

### 小到可以理解

整个代码库应该是你可以阅读和理解的。一个 Node.js 进程。少量源文件。没有微服务，没有消息队列，没有抽象层。

### 通过真正的隔离实现安全

不依赖应用级别的权限系统来防止 agent 访问资源，agent 运行在真正的 Linux 容器中。隔离在操作系统级别。agent 只能看到显式挂载的内容。Bash 访问是安全的，因为命令在容器内运行，而不是在你的 Mac 上。

### 为个人用户构建

这不是一个框架或平台。它是适合每个用户确切需求的软件。你 fork 仓库，添加你想要的频道（WhatsApp、Telegram、Discord、Slack、Gmail），最终得到做你所需之事的干净代码。

### 定制 = 代码修改

没有配置文件的蔓延。如果你想要不同的行为，修改代码。代码库足够小，这样做是安全且实用的。极少量的东西（如触发词）在配置中。其他一切——只需修改代码来做你想做的事。

### AI 原生开发

我不需要安装向导——Claude Code 指导设置。我不需要监控仪表板——我问 Claude Code 发生了什么。我不需要精心设计的日志 UI——我让 Claude 读日志。我不需要调试工具——我描述问题，Claude 修复它。

代码库假设你有一个 AI 协作者。它不需要过度自文档化或自调试，因为 Claude 始终在那里。

### Skills 优于 Features

当人们贡献时，他们不应该"在 WhatsApp 旁边添加 Telegram 支持"。他们应该贡献一个像 `/add-telegram` 这样的 skill，它能转换代码库。用户 fork 仓库，运行 skill 进行定制，最终得到做他们所需之事的干净代码——而不是一个试图同时支持所有人用例的臃肿系统。

---

## RFS（Skills 请求）

我们希望看到有人贡献的 skills：

### 通讯频道
- `/add-signal` - 添加 Signal 作为频道
- `/add-matrix` - 添加 Matrix 集成

> **注意：** Telegram、Slack、Discord、Gmail 和 Apple Container skills 已存在。完整列表请参阅 [skills 文档](https://docs.nanoclaw.dev/integrations/skills-system)。

---

## 愿景

一个通过消息访问的个人 Claude 助手，最少自定义代码。

**核心组件：**
- **Claude Agent SDK** 作为核心 agent
- **容器** 用于隔离的 agent 执行（Linux 虚拟机）
- **多频道消息**（WhatsApp、Telegram、Discord、Slack、Gmail）——只添加你需要的频道
- **持久化记忆** 每个对话和全局
- **定时任务** 运行 Claude 并可以回发消息
- **网络访问** 用于搜索和浏览
- **浏览器自动化** 通过 agent-browser

**实现方式：**
- 使用现有工具（频道库、Claude Agent SDK、MCP 服务器）
- 最少的胶水代码
- 尽可能使用基于文件的系统（CLAUDE.md 用于记忆，文件夹用于群组）

---

## 架构决策

### 消息路由
- 路由器监听已连接的频道并根据配置路由消息
- 只处理来自已注册群组的消息
- 触发词：`@Andy` 前缀（不区分大小写），可通过 `ASSISTANT_NAME` 环境变量配置
- 未注册的群组被完全忽略

### 记忆系统
- **每群组记忆**：每个群组有自己的文件夹和 `CLAUDE.md`
- **全局记忆**：根目录 `CLAUDE.md` 被所有群组读取，但只能从"main"（自聊）写入
- **文件**：群组可以在其文件夹中创建/读取文件并引用它们
- Agent 在群组的文件夹中运行，自动继承两个 CLAUDE.md 文件

### 会话管理
- 每个群组维护一个对话会话（通过 Claude Agent SDK）
- 当上下文过长时会自动压缩，保留关键信息

### 容器隔离
- 所有 agent 在容器（轻量级 Linux 虚拟机）中运行
- 每次 agent 调用会生成一个带有挂载目录的容器
- 容器提供文件系统隔离——agent 只能看到挂载的路径
- Bash 访问是安全的，因为命令在容器内运行，而不是在宿主机上
- 通过 agent-browser 在容器中使用 Chromium 进行浏览器自动化

### 定时任务
- 用户可以从任何群组要求 Claude 安排定期或一次性任务
- 任务在创建它们的群组上下文中作为完整 agent 运行
- 任务可以访问所有工具包括 Bash（在容器中是安全的）
- 任务可以选择通过 `send_message` 工具向其群组发送消息，或静默完成
- 任务运行记录在数据库中，包含持续时间和结果
- 调度类型：cron 表达式、间隔（毫秒）或一次性（ISO 时间戳）
- 从 main：可以为任何群组安排任务，查看/管理所有任务
- 从其他群组：只能管理该群组的任务

### 群组管理
- 新群组通过 main 频道显式添加
- 群组在 SQLite 中注册（通过 main 频道或 IPC `register_group` 命令）
- 每个群组在 `groups/` 下获得一个专用文件夹
- 群组可以通过 `containerConfig` 挂载额外目录

### Main 频道特权
- Main 频道是管理员/控制群组（通常是自聊）
- 可以写入全局记忆（`groups/CLAUDE.md`）
- 可以为任何群组安排任务
- 可以查看和管理所有群组的任务
- 可以为任何群组配置额外的目录挂载

---

## 集成点

### 频道
- WhatsApp (baileys)、Telegram (grammy)、Discord (discord.js)、Slack (@slack/bolt)、Gmail (googleapis)
- 每个频道位于单独的 fork 仓库中，通过 skills 添加（例如 `/add-whatsapp`、`/add-telegram`）
- 消息存储在 SQLite 中，由路由器轮询
- 频道在启动时自注册——未配置的频道会被跳过并发出警告

### 调度器
- 内置调度器在宿主机上运行，生成容器执行任务
- 自定义 `nanoclaw` MCP 服务器（在容器内）提供调度工具
- 工具：`schedule_task`、`list_tasks`、`pause_task`、`resume_task`、`cancel_task`、`send_message`
- 任务存储在 SQLite 中，带运行历史
- 调度器循环每分钟检查到期任务
- 任务在容器化的群组上下文中执行 Claude Agent SDK

### 网络访问
- 内置 WebSearch 和 WebFetch 工具
- 标准 Claude Agent SDK 功能

### 浏览器自动化
- agent-browser CLI 在容器中使用 Chromium
- 基于快照的交互，使用元素引用（@e1、@e2 等）
- 截图、PDF、视频录制
- 认证状态持久化

---

## 设置与定制

### 理念
- 最少的配置文件
- 设置和定制通过 Claude Code 完成
- 用户克隆仓库并运行 Claude Code 进行配置
- 每个用户获得匹配其确切需求的自定义设置

### Skills
- `/setup` - 安装依赖、配置频道、启动服务
- `/customize` - 用于添加功能的通用 skill
- `/update-nanoclaw` - 拉取上游更改，与自定义合并

### 部署
- 运行在 macOS (launchd)、Linux (systemd) 或 Windows (WSL2)
- 单个 Node.js 进程处理一切

---

## 个人配置（参考）

这些是创建者的设置，存储在此供参考：

- **触发词**：`@Andy`（不区分大小写）
- **响应前缀**：`Andy:`
- **人设**：默认 Claude（无自定义个性）
- **Main 频道**：自聊（在 WhatsApp 中给自己发消息）

---

## 项目名称

**NanoClaw** —— 源自 Clawdbot（现 OpenClaw）的引用。
