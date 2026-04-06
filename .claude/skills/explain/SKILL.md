---
name: explain
description: "Deep explanation of complex code, files, or concepts. Routes to expert agents, uses structural search, generates ASCII architecture diagrams. Triggers on: explain, deep dive, how does X work, architecture, data flow."
allowed-tools: "Read Glob Grep Bash Task"
compatibility: "Uses ast-grep, tokei, rg, fd if available. Falls back to standard tools."
depends-on: []
related-skills: ["structural-search", "code-stats"]
---
# Explain - Deep Code Explanation

Get a comprehensive explanation of code, files, directories, or architectural concepts. Automatically routes to the most relevant expert agent and uses modern CLI tools for analysis.

## CRITICAL: Diagram Format Rules

**NEVER use Mermaid, PlantUML, or any other UML markup language.**
**ALWAYS use plain ASCII art for all diagrams.**

Allowed diagram formats:
- ASCII box-and-arrow diagrams (flowchart, architecture)
- ASCII sequence diagrams (with participant columns)
- ASCII class diagrams (using +, -, # for visibility)
- ASCII tables for structured data

Forbidden formats (never output these):
- ```mermaid ... ```
- ```plantuml ... ```
- ```puml ... ```
- Any other UML/DSL markup language

## Arguments
$ARGUMENTS
- `` - File path, function name, class name, directory, or concept
- `--depth <level>` - Level of detail (default: normal)
- `--focus <area>` - Specific focus area

## Architecture
```
/explain [--depth<level>] [--focus<area>]
|
+-> Step 1: Detect & Classify Target
|   +- File exists? -> Read it
|   +- Function/class? -> ast-grep to find definition
|   +- Directory? -> tokei for overview
|   +- Concept? -> rg search codebase
|
+-> Step 2: Gather Context (parallel)
|   +- structural-search skill -> find usages
|   +- code-stats skill -> assess scope
|   +- Find related: tests, types, docs
|   +- Load: AGENTS.md, CLAUDE.md conventions
|
+-> Step 3: Route to Expert Agent
|   +- .ts/.tsx -> typescript-expert or react-expert
|   +- .py -> python-expert
|   +- .vue -> vue-expert
|   +- .sql/migrations -> postgres-expert
|   +- agents/skills/commands -> claude-architect
|   +- Default -> general-purpose
|   +- All experts preload: debug-ops (systematic analysis)
|
+-> Step 4: Generate Explanation
|   +- Structured markdown with sections
|   +- ASCII art diagrams (flowchart/sequence/class)
|   +- Related code paths as file:line refs
|   +- Design decisions and rationale
|
+-> Step 5: Integrate
+- Offer to save to ARCHITECTURE.md (if significant)
+- Link to /save if working on related task
```

## Execution Steps

### Step 1: Detect Target Type
```bash
# Check if target is a file
test -f "$TARGET" && echo "FILE" && exit
# Check if target is a directory
test -d "$TARGET" && echo "DIRECTORY" && exit
# Otherwise, search for it as a symbol
```

**For files:** Read directly with bat (syntax highlighted) or Read tool.

**For directories:** Get overview with tokei (if available):
```bash
command -v tokei >/dev/null 2>&1 && tokei "$TARGET" --compact || echo "tokei unavailable"
```

**For symbols (function/class):** Find definition with ast-grep:
```bash
# Try ast-grep first (structural)
command -v ast-grep >/dev/null 2>&1 && ast-grep -p "function $TARGET" -p "class $TARGET" -p "def $TARGET"
# Fallback to ripgrep
rg "(?:function|class|def|const|let|var)\\s+$TARGET" --type-add 'code:*.{ts,tsx,js,jsx,py,vue}' -t code
```

### Step 2: Gather Context
Run these in parallel where possible:

**Find usages (structural-search skill):**
```bash
# With ast-grep
ast-grep -p "$TARGET($_)" --json 2>/dev/null | head -20
# Fallback
rg "$TARGET" --type-add 'code:*.{ts,tsx,js,jsx,py,vue}' -t code -l
```

**Find related files:**
```bash
# Tests
fd -e test.ts -e spec.ts -e test.py -e spec.py | xargs rg -l "$TARGET" 2>/dev/null
# Types/interfaces
fd -e d.ts -e types.ts | xargs rg -l "$TARGET" 2>/dev/null
```

**Load project conventions:**
- Read AGENTS.md if exists
- Read CLAUDE.md if exists
- Check for framework-specific patterns

### Step 3: Route to Expert Agent
Determine the best expert based on file extension and content:

| Pattern | Primary Agent | Condition |
|---------|---------------|-----------|
| `.ts` | typescript-expert | No JSX/React imports |
| `.tsx` | react-expert | JSX present |
| `.js`, `.jsx` | javascript-expert | - |
| `.py` | python-expert | - |
| `.vue` | vue-expert | - |
| `.sql`, `migrations/*` | postgres-expert | - |
| `agents/*.md`, `skills/*`, `commands/*` | claude-architect | Claude extensions |
| `*.test.*`, `*.spec.*` | (framework expert) | Route by file type |
| Other | general-purpose | Fallback |

**Invoke via Task tool:**
```
Task tool with subagent_type: "[detected]-expert"
model: "sonnet"
Prompt includes:
- Skill preloading (domain knowledge):
  "First, read this file for systematic analysis methodology:
  - Read: skills/debug-ops/SKILL.md"
- File content
- Related files found
- Project conventions
- Requested depth and focus
```

### Step 4: Generate Explanation
The expert agent produces a structured explanation using **ASCII art diagrams only**.

**Flowchart example (control flow):**
```
+-------+     +----------+     +---------+
| Input | --> | Validate | --> | Process |
+-------+     +----+-----+     +----+----+
                   |                |
                   v                v
              +--------+      +--------+
              | Error  |      | Output |
              +--------+      +--------+
```

**Sequence diagram example (interactions):**
```
Client              Server            Database
  |                    |                  |
  |--- Request ------->|                  |
  |                    |--- Query ------->|
  |                    |                  |
  |                    |<-- Result -------|
  |<-- Response -------|                  |
```

**Class diagram example (structures):**
```
+---------------------------+
|       Component           |
+---------------------------+
| + props: Props            |
| + state: State            |
+---------------------------+
| + render(): JSX           |
| + componentDidMount()     |
| + componentDidUpdate()     |
+---------------------------+
```

**Architecture overview example:**
```
+--------------------------------------------------+
|                   Application                     |
|                                                  |
|  +----------+   +----------+   +----------+      |
|  | Module A |-->| Module B |-->| Module C |      |
|  +----------+   +----------+   +----------+      |
|       |              |              |             |
|       v              v              v             |
|  +------------------------------------------+   |
|  |              Shared Layer                  |   |
|  +------------------------------------------+   |
+--------------------------------------------------+
```

## Depth Modes
| Mode | Output |
|------|--------|
| `--shallow` | Overview paragraph, key exports, no diagram |
| `--normal` | Full explanation with 1 ASCII diagram, main concepts (default) |
| `--deep` | Exhaustive: all internals, edge cases, history, multiple ASCII diagrams |
| `--trace` | Data flow tracing through entire system, ASCII sequence diagrams |

### Shallow Example
```bash
/explain src/auth/token.ts --shallow
```
Output: Single paragraph + exports list.

### Deep Example
```bash
/explain src/core/engine.ts --deep
```
Output: Full internals, algorithm analysis, performance notes, edge cases.

### Trace Example
```bash
/explain handleLogin --trace
```
Output: Traces data flow from entry to database to response.

## Focus Modes
| Mode | What It Analyzes |
|------|------------------|
| `--focus arch` | Module boundaries, layer separation, dependencies |
| `--focus flow` | Data flow, control flow, state changes |
| `--focus deps` | Imports, external dependencies, integrations |
| `--focus api` | Public interface, inputs/outputs, contracts |
| `--focus perf` | Complexity, bottlenecks, optimization opportunities |

## CLI Tool Integration
Commands use modern CLI tools with graceful fallbacks:

| Tool | Purpose | Fallback |
|------|---------|----------|
| `tokei` | Code statistics | Skip stats |
| `ast-grep` | Structural search | `rg` with patterns |
| `bat` | Syntax highlighting | Read tool |
| `rg` | Content search | Grep tool |
| `fd` | File finding | Glob tool |

**Check availability:**
```bash
command -v tokei >/dev/null 2>&1 || echo "tokei not installed - skipping stats"
```

## Usage Examples
```bash
# Explain a file
/explain src/auth/oauth.ts

# Explain a function (finds it automatically)
/explain validateToken

# Explain a directory
/explain src/services/

# Deep dive with architecture focus
/explain src/core/engine.ts --deep --focus arch

# Trace data flow
/explain handleUserLogin --trace

# Quick overview
/explain src/utils/helpers.ts --shallow

# Focus on dependencies
/explain package.json --focus deps
```

## Integration
| Skill/Command | Relationship |
|---------------|--------------|
| `/review` | Review after understanding |
| `/testgen` | Generate tests for explained code |
| `/save` | Save progress if working on related task |

## Persistence
After significant explanations, you may be offered:
```
Would you like to save this explanation?
1. Append to ARCHITECTURE.md
2. Append to AGENTS.md (if conventions-related)
3. Don't save (output only)
```
This keeps valuable architectural knowledge in git-tracked documentation.

## Notes
- Explanations are based on code analysis, not documentation
- Complex systems may need multiple `/explain` calls
- Use `--deep` for unfamiliar codebases
- ASCII diagrams work in any terminal, editor, and markdown renderer
- Expert agents provide framework-specific insights
- NEVER output Mermaid, PlantUML, or any UML markup - use ASCII art only
