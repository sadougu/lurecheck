# Repository Guidelines

## Plugin Bundle (`plugin/dist`)

`plugin/dist` is intentionally committed to git because Claude Code marketplace installs execute `${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs` directly without running `npm install`.

Whenever source files change, run `npm run build` and commit the regenerated `plugin/dist` artifacts. CI verifies that `npm run build` introduces no uncommitted drift in `plugin/dist` and smoke-tests both `dist/cli.mjs` and `plugin/dist/cli.mjs`.

## Local CI Verification

Run these commands from the repository root before opening or updating a pull request:

```bash
npm run lint
npm run typecheck
npm test
npm run build
git status --porcelain plugin/dist
git diff --exit-code -- plugin/dist
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

`git status --porcelain plugin/dist` must produce no output and `git diff --exit-code -- plugin/dist` must exit `0`.

## Pre-Commit Hook

Running `npm install` or `npm ci` inside a git checkout automatically configures `git config core.hooksPath .githooks` via the `prepare` script in `package.json`. On every `git commit`, `.githooks/pre-commit` runs:

1. `npx --no-install biome check --staged --no-errors-on-unmatched --error-on-warnings` (checks formatting, import order, and lint rules on staged files without modifying the working tree)
2. `npm run typecheck`

This catches lint, formatting, and TypeScript errors before commits leave a local clone, and complements—rather than replaces—the full Local CI Verification steps above (`npm test`, `npm run build`, and `plugin/dist` drift checks).

## README Translations

`README.md` is the source. Its translations live in `docs/readme/`; update them together with it. Do not put them next to `README.md`: npm packs every `README.*` file in the root, whatever `files` says, and may show one of them on the package page instead of the English one.

## Formatting and Linting

[Biome](https://biomejs.dev) formats and lints the code; `biome.json` holds the settings. `npm run format` formats files and sorts imports. `npm run lint` checks formatting, import order and lint rules, and treats warnings as errors; CI runs the same command.

`.git-blame-ignore-revs` lists commits that only reformat code. GitHub skips them in blame views; for local use, run `git config blame.ignoreRevsFile .git-blame-ignore-revs`.
