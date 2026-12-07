import type { Ctx, StepDraft } from '../ctx';
import { h, icon } from '../dom';
import { dateTime } from '../format';
import { chip, notice, waitBlock, type Tone } from '../ui';
import { renderOutputDiff } from './graderAnalysis';
import { shellSplit } from '../../codingStyle/shell';
import type { ProjectVM } from '../../shared/types';
import type {
  JobTest,
  ReproductionJob,
  ReproductionRunVM,
  TestRunVM,
  TestStep,
} from '../../shared/deliveryTypes';
import type { SetupOp } from '../../domain/sandboxSetup';

/** Shell-like text for an argument list. `shellSplit` reads it back to the same list. */
export function commandText(argv: string[]): string {
  return argv
    .map(a => (/^[\w./=:,+@%-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}

/** A setup step as the form edits it: one row, one kind, a path and the kind's value. */
export type SetupRow = StepDraft['setup'] extends Array<infer R> | null ? R : never;

const ROW_KINDS = ['mkdir', 'write', 'chmod', 'symlink', 'touch'] as const;

export function rowsFromSetup(setup: TestStep['setup']): StepDraft['setup'] {
  if (setup === undefined) return null;
  return setup.map((op): SetupRow => {
    if ('mkdir' in op) return { kind: 'mkdir', path: op.mkdir, value: '' };
    if ('write' in op) return { kind: 'write', path: op.write, value: op.text ?? '' };
    if ('chmod' in op) return { kind: 'chmod', path: op.chmod, value: op.mode };
    if ('symlink' in op) return { kind: 'symlink', path: op.symlink, value: op.target };
    return { kind: 'touch', path: op.touch, value: op.mtime };
  });
}

export function setupFromRows(rows: StepDraft['setup']): TestStep['setup'] {
  if (rows === null) return undefined;
  return rows.filter(r => r.path.trim()).map((r): SetupOp => {
    const path = r.path.trim();
    switch (r.kind) {
      case 'mkdir': return { mkdir: path };
      case 'write': return r.value ? { write: path, text: r.value } : { write: path };
      case 'chmod': return { chmod: path, mode: r.value.trim() };
      case 'symlink': return { symlink: path, target: r.value };
      default: return { touch: path, mtime: r.value.trim() };
    }
  });
}

/** The step a draft describes, as the host validates it. `null` when the command is empty. */
export function draftStep(draft: StepDraft): TestStep | null {
  const command = draft.command.trim() ? shellSplit(draft.command) : null;
  if (!command && !draft.needsEnv) return null;
  const step: TestStep = { command, source: draft.source };
  const setup = setupFromRows(draft.setup);
  if (setup) step.setup = setup;
  if (draft.stdin) step.stdin = draft.stdin;
  if (/^-?\d+$/.test(draft.expectedExit.trim())) {
    step.expectedExitCode = Number(draft.expectedExit.trim());
  }
  if (draft.expectedStdout) step.expectedStdout = draft.expectedStdout;
  if (draft.needsEnv) step.needsEnv = draft.needsEnv;
  if (draft.why) step.why = draft.why;
  return step;
}

/** Key of an unsaved test draft. It ends with `task\u0000test`, the form the host takes in `skip`. */
export const draftKey = (resultId: number, task: string, test: string) =>
  `${resultId}\u0000${task}\u0000${test}`;

/** Opens the Reproduce tab on one task of one run, from the grader report or the comparison. */
export function openInReproduce(ctx: Ctx, projectId: number, resultId: number, task: string): void {
  const all = ctx.ui.reproduce ??= {};
  all[projectId] = { ...all[projectId], resultId, task, test: undefined, view: 'recipes' };
  ctx.ui.tab = 'reproduce';
  ctx.rerender();
}

export const fromStep = (step: TestStep | null): StepDraft => ({
  command: step?.command ? commandText(step.command) : '',
  stdin: step?.stdin ?? '',
  expectedExit: step?.expectedExitCode === undefined ? '' : String(step.expectedExitCode),
  expectedStdout: step?.expectedStdout ?? '',
  setup: rowsFromSetup(step?.setup),
  source: step?.source === 'copilot' ? 'copilot' : 'manual',
  ...(step?.needsEnv ? { needsEnv: step.needsEnv } : {}),
  ...(step?.why ? { why: step.why } : {}),
});

const STATUS_TONE: Record<TestRunVM['status'], Tone> = {
  pending: 'muted',
  running: 'running',
  passed: 'pass',
  failed: 'fail',
  mismatch: 'warn',
  ran: 'accent',
  error: 'fail',
  cancelled: 'muted',
  needsCommand: 'warn',
  needsEnv: 'warn',
};

/** What we believe the grader ran, replayed locally and compared with its report. */
export function renderReproduce(ctx: Ctx, p: ProjectVM): HTMLElement {
  const { t, ui } = ctx;
  const g = ctx.graders.get(p.id);
  if (!g || (g.loading && !g.history.length)) return waitBlock(t('wait.grader'));
  if (!g.history.length) {
    return h('div.empty', icon('debug-rerun'), h('p', t('reproduce.noRuns')));
  }

  const state = (ui.reproduce ??= {})[p.id] ??= {};
  const latest = g.history[g.history.length - 1];
  const resultId = g.history.some(r => r.id === state.resultId) ? state.resultId! : latest.id;
  const entry = ctx.results.get(resultId);
  if (!entry) {
    ctx.results.set(resultId, { loading: true, detail: null, error: null });
    ctx.post({ type: 'loadResult', projectId: p.id, resultId });
  }

  ctx.recipes ??= new Map();
  const recipes = ctx.recipes;
  let recipe = recipes.get(p.id);
  if (entry?.detail && (!recipe || recipe.resultId !== resultId)) {
    recipe = { resultId, loading: true, recipe: null, error: null };
    recipes.set(p.id, recipe);
    ctx.post({ type: 'loadRecipe', projectId: p.id, resultId });
  }

  const root = h('div.reproduce');
  root.append(header(ctx, p, resultId));
  if (entry?.error) {
    root.append(notice('error', 'error', entry.error));
    return root;
  }
  if (!entry?.detail || !recipe || recipe.loading) {
    root.append(waitBlock(t('reproduce.loading')));
    return root;
  }
  if (recipe.error || !recipe.recipe) {
    root.append(notice('warn', 'warning', recipe.error ?? t('reproduce.noRecipe')));
    return root;
  }

  const job = recipe.recipe;
  const run = ctx.reproductions.get(p.id);
  const live = run?.resultId === resultId ? run : undefined;
  const focusTask = job.tasks.some(x => x.task === state.task)
    ? state.task!
    : (job.tasks.find(x => x.tests.some(y => y.oracle.kind !== 'passed')) ?? job.tasks[0])?.task;

  const view = state.view ?? 'recipes';
  root.append(viewSwitch(ctx, p, view, live));
  if (view === 'results') {
    root.append(resultsView(ctx, p, job, resultId, focusTask, live));
    return root;
  }

  root.append(controls(ctx, p, job, resultId, focusTask));
  const suggestion = ctx.suggestions?.get(p.id);
  if (suggestion?.resultId === resultId) {
    if (suggestion.loading) {
      root.append(notice('running', 'loading', t('copilot.working')));
    } else if (suggestion.error && suggestion.nothingLeft) {
      root.append(notice('', 'info', suggestion.error, ' ', h('button.btn.small', {
        type: 'button',
        onclick: () => askCopilot(ctx, p, resultId, suggestion.tasks ?? [], true),
      }, icon('sparkle'), t('copilot.suggestAnyway'))));
    } else if (suggestion.error) {
      root.append(notice('error', 'error', suggestion.error));
    } else if (suggestion.suggestion) {
      const s = suggestion.suggestion;
      root.append(notice('accent', 'sparkle',
        h('strong', t('copilot.drafted', { n: s.steps.length, model: s.model })), ' ',
        h('span', t('copilot.answered', { answered: s.answered, asked: s.asked })), ' ',
        s.answered < s.asked && h('span.muted', t('copilot.askAgain')), ' ',
        h('span.muted', t(s.cached ? 'copilot.cachedNote' : 'copilot.tokensNote', { tokens: s.tokens })),
        s.dropped > 0 && h('div.muted.small', t('copilot.dropped', { n: s.dropped }), ': ',
          Object.entries(s.reasons ?? {})
            .map(([why, n]) => t(`copilot.reject.${why}`, { n: n ?? 0 }))
            .join(', ')),
        h('p.small', t('copilot.review'))));
    }
  }
  root.append(build(ctx, job));
  root.append(h('div.g-list.repro-tasks', job.tasks.map((task, i) =>
    taskBlock(ctx, p, resultId, task, i + 1, task.task === focusTask))));
  root.append(h('p.muted.tiny', t('reproduce.legend')));
  return root;
}

function header(ctx: Ctx, p: ProjectVM, resultId: number): HTMLElement {
  const { t } = ctx;
  const g = ctx.graders.get(p.id)!;
  const select = h('select', {
    'aria-label': t('reproduce.result'),
    onchange: (e: Event) => {
      const state = ctx.ui.reproduce![p.id];
      state.resultId = Number((e.target as HTMLSelectElement).value);
      state.task = undefined;
      state.test = undefined;
      ctx.rerender();
    },
  }, [...g.history].reverse().map(r => h('option', {
    value: String(r.id),
    selected: r.id === resultId,
  },
  `${dateTime(r.date, ctx.lang)}${r.score === null ? '' : ` · ${r.score}%`}`)));
  return h('div.repro-head',
    h('h2', icon('debug-rerun'), t('tab.reproduce')),
    h('label.small', t('reproduce.result'), select));
}

/** Recipes and the last local run are two views: configure the tests, then read what they gave. */
function viewSwitch(
  ctx: Ctx,
  p: ProjectVM,
  view: 'recipes' | 'results',
  live: ReproductionRunVM | undefined,
): HTMLElement {
  const { t } = ctx;
  const state = ctx.ui.reproduce![p.id];
  const tab = (
    id: 'recipes' | 'results',
    glyph: string,
    label: string,
    ...extra: Array<HTMLElement | false | undefined>
  ) => h('button.filter', {
    type: 'button',
    role: 'tab',
    class: view === id ? 'active' : '',
    'aria-selected': String(view === id),
    onclick: () => {
      state.view = id;
      ctx.rerender();
    },
  }, icon(glyph), label, ...extra);
  const all = live?.tasks.flatMap(x => x.tests) ?? [];
  const bad = all.filter(x => x.status === 'failed' || x.status === 'mismatch' || x.status === 'error').length;
  return h('div.seg.repro-views', { role: 'tablist', 'aria-label': t('reproduce.views') },
    tab('recipes', 'list-unordered', t('reproduce.view.recipes')),
    tab('results', 'checklist', t('reproduce.view.results'),
      live?.status === 'running' && icon('loading', 'spin'),
      live && live.status !== 'running' && h('span.counter', { class: bad ? 't-fail' : 't-pass' },
        String(bad || all.filter(x => x.status === 'passed').length))));
}

/** Run, or Stop, for the chosen scope. Unsaved drafts of those tasks run as shown. */
function runButton(
  ctx: Ctx,
  p: ProjectVM,
  job: ReproductionJob,
  resultId: number,
  focusTask: string | undefined,
): HTMLElement {
  const { t } = ctx;
  const state = ctx.ui.reproduce![p.id];
  const scope = state.scope ?? 'all';
  const tasks = scope === 'all' ? job.tasks.map(x => x.task) : focusTask ? [focusTask] : [];
  if (ctx.reproductions.get(p.id)?.status === 'running') {
    return h('button.btn', {
      onclick: () => ctx.post({ type: 'cancelLocal', projectId: p.id }),
    }, icon('debug-stop'), t('delivery.stop'));
  }

  // The host validates the drafts.
  const prefix = draftKey(resultId, '', '').slice(0, -1);
  const drafts = Object.entries(ctx.ui.stepDrafts ?? {}).flatMap(([key, draft]) => {
    if (!key.startsWith(prefix)) return [];
    const [task, test] = key.slice(prefix.length).split('\u0000');
    const step = tasks.includes(task) ? draftStep(draft) : null;
    return step ? [{ task, test, step }] : [];
  });
  const runnable = drafts.some(x => x.step.command)
    || job.tasks
      .filter(x => tasks.includes(x.task))
      .some(x => x.tests.some(y => y.step?.command));
  return h('button.btn.primary', {
    disabled: !runnable,
    title: runnable ? undefined : t('reproduce.nothingToRun'),
    onclick: () => {
      state.view = 'results';
      ctx.post({
        type: 'reproduce',
        projectId: p.id,
        resultId,
        tasks,
        ...(drafts.length ? { drafts } : {}),
      });
      ctx.rerender();
    },
  }, icon('play'), t('reproduce.runLocally'));
}

function controls(
  ctx: Ctx,
  p: ProjectVM,
  job: ReproductionJob,
  resultId: number,
  focusTask: string | undefined,
): HTMLElement {
  const { t } = ctx;
  const state = ctx.ui.reproduce![p.id];
  const scope = state.scope ?? 'all';
  const tasks = scope === 'all' ? job.tasks.map(x => x.task) : focusTask ? [focusTask] : [];
  const copilot = ctx.state.copilot;
  const suggesting = ctx.suggestions?.get(p.id)?.loading === true;
  // Steps guessed from the repository rarely match the grader, so one click asks Copilot for all.
  const guessed = job.tasks
    .map(x => ({ task: x.task, n: x.tests.filter(y => y.step?.source === 'repository').length }))
    .filter(x => x.n);
  const guesses = guessed.reduce((n, x) => n + x.n, 0);
  const seg = (id: 'task' | 'all', label: string) => h('button.filter', {
    type: 'button',
    class: scope === id ? 'active' : '',
    'aria-pressed': String(scope === id),
    onclick: () => {
      state.scope = id;
      ctx.rerender();
    },
  }, label);
  return h('div.repro-controls',
    h('div.seg', { role: 'group', 'aria-label': t('reproduce.scopeLabel') },
      seg('task', t('reproduce.scopeTask')),
      seg('all', t('reproduce.scopeAll'))),
    runButton(ctx, p, job, resultId, focusTask),
    copilot?.available && h('button.btn', {
      disabled: suggesting || !tasks.length,
      onclick: () => askCopilot(ctx, p, resultId, tasks, false),
    }, icon(suggesting ? 'loading' : 'sparkle', suggesting ? 'spin' : ''), t('copilot.suggest')),
    copilot?.available && guesses > 0 && h('button.btn', {
      type: 'button',
      disabled: suggesting,
      onclick: () => askCopilot(ctx, p, resultId, guessed.map(x => x.task), false),
    }, icon('sparkle'), t('copilot.replaceGuesses', { n: guesses })),
    saveAll(ctx, p, job, resultId),
    h('button.btn', {
      type: 'button',
      title: t('reproduce.exportTitle'),
      onclick: () => ctx.post({ type: 'exportRecipes', projectId: p.id, resultId }),
    }, icon('export'), t('reproduce.export')),
    h('button.btn', {
      type: 'button',
      title: t('reproduce.importTitle'),
      onclick: () => ctx.post({ type: 'importRecipes', projectId: p.id, resultId }),
    }, icon('folder-opened'), t('reproduce.import')),
    copilot?.available && h('span.muted.small.repro-model',
      copilot.model ? t('copilot.model', { model: copilot.model }) : t('copilot.noModelYet'),
      ' ',
      h('button.btn.ghost.small', {
        type: 'button',
        onclick: () => ctx.post({ type: 'pickCopilotModel' }),
      }, t('copilot.change'))));
}

/**
 * Asks Copilot for the selected tasks' tests without a saved command (`all`:
 * with one too). Tests holding an unsaved draft are never asked, so the user's
 * edits stay.
 */
function askCopilot(
  ctx: Ctx,
  p: ProjectVM,
  resultId: number,
  tasks: string[],
  all: boolean,
): void {
  (ctx.suggestions ??= new Map()).set(p.id, { resultId, loading: true, suggestion: null, error: null, tasks });
  const prefix = draftKey(resultId, '', '').slice(0, -1);
  const skip = Object.keys(ctx.ui.stepDrafts ?? {})
    .filter(k => k.startsWith(prefix))
    .map(k => k.slice(prefix.length));
  ctx.post({
    type: 'suggestRecipe',
    projectId: p.id,
    resultId,
    tasks,
    ...(skip.length ? { skip } : {}),
    ...(all ? { all } : {}),
  });
  ctx.rerender();
}

function build(ctx: Ctx, job: ReproductionJob): HTMLElement {
  const { t } = ctx;
  const command = job.builds.map(x => commandText(x.command)).join(' && ');
  return h('details.disc.repro-build', { dataset: { detailId: 'repro-build' } },
    h('summary', icon('chevron-right', 'chev'), icon('tools'),
      h('strong', t('reproduce.build')), ' ',
      h('span.mono.small', command || t('reproduce.noBuild')),
      job.buildAssumed && chip('warn', t('reproduce.buildAssumed'))),
    job.buildAssumed && h('p.muted.small', t('reproduce.buildAssumedHint')));
}

/** Run again, then the last local run of this grader result, or how to get one. */
function resultsView(
  ctx: Ctx,
  p: ProjectVM,
  job: ReproductionJob,
  resultId: number,
  focusTask: string | undefined,
  live: ReproductionRunVM | undefined,
): HTMLElement {
  const { t } = ctx;
  const state = ctx.ui.reproduce![p.id];
  const bar = h('div.repro-controls',
    runButton(ctx, p, job, resultId, focusTask),
    h('span.muted.small', t(state.scope === 'task' ? 'reproduce.scopeTask' : 'reproduce.scopeAll')));
  return h('div.repro-results-view', bar, live
    ? results(ctx, p, job, live)
    : h('div.empty', icon('checklist'), h('p', t('reproduce.results.none')),
      h('button.btn', {
        type: 'button',
        onclick: () => {
          state.view = 'recipes';
          ctx.rerender();
        },
      }, icon('list-unordered'), t('reproduce.view.recipes'))));
}

/**
 * The last local run, test by test: what ran, its exit code against the
 * expected one, and whether it matches the grader. A row unfolds the test's
 * outcome, and its recipe is one click away.
 */
function results(ctx: Ctx, p: ProjectVM, job: ReproductionJob, run: ReproductionRunVM): HTMLElement {
  const { t } = ctx;
  const state = ctx.ui.reproduce![p.id];
  const all = run.tasks.flatMap(x => x.tests.map(test => ({ task: x.task, test })));
  const ran = all.filter(x => !['needsCommand', 'needsEnv'].includes(x.test.status));
  const done = ran.filter(x => !['pending', 'running'].includes(x.test.status)).length;
  const count = (status: TestRunVM['status']) => all.filter(x => x.test.status === status).length;
  const skipped = count('needsCommand') + count('needsEnv');
  const b = run.build;
  return h('section.repro-card.repro-results', { 'aria-live': 'polite' },
    h('div.repro-card-title',
      icon(run.status === 'running' ? 'loading' : 'checklist', run.status === 'running' ? 'spin' : ''),
      t('reproduce.results.title'),
      h('span.muted.small', run.status === 'running'
        ? t('reproduce.results.progress', { done, total: ran.length })
        : t(`reproduce.results.${run.status}`))),
    h('div.chips-row',
      count('passed') > 0 && chip('pass', t('reproduce.results.passed', { n: count('passed') })),
      count('failed') > 0 && chip('fail', t('reproduce.results.failed', { n: count('failed') })),
      count('mismatch') > 0 && chip('warn', t('reproduce.results.mismatch', { n: count('mismatch') })),
      count('ran') > 0 && chip('accent', t('reproduce.results.ran', { n: count('ran') })),
      count('error') > 0 && chip('fail', t('reproduce.results.errors', { n: count('error') })),
      skipped > 0 && chip('muted', t('reproduce.results.skipped', { n: skipped }))),
    b && h('div.small.repro-result-build',
      icon(b.status === 'ok' ? 'pass'
        : b.status === 'failed' ? 'error'
          : b.status === 'running' ? 'loading' : 'circle-large-outline',
      b.status === 'running' ? 'spin' : ''),
      ' ', t('reproduce.build'), ': ', t(`reproduce.buildStatus.${b.status}`),
      b.status === 'failed' && h('pre.trace-mini', `${b.stdout}${b.stderr}`.slice(-4000))),
    run.error && notice('error', 'error', run.error),
    fixable(ctx, p, run, all),
    h('ul.repro-result-list', ran.map(({ task, test }) => {
      const tone = STATUS_TONE[test.status];
      const key = `${task}\u0000${test.name}`;
      const oracle = job.tasks.find(x => x.task === task)?.tests.find(x => x.name === test.name)?.oracle;
      const detail = oracle && outcome(ctx, test, oracle);
      const open = !!detail && state.open === key;
      const icoName = test.status === 'passed' ? 'pass'
        : test.status === 'failed' || test.status === 'error' ? 'error'
          : test.status === 'running' ? 'loading'
            : test.status === 'ran' ? 'circle-filled' : 'circle-large-outline';
      return h('li', { class: `t-${tone} ${open ? 'open' : ''}` },
        h('button.repro-result-row', {
          type: 'button',
          'aria-expanded': detail ? String(open) : undefined,
          disabled: !detail,
          onclick: () => {
            state.open = open ? undefined : key;
            ctx.rerender();
          },
        },
        detail ? icon(open ? 'chevron-down' : 'chevron-right', 'chev') : null,
        icon(icoName, test.status === 'running' ? 'spin' : ''),
        h('span.repro-result-name', h('span.muted.small', `${task} › `), test.name),
        h('span.repro-result-meta.small',
          test.exitCode !== null && h('span.mono', t('reproduce.results.exit', { code: test.exitCode })),
          test.expectedExitCode !== null && test.exitCode !== null
            && test.exitCode !== test.expectedExitCode
            && h('span.muted.mono', t('reproduce.expectedExit', { code: test.expectedExitCode })),
          test.timedOut && h('span', t('delivery.timeout')),
          test.reproduced === true && chip('accent', t('reproduce.reproduced')),
          chip(tone, t(`reproduce.status.${test.status}`)))),
        open && h('div.repro-result-detail', detail,
          h('div.actions', h('button.btn.small', {
            type: 'button',
            onclick: () => {
              Object.assign(state, { view: 'recipes', task, test: test.name });
              ctx.rerender();
            },
          }, icon('edit'), t('reproduce.results.recipe')))));
    })));
}

/**
 * Tests the grader passed whose recipe failed here, or could not run: the
 * recipe is wrong. Copilot gets each recipe with its local result and is asked
 * to correct it.
 */
function fixable(
  ctx: Ctx,
  p: ProjectVM,
  run: ReproductionRunVM,
  all: Array<{ task: string; test: TestRunVM }>,
): HTMLElement | null {
  const { t } = ctx;
  const wrong = all.filter(x => x.test.status === 'mismatch'
    || (x.test.status === 'error' && x.test.source === 'copilot'));
  if (!wrong.length || run.status === 'running') return null;
  const suggesting = ctx.suggestions?.get(p.id)?.loading === true;
  return notice('warn', 'warning',
    h('strong', t('reproduce.results.mismatchTitle', { n: wrong.length })), ' ',
    h('span', t('reproduce.results.mismatchHint')),
    ctx.state.copilot?.available && h('div.actions',
      h('button.btn.small', {
        type: 'button',
        disabled: suggesting,
        onclick: () => {
          (ctx.suggestions ??= new Map()).set(p.id, {
            resultId: run.resultId,
            loading: true,
            suggestion: null,
            error: null,
          });
          ctx.post({
            type: 'suggestRecipe',
            projectId: p.id,
            resultId: run.resultId,
            tasks: [],
            fix: wrong.map(x => ({ task: x.task, test: x.test.name })),
          });
          ctx.rerender();
        },
      }, icon(suggesting ? 'loading' : 'sparkle', suggesting ? 'spin' : ''), t('copilot.fix', { n: wrong.length }))));
}

/** "Save all drafts (n)": every unsaved command of this run in one write, and a way to drop them all. */
function saveAll(ctx: Ctx, p: ProjectVM, job: ReproductionJob, resultId: number): HTMLElement | null {
  const { t } = ctx;
  const drafts = ctx.ui.stepDrafts ?? {};
  const pending = job.tasks.flatMap(task => task.tests
    .filter(test => drafts[draftKey(resultId, task.task, test.name)])
    .map(test => ({
      task: task.task,
      test: test.name,
      key: draftKey(resultId, task.task, test.name),
    })));
  if (!pending.length) return null;
  return h('span.repro-save-all',
    h('button.btn.primary', {
      type: 'button',
      onclick: () => {
        ctx.post({
          type: 'saveRecipeSteps',
          projectId: p.id,
          resultId,
          steps: pending.map(x => ({ task: x.task, test: x.test, step: draftStep(drafts[x.key]) })),
        });
        pending.forEach(x => delete drafts[x.key]);
        ctx.rerender();
      },
    }, icon('save-all'), t('reproduce.saveAll', { n: pending.length })),
    h('button.btn.ghost', {
      type: 'button',
      onclick: () => {
        pending.forEach(x => delete drafts[x.key]);
        ctx.rerender();
      },
    }, icon('discard'), t('reproduce.discardAll')));
}

function taskBlock(
  ctx: Ctx,
  p: ProjectVM,
  resultId: number,
  task: ReproductionJob['tasks'][number],
  n: number,
  open: boolean,
): HTMLElement {
  const { t } = ctx;
  const failed = task.tests.filter(x => x.oracle.kind !== 'passed').length;
  const drafts = ctx.ui.stepDrafts ?? {};
  const unsaved = task.tests.filter(x => drafts[draftKey(resultId, task.task, x.name)]).length;
  const missing = task.tests.filter(x =>
    !x.step?.command && !drafts[draftKey(resultId, task.task, x.name)]).length;
  const state = ctx.ui.reproduce![p.id];
  const head = h('button.g-row.task-head', {
    'aria-expanded': String(open),
    onclick: () => {
      state.task = open ? undefined : task.task;
      state.test = undefined;
      ctx.rerender();
    },
  },
  h('span.gut', String(n), h('span.mark', { class: failed ? 't-fail' : 't-pass' })),
  h('span.g-main', icon('chevron-right', 'chev'), h('span.name', task.task),
    failed > 0 && chip('fail', t('reproduce.graderFailed', { n: failed })),
    unsaved > 0 && chip('warn', t('reproduce.unsavedN', { n: unsaved })),
    missing > 0 && chip('muted', t('reproduce.missing', { n: missing }))),
  h('span.g-side', `${task.tests.length - failed}/${task.tests.length}`));
  const block = h('div.task', { class: open ? 'open' : '' }, head);
  if (!open) return block;

  const focusTest = task.tests.some(x => x.name === state.test) ? state.test : undefined;
  block.append(h('div.task-body', h('ul.repro-tests', task.tests.map(test => {
    const selected = test.name === focusTest;
    const draft = drafts[draftKey(resultId, task.task, test.name)];
    const shown = draft ? draftStep(draft) : test.step;
    const items = shown?.setup?.length ?? 0;
    const passed = test.oracle.kind === 'passed';
    return h('li.repro-test', { class: `${passed ? 'ok' : 'ko'} ${selected ? 'selected' : ''}` },
      h('button.repro-test-head', {
        type: 'button',
        'aria-expanded': String(selected),
        onclick: () => {
          state.test = selected ? undefined : test.name;
          ctx.rerender();
        },
      },
      icon(selected ? 'chevron-down' : 'chevron-right', 'chev'),
      h('span.repro-grader', {
        class: passed ? 't-pass' : 't-fail',
        title: t(passed ? 'reproduce.oracle.passed' : 'reproduce.graderFailedOne'),
      }, icon(passed ? 'check' : 'close')),
      h('span.repro-test-title',
        h('span.repro-test-name', test.name),
        h('span.repro-test-sub.mono', shown?.command
          ? `$ ${commandText(shown.command)}`
          : t('reproduce.status.needsCommand'))),
      h('span.repro-test-chips',
        sourceChip(ctx, test, resultId, task.task),
        shown?.setup !== undefined && chip('', icon('folder'),
          items ? t('reproduce.itemsN', { n: items }) : t('reproduce.emptyFolder')))),
      selected && testDetail(ctx, p, resultId, task.task, test));
  }))));
  return block;
}

function sourceChip(ctx: Ctx, test: JobTest, resultId: number, task: string): HTMLElement | null {
  const draft = ctx.ui.stepDrafts?.[draftKey(resultId, task, test.name)];
  if (draft) return chip('warn', ctx.t(draft.source === 'copilot' ? 'reproduce.copilotDraft' : 'reproduce.unsaved'));
  if (!test.step) return null;
  if (!test.step.command && test.step.needsEnv) return chip('warn', ctx.t('reproduce.needsEnvShort'));
  const tone = test.step.source === 'copilot' ? 'accent'
    : test.step.source === 'repository' ? 'warn' : '';
  return chip(tone, ctx.t(`reproduce.source.${test.step.source}`));
}

interface Node {
  name: string;
  kind: 'dir' | 'file' | 'link';
  mode?: string;
  text?: string;
  target?: string;
  mtime?: string;
  children: Map<string, Node>;
}

/** The temporary folder the setup builds, as a tree: what the test will find on disk. */
export function setupTree(ctx: Ctx, setup: SetupOp[]): HTMLElement {
  const { t } = ctx;
  const root: Node = { name: '.', kind: 'dir', children: new Map() };
  const at = (path: string, leaf: Node['kind']): Node => {
    const parts = path.split('/').filter(Boolean);
    let node = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      let next = node.children.get(part);
      if (!next) {
        next = { name: part, kind: last ? leaf : 'dir', children: new Map() };
        node.children.set(part, next);
      }
      node = next;
    });
    return node;
  };
  for (const op of setup) {
    if ('mkdir' in op) at(op.mkdir, 'dir');
    else if ('write' in op) Object.assign(at(op.write, 'file'), { text: op.text ?? '' });
    else if ('chmod' in op) at(op.chmod, 'file').mode = op.mode;
    else if ('symlink' in op) Object.assign(at(op.symlink, 'link'), { kind: 'link', target: op.target });
    else at(op.touch, 'file').mtime = op.mtime;
  }

  const row = (node: Node): HTMLElement => {
    const locked = node.mode !== undefined && Number(node.mode[0]) < 4;
    const glyph = node.kind === 'dir'
      ? (locked ? 'lock' : 'folder')
      : node.kind === 'link' ? 'file-symlink-file' : locked ? 'lock' : 'file';
    const kids = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
    return h('li', { class: `tree-${node.kind}` },
      h('span.tree-row', icon(glyph),
        h('span.mono.tree-name', node.kind === 'dir' ? `${node.name}/` : node.name),
        node.kind === 'link' && h('span.muted.small.mono', `→ ${node.target}`),
        node.mode !== undefined && chip(locked ? 'warn' : '', t('reproduce.tree.mode', { mode: node.mode })),
        node.mtime !== undefined && chip('', icon('calendar'), node.mtime.slice(0, 10)),
        node.kind === 'file' && (node.text
          ? h('span.muted.small.tree-text', `“${node.text.length > 40 ? `${node.text.slice(0, 40)}…` : node.text}”`)
          : h('span.muted.small', t('reproduce.tree.empty')))),
      kids.length > 0 && h('ul', kids.map(row)));
  };
  const top = [...root.children.values()].sort((a, b) => a.name.localeCompare(b.name));
  return top.length
    ? h('ul.repro-tree', top.map(row))
    : h('p.muted.small', t('reproduce.tree.none'));
}

/** One test: what the grader reported, and the scenario we replay (prepare, run, expect). */
function testDetail(ctx: Ctx, p: ProjectVM, resultId: number, task: string, test: JobTest): HTMLElement {
  const { t } = ctx;
  const o = test.oracle;
  const key = draftKey(resultId, task, test.name);
  const drafts = ctx.ui.stepDrafts ??= {};
  const draft = drafts[key];
  const state = ctx.ui.reproduce![p.id];
  const editing = state.editing === key;
  const shown = draft ? draftStep(draft) : test.step;

  const evidence = h('div.repro-card.repro-evidence',
    h('div.repro-card-title', icon('beaker'), t('reproduce.graderSaw')),
    o.kind === 'passed' ? h('p.small', t('reproduce.oracle.passed'))
      : o.kind === 'output' ? h('div.small',
        h('p', t('reproduce.oracle.output'), ' ', h('code', o.pattern ?? '')),
        o.observed?.exit !== undefined && h('p', t('reproduce.oracle.observedExit', { code: o.observed.exit })),
        o.observed?.stdout !== undefined && h('details',
          h('summary', t('reproduce.oracle.stdout')),
          h('pre.trace-mini', o.observed.stdout || t('analysis.emptyOutput'))),
        o.observed?.stderr !== undefined && h('details',
          h('summary', t('reproduce.oracle.stderr')),
          h('pre.trace-mini', o.observed.stderr || t('analysis.emptyOutput'))),
        !o.observed && h('details',
          h('summary', t('reproduce.oracle.testerOutput')),
          h('pre.trace-mini', o.actual ?? '')))
        : o.kind === 'exit' ? h('p.small',
          t('reproduce.oracle.exit', { expected: o.expectedExit ?? '—', got: o.observed?.exit ?? '—' }))
          : o.kind === 'timeout' ? h('p.small', t('reproduce.oracle.timeout', { s: o.timeoutSeconds ?? '—' }))
            : h('pre.trace-mini', o.message || t('reproduce.oracle.unknown')));

  const forget = () => ctx.post({
    type: 'saveRecipeSteps',
    projectId: p.id,
    resultId,
    steps: [{ task, test: test.name, step: null }],
  });
  const save = () => {
    ctx.post({
      type: 'saveRecipeSteps',
      projectId: p.id,
      resultId,
      steps: [{ task, test: test.name, step: draftStep(drafts[key]) }],
    });
    delete drafts[key];
    state.editing = undefined;
    ctx.rerender();
  };
  const edit = () => {
    drafts[key] ??= fromStep(test.step);
    state.editing = key;
    ctx.rerender();
  };

  const scenario = h('div.repro-card.repro-scenario',
    h('div.repro-card-title', icon('debug-rerun'), t('reproduce.scenario'),
      draft && chip('warn', t(draft.source === 'copilot' ? 'reproduce.copilotDraft' : 'reproduce.unsaved'))),
    draft?.source === 'copilot' && draft.why && h('p.muted.small', icon('sparkle'), ' ', draft.why),
    shown?.needsEnv && notice('warn', 'warning', t('reproduce.needsEnv', { why: shown.needsEnv })),
    !shown?.command
      ? h('p.small', t('reproduce.noCommandYet'))
      : h('ol.repro-steps',
        h('li', h('strong', t('reproduce.step.prepare')),
          shown.setup === undefined
            ? h('p.muted.small', t('reproduce.inRepo'))
            : [h('p.muted.small', t('reproduce.prepareHint')), setupTree(ctx, shown.setup)]),
        h('li', h('strong', t('reproduce.step.run')),
          h('pre.repro-command.mono', `$ ${commandText(shown.command)}`),
          shown.stdin && [h('div.muted.small', t('reproduce.withInput')), h('pre.trace-mini', shown.stdin)]),
        h('li', h('strong', t('reproduce.step.expect')),
          h('p.small', shown.expectedExitCode !== undefined
            ? t('reproduce.expectExit', { code: shown.expectedExitCode })
            : o.expectedExit !== undefined
              ? t('reproduce.expectExit', { code: o.expectedExit })
              : t('reproduce.expectNothing')),
          shown.expectedStdout !== undefined && [
            h('div.muted.small', t('reproduce.expectOutput')),
            h('pre.trace-mini', shown.expectedStdout),
          ])),
    !editing && h('div.actions',
      draft && h('button.btn.small.primary', { type: 'button', onclick: save }, icon('check'), t('reproduce.save')),
      h('button.btn.small', { type: 'button', onclick: edit },
        icon('edit'), t(shown?.command ? 'reproduce.edit' : 'reproduce.write')),
      draft && h('button.btn.small.ghost', {
        type: 'button',
        onclick: () => {
          delete drafts[key];
          ctx.rerender();
        },
      }, icon('discard'), t('reproduce.discard')),
      !draft && test.step && h('button.btn.small.ghost', { type: 'button', onclick: forget },
        icon('trash'), t('reproduce.forget'))),
    h('p.muted.tiny', t('reproduce.savedInConfig')));

  return h('div.repro-detail', evidence,
    editing && draft ? editor(ctx, p, key, draft, save) : scenario);
}

/** What a test gave on this machine, against what was expected. `null` while it has not run. */
function outcome(ctx: Ctx, result: TestRunVM, o: JobTest['oracle']): HTMLElement | null {
  const { t } = ctx;
  if (['pending', 'running', 'needsCommand', 'needsEnv'].includes(result.status)) return null;
  return h('div.repro-card.repro-outcome',
    h('div.repro-card-title', icon('terminal'), t('reproduce.local'),
      result.reproduced !== null && chip(result.reproduced ? 'accent' : 'muted',
        t(result.reproduced ? 'reproduce.reproduced' : 'reproduce.notReproduced')),
      result.passes !== null && chip(result.passes ? 'pass' : 'fail',
        t(result.passes ? 'reproduce.passes' : 'reproduce.stillFails'))),
    h('p.small', t('delivery.exit', { code: result.exitCode ?? '—' }),
      result.expectedExitCode !== null
        && ` · ${t('reproduce.expectedExit', { code: result.expectedExitCode })}`,
      ` · ${(result.durationMs / 1000).toFixed(1)}s`,
      result.timedOut && ` · ${t('delivery.timeout')}`),
    result.error && notice('error', 'error', result.error),
    result.expectedStdout !== null
      ? renderOutputDiff(ctx, result.expectedStdout, result.stdout, result.expectedFromLog === true)
      : o.observed?.stdout !== undefined
        ? renderOutputDiff(ctx, o.observed.stdout, result.stdout)
        : h('div', h('div.muted.small', t('reproduce.actual')),
          h('pre.trace-mini', result.stdout || t('result.noOutput'))),
    result.outputCut && h('div.muted.small', t('reproduce.outputCut')),
    result.stderr && h('details', h('summary', t('reproduce.stderr')), h('pre.trace-mini', result.stderr)));
}

/** The edit form: the command, the folder's steps as rows, then input and expectations. */
function editor(
  ctx: Ctx,
  p: ProjectVM,
  key: string,
  draft: StepDraft,
  save: () => void,
): HTMLElement {
  const { t } = ctx;
  const state = ctx.ui.reproduce![p.id];
  const id = (part: string) => `repro-${p.id}-${part}-${key}`.replace(/[^\w-]/g, '_');
  const text = (
    label: string,
    part: 'command' | 'stdin' | 'expectedExit' | 'expectedStdout',
    multiline = false,
    placeholder = '',
  ) => {
    const fid = id(part);
    const attrs = {
      id: fid,
      value: draft[part],
      placeholder,
      dataset: { keep: fid },
      oninput: (e: Event) => {
        draft[part] = (e.target as HTMLInputElement).value;
      },
    };
    return h('div.repro-field', h('label.small', { htmlFor: fid }, label),
      multiline
        ? h('textarea.mono', { ...attrs, rows: 3 })
        : h('input.mono', { ...attrs, type: 'text' }));
  };

  const rows = draft.setup;
  const placeholders: Record<SetupRow['kind'], string> = {
    mkdir: '',
    write: t('reproduce.row.contentHint'),
    chmod: '000',
    symlink: 'target',
    touch: '2001-02-03T04:05:06Z',
  };
  const setupRows = rows && h('div.repro-rows', rows.map((row, i) => h('div.repro-row',
    h('select', {
      'aria-label': t('reproduce.row.kind'),
      onchange: (e: Event) => {
        row.kind = (e.target as HTMLSelectElement).value as SetupRow['kind'];
        ctx.rerender();
      },
    }, ROW_KINDS.map(k => h('option', { value: k, selected: row.kind === k }, t(`reproduce.row.${k}`)))),
    h('input.mono', {
      type: 'text',
      value: row.path,
      placeholder: 'dir/file',
      'aria-label': t('reproduce.row.path'),
      dataset: { keep: id(`path${i}`) },
      oninput: (e: Event) => {
        row.path = (e.target as HTMLInputElement).value;
      },
    }),
    row.kind !== 'mkdir' && h('input.mono', {
      type: 'text',
      value: row.value,
      placeholder: placeholders[row.kind],
      'aria-label': t(`reproduce.row.value.${row.kind}`),
      dataset: { keep: id(`value${i}`) },
      oninput: (e: Event) => {
        row.value = (e.target as HTMLInputElement).value;
      },
    }),
    h('button.icon-btn.small', {
      type: 'button',
      title: t('reproduce.row.remove'),
      'aria-label': t('reproduce.row.remove'),
      onclick: () => {
        rows.splice(i, 1);
        ctx.rerender();
      },
    }, icon('trash')))));

  return h('form.repro-card.repro-form', {
    onsubmit: (e: Event) => {
      e.preventDefault();
      save();
    },
  },
  h('div.repro-card-title', icon('edit'), t('reproduce.editing')),
  text(t('reproduce.field.command'), 'command', false, './my_program -h'),
  h('div.repro-field',
    h('label.small.repro-check',
      h('input', {
        type: 'checkbox',
        checked: rows !== null,
        onchange: (e: Event) => {
          draft.setup = (e.target as HTMLInputElement).checked ? [] : null;
          ctx.rerender();
        },
      }),
      t('reproduce.useFolder')),
    h('p.muted.tiny', t(rows !== null ? 'reproduce.prepareHint' : 'reproduce.inRepo')),
    setupRows,
    rows && h('button.btn.small.ghost', {
      type: 'button',
      onclick: () => {
        rows.push({ kind: 'write', path: '', value: '' });
        ctx.rerender();
      },
    }, icon('add'), t('reproduce.row.add')),
    rows?.length ? setupTree(ctx, setupFromRows(rows) ?? []) : null),
  h('details.repro-more', { open: !!(draft.stdin || draft.expectedExit || draft.expectedStdout) },
    h('summary', t('reproduce.inputAndExpect')),
    text(t('reproduce.field.stdin'), 'stdin', true),
    text(t('reproduce.field.exit'), 'expectedExit', false, '0'),
    text(t('reproduce.field.stdout'), 'expectedStdout', true)),
  h('div.actions',
    h('button.btn.small.primary', { type: 'submit' }, icon('check'), t('reproduce.save')),
    h('button.btn.small', {
      type: 'button',
      onclick: () => {
        state.editing = undefined;
        ctx.rerender();
      },
    }, t('reproduce.doneEditing'))));
}
