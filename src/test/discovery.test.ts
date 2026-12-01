import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as vscode from 'vscode';
import { discoverPlan, inferRecipe, parseMakefile, traceCommands } from '../delivery/discovery';
import { privateConfigPath } from '../delivery/config';
import { ReadinessService } from '../services/readinessService';
import { ReproductionService } from '../services/reproductionService';
import { gitBytes } from '../git/commitData';
import { createT } from '../shared/i18n';
import type { TestResultDetail, TestTask, StyleScanVM } from '../shared/types';
import { planReproduction } from '../delivery/reproducePlan';
import { saveTestSteps } from '../delivery/configure';
import { readFile } from 'node:fs/promises';
Object.assign(vscode.workspace, { isTrusted: true, textDocuments: [] });
const task = (name: string, trace = ''): TestTask => ({ name, trace, status: 'failed', count: 1, passed: 0, crashed: 0, mandatoryFailed: 0, steps: [] });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'bb-autodetect-'));
  await gitBytes(root, ['init', '-b', 'main']);
  for (const name of ['task01', 'task02']) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, 'main.c'), 'int main(void) { return 0; }\n');
    await writeFile(join(root, name, 'Makefile'), `NAME = ${name}\nSRC = main.c\nall: $(NAME)\n$(NAME): $(SRC)\n\tcc main.c -o $(NAME)\n`);
  }
  return root;
}
const style = (id: number): StyleScanVM => ({ projectId: id, status: 'done', source: 'manual', files: 2, summary: { fatal: 0, major: 0, minor: 0, info: 0 }, issues: [], truncated: false, durationMs: 0, scannedAt: Date.now(), error: null });

test('Makefile detection expands ordinary variables but never evaluates shell commands', () => {
  const parsed = parseMakefile('BINARY = task01\nNAME = $(BINARY)\nSRC = main.c \\\n util.c\nall: $(NAME)\n$(NAME): $(SRC)\ntests_run: all\n\t@echo ignored: target\n');
  assert.equal(parsed.name, 'task01'); assert.deepEqual(parsed.sources, ['main.c', 'util.c']);
  assert.ok(parsed.targets.includes('task01')); assert.ok(parsed.targets.includes('tests_run'));
  assert.equal(parseMakefile('NAME = $(shell touch /tmp/should-not-run)\n').name, null);
});

test('a project with one Makefile per task works without creating any configuration', async () => {
  const root = await fixture();
  const service = new ReadinessService(async id => style(id), createT('en'));
  try {
    const plan = await discoverPlan(root);
    assert.equal(plan.manual, false); assert.equal(plan.builds.length, 2);
    assert.deepEqual(plan.builds.map(c => c.command), [['make', '-C', 'task01'], ['make', '-C', 'task02']]);
    const checked = await service.check(1, root);
    assert.equal(checked?.checks.find(c => c.id === 'build')?.status, 'pass');
    assert.equal(checked?.stale, false);
    assert.equal(checked?.taskCount, 2); assert.equal(checked?.detected, true);
    const inferred = await inferRecipe(root, task('01 - task01'), plan);
    assert.deepEqual(inferred?.recipe.command, ['make', '-C', 'task01']); assert.equal(inferred?.mode, 'build');
    await assert.rejects(import('node:fs/promises').then(fs => fs.readFile(join(root, '.bananabox.json'))));
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('known task tests and grader binary invocations are reproduced automatically in the correct folder', async () => {
  const root = await fixture();
  const reproduce = new ReproductionService(createT('en'));
  try {
    const plan = await discoverPlan(root);
    const command = await inferRecipe(root, task('01 - task01', '~/.> make && ./task01'), plan);
    assert.equal(command?.mode, 'tests'); assert.equal(command?.recipe.cwd, 'task01');
    const detail = { id: 1, tasks: [task('01 - task01', '~/.> make && ./task01')] } as unknown as TestResultDetail;
    const job = await planReproduction(root, detail, ['01 - task01'], plan);
    assert.equal(job.tasks[0].legacy, true); assert.equal(job.tasks[0].tests[0].step?.source, 'trace');
    assert.equal(job.tasks[0].tests[0].step?.cwd, 'task01');
    await reproduce.run(1, root, job);
    assert.equal(reproduce.get(1)?.build?.status, 'ok');
    assert.equal(reproduce.get(1)?.tasks[0].tests[0].status, 'passed');
    await writeFile(join(root, 'task02', 'Makefile'), 'all:\n\t@true\ntests_run:\n\t@printf "test completed\\n"\n');
    const newPlan = await discoverPlan(root);
    assert.deepEqual(newPlan.tests[0].command, ['make', '-C', 'task02', 'tests_run']);
    const inferred = await inferRecipe(root, task('02 - task02'), newPlan);
    assert.deepEqual(inferred?.recipe.command, ['make', '-C', 'task02', 'tests_run']);
    // Grader per-test results without a trace: the repo test target is not this task, so ask instead.
    const graded = { ...task('02 - task02'), tests: [{ name: 'test_g_flag', passed: false, crashed: true, skipped: false, mandatory: false, comment: 'Crashed - Timed out after 10s' }] };
    assert.equal(await inferRecipe(root, graded, newPlan), null);
  } finally { reproduce.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('root Makefile avoids duplicate builds and missing sources declared in Makefile become actionable failures', async () => {
  const root = await fixture();
  const service = new ReadinessService(async id => style(id), createT('en'));
  try {
    await writeFile(join(root, 'Makefile'), 'SRC = missing.c\nall:\n\t@true\n');
    const plan = await discoverPlan(root);
    assert.deepEqual(plan.builds.map(c => c.command), [['make']]);
    assert.ok(plan.config.requiredFiles.includes('missing.c'));
    const checked = await service.check(1, root);
    assert.equal(checked?.checks.find(c => c.id === 'files')?.status, 'fail');
    assert.match(checked?.checks.find(c => c.id === 'files')?.detail ?? '', /missing.c/);
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('unrecognised grader shell commands are never executed, and ambiguous task matches do not guess a folder', async () => {
  const root = await fixture();
  try {
    assert.deepEqual(traceCommands('~/.> make && ./task01\n~/.> ./task01 $(touch secret)\n~/.> echo input | ./task01'), [['make'], ['./task01']]);
    const plan = await discoverPlan(root);
    assert.equal(await inferRecipe(root, task('unknown'), plan), null);
    const inferred = await inferRecipe(root, task('01 - task01', '~/.> rm -rf .\n~/.> /bin/sh -c dangerous'), plan);
    assert.deepEqual(inferred?.recipe.command, ['make', '-C', 'task01']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('per-test grader results take their commands from graderTests only; the rest stays "no command"', async () => {
  const root = await fixture();
  try {
    await writeFile(join(root, '.bananabox.json'), JSON.stringify({ version: 1, graderTests: { '02 - User tests': {
      test_basic_user4: { command: ['./task01', '-u', 'user4'], cwd: 'task01', source: 'copilot', expectedExitCode: 0 },
    } } }));
    const detail = { id: 7, tasks: [
      { ...task('01 - Error handling'), status: 'passed', tests: [{ name: 'test_usage_h_arg', passed: true, crashed: false, skipped: false, mandatory: false, comment: 'PASSED' }] },
      { ...task('02 - User tests'), tests: [
        { name: 'test_basic_user4', passed: false, crashed: false, skipped: false, mandatory: false, comment: 'Test failure: Expected exit status 0, got 84.' },
        { name: 'I AM root (test_root_user)', passed: false, crashed: true, skipped: false, mandatory: false, comment: 'Crashed - Timed out after 10s' },
      ] },
    ] } as unknown as TestResultDetail;
    const plan = await discoverPlan(root, detail);
    const job = await planReproduction(root, detail, ['02 - User tests', '01 - Error handling'], plan);
    assert.deepEqual(job.tasks.map(x => x.task), ['01 - Error handling', '02 - User tests'], 'grader order, whatever the request order');
    assert.equal(job.buildAssumed, true);
    assert.equal(job.tasks[0].tests[0].step, null);
    assert.equal(job.tasks[0].tests[0].oracle.kind, 'passed');
    const [user4, root4] = job.tasks[1].tests;
    assert.deepEqual(user4.step?.command, ['./task01', '-u', 'user4']);
    assert.deepEqual(user4.oracle.observed, { exit: 84 });
    assert.equal(root4.step, null); assert.equal(root4.oracle.kind, 'timeout');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a category without detail is one test per counted test, with no repository guess; saving never writes the repository', async () => {
  const root = await fixture();
  try {
    const category = { ...task('Algorithm app. - Generating column'), status: 'passed' as const, count: 3, passed: 3 };
    const plain = { id: 3, tasks: [category] } as unknown as TestResultDetail;
    let job = await planReproduction(root, plain, [category.name], await discoverPlan(root, plain));
    assert.deepEqual(job.tasks[0].tests.map(x => [x.name, x.step, x.oracle.kind]), [
      ['Algorithm app. - Generating column (1/3)', null, 'passed'], ['Algorithm app. - Generating column (2/3)', null, 'passed'],
      ['Algorithm app. - Generating column (3/3)', null, 'passed']], 'numbered, nothing guessed');
    const guess = { ...category, count: 2, passed: 1, status: 'failed' as const };
    const mixed = { id: 3, tasks: [guess] } as unknown as TestResultDetail;
    job = await planReproduction(root, mixed, [guess.name], await discoverPlan(root, mixed));
    assert.match(job.tasks[0].tests[0].oracle.message, /1 of its 2 tests passed/);

    const repoFile = JSON.stringify({ version: 1, recipes: { '01 - task01': { command: ['make', '-C', 'task01'] } } });
    await writeFile(join(root, '.bananabox.json'), repoFile);
    const detail = { id: 3, tasks: [task('01 - task01')] } as unknown as TestResultDetail;
    const step = { command: ['./task01', 'd'], source: 'copilot' as const, setup: [{ mkdir: 'd' }], expectedExitCode: 0 };
    await saveTestSteps(root, [{ task: '01 - task01', test: '01 - task01', legacy: true, step }], createT('en'));
    assert.equal(await readFile(join(root, '.bananabox.json'), 'utf8'), repoFile, 'repository untouched');
    assert.ok(!privateConfigPath(root).startsWith(root), 'kept outside the repository');
    const saved = JSON.parse(await readFile(privateConfigPath(root), 'utf8'));
    assert.equal(saved.recipes?.['01 - task01'], undefined, 'the older task-level recipe is replaced');
    assert.deepEqual(saved.graderTests['01 - task01']['01 - task01'].setup, [{ mkdir: 'd' }]);
    job = await planReproduction(root, detail, ['01 - task01'], await discoverPlan(root, detail));
    assert.equal(job.tasks[0].legacy, true);
    assert.equal(job.tasks[0].tests[0].step?.source, 'copilot');
    assert.deepEqual(job.tasks[0].tests[0].step?.setup, [{ mkdir: 'd' }]);
  } finally { await rm(root, { recursive: true, force: true }); await rm(privateConfigPath(root), { force: true }); }
});
