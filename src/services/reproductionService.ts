import * as vscode from 'vscode';
import { stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { commandLabel, executeLocal, type CommandResult } from '../delivery/process';
import { safeProjectPath } from '../delivery/git';
import { withSandbox } from '../delivery/sandbox';
import type {
  JobTest,
  ReproductionJob,
  ReproductionRunVM,
  TestRunVM,
  TestStep,
} from '../shared/deliveryTypes';
import { expectedExit, judge, stepTimeout } from '../domain/reproduction';
import { firstDifference } from '../domain/textDiff';

/** Output kept per test for the Reproduce tab. */
const SHOWN = 64 * 1024;

export class ReproductionService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<number>();
  readonly onDidChange = this.emitter.event;
  private readonly states = new Map<number, ReproductionRunVM>();
  private readonly running = new Map<number, AbortController>();
  private generation = 0;

  constructor(private readonly t: (key: string) => string) {}

  get(id: number) {
    return this.states.get(id);
  }

  isRunning(id: number) {
    return this.running.has(id);
  }

  cancel(id: number) {
    this.running.get(id)?.abort();
  }

  clear() {
    this.generation++;
    this.running.forEach((a) => a.abort());
    this.running.clear();
    this.states.clear();
  }

  /**
   * Builds once, then replays each grader test in order and judges it against
   * the grader's report.
   */
  async run(id: number, root: string, job: ReproductionJob): Promise<void> {
    if (this.running.has(id)) return;
    if (!vscode.workspace.isTrusted) throw new Error(this.t('delivery.trust'));

    const generation = this.generation;
    const abort = new AbortController();
    this.running.set(id, abort);
    const vm: ReproductionRunVM = {
      projectId: id,
      resultId: job.resultId,
      status: 'running',
      build: job.builds.length
        ? {
            command: job.builds.map(b => commandLabel(b.command)).join(' && '),
            status: 'pending',
            assumed: job.buildAssumed,
            stdout: '',
            stderr: '',
            durationMs: 0,
          }
        : null,
      tasks: job.tasks.map(({ task, tests }) => ({
        task,
        tests: tests.map((x) => initial(x)),
      })),
      error: null,
    };
    const publish = () => {
      if (generation === this.generation) {
        this.states.set(id, structuredClone(vm));
        this.emitter.fire(id);
      }
    };
    const stopRest = (status: TestRunVM['status']) => {
      for (const t of vm.tasks.flatMap(x => x.tests)) {
        if (t.status === 'pending' || t.status === 'running') t.status = status;
      }
    };

    publish();
    try {
      if (vm.build) {
        vm.build.status = 'running';
        publish();
        for (const build of job.builds) {
          const compiled = await executeLocal(root, build, abort.signal);
          vm.build.durationMs += compiled.durationMs;
          vm.build.stdout += compiled.stdout;
          vm.build.stderr += compiled.stderr;
          if (compiled.cancelled || compiled.code !== 0 || compiled.timedOut || compiled.truncated) {
            vm.build.status = compiled.cancelled ? 'cancelled' : 'failed';
            vm.status = compiled.cancelled ? 'cancelled' : 'error';
            vm.error = compiled.cancelled ? null : this.t('reproduce.buildFailed');
            stopRest('cancelled');
            publish();
            return;
          }
        }
        vm.build.status = 'ok';
        publish();
      }

      for (const [i, { tests }] of job.tasks.entries()) {
        for (const [j, test] of tests.entries()) {
          const out = vm.tasks[i].tests[j];
          if (out.status !== 'pending' || !test.step?.command) continue;
          if (abort.signal.aborted) break;

          out.status = 'running';
          publish();
          let result: CommandResult;
          try {
            result = await this.execute(root, test.step, stepTimeout(test.step, test.oracle), abort.signal);
          } catch (e) {
            out.status = 'error';
            out.error = e instanceof Error ? e.message : String(e);
            publish();
            continue;
          }

          // Judged on everything captured; only the start goes to the tab (big boards print megabytes).
          out.outputCut = result.truncated || result.stdout.length > SHOWN || result.stderr.length > SHOWN;
          out.stdout = result.stdout.slice(0, SHOWN);
          out.stderr = result.stderr.slice(0, SHOWN);
          out.exitCode = result.code;
          out.timedOut = result.timedOut;
          out.durationMs = result.durationMs;
          if (result.cancelled) {
            out.status = 'cancelled';
            break;
          }

          const verdict = test.expectedFromLog && test.step.expectedStdout !== undefined
            ? judge({ ...test.step, expectedStdout: undefined }, test.oracle, { ...result })
            : judge(test.step, test.oracle, { ...result });
          if (test.expectedFromLog && test.step.expectedStdout !== undefined && verdict.passes !== false) {
            // Expected text cut from a grader log may be truncated: compare up to its first difference.
            verdict.passes = !result.timedOut && result.code !== null
              && firstDifference(test.step.expectedStdout, result.stdout, { ignoreTrailingNewline: true }) === null;
          }
          out.reproduced = verdict.reproduced;
          out.passes = verdict.passes;

          // A long output is not a failure: an expected output shorter than what was captured still
          // differs from it, so the verdict holds. Only an expected output as long cannot be judged.
          const undecidable = result.truncated && (test.step.expectedStdout?.length ?? -1) >= result.stdout.length;
          out.error = undecidable
            ? this.t('delivery.truncated')
            : result.timedOut ? this.t('delivery.timeout') : null;
          if (undecidable) {
            out.status = 'error';
          } else if (verdict.passes === true) {
            out.status = 'passed';
          } else if (verdict.passes === false) {
            // The grader passed this test: a failing expectation says the recipe is wrong, not the code.
            out.status = test.oracle.kind === 'passed' ? 'mismatch' : 'failed';
          } else {
            out.status = 'ran';
          }
          publish();
        }
      }

      if (abort.signal.aborted) {
        vm.status = 'cancelled';
        stopRest('cancelled');
      } else {
        vm.status = 'done';
      }
      publish();
    } catch (e) {
      vm.status = abort.signal.aborted ? 'cancelled' : 'error';
      vm.error = e instanceof Error ? e.message : String(e);
      stopRest(vm.status === 'cancelled' ? 'cancelled' : 'error');
      publish();
    } finally {
      if (this.running.get(id) === abort) this.running.delete(id);
    }
  }

  /**
   * Runs one step: in the repository, or, when it has a setup, in a fresh
   * temporary folder made from that setup, with `./<binary>` taken from the
   * repository. The folder is always removed.
   */
  private async execute(
    root: string,
    step: TestStep,
    timeoutSeconds: number,
    signal: AbortSignal,
  ): Promise<CommandResult> {
    const command = step.command!;
    if (step.setup === undefined) {
      return executeLocal(root, { command, cwd: step.cwd, stdin: step.stdin, timeoutSeconds }, signal);
    }

    const binary = await safeProjectPath(root, posix.join(step.cwd ?? '.', command[0])).catch(() => null);
    if (!binary || !(await stat(binary).then(s => s.isFile(), () => false))) {
      throw new Error(this.t('reproduce.noBinary').replace('{name}', command[0]));
    }
    return withSandbox(step.setup, dir =>
      executeLocal(dir, { command: [binary, ...command.slice(1)], stdin: step.stdin, timeoutSeconds }, signal));
  }

  dispose() {
    this.clear();
    this.emitter.dispose();
  }
}

function initial(test: JobTest): TestRunVM {
  const step = test.step;
  const exit = expectedExit(step, test.oracle);
  return {
    name: test.name,
    status: step?.needsEnv && !step.command ? 'needsEnv' : step?.command ? 'pending' : 'needsCommand',
    command: step?.command ? commandLabel(step.command) : null,
    source: step?.source ?? null,
    ...(step?.needsEnv ? { needsEnv: step.needsEnv } : {}),
    stdout: '',
    stderr: '',
    exitCode: null,
    timedOut: false,
    durationMs: 0,
    expectedExitCode: exit ?? null,
    expectedStdout: step?.expectedStdout ?? null,
    ...(test.expectedFromLog ? { expectedFromLog: true } : {}),
    reproduced: null,
    passes: null,
    error: null,
  };
}
