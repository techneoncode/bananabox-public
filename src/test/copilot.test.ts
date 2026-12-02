import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { buildRecipePrompt, describeFailure, subjectExcerpt } from '../domain/recipePrompt';
import { jsonEnd, parseSuggestion, pickableModels } from '../domain/recipeSuggestion';
import { CopilotRecipes } from '../services/copilotRecipes';
import { createT } from '../shared/i18n';

const requested = [
  { task: '02 - User tests', test: 'test_basic_user4' },
  { task: '03 - options', test: 'test_g_flag' },
];

// PDF text as src/pdfText gives it: one line after another, no blank line between paragraphs.
const SUBJECT = [
  'EPITECH PROJECT', 'my_sudo', 'Introduction', 'Some history about privilege escalation.',
  ...Array.from({ length: 40 }, (_, i) => `Filler sentence number ${i} about the project rules and the defense.`),
  'USAGE', './my_sudo -h', 'usage: ./my_sudo -h', './my_sudo [-ug] [-E] [-s] [command [args ...]]',
  ...Array.from({ length: 20 }, (_, i) => `More filler ${i} about bonuses.`),
  'Options', '-g group: run the command as the given group.', '-u user: run the command as the given user.',
  ...Array.from({ length: 20 }, (_, i) => `Even more filler ${i}.`),
  'Examples', '∼/B-PSU-100> ./my_sudo -u user1 id', 'uid=1001(user1) gid=1001(user1)',
  ...Array.from({ length: 20 }, (_, i) => `Closing filler ${i}.`),
  'Your program must return 84 on error.',
].join('\n');
const SUDO_USER4 = "Test failure: The output must match the regular expression 'OK\n$', but it was 'KO: Command not executed.\n======================= Epilog ==============================\nSTUDENT_BINARY_STDOUT_OUTPUT:\n\nSTUDENT_BINARY_STDERR_OUTPUT:\nuser4 is not in the sudoers file.\nSTUDENT_BINARY_EXITVALUE: 84\n=============================================================\n'";

test('a failure is described from the parsed report, so the Epilog survives', () => {
  assert.equal(
    describeFailure(SUDO_USER4),
    "tester output must match /OK\\n$/ ; tester printed: KO: Command not executed. ; binary exit 84 ; binary stdout: (empty) ; binary stderr: user4 is not in the sudoers file.",
  );
  assert.equal(describeFailure('Test failure: Expected exit status 0, got 1.'), 'expected exit 0, got 1');
  assert.equal(describeFailure('Crashed - Timed out after 10s'), 'did not finish within 10s');
});

test('the subject excerpt keeps usage, options and example calls from PDF lines, not the filler', () => {
  const excerpt = subjectExcerpt(SUBJECT, ['-g'], 'my_sudo');
  for (const line of [
    'USAGE',
    './my_sudo [-ug] [-E] [-s] [command [args ...]]',
    '-g group: run the command as the given group.',
    '∼/B-PSU-100> ./my_sudo -u user1 id',
    'uid=1001(user1) gid=1001(user1)',
    'Your program must return 84 on error.',
  ]) {
    assert.ok(excerpt.includes(line), line);
  }
  assert.doesNotMatch(excerpt, /Filler sentence number 20/);
  assert.match(excerpt, /…/, 'skipped lines are marked');

  const small = subjectExcerpt(SUBJECT, ['-g'], 'my_sudo', 200);
  assert.ok(small.length <= 220, 'budget kept');
  assert.match(small, /my_sudo/, 'the best lines come first even when windows do not fit');
});

test('the prompt sends every failing report in full, flags hinted by names, and is deterministic', () => {
  const input = {
    binary: 'my_sudo',
    targets: ['all', 're', 'tests_run'],
    subject: SUBJECT,
    tests: [
      { task: '02 - User tests', name: 'test_basic_user1', passed: true, comment: 'PASSED' },
      { task: '02 - User tests', name: 'test_basic_user4', passed: false, comment: SUDO_USER4 },
      { task: '03 - options', name: 'test_g_flag', passed: false, comment: 'Crashed - Timed out after 10s' },
      { task: '03 - options', name: 'Report an invalid option (test34)', passed: true, comment: 'PASSED' },
      { task: 'Algorithm app. - Generating column', name: 'Algorithm app. - Generating column (1/3)', about: 'One-column boards (generator)', passed: true, comment: '' },
    ],
  };
  const prompt = buildRecipePrompt(input);
  assert.match(prompt, /argv\[0\] must be "\.\/my_sudo"/);
  assert.match(prompt, /exactly 5 entries, ids 1 to 5/);
  assert.match(prompt, /new EMPTY folder/);
  assert.match(prompt, /"setup":\[step\]/);
  assert.match(prompt, /#1 \| 02 - User tests \| test_basic_user1 \| expect success \| passed\n/);
  assert.match(prompt, /test_basic_user4 \| expect success \| FAILED \| .*binary exit 84 ; .*user4 is not in the sudoers file\./);
  assert.match(prompt, /#3 \| 03 - options \| test_g_flag \| flag -g \| expect success \| FAILED \| did not finish within 10s/);
  assert.match(prompt, /#4 \| 03 - options \| Report an invalid option \(test34\) \| expect error \| passed\n/);
  assert.match(prompt, /SUID 4755, SGID 2755, sticky 1777/);
  assert.match(prompt, /#5 \| Algorithm app\. - Generating column \| Algorithm app\. - Generating column \(1\/3\) \| about: One-column boards \(generator\) \| expect success \| passed\n/);
  assert.match(prompt, /"\(k\/n\)" is test k of n hidden tests/);
  assert.doesNotMatch(prompt, /expectedStdout/, 'the model cannot know exact output');
  assert.match(prompt, /<subject>\n[\s\S]*\.\/my_sudo -u user1 id[\s\S]*\n<\/subject>$/);
  assert.equal(prompt, buildRecipePrompt(structuredClone(input)), 'same input, same prompt (cache key)');

  const fixing = buildRecipePrompt({ ...input, tests: [{
    task: '05 - rights',
    name: 'Access rights on directory (test11)',
    passed: true,
    comment: 'PASSED',
    previous: {
      step: {
        command: ['./my_ls', '-l', 'd'],
        source: 'copilot',
        expectedExitCode: 84,
        setup: [{ mkdir: 'd' }, { chmod: 'd', mode: '000' }],
      },
      exit: 0,
      stdout: 'd:\ntotal 0',
      stderr: '',
      timedOut: false,
    },
  }] });
  assert.match(fixing, /#1 \| 05 - rights \| Access rights on directory \(test11\) \| expect success \| passed\n   TRIED: setup \[\{"mkdir":"d"\},\{"chmod":"d","mode":"000"\}\] ; argv \["\.\/my_ls","-l","d"\] ; expectedExit 84 -> got exit 0 ; stdout "d:\\ntotal 0"\. The grader PASSED this test/);
  assert.match(fixing, /named after something the program displays/);
});

test('the stream stops as soon as the JSON object is complete, braces in strings included', () => {
  assert.equal(jsonEnd('{"a":"}"'), -1);
  assert.equal(jsonEnd('{"a":"}"}'), 9);
  assert.equal(jsonEnd('{"a":{"b":"\\"}"}} trailing'), 17);
  assert.equal(jsonEnd('no json'), -1);
});

test('Copilot answers are validated strictly: binary, shell operators, known tests only', () => {
  const answer = (tests: unknown[]) => `Here you go:\n\`\`\`json\n${JSON.stringify({ tests })}\n\`\`\``;
  const good = {
    task: '02 - User tests',
    name: 'test_basic_user4',
    argv: ['./my_sudo', '-u', 'user4', 'id'],
    stdin: null,
    expectedExit: 0,
    expectedStdout: null,
    needsEnv: null,
    why: 'subject: -u',
  };
  const env = {
    task: '03 - options',
    name: 'test_g_flag',
    argv: null,
    stdin: null,
    expectedExit: null,
    expectedStdout: null,
    needsEnv: 'needs a group',
    why: 'grader group',
  };

  const parsed = parseSuggestion(answer([good, env]), requested, 'my_sudo');
  assert.equal(parsed.dropped, 0);
  assert.deepEqual(parsed.steps, [
    { task: '02 - User tests', test: 'test_basic_user4', step: { command: ['./my_sudo', '-u', 'user4', 'id'], source: 'copilot', setup: [], expectedExitCode: 0, why: 'subject: -u' } },
    { task: '03 - options', test: 'test_g_flag', step: { command: null, source: 'copilot', setup: [], needsEnv: 'needs a group', why: 'grader group' } },
  ]);

  const rejected = parseSuggestion(answer([
    { ...good, argv: ['rm', '-rf', '/'] },
    { ...good, argv: ['../my_sudo'] },
    { ...good, argv: ['./my_sudo', 'id', '|', 'sh'] },
    { ...good, name: 'invented_test' },
    { ...good, expectedExit: 300 },
    { ...good, argv: ['my_sudo', '-u', 'user4', 'id'] },
    good,
    { ...env, needsEnv: null },
  ]), requested, 'my_sudo');
  assert.deepEqual(
    rejected.steps.map(x => x.step.command),
    [['./my_sudo', '-u', 'user4', 'id']],
    'my_sudo is this project binary: written ./my_sudo',
  );
  assert.equal(rejected.dropped, 6);
  assert.deepEqual(rejected.reasons, { wrongProgram: 2, shellOperator: 1, unknownTest: 1, invalid: 1, duplicate: 1 });
  assert.deepEqual([rejected.answered, rejected.asked], [2, 2], '"no idea" (argv and needsEnv null) is an answer without a draft');

  const withEnv = parseSuggestion(answer([{ ...env, argv: ['./my_sudo', '-g', 'group1', 'id'] }]), requested, 'my_sudo');
  assert.deepEqual(withEnv.steps[0].step, {
    command: ['./my_sudo', '-g', 'group1', 'id'],
    source: 'copilot',
    setup: [],
    needsEnv: 'needs a group',
    why: 'grader group',
  }, 'a call that needs setup keeps its command');
  assert.deepEqual([withEnv.answered, withEnv.asked], [1, 2]);

  const byId = parseSuggestion(JSON.stringify({ tests: [
    { id: 2, argv: ['./my_sudo', '-g', 'g'], stdin: null, expectedExit: 0, expectedStdout: null, needsEnv: null, why: 'flag' },
    { id: 1, argv: ['./my_sudo', '-u', 'user4', 'id'], stdin: null, expectedExit: null, expectedStdout: null, needsEnv: null, why: 'name' },
    { id: 9, argv: ['./my_sudo'], why: 'out of range' },
  ] }), requested, 'my_sudo');
  assert.deepEqual(byId.steps.map(x => [x.task, x.test]), [['03 - options', 'test_g_flag'], ['02 - User tests', 'test_basic_user4']]);
  assert.deepEqual(byId.reasons, { unknownTest: 1 });
  assert.deepEqual(byId.steps[0].step.setup, [], 'Copilot calls always run in a temporary folder');

  const withSetup = parseSuggestion(JSON.stringify({ tests: [
    { id: 1, setup: [{ mkdir: 'd' }, { write: 'd/.hidden' }], argv: ['./my_sudo', 'd'], why: 'x' },
    { id: 2, setup: [{ write: '../../home/me/.bashrc', text: 'rm -rf ~' }], argv: ['./my_sudo'], why: 'x' },
  ] }), requested, 'my_sudo');
  assert.deepEqual(withSetup.steps.map(x => x.step.setup), [[{ mkdir: 'd' }, { write: 'd/.hidden' }]]);
  assert.deepEqual(withSetup.reasons, { badSetup: 1 });

  // The answer stopped mid-way (output limit): complete entries are kept.
  const cut = '{"tests":[{"id":1,"setup":[{"mkdir":"d"}],"argv":["./my_sudo","d"],"why":"x"},{"id":2,"setup":[{"mkd';
  const partial = parseSuggestion(cut, requested, 'my_sudo');
  assert.deepEqual([partial.steps.length, partial.answered, partial.asked], [1, 1, 2]);
  assert.throws(() => parseSuggestion('I cannot help', requested, 'my_sudo'), /JSON/);
  assert.throws(() => parseSuggestion('{"tests": nope}', requested, 'my_sudo'), /valid JSON/);
});

function memento() {
  const store = new Map<string, unknown>();
  return {
    get: <T>(key: string) => store.get(key) as T | undefined,
    update: async (key: string, value: unknown) => { store.set(key, value); },
    keys: () => [...store.keys()],
  } as unknown as vscode.Memento;
}

function fakeModel(reply: string | Error, calls: string[]) {
  return {
    id: 'gpt-mini',
    name: 'GPT Mini',
    family: 'gpt-mini',
    vendor: 'copilot',
    version: '1',
    maxInputTokens: 8000,
    countTokens: async (m: { content: string }) => Math.ceil(m.content.length / 4),
    sendRequest: async (messages: Array<{ content: string }>) => {
      calls.push(messages[0].content);
      if (reply instanceof Error) throw reply;
      // Streams in small parts, then rambles after the JSON: the service must stop reading there.
      const parts = [...reply.match(/[\s\S]{1,7}/g)!, ' and some more text that should never be read'];
      return { text: (async function* () { for (const p of parts) yield p; })() };
    },
  };
}

test('Copilot: hidden without the extension, asks before sending, sends once, caches, maps errors', async () => {
  const t = () => createT('en');
  const calls: string[] = [];
  const answer = JSON.stringify({ tests: [{
    task: '02 - User tests',
    name: 'test_basic_user4',
    argv: ['./my_sudo', '-u', 'user4', 'id'],
    stdin: null,
    expectedExit: 84,
    expectedStdout: null,
    needsEnv: null,
    why: 'subject',
  }] });
  let model = fakeModel(answer, calls);
  const asked: string[] = [];
  let reply: string | undefined = 'Send';
  Object.assign(vscode.lm, { selectChatModels: async () => [model] });
  Object.assign(vscode.window, {
    showQuickPick: async (items: Array<{ model: unknown }>) => items[0],
    showWarningMessage: async (message: string) => { asked.push(message); return reply; },
  });
  const service = new CopilotRecipes(memento(), t);
  try {
    Object.assign(vscode.extensions, { getExtension: () => undefined });
    assert.equal(service.available(), false, 'no Copilot extension: no button');
    await assert.rejects(service.suggest('prompt', requested, 'my_sudo'), /not available/);
    Object.assign(vscode.extensions, {
      getExtension: (id: string) => (id === 'GitHub.copilot-chat' ? {} : undefined),
    });
    assert.equal(service.available(), true);

    reply = undefined;
    assert.equal(await service.suggest('prompt one', requested, 'my_sudo'), null, 'cancelled: nothing sent');
    assert.equal(calls.length, 0);
    assert.match(asked[0], /GPT Mini/);
    assert.match(asked[0], /tokens/);
    assert.equal(service.modelName(), 'GPT Mini', 'the picked model is remembered');

    reply = 'Send';
    const first = await service.suggest('prompt one', requested, 'my_sudo');
    assert.equal(calls.length, 1);
    assert.equal(first?.cached, false);
    assert.deepEqual(first?.steps.map(s => s.step.command), [['./my_sudo', '-u', 'user4', 'id']]);
    const again = await service.suggest('prompt one', requested, 'my_sudo');
    assert.equal(calls.length, 1, 'same request: answered from the cache');
    assert.equal(again?.cached, true);

    model = fakeModel(vscode.LanguageModelError.Blocked('quota'), calls);
    await assert.rejects(service.suggest('prompt two', requested, 'my_sudo'), /quota may be used up/);
    model = fakeModel(vscode.LanguageModelError.NoPermissions(), calls);
    await assert.rejects(service.suggest('prompt three', requested, 'my_sudo'), /may not use Copilot/);
  } finally {
    service.dispose();
    Object.assign(vscode.extensions, { getExtension: () => undefined });
    Object.assign(vscode.lm, { selectChatModels: async () => [] });
  }
});

test('the model picker offers what the plan registered, without Copilot utility models, Auto first', () => {
  const ids = ['gpt-4o-mini', 'copilot-utility-small', 'copilot-utility', 'copilot-dictation-cleanup-nano', 'gpt-5.6-luna', 'auto'];
  assert.deepEqual(
    pickableModels(ids.map(id => ({ id }))).map(m => m.id),
    ['auto', 'gpt-4o-mini', 'gpt-5.6-luna'],
  );
});
