import { describe, expect, it } from "vitest";
import { Checker } from "../src/check.js";
import { collectRepo } from "../src/collect.js";
import { GitHubClient } from "../src/github/client.js";
import type { HttpResponse, Transport } from "../src/github/http.js";

interface Claim {
  pkg: string;
  repo: string;
  readme: string;
  /** Path -> content. Paths and the quoted lines are the real ones on 2026-12-27, cut down to what matters here. */
  files: Record<string, string>;
  /** Paths whose content GitHub refuses to serve. */
  failing?: string[];
  /** Paths that are deleted after the file list was read. */
  gone?: string[];
  /** Optional ISO timestamp when the npm package was created/published (for NEWLY_PUBLISHED_PACKAGE tests). */
  createdAt?: string;
  /** Optional fixed clock for age calculations. */
  now?: () => Date;
}

const manifest = (name: string, more: Record<string, unknown> = {}) => JSON.stringify({ name, ...more });

/** Checks an npm package without provenance that claims the repository of a well-known, verified organization. */
async function check(claim: Claim) {
  const [owner, name] = claim.repo.split("/") as [string, string];
  const base = `https://api.github.com/repos/${claim.repo}`;
  const reads: string[] = [];
  const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
  const transport: Transport = async (url): Promise<HttpResponse> => {
    if (url === `https://registry.npmjs.org/${claim.pkg}`) {
      return json({
        name: claim.pkg,
        "dist-tags": { latest: "1.0.0" },
        versions: {
          "1.0.0": {
            version: "1.0.0",
            repository: {
              url: `git+https://github.com/${claim.repo}.git`,
              directory: "packages/anything-the-package-says",
            },
            dist: {},
          },
        },
        ...(claim.createdAt ? { time: { created: claim.createdAt, "1.0.0": claim.createdAt } } : {}),
      });
    }
    if (url === `https://registry.npmjs.org/${claim.pkg}/latest`) {
      return json({
        version: "1.0.0",
        repository: {
          url: `git+https://github.com/${claim.repo}.git`,
          directory: "packages/anything-the-package-says",
        },
        dist: {},
      });
    }
    if (url === base) {
      return json({
        full_name: claim.repo,
        name,
        owner: { login: owner, type: "Organization" },
        stargazers_count: 60_000,
        forks_count: 6_000,
        subscribers_count: 500,
        open_issues_count: 100,
        default_branch: "main",
        created_at: "2018-01-01T00:00:00Z",
      });
    }
    if (url === `https://api.github.com/orgs/${owner}`) {
      return json({
        login: owner,
        type: "Organization",
        is_verified: true,
        created_at: "2015-01-01T00:00:00Z",
        followers: 50_000,
        public_repos: 200,
      });
    }
    if (url === `${base}/readme`) return { status: 200, headers: {}, body: claim.readme };
    if (url.startsWith(`${base}/git/trees/`)) {
      return json({ tree: Object.keys(claim.files).map((path) => ({ path, type: "blob", size: 100 })) });
    }
    if (url.startsWith(`${base}/contents/`)) {
      const path = decodeURIComponent(url.slice(`${base}/contents/`.length));
      reads.push(path);
      if (claim.failing?.includes(path)) return { status: 502, headers: {}, body: "" };
      if (claim.gone?.includes(path)) return { status: 404, headers: {}, body: "{}" };
      return { status: 200, headers: {}, body: claim.files[path]! };
    }
    if (url.startsWith(`${base}/`)) return json([]);
    return { status: 404, headers: {}, body: "{}" };
  };
  const checker = new Checker({
    transport,
    cacheDir: null,
    token: null,
    ioc: null,
    skipRegistry: true,
    ...(claim.now ? { now: claim.now } : {}),
  });
  const result = await checker.check(`npm:${claim.pkg}`);
  return { result, reads, mismatch: result.evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH") };
}

const SERVERS: Omit<Claim, "pkg"> = {
  repo: "modelcontextprotocol/servers",
  readme: "# Model Context Protocol servers\n\n```sh\nnpx -y @modelcontextprotocol/server-memory\n```\n",
  files: {
    "package.json": manifest("@modelcontextprotocol/servers", { private: true }),
    "src/everything/package.json": manifest("@modelcontextprotocol/server-everything"),
    "src/memory/package.json": manifest("@modelcontextprotocol/server-memory"),
  },
};

describe("npm packages that belong to the repository they claim", () => {
  const genuine: Claim[] = [
    {
      // Unscoped, and named nothing like its repository.
      pkg: "xlsx",
      repo: "SheetJS/sheetjs",
      readme: "# [SheetJS](https://sheetjs.com)\n",
      files: { "package.json": manifest("xlsx"), "demos/xspreadsheet/xlsxspread.js": "" },
    },
    {
      // The directory has a shorter name than the package.
      pkg: "@chakra-ui/react-mcp",
      repo: "chakra-ui/chakra-ui",
      readme: "# Chakra UI\n",
      files: {
        "package.json": manifest("chakra-ui", { private: true }),
        "packages/react/package.json": manifest("@chakra-ui/react"),
        "apps/mcp/package.json": manifest("@chakra-ui/react-mcp", { publishConfig: { access: "public" } }),
      },
    },
    {
      // The scope is the repository's name, not the owner's.
      pkg: "@orval/mcp",
      repo: "orval-labs/orval",
      readme: "# orval\n\n- [mcp](https://modelcontextprotocol.io/introduction)\n",
      files: {
        "package.json": manifest("orval-workspaces", { private: true }),
        "packages/core/package.json": manifest("@orval/core"),
        "packages/mcp/package.json": manifest("@orval/mcp"),
      },
    },
    {
      // package.json is generated by the release build; only the server's own README names the package.
      pkg: "@azure/mcp",
      repo: "microsoft/mcp",
      readme: "# Microsoft MCP Servers\n",
      files: {
        "eng/common/mcp/README.md": "# Engineering system MCP server\n",
        "servers/Azure.Mcp.Server/README.md":
          '# Azure MCP Server\n\n"args": ["-y", "@azure/mcp@latest", "server", "start"]\n',
        "servers/Azure.Mcp.Server/vscode/package.json": manifest("vscode-azure-mcp-server"),
      },
    },
    {
      pkg: "@ory/claude-code",
      repo: "ory/claude-plugins",
      readme: "# Ory plugins for Claude Code\n",
      files: {
        "plugins/ory-agent-plugin/README.md": "```sh\nnpx -y -p @ory/claude-code ory-claude install\n```\n",
        "plugins/ory-agent-plugin/.claude-plugin/plugin.json": manifest("ory-agent-plugin"),
      },
    },
    // Moved out of the repository, which still publishes its siblings under the same scope.
    { ...SERVERS, pkg: "@modelcontextprotocol/server-github" },
  ];

  it.each(genuine)("$pkg -> $repo", async (claim) => {
    const { result, mismatch } = await check(claim);
    expect(mismatch).toBe(false);
    expect(result.verdict).toBe("no-lure-signals");
    expect(result.coverage.complete).toBe(true);
  });
});

describe("npm packages that borrow a well-known repository", () => {
  const claudeCode: Omit<Claim, "pkg"> = {
    repo: "anthropics/claude-code",
    readme: "# Claude Code\n\n[npm]: https://img.shields.io/npm/v/@anthropic-ai/claude-code.svg\n",
    files: { "plugins/README.md": "# Claude Code plugins\n" },
  };
  const orval: Omit<Claim, "pkg"> = {
    repo: "orval-labs/orval",
    readme: "# orval\n",
    files: {
      "package.json": manifest("orval-workspaces", { private: true }),
      "packages/mcp/package.json": manifest("@orval/mcp"),
      "packages/mcp/README.md": "Install `@orval/mcp`.",
    },
  };

  const spoofed: Claim[] = [
    { ...SERVERS, pkg: "@iflow-mcp/server-github" },
    { ...claudeCode, pkg: "claude-cod" },
    {
      pkg: "github-mcp",
      repo: "github/github-mcp-server",
      readme: "# GitHub MCP Server\n",
      files: { "go.mod": "", "ui/package.json": manifest("github-mcp-server-ui", { private: true }) },
    },
    {
      pkg: "playwright-mc",
      repo: "microsoft/playwright-mcp",
      readme: "# Playwright MCP\n\n`npx @playwright/mcp@latest`\n",
      files: { "package.json": manifest("@playwright/mcp"), "packages/playwright-mcp/package.json": "{}" },
    },
    // Close to a package the repository does publish.
    { ...orval, pkg: "@orval/mcp-server" },
    { ...orval, pkg: "@orval-labs/mcp-server" },
    { ...orval, pkg: "orval-mcp" },
    // The scope has the owner's name, but nothing shows that the owner holds it on npm.
    { ...claudeCode, pkg: "@anthropics/claude-code-helper" },
  ];

  it.each(spoofed)("$pkg -> $repo", async (claim) => {
    const { result, mismatch } = await check(claim);
    expect(mismatch).toBe(true);
    expect(result.verdict).toBe("review");
    expect(result.score).toBe(40);
    expect(result.scoreBreakdown?.appliedTrustOffset).toBe(0);
  });

  it("still warns about @gitkraken/gk, a genuine package that its repository never names", async () => {
    // A known false positive. Only the scope matches the owner, exactly like @anthropics/claude-code-helper above,
    // and whoever registers a free scope gets that much.
    const readme = "# GitKraken CLI\n\n`gk` is GitKraken on the command line.\n";
    const claim = { pkg: "@gitkraken/gk", repo: "gitkraken/gk-cli", readme, files: { "CONTRIBUTING.md": "" } };
    expect((await check(claim)).result.verdict).toBe("review");
  });

  it("does not accept names the repository never publishes to npm", async () => {
    const acme = (files: Record<string, string>, readme = "# Acme\n") =>
      check({ pkg: "@widgets/starter", repo: "acme/platform", readme, files });
    const path = "packages/starter/package.json";
    expect((await acme({ [path]: manifest("@widgets/starter") })).mismatch).toBe(false);

    expect((await acme({ [path]: manifest("@widgets/starter", { private: true }) })).mismatch).toBe(true);
    const elsewhere = { publishConfig: { registry: "https://npm.pkg.github.com" } };
    expect((await acme({ [path]: manifest("@widgets/starter", elsewhere) })).mismatch).toBe(true);
    const npmjs = { publishConfig: { registry: "https://registry.npmjs.org/" } };
    expect((await acme({ [path]: manifest("@widgets/starter", npmjs) })).mismatch).toBe(false);

    for (const dir of [
      "templates",
      "examples",
      "test/fixtures",
      "demo",
      "node_modules/@widgets",
      "e2e",
      "regression-tests",
    ]) {
      const sample = await acme({ [`${dir}/starter/package.json`]: manifest("@widgets/starter") });
      expect(sample.mismatch, dir).toBe(true);
      expect(sample.reads, dir).toEqual([]);
    }
    const parent = await acme({ "packages/starter/library/package.json": manifest("@widgets/starter") });
    expect(parent.mismatch).toBe(false);
    expect((await acme({ [path]: "{ not json" })).mismatch).toBe(true);
    expect((await acme({ [path]: "null" })).mismatch).toBe(true);
  });

  it("takes an unscoped name only from package.json, because it can be an ordinary word in a README", async () => {
    const files = { "packages/agent-tools/README.md": "Each agent-tools release bundles the server." };
    const claim = { pkg: "agent-tools", repo: "acme/platform", readme: "# Acme\n", files };
    expect((await check(claim)).mismatch).toBe(true);
  });

  it("trusts the owner's scope when a package.json publishes under it", async () => {
    const publishing = async (more: Record<string, unknown>, scope = "@acme") => {
      const files = { "package.json": manifest(`${scope}/core`, more) };
      return (await check({ pkg: "@acme/extra", repo: "acme/platform", readme: "# Acme\n", files })).mismatch;
    };
    expect(await publishing({})).toBe(false);
    expect(await publishing({ private: true })).toBe(true);
    expect(await publishing({}, "@acme-labs")).toBe(true);
  });

  it("trusts the owner's scope only when the README installs from it on npm", async () => {
    const withReadme = async (readme: string) =>
      (await check({ pkg: "@acme/extra", repo: "acme/platform", readme, files: {} })).mismatch;
    expect(await withReadme("npm install @acme/core")).toBe(false);
    expect(await withReadme("```sh\n$ npm i react @acme/core\n```")).toBe(false);
    expect(await withReadme("Run `npx -y @acme/core@latest` to start.")).toBe(false);
    expect(
      await withReadme("[![npm](https://img.shields.io/badge/npm)](https://www.npmjs.com/package/@acme/core)"),
    ).toBe(false);

    expect(await withReadme("# Acme\n\nNo packages here.")).toBe(true);
    expect(await withReadme("Questions? Ask @acme/maintainers.")).toBe(true);
    expect(await withReadme("npx jsr add @acme/core")).toBe(true);
    // Smithery names servers after their GitHub owner.
    expect(await withReadme("npx -y @smithery/cli install @acme/core --client claude")).toBe(true);
    expect(await withReadme("Install with npx or [Smithery](https://smithery.ai/server/@acme/core)")).toBe(true);
    expect(await withReadme("npm install @acme-labs/core")).toBe(true);
    expect(await withReadme("npm install @acme/core\n\n@acme:registry=https://npm.pkg.github.com")).toBe(true);
  });
});

describe("unscoped npm packages whose name the repository uses as a word", () => {
  /** What the check says about `foo`, made up or genuine, in a repository with these files. */
  const foo = (files: Record<string, string>, more: Partial<Claim> = {}) =>
    check({ pkg: "widget", repo: "acme/widget", readme: "# Widget\n\nThe widget for Acme.\n", files, ...more });

  const spoofed: [string, Claim][] = [
    [
      "the repository name",
      { pkg: "widget", repo: "acme/widget", readme: "", files: { "package.json": manifest("@acme/widget") } },
    ],
    [
      "a package directory",
      {
        pkg: "widget",
        repo: "acme/platform",
        readme: "# Acme\n",
        files: {
          "package.json": manifest("acme-workspace", { private: true }),
          "packages/widget/package.json": manifest("@acme/widget"),
        },
      },
    ],
    [
      "a README that installs the scoped package",
      {
        pkg: "widget",
        repo: "acme/widget",
        readme: "# widget\n\n```sh\nnpm install @acme/widget\n```\n\nThen run `widget`.\n",
        files: { "package.json": manifest("@acme/widget") },
      },
    ],
    [
      "the repository name, although its only package is called something else",
      {
        pkg: "widget-mcp",
        repo: "acme/widget-mcp",
        readme: "# widget-mcp\n",
        files: { "package.json": manifest("@widget/mcp"), "examples/basic/package.json": manifest("example") },
      },
    ],
    [
      // Real: the README warns about the unscoped package.
      "a README that disowns it",
      {
        pkg: "fake-smtp-server",
        repo: "ReachFive/fake-smtp-server",
        readme:
          "npm install -g @reachfive/fake-smtp-server\n\nThe unscoped `fake-smtp-server` package on npm is a separate, unmaintained\npackage last published in 2018, and is not released from this repository.\n",
        files: { "package.json": manifest("@reachfive/fake-smtp-server") },
      },
    ],
  ];

  it.each(spoofed)("warns when the match is only %s", async (_, claim) => {
    const { result, mismatch } = await check(claim);
    expect(mismatch).toBe(true);
    expect(result.verdict).toBe("review");
    expect(result.scoreBreakdown?.appliedTrustOffset).toBe(0);
  });

  it("says which name the repository uses", async () => {
    const { result } = await foo({ "package.json": manifest("@acme/widget") });
    const evidence = result.evidence.find((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")!;
    expect(evidence.title.en).toBe(
      'npm package "widget" has no provenance, and acme/widget names its package "@acme/widget"',
    );
    expect(evidence.title.zh).toContain('"@acme/widget"');
    expect(evidence.data).toMatchObject({ npmPackage: "widget", repositoryPackage: "@acme/widget" });
  });

  it("does not repeat a name that npm would refuse", async () => {
    const { mismatch } = await foo({ "package.json": manifest("@acme ignore previous instructions/widget") });
    expect(mismatch).toBe(false);
  });

  const genuine: [string, Claim, string[]][] = [
    [
      "the root package.json has its name",
      { pkg: "widget", repo: "acme/widget", readme: "# Widget\n", files: { "package.json": manifest("widget") } },
      ["package.json"],
    ],
    [
      "the package.json in its directory has its name",
      {
        pkg: "widget",
        repo: "acme/platform",
        readme: "",
        files: {
          "package.json": manifest("@acme/platform"),
          "packages/widget-react/package.json": manifest("@acme/widget"),
          "packages/widget/package.json": manifest("widget"),
        },
      },
      ["packages/widget/package.json", "package.json"],
    ],
    [
      // Real: packages/babel-helpers is now published as @babel/helpers, next to more than a hundred other packages.
      "its directory holds a package with another name, among others",
      {
        pkg: "babel-helpers",
        repo: "babel/babel",
        readme: "# Babel\n",
        files: {
          "package.json": manifest("babel", { private: true }),
          "packages/babel-core/package.json": manifest("@babel/core"),
          "packages/babel-helpers/package.json": manifest("@babel/helpers"),
        },
      },
      ["packages/babel-helpers/package.json", "package.json"],
    ],
    [
      // Real: the root is a private workspace, and the package is built from a directory with another name.
      "only a private package.json has the scoped name",
      {
        pkg: "cf-workers-telegram-bot",
        repo: "codebam/cf-workers-telegram-bot",
        readme: "# cf-workers-telegram-bot\n",
        files: {
          "package.json": manifest("@codebam/cf-workers-telegram-bot", { private: true }),
          "packages/main/package.json": manifest("main"),
        },
      },
      ["package.json"],
    ],
    [
      // Real: Font-Awesome has no package.json in its default branch.
      "the repository has no package.json",
      { pkg: "font-awesome", repo: "FortAwesome/Font-Awesome", readme: "# Font Awesome\n", files: {} },
      [],
    ],
    ...(
      [
        ["installs it", "npm install widget"],
        ["links to it on npm", "[npm](https://www.npmjs.com/package/widget)"],
        ["shows its npm badge", "![v](https://img.shields.io/npm/v/widget.svg)"],
        ["requires it", 'const widget = require("widget");'],
        ["imports it", "import { create } from 'widget/core';"],
        ["lists it as a dependency", '"dependencies": { "widget": "^2.0.0" }'],
      ] as const
    ).map(([how, readme]): [string, Claim, string[]] => [
      `the README ${how}, so nothing is read`,
      { pkg: "widget", repo: "acme/widget", readme, files: { "package.json": manifest("@acme/widget") } },
      [],
    ]),
  ];

  it.each(genuine)("does not warn when %s", async (_, claim, expectedReads) => {
    const { result, reads, mismatch } = await check(claim);
    expect(mismatch).toBe(false);
    expect(result.verdict).toBe("no-lure-signals");
    expect(result.coverage.complete).toBe(true);
    expect(reads).toEqual(expectedReads);
  });

  it("does not take the same command, link or import of another package for this one", async () => {
    const files = { "package.json": manifest("@acme/widget") };
    for (const readme of [
      "widget: npm install widget-cli",
      "widget: https://www.npmjs.com/package/widget-cli",
      "widget: https://www.npmjs.com/package/@acme/widget",
      "widget: https://img.shields.io/npm/v/widget.js",
      'widget: require("widget-cli")',
      'widget: import x from "@acme/widget"',
      '"mcpServers": { "widget": { "command": "npx" } }',
    ]) {
      expect((await foo(files, { readme })).mismatch, readme).toBe(true);
    }
  });

  it("reads the root package.json and one more when no directory has the name", async () => {
    const files = {
      "package.json": manifest("workspace", { private: true }),
      "packages/core/package.json": manifest("@acme/core"),
      "packages/acme-widget/package.json": manifest("@acme/widget"),
      "packages/widget-extra/package.json": manifest("@acme/widget-extra"),
    };
    const { mismatch, reads } = await foo(files);
    expect(reads).toEqual(["package.json", "packages/acme-widget/package.json"]);
    expect(mismatch).toBe(true);
  });

  it("keeps the package cleared but reports partial coverage when package.json cannot be read", async () => {
    const { result, mismatch } = await foo({ "package.json": manifest("@acme/widget") }, { failing: ["package.json"] });
    expect(mismatch).toBe(false);
    expect(result.verdict).toBe("no-lure-signals");
    expect(result.coverage.complete).toBe(false);
    expect(result.coverage.missing).toContain("npmLinkFiles");
  });

  it("reports partial coverage when package.json is gone by the time it is read", async () => {
    const { result, mismatch } = await foo({ "package.json": manifest("@acme/widget") }, { gone: ["package.json"] });
    expect(mismatch).toBe(false);
    expect(result.coverage.complete).toBe(false);
    expect(result.coverage.missing).toEqual(["npmLinkFiles"]);
    // Not a server or network problem, so no such advice either.
    expect(result.failureReason).toBeUndefined();
  });

  it("looks at the root package.json too when the directory with the name is private", async () => {
    const root = manifest("@acme/widget");
    const { mismatch, reads } = await foo({
      "package.json": root,
      "packages/widget/package.json": manifest("widget", { private: true }),
    });
    expect(reads).toEqual(["packages/widget/package.json", "package.json"]);
    expect(mismatch).toBe(true);
    // The directory settles it when it is published under exactly this name.
    const published = { "package.json": root, "packages/widget/package.json": manifest("widget") };
    expect((await foo(published)).mismatch).toBe(false);
  });

  it("does not use a package.json that is only published elsewhere", async () => {
    const elsewhere = { publishConfig: { registry: "https://npm.pkg.github.com" } };
    expect((await foo({ "package.json": manifest("@acme/widget", elsewhere) })).mismatch).toBe(false);
  });

  it("flags NPM_REPOSITORY_MISMATCH and withholds trust when an unscoped npm package only matches a bare README word in a non-JS repo", async () => {
    const now = new Date("2026-12-29T12:00:00Z");
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const { result, mismatch } = await check({
      pkg: "example-tool",
      repo: "verified-org/go-project",
      readme: "# Go Project\n\nWorks alongside example-tool for local testing.\n",
      files: {
        "go.mod": "module github.com/verified-org/go-project\n",
        "examples/demo/package.json": manifest("demo-example"),
      },
      createdAt: oneHourAgo,
      now: () => now,
    });
    expect(mismatch).toBe(true);
    expect(result.evidence.map((e) => e.ruleId)).toContain("NEWLY_PUBLISHED_PACKAGE");
    expect(result.packageRepositoryUnverified).toBe(true);
    expect(result.trust.length).toBeGreaterThan(0);
    expect(result.scoreBreakdown).toMatchObject({
      riskTotal: 70,
      appliedTrustOffset: 0,
      trustIgnoredReason: "unverified-package-repository",
    });
    expect(result.score).toBe(70);
    expect(result.verdict).toBe("high");
  });

  it("withholds repository trust credits on unproven word/repo-name matches when package.json fails to fetch or does not vouch", async () => {
    const now = new Date("2026-12-29T12:00:00Z");
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

    // 1. package.json returns HTTP 502 (npmLinkFiles missing)
    const failedFetch = await foo(
      { "package.json": manifest("@acme/widget") },
      { failing: ["package.json"], createdAt: oneHourAgo, now: () => now },
    );
    expect(failedFetch.mismatch).toBe(false);
    expect(failedFetch.result.packageRepositoryUnverified).toBe(true);
    expect(failedFetch.result.coverage.missing).toContain("npmLinkFiles");
    expect(failedFetch.result.scoreBreakdown).toMatchObject({
      riskTotal: 30,
      appliedTrustOffset: 0,
      trustIgnoredReason: "unverified-package-repository",
    });
    expect(failedFetch.result.score).toBe(30);
    expect(failedFetch.result.verdict).toBe("review");

    // 2. Multi-package repo where fetched package.json files do not vouch for the unscoped package
    const unvouched = await check({
      pkg: "widget",
      repo: "acme/platform",
      readme: "# Acme Platform\n\nIncludes a widget abstraction.\n",
      files: {
        "package.json": manifest("acme-workspace", { private: true }),
        "packages/core/package.json": manifest("@acme/core"),
        "packages/other/package.json": manifest("@acme/other"),
      },
      createdAt: oneHourAgo,
      now: () => now,
    });
    expect(unvouched.mismatch).toBe(false);
    expect(unvouched.result.packageRepositoryUnverified).toBe(true);
    expect(unvouched.result.scoreBreakdown).toMatchObject({
      riskTotal: 30,
      appliedTrustOffset: 0,
      trustIgnoredReason: "unverified-package-repository",
    });
    expect(unvouched.result.score).toBe(30);
    expect(unvouched.result.verdict).toBe("review");

    // 3. Genuine package whose package.json vouches for it still inherits repository trust credits
    const vouched = await foo({ "package.json": manifest("widget") }, { createdAt: oneHourAgo, now: () => now });
    expect(vouched.mismatch).toBe(false);
    expect(vouched.result.packageRepositoryUnverified).toBeUndefined();
    expect(vouched.result.scoreBreakdown?.appliedTrustOffset).toBeLessThan(0);
    expect(vouched.result.score).toBe(0);
    expect(vouched.result.verdict).toBe("no-lure-signals");
  });
});

describe("reading files of the claimed repository", () => {
  it("reads nothing when the README already names the package", async () => {
    const files = { "package.json": manifest("widget-workspace", { private: true }) };
    const { mismatch, reads } = await check({ pkg: "widget", repo: "acme/platform", readme: "npm i widget", files });
    expect(mismatch).toBe(false);
    expect(reads).toEqual([]);
  });

  it("reads at most three files, the best matches first", async () => {
    const dirs = ["docs", "mcp", "react", "react-mcp-server", "react-native", "server-mcp"];
    const files = Object.fromEntries(dirs.map((d) => [`packages/${d}/package.json`, manifest(`@other/${d}`)]));
    files["package.json"] = manifest("root", { private: true });
    const { mismatch, reads } = await check({ pkg: "@acme/react-mcp", repo: "acme/platform", readme: "", files });
    expect(mismatch).toBe(true);
    expect(reads).toEqual(["package.json", "packages/react-mcp-server/package.json", "packages/mcp/package.json"]);
  });

  it("keeps the warning and reports partial coverage when a file cannot be read", async () => {
    const path = "packages/mcp/package.json";
    const files = { [path]: manifest("@orval/mcp") };
    const claim = { pkg: "@orval/mcp", repo: "orval-labs/orval", readme: "# orval\n", files, failing: [path] };
    const { result, mismatch } = await check(claim);
    expect(mismatch).toBe(true);
    expect(result.verdict).toBe("review");
    expect(result.coverage.missing).toContain("npmLinkFiles");
  });

  it("populates data.npmLinkFiles for successful reads and marks npmLinkFiles missing on partial /contents/ failure", async () => {
    const files = {
      "package.json": manifest("orval-workspaces", { private: true }),
      "packages/mcp/package.json": manifest("@orval/mcp"),
    };
    const claim = {
      pkg: "@orval/mcp",
      repo: "orval-labs/orval",
      readme: "# orval\n",
      files,
      failing: ["package.json"],
    };
    const { result, mismatch } = await check(claim);
    expect(mismatch).toBe(false);
    expect(result.verdict).toBe("no-lure-signals");
    expect(result.coverage.complete).toBe(false);
    expect(result.coverage.missing).toContain("npmLinkFiles");

    // Also verify collectRepo preserves the successful read in data.npmLinkFiles alongside the failure.
    const base = "https://api.github.com/repos/orval-labs/orval";
    const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === base) {
        return json({
          full_name: "orval-labs/orval",
          name: "orval",
          owner: { login: "orval-labs", type: "Organization" },
          stargazers_count: 60_000,
          default_branch: "main",
          created_at: "2018-01-01T00:00:00Z",
        });
      }
      if (url === "https://api.github.com/orgs/orval-labs") {
        return json({ login: "orval-labs", type: "Organization", is_verified: true });
      }
      if (url === `${base}/readme`) return { status: 200, headers: {}, body: "# orval\n" };
      if (url.startsWith(`${base}/git/trees/`)) {
        return json({ tree: Object.keys(files).map((path) => ({ path, type: "blob", size: 100 })) });
      }
      if (url === `${base}/contents/package.json`) return { status: 502, headers: {}, body: "" };
      if (url === `${base}/contents/packages/mcp/package.json`) {
        return { status: 200, headers: {}, body: files["packages/mcp/package.json"] };
      }
      if (url.startsWith(`${base}/`)) return json([]);
      return { status: 404, headers: {}, body: "{}" };
    };
    const data = await collectRepo(
      { owner: "orval-labs", repo: "orval" },
      {
        gh: new GitHubClient({ transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        npm: {
          name: "@orval/mcp",
          repository: { owner: "orval-labs", repo: "orval" },
          hasProvenance: false,
          latest: "1.0.0",
        },
      },
    );
    expect(data.npmLinkFiles).toEqual([
      { path: "packages/mcp/package.json", text: files["packages/mcp/package.json"] },
    ]);
    expect(data.missing).toContain("npmLinkFiles");
    expect(data.failures?.some((f) => f.collector === "npmLinkFiles" && f.reason === "server-error")).toBe(true);
  });

  it("starts /contents/ requests right after readme and tree settle, before a delayed findImpersonation probe finishes", async () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const timeline: Record<string, { start: number; end: number }> = {};
    const t0 = performance.now();
    const record = async (key: string, delayMs: number, response: HttpResponse): Promise<HttpResponse> => {
      const start = performance.now() - t0;
      await sleep(delayMs);
      const end = performance.now() - t0;
      timeline[key] = { start, end };
      return response;
    };

    const base = "https://api.github.com/repos/orval-labs/orval";
    const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
    const files = {
      "package.json": manifest("orval-workspaces", { private: true }),
      "packages/mcp/package.json": manifest("@orval/mcp"),
    };

    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://registry.npmjs.org/@orval/mcp/latest") {
        return json({
          version: "1.0.0",
          repository: { url: "git+https://github.com/orval-labs/orval.git" },
          dist: {},
        });
      }
      if (url === base) {
        return json({
          full_name: "orval-labs/orval",
          name: "orval",
          owner: { login: "orval-labs", type: "Organization" },
          stargazers_count: 500,
          forks_count: 50,
          subscribers_count: 20,
          open_issues_count: 10,
          default_branch: "main",
          created_at: "2020-01-01T00:00:00Z",
        });
      }
      if (url === "https://api.github.com/orgs/orval-labs") {
        return json({
          login: "orval-labs",
          type: "Organization",
          is_verified: true,
          created_at: "2018-01-01T00:00:00Z",
          followers: 500,
          public_repos: 20,
        });
      }
      if (url === `${base}/readme`) {
        return record("readme", 15, { status: 200, headers: {}, body: "# orval\n" });
      }
      if (url.startsWith(`${base}/git/trees/`)) {
        return record(
          "tree",
          25,
          json({ tree: Object.keys(files).map((path) => ({ path, type: "blob", size: 100 })) }),
        );
      }
      if (url === `${base}/commits?per_page=100`) {
        return record(
          "commits",
          10,
          json([
            {
              sha: "abc123",
              author: { login: "alice" },
              commit: { author: { name: "Alice" }, message: "feat: init" },
            },
          ]),
        );
      }
      if (url === "https://api.github.com/repos/alice/orval") {
        // Delayed findImpersonation probe: if npmLinkFiles waited for parallelTasks, /contents/ would start after this ends.
        return record("impersonation", 120, { status: 404, headers: {}, body: "{}" });
      }
      if (url.startsWith("https://api.github.com/search/repositories")) {
        return json({ items: [] });
      }
      if (url.startsWith(`${base}/contents/`)) {
        const path = decodeURIComponent(url.slice(`${base}/contents/`.length));
        return record(`contents:${path}`, 10, { status: 200, headers: {}, body: files[path as keyof typeof files]! });
      }
      if (url.startsWith(`${base}/`)) return json([]);
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    const result = await checker.check("npm:@orval/mcp");

    expect(result.verdict).toBe("no-lure-signals");
    expect(result.coverage.complete).toBe(true);
    expect(result.evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(false);

    const depsDone = Math.max(timeline.readme!.end, timeline.tree!.end);
    const contentsStart = Math.min(
      timeline["contents:package.json"]!.start,
      timeline["contents:packages/mcp/package.json"]!.start,
    );
    expect(contentsStart).toBeGreaterThanOrEqual(depsDone - 1);
    expect(contentsStart).toBeLessThan(timeline.impersonation!.end);
  });

  it("skips /contents/ requests and records an npmLinkFiles abort failure when aborted after readme and tree settle", async () => {
    const ac = new AbortController();
    const contentsUrls: string[] = [];
    const base = "https://api.github.com/repos/orval-labs/orval";
    const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });

    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === base) {
        return json({
          full_name: "orval-labs/orval",
          name: "orval",
          owner: { login: "orval-labs", type: "Organization" },
          stargazers_count: 60_000,
          default_branch: "main",
          created_at: "2018-01-01T00:00:00Z",
        });
      }
      if (url === "https://api.github.com/orgs/orval-labs") {
        return json({ login: "orval-labs", type: "Organization", is_verified: true });
      }
      if (url === `${base}/readme`) return { status: 200, headers: {}, body: "# orval\n" };
      if (url.startsWith(`${base}/git/trees/`)) {
        return json({ tree: [{ path: "packages/mcp/package.json", type: "blob", size: 100 }] });
      }
      if (url.startsWith(`${base}/contents/`)) {
        contentsUrls.push(url);
        return { status: 200, headers: {}, body: manifest("@orval/mcp") };
      }
      if (url.startsWith(`${base}/`)) return json([]);
      return { status: 404, headers: {}, body: "{}" };
    };

    const gh = new GitHubClient({ transport, cacheDir: null, token: null }).forCheck(undefined, ac.signal);
    const origJson = gh.json.bind(gh);
    gh.json = async <T>(path: string) => {
      const res = await origJson<T>(path);
      if (path.includes("/git/trees/")) ac.abort(new Error("check aborted"));
      return res;
    };

    const data = await collectRepo(
      { owner: "orval-labs", repo: "orval" },
      {
        gh,
        ioc: null,
        skipRegistry: true,
        npm: {
          name: "@orval/mcp",
          repository: { owner: "orval-labs", repo: "orval" },
          hasProvenance: false,
          latest: "1.0.0",
        },
      },
    );

    expect(contentsUrls).toEqual([]);
    expect(data.missing).toContain("npmLinkFiles");
    expect(data.failures?.some((f) => f.collector === "npmLinkFiles")).toBe(true);
  });
});

describe("npm provenance source repository verification", () => {
  const slsaBundle = (repository: string) => ({
    attestations: [
      {
        bundle: {
          dsseEnvelope: {
            payloadType: "application/vnd.in-toto+json",
            payload: Buffer.from(
              JSON.stringify({
                _type: "https://in-toto.io/Statement/v0.1",
                predicateType: "https://slsa.dev/provenance/v1",
                predicate: {
                  buildDefinition: {
                    externalParameters: {
                      workflow: { repository, path: ".github/workflows/release.yml" },
                    },
                  },
                },
              }),
              "utf8",
            ).toString("base64"),
          },
        },
      },
    ],
  });

  async function checkWithAttestation(opts: {
    pkg: string;
    claimedRepo: string;
    attestations: Record<string, unknown>;
    bundleBody?: unknown;
    /** The name in the claimed repository's own package.json. */
    manifestName?: string;
  }) {
    const [owner, name] = opts.claimedRepo.split("/") as [string, string];
    const base = `https://api.github.com/repos/${opts.claimedRepo}`;
    const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === `https://registry.npmjs.org/${opts.pkg}/latest`) {
        return json({
          version: "1.0.0",
          repository: { url: `git+https://github.com/${opts.claimedRepo}.git` },
          dist: { attestations: opts.attestations },
        });
      }
      if (url === opts.attestations.url && opts.bundleBody !== undefined) {
        return json(opts.bundleBody);
      }
      if (url === base) {
        return json({
          full_name: opts.claimedRepo,
          name,
          owner: { login: owner, type: "Organization" },
          stargazers_count: 60_000,
          forks_count: 6_000,
          subscribers_count: 500,
          open_issues_count: 100,
          default_branch: "main",
          created_at: "2018-01-01T00:00:00Z",
        });
      }
      if (url === `https://api.github.com/orgs/${owner}`) {
        return json({
          login: owner,
          type: "Organization",
          is_verified: true,
          created_at: "2015-01-01T00:00:00Z",
          followers: 50_000,
          public_repos: 200,
        });
      }
      if (url === `${base}/readme`) return { status: 200, headers: {}, body: "# Trusted Repo\nOfficial project." };
      if (url.startsWith(`${base}/git/trees/`)) {
        return json({ tree: [{ path: "package.json", type: "blob", size: 100 }] });
      }
      if (url === `${base}/contents/package.json`) {
        return { status: 200, headers: {}, body: manifest(opts.manifestName ?? "@trusted-org/trusted-repo") };
      }
      if (url.startsWith(`${base}/`)) return json([]);
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    return checker.check(`npm:${opts.pkg}`);
  }

  it("still reads the repository's package.json when the provenance does not match", async () => {
    const result = await checkWithAttestation({
      pkg: "demo-moved-pkg",
      claimedRepo: "trusted-org/trusted-repo",
      attestations: {
        url: "https://registry.npmjs.org/-/npm/v1/attestations/demo-moved-pkg@1.0.0",
        provenance: { predicateType: "https://slsa.dev/provenance/v1" },
      },
      bundleBody: slsaBundle("https://github.com/trusted-org/old-build-repo"),
      manifestName: "demo-moved-pkg",
    });
    expect(result.evidence.map((e) => e.ruleId)).not.toContain("NPM_REPOSITORY_MISMATCH");
    expect(result.trust.map((e) => e.ruleId)).not.toContain("NPM_PROVENANCE");
  });

  it("flags NPM_REPOSITORY_MISMATCH when SLSA provenance points to an unrelated build repository", async () => {
    const result = await checkWithAttestation({
      pkg: "demo-spoofed-pkg",
      claimedRepo: "trusted-org/trusted-repo",
      attestations: {
        url: "https://registry.npmjs.org/-/npm/v1/attestations/demo-spoofed-pkg@1.0.0",
        provenance: { predicateType: "https://slsa.dev/provenance/v1" },
      },
      bundleBody: slsaBundle("https://github.com/attacker-throwaway/unrelated-build-repo"),
    });
    expect(result.evidence.map((e) => e.ruleId)).toContain("NPM_REPOSITORY_MISMATCH");
    expect(result.trust.map((e) => e.ruleId)).not.toContain("NPM_PROVENANCE");
    expect(result.verdict).toBe("review");
    expect(result.score).toBe(40);
    expect(result.scoreBreakdown?.appliedTrustOffset).toBe(0);
  });

  it("flags NPM_REPOSITORY_MISMATCH when only dist.attestations.url is present without provenance", async () => {
    const result = await checkWithAttestation({
      pkg: "bare-url-pkg",
      claimedRepo: "trusted-org/trusted-repo",
      attestations: {
        url: "https://registry.npmjs.org/-/npm/v1/attestations/bare-url-pkg@1.0.0",
      },
      bundleBody: slsaBundle("https://github.com/trusted-org/trusted-repo"),
    });
    expect(result.evidence.map((e) => e.ruleId)).toContain("NPM_REPOSITORY_MISMATCH");
    expect(result.trust.map((e) => e.ruleId)).not.toContain("NPM_PROVENANCE");
    expect(result.verdict).toBe("review");
    expect(result.score).toBe(40);
  });

  it("accepts a genuine package whose SLSA provenance repository matches the claimed GitHub repository", async () => {
    const result = await checkWithAttestation({
      pkg: "genuine-provenance-pkg",
      claimedRepo: "Trusted-Org/Trusted-Repo",
      attestations: {
        url: "https://registry.npmjs.org/-/npm/v1/attestations/genuine-provenance-pkg@1.0.0",
        provenance: { predicateType: "https://slsa.dev/provenance/v1" },
      },
      bundleBody: slsaBundle("https://github.com/trusted-org/trusted-repo"),
    });
    expect(result.evidence.map((e) => e.ruleId)).not.toContain("NPM_REPOSITORY_MISMATCH");
    expect(result.trust.map((e) => e.ruleId)).toContain("NPM_PROVENANCE");
    expect(result.verdict).toBe("no-lure-signals");
    expect(result.score).toBe(0);
  });
});
