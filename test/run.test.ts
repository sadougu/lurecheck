import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { main } from "../src/cli.js";
import { evaluateRunDecision, parseRunArgs, runCommand } from "../src/run.js";
import { emptyScoreBreakdown } from "../src/score.js";
import type { CheckResult, Verdict } from "../src/types.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

function makeResult(verdict: Verdict, overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    target: "evil/lure-repo",
    repo: "evil/lure-repo",
    verdict,
    score: verdict === "known-malicious" || verdict === "high" ? 100 : verdict === "review" ? 40 : 0,
    scoreBreakdown: emptyScoreBreakdown(),
    evidence: [],
    trust: [],
    coverage: { complete: verdict !== "incomplete", missing: verdict === "incomplete" ? ["readme"] : [] },
    apiCalls: 0,
    checkedAt: "2026-12-29T00:00:00Z",
    ...overrides,
  };
}

function makeStream() {
  let buf = "";
  return {
    write(chunk: string | Uint8Array): boolean {
      buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    },
    text(): string {
      return buf;
    },
  };
}

describe("parseRunArgs", () => {
  it("stops option parsing at -- and preserves child flags", () => {
    const parsed = parseRunArgs(["--no-ioc", "--lang", "zh", "--", "npx", "-y", "some-pkg", "--lang", "en", "--json"]);
    expect(parsed.noIoc).toBe(true);
    expect(parsed.lang).toBe("zh");
    expect(parsed.unknown).toEqual([]);
    expect(parsed.command).toEqual(["npx", "-y", "some-pkg", "--lang", "en", "--json"]);
  });

  it("stops option parsing at the first positional command token even without --", () => {
    const parsed = parseRunArgs(["--no-ioc", "npm", "install", "--save-dev", "foo"]);
    expect(parsed.noIoc).toBe(true);
    expect(parsed.unknown).toEqual([]);
    expect(parsed.command).toEqual(["npm", "install", "--save-dev", "foo"]);
  });

  it("flags unknown options before the command and validates --lang", () => {
    expect(parseRunArgs(["--bogus", "echo", "hi"]).unknown).toEqual(["--bogus"]);
    expect(parseRunArgs(["--lang", "fr", "echo", "hi"]).langError).toEqual({ kind: "unsupported", value: "fr" });
    expect(parseRunArgs(["--lang="]).langError).toEqual({ kind: "missing" });
  });
});

describe("evaluateRunDecision", () => {
  it("blocks known-malicious even when allowlisted or highAction=ask", () => {
    const decision = evaluateRunDecision([makeResult("known-malicious")], {
      lang: "en",
      isTTY: true,
      highAction: "ask",
      allow: new Set(["evil/lure-repo"]),
    });
    expect(decision.action).toBe("block");
    if (decision.action === "block") {
      expect(decision.exitCode).toBe(3);
    }
  });

  it("allows heuristic high when allowlisted via LURECHECK_ALLOW", () => {
    const decision = evaluateRunDecision([makeResult("high")], {
      lang: "en",
      isTTY: false,
      highAction: "deny",
      allow: new Set(["evil/lure-repo"]),
    });
    expect(decision).toEqual({ action: "execute", warnings: [] });
  });

  it("prompts on TTY for review and fails open on non-TTY with a warning", () => {
    const tty = evaluateRunDecision([makeResult("review")], {
      lang: "en",
      isTTY: true,
      highAction: "deny",
      allow: new Set(),
    });
    expect(tty.action).toBe("prompt");
    if (tty.action === "prompt") expect(tty.exitCodeIfDeclined).toBe(2);

    const nonTty = evaluateRunDecision([makeResult("review")], {
      lang: "en",
      isTTY: false,
      highAction: "deny",
      allow: new Set(),
    });
    expect(nonTty.action).toBe("execute");
    if (nonTty.action === "execute") {
      expect(nonTty.warnings.join("\n")).toContain("not a TTY");
    }
  });

  it("prompts on TTY for high when highAction=ask and fails closed on non-TTY", () => {
    const tty = evaluateRunDecision([makeResult("high")], {
      lang: "en",
      isTTY: true,
      highAction: "ask",
      allow: new Set(),
    });
    expect(tty.action).toBe("prompt");
    if (tty.action === "prompt") expect(tty.exitCodeIfDeclined).toBe(3);

    const nonTty = evaluateRunDecision([makeResult("high")], {
      lang: "en",
      isTTY: false,
      highAction: "ask",
      allow: new Set(),
    });
    expect(nonTty.action).toBe("block");
    if (nonTty.action === "block") expect(nonTty.exitCode).toBe(3);
  });
});

describe("lurecheck run", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LURECHECK_FIXTURE_DIR;
    delete process.env.LURECHECK_NO_IOC;
  });

  it("executes zero-target commands immediately and forwards exit codes", async () => {
    const code0 = await main(["run", "--", "echo", "ok"]);
    expect(code0).toBe(0);

    const code42 = await runCommand(["--", process.execPath, "-e", "process.exit(42)"]);
    expect(code42).toBe(42);
  });

  it("blocks git clone of sadougu/lurecheck-demo-lure, prints risk report, and exits with code 3", async () => {
    const stderr = makeStream();
    const spawn = vi.fn().mockResolvedValue(0);
    const code = await runCommand(
      ["--no-ioc", "--", "git", "clone", "https://github.com/sadougu/lurecheck-demo-lure"],
      {
        env: { LURECHECK_FIXTURE_DIR: join(FIX, "sadougu_lurecheck-demo-lure"), LURECHECK_NO_IOC: "1" },
        isTTY: false,
        stderr,
        spawn,
      },
    );
    expect(code).toBe(3);
    expect(spawn).not.toHaveBeenCalled();
    expect(stderr.text()).toContain("sadougu/lurecheck-demo-lure");
    expect(stderr.text()).toContain("HIGH RISK");
  });

  it("executes clean targets and checks npm install / pip install commands (skipCommon: false)", async () => {
    const checker = new Checker({ ioc: null });
    const checkSpy = vi.spyOn(checker, "check").mockResolvedValue(makeResult("no-lure-signals"));
    const spawn = vi.fn().mockResolvedValue(0);

    const npmCode = await runCommand(["--", "npm", "install", "some-unfamiliar-pkg"], {
      checker,
      isTTY: false,
      spawn,
    });
    expect(npmCode).toBe(0);
    expect(checkSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "npm", name: "some-unfamiliar-pkg" }),
      expect.any(Object),
    );
    expect(spawn).toHaveBeenCalledWith(["npm", "install", "some-unfamiliar-pkg"]);

    checkSpy.mockClear();
    spawn.mockClear();
    const pipCode = await runCommand(["--", "pip", "install", "some-pypi-pkg"], {
      checker,
      isTTY: false,
      spawn,
    });
    expect(pipCode).toBe(0);
    expect(checkSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "pypi", name: "some-pypi-pkg" }),
      expect.any(Object),
    );
    expect(spawn).toHaveBeenCalledWith(["pip", "install", "some-pypi-pkg"]);
  });

  it("prompts on TTY for review and respects user accept/decline", async () => {
    const checker = new Checker({ ioc: null });
    vi.spyOn(checker, "check").mockResolvedValue(makeResult("review"));
    const stderr = makeStream();
    const spawn = vi.fn().mockResolvedValue(0);

    const declined = await runCommand(["--", "git", "clone", "https://github.com/evil/lure-repo"], {
      checker,
      isTTY: true,
      stderr,
      spawn,
      confirm: async () => false,
    });
    expect(declined).toBe(2);
    expect(spawn).not.toHaveBeenCalled();

    const accepted = await runCommand(["--", "git", "clone", "https://github.com/evil/lure-repo"], {
      checker,
      isTTY: true,
      stderr,
      spawn,
      confirm: async () => true,
    });
    expect(accepted).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("prompts on TTY for high when LURECHECK_HIGH_ACTION=ask and fails closed when non-TTY", async () => {
    const checker = new Checker({ ioc: null });
    vi.spyOn(checker, "check").mockResolvedValue(makeResult("high"));
    const stderr = makeStream();
    const spawn = vi.fn().mockResolvedValue(0);

    const nonTtyCode = await runCommand(["--", "git", "clone", "https://github.com/evil/lure-repo"], {
      checker,
      env: { LURECHECK_HIGH_ACTION: "ask" },
      isTTY: false,
      stderr,
      spawn,
      confirm: vi.fn().mockResolvedValue(true),
    });
    expect(nonTtyCode).toBe(3);
    expect(spawn).not.toHaveBeenCalled();

    const ttyAccepted = await runCommand(["--", "git", "clone", "https://github.com/evil/lure-repo"], {
      checker,
      env: { LURECHECK_HIGH_ACTION: "ask" },
      isTTY: true,
      stderr,
      spawn,
      confirm: async () => true,
    });
    expect(ttyAccepted).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("fails open with warning on timeout and on internal checker error", async () => {
    const slowChecker = new Checker({ ioc: null });
    vi.spyOn(slowChecker, "check").mockImplementation(
      () => new Promise(() => {}), // never resolves
    );
    const stderr = makeStream();
    const spawn = vi.fn().mockResolvedValue(0);

    const timedOutCode = await runCommand(["--", "git", "clone", "https://github.com/evil/lure-repo"], {
      checker: slowChecker,
      timeoutMs: 25,
      isTTY: false,
      stderr,
      spawn,
    });
    expect(timedOutCode).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(stderr.text()).toContain("timed out");

    const errorChecker = new Checker({ ioc: null });
    vi.spyOn(errorChecker, "check").mockRejectedValue(new Error("boom"));
    const errStderr = makeStream();
    const errSpawn = vi.fn().mockResolvedValue(0);
    const errCode = await runCommand(["--", "git", "clone", "https://github.com/evil/lure-repo"], {
      checker: errorChecker,
      isTTY: false,
      stderr: errStderr,
      spawn: errSpawn,
    });
    expect(errCode).toBe(0);
    expect(errSpawn).toHaveBeenCalledTimes(1);
    expect(errStderr.text()).toContain("boom");
  });

  it("prints help and rejects missing commands or unknown flags", async () => {
    const stdout = makeStream();
    const stderr = makeStream();
    expect(await runCommand(["--help"], { stdout, stderr })).toBe(0);
    expect(stdout.text()).toContain("lurecheck run");

    expect(await runCommand([], { stdout, stderr })).toBe(1);
    expect(await runCommand(["--unknown-opt", "echo", "hi"], { stdout, stderr })).toBe(1);
  });
});
