# Repository Guidelines

## Supported Node.js Versions

`package.json` declares `"engines": { "node": ">=20" }` and `tsup.config.ts` targets `node20`. CI tests Node.js `20`, `22`, and `24` on every push and pull request.

To preserve compatibility with Node.js 20.0–20.10, avoid `import.meta.dirname` and resolve module-relative paths with `dirname(fileURLToPath(import.meta.url))` instead.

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

To verify the packed npm tarball locally (matching `.github/workflows/release.yml`):

```bash
TARBALL="$(npm pack | tail -n 1)"
tar -tzf "$TARBALL"
TMPDIR="$(mktemp -d)"
npm install --prefix "$TMPDIR" "./$TARBALL"
"$TMPDIR/node_modules/.bin/lurecheck" --version
rm -rf "$TMPDIR" "$TARBALL"
```

Confirm `tar -tzf "$TARBALL"` includes `package/dist/cli.mjs`, `package/README.md`, `package/LICENSE`, and `package/package.json`, excludes `package/dist/eval.mjs` and any non-`README.md` README files, and that the installed binary prints the version in `package.json`. Always remove `"$TMPDIR"` and `"$TARBALL"` afterwards so untracked archives do not pollute `git status`.

## README Translations

`README.md` is the source. Its translations live in `docs/readme/`; update them together with it. Do not put them next to `README.md`: npm packs every `README.*` file in the root, whatever `files` says, and may show one of them on the package page instead of the English one.

## Formatting and Linting

[Biome](https://biomejs.dev) formats and lints the code; `biome.json` holds the settings. `npm run format` formats files and sorts imports. `npm run lint` checks formatting, import order and lint rules, and treats warnings as errors; both CI and release workflows run the same command.

`.git-blame-ignore-revs` lists commits that only reformat code. GitHub skips them in blame views; for local use, run `git config blame.ignoreRevsFile .git-blame-ignore-revs`.
