import type { TestOracle } from '../domain/graderComment';
import type { SetupOp } from '../domain/sandboxSetup';

export interface LocalCommand {
  command: string[];
  timeoutSeconds?: number;
  cwd?: string;
}

export interface ReproductionRecipe extends LocalCommand {
  expectedFromLog?: boolean;
  stdin?: string;
  expectedStdout?: string;
  expectedExitCode?: number;
  build?: LocalCommand;
}

/** What we believe the grader ran for one of its tests. `command: null` means "not known yet". */
export interface TestStep {
  command: string[] | null;
  cwd?: string;
  stdin?: string;
  expectedExitCode?: number;
  expectedStdout?: string;
  timeoutSeconds?: number;
  /**
   * Where the command came from: typed by the user, read in a grader trace, drafted by Copilot,
   * or guessed from the repository (a test target or script; old trace-format tasks only).
   */
  source: 'manual' | 'trace' | 'copilot' | 'repository';
  /**
   * Files and folders the test needs, made in a fresh temporary folder before the call. When set
   * (even empty), the call runs in that folder with `./<binary>` taken from the repository, and
   * the folder is deleted after.
   */
  setup?: SetupOp[];
  /** The test needs setup that cannot be made locally (other users, sudoers, root...). */
  needsEnv?: string;
  why?: string;
}

/** One grader test to replay: the command we believe the grader ran, and what the grader reported. */
export interface JobTest {
  name: string;
  step: TestStep | null;
  oracle: TestOracle;
  /** The expected stdout came from a grader log: compare up to the first difference only. */
  expectedFromLog?: boolean;
}

export interface ReproductionJob {
  resultId: number;
  /** Build commands, run once before any test. */
  builds: LocalCommand[];
  /** The build was not seen in a grader log. */
  buildAssumed: boolean;
  /** `legacy`: a category without per-test detail: numbered tests, or one step for the whole category. */
  tasks: Array<{ task: string; legacy?: boolean; tests: JobTest[] }>;
}

export interface DeliveryConfig {
  version: 1;
  build?: LocalCommand;
  tests?: LocalCommand;
  requiredFiles: string[];
  forbiddenFunctions: string[];
  recipes: Record<string, ReproductionRecipe>;
  /** Per grader task, per grader test: the command believed to reproduce it. */
  graderTests?: Record<string, Record<string, TestStep>>;
}

export type CheckStatus = 'pass' | 'fail' | 'unknown' | 'running';

export interface DeliveryCheck {
  id:
    | 'build'
    | 'tests'
    | 'files'
    | 'functions'
    | 'valgrind'
    | 'binary'
    | 'style'
    | 'git'
    | 'deadline'
    | 'grader';
  status: CheckStatus;
  detail: string;
  output?: string;
  /** Valgrind: bytes the project leaked, set when the program ran to its end. */
  leakBytes?: number;
  files?: Array<{
    file: string;
    line: number;
    column: number;
    message: string;
  }>;
}

export interface ReadinessVM {
  projectId: number;
  status: 'idle' | 'running' | 'done' | 'cancelled' | 'error';
  configured: boolean;
  stale: boolean;
  checkedAt: number | null;
  checks: DeliveryCheck[];
  error: string | null;
  commit: string | null;
  detected?: boolean;
  commands?: string[];
  taskCount?: number;
  generatedOutputs?: string[];
  inheritedForbiddenFunctions?: string[];
  /** Functions called that neither the project nor the allowed list names, once each. */
  disallowed?: string[];
  /** How many allowed names were held when checked (custom and subject). */
  allowedCount?: number;
  commandSource?: 'manual' | 'grader' | 'repository';
  /** The project holds C sources (style, functions and binary checks apply). */
  c?: boolean;
  unreproducedCommands?: string[];
}

/** One grader test replayed locally. */
export interface TestRunVM {
  name: string;
  /**
   * `mismatch`: the grader passed this test but the recipe's expectation
   * fails, so the recipe is wrong, not the code.
   */
  status:
    | 'pending'
    | 'running'
    | 'passed'
    | 'failed'
    | 'mismatch'
    | 'ran'
    | 'error'
    | 'cancelled'
    | 'needsCommand'
    | 'needsEnv';
  command: string | null;
  source: TestStep['source'] | null;
  needsEnv?: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  expectedExitCode: number | null;
  expectedStdout: string | null;
  /** Compare the expected output from the first difference only (expected text came from a grader log). */
  expectedFromLog?: boolean;
  reproduced: boolean | null;
  passes: boolean | null;
  error: string | null;
  /** The output was longer than what the tab shows: only its start is in `stdout` / `stderr`. */
  outputCut?: boolean;
}

export interface ReproductionRunVM {
  projectId: number;
  resultId: number;
  status: 'running' | 'done' | 'cancelled' | 'error';
  build: {
    command: string;
    status: 'pending' | 'running' | 'ok' | 'failed' | 'cancelled';
    /** Not seen in a grader log: the repository's own build was used. */
    assumed: boolean;
    stdout: string;
    stderr: string;
    durationMs: number;
  } | null;
  tasks: Array<{ task: string; tests: TestRunVM[] }>;
  error: string | null;
}

export type DeliveryStep =
  | 'save'
  | 'check'
  | 'review'
  | 'commit'
  | 'push'
  | 'grader';

export interface GuidedVM {
  projectId: number;
  status: 'running' | 'paused' | 'done';
  step: DeliveryStep;
  completed: DeliveryStep[];
  message: string | null;
}

/**
 * The allowed functions read from the project's subject ("Authorized functions"
 * section).
 */
export interface SubjectFunctionsVM {
  status: 'idle' | 'reading' | 'found' | 'none' | 'error';
  names: string[];
  /** What the subject forbids (`*fork*`, `sfShape_getLocalBounds`); absent when read before 1.8.0. */
  forbidden?: string[];
  /** The PDF the list was read from. */
  doc?: string;
  at?: number;
  error?: string;
  /** What the same subject asks of the Makefile (rules, binary name). */
  makefile?: { rules: string[]; binary?: string };
}
