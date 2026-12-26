# Repository Guidelines

## Plugin Bundle (`plugin/dist`)

`plugin/dist` is intentionally committed to git because Claude Code marketplace installs execute `${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs` directly without running `npm install`.

Whenever source files change, run `npm run build` and commit the regenerated `plugin/dist` artifacts. CI verifies that `npm run build` introduces no uncommitted drift in `plugin/dist` and smoke-tests both `dist/cli.mjs` and `plugin/dist/cli.mjs`.

## Local CI Verification

Run these commands from the repository root before opening or updating a pull request:

```bash
npm run typecheck
npm test
npm run build
git status --porcelain plugin/dist
git diff --exit-code -- plugin/dist
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

`git status --porcelain plugin/dist` must produce no output and `git diff --exit-code -- plugin/dist` must exit `0`.
