import { h, icon } from '../dom';
import type { Ctx } from '../ctx';
import { canRegister, isoDay, weekStart } from '../../domain/calendar';
import { chip, notice } from '../ui';
import { addDays, detail, ensureLoaded, parseDay, renderSettings, timetable, view } from '../views/calendar';
import { appBar, emptyState, iconAction, sheet } from './kit';

/** Horizontal distance that turns a swipe on the week strip into a week change. */
const SWIPE_PX = 48;
/** Taller than the full calendar view: narrow columns need the lines for the title. */
const HOUR_PX = 56;
let swipeX = 0;

/** Agenda tab: the timetable of the week or of the selected day, and the registration sheets. Same data and messages as the calendar view. */
export function renderAgendaTab(ctx: Ctx): HTMLElement {
  // The sidebar opens on the whole week.
  ctx.ui.calendar ??= { mode: 'week', date: isoDay(new Date()), open: null, confirm: null };
  const { t, lang } = ctx, v = view(ctx), cal = ctx.calendar, week = v.mode === 'week';
  ensureLoaded(ctx, v);
  const anchor = parseDay(v.date), monday = weekStart(anchor), today = isoDay(new Date());
  const events = cal?.events ?? null;
  const go = (date: Date) => { v.date = isoDay(date); v.open = null; v.confirm = null; ctx.rerender(); };
  const refresh = () => {
    ctx.calendarRequested = undefined;
    ctx.post({ type: 'loadCalendar', from: isoDay(monday), to: isoDay(addDays(monday, 6)), force: true });
  };
  // The badge counts what the grid shows: the week, or the selected day.
  const todo = events?.filter(e => e.required && canRegister(e) && (week || isoDay(new Date(e.start)) === v.date)).length ?? 0;
  const dayHas = (d: Date) => !!events?.some(e => isoDay(new Date(e.start)) === isoDay(d));
  const dayTodo = (d: Date) => !!events?.some(e => e.required && canRegister(e) && isoDay(new Date(e.start)) === isoDay(d));

  const bar = appBar({ title: t('app.tab.agenda'), large: true, actions: [
    iconAction(t('calendar.today'), 'target', () => go(new Date()), { disabled: v.date === today }),
    iconAction(t('action.refresh'), cal?.loading ? 'loading' : 'refresh', refresh, { disabled: !!cal?.loading }),
    iconAction(t('calendar.automation'), 'settings-gear', () => { v.settings = true; ctx.rerender(); }),
  ] });

  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const fmt = (d: Date) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(d);
  const strip = h('div.ag-week',
    {
      onpointerdown: (e: PointerEvent) => { swipeX = e.clientX; },
      onpointerup: (e: PointerEvent) => {
        const dx = e.clientX - swipeX;
        if (Math.abs(dx) > SWIPE_PX) go(addDays(anchor, dx < 0 ? 7 : -7));
      },
    },
    h('div.ag-nav',
      iconAction(t('calendar.previous'), 'chevron-left', () => go(addDays(anchor, -7))),
      h('span.ag-range', `${fmt(monday)} – ${fmt(addDays(monday, 6))}`),
      iconAction(t('calendar.next'), 'chevron-right', () => go(addDays(anchor, 7)))),
    // In week view the grid's own headers name the days.
    !week && h('div.ag-days', { role: 'group', 'aria-label': t('calendar.view') }, days.map(d => {
      const iso = isoDay(d), on = iso === v.date, isToday = iso === today;
      return h('button.ag-day', {
        type: 'button', class: `${on ? 'on' : ''} ${isToday ? 'today' : ''}`, 'aria-pressed': String(on),
        'aria-label': new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(d),
        'aria-current': isToday ? 'date' : undefined, onclick: () => go(d),
      },
        h('span.ag-day-w', new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(d)),
        h('span.ag-day-w1', new Intl.DateTimeFormat(lang, { weekday: 'narrow' }).format(d)),
        h('span.ag-day-n', String(d.getDate())),
        h('span.ag-day-dot', { class: dayTodo(d) ? 'has todo' : dayHas(d) ? 'has' : '', 'aria-hidden': 'true' }));
    })));

  const modes = h('div.ag-modes', { role: 'group', 'aria-label': t('calendar.view') },
    (['week', 'day'] as const).map(mode => h('button.ag-mode', {
      type: 'button', class: v.mode === mode ? 'on' : '', 'aria-pressed': String(v.mode === mode),
      onclick: () => { v.mode = mode; go(anchor); },
    }, t(`calendar.${mode}`))));

  const body: Array<HTMLElement | null> = [];
  if (events) {
    body.push(h('div.ag-summary',
      todo ? chip('fail', icon('error'), t('calendar.todoCount', { n: todo })) : chip('pass', icon('pass-filled'), t('calendar.allSet')),
      cal!.prefs.autoRegister || cal!.prefs.preferences.length ? chip('accent', icon('zap'), t('calendar.autoOn')) : null));
    // Week: Monday to Friday, plus the weekend days that hold a session.
    const shownDays = week ? days.filter((d, i) => i < 5 || dayHas(d)) : [anchor];
    const shown = events.filter(e => shownDays.some(d => isoDay(d) === isoDay(new Date(e.start))));
    if (!shown.length) body.push(emptyState('calendar', t(week ? 'calendar.emptyWeek' : 'calendar.emptyDay')));
    else body.push(timetable(ctx, shown, shownDays, d => { v.mode = 'day'; go(d); }, HOUR_PX));
  } else if (cal?.error) {
    body.push(notice('error', 'error', h('span', t('calendar.loadError')), h('span.small', cal.error),
      h('button.btn.small', { type: 'button', onclick: refresh }, icon('refresh'), t('action.retry'))));
  } else {
    body.push(h('div.ag-skel', { role: 'status', 'aria-label': t('calendar.loading') },
      ...[0, 1, 2].map(() => h('div.ag-skel-row', h('span.sk.w60'), h('span.ag-skel-card', h('span.sk.w80'), h('span.sk.w60'))))));
  }

  return h('div.agenda-tab', bar, modes, strip, ...body);
}

/** The sheets over the agenda: the automation settings, or the session the student tapped (its facts and actions). */
export function agendaSheet(ctx: Ctx): HTMLElement[] {
  const v = ctx.ui.calendar, cal = ctx.calendar;
  if (!v || !cal?.events) return [];
  if (v.settings) return [h('div.ag', renderSettings(ctx, cal.prefs, cal.events, cal.log))];
  const e = v.open != null ? cal.events.find(x => x.id === v.open) : undefined;
  if (!e) return [];
  const close = () => { v.open = null; v.confirm = null; ctx.rerender(); };
  return [sheet({ label: e.title, closeLabel: ctx.t('action.close'), onClose: close }, h('div.ag', detail(ctx, e)))];
}
