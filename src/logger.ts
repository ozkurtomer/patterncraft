/**
 * Human-readable step logger. Everything goes to stderr so that stdout stays
 * clean for machine output (JSON results, and the MCP stdio protocol).
 */

const useColor = !process.env.NO_COLOR && process.stderr.isTTY === true;

function paint(code: number, text: string): string {
  return useColor ? `\u001b[${code}m${text}\u001b[0m` : text;
}

export const color = {
  bold: (t: string) => paint(1, t),
  dim: (t: string) => paint(2, t),
  red: (t: string) => paint(31, t),
  green: (t: string) => paint(32, t),
  yellow: (t: string) => paint(33, t),
  blue: (t: string) => paint(34, t),
  magenta: (t: string) => paint(35, t),
  cyan: (t: string) => paint(36, t),
};

export type LogLevel = 'silent' | 'error' | 'info' | 'debug';

const levelRank: Record<LogLevel, number> = { silent: 0, error: 1, info: 2, debug: 3 };

export class Logger {
  constructor(
    private level: LogLevel = (process.env.PATTERNCRAFT_LOG as LogLevel | undefined) ?? 'info',
    private readonly sink: (line: string) => void = (line) => process.stderr.write(line + '\n'),
  ) {}

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  private enabled(level: LogLevel): boolean {
    return levelRank[this.level] >= levelRank[level];
  }

  info(message: string): void {
    if (this.enabled('info')) this.sink(message);
  }

  debug(message: string): void {
    if (this.enabled('debug')) this.sink(color.dim(message));
  }

  warn(message: string): void {
    if (this.enabled('info')) this.sink(color.yellow(`! ${message}`));
  }

  error(message: string): void {
    if (this.enabled('error')) this.sink(color.red(`✖ ${message}`));
  }

  success(message: string): void {
    if (this.enabled('info')) this.sink(color.green(`✔ ${message}`));
  }

  /** One agent-loop step, e.g. `[step 2/8] write_adapted_file src/retry.ts`. */
  step(index: number, max: number, title: string, detail = ''): void {
    if (!this.enabled('info')) return;
    const head = color.cyan(`[step ${index}/${max}]`);
    this.sink(`${head} ${color.bold(title)}${detail ? ' ' + color.dim(detail) : ''}`);
  }

  /** Print a unified diff with +/- coloring. */
  diff(patch: string): void {
    if (!this.enabled('info')) return;
    for (const line of patch.split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---')) this.sink(color.bold(line));
      else if (line.startsWith('+')) this.sink(color.green(line));
      else if (line.startsWith('-')) this.sink(color.red(line));
      else if (line.startsWith('@@')) this.sink(color.magenta(line));
      else this.sink(line);
    }
  }
}

export const logger = new Logger();
