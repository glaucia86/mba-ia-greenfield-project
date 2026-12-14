import { execFile, type ExecFileException } from 'node:child_process';

export interface ExecFileResult {
  stdout: Buffer;
  stderr: string;
}

// Presigned URLs carry a time-limited signature in the query string; keep it
// out of error messages, logs and the job's failedReason.
function redactUrlQueries(text: string): string {
  return text.replace(/(https?:\/\/[^\s?]+)\?\S*/g, '$1?<redacted>');
}

export class ExecFileError extends Error {
  constructor(
    readonly command: string,
    readonly cause: ExecFileException,
    readonly stderr: string,
  ) {
    super(
      redactUrlQueries(`${command} failed: ${stderr.trim() || cause.message}`),
    );
    this.name = 'ExecFileError';
  }

  // true when the process ran and exited non-zero (not a spawn error,
  // timeout kill or signal).
  get exitedWithError(): boolean {
    return typeof this.cause.code === 'number' && !this.cause.killed;
  }
}

export function runExecFile(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { encoding: 'buffer', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const stderrText = stderr.toString('utf8');
        if (error) {
          reject(new ExecFileError(command, error, stderrText));
          return;
        }
        resolve({ stdout, stderr: stderrText });
      },
    );
  });
}
