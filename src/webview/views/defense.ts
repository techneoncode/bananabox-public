import { h, icon } from '../dom';
import type { Ctx } from '../ctx';
import type { DefenseKind, DefenseQuestion, ProjectVM } from '../../shared/types';
import { chip, notice, waitBlock, type Tone } from '../ui';

const VERDICT: Record<0 | 1 | 2, { tone: Tone; key: string; glyph: string }> = {
  2: { tone: 'pass', key: 'defense.prep.solid', glyph: 'pass' },
  1: { tone: 'warn', key: 'defense.prep.partial', glyph: 'circle-large-outline' },
  0: { tone: 'fail', key: 'defense.prep.shaky', glyph: 'error' },
};
const KIND_ICON: Record<DefenseKind, string> = {
  flow: 'debug-start',
  algo: 'symbol-method',
  change: 'edit',
  tests: 'beaker',
  robust: 'shield',
};
const LANG_NAME: Record<'en' | 'fr', string> = { fr: 'Français', en: 'English' };

/**
 * The defense rehearsal: Copilot reads a digest of the local clone and asks
 * what a teacher would. The student answers here, and Copilot grades the
 * answers against the keys it wrote.
 */
export function renderDefense(ctx: Ctx, p: ProjectVM): HTMLElement {
  const { t } = ctx;
  ctx.defense ??= new Map();
  const all = ctx.defense;
  let state = all.get(p.id);
  if (!state) {
    state = { loading: true, prep: null, busy: null, error: null, drafts: {} };
    all.set(p.id, state);
    ctx.post({ type: 'loadDefense', projectId: p.id });
  }

  const copilot = ctx.state.copilot;
  const root = h('div.defense');
  const current = state.prep ? state.prep.lang ?? ctx.lang : null;
  const chosen = langOf(ctx, state);
  root.append(h('div.def-head',
    h('h2', icon('mortar-board'), t('tab.defense')),
    h('span.def-tools',
      langPicker(ctx, state, chosen),
      copilot?.ready && h('span.def-model',
        copilot.model && chip('', icon('sparkle'), copilot.model),
        h('button.btn.ghost.small', {
          type: 'button',
          onclick: () => ctx.post({ type: 'pickCopilotModel' }),
        }, t('defense.prep.changeModel'))))));
  if (state.loading) {
    root.append(waitBlock(t('defense.prep.loading')));
    return root;
  }

  if (!copilot?.ready) root.append(notice('warn', 'warning', t('defense.prep.noCopilot')));
  if (state.error) root.append(notice('error', 'error', state.error));
  if (state.busy) {
    root.append(notice('running', 'loading',
      t(state.busy === 'questions' ? 'defense.prep.reading' : 'defense.prep.grading')));
  }

  const prep = state.prep;
  if (!prep) {
    if (!state.busy) root.append(intro(ctx, p, !!copilot?.ready));
    return root;
  }

  if (current && chosen !== current && !state.busy) {
    root.append(state.confirmNew === 'lang'
      ? confirmNew(ctx, p)
      : notice('accent', 'globe',
        h('span', t('defense.prep.langNext', { lang: LANG_NAME[chosen] })), ' ',
        h('button.btn.small', {
          type: 'button',
          disabled: !copilot?.ready,
          onclick: () => {
            state.confirmNew = 'lang';
            ctx.rerender();
          },
        }, icon('refresh'), t('defense.prep.newIn', { lang: LANG_NAME[chosen] }))));
  }

  const answerOf = (q: DefenseQuestion) => state.drafts[q.id] ?? prep.answers[q.id] ?? '';
  const pending = prep.questions.filter(q => {
    const answer = answerOf(q).trim();
    return answer && prep.grades[q.id]?.answer !== answer;
  });
  // Grades of answers edited since are not counted.
  const scores = prep.questions.flatMap(q => {
    const g = prep.grades[q.id];
    return g && g.answer === answerOf(q).trim() ? [g] : [];
  });
  const answered = prep.questions.filter(q => answerOf(q).trim()).length;
  const tally = (s: 0 | 1 | 2) => scores.filter(g => g.score === s).length;

  root.append(h('div.def-summary',
    h('div.chips-row',
      chip('', t('defense.prep.answered', { n: answered, total: prep.questions.length })),
      tally(2) > 0 && chip('pass', icon('pass'), t('defense.prep.solidCount', { n: tally(2) })),
      tally(1) > 0 && chip('warn', icon('circle-large-outline'), t('defense.prep.partialCount', { n: tally(1) })),
      tally(0) > 0 && chip('fail', icon('error'), t('defense.prep.shakyCount', { n: tally(0) }))),
    h('p.small.muted', t('defense.prep.hint'))));

  const list = h('ol.def-list');
  for (const q of prep.questions) list.append(h('li', card(ctx, p, q, answerOf(q))));
  root.append(list);

  root.append(state.confirmNew === 'actions'
    ? confirmNew(ctx, p)
    : h('div.def-actions',
      h('button.btn.primary', {
        type: 'button',
        disabled: !!state.busy || !pending.length || !copilot?.ready,
        title: pending.length ? undefined : t('defense.prep.nothingToCheck'),
        onclick: () => check(ctx, p),
      },
      icon(state.busy === 'grading' ? 'loading' : 'checklist', state.busy === 'grading' ? 'spin' : ''),
      t('defense.prep.check', { n: pending.length })),
      h('button.btn', {
        type: 'button',
        disabled: !!state.busy || !copilot?.ready,
        onclick: () => {
          state.confirmNew = 'actions';
          ctx.rerender();
        },
      }, icon('refresh'), t('defense.prep.newQuestions'))));
  return root;
}

/** New questions replace the answers, so the prompt appears where the user clicked. */
function confirmNew(ctx: Ctx, p: ProjectVM): HTMLElement {
  const { t } = ctx;
  const state = ctx.defense!.get(p.id)!;
  return notice('warn', 'warning', h('span', t('defense.prep.confirmNew')), ' ',
    h('button.btn.small.primary', {
      type: 'button',
      onclick: () => {
        state.confirmNew = undefined;
        prepare(ctx, p);
      },
    }, icon('refresh'), t('defense.prep.replace')),
    h('button.btn.small', {
      type: 'button',
      onclick: () => {
        state.confirmNew = undefined;
        ctx.rerender();
      },
    }, t('defense.prep.keep')));
}

function intro(ctx: Ctx, p: ProjectVM, ready: boolean): HTMLElement {
  const { t } = ctx;
  return h('section.def-intro',
    h('span.def-intro-ic', icon('mortar-board')),
    h('h3', t('defense.prep.introTitle')),
    h('p', t('defense.prep.introBody')),
    h('ul.def-sent',
      h('li', icon('list-tree'), t('defense.prep.sentMap')),
      h('li', icon('symbol-method'), t('defense.prep.sentCode')),
      h('li', icon('file-pdf'), t('defense.prep.sentSubject'))),
    h('button.btn.primary', {
      type: 'button',
      disabled: !ready,
      onclick: () => prepare(ctx, p),
    }, icon('sparkle'), t('defense.prep.start')));
}

function card(ctx: Ctx, p: ProjectVM, q: DefenseQuestion, answer: string): HTMLElement {
  const { t } = ctx;
  const state = ctx.defense!.get(p.id)!;
  const grade = state.prep?.grades[q.id];
  const edited = !!grade && grade.answer !== answer.trim();
  const fid = `def-${p.id}-${q.id}`;
  const verdict = grade && VERDICT[grade.score];
  return h('section.repro-card.def-q', {
    class: verdict && !edited ? `is-${verdict.tone}` : '',
  },
  h('div.def-q-head',
    h('span.def-q-num', String(q.id)),
    chip('accent', icon(KIND_ICON[q.kind]), t(`defense.prep.kind.${q.kind}`)),
    q.file && h('button.btn.ghost.small.def-src', {
      type: 'button',
      title: t('defense.prep.openSource'),
      onclick: () => ctx.post({
        type: 'openFile',
        projectId: p.id,
        file: q.file!,
        line: q.line ?? 1,
        column: 1,
      }),
    }, icon('go-to-file'), h('span.mono', q.fn ? `${q.file} › ${q.fn}` : q.file)),
    edited && chip('muted', t('defense.prep.edited'))),
  h('label.def-q-text', { htmlFor: fid }, q.text),
  h('textarea.def-answer', {
    id: fid,
    rows: 4,
    value: answer,
    placeholder: t('defense.prep.placeholder'),
    maxLength: 4000,
    disabled: state.busy === 'grading',
    dataset: { keep: fid },
    oninput: (e: Event) => {
      state.drafts[q.id] = (e.target as HTMLTextAreaElement).value;
    },
    onchange: (e: Event) => ctx.post({
      type: 'saveDefenseAnswer',
      projectId: p.id,
      id: q.id,
      answer: (e.target as HTMLTextAreaElement).value,
    }),
  }),
  verdict && h('div.def-correction', {
    class: `is-${verdict.tone} ${edited ? 'is-stale' : ''}`,
    role: 'note',
  },
  h('div.def-correction-head',
    h('span.def-correction-ic', icon(verdict.glyph)),
    h('strong', t(edited ? 'defense.prep.correctionStale' : 'defense.prep.correction')),
    h('span.def-correction-verdict', t(verdict.key))),
  grade.feedback && h('p.def-correction-text', grade.feedback),
  q.key && h('div.def-expect', icon('lightbulb'),
    h('span', h('strong', t('defense.prep.expects')), ' ', q.key))));
}

const langOf = (
  ctx: Ctx,
  state: NonNullable<ReturnType<NonNullable<Ctx['defense']>['get']>>,
): 'en' | 'fr' => state.lang ?? state.prep?.lang ?? (ctx.lang === 'fr' ? 'fr' : 'en');

/** The language Copilot writes the next questions in, whatever the extension's. */
function langPicker(
  ctx: Ctx,
  state: NonNullable<ReturnType<NonNullable<Ctx['defense']>['get']>>,
  chosen: 'en' | 'fr',
): HTMLElement {
  const option = (lang: 'en' | 'fr') => h('button.filter', {
    type: 'button',
    class: chosen === lang ? 'active' : '',
    'aria-pressed': String(chosen === lang),
    lang,
    onclick: () => {
      state.lang = lang;
      ctx.rerender();
    },
  }, LANG_NAME[lang]);
  return h('span.def-lang', icon('globe'),
    h('span.small.muted', ctx.t('defense.prep.questionsIn')),
    h('div.seg', { role: 'group', 'aria-label': ctx.t('defense.prep.questionsIn') },
      option('fr'),
      option('en')));
}

function prepare(ctx: Ctx, p: ProjectVM): void {
  const state = ctx.defense?.get(p.id);
  if (state) {
    state.busy = 'questions';
    state.error = null;
  }
  ctx.post({
    type: 'prepareDefense',
    projectId: p.id,
    lang: state ? langOf(ctx, state) : ctx.lang === 'fr' ? 'fr' : 'en',
  });
  ctx.rerender();
}

/** Grades what is typed but unsaved too: the focused box has not fired its change event. */
function check(ctx: Ctx, p: ProjectVM): void {
  const state = ctx.defense?.get(p.id);
  if (!state) return;
  const answers = Object.entries(state.drafts).map(([id, answer]) => ({ id: Number(id), answer }));
  state.busy = 'grading';
  state.error = null;
  ctx.post({ type: 'checkDefense', projectId: p.id, ...(answers.length ? { answers } : {}) });
  ctx.rerender();
}
