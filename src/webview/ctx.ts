import type { Palette } from '../shared/palette';
import type { HostMessage, PanelTab, StateSnapshot, WebviewMessage } from '../shared/protocol';
import type { Milestone } from '../domain/milestones';
import type { ActivityLimitsVM, ActivitySlotVM, ActivityVM, CalendarVM, DefensePrep, Person, GraderVM, StyleScanVM, SubjectState, ValgrindVM, TestResultDetail } from '../shared/types';
import type { Lang } from './format';
import type { GuidedVM, ReadinessVM, ReproductionJob, ReproductionRunVM, SubjectFunctionsVM } from '../shared/deliveryTypes';
import type { RecipeSuggestion } from '../domain/recipeSuggestion';

export type Tab = 'grader' | 'reproduce' | 'valgrind' | 'history' | 'subject' | 'activities' | 'details' | 'prepare' | 'defense';
/** Tabs the host may request (protocol names). */
export type HostTab = PanelTab;
export const hostTab = (tab: HostTab): Tab => (tab === 'overview' ? 'details' : tab.startsWith('prepare-') ? 'prepare' : tab as Tab);
export type Filter = 'all' | 'ongoing' | 'upcoming' | 'past';

export interface ResultEntry {
  loading: boolean;
  detail: TestResultDetail | null;
  error: string | null;
}

/** Sidebar app: the bottom tabs. */
export type AppTab = 'home' | 'projects' | 'agenda' | 'me';

/** A test command being edited in the Reproduce tab, as typed (validated by the host on save). */
export interface StepDraft {
  command: string;
  stdin: string;
  expectedExit: string;
  expectedStdout: string;
  /** Folder steps as form rows; `null` runs the command in the repository instead of a temporary folder. */
  setup: Array<{ kind: 'mkdir' | 'write' | 'chmod' | 'symlink' | 'touch'; path: string; value: string }> | null;
  /** Where the draft came from (Copilot drafts keep their source when saved). */
  source: 'manual' | 'copilot';
  needsEnv?: string;
  why?: string;
}

export const TABS: readonly Tab[] = ['grader', 'reproduce', 'valgrind', 'history', 'subject', 'activities', 'details', 'prepare', 'defense'];

export interface UiState {
  /** Sidebar app: the bottom tab shown; unset opens Projects. */
  appTab?: AppTab;
  /** Sidebar app: the project whose quick sheet is open over the current screen. */
  sheetProject?: number | null;
  /** Sidebar app: the board column shown on the Projects tab. */
  boardColumn?: 'ongoing' | 'upcoming' | 'past';
  /** A page shown instead of the surface's own content (sidebar overview, Home). */
  page?: 'appearance' | null;
  /** Colours being edited on the appearance page, before and while they are saved. */
  paletteDraft?: Palette;
  search: string;
  filter: Filter;
  /** Sidebar only: user asked for the full list even though a project repo is open. */
  showList: boolean;
  /** Sidebar only: the project pushed from the overview; null follows the repository open in this window. */
  sidebarProject?: number | null;
  tab: Tab | null;
  selectedResult: Record<number, number | null>;
  openTasks: Set<string>;
  traceQuery: string;
  showFullTrace: boolean;
  comparisons: Record<number, { before: number; after: number; filter: string; automatic?: boolean }>;
  functionDrafts?: Record<number, string>;
  activityFilters?: Record<number, 'all' | 'available' | 'mine'>;
  /** Calendar view: shown day (`YYYY-MM-DD`), mode, opened session and pending confirmation. */
  calendar?: { mode: 'day' | 'week'; date: string; open: number | null; confirm: string | null; settings?: boolean;
    prefDraft?: { type: string; day: number | null; time: string } };
  activitySearch?: Record<number, string>;
  commandDrafts?: Record<number, string>;
  valgrindDrafts?: Record<number, string>;
  /** Valgrind check shown, per project, by when it ran; unset follows the latest. */
  valgrindSelected?: Record<number, number>;
  /** Projects whose whole check list is unfolded, by their first check. */
  valgrindAllChecks?: Set<number>;
  /** Pipeline stage whose drawer is open, per project; undefined follows the first failing stage. */
  pipelineFocus?: Record<number, string | null>;
  /** The event the Prepare page checks; unset follows the nearest one. */
  milestone?: Milestone;
  /** Reproduce tab, per project: the run, the focused task and test, and whether Run covers one task or all. */
  reproduce?: Record<number, { resultId?: number; task?: string; test?: string; scope?: 'task' | 'all'; editing?: string;
    /** Recipes (configure) or the last local run's results. */
    view?: 'recipes' | 'results';
    /** The result row unfolded, as `task\u0000test`. */
    open?: string }>;
  /** Unsaved test commands, by `draftKey(resultId, task, test)`. */
  stepDrafts?: Record<string, StepDraft>;
  /** Passed tasks the user unfolded, per result. */
  showPassed?: Set<number>;
  /** Home: timeline window and the project shown in the detail card. */
  homeRange?: '4w' | '8w' | 'all';
  homeSelected?: number | null;
}

export interface Ctx {
  surface: 'sidebar' | 'panel';
  /** Wide Home dashboard panel (no fixed project). */
  home?: boolean;
  fixedProjectId: number | null;
  lang: Lang;
  state: StateSnapshot;
  ui: UiState;
  graders: Map<number, GraderVM>;
  results: Map<number, ResultEntry>;
  subjects: Map<number, SubjectState>;
  activities: Map<number, ActivityVM[]>;
  activityErrors: Map<number, string>;
  activityPending?: Set<number>;
  activityLimits?: Map<number, ActivityLimitsVM>;
  styleScans: Map<number, StyleScanVM>;
  /** Command valgrind runs and its last run, per project. */
  valgrind?: Map<number, { command: string; run: ValgrindVM | null; history: ValgrindVM['history']; saving?: boolean; landedAt?: number;
    /** The Makefile builds with -g (null: no Makefile); `building` while -g is added and `make re` runs. */
    debug?: boolean | null; building?: boolean }>;
  readiness: Map<number, ReadinessVM>;
  functionRules: Map<number, { names: string[]; pending?: boolean; subject?: SubjectFunctionsVM; disabled?: boolean }>;
  reproductions: Map<number, ReproductionRunVM>;
  /** What we believe the grader ran, per project, for the result shown in the Reproduce tab. */
  recipes?: Map<number, { resultId: number; loading: boolean; recipe: ReproductionJob | null; error: string | null }>;
  /** Copilot's last drafts (or its error), per project. */
  suggestions?: Map<number, { resultId: number; loading: boolean; suggestion: RecipeSuggestion | null; error: string | null; nothingLeft?: boolean;
    /** Tasks the request asked about, so "Suggest anyway" asks the same ones. */
    tasks?: string[] }>;
  /** The defense rehearsal per project, with answers typed but not saved yet. */
  defense?: Map<number, { loading: boolean; prep: DefensePrep | null; busy: 'questions' | 'grading' | null; error: string | null;
    drafts: Record<number, string>;
    /** Where "new questions" was asked: the confirmation shows there, in view. */
    confirmNew?: 'lang' | 'actions';
    /** Language chosen for the next questions; defaults to the current questions', then the extension's. */
    lang?: 'en' | 'fr' }>;
  guided: Map<number, GuidedVM>;
  comparisonFiles?: Map<string, { loading: boolean; files: string[] | null }>;
  calendar?: CalendarVM | null;
  /** The range last asked of the host, so a render asks once. */
  calendarRequested?: string;
  calendarSlots: Map<number, { loading: boolean; slots: ActivitySlotVM[]; error?: string }>;
  calendarPeople: Map<number, { loading: boolean; people: Person[]; missing?: Person[] | null; error?: string }>;
  graderCommands?: Map<number, { command: string; error?: string; pending?: boolean }>;
  /** Profile pictures by login (data URI), `null` when the person has none. */
  avatars?: Map<string, string | null>;
  t: (key: string, params?: Record<string, string | number>) => string;
  post: (msg: WebviewMessage) => void;
  rerender: () => void;
  /** Ask the host for a project's grader, activities and local state (deduplicated by main.ts). */
  loadProject?: (projectId: number, peek?: boolean) => void;
  toast: (level: 'info' | 'warn' | 'error', text: string) => void;
}

export type { HostMessage };
