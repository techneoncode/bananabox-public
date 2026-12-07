import type { TestOracle } from './graderComment';
import type {
  ReproductionJob,
  ReproductionRunVM,
  TestStep,
} from '../shared/deliveryTypes';
import type { TestResultDetail } from '../shared/types';

/** What a local run produced, reduced to what verdicts need. */
export interface LocalOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface Verdict {
  /** The local run behaved like the grader observed (same exit code, same output when known). */
  reproduced: boolean | null;
  /** The local run meets what the grader expected: it should pass there now. */
  passes: boolean | null;
}

const lf = (s: string) => s.replace(/\r\n/g, '\n');
// The Epilog drops the final newline of the output, so compare without them.
const same = (a: string, b: string) =>
  lf(a).replace(/\n+$/, '') === lf(b).replace(/\n+$/, '');

/** Exit code the grader wanted: the user's own value wins, then the comment. */
export function expectedExit(
  step: TestStep | null,
  oracle: TestOracle,
): number | undefined {
  return step?.expectedExitCode ?? oracle.expectedExit;
}

/** Local timeout: the user's value, then the grader's limit, then 30 s. */
export function stepTimeout(step: TestStep | null, oracle: TestOracle): number {
  return step?.timeoutSeconds ?? oracle.timeoutSeconds ?? 30;
}

/**
 * Compares one local run with the grader's verdict. `null` means there is no
 * evidence to compare with, never a guess: a regex on the tester's output is
 * not applied to the binary's output.
 */
export function judge(
  step: TestStep | null,
  oracle: TestOracle,
  run: LocalOutcome,
): Verdict {
  const crashed = run.code === null && !run.timedOut;
  const exit = expectedExit(step, oracle);
  const stdout = step?.expectedStdout;
  let passes: boolean | null = null;
  if (exit !== undefined || stdout !== undefined) {
    passes = !run.timedOut && !crashed
      && (exit === undefined || run.code === exit)
      && (stdout === undefined || lf(stdout) === lf(run.stdout));
  } else if (oracle.kind === 'timeout' || oracle.kind === 'crash') {
    passes = !run.timedOut && !crashed;
  }

  let reproduced: boolean | null = null;
  const seen = oracle.observed;
  if (oracle.kind === 'passed') {
    reproduced = passes;
  } else if (oracle.kind === 'timeout') {
    reproduced = run.timedOut;
  } else if (oracle.kind === 'crash') {
    reproduced = crashed || run.timedOut;
  } else if (seen && (seen.exit !== undefined
    || seen.stdout !== undefined
    || seen.stderr !== undefined)) {
    reproduced = !run.timedOut
      && (seen.exit === undefined || run.code === seen.exit)
      && (seen.stdout === undefined || same(seen.stdout, run.stdout))
      && (seen.stderr === undefined || same(seen.stderr, run.stderr));
  }
  return { reproduced, passes };
}

const IMPORT_MAX = 500;

/**
 * The commands of a file made by `recipeExport`, ready for the host's usual
 * step validation. Tests the exporter had no command for are skipped, so an
 * import never wipes a command already saved. Null when it is not such a file.
 */
export function recipeImport(
  raw: unknown,
): Array<{ task: string; test: string; step: unknown }> | null {
  const doc = raw as { format?: unknown; version?: unknown; tasks?: unknown };
  if (
    doc?.format !== 'bananabox-recipes'
    || doc.version !== 1
    || !Array.isArray(doc.tasks)
  ) {
    return null;
  }

  const items: Array<{ task: string; test: string; step: unknown }> = [];
  for (const task of doc.tasks) {
    if (typeof task?.task !== 'string' || !Array.isArray(task.tests)) continue;
    for (const test of task.tests) {
      const step = test?.recipe;
      if (typeof test?.name !== 'string' || !Array.isArray(step?.command)) {
        continue;
      }
      items.push({ task: task.task, test: test.name, step });
      if (items.length >= IMPORT_MAX) return items;
    }
  }
  return items;
}

const OUTPUT_MAX = 4000;
const clip = (s: string) =>
  (s.length > OUTPUT_MAX ? `${s.slice(0, OUTPUT_MAX)}…` : s);

/**
 * Every recipe of a grader run in one JSON-ready object, to share when a recipe
 * disagrees with the grader: per test, what the grader reported, the recipe, and
 * the last local result of that run.
 */
export function recipeExport(
  project: string,
  detail: TestResultDetail,
  job: ReproductionJob,
  run: ReproductionRunVM | undefined,
) {
  const local = run?.resultId === detail.id ? run : undefined;
  return {
    format: 'bananabox-recipes',
    version: 1,
    project,
    graderRun: {
      id: detail.id,
      date: detail.date,
      commit: detail.commit,
      score: detail.score,
    },
    builds: job.builds,
    buildAssumed: job.buildAssumed,
    localBuild: local?.build
      ? {
        command: local.build.command,
        status: local.build.status,
        stderr: clip(local.build.stderr),
      }
      : null,
    tasks: job.tasks.map(task => ({
      task: task.task,
      ...(task.legacy ? { legacy: true } : {}),
      tests: task.tests.map((test) => {
        const graded = detail.tasks
          .find(x => x.name === task.task)
          ?.tests?.find(x => x.name === test.name);
        const ran = local?.tasks
          .find(x => x.task === task.task)
          ?.tests.find(x => x.name === test.name);
        return {
          name: test.name,
          grader: graded
            ? { passed: graded.passed, crashed: graded.crashed, comment: graded.comment }
            : null,
          oracle: test.oracle,
          recipe: test.step,
          local: ran
            ? {
              status: ran.status,
              command: ran.command,
              exitCode: ran.exitCode,
              timedOut: ran.timedOut,
              expectedExitCode: ran.expectedExitCode,
              expectedStdout: ran.expectedStdout,
              stdout: clip(ran.stdout),
              stderr: clip(ran.stderr),
              reproduced: ran.reproduced,
              passes: ran.passes,
              error: ran.error,
            }
            : null,
        };
      }),
    })),
  };
}
