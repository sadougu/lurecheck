# AGENTS.md

Guidance for contributors and coding agents working in `lurecheck`.

## Project Overview

- `src/` — TypeScript ESM source code for the CLI, MCP server, Claude Code hook, and lure detection rules.
- `test/` — Vitest test suite and recorded API fixtures (`test/fixtures/`).
- `eval/` — Evaluation runner and sample lists.
- `scripts/` — Build helper scripts (`scripts/copy-plugin-dist.mjs`).
- `plugin/` — Claude Code plugin assets. `plugin/dist/` is intentionally committed to git because Claude Code marketplace installs execute `${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs` directly without running `npm install`, and is excluded from Biome checks.

## Plugin Bundle (`plugin/dist`)

Whenever source files change, run `npm run build` and commit the regenerated `plugin/dist` artifacts. CI verifies that `npm run build` introduces no uncommitted drift in `plugin/dist` and smoke-tests both `dist/cli.mjs` and `plugin/dist/cli.mjs`.

## Local CI Verification

Run these commands from the repository root before opening or updating a pull request (matching `.github/workflows/ci.yml`):

```bash
# Static linting (Biome)
npm run lint

# Check code formatting without modifying files (Biome)
npm run format:check

# Auto-format code to canonical Biome style
npm run format

# TypeScript typechecking
npm run typecheck

# Run the Vitest test suite
npm test

# Build dist/ and sync plugin/dist/
npm run build

# Verify committed plugin/dist has no uncommitted drift
git status --porcelain plugin/dist
git diff --exit-code -- plugin/dist

# Smoke test both bundled CLIs
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

`git status --porcelain plugin/dist` must produce no output and `git diff --exit-code -- plugin/dist` must exit `0`.

## Code Style & Guardrails

- Linting and formatting are enforced with `@biomejs/biome` configured in `biome.json`.
- Run `npm run format` to apply canonical formatting before committing, then verify `npm run lint` and `npm run format:check` both exit with code `0`.
- Keep zero runtime `dependencies` in `package.json` — development tooling belongs in `devDependencies`.
- Do not modify `package.json` `files` publish rules without ensuring internal configs (`biome.json`, `AGENTS.md`) remain excluded from the npm tarball (`npm pack --dry-run`).
- If you modify `src/`, run `npm run build` so `plugin/dist/` stays in sync with `dist/`.
