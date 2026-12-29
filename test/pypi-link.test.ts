import { describe, expect, it } from "vitest";
import { Checker } from "../src/check.js";
import { Http, type HttpResponse, type Transport } from "../src/github/http.js";
import { formatResult } from "../src/report.js";
import { lookupPypi } from "../src/sources/registries.js";

interface Claim {
  pkg: string;
  repo: string;
  readme: string;
  files: Record<string, string>;
  /** Whether the PyPI Integrity API returns a valid PEP 740 attestation bundle. */
  provenance?: "valid" | "empty" | "404" | "500" | "network-error";
  /** Paths whose content GitHub refuses to serve. */
  failing?: string[];
  /** Paths that are deleted after the file list was read. */
  gone?: string[];
}

const VALID_PROVENANCE = {
  version: 1,
  attestation_bundles: [
    {
      publisher: { kind: "GitHub", repository: "acme/platform", workflow: "publish.yml" },
      attestations: [{ version: 1, verification_material: {}, envelope: {} }],
    },
  ],
};

async function checkPypi(claim: Claim) {
  const [owner, name] = claim.repo.split("/") as [string, string];
  const base = `https://api.github.com/repos/${claim.repo}`;
  const reads: string[] = [];
  const normPkg = claim.pkg.toLowerCase().replace(/[-_.]+/g, "-");
  const wheelName = `${normPkg.replace(/-/g, "_")}-1.0.0-py3-none-any.whl`;
  const provUrl = `https://pypi.org/integrity/${encodeURIComponent(normPkg)}/1.0.0/${encodeURIComponent(wheelName)}/provenance`;
  const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });

  const transport: Transport = async (url): Promise<HttpResponse> => {
    if (url === `https://pypi.org/pypi/${encodeURIComponent(normPkg)}/json`) {
      return json({
        info: {
          name: claim.pkg,
          version: "1.0.0",
          project_urls: { Repository: `https://github.com/${claim.repo}` },
        },
        urls: claim.provenance ? [{ filename: wheelName, packagetype: "bdist_wheel" }] : [],
      });
    }
    if (url === provUrl) {
      if (claim.provenance === "valid") return json(VALID_PROVENANCE);
      if (claim.provenance === "empty") return json({ version: 1, attestation_bundles: [{ attestations: [] }] });
      if (claim.provenance === "500") return { status: 500, headers: {}, body: "Internal Server Error" };
      if (claim.provenance === "network-error") throw new TypeError("fetch failed");
      return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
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
  const result = await checker.check(`pypi:${claim.pkg}`);
  return {
    result,
    reads,
    mismatch: result.evidence.some((e) => e.ruleId === "PYPI_REPOSITORY_MISMATCH"),
    hasProvRule: result.trust.some((e) => e.ruleId === "PYPI_PROVENANCE"),
  };
}

describe("PyPI PEP 740 provenance", () => {
  it("clears PYPI_REPOSITORY_MISMATCH, skips manifest reads, and awards PYPI_PROVENANCE (-15) when attestation exists", async () => {
    const { result, reads, mismatch, hasProvRule } = await checkPypi({
      pkg: "renamed-pkg",
      repo: "acme/platform",
      readme: "# Acme Platform\n",
      files: { "pyproject.toml": '[project]\nname = "something-else"\n' },
      provenance: "valid",
    });
    expect(mismatch).toBe(false);
    expect(hasProvRule).toBe(true);
    expect(result.trust.find((e) => e.ruleId === "PYPI_PROVENANCE")?.weight).toBe(-15);
    expect(reads).toEqual([]);
    expect(result.verdict).toBe("no-lure-signals");
  });

  it.each(["404", "500", "network-error", "empty"] as const)(
    "falls back to hasProvenance: false on %s from PyPI Integrity API without failing the check",
    async (mode) => {
      const { result, mismatch, hasProvRule } = await checkPypi({
        pkg: "spoofed-pkg",
        repo: "acme/platform",
        readme: "# Acme Platform\n",
        files: { "pyproject.toml": '[project]\nname = "acme-platform"\n' },
        provenance: mode,
      });
      expect(hasProvRule).toBe(false);
      expect(mismatch).toBe(true);
      expect(result.verdict).toBe("review");
      expect(result.score).toBe(40);
      expect(result.coverage.complete).toBe(true);
    },
  );

  it("prefers wheel over sdist when querying the Integrity API", async () => {
    const seenUrls: string[] = [];
    const transport: Transport = async (url): Promise<HttpResponse> => {
      seenUrls.push(url);
      if (url === "https://pypi.org/pypi/my-tool/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: { name: "my-tool", version: "2.1.0", project_urls: { Source: "https://github.com/acme/my-tool" } },
            urls: [
              { filename: "my_tool-2.1.0.tar.gz", packagetype: "sdist" },
              { filename: "my_tool-2.1.0-py3-none-any.whl", packagetype: "bdist_wheel" },
            ],
          }),
        };
      }
      if (url === "https://pypi.org/integrity/my-tool/2.1.0/my_tool-2.1.0-py3-none-any.whl/provenance") {
        return { status: 200, headers: {}, body: JSON.stringify(VALID_PROVENANCE) };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const http = new Http({ transport, cacheDir: null });
    const info = await lookupPypi(http, "My_Tool");
    expect(info).toEqual({
      name: "my-tool",
      repository: { owner: "acme", repo: "my-tool" },
      hasProvenance: true,
      latest: "2.1.0",
    });
    expect(seenUrls).toEqual([
      "https://pypi.org/pypi/my-tool/json",
      "https://pypi.org/integrity/my-tool/2.1.0/my_tool-2.1.0-py3-none-any.whl/provenance",
    ]);
  });
});

describe("PyPI non-GitHub host diagnostics", () => {
  it("distinguishes non-GitHub PyPI hosts from missing repository metadata and reports latest version and provenance", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/gitlab-py/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "gitlab-py",
              version: "3.2.0",
              project_urls: { Source: "https://gitlab.com/acme/gitlab-py" },
            },
            urls: [{ filename: "gitlab_py-3.2.0-py3-none-any.whl", packagetype: "bdist_wheel" }],
          }),
        };
      }
      if (url === "https://pypi.org/integrity/gitlab-py/3.2.0/gitlab_py-3.2.0-py3-none-any.whl/provenance") {
        return { status: 200, headers: {}, body: JSON.stringify(VALID_PROVENANCE) };
      }
      if (url === "https://pypi.org/pypi/no-meta-py/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "no-meta-py",
              version: "0.4.0",
              home_page: "https://example.com/no-meta-py",
              project_urls: { Documentation: "https://docs.example.com/no-meta-py" },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });

    const gitlab = await checker.check("pypi:gitlab-py");
    expect(gitlab.verdict).toBe("incomplete");
    expect(gitlab.repositoryHost).toBe("gitlab.com");
    expect(gitlab.repositoryUrl).toBe("https://gitlab.com/acme/gitlab-py");
    expect(gitlab.latestVersion).toBe("3.2.0");
    expect(gitlab.hasProvenance).toBe(true);
    expect(gitlab.error).toContain("gitlab.com");
    expect(gitlab.error).toContain("3.2.0");
    expect(gitlab.error).toContain("provenance: yes");
    expect(formatResult(gitlab, "en")).toContain("non-GitHub repository on gitlab.com");
    expect(formatResult(gitlab, "zh")).toContain("主机：gitlab.com");
    expect(formatResult(gitlab, "zh")).toContain("最新版本：3.2.0");
    expect(formatResult(gitlab, "zh")).toContain("PyPI provenance：有");

    const missing = await checker.check("pypi:no-meta-py");
    expect(missing.verdict).toBe("incomplete");
    expect(missing.repositoryHost).toBeUndefined();
    expect(missing.repositoryUrl).toBeUndefined();
    expect(missing.latestVersion).toBe("0.4.0");
    expect(missing.hasProvenance).toBe(false);
    expect(missing.error).toContain("missing repository metadata");
    expect(missing.error).toContain("0.4.0");
    expect(missing.error).toContain("provenance: no");
    expect(formatResult(missing, "en")).toContain("missing repository metadata");
    expect(formatResult(missing, "zh")).toContain("缺少仓库元数据");
  });
});

describe("PyPI manifest vouching via pyproject.toml and setup.cfg", () => {
  it("vouches for renamed or monorepo packages via root or nested pyproject.toml ([project] and [tool.poetry]) and setup.cfg", async () => {
    const cases: [string, Claim, string[]][] = [
      [
        "root pyproject.toml [project]",
        {
          pkg: "acme-mcp-toolkit",
          repo: "acme/platform",
          readme: "# Acme Platform\n",
          files: { "pyproject.toml": '[project]\nname = "Acme_MCP.Toolkit"\nversion = "1.0.0"\n' },
        },
        ["pyproject.toml"],
      ],
      [
        "root pyproject.toml [tool.poetry]",
        {
          pkg: "acme-mcp-toolkit",
          repo: "acme/platform",
          readme: "# Acme Platform\n",
          files: { "pyproject.toml": "[tool.poetry]\nname = 'acme-mcp-toolkit'\nversion = '1.0.0'\n" },
        },
        ["pyproject.toml"],
      ],
      [
        "root setup.cfg [metadata]",
        {
          pkg: "acme-mcp-toolkit",
          repo: "acme/platform",
          readme: "# Acme Platform\n",
          files: { "setup.cfg": "[metadata]\nname = acme_mcp_toolkit\nversion = 1.0.0\n" },
        },
        ["setup.cfg"],
      ],
      [
        "nested monorepo pyproject.toml",
        {
          pkg: "acme-toolkit-mcp",
          repo: "acme/monorepo",
          readme: "# Acme Monorepo\n",
          files: {
            "pyproject.toml": '[project]\nname = "acme-workspace"\n',
            "packages/toolkit/pyproject.toml": '[project]\nname = "acme-toolkit-mcp"\n',
          },
        },
        ["pyproject.toml", "packages/toolkit/pyproject.toml"],
      ],
      [
        "nested monorepo setup.cfg with colon syntax",
        {
          pkg: "acme-toolkit-mcp",
          repo: "acme/monorepo",
          readme: "# Acme Monorepo\n",
          files: {
            "packages/mcp/setup.cfg": "[metadata]\nname: acme-toolkit-mcp\n",
          },
        },
        ["packages/mcp/setup.cfg"],
      ],
    ];

    for (const [label, claim, expectedReads] of cases) {
      const { result, reads, mismatch } = await checkPypi(claim);
      expect(mismatch, label).toBe(false);
      expect(result.verdict, label).toBe("no-lure-signals");
      expect(result.coverage.complete, label).toBe(true);
      expect(reads, label).toEqual(expectedReads);
    }
  });

  it("rejects author names, private manifests, sample/test dirs, and unrelated names", async () => {
    const authorsOnly = await checkPypi({
      pkg: "alice",
      repo: "acme/platform",
      readme: "# Acme\n",
      files: {
        "pyproject.toml": '[project]\nversion = "1.0.0"\n\n[[project.authors]]\nname = "alice"\n',
      },
    });
    expect(authorsOnly.mismatch).toBe(true);

    const privatePyproject = await checkPypi({
      pkg: "internal-tool",
      repo: "acme/platform",
      readme: "# Acme\n",
      files: {
        "pyproject.toml": '[project]\nname = "internal-tool"\nclassifiers = ["Private :: Do Not Upload"]\n',
      },
    });
    expect(privatePyproject.mismatch).toBe(true);

    const privateSetupCfg = await checkPypi({
      pkg: "internal-tool",
      repo: "acme/platform",
      readme: "# Acme\n",
      files: {
        "setup.cfg": "[metadata]\nname = internal-tool\nclassifiers =\n    Private :: Do Not Upload\n",
      },
    });
    expect(privateSetupCfg.mismatch).toBe(true);

    for (const dir of ["examples", "templates", "tests", "test/fixtures", "demo", "e2e", "node_modules"]) {
      const sample = await checkPypi({
        pkg: "acme-starter",
        repo: "acme/platform",
        readme: "# Acme\n",
        files: { [`${dir}/starter/pyproject.toml`]: '[project]\nname = "acme-starter"\n' },
      });
      expect(sample.mismatch, dir).toBe(true);
      expect(sample.reads, dir).toEqual([]);
    }
  });

  it("reads at most 3 candidate manifests and reports partial coverage on fetch errors or 404", async () => {
    const dirs = ["docs", "mcp", "react", "react-mcp-server", "react-native", "server-mcp"];
    const files = Object.fromEntries(
      dirs.map((d) => [`packages/${d}/pyproject.toml`, `[project]\nname = "other-${d}"\n`]),
    );
    files["pyproject.toml"] = '[project]\nname = "root-workspace"\n';
    const { mismatch, reads } = await checkPypi({
      pkg: "acme-react-mcp",
      repo: "acme/platform",
      readme: "# Acme\n",
      files,
    });
    expect(mismatch).toBe(true);
    expect(reads).toEqual([
      "pyproject.toml",
      "packages/react-mcp-server/pyproject.toml",
      "packages/mcp/pyproject.toml",
    ]);

    const failing = await checkPypi({
      pkg: "acme-mcp",
      repo: "acme/platform",
      readme: "# Acme\n",
      files: { "pyproject.toml": '[project]\nname = "acme-mcp"\n' },
      failing: ["pyproject.toml"],
    });
    expect(failing.mismatch).toBe(true);
    expect(failing.result.coverage.complete).toBe(false);
    expect(failing.result.coverage.missing).toContain("pypiLinkFiles");

    const gone = await checkPypi({
      pkg: "acme-mcp",
      repo: "acme/platform",
      readme: "# Acme\n",
      files: { "pyproject.toml": '[project]\nname = "acme-mcp"\n' },
      gone: ["pyproject.toml"],
    });
    expect(gone.mismatch).toBe(true);
    expect(gone.result.coverage.complete).toBe(false);
    expect(gone.result.coverage.missing).toEqual(["pypiLinkFiles"]);
    expect(gone.result.failureReason).toBeUndefined();
  });
});
