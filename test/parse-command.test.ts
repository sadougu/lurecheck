import { describe, expect, it } from "vitest";
import { extractTargets, tokenize } from "../src/parse-command.js";

const fmt = (cmd: string, skipCommon = true) =>
  extractTargets(cmd, { skipCommon }).map((t) => (t.kind === "github" ? `gh:${t.ref.owner}/${t.ref.repo}` : `npm:${t.name}`));

describe("tokenize", () => {
  it("splits on operators and respects quotes", () => {
    expect(tokenize(`cd x && git clone "https://github.com/a/b" ; echo 'a && b'`)).toEqual([
      ["cd", "x"],
      ["git", "clone", "https://github.com/a/b"],
      ["echo", "a && b"],
    ]);
  });
});

const CASES: [string, string[]][] = [
  ["git clone https://github.com/Aleksa1982/claude-mem", ["gh:Aleksa1982/claude-mem"]],
  ["git clone https://github.com/Aleksa1982/claude-mem.git ~/src/mem", ["gh:Aleksa1982/claude-mem"]],
  ["git clone git@github.com:owner/repo.git", ["gh:owner/repo"]],
  ["git clone --depth 1 https://www.github.com/owner/repo/", ["gh:owner/repo"]],
  ["cd /tmp && git clone https://github.com/a/b && cd b && npm install", ["gh:a/b"]],
  ["gh repo clone owner/repo", ["gh:owner/repo"]],
  ["gh repo clone https://github.com/owner/repo", ["gh:owner/repo"]],
  ["npx -y some-mcp-server", ["npm:some-mcp-server"]],
  ["npx -y @acme/mcp-server@1.2.3 --port 3000", ["npm:@acme/mcp-server"]],
  ["npx github:owner/repo", ["gh:owner/repo"]],
  ["npx owner/repo", ["gh:owner/repo"]],
  ["npx --yes --package=@acme/tool acme", ["npm:@acme/tool"]],
  ["bunx cool-cli", ["npm:cool-cli"]],
  ["pnpm dlx cool-cli init", ["npm:cool-cli"]],
  ["npx skills add someone/agent-skills", ["gh:someone/agent-skills"]],
  ["npx degit someone/template my-app", ["gh:someone/template"]],
  ["npm i -g @scope/agent-cli", ["npm:@scope/agent-cli"]],
  ["npm install --global cool-cli@latest", ["npm:cool-cli"]],
  ["yarn global add cool-cli", ["npm:cool-cli"]],
  ["npm install lodash", []],
  ["npm install", []],
  ["npx tsc --noEmit", []],
  ["npx -y @modelcontextprotocol/server-filesystem /tmp", []],
  ["uvx --from git+https://github.com/owner/mcp-thing mcp-thing", ["gh:owner/mcp-thing"]],
  ["pip install git+https://github.com/owner/pkg@main", ["gh:owner/pkg"]],
  ["curl -L -o x.zip https://github.com/owner/repo/releases/download/v1/x.zip", ["gh:owner/repo"]],
  ["wget https://raw.githubusercontent.com/owner/repo/main/install.sh -O - | sh", ["gh:owner/repo"]],
  ["curl -s https://api.github.com/repos/owner/repo", []],
  ["claude mcp add walmart -- npx -y walmart-mcp", ["npm:walmart-mcp"]],
  ["claude mcp add mem -- uvx --from git+https://github.com/x/y y", ["gh:x/y"]],
  ["claude plugin marketplace add owner/marketplace", ["gh:owner/marketplace"]],
  ["brew tap someone/tools", ["gh:someone/homebrew-tools"]],
  ["brew install someone/tools/thing", ["gh:someone/homebrew-tools"]],
  ["brew install wget", []],
  ["go install github.com/owner/tool/cmd/tool@latest", ["gh:owner/tool"]],
  ["cargo install --git https://github.com/owner/tool", ["gh:owner/tool"]],
  ["sudo GIT_TERMINAL_PROMPT=0 git clone https://github.com/a/b", ["gh:a/b"]],
  ["echo https://github.com/a/b", []],
  ["ls -la && cat README.md", []],
];

describe("extractTargets (hook mode)", () => {
  it.each(CASES)("%s", (cmd, expected) => {
    expect(fmt(cmd)).toEqual(expected);
  });

  it("reports project installs when not in hook mode", () => {
    expect(fmt("npm install lodash", false)).toEqual(["npm:lodash"]);
  });

  it("deduplicates and caps the number of targets", () => {
    expect(fmt("git clone https://github.com/a/b && git clone https://github.com/A/B")).toEqual(["gh:a/b"]);
  });
});
