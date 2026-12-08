import { spawn } from 'node:child_process';
import { truncateTail } from '../util/text.js';

export interface VerifyResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
}

/**
 * Run the project's verification command (build / typecheck / lint / test).
 * The command comes from detection or user configuration, never from the LLM.
 */
export function runVerification(command: string, cwd: string, timeoutSec = 180, maxOutput = 12_000): Promise<VerifyResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, CI: '1', FORCE_COLOR: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const append = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (output.length > maxOutput * 4) output = output.slice(-maxOutput * 2);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutSec * 1000);
    const finish = (exitCode: number | null) => {
      clearTimeout(timer);
      resolve({
        command,
        ok: exitCode === 0 && !timedOut,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        output: truncateTail(output.trim(), maxOutput),
      });
    };
    child.on('error', (error) => {
      output += `\n${error.message}`;
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}
