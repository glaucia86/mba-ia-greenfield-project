---
trigger: always_on
description: 'Claude Code → Devin CLI compatibility layer for the project AI foundation'
---

# Claude Code → Devin CLI Compatibility

The project's AI foundation (skills, sub-agents, rules, MCP, hooks) was authored for Claude Code. This repository also runs it under Devin CLI. This rule maps every Claude Code convention to its Devin CLI equivalent so the planning/implementation workflow (`/research` → `/plan-context` → `/plan-validate` ↔ `/plan-resolve` → `/plan-build` → `/implement`) behaves the same in both tools.

## Where Each Piece Lives

| Claude Code | Devin CLI | Notes |
|---|---|---|
| `CLAUDE.md`, `nestjs-project/CLAUDE.md` | Read natively | Canonical project instructions — no copy needed |
| `.claude/skills/*/SKILL.md` | Read natively as `/<skill>` slash commands | `disable-model-invocation: true` is honored (user-invoked only) |
| `.claude/agents/*.md` | Mirrored in `.devin/agents/*.md` | Body identical; frontmatter `tools:` → `allowed-tools:` |
| `.claude/rules/*.md` | Mirrored in `.devin/rules/*.md` | Body identical; frontmatter `paths:` → `trigger: glob` + `globs:` |
| `.mcp.json` (`postgres`, `context7`) | Read natively | Shared by both tools |
| `.claude/settings.json` → `UserPromptSubmit` hook | `.devin/hooks.v1.json` | Devin also runs the Claude hook, but ignores its plain-text stdout; the port emits the same reminder as JSON `additionalContext` |

`.claude/` is the canonical source. When an agent or rule changes, update both copies (body must stay identical; only the frontmatter differs).

## Tool Name Mapping

Skills and sub-agents reference Claude Code tool names. Use the Devin CLI equivalent:

| Claude Code | Devin CLI |
|---|---|
| `Agent` tool with `subagent_type: <name>` | `run_subagent` with `profile: <name>` (profiles defined in `.devin/agents/`). Put the skill's input contract (mode, identifier, NN, slug…) in `task`. |
| Several `Agent` calls "in parallel, in a single message" | Launch each as a background `run_subagent` in the same turn, then collect each result with `read_subagent` (`block: true`) |
| `AskUserQuestion` | `ask_user_question` (1–4 questions, 2–4 options each; unavailable inside subagents) |
| `Read` / `Write` / `Edit` | `read` / `write` / `edit` |
| `Grep` | `grep` |
| `Glob` | `find_file_by_name` |
| `Bash` | `exec` |
| `TodoWrite` | `todo_write` |
| `WebSearch` / `WebFetch` | `web_search` / `webfetch` |
| `Skill` tool | `skill` |
| `mcp__context7__resolve-library-id` / `mcp__context7__query-docs` | `mcp_call_tool` with `server_name: context7` and `tool_name: resolve-library-id` / `query-docs` (run `mcp_list_tools` for `context7` first) |
| `mcp__plugin_figma_figma__*` | Not configured — only needed by frontend screen-inventory work |

## Behavioral Equivalences

- A skill's "abort with an explicit next command" contract is unchanged: print the exact `/command args` the user must run next.
- Sub-agents are read-only (`allowed-tools: read, grep, glob`) exactly as in Claude Code; they return distilled output and never write artifacts.
- Library documentation lookups mandated by `CLAUDE.md` go through the `context7` MCP server above.
