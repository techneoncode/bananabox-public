import type { TestStep } from '../shared/deliveryTypes';
import { parseSetup, type SetupOp } from './sandboxSetup';

/** Copilot's drafts, already validated. Drafts only: the user reviews, saves, then runs. */
export interface RecipeSuggestion {
  model: string;
  tokens: number;
  cached: boolean;
  steps: Array<{ task: string; test: string; step: TestStep }>;
  /** Entries the model returned that failed validation or named an unknown test. */
  dropped: number;
  /** Why each dropped entry was refused, counted. */
  reasons: Partial<Record<RejectReason, number>>;
  /** Tests asked about, and how many of them got any answer (a command or a reason). */
  asked: number;
  answered: number;
}

export type RejectReason =
  | 'unknownTest'
  | 'duplicate'
  | 'wrongProgram'
  | 'shellOperator'
  | 'badSetup'
  | 'invalid';

const SHELL = new Set(['&&', '|', '||', ';', '>', '<', '>>', '&']);
const MAX_ARGS = 64;
const MAX_ARG = 512;
const MAX_TEXT = 4096;

/**
 * Index just past the first complete top-level JSON object in `text`, or -1
 * while it is still open. Lets the caller stop the stream as soon as the answer
 * is complete.
 */
export function jsonEnd(text: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && started) inString = true;
    else if (ch === '{') {
      depth++;
      started = true;
    } else if (ch === '}' && started) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * The answer's `key` list (`tests` for recipes). A long answer can stop mid-way
 * when the model hits its output limit. Then every entry that did complete is
 * kept, and the missing tests can be asked again.
 */
export function jsonList(raw: string, key = 'tests'): unknown[] {
  const start = raw.indexOf('{');
  if (start < 0) throw new Error('Copilot did not answer with a JSON object.');
  const end = jsonEnd(raw.slice(start));
  if (end >= 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.slice(start, start + end));
    } catch {
      throw new Error('Copilot did not answer with valid JSON.');
    }
    const list = (parsed as Record<string, unknown> | null)?.[key];
    if (!Array.isArray(list)) {
      throw new Error(`Copilot did not answer with a "${key}" list.`);
    }
    return list;
  }
  const open = raw.indexOf('[', start);
  if (open < 0) throw new Error('Copilot did not answer with a JSON object.');
  const out: unknown[] = [];
  for (let at = raw.indexOf('{', open); at >= 0; at = raw.indexOf('{', at)) {
    const size = jsonEnd(raw.slice(at));
    if (size < 0) break;
    try {
      out.push(JSON.parse(raw.slice(at, at + size)));
    } catch {
      break;
    }
    at += size;
  }
  if (!out.length) throw new Error('Copilot did not answer with valid JSON.');
  return out;
}

const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length <= max && !v.includes('\0');

/**
 * Validates the model's answer. Anything doubtful is dropped, never repaired:
 * argv[0] must be the project's binary, no shell operator may appear, and every
 * entry must name a test that was asked about.
 */
export function parseSuggestion(
  raw: string,
  requested: ReadonlyArray<{ task: string; test: string }>,
  binary: string | null,
): Pick<RecipeSuggestion, 'steps' | 'dropped' | 'reasons' | 'asked' | 'answered'> {
  const list = jsonList(raw);
  const wanted = new Set(requested.map(r => `${r.task}\u0000${r.test}`));
  const seen = new Set<string>();
  const steps: RecipeSuggestion['steps'] = [];
  const reasons: RecipeSuggestion['reasons'] = {};
  const reject = (why: RejectReason) => {
    reasons[why] = (reasons[why] ?? 0) + 1;
  };
  // The model may write the program as `my_sudo` or `./my_sudo`.
  const program = (a: unknown) => typeof a === 'string'
    && (binary
      ? a.replace(/^\.\//, '') === binary
      : /^(\.\/)?[\w.-]+$/.test(a) && !a.startsWith('..'));
  let answered = 0;
  for (const entry of list as Array<Record<string, unknown>>) {
    if (!entry || typeof entry !== 'object') {
      reject('invalid');
      continue;
    }
    // Tests are numbered in the prompt (#1 is requested[0]). A task and name
    // pair is accepted too.
    const byId = Number.isInteger(entry.id)
      ? requested[(entry.id as number) - 1]
      : undefined;
    const task = byId?.task ?? entry.task;
    const name = byId?.test ?? entry.name;
    if (!text(task, 300) || !text(name, 300)) {
      reject(entry.id !== undefined ? 'unknownTest' : 'invalid');
      continue;
    }
    const key = `${task}\u0000${name}`;
    if (!wanted.has(key)) {
      reject('unknownTest');
      continue;
    }
    if (seen.has(key)) {
      reject('duplicate');
      continue;
    }
    const argv = entry.argv;
    if (argv !== null && argv !== undefined
      && (!Array.isArray(argv)
        || !argv.length
        || argv.length > MAX_ARGS
        || !argv.every(a => text(a, MAX_ARG)))) {
      reject('invalid');
      continue;
    }
    if (Array.isArray(argv) && (argv as string[]).some(a => SHELL.has(a))) {
      reject('shellOperator');
      continue;
    }
    if (Array.isArray(argv) && !program(argv[0])) {
      reject('wrongProgram');
      continue;
    }
    const exitOk = entry.expectedExit === null
      || entry.expectedExit === undefined
      || (Number.isInteger(entry.expectedExit)
        && (entry.expectedExit as number) >= 0
        && (entry.expectedExit as number) <= 255);
    const optional = (v: unknown, max: number) =>
      v === null || v === undefined || text(v, max);
    if (!exitOk
      || !optional(entry.stdin, MAX_TEXT)
      || !optional(entry.expectedStdout, MAX_TEXT)
      || !optional(entry.needsEnv, 200)
      || !optional(entry.why, 200)) {
      reject('invalid');
      continue;
    }
    let setup: SetupOp[];
    try {
      setup = parseSetup(entry.setup ?? []);
    } catch {
      reject('badSetup');
      continue;
    }
    seen.add(key);
    answered++;
    // "No idea" is an answer, not a fault: the test just gets no draft.
    if (!Array.isArray(argv) && !entry.needsEnv) continue;
    const command = Array.isArray(argv)
      ? [
        `./${(argv[0] as string).replace(/^\.\//, '')}`,
        ...(argv as string[]).slice(1),
      ]
      : null;
    // Copilot's calls always run in a fresh temporary folder, built from its
    // setup steps.
    const step: TestStep = { command, source: 'copilot', setup };
    if (typeof entry.stdin === 'string') step.stdin = entry.stdin;
    if (typeof entry.expectedExit === 'number') {
      step.expectedExitCode = entry.expectedExit;
    }
    if (typeof entry.expectedStdout === 'string') {
      step.expectedStdout = entry.expectedStdout;
    }
    if (typeof entry.needsEnv === 'string' && entry.needsEnv) {
      step.needsEnv = entry.needsEnv;
    }
    if (typeof entry.why === 'string' && entry.why) step.why = entry.why;
    steps.push({ task, test: name, step });
  }
  const dropped = Object.values(reasons).reduce((n, v) => n + (v ?? 0), 0);
  return { steps, dropped, reasons, asked: requested.length, answered };
}

/**
 * The Copilot models worth offering. Copilot only registers models the user's
 * plan includes. Its utility models (`copilot-utility`,
 * `copilot-dictation-cleanup-*`...) run background features and are not meant
 * to be picked. Auto comes first: on Copilot Free and Student plans it is the
 * only model the chat picker offers.
 */
export function pickableModels<T extends { id: string }>(models: readonly T[]): T[] {
  return models.filter(m => !m.id.startsWith('copilot-'))
    .sort((a, b) => Number(b.id === 'auto') - Number(a.id === 'auto'));
}
