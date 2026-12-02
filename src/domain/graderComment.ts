/**
 * Reads the `comment` MyEpitech attaches to each grader test
 * (`FullSkillReport.tests[].comment`). The grader never prints the command it
 * ran, so this is the only ground truth for what it expected and what it
 * observed. Nothing here is guessed: unknown shapes stay `other`.
 */

export interface ObservedRun {
  stdout?: string;
  stderr?: string;
  exit?: number;
}

export interface TestOracle {
  kind: 'passed' | 'output' | 'exit' | 'timeout' | 'crash' | 'other';
  /** Regex the tester's output had to match, which is not always the binary's. */
  pattern?: string;
  /** What the tester printed instead. */
  actual?: string;
  /** The student binary's own run, from the tester's Epilog block when present. */
  observed?: ObservedRun;
  expectedExit?: number;
  timeoutSeconds?: number;
  message: string;
}

const OUTPUT = /^Test failure: The output must match the regular expression '([\s\S]*?)', but it was '([\s\S]*)'\s*$/;
const EXIT = /^Test failure: Expected exit status (-?\d+), got (-?\d+)\.?\s*$/;
const TIMEOUT = /^Crashed - Timed out after (\d+(?:\.\d+)?)\s*s/i;

/** `STUDENT_BINARY_*` sections the Epitech testers print after a run. */
export function parseEpilog(text: string): ObservedRun | undefined {
  const exit = /STUDENT_BINARY_EXITVALUE:\s*(-?\d+)/.exec(text);
  const stdout = /STUDENT_BINARY_STDOUT_OUTPUT:\n([\s\S]*?)\nSTUDENT_BINARY_STDERR_OUTPUT:/.exec(text);
  const stderr = /STUDENT_BINARY_STDERR_OUTPUT:\n([\s\S]*?)\nSTUDENT_BINARY_EXITVALUE:/.exec(text);
  if (!exit && !stdout && !stderr) return undefined;
  return {
    ...(stdout ? { stdout: stdout[1] } : {}),
    ...(stderr ? { stderr: stderr[1] } : {}),
    ...(exit ? { exit: Number(exit[1]) } : {}),
  };
}

export function parseTestComment(comment: string, passed = false): TestOracle {
  const message = comment.trim();
  if (passed || message === 'PASSED') return { kind: 'passed', message };
  const output = OUTPUT.exec(message);
  if (output) {
    const observed = parseEpilog(output[2]);
    return {
      kind: 'output',
      pattern: output[1],
      actual: output[2],
      ...(observed ? { observed } : {}),
      message,
    };
  }
  const exit = EXIT.exec(message);
  if (exit) {
    return {
      kind: 'exit',
      expectedExit: Number(exit[1]),
      observed: { exit: Number(exit[2]) },
      message,
    };
  }
  const timeout = TIMEOUT.exec(message);
  if (timeout) return { kind: 'timeout', timeoutSeconds: Number(timeout[1]), message };
  if (/^Crashed\b/i.test(message)) return { kind: 'crash', message };
  return { kind: 'other', message };
}

/** Internal id the grader sometimes appends: `Test with -h argument (test_usage_h_arg)`. */
export function testId(name: string): string {
  const m = /\(([A-Za-z_][\w-]*)\)\s*$/.exec(name);
  return m ? m[1] : name.trim();
}

/** Flags hinted by a test id (`test_g_flag` gives `-g`, `test_usage_h_arg` `-h`). */
export function flagHints(name: string): string[] {
  const id = testId(name);
  return [...id.matchAll(/(?:^|_)([a-zA-Z])_(?:flag|arg|option)\b/g)]
    .map(m => `-${m[1]}`);
}
