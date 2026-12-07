import type { DisabledChecks, Milestone } from '../domain/milestones';
import type {
  ActivityLimitsVM,
  ActivitySlotVM,
  ActivityVM,
  CalendarPrefs,
  CalendarVM,
  DefensePrep,
  Person,
  AuthVM,
  GraderVM,
  ProjectVM,
  StyleScanVM,
  ValgrindVM,
  SubjectState,
  TestResultDetail,
} from './types';
import type {
  GuidedVM,
  ReadinessVM,
  ReproductionJob,
  ReproductionRunVM,
  SubjectFunctionsVM,
} from './deliveryTypes';
import type { RecipeSuggestion } from '../domain/recipeSuggestion';
import type { RemoteStatus } from '../domain/remotePolicy';
import type { ApiActivitySnapshot } from '../domain/apiActivity';
import type { GuardSnapshot } from '../api/requestGuard';
import type { Palette } from './palette';

/**
 * Project panel tabs the host can open directly ('overview' is the details
 * tab).
 */
export type PanelTab =
  | 'overview'
  | 'grader'
  | 'reproduce'
  | 'valgrind'
  | 'history'
  | 'subject'
  | 'activities'
  | 'defense'
  | 'prepare-followup'
  | 'prepare-midterm'
  | 'prepare-delivery';

export interface StateSnapshot {
  apiActivity?: ApiActivitySnapshot;
  availability?: RemoteStatus;
  commitStates?: Record<
    number,
    {
      head: string;
      dirty: boolean;
      ahead?: number;
      hasUpstream?: boolean;
      dirtyCount?: number;
    } | null
  >;
  auth: AuthVM;
  /** The terms must be accepted before any sign-in. */
  termsAccepted: boolean;
  /** Installed browsers for the sign-in window, sent only while signed out. */
  browsers?: {
    id: 'chrome' | 'edge' | 'brave' | 'chromium' | 'firefox' | 'other';
    name: string;
    path: string;
    selected: boolean;
  }[];
  projects: ProjectVM[] | null;
  loading: boolean;
  error: string | null;
  /** Project that matches the folder currently opened in VS Code. */
  currentProjectId: number | null;
  lastUpdated: number | null;
  lang: 'en' | 'fr';
  /** Non-fatal problems (e.g. one status filter failed to load). */
  partialErrors: string[];
  /**
   * Requests to MyEpitech running or waiting, and whether they are paused after
   * a rate-limit answer.
   */
  network?: GuardSnapshot;
  /** Projects with a known local folder ("Open" reopens it). */
  localProjects?: number[];
  /** Colours chosen by the student; missing keys follow the theme. */
  palette?: Palette;
  /** Setting: buttons wear the Banana accent instead of the theme's. */
  bananaTheme?: boolean;
  /** Setting bananabox.timeFormat; missing follows the language. */
  timeFormat?: '12h' | '24h';
  /** "Suggest with Copilot" in the Reproduce tab: VS Code with Copilot installed only. */
  copilot?: {
    available: boolean;
    model: string | null;
    /** Installed, whatever the Reproduce setting: the Defense page. */
    ready?: boolean;
  };
  /** The defense countdown is on (setting bananabox.defenseReminders, off by default). */
  defenseReminders?: boolean;
  /** Every kick-off counts as required (setting bananabox.requireKickoffs, off by default). */
  requireKickoffs?: boolean;
  /** Checks turned off on the Prepare page, per event (setting). */
  disabledChecks?: DisabledChecks;
}

export type HostMessage =
  | {
      type: 'comparisonFiles';
      projectId: number;
      before: number;
      after: number;
      files: string[] | null;
    }
  | {
      type: 'graderCommand';
      projectId: number;
      command: string;
      error?: string;
    }
  | { type: 'selectTab'; tab: PanelTab }
  | { type: 'state'; state: StateSnapshot }
  | { type: 'grader'; projectId: number; grader: GraderVM }
  | {
      type: 'result';
      projectId: number;
      resultId: number;
      detail: TestResultDetail | null;
      error: string | null;
    }
  | { type: 'subject'; projectId: number; subject: SubjectState }
  | {
      type: 'activities';
      projectId: number;
      activities: ActivityVM[];
      error?: string;
      pending?: boolean;
      limits?: ActivityLimitsVM;
    }
  | { type: 'styleScan'; projectId: number; scan: StyleScanVM | null }
  | {
      type: 'valgrind';
      projectId: number;
      command: string;
      run: ValgrindVM | null;
      history: ValgrindVM['history'];
      debug?: boolean | null;
      building?: boolean;
    }
  | { type: 'readiness'; projectId: number; readiness: ReadinessVM | null }
  | { type: 'calendar'; calendar: CalendarVM }
  | {
      type: 'calendarSlots';
      eventId: number;
      slots: ActivitySlotVM[];
      error?: string;
    }
  | {
      type: 'calendarPeople';
      eventId: number;
      people: Person[];
      missing: Person[] | null;
      error?: string;
    }
  | {
      type: 'functionRules';
      projectId: number;
      names: string[];
      subject?: SubjectFunctionsVM;
      disabled?: boolean;
    }
  | {
      /** The defense rehearsal; answer keys of ungraded questions are left out. */
      type: 'defense';
      projectId: number;
      prep: DefensePrep | null;
      busy: 'questions' | 'grading' | null;
      error: string | null;
    }
  | {
      type: 'reproduction';
      projectId: number;
      reproduction: ReproductionRunVM | null;
    }
  | {
      /** What we believe the grader ran for a result (Reproduce tab). */
      type: 'recipe';
      projectId: number;
      resultId: number;
      recipe: ReproductionJob | null;
      error: string | null;
    }
  | {
      /** Copilot's draft commands; never saved or run until the user does. */
      type: 'recipeSuggestion';
      projectId: number;
      resultId: number;
      suggestion: RecipeSuggestion | null;
      /** Every test asked about already has a command: the tab offers to ask anyway. */
      nothingLeft?: boolean;
      error: string | null;
    }
  | { type: 'guided'; projectId: number; guided: GuidedVM | null }
  | { type: 'avatars'; avatars: Record<string, string | null> }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; text: string };

export type WebviewMessage =
  | {
      type: 'loadComparisonFiles';
      projectId: number;
      before: number;
      after: number;
    }
  | { type: 'refreshRemoteCommit'; projectId: number }
  | { type: 'setGraderCommand'; projectId: number; command: string }
  | { type: 'ready'; surface: 'sidebar' | 'panel'; projectId?: number }
  | { type: 'openHome' }
  | { type: 'loadAvatars'; logins: string[] }
  | { type: 'signIn' }
  | { type: 'signInMicrosoft' }
  | { type: 'signInPaste' }
  | { type: 'signInToken'; token: string }
  | { type: 'selectBrowser'; path: string }
  | { type: 'submitRedirect'; url: string }
  | { type: 'cancelSignIn' }
  | { type: 'acceptTerms' }
  | { type: 'signOut' }
  | { type: 'refresh' }
  | { type: 'appeal' }
  | { type: 'uninstall' }
  | { type: 'fetchVersion' }
  | { type: 'reloadVSCode' }
  | { type: 'postponeUpdate' }
  | { type: 'refreshVSCode' }
  | { type: 'openProject'; projectId: number; tab?: PanelTab }
  | { type: 'openCurrentProject' }
  | { type: 'loadProject'; projectId: number; peek?: boolean }
  | { type: 'focusProject'; projectId: number | null }
  | { type: 'setPalette'; palette: Palette }
  | { type: 'openLensColors' }
  | { type: 'setBananaTheme'; value: boolean }
  | { type: 'setDefenseReminders'; value: boolean }
  | { type: 'setRequireKickoffs'; value: boolean }
  | { type: 'loadActivities'; projectId: number }
  | { type: 'testDefensePopup'; projectId: number }
  | {
      type: 'switchActivitySlot';
      projectId: number;
      activityId: number;
      fromSlotId: number;
      slotId: number;
    }
  | {
      type: 'changeActivitySlot';
      projectId: number;
      activityId: number;
      slotId: number;
      cancel: boolean;
    }
  | { type: 'runGrader'; projectId: number }
  | { type: 'runValgrind'; projectId: number }
  | { type: 'cancelValgrind'; projectId: number }
  | { type: 'addDebugFlag'; projectId: number }
  | { type: 'setValgrindCommand'; projectId: number; command: string }
  | { type: 'checkReadiness'; projectId: number }
  | { type: 'setFunctionRules'; projectId: number; names: string[] }
  | { type: 'setFunctionCheck'; projectId: number; enabled: boolean }
  | { type: 'loadCalendar'; from: string; to: string; force?: boolean }
  | { type: 'calendarSlots'; eventId: number }
  | { type: 'calendarPeople'; eventId: number }
  | { type: 'calendarRegister'; eventId: number; slotId?: number }
  | { type: 'calendarUnregister'; eventId: number }
  | { type: 'setCalendarPrefs'; prefs: CalendarPrefs }
  | { type: 'readSubjectFunctions'; projectId: number }
  | { type: 'cancelLocal'; projectId: number }
  | { type: 'configureChecks'; projectId: number; advanced?: boolean }
  | { type: 'guidedDelivery'; projectId: number; milestone?: Milestone }
  | {
      type: 'setPrepareCheck';
      milestone: Milestone;
      check: string;
      enabled: boolean;
    }
  | { type: 'reviewChanges'; projectId: number }
  | {
      type: 'compareCommits';
      projectId: number;
      before: number;
      after: number;
    }
  | {
      type: 'reproduce';
      projectId: number;
      resultId: number;
      tasks: string[];
      /** Unsaved drafts shown in the tab: run instead of the saved steps, validated by the host. */
      drafts?: Array<{ task: string; test: string; step: unknown }>;
    }
  | { type: 'loadRecipe'; projectId: number; resultId: number }
  /** Opens every recipe of the run, the grader's verdicts and the last local result as one JSON document. */
  | { type: 'exportRecipes'; projectId: number; resultId: number }
  /** Asks for a JSON file made by an export and saves its commands for the tests of this run. */
  | { type: 'importRecipes'; projectId: number; resultId: number }
  | {
      type: 'saveRecipeStep';
      projectId: number;
      resultId: number;
      task: string;
      test: string;
      /** A `TestStep`, validated by the host; `null` forgets the saved step. */
      step: unknown;
    }
  | {
      /** Several test commands at once ("Save all drafts"); each is validated by the host. */
      type: 'saveRecipeSteps';
      projectId: number;
      resultId: number;
      steps: Array<{ task: string; test: string; step: unknown }>;
    }
  | {
      type: 'suggestRecipe';
      projectId: number;
      resultId: number;
      tasks: string[];
      /** Tests that already hold an unsaved draft, as `task\u0000test`: not asked again. */
      skip?: string[];
      /** Ask Copilot to correct these tests' saved recipes, given their last local result. */
      fix?: Array<{ task: string; test: string }>;
      /** Ask about tests that already have a saved command too ("Suggest anyway"). */
      all?: boolean;
    }
  | { type: 'pickCopilotModel' }
  | { type: 'loadDefense'; projectId: number }
  | { type: 'prepareDefense'; projectId: number; lang: 'en' | 'fr' }
  | { type: 'saveDefenseAnswer'; projectId: number; id: number; answer: string }
  /** `answers`: typed but not saved yet, saved before grading. */
  | {
      type: 'checkDefense';
      projectId: number;
      answers?: Array<{ id: number; answer: string }>;
    }
  | { type: 'scanStyle'; projectId: number }
  | {
      type: 'openFile';
      projectId: number;
      file: string;
      line: number;
      column: number;
      task?: string;
    }
  | { type: 'loadResult'; projectId: number; resultId: number }
  | { type: 'cloneProject'; projectId: number }
  | { type: 'openFolder'; projectId: number }
  | { type: 'locateRepo'; projectId: number }
  | { type: 'loadSubject'; projectId: number; docId?: string }
  | { type: 'pickSubject'; projectId: number }
  | {
      type: 'openSubject';
      projectId: number;
      target: 'editor' | 'browser' | 'desktop' | 'binaries';
    }
  | { type: 'openExternal'; url: string }
  | {
      type: 'openSettings';
      query:
        | 'bananabox'
        | 'bananabox.language'
        | 'bananabox.timeFormat'
        | 'bananabox.browserPath';
    }
  | { type: 'openCommit'; projectId: number; commit: string }
  | { type: 'copy'; text: string; what?: string };
