import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, compactCode, outlineC } from '../domain/codeDigest';
import {
  buildGradePrompt,
  buildQuestionPrompt,
  parseGrades,
  parseQuestions,
  pendingAnswers,
  visiblePrep,
} from '../domain/defensePrompt';
import type { DefensePrep } from '../shared/types';

const MAIN = `/*
** EPITECH PROJECT, 2026
** main.c
*/

#include "my.h"
#define SQUARE(x) ((x) * (x))

static const flag_t FLAGS[] = {
    {'d', &print_int},
    {'s', &print_str},
};

// Entry point { not a block }
int main(int ac, char **av)
{
    if (ac != 2)
        return 84;
    return my_printf("%s {}\\n", av[1]);
}

int print_int(va_list ap)
{
    return my_put_nbr(va_arg(ap, int));
}

int print_str(va_list ap)
{
    char *s = va_arg(ap, char *);

    if (!s)
        return my_putstr("(null)");
    return my_putstr(s);
}
`;

const SORT = `void my_sort(int *t, int n)
{
    for (int i = 0; i < n; i++)
        for (int j = i + 1; j < n; j++)
            if (t[j] < t[i])
                swap(&t[i], &t[j]);
}

int fact(int n)
{
    return n <= 1 ? 1 : n * fact(n - 1);
}
`;

test('outlineC finds functions and dispatch tables, not braces in comments, strings or macros', () => {
  const defs = outlineC(MAIN);
  assert.deepEqual(defs.map(d => [d.kind, d.name, d.line]), [
    ['table', 'FLAGS', 9],
    ['fn', 'main', 15],
    ['fn', 'print_int', 22],
    ['fn', 'print_str', 27],
  ]);
  assert.equal(defs[1].sig, 'main(int ac, char **av)');
  assert.ok(MAIN.slice(defs[1].start, defs[1].end).startsWith('int main('), 'starts at the return type, after comments');
  assert.ok(MAIN.slice(defs[1].start, defs[1].end).endsWith('}'));
});

test('outlineC sees through namespaces and handles C++ methods', () => {
  const defs = outlineC('namespace arc {\nvoid Game::run() const\n{\n  loop();\n}\n}\n');
  assert.deepEqual(defs.map(d => [d.name, d.line]), [['Game::run', 2]]);
});

test('compactCode drops comments, blank lines and indentation but keeps strings', () => {
  assert.equal(
    compactCode('  int x = 1; // one\n\n  /* a\n b */\n  puts("// kept");\n'),
    'int x = 1;\nputs("// kept");',
  );
});

test('buildDigest keeps main first, spreads over files, honours budgets and avoid', () => {
  const files = [
    { path: 'src/main.c', text: MAIN },
    { path: 'src/sort.c', text: SORT },
    { path: 'lib/my/my_putstr.c', text: 'int my_putstr(char const *s)\n{\n    return write(1, s, my_strlen(s));\n}\n' },
  ];
  const d = buildDigest(files);
  assert.equal(d.bodies[0].fn, 'main');
  assert.ok(d.bodies.some(b => b.path === 'src/sort.c'), 'another file is picked before a second body of main.c');
  assert.ok(d.bodies.some(b => b.fn === 'FLAGS'), 'the dispatch table is shown');
  assert.match(d.map, /^src\/main\.c \(\d+l\): \[FLAGS\] main\(int ac, char \*\*av\)/m);
  assert.ok(!d.bodies.some(b => b.code.includes('EPITECH')), 'comments are not sent');

  const avoided = buildDigest(files, { avoid: ['src/sort.c:my_sort', 'src/sort.c:fact'] });
  assert.ok(!avoided.bodies.some(b => b.path === 'src/sort.c'));

  const small = buildDigest(files, { mapMax: 60, bodiesMax: 200 });
  assert.ok(small.map.length <= 62, small.map);
  assert.ok(small.bodies.reduce((n, b) => n + b.code.length, 0) <= 200);
});

test('question prompt is deterministic, in the asked language, and holds the code', () => {
  const digest = buildDigest([{ path: 'src/main.c', text: MAIN }]);
  const fr = buildQuestionPrompt({ lang: 'fr', digest, subject: 'Binary name: my_printf' });
  assert.equal(fr, buildQuestionPrompt({ lang: 'fr', digest, subject: 'Binary name: my_printf' }));
  assert.match(fr, /Write t and a in French/);
  assert.match(fr, /@@ src\/main\.c main\n/);
  assert.match(fr, /<subject>\nBinary name: my_printf\n<\/subject>/);
  assert.match(buildQuestionPrompt({ lang: 'en', digest, subject: '' }), /in English/);
  assert.doesNotMatch(buildQuestionPrompt({ lang: 'en', digest, subject: '' }), /<subject>\n/);
});

test('parseQuestions validates entries, clears unknown files and places functions', () => {
  const outline = [{ path: 'src/main.c', name: 'main', line: 15 }];
  const raw = 'Sure! {"q":[{"k":"flow","f":"src/main.c","fn":"main","t":"Explique ton main","a":"vérifie ac, appelle my_printf"},'
    + '{"k":"weird","f":"src/ghost.c","fn":"x","t":"Et ça ?","a":"rien"},{"k":"algo","t":"Sans clé"},{"k":"tests","t":"","a":"x"}]} trailing';
  const q = parseQuestions(raw, outline);
  assert.deepEqual(q, [
    { id: 1, kind: 'flow', file: 'src/main.c', fn: 'main', line: 15, text: 'Explique ton main', key: 'vérifie ac, appelle my_printf' },
    { id: 2, kind: 'robust', file: null, fn: null, line: null, text: 'Et ça ?', key: 'rien' },
  ]);
  // Truncated answer: complete entries are kept.
  assert.equal(parseQuestions('{"q":[{"k":"flow","t":"A?","a":"b"},{"k":"algo","t":"C', outline).length, 1);
  assert.throws(() => parseQuestions('{"q":[]}', outline), /usable question/);
});

test('grade prompt sends question, key and answer only; grades are validated', () => {
  const prompt = buildGradePrompt({ lang: 'fr', items: [{ id: 2, question: 'Q?', key: 'K', answer: 'A' }] });
  assert.match(prompt, /<item i="2">\nQ: Q\?\nKEY: K\nA: A\n<\/item>/);
  assert.match(prompt, /"tu"/);
  assert.doesNotMatch(prompt, /@@|<code>|<map>/);
  const grades = parseGrades(
    '{"a":[{"i":2,"s":1,"fb":"Presque."},{"i":3,"s":2},{"i":2,"s":0},{"i":4,"s":5}]}',
    new Set([2, 4]),
  );
  assert.deepEqual([...grades], [[2, { score: 1, feedback: 'Presque.' }]]);
});

test('pending answers and what the page may see', () => {
  const prep: DefensePrep = {
    questions: [
      { id: 1, kind: 'flow', file: null, fn: null, line: null, text: 'a', key: 'k1' },
      { id: 2, kind: 'algo', file: null, fn: null, line: null, text: 'b', key: 'k2' },
      { id: 3, kind: 'tests', file: null, fn: null, line: null, text: 'c', key: 'k3' },
    ],
    answers: { 1: 'same ', 2: 'edited', 3: '  ' },
    grades: {
      1: { score: 2, feedback: '', answer: 'same' },
      2: { score: 0, feedback: '', answer: 'old' },
    },
    model: 'm',
    createdAt: 1,
  };
  assert.deepEqual(pendingAnswers(prep).map(q => q.id), [2]);
  assert.deepEqual(visiblePrep(prep).questions.map(q => q.key), ['k1', 'k2', undefined]);
});
