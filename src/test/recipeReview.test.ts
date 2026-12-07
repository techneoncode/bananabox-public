import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReviewPrompt, parseReview } from '../domain/recipeReview';

test('the review request carries only the clipped, numbered commands', () => {
  const long = 'a'.repeat(1000);
  const prompt = buildReviewPrompt([
    { step: { command: ['./my_ls', '-l'], source: 'copilot', why: 'zzmarker' } },
    { step: { command: ['sh', '-c', long], cwd: 'sub' } },
  ]);

  assert.match(prompt, /"i":0,"argv":\["\.\/my_ls","-l"\]/);
  assert.match(prompt, /"i":1,"argv":\["sh","-c","a{300}…"\],"cwd":"sub"/);
  assert.ok(!prompt.includes('zzmarker'), 'fields that cannot act are not sent');
  assert.ok(prompt.length < 2000);
});

test('the review answer lists flagged commands and rejects nonsense', () => {
  const answer = 'Sure: {"flagged":[{"i":1,"why":"downloads and runs a script"}]}';
  assert.deepEqual([...parseReview(answer, 3)], [[1, 'downloads and runs a script']]);
  assert.equal(parseReview('{"flagged":[]}', 3).size, 0);
  assert.throws(() => parseReview('{"flagged":[{"i":3}]}', 3));
  assert.throws(() => parseReview('no json', 3));
});
