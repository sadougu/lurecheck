# Repository Guidelines

## Supported Node.js Versions

`package.json` declares `"engines": { "node": ">=20" }` and `tsup.config.ts` targets `node20`. CI tests Node.js `20`, `22`, and `24` on every push and pull request.

To preserve compatibility with Node.js 20.0–20.10, avoid `import.meta.dirname` and resolve module-relative paths with `dirname(fileURLToPath(import.meta.url))` instead.

## Plugin Bundle (`plugin/dist`)

`plugin/dist` is intentionally committed to git because Claude Code marketplace installs execute `${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs` directly without running `npm install`.

Do not commit changes under `plugin/dist` in pull requests. CI fails pull requests that modify `plugin/dist` to prevent merge conflicts across concurrent PRs, and `.github/workflows/sync-plugin-dist.yml` automatically rebuilds, smoke-tests, and commits updated `plugin/dist` artifacts on every push to `main`. The release workflow verifies that committed `plugin/dist` matches `npm run build` before publishing a `v*` tag.

## Local CI Verification

Run these commands from the repository root before opening or updating a pull request:

```bash
npm run lint
npm run typecheck
npm test
npm run build
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

After verifying the local build, discard any local changes under `plugin/dist` before committing (for example, `git checkout -- plugin/dist && git clean -fd plugin/dist`); CI updates `plugin/dist` on `main` automatically after merge.

## README Translations

`README.md` is the source. Its translations live in `docs/readme/`; update them together with it. Do not put them next to `README.md`: npm packs every `README.*` file in the root, whatever `files` says, and may show one of them on the package page instead of the English one.

## Formatting and Linting

[Biome](https://biomejs.dev) formats and lints the code; `biome.json` holds the settings. `npm run format` formats files and sorts imports. `npm run lint` checks formatting, import order and lint rules, and treats warnings as errors; both CI and release workflows run the same command.

`.git-blame-ignore-revs` lists commits that only reformat code. GitHub skips them in blame views; for local use, run `git config blame.ignoreRevsFile .git-blame-ignore-revs`.
