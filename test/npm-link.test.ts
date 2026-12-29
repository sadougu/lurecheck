import { describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import { extractTargets } from "../src/parse-command.js";
import { npmLinkFiles, runRules } from "../src/rules.js";
import type { RepoData } from "../src/types.js";

vi.mock("../src/parse-command.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/parse-command.js")>();
  return { ...actual, extractTargets: vi.fn(actual.extractTargets) };
});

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
}

const manifest = (name: string, more: Record<string, unknown> = {}) => JSON.stringify({ name, ...more });

/** Checks an npm package without provenance that claims the repository of a well-known, verified organization. */
async function check(claim: Claim) {
  const [owner, name] = claim.repo.split("/") as [string, string];
  const base = `https://api.github.com/repos/${claim.repo}`;
  const reads: string[] = [];
  const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
  const transport: Transport = async (url): Promise<HttpResponse> => {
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
  const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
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
});

function makeRepoData(overrides: Partial<RepoData> = {}): RepoData {
  return {
    ref: { owner: "acme", repo: "platform" },
    meta: {
      owner: "acme",
      name: "platform",
      fullName: "acme/platform",
      description: "",
      stars: 10_000,
      forks: 1_000,
      watchers: 200,
      openIssues: 50,
      defaultBranch: "main",
      createdAt: "2018-01-01T00:00:00Z",
      archived: false,
      fork: false,
      parent: null,
      hasIssues: true,
      topics: [],
      ownerType: "Organization",
    },
    npm: {
      name: "widget",
      hasProvenance: false,
      repository: { owner: "acme", repo: "platform" },
      latest: "1.0.0",
    },
    readme: "# Acme\n",
    tree: { files: [{ path: "package.json", size: 100 }], truncated: false },
    missing: [],
    rateLimited: false,
    notFound: false,
    ...overrides,
  };
}

describe("README pre-filtering and npm mention caching", () => {
  const extractTargetsMock = vi.mocked(extractTargets);

  it.each([
    ["npm", "npm install widget"],
    ["npx", "npx -y widget"],
    ["pnpm", "pnpm add widget"],
    ["pnpx", "pnpx widget"],
    ["yarn", "yarn add widget"],
    ["bun", "bun add widget"],
    ["bunx", "bunx widget"],
    ["degit", "degit widget"],
    ["giget", "giget widget"],
    ["claude", "claude plugin marketplace add widget"],
    ["codex", "codex plugin marketplace add widget"],
    ["gemini", "gemini plugin marketplace add widget"],
    ["deno run npm:<pkg>", "deno run npm:widget"],
    ["sh wrapper", 'sh -c "npm install widget"'],
    ["env wrapper", "env NODE_ENV=production npx -y widget"],
    ["sudo wrapper", "sudo npm i -g widget"],
    ["npm badge URL", "![v](https://img.shields.io/npm/v/widget.svg)"],
    ["npmjs package URL", "[widget](https://www.npmjs.com/package/widget)"],
  ])("recognizes README install or link via %s", async (_, readme) => {
    const { mismatch, reads } = await check({
      pkg: "widget",
      repo: "acme/widget",
      readme,
      files: { "package.json": manifest("@acme/widget") },
    });
    expect(mismatch).toBe(false);
    expect(reads).toEqual([]);
  });

  it("skips extractTargets on prose-only lines mentioning the package name", () => {
    extractTargetsMock.mockClear();
    const data = makeRepoData({
      meta: { ...makeRepoData().meta!, name: "widget", fullName: "acme/widget" },
      readme: "# Widget\n\nThis widget works everywhere.\nConfigure widget before running.\n",
      npmLinkFiles: [{ path: "package.json", text: manifest("@acme/widget") }],
    });
    expect(npmLinkFiles(data)).toEqual(["package.json"]);
    const evidence = runRules(data);
    expect(evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(true);
    expect(extractTargetsMock).not.toHaveBeenCalled();
  });

  it("short-circuits matchesTree when matchesName or matchesReadme is already true", () => {
    const countTreeAccess = (data: RepoData) => {
      let accesses = 0;
      const tree = {
        get files() {
          accesses += 1;
          return [{ path: "packages/widget/package.json", size: 100 }];
        },
        truncated: false,
      };
      data.tree = tree;
      expect(npmLinkFiles(data)).toEqual([]);
      return accesses;
    };

    const byName = makeRepoData({
      meta: { ...makeRepoData().meta!, name: "widget", fullName: "acme/widget" },
      readme: "npm install widget",
    });
    expect(countTreeAccess(byName)).toBe(0);

    const byReadme = makeRepoData({
      readme: "npm install widget",
    });
    expect(countTreeAccess(byReadme)).toBe(0);
  });

  it("evaluates readmeOrPathsNameNpm only once across npmLinkFiles and runRules for the same RepoData", () => {
    extractTargetsMock.mockClear();
    const data = makeRepoData({
      readme: "npm install widget",
    });
    expect(npmLinkFiles(data)).toEqual([]);
    const evidence = runRules(data);
    expect(evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(false);
    expect(extractTargetsMock).toHaveBeenCalledTimes(1);

    const files = [{ path: "packages/widget/package.json", size: 100 }];
    const someSpy = vi.spyOn(files, "some");
    const treeData = makeRepoData({
      readme: "# Acme\n",
      tree: { files, truncated: false },
    });
    expect(npmLinkFiles(treeData)).toEqual(["packages/widget/package.json"]);
    runRules(treeData);
    expect(someSpy).toHaveBeenCalledTimes(1);
  });

  it("refreshes the cached mention when RepoData fields are mutated", () => {
    const data = makeRepoData({
      readme: "# Acme\n",
      tree: { files: [{ path: "package.json", size: 100 }], truncated: false },
    });
    expect(npmLinkFiles(data)).toEqual(["package.json"]);
    expect(runRules(data).some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(true);

    // Mutate readme -> becomes "named"
    data.readme = "npm install widget";
    expect(npmLinkFiles(data)).toEqual([]);
    expect(runRules(data).some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(false);

    // Mutate npm -> no longer mentioned in readme ("none")
    data.npm = { ...data.npm!, name: "other-pkg" };
    expect(npmLinkFiles(data)).toEqual(["package.json"]);
    expect(runRules(data).some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(true);

    // Mutate meta -> repo name matches ("word", and without a conflicting package.json it clears)
    data.meta = { ...data.meta!, name: "other-pkg", fullName: "acme/other-pkg" };
    expect(runRules(data).some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(false);

    // Mutate meta back to "platform" ("none") and mutate tree to add packages/other-pkg/package.json ("word")
    data.meta = { ...data.meta!, name: "platform", fullName: "acme/platform" };
    expect(runRules(data).some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(true);
    data.tree = { files: [{ path: "packages/other-pkg/package.json", size: 100 }], truncated: false };
    expect(npmLinkFiles(data)).toEqual(["packages/other-pkg/package.json"]);
    expect(runRules(data).some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH")).toBe(false);
  });
});
