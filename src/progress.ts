import { sanitizeInlineText } from "./util.js";

export interface ProgressStream {
  isTTY?: boolean;
  columns?: number;
  write(chunk: string): boolean;
}

export interface ProgressReporterOptions {
  stream?: ProgressStream;
  disabled?: boolean;
  env?: NodeJS.ProcessEnv;
}

const CLEAR_LINE = "\r\x1b[K";

function isCiEnv(env: NodeJS.ProcessEnv): boolean {
  const ci = env.CI?.trim().toLowerCase();
  return Boolean(ci && ci !== "0" && ci !== "false");
}

/**
 * Zero-dependency in-place stderr progress reporter.
 * Only writes when stderr is a TTY, CI is not set, and progress is not explicitly disabled.
 */
export class ProgressReporter {
  private readonly stream: ProgressStream;
  readonly enabled: boolean;
  private active = false;

  constructor(opts: ProgressReporterOptions = {}) {
    this.stream = opts.stream ?? process.stderr;
    const env = opts.env ?? process.env;
    this.enabled = !opts.disabled && Boolean(this.stream.isTTY) && !isCiEnv(env);
  }

  update(message: string): void {
    if (!this.enabled) return;
    const cols = typeof this.stream.columns === "number" && this.stream.columns > 0 ? this.stream.columns : 80;
    const maxLen = Math.max(20, cols - 2);
    const line = sanitizeInlineText(message, maxLen);
    this.stream.write(`${CLEAR_LINE}${line}`);
    this.active = true;
  }

  clear(): void {
    if (!this.enabled || !this.active) return;
    this.stream.write(CLEAR_LINE);
    this.active = false;
  }
}
