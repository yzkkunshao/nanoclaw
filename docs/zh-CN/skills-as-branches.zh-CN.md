# Skills 作为分支

## 概述

本文档涵盖**功能型 skills** —— 通过 git 分支合并添加功能的 skills。这是最复杂的 skill 类型，也是扩展 NanoClaw 的主要方式。

NanoClaw 共有四种类型的 skills。完整分类请参阅 [CONTRIBUTING.md](../CONTRIBUTING.md)：

| 类型 | 位置 | 工作方式 |
|------|------|----------|
| **功能型**（本文档） | `.claude/skills/` + `skill/*` 分支 | SKILL.md 包含指令；代码在分支上，通过 `git merge` 应用 |
| **工具型** | `.claude/skills/<name>/` 含代码文件 | 自包含工具；代码在 skill 目录中，安装时复制到正确位置 |
| **运营型** | `main` 上的 `.claude/skills/` | 纯指令工作流（setup、debug、update） |
| **容器型** | `container/skills/` | 运行时加载到 agent 容器中 |

---

功能型 skills 作为上游仓库的 git 分支分发。应用 skill 就是 `git merge`。更新核心也是 `git merge`。一切都是标准 git。

这取代了之前的 `skills-engine/` 系统（三向文件合并、`.nanoclaw/` 状态、manifest 文件、重放、备份/恢复），改为纯 git 操作和 Claude 进行冲突解决。

## 工作原理

### 仓库结构

上游仓库（`qwibitai/nanoclaw`）维护：

- `main` — 核心 NanoClaw（无 skill 代码）
- `skill/discord` — main + Discord 集成
- `skill/telegram` — main + Telegram 集成
- `skill/slack` — main + Slack 集成
- `skill/gmail` — main + Gmail 集成
- 等等。

每个 skill 分支包含该 skill 的所有代码更改：新文件、修改的源文件、更新的 `package.json` 依赖、`.env.example` 新增项——一切。没有 manifest，没有结构化操作，没有单独的 `add/` 和 `modify/` 目录。

### Skill 发现和安装

Skills 分为两类：

**运营型 skills**（在 `main` 上，始终可用）：
- `/setup`、`/debug`、`update-nanoclaw`、`/customize`、`/update-skills`
- 这些是纯指令的 SKILL.md 文件——没有代码更改，只是工作流
- 在 `main` 上的 `.claude/skills/` 中，立即可供每个用户使用

**功能型 skills**（在市场中，按需安装）：
- `/add-discord`、`/add-telegram`、`/add-slack`、`/add-gmail` 等
- 每个都有包含设置指令的 SKILL.md 和包含代码的对应 `skill/*` 分支
- 在市场仓库（`qwibitai/nanoclaw-skills`）中

用户不直接与市场交互。运营型 skills `/setup` 和 `/customize` 透明地处理插件安装：

```bash
# Claude 在后台运行此命令——用户看不到
claude plugin install nanoclaw-skills@nanoclaw-skills --scope project
```

Skills 在 `claude plugin install` 后热加载——无需重启。这意味着 `/setup` 可以安装市场插件，然后立即运行任何功能型 skill，全部在一个会话中完成。

### 选择性 skill 安装

`/setup` 询问用户想要哪些频道，然后只提供相关的 skills：

1. "你想使用哪些消息频道？" → Discord、Telegram、Slack、WhatsApp
2. 用户选择 Telegram → Claude 安装插件并运行 `/add-telegram`
3. Telegram 设置完成后："想为 Telegram 添加 Agent Swarm 支持吗？" → 提供 `/add-telegram-swarm`
4. "想启用社区 skills 吗？" → 安装社区市场插件

依赖型 skills（如 `telegram-swarm` 依赖 `telegram`）只在父 skill 安装后才提供。`/customize` 遵循相同的模式进行设置后的添加。

### 市场配置

NanoClaw 的 `.claude/settings.json` 注册官方市场：

```json
{
  "extraKnownMarketplaces": {
    "nanoclaw-skills": {
      "source": {
        "source": "github",
        "repo": "qwibitai/nanoclaw-skills"
      }
    }
  }
}
```

市场仓库使用 Claude Code 的插件结构：

```
qwibitai/nanoclaw-skills/
  .claude-plugin/
    marketplace.json              # 插件目录
  plugins/
    nanoclaw-skills/              # 捆绑所有官方 skills 的单个插件
      .claude-plugin/
        plugin.json               # 插件 manifest
      skills/
        add-discord/
          SKILL.md                # 设置指令；步骤 1 是"合并分支"
        add-telegram/
          SKILL.md
        add-slack/
          SKILL.md
        ...
```

多个 skills 捆绑在一个插件中——安装 `nanoclaw-skills` 使所有功能型 skills 立即可用。各个 skills 不需要单独安装。

每个 SKILL.md 告诉 Claude 合并对应的 skill 分支作为步骤 1，然后引导交互式设置（环境变量、bot 创建等）。

### 应用 skill

用户运行 `/add-discord`（通过市场发现）。Claude 遵循 SKILL.md：

1. `git fetch upstream skill/discord`
2. `git merge upstream/skill/discord`
3. 交互式设置（创建 bot、获取 token、配置环境变量等）

或手动：

```bash
git fetch upstream skill/discord
git merge upstream/skill/discord
```

### 应用多个 skills

```bash
git merge upstream/skill/discord
git merge upstream/skill/telegram
```

Git 处理组合。如果两个 skills 修改了相同的行，这是真正的冲突，由 Claude 解决。

### 更新核心

```bash
git fetch upstream main
git merge upstream/main
```

由于 skill 分支与 main 保持前向合并（见 CI 部分），用户已合并的 skill 更改和上游更改有正确的共同祖先。

### 检查 skill 更新

之前合并了 skill 分支的用户可以检查更新。对于每个 `upstream/skill/*` 分支，检查该分支是否有不在用户 HEAD 中的提交：

```bash
git fetch upstream
for branch in $(git branch -r | grep 'upstream/skill/'); do
  # 检查用户是否在某个时刻合并了这个 skill
  merge_base=$(git merge-base HEAD "$branch" 2>/dev/null) || continue
  # 检查 skill 分支是否有用户没有的新提交
  if ! git merge-base --is-ancestor "$branch" HEAD 2>/dev/null; then
    echo "$branch 有可用更新"
  fi
done
```

这不需要任何状态——它使用 git 历史来确定之前合并了哪些 skills 以及它们是否有新提交。

此逻辑有两种可用方式：
- 内置于 `/update-nanoclaw` —— 合并 main 后，可选检查 skill 更新
- 独立的 `/update-skills` —— 独立检查和合并 skill 更新

### 冲突解决

在任何合并步骤中，可能会出现冲突。Claude 解决它们——读取冲突文件，理解双方的意图，并产生正确的结果。这使得分支方法在大规模上可行：以前需要人工判断的冲突解决现在自动化了。

### Skill 依赖

有些 skills 依赖其他 skills。例如，`skill/telegram-swarm` 需要 `skill/telegram`。依赖的 skill 分支从其父 skill 分支创建，而不是从 `main`。

这意味着 `skill/telegram-swarm` 包含 telegram 的所有更改加上它自己的新增。当用户合并 `skill/telegram-swarm` 时，他们同时获得两者——无需单独合并 telegram。

依赖关系在 git 历史中是隐式的——`git merge-base --is-ancestor` 确定一个 skill 分支是否是另一个的祖先。不需要单独的依赖文件。

### 卸载 skill

```bash
# 找到合并提交
git log --merges --oneline | grep discord

# 还原它
git revert -m 1 <merge-commit>
```

这创建一个新提交来撤销 skill 的更改。Claude 可以处理整个流程。

如果用户在合并后修改了 skill 的代码（自定义更改），还原可能会冲突——Claude 解决它。

如果用户以后想重新应用该 skill，他们需要先还原还原（git 将还原的更改视为"已应用并撤销"）。Claude 也处理这个。

## CI：保持 Skill 分支最新

GitHub Action 在每次推送到 `main` 时运行：

1. 列出所有 `skill/*` 分支
2. 对每个 skill 分支，将 `main` 合并到其中（前向合并，不是 rebase）
3. 在合并结果上运行构建和测试
4. 如果测试通过，推送更新的 skill 分支
5. 如果 skill 失败（冲突、构建错误、测试失败），创建 GitHub issue 供手动解决

**为什么前向合并而不是 rebase：**
- 不需要 force push——为已合并该 skill 的用户保留历史
- 用户可以重新合并 skill 分支以获取 skill 更新（错误修复、改进）
- Git 在整个合并图中有正确的共同祖先

**为什么这能扩展：** 对于几百个 skills 和每天几次 main 提交，CI 成本微不足道。Haiku 快速且便宜。一两年前不可行的方法现在变得实用，因为 Claude 可以大规模解决冲突。

## 安装流程

### 新用户（推荐）

1. 在 GitHub 上 Fork `qwibitai/nanoclaw`（点击 Fork 按钮）
2. 克隆你的 fork：
   ```bash
   git clone https://github.com/<you>/nanoclaw.git
   cd nanoclaw
   ```
3. 运行 Claude Code：
   ```bash
   claude
   ```
4. 运行 `/setup` —— Claude 处理依赖、认证、容器设置、服务配置，如果不存在则添加 `upstream` remote

推荐 Fork，因为它为用户提供了一个推送自定义的 remote。仅克隆适合试用，但不提供远程备份。

### 从克隆迁移的现有用户

之前运行 `git clone https://github.com/qwibitai/nanoclaw.git` 并有本地自定义的用户：

1. 在 GitHub 上 Fork `qwibitai/nanoclaw`
2. 重新路由 remotes：
   ```bash
   git remote rename origin upstream
   git remote add origin https://github.com/<you>/nanoclaw.git
   git push --force origin main
   ```
   `--force` 是必要的，因为新的 fork 的 main 在上游最新处，但用户想要他们的（可能落后的）版本。Fork 刚创建，没有什么可丢失的。
3. 从此，`origin` = 他们的 fork，`upstream` = qwibitai/nanoclaw

### 从旧 skills engine 迁移的现有用户

之前通过 `skills-engine/` 系统应用 skills 的用户在他们的代码树中有 skill 代码，但没有指向 skill 分支的合并提交。Git 不知道这些更改来自 skill，所以在上面合并 skill 分支会冲突或重复。

**对于今后新的 skills：** 正常合并 skill 分支即可。没问题。

**对于现有的旧 engine skills**，两种迁移路径：

**选项 A：逐 skill 重新应用（保留你的 fork）**
1. 对于每个旧 engine skill：识别并还原旧更改，然后重新合并 skill 分支
2. Claude 协助识别要还原的内容和解决任何冲突
3. 自定义修改（非 skill 更改）被保留

**选项 B：全新开始（最干净）**
1. 从上游创建新 fork
2. 合并你想要的 skill 分支
3. 手动重新应用你的自定义（非 skill）更改
4. Claude 通过对比旧 fork 和新 fork 来识别自定义更改

在两种情况下：
- 删除 `.nanoclaw/` 目录（不再需要）
- `skills-engine/` 代码将在所有 skills 迁移后从上游移除
- `/update-skills` 只跟踪通过分支合并应用的 skills——旧 engine skills 不会出现在更新检查中

## 用户工作流

### 自定义更改

用户在自己的 main 分支上直接进行自定义更改。这是标准的 fork 工作流——他们的 `main` 就是他们的自定义版本。

```bash
# 进行更改
vim src/config.ts
git commit -am "将触发词更改为 @Bob"
git push origin main
```

自定义更改、skills 和核心更新都在他们的 main 分支上共存。Git 在每个合并步骤处理三向合并，因为它可以通过合并历史追溯共同祖先。

### 应用 skill

在 Claude Code 中运行 `/add-discord`（通过市场插件发现），或手动：

```bash
git fetch upstream skill/discord
git merge upstream/skill/discord
# 按设置说明进行配置
git push origin main
```

如果用户在合并 skill 分支时落后于上游的 main，合并可能也会引入一些核心更改（因为 skill 分支与 main 保持前向合并）。这通常没问题——他们获得所有内容的兼容版本。

### 更新核心

```bash
git fetch upstream main
git merge upstream/main
git push origin main
```

这与现有的 `/update-nanoclaw` skill 的合并路径相同。

### 更新 skills

运行 `/update-skills` 或让 `/update-nanoclaw` 在核心更新后检查。对于每个之前合并的、有新提交的 skill 分支，Claude 提供合并更新。

### 向上游贡献

想向上游提交 PR 的用户：

```bash
git fetch upstream main
git checkout -b my-fix upstream/main
# 进行更改
git push origin my-fix
# 从 my-fix 到 qwibitai/nanoclaw:main 创建 PR
```

标准的 fork 贡献工作流。他们的自定义更改留在他们的 main 上，不会泄漏到 PR 中。

## 贡献 Skill

以下流程适用于**功能型 skills**（基于分支的）。对于工具型 skills（自包含工具）和容器型 skills，贡献者在 PR 中直接将文件添加到 `.claude/skills/<name>/` 或 `container/skills/<name>/`——无需提取分支。所有 skill 类型请参阅 [CONTRIBUTING.md](../CONTRIBUTING.md)。

### 贡献者流程（功能型 skills）

1. Fork `qwibitai/nanoclaw`
2. 从 `main` 创建分支
3. 进行代码更改（新频道文件、修改的集成点、更新的 package.json、.env.example 新增项等）
4. 向 `main` 开启 PR

贡献者开启一个普通的 PR——他们不需要知道 skill 分支或市场仓库。他们只需进行代码更改并提交。

### 维护者流程

当 skill PR 被审查和批准时：

1. 从 PR 的提交创建 `skill/<name>` 分支：
   ```bash
   git fetch origin pull/<PR_NUMBER>/head:skill/<name>
   git push origin skill/<name>
   ```
2. Force push 到贡献者的 PR 分支，替换为单个添加贡献者到 `CONTRIBUTORS.md` 的提交（移除所有代码更改）
3. 将精简的 PR 合并到 `main`（只是贡献者添加）
4. 将 skill 的 SKILL.md 添加到市场仓库（`qwibitai/nanoclaw-skills`）

这样：
- 贡献者获得合并信用（他们的 PR 被合并了）
- 他们被维护者自动添加到 CONTRIBUTORS.md
- skill 分支从他们的工作创建
- `main` 保持干净（无 skill 代码）
- 贡献者只需做一件事：开启带有代码更改的 PR

**注意：** 来自 fork 的 GitHub PR 默认勾选"允许维护者编辑"，所以维护者可以推送到贡献者的 PR 分支。

### Skill SKILL.md

贡献者可以可选地提供 SKILL.md（在 PR 中或单独提供）。它放入市场仓库并包含：

1. 前置元数据（名称、描述、触发器）
2. 步骤 1：合并 skill 分支
3. 步骤 2-N：交互式设置（创建 bot、获取 token、配置环境变量、验证）

如果贡献者没有提供 SKILL.md，维护者根据 PR 编写。

## 社区市场

任何人都可以维护自己的带有 skill 分支的 fork 和自己的市场仓库。这使社区驱动的 skill 生态系统成为可能，无需对上游仓库的写入权限。

### 工作方式

社区贡献者：

1. 维护 NanoClaw 的一个 fork（如 `alice/nanoclaw`）
2. 在其 fork 上创建 `skill/*` 分支，包含其自定义 skills
3. 创建市场仓库（如 `alice/nanoclaw-skills`），包含 `.claude-plugin/marketplace.json` 和插件结构

### 添加社区市场

如果社区贡献者受信任，他们可以开启 PR 将其市场添加到 NanoClaw 的 `.claude/settings.json`：

```json
{
  "extraKnownMarketplaces": {
    "nanoclaw-skills": {
      "source": {
        "source": "github",
        "repo": "qwibitai/nanoclaw-skills"
      }
    },
    "alice-nanoclaw-skills": {
      "source": {
        "source": "github",
        "repo": "alice/nanoclaw-skills"
      }
    }
  }
}
```

一旦合并，所有 NanoClaw 用户自动发现社区市场以及官方市场。

### 安装社区 skills

`/setup` 和 `/customize` 询问用户是否想启用社区 skills。如果是，Claude 通过 `claude plugin install` 安装社区市场插件：

```bash
claude plugin install alice-skills@alice-nanoclaw-skills --scope project
```

社区 skills 热加载并立即可用——无需重启。依赖型 skills 只在其前提条件满足后才提供（如社区 Telegram 附加组件只在 Telegram 安装后）。

用户也可以通过 `/plugin` 手动浏览和安装社区插件。

### 此系统的特性

- **无需守门。** 任何人可以在其 fork 上创建 skills 而无需许可。他们只需要批准才能列在自动发现的市场中。
- **多个市场共存。** 用户在 `/plugin` 中看到所有受信任市场的 skills。
- **社区 skills 使用相同的合并模式。** SKILL.md 只需指向不同的 remote：
  ```bash
  git remote add alice https://github.com/alice/nanoclaw.git
  git fetch alice skill/my-cool-feature
  git merge alice/skill/my-cool-feature
  ```
- **用户也可以手动添加市场。** 即使未列在 settings.json 中，用户可以运行 `/plugin marketplace add alice/nanoclaw-skills` 从任何来源发现 skills。
- **CI 是每个 fork 独立的。** 每个社区维护者运行自己的 CI 来保持其 skill 分支前向合并。他们可以使用与上游仓库相同的 GitHub Action。

## Flavors

Flavor 是 NanoClaw 的精选 fork——skills、自定义更改和配置的组合，为特定用例量身定制（如"NanoClaw for Sales"、"NanoClaw Minimal"、"NanoClaw for Developers"）。

### 创建 flavor

1. Fork `qwibitai/nanoclaw`
2. 合并你想要的 skills
3. 进行自定义更改（触发词、提示、集成等）
4. 你的 fork 的 `main` 就是该 flavor

### 安装 flavor

在 `/setup` 期间，在任何配置发生之前，用户可以选择 flavors。设置 skill 从仓库读取 `flavors.yaml`（随上游一起提供，始终最新）并呈现选项：

AskUserQuestion: "从 flavor 开始还是默认 NanoClaw？"
- 默认 NanoClaw
- NanoClaw for Sales — Gmail + Slack + CRM（由 alice 维护）
- NanoClaw Minimal — 仅 Telegram，轻量级（由 bob 维护）

如果选择了 flavor：

```bash
git remote add <flavor-name> https://github.com/alice/nanoclaw.git
git fetch <flavor-name> main
git merge <flavor-name>/main
```

然后设置正常继续（依赖、认证、容器、服务）。

**此选择仅在全新 fork 时提供**——当用户的 main 与上游的 main 匹配或接近且没有本地提交时。如果 `/setup` 检测到显著的本地更改（在现有安装上重新运行设置），它跳过 flavor 选择并直接进入配置。

安装后，用户的 fork 有三个 remotes：
- `origin` — 他们的 fork（推送自定义到这里）
- `upstream` — `qwibitai/nanoclaw`（核心更新）
- `<flavor-name>` — flavor fork（flavor 更新）

### 更新 flavor

```bash
git fetch <flavor-name> main
git merge <flavor-name>/main
```

Flavor 维护者保持其 fork 更新（合并上游、更新 skills）。用户像拉取核心更新一样拉取 flavor 更新。

### Flavors 注册表

`flavors.yaml` 在上游仓库中：

```yaml
flavors:
  - name: NanoClaw for Sales
    repo: alice/nanoclaw
    description: Gmail + Slack + CRM 集成，每日管线摘要
    maintainer: alice

  - name: NanoClaw Minimal
    repo: bob/nanoclaw
    description: 仅 Telegram，无容器开销
    maintainer: bob
```

任何人可以 PR 添加他们的 flavor。该文件在 `/setup` 运行时本地可用，因为它是克隆仓库的一部分。

### 可发现性

- **设置期间** — flavor 选择作为初始设置流程的一部分提供
- **`/browse-flavors` skill** — 随时读取 `flavors.yaml` 并呈现选项
- **GitHub topics** — flavor forks 可以用 `nanoclaw-flavor` 标签标记以提高可搜索性
- **Discord / 网站** — 社区策划的列表

## 迁移

从旧 skills engine 到分支的迁移已完成。所有功能型 skills 现在位于 `skill/*` 分支上，skills engine 已被移除。

### Skill 分支

| 分支 | 基于分支 | 描述 |
|------|----------|------|
| `skill/whatsapp` | `main` | WhatsApp 频道 |
| `skill/telegram` | `main` | Telegram 频道 |
| `skill/slack` | `main` | Slack 频道 |
| `skill/discord` | `main` | Discord 频道 |
| `skill/gmail` | `main` | Gmail 频道 |
| `skill/voice-transcription` | `skill/whatsapp` | OpenAI Whisper 语音转录 |
| `skill/image-vision` | `skill/whatsapp` | 图片附件处理 |
| `skill/pdf-reader` | `skill/whatsapp` | PDF 附件读取 |
| `skill/local-whisper` | `skill/voice-transcription` | 本地 whisper.cpp 转录 |
| `skill/ollama-tool` | `main` | Ollama MCP 服务器用于本地模型 |
| `skill/apple-container` | `main` | Apple Container 运行时 |
| `skill/reactions` | `main` | WhatsApp 表情回应 |

### 已移除的内容

- `skills-engine/` 目录（整个引擎）
- `scripts/apply-skill.ts`、`scripts/uninstall-skill.ts`、`scripts/rebase.ts`
- `scripts/fix-skill-drift.ts`、`scripts/validate-all-skills.ts`
- `.github/workflows/skill-drift.yml`、`.github/workflows/skill-pr.yml`
- 所有 skill 目录中的 `add/`、`modify/`、`tests/` 和 `manifest.yaml`
- `.nanoclaw/` 状态目录

运营型 skills（`setup`、`debug`、`update-nanoclaw`、`customize`、`update-skills`）保留在 `main` 的 `.claude/skills/` 中。

## 变更内容

### README 快速开始

之前：
```bash
git clone https://github.com/qwibitai/NanoClaw.git
cd NanoClaw
claude
```

之后：
```
1. Fork qwibitai/nanoclaw on GitHub
2. git clone https://github.com/<you>/nanoclaw.git
3. cd nanoclaw
4. claude
5. /setup
```

### Setup skill (`/setup`)

设置流程的更新：

- 检查 `upstream` remote 是否存在；如果不存在，添加：`git remote add upstream https://github.com/qwibitai/nanoclaw.git`
- 检查 `origin` 是否指向用户的 fork（而非 qwibitai）。如果指向 qwibitai，引导他们完成 fork 迁移。
- **安装市场插件：** `claude plugin install nanoclaw-skills@nanoclaw-skills --scope project` —— 使所有功能型 skills 可用（热加载，无需重启）
- **询问要添加哪些频道：** 呈现频道选项（Discord、Telegram、Slack、WhatsApp、Gmail），为选定的频道运行对应的 `/add-*` skills
- **提供依赖型 skills：** 频道设置完成后，提供相关的附加功能（如 Telegram 后的 Agent Swarm，WhatsApp 后的语音转录）
- **可选启用社区市场：** 询问用户是否想要社区 skills，也安装那些市场插件

### `.claude/settings.json`

市场配置，使官方市场自动注册：

```json
{
  "extraKnownMarketplaces": {
    "nanoclaw-skills": {
      "source": {
        "source": "github",
        "repo": "qwibitai/nanoclaw-skills"
      }
    }
  }
}
```

### main 上的 skills 目录

`main` 上的 `.claude/skills/` 目录仅保留运营型 skills（setup、debug、update-nanoclaw、customize、update-skills）。功能型 skills（add-discord、add-telegram 等）在市场仓库中，在 `/setup` 或 `/customize` 期间通过 `claude plugin install` 安装。

### Skills engine 移除

以下可以移除：

- `skills-engine/` — 整个目录（apply、merge、replay、state、backup 等）
- `scripts/apply-skill.ts`
- `scripts/uninstall-skill.ts`
- `scripts/fix-skill-drift.ts`
- `scripts/validate-all-skills.ts`
- `.nanoclaw/` — 状态目录
- 所有 skill 目录中的 `add/` 和 `modify/` 子目录
- `main` 上 `.claude/skills/` 中的功能型 skill SKILL.md 文件（它们现在在市场中）

运营型 skills（`setup`、`debug`、`update-nanoclaw`、`customize`、`update-skills`）保留在 `main` 的 `.claude/skills/` 中。

### 新基础设施

- **市场仓库**（`qwibitai/nanoclaw-skills`）—— 捆绑所有功能型 skill 的 SKILL.md 文件的单个 Claude Code 插件
- **CI GitHub Action** —— 每次推送到 `main` 时前向合并 `main` 到所有 `skill/*` 分支，使用 Claude (Haiku) 解决冲突
- **`/update-skills` skill** —— 使用 git 历史检查并应用 skill 分支更新
- **`CONTRIBUTORS.md`** —— 跟踪 skill 贡献者

### Update skill (`/update-nanoclaw`)

基于分支的方法使更新 skill 更简单。旧 skills engine 需要在合并核心更新后重放所有已应用的 skills——那个步骤完全消失了。Skill 更改已在用户的 git 历史中，所以 `git merge upstream/main` 就能工作。

**保持不变的部分：**
- 预检（干净的工作树、upstream remote）
- 备份分支 + 标签
- 预览（git log、git diff、文件分组）
- 合并/cherry-pick/rebase 选项
- 冲突预览（干运行合并）
- 冲突解决
- 构建 + 测试验证
- 回滚说明

**移除的部分：**
- Skill 重放步骤（旧 skills engine 在核心更新后重应用 skills 所需）
- 重新运行结构化操作（npm 依赖、环境变量——这些现在是 git 历史的一部分）

**新增的部分：**
- 结尾的可选步骤："检查 skill 更新？"，运行 `/update-skills` 逻辑
- 这检查之前合并的 skill 分支是否有新提交（skill 本身的错误修复、改进——不只是来自 main 的前向合并）

**为什么用户在核心更新后不需要重新合并 skills：**
当用户合并 skill 分支时，这些更改成为其 git 历史的一部分。当他们后来合并 `upstream/main` 时，git 执行正常的三向合并——他们代码树中的 skill 更改不受影响，只有核心更改被引入。前向合并 CI 确保 skill 分支与最新 main 保持兼容，但这适用于全新应用该 skill 的新用户。已合并该 skill 的现有用户无需做任何事。

用户只有在 skill 本身被更新时（不只是与 main 前向合并）才需要重新合并 skill 分支。`/update-skills` 检查检测到这一点。

## Discord 公告

### 面向现有用户

> **Skills 现在是 git 分支**
>
> 我们简化了 NanoClaw 中 skills 的工作方式。Skills 不再使用自定义 skills engine，现在是你合并的 git 分支。
>
> **这对你的意义：**
> - 应用 skill：`git fetch upstream skill/discord && git merge upstream/skill/discord`
> - 更新核心：`git fetch upstream main && git merge upstream/main`
> - 检查 skill 更新：`/update-skills`
> - 不再有 `.nanoclaw/` 状态目录或 skills engine
>
> **我们现在推荐 fork 而不是克隆。** 这为你提供一个推送自定义的 remote。
>
> **如果你目前有一个带本地更改的克隆**，迁移到 fork：
> 1. 在 GitHub 上 Fork `qwibitai/nanoclaw`
> 2. 运行：
>    ```
>    git remote rename origin upstream
>    git remote add origin https://github.com/<you>/nanoclaw.git
>    git push --force origin main
>    ```
>    即使你落后很多——只需推送你当前的状态。
>
> **如果你之前通过旧系统应用了 skills**，你的代码更改已经在你的工作树中——无需重做。你可以删除 `.nanoclaw/` 目录。未来的 skills 和更新使用基于分支的方法。
>
> **发现 skills：** Skills 现在通过 Claude Code 的插件市场提供。在 Claude Code 中运行 `/plugin` 来浏览和安装可用的 skills。

### 面向 skill 贡献者

> **贡献 skills**
>
> 贡献 skill：
> 1. Fork `qwibitai/nanoclaw`
> 2. 从 `main` 创建分支并进行你的代码更改
> 3. 开启一个普通的 PR
>
> 就是这样。我们将从你的 PR 创建 `skill/<name>` 分支，将你添加到 CONTRIBUTORS.md，并将 SKILL.md 添加到市场。CI 自动使用 Claude 解决任何冲突，保持 skill 分支与 `main` 前向合并。
>
> **想运行自己的 skill 市场？** 在你的 fork 上维护 skill 分支并创建市场仓库。开启 PR 将其添加到 NanoClaw 的自动发现市场——或用户可以通过 `/plugin marketplace add` 手动添加。
