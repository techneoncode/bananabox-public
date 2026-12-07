import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagHints, parseEpilog, parseTestComment, testId } from '../domain/graderComment';
import { judge, recipeExport, recipeImport } from '../domain/reproduction';
import { parseDeliveryConfig } from '../delivery/config';
import type { ReproductionJob, ReproductionRunVM, TestRunVM, TestStep } from '../shared/deliveryTypes';
import type { TestResultDetail } from '../shared/types';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { describeSetup, parseSetup } from '../domain/sandboxSetup';
import { withSandbox } from '../delivery/sandbox';
import { ReproductionService } from '../services/reproductionService';
import { createT } from '../shared/i18n';

// Comments exactly as MyEpitech returned them in tas_list.har (JSON-decoded).
const SUDO_USER4 = "Test failure: The output must match the regular expression 'OK\n$', but it was 'KO: Command not executed.\n======================= Epilog ==============================\nSTUDENT_BINARY_STDOUT_OUTPUT:\n\nSTUDENT_BINARY_STDERR_OUTPUT:\nuser4 is not in the sudoers file.\nSTUDENT_BINARY_EXITVALUE: 84\n=============================================================\n'";
const PRINTF = "Test failure: The output must match the regular expression '^OK', but it was 'KO: bad output.\nGot: []\n'";

test('grader comments: output regex with the Epilog of the student binary', () => {
  const o = parseTestComment(SUDO_USER4);
  assert.equal(o.kind, 'output');
  assert.equal(o.pattern, 'OK\n$');
  assert.deepEqual(o.observed, { stdout: '', stderr: 'user4 is not in the sudoers file.', exit: 84 });
});

test('grader comments: output regex without an Epilog keeps the tester output only', () => {
  const o = parseTestComment(PRINTF);
  assert.equal(o.kind, 'output');
  assert.equal(o.pattern, '^OK');
  assert.equal(o.actual, 'KO: bad output.\nGot: []\n');
  assert.equal(o.observed, undefined);
});

test('grader comments: exit status, timeout, crash, passed and unknown shapes', () => {
  assert.deepEqual(parseTestComment('Test failure: Expected exit status 0, got 1.'), {
    kind: 'exit',
    expectedExit: 0,
    observed: { exit: 1 },
    message: 'Test failure: Expected exit status 0, got 1.',
  });
  assert.deepEqual(parseTestComment('Crashed - Timed out after 10s'), {
    kind: 'timeout',
    timeoutSeconds: 10,
    message: 'Crashed - Timed out after 10s',
  });
  assert.equal(parseTestComment('Crashed - Segmentation fault').kind, 'crash');
  assert.equal(parseTestComment('PASSED').kind, 'passed');
  assert.equal(parseTestComment('anything', true).kind, 'passed');
  assert.equal(parseTestComment('Something new').kind, 'other');
  assert.equal(parseEpilog('no epilog here'), undefined);
});

test('test ids and flag hints come from the grader test name', () => {
  assert.equal(testId('Test with -h argument (test_usage_h_arg)'), 'test_usage_h_arg');
  assert.equal(testId('test_basic_user1'), 'test_basic_user1');
  assert.deepEqual(flagHints('test_g_flag'), ['-g']);
  assert.deepEqual(flagHints('Test with -h argument (test_usage_h_arg)'), ['-h']);
  assert.deepEqual(flagHints('test_basic_user1'), []);
});

test('verdicts compare with what the grader saw and expected, never with a regex on the tester output', () => {
  const step = (extra: Partial<TestStep> = {}): TestStep => ({ command: ['./a'], source: 'manual', ...extra });
  const sudo = parseTestComment(SUDO_USER4);
  const run = (code: number | null, stderr = '', timedOut = false) => ({ code, stdout: '', stderr, timedOut });
  assert.deepEqual(judge(step(), sudo, run(84, 'user4 is not in the sudoers file.\n')), { reproduced: true, passes: null });
  assert.deepEqual(judge(step(), sudo, run(84, 'other')), { reproduced: false, passes: null });
  assert.deepEqual(judge(step({ expectedExitCode: 0 }), sudo, run(0)), { reproduced: false, passes: true });

  const exit = parseTestComment('Test failure: Expected exit status 0, got 1.');
  assert.deepEqual(judge(step(), exit, run(1)), { reproduced: true, passes: false });
  assert.deepEqual(judge(step(), exit, run(0)), { reproduced: false, passes: true });

  const timeout = parseTestComment('Crashed - Timed out after 10s');
  assert.deepEqual(judge(step(), timeout, run(null, '', true)), { reproduced: true, passes: false });
  assert.deepEqual(judge(step(), timeout, run(0)), { reproduced: false, passes: true });

  const printf = parseTestComment(PRINTF);
  assert.deepEqual(judge(step(), printf, run(0)), { reproduced: null, passes: null });
  assert.deepEqual(
    judge(step({ expectedStdout: 'x\n' }), printf, { ...run(0), stdout: 'x\n' }),
    { reproduced: null, passes: true },
  );
  assert.deepEqual(
    judge(step({ expectedStdout: 'x\n' }), printf, { ...run(0), stdout: 'x' }),
    { reproduced: null, passes: false },
    'your expected output is exact',
  );
});

test('.bananabox.json keeps grader test steps and expectedFromLog, and rejects unsafe ones', () => {
  const config = parseDeliveryConfig({
    version: 1,
    recipes: { task01: { command: ['./a'], expectedStdout: 'OK', expectedFromLog: true } },
    graderTests: {
      '02 - User tests': {
        test_basic_user4: { command: ['./my_sudo', '-u', 'user4', 'id'], source: 'copilot', expectedExitCode: 84, why: 'subject' },
        'I AM root (test_root_user)': { command: null, source: 'copilot', needsEnv: 'needs root', timeoutSeconds: 10 },
      },
    },
  });
  assert.equal(config.recipes.task01.expectedFromLog, true);
  assert.deepEqual(
    config.graderTests?.['02 - User tests'].test_basic_user4,
    { command: ['./my_sudo', '-u', 'user4', 'id'], source: 'copilot', expectedExitCode: 84, why: 'subject' },
  );
  assert.deepEqual(
    config.graderTests?.['02 - User tests']['I AM root (test_root_user)'],
    { command: null, source: 'copilot', needsEnv: 'needs root', timeoutSeconds: 10 },
  );
  assert.deepEqual(parseDeliveryConfig(JSON.parse(JSON.stringify(config))), config, 'round trip');

  const bad = (step: unknown) => () => parseDeliveryConfig({ version: 1, graderTests: { t: { x: step } } });
  assert.throws(bad({ command: [], source: 'manual' }));
  assert.throws(bad({ command: ['./a'], source: 'internet' }));
  assert.throws(bad({ command: ['./a'], source: 'manual', cwd: '../outside' }));
  assert.throws(bad({ command: ['./a'], source: 'manual', timeoutSeconds: 999 }));
  assert.throws(bad({ command: ['./a'], source: 'manual', expectedExitCode: 1.5 }));
  assert.throws(() => parseDeliveryConfig({ version: 1, graderTests: { t: ['x'] } }));
});

test('setup steps are validated as data: relative paths only, octal modes, known steps', () => {
  assert.deepEqual(parseSetup([
    { mkdir: 'd/sub' },
    { write: 'd/.hidden' },
    { write: 'd/f', text: 'hi' },
    { chmod: 'd/f', mode: '0644' },
    { chmod: 'd/f', mode: '4755' },
    { chmod: 'd', mode: '01777' },
    { symlink: 'd/l', target: '/nowhere' },
    { touch: 'd/old', mtime: '2001-02-03T04:05:06Z' },
  ]), [
    { mkdir: 'd/sub' },
    { write: 'd/.hidden' },
    { write: 'd/f', text: 'hi' },
    { chmod: 'd/f', mode: '644' },
    { chmod: 'd/f', mode: '4755' },
    { chmod: 'd', mode: '1777' },
    { symlink: 'd/l', target: '/nowhere' },
    { touch: 'd/old', mtime: '2001-02-03T04:05:06Z' },
  ]);
  for (const bad of [
    [{ mkdir: '/etc/x' }],
    [{ write: '../x' }],
    [{ write: 'a/../../x' }],
    [{ write: '~/x' }],
    [{ chmod: 'f', mode: '17777' }],
    [{ chmod: 'f', mode: '8' }],
    [{ chmod: 'f', mode: 'rwx' }],
    [{ exec: 'rm -rf /' }],
    [{ write: 'f', text: 'x', mode: '777' }],
    [{ touch: 'f', mtime: 'soon' }],
    {},
  ]) {
    assert.throws(() => parseSetup(bad), JSON.stringify(bad));
  }
  assert.throws(() => parseSetup(Array.from({ length: 61 }, (_, i) => ({ mkdir: `d${i}` }))));
  assert.equal(describeSetup({ chmod: 'd/f', mode: '000' }), 'chmod 000 d/f');
});

test('the sandbox applies steps inside its folder, never through a symlink, and is always deleted', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'bb-outside-'));
  let seen = '';
  try {
    const listing = await withSandbox(
      [
        { mkdir: 'd/sub' },
        { write: 'd/.hidden' },
        { write: 'd/f', text: 'hi' },
        { chmod: 'd', mode: '000' },
        { touch: 'old', mtime: '2001-02-03T04:05:06Z' },
      ],
      async (dir) => {
        seen = dir;
        assert.ok(dir.startsWith(realpathSync(tmpdir())));
        assert.equal((await stat(join(dir, 'old'))).mtime.toISOString(), '2001-02-03T04:05:06.000Z');
        return (await stat(join(dir, 'd'))).mode & 0o777;
      },
    );
    assert.equal(listing, 0o000);
    assert.equal(existsSync(seen), false, 'deleted even with a folder left without permissions');

    // A link to a folder outside: later steps must not write through it.
    await assert.rejects(
      withSandbox([{ symlink: 'out', target: outside }, { write: 'out/pwned' }], async () => undefined),
      /symlink/,
    );
    await assert.rejects(
      withSandbox([{ symlink: 'f', target: join(outside, 'x') }, { chmod: 'f', mode: '777' }], async () => undefined),
      /symlink/,
    );
    assert.deepEqual(readdirSync(outside), [], 'nothing written outside');
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test('a step with a setup runs the repository binary inside a fresh folder, then removes it', async () => {
  Object.assign(vscode.workspace, { isTrusted: true });
  const root = await mkdtemp(join(tmpdir(), 'bb-repro-sandbox-'));
  const service = new ReproductionService(createT('en'));
  try {
    // A stand-in for ./my_ls: lists the folder given (hidden files with -a), 84 when it cannot.
    await writeFile(join(root, 'my_ls'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
const all = a.includes('-a');
const dir = a.find(x => !x.startsWith('-')) ?? '.';
try { process.stdout.write(fs.readdirSync(dir).filter(f => all || !f.startsWith('.')).sort().join('\\n') + '\\n'); } catch { process.exit(84); }
`);
    await chmod(join(root, 'my_ls'), 0o755);
    const oracle = { kind: 'other' as const, message: '' };
    await service.run(1, root, {
      resultId: 1,
      builds: [],
      buildAssumed: false,
      tasks: [{ task: '01 - options', tests: [
        {
          name: 'Accept -a after the directory path',
          oracle,
          step: {
            command: ['./my_ls', 'd', '-a'],
            source: 'copilot',
            expectedExitCode: 0,
            expectedStdout: '.hidden\nvisible\n',
            setup: [{ mkdir: 'd' }, { write: 'd/.hidden' }, { write: 'd/visible' }],
          },
        },
        {
          name: 'No permission',
          oracle,
          step: {
            command: ['./my_ls', 'locked'],
            source: 'copilot',
            expectedExitCode: 84,
            setup: [{ mkdir: 'locked' }, { chmod: 'locked', mode: '000' }],
          },
        },
        {
          name: 'Missing binary',
          oracle,
          step: { command: ['./nope'], source: 'copilot', setup: [] },
        },
      ] }],
    });
    const tests = service.get(1)!.tasks[0].tests;
    assert.equal(tests[0].status, 'passed', tests[0].stdout + tests[0].stderr);
    // Root reads any folder: only expect the permission error when not root.
    if (process.getuid?.() !== 0) assert.equal(tests[1].status, 'passed');
    assert.equal(tests[2].status, 'error');
    assert.match(tests[2].error ?? '', /not found in the repository/);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('a test the grader passed whose recipe fails here is a recipe mismatch, not a failure of the code', async () => {
  Object.assign(vscode.workspace, { isTrusted: true });
  const root = await mkdtemp(join(tmpdir(), 'bb-repro-mismatch-'));
  const service = new ReproductionService(createT('en'));
  try {
    const step = (expectedExitCode: number): TestStep => ({
      command: [process.execPath, '-e', 'process.exit(0)'],
      source: 'copilot',
      expectedExitCode,
    });
    await service.run(1, root, {
      resultId: 1,
      builds: [],
      buildAssumed: false,
      tasks: [{ task: '05 - rights', tests: [
        { name: 'Access rights on directory (test11)', step: step(84), oracle: parseTestComment('PASSED', true) },
        { name: 'Same, recipe right', step: step(0), oracle: parseTestComment('PASSED', true) },
        {
          name: 'Failed on the grader',
          step: step(84),
          oracle: parseTestComment('Test failure: Expected exit status 84, got 0.'),
        },
      ] }],
    });
    assert.deepEqual(
      service.get(1)!.tasks[0].tests.map(x => x.status),
      ['mismatch', 'passed', 'failed'],
    );
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('the recipe export joins each test with the grader verdict and the last local run of that grader run only', () => {
  const detail = {
    id: 7,
    date: '2026-11-06T19:52:00Z',
    commit: 'abc',
    score: 100,
    tasks: [{ name: '01 - ls', tests: [
      { name: 'Access rights (test8)', passed: true, crashed: false, skipped: false, mandatory: true, comment: 'PASSED' },
    ] }],
  } as unknown as TestResultDetail;
  const step: TestStep = {
    command: ['./my_ls', 'd/f'],
    source: 'copilot',
    setup: [{ write: 'd/f' }, { chmod: 'd/f', mode: '000' }],
    expectedExitCode: 84,
  };
  const job: ReproductionJob = {
    resultId: 7,
    builds: [{ command: ['make'] }],
    buildAssumed: false,
    tasks: [{ task: '01 - ls', tests: [
      { name: 'Access rights (test8)', step, oracle: { kind: 'passed', message: 'PASSED' } },
    ] }],
  };
  const ran = {
    name: 'Access rights (test8)',
    status: 'mismatch',
    command: './my_ls d/f',
    source: 'copilot',
    stdout: 'x'.repeat(5000),
    stderr: '',
    exitCode: 0,
    timedOut: false,
    durationMs: 3,
    expectedExitCode: 84,
    expectedStdout: null,
    reproduced: false,
    passes: false,
    error: null,
  } satisfies TestRunVM;
  const run = {
    projectId: 1,
    resultId: 7,
    status: 'done',
    build: null,
    tasks: [{ task: '01 - ls', tests: [ran] }],
    error: null,
  } as ReproductionRunVM;

  const out = recipeExport('my_ls', detail, job, run);
  const t = out.tasks[0].tests[0];
  assert.deepEqual(t.grader, { passed: true, crashed: false, comment: 'PASSED' });
  assert.equal(t.recipe, step);
  assert.equal(t.local?.status, 'mismatch');
  assert.equal(t.local?.exitCode, 0);
  assert.equal(t.local?.stdout.length, 4001, 'long output clipped');
  assert.deepEqual(out.graderRun, { id: 7, date: '2026-11-06T19:52:00Z', commit: 'abc', score: 100 });
  assert.equal(
    recipeExport('my_ls', detail, job, { ...run, resultId: 8 }).tasks[0].tests[0].local,
    null,
    'a run of another grader result is left out',
  );
});

test('an export round-trips into the commands to save, and nothing else imports', () => {
  const step = { command: ['./my_ls', '-l'], source: 'copilot' };
  const file = {
    format: 'bananabox-recipes',
    version: 1,
    tasks: [{
      task: '01 - ls',
      tests: [
        { name: 'lists', recipe: step },
        { name: 'no command', recipe: null },
        { name: 'forgotten', recipe: { command: null, source: 'repository' } },
      ],
    }, { tests: [] }],
  };

  assert.deepEqual(recipeImport(file), [
    { task: '01 - ls', test: 'lists', step },
  ]);
  assert.equal(recipeImport({ ...file, version: 2 }), null);
  assert.equal(recipeImport({ ...file, format: 'other' }), null);
  assert.equal(recipeImport(null), null);
  assert.equal(recipeImport('text'), null);
});
