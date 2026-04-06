# 分支与 Fork 维护指南

## 结构

**`qwibitai/nanoclaw`**（上游）—— 核心 engine，包含 skill 定义（`.claude/skills/`）。`main` 上无频道代码。

**频道 forks**（`nanoclaw-whatsapp`、`nanoclaw-telegram`、`nanoclaw-slack` 等）——每个 fork = 上游 + 一个频道的代码。用户克隆上游，然后合并 fork 到他们的克隆中以添加频道。

**上游的 `skill/*` 和 `feat/*` 分支** —— 添加与频道无关的功能（如 `skill/compact`、`skill/apple-container`）。用户将这些分支合并到他们的克隆中以添加功能。与 fork 重复的频道特定 skill 分支（如 `skill/whatsapp`、`skill/telegram`）已弃用。

## 用户如何添加功能

```
用户克隆上游 main
  ├── 合并 nanoclaw-whatsapp fork  → 添加 WhatsApp
  ├── 合并 skill/compact 分支      → 添加 /compact 命令
  └── 合并 skill/apple-container   → 切换到 Apple Container
```

## 合并方向

```
上游 main ──→ 频道 forks     (前向合并以保持 forks 同步)
上游 main ──→ skill 分支     (前向合并以保持分支同步)
```

Fork 和 skill 分支承载已应用的代码更改。用户将它们合并到自己的克隆/fork 中以添加功能。它们永远不会被合并回上游 `main`。

## 前向合并流程

```bash
# 在你的本地 nanoclaw 检出中
git checkout main && git pull

# 对于 fork：
git fetch nanoclaw-whatsapp
git checkout -B whatsapp-merge nanoclaw-whatsapp/main
git merge main
# 解决冲突（见下文）
# 移除仅上游的工作流（每次合并都会重新添加，因为 main 有它们）：
git rm .github/workflows/bump-version.yml .github/workflows/update-tokens.yml 2>/dev/null
git push nanoclaw-whatsapp HEAD:main
git checkout main && git branch -D whatsapp-merge

# 对于 skill 分支：
git checkout -B skill/compact origin/skill/compact
git merge main
# 解决冲突（见下文）
git push origin skill/compact
git checkout main && git branch -D skill/compact
```

## 冲突解决

每次都是相同的文件冲突：

| 文件 | 解决方式 |
|------|----------|
| `package.json` | 采用 main 的版本 + 保留 fork/分支特定的依赖 |
| `package-lock.json` | `git checkout main -- package-lock.json && npm install` |
| `.env.example` | 合并：main 的条目 + fork/分支特定的条目 |
| `repo-tokens/badge.svg` | 采用 main 的版本（自动生成） |

源代码更改（如 `src/types.ts`、`src/index.ts`）通常自动合并成功，但如果双方修改了相同的行可能会冲突。**每次前向合并后始终构建和测试** —— 自动合并的代码可能存在静默错误（如引用了重命名的函数或使用了已移除的参数），即使 git 报告没有冲突。

## 何时进行前向合并

在任何修改共享文件（`package.json`、`src/index.ts`、`CLAUDE.md` 等）的 main 更改之后。小而频繁的合并 = 琐碎的冲突。大而不频繁的合并 = 痛苦的。

## Fork 设置

创建新的频道 fork 时：

1. Fork `nanoclaw` 到 `nanoclaw-{channel}`
2. 移除仅上游的工作流：`bump-version.yml`、`update-tokens.yml`
3. 添加频道代码、依赖、环境变量
4. 立即前向合并 main 以建立干净的基线

## 依赖

Fork 和分支在上游的依赖之上添加自己的依赖。当上游添加或删除依赖时，在下次前向合并后验证 fork/分支仍然能构建——传递性依赖更改可能破坏下游代码。
