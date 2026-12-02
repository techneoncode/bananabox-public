import type { HostMessage, StateSnapshot, WebviewMessage } from '../shared/protocol';
import type { ValgrindCheck, ValgrindVM } from '../shared/types';
import { createT } from '../shared/i18n';
import type { Ctx, UiState } from './ctx';
import { clear, h, icon } from './dom';
import { relative, setTimeFormat } from './format';
import { renderProject } from './views/detail';
import { renderList } from './views/list';
import { renderAppearance } from './views/appearance';
import { resetStrips } from './views/strip';
import { resetTrends } from './views/trend';
import { resetAvatars } from './avatars';
import { renderHome } from './views/home';
import { renderLogin } from './views/login';
import { renderCalendar } from './views/calendar';
import { clearPdfHosts } from './views/subject';
import { classify, sortProjects } from '../domain/projects';
import { detailChoiceKey } from './sections';
import { renderAvailability, renderLensRestriction } from './views/availability';
import { hostTab, TABS, type Tab } from './ctx';
import { commandText, draftKey, rowsFromSetup } from './views/reproduce';
import { notice } from './ui';
import { applyPalette } from './palette';
import { renderApp } from './app/shell';
import {
  setClockLang, enterRoute, entrySince, reducedMotion, liveCountdown, markFresh, resetMotion, tickClocks,
} from './motion';

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};
const vscode = acquireVsCodeApi();

const app = document.getElementById('app')!;
const surface = (document.body.dataset.surface as 'sidebar' | 'panel') ?? 'sidebar';
const fixedProjectId = document.body.dataset.projectId ? Number(document.body.dataset.projectId) : null;
const isHome = document.body.dataset.home === '1';
const isCalendar = document.body.dataset.calendar === '1';

const ui: UiState = {
  search: '', filter: 'all', showList: false, tab: null, selectedResult: {},
  openTasks: new Set(), traceQuery: '', showFullTrace: false, comparisons: {},
};

const emptyState: StateSnapshot = {
  auth: {
    status: 'signedOut', login: null, firstname: null, lastname: null, promotion: null, cursus: null,
    campus: null, expiresAt: null, busy: false, error: null, pending: null,
  },
  termsAccepted: false,
  projects: null,
  loading: true,
  error: null,
  currentProjectId: null,
  lastUpdated: null,
  lang: 'en',
  partialErrors: [],
};

let received = false;
const ctx: Ctx = {
  surface,
  home: isHome,
  fixedProjectId,
  lang: 'en',
  state: emptyState,
  ui,
  graders: new Map(),
  results: new Map(),
  subjects: new Map(),
  activities: new Map(),
  activityErrors: new Map(),
  activityPending: new Set(),
  activityLimits: new Map(),
  styleScans: new Map(),
  readiness: new Map(),
  functionRules: new Map(),
  reproductions: new Map(),
  recipes: new Map(),
  suggestions: new Map(),
  guided: new Map(),
  comparisonFiles: new Map(),
  calendarSlots: new Map(),
  calendarPeople: new Map(),
  graderCommands: new Map(),
  avatars: new Map(),
  t: createT('en'),
  post: (msg: WebviewMessage) => vscode.postMessage(msg),
  rerender: () => schedule(),
  toast: (level, text) => showToast(level, text),
  // A glance (cards, rows) asks once for cached attempts; opening a project asks once for everything.
  loadProject: (id: number, peek = false) => {
    if (requested.has(id) || (peek && peeked.has(id))) return;
    (peek ? peeked : requested).add(id);
    ctx.post({ type: 'loadProject', projectId: id, ...(peek ? { peek: true } : {}) });
  },
};

let frame = 0;
/** A render asked while the pointer is down waits for the click to land: replacing the pressed button eats it. */
let pressed = false;
let held = false;
let holdTimer = 0;

function release(): void {
  if (!pressed) return;
  pressed = false;
  clearTimeout(holdTimer);
  if (held) {
    held = false;
    setTimeout(schedule, 0);
  }
}

window.addEventListener('pointerdown', () => {
  pressed = true;
  clearTimeout(holdTimer);
  holdTimer = window.setTimeout(release, 1500);
}, true);
window.addEventListener('pointerup', release, true);
window.addEventListener('pointercancel', release, true);
window.addEventListener('blur', release);

function schedule(): void {
  if (pressed) {
    held = true;
    return;
  }
  if (!frame) {
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }
}

const requested = new Set<number>();
const peeked = new Set<number>();
let focused: number | null | undefined;
let lastRoute = '';
let pendingTab: UiState['tab'] = null;
const savedUi = vscode.getState() as {
  sections?: Record<string, boolean>;
  nav?: { project: number | null; tab: UiState['tab']; list: boolean; app?: UiState['appTab'] };
  scopes?: Record<string, unknown>;
} | null;

// Reproduce tab: "This task" or "All tasks" per project, kept across restarts so Run locally runs what it ran before.
for (const [id, scope] of Object.entries(savedUi?.scopes ?? {})) {
  if (Number.isSafeInteger(Number(id)) && (scope === 'task' || scope === 'all')) {
    (ui.reproduce ??= {})[Number(id)] = { scope };
  }
}
const reproScopes = () => Object.fromEntries(
  Object.entries(ui.reproduce ?? {}).flatMap(([id, s]) => (s.scope ? [[id, s.scope]] : [])),
);
let savedScopes = JSON.stringify(reproScopes());

if (surface === 'sidebar' && !isCalendar && savedUi?.nav) {
  ui.sidebarProject = typeof savedUi.nav.project === 'number' ? savedUi.nav.project : null;
  ui.showList = savedUi.nav.list === true;
  ui.appTab = savedUi.nav.app;
  // Saved state may come from another version: keep only a tab this one has.
  pendingTab = TABS.includes(savedUi.nav.tab as Tab) ? savedUi.nav.tab : null;
}

/** The sidebar app's tab bar and sheet, drawn by the last route and pinned around the scroller. */
let appChrome: HTMLElement[] = [];
const detailsChoice = new Map<string, boolean>(
  Object.entries(savedUi?.sections ?? {}).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
);

function route(): { key: string; node: HTMLElement } {
  const { t, state } = ctx;
  if (!received) {
    return { key: 'boot', node: h('div.empty', icon('loading', 'spin')) };
  }
  const unavailable = renderAvailability(ctx);
  if (unavailable) return unavailable;
  // Installations from before the terms existed stay signed in but must accept them before using the app.
  if (state.auth.status !== 'signedIn' || !state.termsAccepted) {
    return { key: 'login', node: renderLogin(ctx) };
  }
  if (isCalendar) return { key: 'calendar', node: renderCalendar(ctx) };
  // The sidebar app draws its own pages (renderApp), so only the Home panel routes here.
  if (ui.page === 'appearance' && isHome) {
    return { key: 'appearance', node: renderAppearance(ctx) };
  }
  if (surface === 'sidebar' && fixedProjectId === null) {
    const view = renderApp(ctx);
    appChrome = view.chrome;
    return { key: view.key, node: view.node };
  }
  if (isHome) {
    return {
      key: 'home',
      node: renderHome(ctx, (id) => {
        if (requested.has(id)) return;
        requested.add(id);
        ctx.post({ type: 'loadProject', projectId: id });
      }),
    };
  }
  const projectId = fixedProjectId ?? (!ui.showList ? ui.sidebarProject ?? state.currentProjectId : null);
  if (projectId === null) {
    return { key: 'list', node: renderList(ctx) };
  }
  const project = state.projects?.find((p) => p.id === projectId);
  if (!project) {
    if (surface === 'sidebar' && ui.sidebarProject != null && state.projects) {
      // The pushed project is gone (another account, a new year): fall back to the overview.
      ui.sidebarProject = null;
      return route();
    }
    if (!state.projects) {
      return {
        key: `p${projectId}`,
        node: h('div.skeletons', h('div.card.skeleton', h('div.sk.w60'), h('div.sk.w80'))),
      };
    }
    return {
      key: `p${projectId}`,
      node: h('div.empty',
        icon('question'),
        h('p', t('detail.notFound')),
        surface === 'sidebar'
          ? h('button.btn', { onclick: () => ((ui.showList = true), ctx.rerender()) }, t('action.back'))
          : null),
    };
  }
  ctx.loadProject!(project.id);
  return { key: `p${project.id}`, node: renderProject(ctx, project) };
}

let lastView = '';
let renderGen = 0;

function render(): void {
  const gen = ++renderGen;
  if (ctx.state.projects) {
    ctx.state.projects = sortProjects(ctx.state.projects.map((p) => ({ ...p, status: classify(p.startDate, p.endDate) })));
  }
  const scroller = app.querySelector<HTMLElement>('.scroll');
  const scrollTop = scroller?.scrollTop ?? 0;
  const active = document.activeElement as HTMLInputElement | null;
  const keep = active?.dataset?.keep;
  const selection = keep ? [active!.selectionStart, active!.selectionEnd] : null;
  const keptScroll = new Map<string, number>();
  app.querySelectorAll<HTMLElement>('[data-keep-scroll]').forEach((el) => keptScroll.set(el.dataset.keepScroll!, el.scrollLeft));

  const shownProject = fixedProjectId ?? (surface === 'sidebar' ? ui.sidebarProject ?? ui.sheetProject ?? null : null);
  // Tell the host which project the sidebar shows in detail: only that one gets its delivery state polled.
  if (surface === 'sidebar' && ctx.state.auth.status === 'signedIn' && !isHome && !isCalendar && shownProject !== focused) {
    focused = shownProject;
    ctx.post({ type: 'focusProject', projectId: shownProject });
  }
  const nextKey = ctx.state.auth.status !== 'signedIn' || !ctx.state.termsAccepted
    ? 'login'
    : isHome ? 'home' : isCalendar ? 'calendar' : String(shownProject);
  if (nextKey !== lastRoute) {
    ui.tab = null;
    ui.traceQuery = '';
    lastRoute = nextKey;
  }
  if (pendingTab) {
    ui.tab = pendingTab;
    pendingTab = null;
  }
  appChrome = [];
  const { key, node } = route();

  // A view is a route plus, in the sidebar, the page pushed over it; views decide entrances and navigation.
  const project = key.startsWith('p');
  const view = surface === 'sidebar' && project ? `${key}/${ui.tab ?? ''}` : key;
  const changedView = view !== lastView;
  if (changedView) enterRoute();
  // The sidebar app swaps screens without view transitions or entrance cascades: they stuttered in the editor.
  const animated = surface !== 'sidebar';
  lastView = view;
  const since = reducedMotion() || !animated ? null : entrySince();

  // Every surface enters the same way: anchored to when the view opened, so a re-render continues the entrance.
  const shell = h('div.shell', {
    class: `surface-${surface}${isHome ? ' surface-home' : ''}${since !== null ? ' sb-enter' : ''}`,
  });
  if (since !== null) shell.style.setProperty('--since', `${since}ms`);
  // Loops (shimmer, network sweep) are anchored to the clock so a re-render continues them instead of restarting.
  shell.style.setProperty('--phase', `${-(Date.now() % 1600)}ms`);
  const net = ctx.state.network;
  if (surface === 'panel' && ctx.state.auth.status === 'signedIn' && ctx.state.availability?.myApiActive !== false) {
    shell.append(toolbar());
  }
  const paused = ctx.state.auth.status === 'signedIn' && net?.pausedUntil
    ? notice('warn', 'shield', h('span', ctx.t('net.paused'), ' ', h('b', liveCountdown(new Date(net.pausedUntil).toISOString()))))
    : null;
  const content = h('div.scroll', h('div.content', paused, renderLensRestriction(ctx), node));
  shell.append(content, ...appChrome);

  const swap = () => {
    if (gen !== renderGen) return;
    // Same view: keep the very element that scrolls and only replace what is inside it. Rebuilding it would cut
    // a scroll in progress (wheel easing, trackpad inertia, a dragged scrollbar) and snap back to where it was
    // when this render started; re-renders are frequent while data arrives during entrances.
    const oldShell = app.firstElementChild as HTMLElement | null;
    const kept = !changedView && oldShell?.classList.contains('shell')
      ? oldShell.querySelector<HTMLElement>(':scope > .scroll')
      : null;
    let scroller: HTMLElement = content;
    if (oldShell && kept) {
      oldShell.className = shell.className;
      oldShell.style.cssText = shell.style.cssText;
      // Nothing visible changed (a network tick, a peek that changed no number): keep the very same nodes, so a
      // button pressed now still gets its click and hover does not flicker.
      const oldChrome = Array.from(oldShell.children).filter((child) => child !== kept);
      const newChrome = Array.from(shell.children).filter((child) => child !== content);
      if (oldChrome.map((c) => c.outerHTML).join('') !== newChrome.map((c) => c.outerHTML).join('')) {
        oldChrome.forEach((child) => child.remove());
        newChrome.forEach((child) => oldShell.insertBefore(child, kept));
      }
      if (kept.innerHTML !== content.innerHTML) kept.replaceChildren(...Array.from(content.childNodes));
      scroller = kept;
    } else {
      clear(app);
      app.append(shell);
      content.scrollTop = changedView ? 0 : scrollTop;
    }
    app.querySelectorAll<HTMLElement>('[data-keep-scroll]').forEach((el) => {
      const left = keptScroll.get(el.dataset.keepScroll!);
      if (left) el.scrollLeft = left;
    });
    const nav = app.querySelector<HTMLElement>('.sb-nav');
    const stick = nav ? () => nav.classList.toggle('stuck', scroller.scrollTop > 36) : null;
    stick?.();
    // One handler per scroller, replaced on every render (not stacked).
    scroller.onscroll = stick;

    // Restore <details> the user toggled by hand.
    const scopeIndices = new Map<string, number>();
    app.querySelectorAll('details').forEach((d) => {
      const scope = d.parentElement?.closest<HTMLElement>('[data-detail-id]')?.dataset.detailId ?? ui.tab ?? 'overview';
      const index = scopeIndices.get(scope) ?? 0;
      scopeIndices.set(scope, index + 1);
      const k = detailChoiceKey(key, d.dataset.detailId ?? '', scope, index, d.className);
      d.dataset.k = k;
      if (detailsChoice.has(k)) {
        d.open = detailsChoice.get(k)!;
      }
    });
    if (keep) {
      const el = app.querySelector<HTMLInputElement>(`[data-keep="${keep}"]`);
      if (el) {
        el.focus();
        if (selection && selection[0] != null && typeof el.setSelectionRange === 'function') {
          el.setSelectionRange(selection[0], selection[1]);
        }
      }
    }
  };

  swap();
  const scopes = JSON.stringify(reproScopes());
  if ((changedView && surface === 'sidebar') || scopes !== savedScopes) persist();
}

/** Disclosure choices and, in the sidebar, where the user was; never grader traces or authentication data. */
function persist(): void {
  savedScopes = JSON.stringify(reproScopes());
  vscode.setState({
    sections: Object.fromEntries([...detailsChoice].slice(-500)),
    scopes: reproScopes(),
    nav: surface === 'sidebar' && !isCalendar
      ? { project: ui.sidebarProject ?? null, tab: ui.tab, list: ui.showList, app: ui.appTab }
      : undefined,
  });
}

/** One step back in the sidebar: the sheet closes, a pushed page to its project, a project to its tab. */
function goBack(): boolean {
  if (surface === 'sidebar' && ui.sheetProject != null) {
    ui.sheetProject = null;
    schedule();
    return true;
  }
  if (ui.page && ctx.state.auth.status === 'signedIn') {
    ui.page = null;
    ui.paletteDraft = undefined;
    applyPalette(ctx.state.palette);
    schedule();
    return true;
  }
  if (surface !== 'sidebar' || ctx.state.auth.status !== 'signedIn') return false;
  if (ui.tab) {
    ui.tab = null;
    schedule();
    return true;
  }
  if (fixedProjectId === null && ui.sidebarProject != null) {
    ui.sidebarProject = null;
    schedule();
    return true;
  }
  return false;
}

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  const target = e.target as HTMLElement | null;
  const typing = !!target?.closest?.('input, textarea, select, [contenteditable="true"]');
  const back = (e.altKey && e.key === 'ArrowLeft' && !typing)
    || (e.key === 'Escape' && (!target || target === document.body));
  if (back && !document.querySelector('.menu:not([hidden])') && goBack()) e.preventDefault();
}, true);

app.addEventListener('toggle', (e) => {
  const d = e.target as HTMLDetailsElement;
  if (d.tagName === 'DETAILS' && d.dataset.k) {
    detailsChoice.set(d.dataset.k, d.open);
    persist();
  }
}, true);

function toolbar(): HTMLElement {
  const { t, state, lang } = ctx;
  const logo = document.body.dataset.logo;
  return h(
    'div.toolbar',
    h('span.brand', logo ? h('img', { src: logo, alt: '', width: 16, height: 16 }) : icon('beaker'), 'Bananabox'),
    state.auth.login && h('span.who', state.auth.login),
    h('span.spacer'),
    state.lastUpdated && h('span', { title: new Date(state.lastUpdated).toLocaleString(lang) },
      t('toolbar.updated', { when: relative(new Date(state.lastUpdated).toISOString(), lang) })),
    h('button.icon-btn', {
      title: t('action.refresh'),
      'aria-label': t('action.refresh'),
      onclick: () => ctx.post({ type: 'refresh' }),
      disabled: state.loading,
    }, icon(state.loading ? 'loading' : 'refresh', state.loading ? 'spin' : '')),
  );
}

const toasts = h('div.toasts', { 'aria-live': 'polite' });
document.body.append(toasts);

function showToast(level: 'info' | 'warn' | 'error', text: string): void {
  const el = h('div.toast', { class: level, role: level === 'error' ? 'alert' : 'status' },
    icon(level === 'error' ? 'error' : level === 'warn' ? 'warning' : 'info'), text);
  toasts.append(el);
  setTimeout(() => el.classList.add('out'), 3200);
  setTimeout(() => el.remove(), 3600);
}

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const m = event.data;
  switch (m.type) {
    case 'selectTab':
      pendingTab = hostTab(m.tab);
      if (m.tab.startsWith('prepare-')) ui.milestone = m.tab.slice('prepare-'.length) as UiState['milestone'];
      schedule();
      break;
    case 'state': {
      received = true;
      applyPalette(m.state.palette);
      document.body.classList.toggle('bb-brand', m.state.bananaTheme === true);
      setTimeFormat(m.state.timeFormat);
      if (m.state.lang !== ctx.lang) {
        ctx.lang = m.state.lang;
        ctx.t = createT(m.state.lang);
        setClockLang(m.state.lang);
      }
      const signedOut = m.state.auth.status !== 'signedIn';
      const otherAccount = m.state.auth.login !== ctx.state.auth.login;
      if (ctx.state.auth.status === 'signedIn' && (signedOut || otherAccount || m.state.availability?.myApiActive === false)) {
        requested.clear();
        peeked.clear();
        resetStrips();
        resetTrends();
        focused = undefined;
        ctx.graders.clear();
        ctx.results.clear();
        ctx.subjects.clear();
        ctx.activities.clear();
        ctx.activityErrors.clear();
        ctx.activityPending?.clear();
        ctx.activityLimits?.clear();
        ctx.styleScans.clear();
        ctx.valgrind?.clear();
        ui.valgrindDrafts = {};
        ctx.readiness.clear();
        ctx.functionRules.clear();
        ui.functionDrafts = {};
        ctx.reproductions.clear();
        ctx.recipes?.clear();
        ctx.suggestions?.clear();
        ctx.defense?.clear();
        ui.stepDrafts = {};
        ctx.guided.clear();
        ctx.comparisonFiles?.clear();
        ctx.graderCommands?.clear();
        resetAvatars(ctx);
        ui.commandDrafts = {};
        ui.comparisons = {};
        clearPdfHosts();
        lastSeenLatest.clear();
        ui.selectedResult = {};
        ui.openTasks.clear();
        detailsChoice.clear();
        resetMotion();
        ui.sidebarProject = null;
        vscode.setState({ sections: {} });
      }
      document.documentElement.lang = m.state.lang;
      ctx.state = m.state;
      schedule();
      break;
    }
    case 'grader': {
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.graders.set(m.projectId, m.grader);
      const latest = m.grader.history[m.grader.history.length - 1];
      const selected = ui.selectedResult[m.projectId] ?? latest?.id;
      if (selected !== undefined && !ctx.results.has(selected)) {
        ctx.results.set(selected, { loading: true, detail: null, error: null });
        ctx.post({ type: 'loadResult', projectId: m.projectId, resultId: selected });
      }
      // A freshly finished run becomes the selection automatically.
      if (
        latest
        && ui.selectedResult[m.projectId] !== undefined
        && ui.selectedResult[m.projectId] !== latest.id
        && !m.grader.running
        && lastSeenLatest.get(m.projectId) !== latest.id
        && lastSeenLatest.has(m.projectId)
      ) {
        ui.selectedResult[m.projectId] = latest.id;
        if (!ctx.results.has(latest.id)) {
          ctx.results.set(latest.id, { loading: true, detail: null, error: null });
          ctx.post({ type: 'loadResult', projectId: m.projectId, resultId: latest.id });
        }
      }
      if (latest) {
        // A result that lands while the view is open rises into the skyline; first loads stay still.
        if (lastSeenLatest.has(m.projectId) && lastSeenLatest.get(m.projectId) !== latest.id) {
          markFresh(m.projectId);
          setTimeout(schedule, 2700);
        }
        lastSeenLatest.set(m.projectId, latest.id);
      }
      schedule();
      break;
    }
    case 'result':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.results.set(m.resultId, { loading: false, detail: m.detail, error: m.error });
      schedule();
      break;
    case 'comparisonFiles':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.comparisonFiles?.set(`${m.projectId}:${m.before}:${m.after}`, { loading: false, files: m.files });
      schedule();
      break;
    case 'graderCommand':
      if (ctx.state.auth.status !== 'signedIn') break;
      if (!m.error && ctx.graderCommands?.get(m.projectId)?.pending) delete ui.commandDrafts?.[m.projectId];
      ctx.graderCommands?.set(m.projectId, { command: m.command, error: m.error });
      schedule();
      break;
    case 'avatars':
      for (const [login, src] of Object.entries(m.avatars ?? {})) {
        const usable = typeof src === 'string' ? src.startsWith('data:image/') : src === null;
        if (usable) ctx.avatars?.set(login, src);
      }
      schedule();
      break;
    case 'subject':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.subjects.set(m.projectId, m.subject);
      schedule();
      break;
    case 'activities':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.activities.set(m.projectId, m.activities);
      if (m.limits) {
        ctx.activityLimits?.set(m.projectId, m.limits);
        const now = Date.now();
        for (const until of [m.limits.refreshAfter, m.limits.changeAfter]) {
          if (until > now) setTimeout(schedule, until - now + 50);
        }
      }
      if (m.pending) ctx.activityPending?.add(m.projectId);
      else ctx.activityPending?.delete(m.projectId);
      if (m.error) ctx.activityErrors.set(m.projectId, m.error);
      else ctx.activityErrors.delete(m.projectId);
      schedule();
      break;
    case 'valgrind': {
      if (ctx.state.auth.status !== 'signedIn') break;
      const map = ctx.valgrind ??= new Map();
      const before = map.get(m.projectId);
      // A check that just finished lands its bar on the skyline.
      const landed = before?.run?.status === 'running' && m.run?.status === 'done';
      const landedAt = landed ? Date.now() : before?.landedAt;
      // A check that lands is the one to read.
      if (landedAt !== before?.landedAt && ui.valgrindSelected) delete ui.valgrindSelected[m.projectId];
      // A run in flight posts its history without the reports: keep the ones already here.
      const reports = new Map<number, ValgrindVM | undefined>(
        ((before?.history ?? []) as ValgrindCheck[]).filter((c) => c.run).map((c) => [c.at, c.run]),
      );
      const history = m.history.map((c) => (c.run || !reports.has(c.at) ? c : { ...c, run: reports.get(c.at) }));
      map.set(m.projectId, {
        command: m.command,
        run: m.run,
        history,
        landedAt,
        debug: m.debug !== undefined ? m.debug : before?.debug,
        building: m.building ?? before?.building,
      });
      schedule();
      break;
    }
    case 'styleScan':
      if (ctx.state.auth.status !== 'signedIn') break;
      if (m.scan) ctx.styleScans.set(m.projectId, m.scan);
      else ctx.styleScans.delete(m.projectId);
      schedule();
      break;
    case 'toast':
      showToast(m.level, m.text);
      break;
    case 'readiness':
      if (ctx.state.auth.status !== 'signedIn') break;
      if (m.readiness) ctx.readiness.set(m.projectId, m.readiness);
      else ctx.readiness.delete(m.projectId);
      schedule();
      break;
    case 'calendar':
      if (ctx.calendar && !m.calendar.loading && ctx.calendar.loading) {
        ctx.calendarSlots.clear();
        ctx.calendarPeople.clear();
      }
      ctx.calendar = m.calendar;
      ctx.calendarRequested = undefined;
      schedule();
      break;
    case 'calendarPeople':
      ctx.calendarPeople.set(m.eventId, { loading: false, people: m.people, missing: m.missing, error: m.error });
      schedule();
      break;
    case 'calendarSlots':
      ctx.calendarSlots.set(m.eventId, { loading: false, slots: m.slots, error: m.error });
      schedule();
      break;
    case 'functionRules':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.functionRules.set(m.projectId, { names: m.names, subject: m.subject, disabled: m.disabled });
      schedule();
      break;
    case 'reproduction':
      if (ctx.state.auth.status !== 'signedIn') break;
      if (m.reproduction) ctx.reproductions.set(m.projectId, m.reproduction);
      else ctx.reproductions.delete(m.projectId);
      schedule();
      break;
    case 'recipe':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.recipes?.set(m.projectId, { resultId: m.resultId, loading: false, recipe: m.recipe, error: m.error });
      schedule();
      break;
    case 'recipeSuggestion':
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.suggestions?.set(m.projectId, {
        ...ctx.suggestions.get(m.projectId),
        resultId: m.resultId,
        loading: false,
        suggestion: m.suggestion,
        error: m.error,
        nothingLeft: m.nothingLeft === true,
      });
      if (m.suggestion) {
        const drafts = ui.stepDrafts ??= {};
        for (const { task, test, step } of m.suggestion.steps) {
          drafts[draftKey(m.resultId, task, test)] = {
            command: step.command ? commandText(step.command) : '',
            stdin: step.stdin ?? '',
            expectedExit: step.expectedExitCode === undefined ? '' : String(step.expectedExitCode),
            expectedStdout: step.expectedStdout ?? '',
            setup: rowsFromSetup(step.setup),
            source: 'copilot',
            ...(step.needsEnv ? { needsEnv: step.needsEnv } : {}),
            ...(step.why ? { why: step.why } : {}),
          };
        }
      }
      schedule();
      break;
    case 'defense': {
      if (ctx.state.auth.status !== 'signedIn') break;
      ctx.defense ??= new Map();
      const all = ctx.defense;
      const was = all.get(m.projectId);
      // Typed text survives a reply unless it is saved now or the questions were replaced.
      const same = was?.prep?.createdAt === m.prep?.createdAt;
      const drafts = same
        ? Object.fromEntries(Object.entries(was?.drafts ?? {})
          .filter(([id, text]) => m.prep?.answers[Number(id)] !== text))
        : {};
      all.set(m.projectId, { ...was, loading: false, prep: m.prep, busy: m.busy, error: m.error, drafts });
      schedule();
      break;
    }
    case 'guided':
      if (ctx.state.auth.status !== 'signedIn') break;
      if (m.guided) ctx.guided.set(m.projectId, m.guided);
      else ctx.guided.delete(m.projectId);
      schedule();
      break;
  }
});

const lastSeenLatest = new Map<number, number>();

// Live clocks beat every second in place; no re-render.
setInterval(() => {
  if (document.visibilityState === 'visible' && received) tickClocks(app);
}, 1000);

// Keep countdowns and "x minutes ago" labels fresh without hammering the DOM.
setInterval(() => {
  if (document.visibilityState === 'visible' && received && ctx.state.auth.status === 'signedIn') {
    schedule();
  }
}, 30_000);

window.addEventListener('resize', () => schedule());

render();
vscode.postMessage({ type: 'ready', surface, projectId: fixedProjectId ?? undefined } satisfies WebviewMessage);
