import type { TestResultDetail, TestTask } from '../shared/types';
import type { JobTest, ReproductionJob, TestStep } from '../shared/deliveryTypes';
import { parseTestComment } from '../domain/graderComment';
import { inferRecipe, type DeliveryPlan } from './discovery';

/**
 * The tests of a category the grader does not detail (before the final delivery, or an old trace
 * format): only its count is known, so they are numbered `name (k/n)`; one test keeps the bare name.
 */
export function undetailedTestNames(task: Pick<TestTask, 'name' | 'count'>): string[] {
  return task.count > 1
    ? Array.from({ length: task.count }, (_, i) => `${task.name} (${i + 1}/${task.count})`)
    : [task.name];
}

/** What the grader's counts tell about each test of an undetailed category. */
function countsOracle(task: TestTask): JobTest['oracle'] {
  if (task.count > 0 && task.passed >= task.count) return { kind: 'passed', message: 'PASSED' };
  return { kind: 'other', message: task.count > 0
    ? `No detail for this category: ${task.passed} of its ${task.count} tests passed.`
    : '' };
}

/**
 * Turns a grader result into the run we believe reproduces it, task by task in grader order.
 * - Tasks with per-test results (current MyEpitech format): one step per grader test, taken only
 *   from the config's `graderTests`. No evidence means no command (`needsCommand`).
 * - Categories without per-test detail: one test per counted test (`undetailedTestNames`), with the
 *   steps saved for them. Without any saved, a manual recipe or a command read in a pool trace still
 *   reproduces the whole category in one step; a guess from the repository does not (rarely right).
 */
export async function planReproduction(
  root: string,
  detail: TestResultDetail,
  taskNames: readonly string[],
  plan: DeliveryPlan,
): Promise<ReproductionJob> {
  const wanted = new Set(taskNames);
  const tasks: ReproductionJob['tasks'] = [];
  for (const task of detail.tasks) {
    if (!wanted.has(task.name)) continue;
    if (task.tests?.length) {
      const saved = plan.config.graderTests?.[task.name];
      tasks.push({
        task: task.name,
        tests: task.tests.map((tc) => ({
          name: tc.name,
          step: saved?.[tc.name] ?? null,
          oracle: parseTestComment(tc.comment, tc.passed),
        })),
      });
      continue;
    }
    const names = undetailedTestNames(task);
    const saved = plan.config.graderTests?.[task.name];
    const numbered = (): ReproductionJob['tasks'][number] => ({ task: task.name, legacy: true,
      tests: names.map(name => ({ name, step: saved?.[name] ?? null, oracle: countsOracle(task) })) });
    if (names.some(name => saved?.[name])) {
      tasks.push(numbered());
      continue;
    }
    const oracle: JobTest['oracle'] = { kind: task.status === 'passed' ? 'passed' : 'other', message: '' };
    // One step saved for the whole category (a pool trace's command, edited): kept as it is.
    if (saved?.[task.name]) {
      tasks.push({ task: task.name, legacy: true, tests: [{ name: task.name, step: saved[task.name], oracle }] });
      continue;
    }
    const inferred = await inferRecipe(root, task, plan);
    let test: JobTest = { name: task.name, step: null, oracle };
    if (inferred && inferred.mode !== 'build') {
      const r = inferred.recipe;
      const step: TestStep = {
        command: r.command,
        source: inferred.mode === 'recipe' ? 'manual' : r.expectedFromLog || /^\.\//.test(r.command[0]) ? 'trace' : 'repository',
      };
      if (r.cwd !== undefined) step.cwd = r.cwd;
      if (r.stdin !== undefined) step.stdin = r.stdin;
      if (r.timeoutSeconds !== undefined) step.timeoutSeconds = r.timeoutSeconds;
      if (r.expectedStdout !== undefined) step.expectedStdout = r.expectedStdout;
      // A command with no stated expectation still has one: exit 0, as the grader's run did or should.
      step.expectedExitCode = r.expectedExitCode ?? 0;
      test = { ...test, step, ...(r.expectedFromLog ? { expectedFromLog: true } : {}) };
    }
    tasks.push(test.step && test.step.source !== 'repository' ? { task: task.name, legacy: true, tests: [test] } : numbered());
  }
  return {
    resultId: detail.id,
    builds: plan.builds,
    buildAssumed: plan.commandSource === 'repository',
    tasks,
  };
}
