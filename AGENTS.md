# Repository Guidelines

## Plugin Bundle (`plugin/dist`)

`plugin/dist` is intentionally committed to git because Claude Code marketplace installs execute `${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs` directly without running `npm install`.

Whenever source files change, run `npm run build` and commit the regenerated `plugin/dist` artifacts. Both CI and release workflows verify that `npm run build` introduces no uncommitted drift in `plugin/dist` and smoke-test both `dist/cli.mjs` and `plugin/dist/cli.mjs`.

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

## Formatting and Linting

[Biome](https://biomejs.dev) formats and lints the code; `biome.json` holds the settings. `npm run format` formats files and sorts imports. `npm run lint` checks formatting, import order and lint rules, and treats warnings as errors; both CI and release workflows run the same command.

`.git-blame-ignore-revs` lists commits that only reformat code. GitHub skips them in blame views; for local use, run `git config blame.ignoreRevsFile .git-blame-ignore-revs`.
