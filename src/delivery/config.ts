import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type {
  DeliveryConfig,
  LocalCommand,
  ReproductionRecipe,
  TestStep,
} from '../shared/deliveryTypes';
import { resolveInside } from '../domain/styleScan';
import { parseSetup } from '../domain/sandboxSetup';
import { tr } from '../util/text';

/** A project's own config, read when present; Bananabox never writes it (no file to ignore in git). */
export const CONFIG_FILE = '.bananabox.json';

// Set at activation to the extension's global storage; the temporary folder only serves tests.
let store = join(tmpdir(), 'bananabox-config');

export function setConfigStore(dir: string): void {
  store = dir;
}

/** Where Bananabox keeps a project's settings and recipes: outside the repository, one file per folder. */
export function privateConfigPath(root: string): string {
  const abs = resolve(root);
  const name = basename(abs).replace(/[^\w.-]/g, '_').slice(0, 60) || 'project';
  return join(store, `${name}-${createHash('sha256').update(abs).digest('hex').slice(0, 12)}.json`);
}

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): v is string[] =>
  Array.isArray(v)
  && v.every((s) => typeof s === 'string' && !s.includes('\0'));

function checkTimeout(v: unknown, label: string): number | undefined {
  if (
    v !== undefined
    && (typeof v !== 'number' || !Number.isFinite(v) || v < 1 || v > 300)
  ) {
    throw new Error(`${label}: timeoutSeconds must be between 1 and 300.`);
  }
  return v as number | undefined;
}

function checkCwd(v: unknown, label: string): string | undefined {
  if (
    v !== undefined
    && (typeof v !== 'string' || (v !== '.' && !resolveInside('/project', v)))
  ) {
    throw new Error(`${label}: cwd must be inside the project.`);
  }
  return v as string | undefined;
}

function command(raw: unknown, label: string): LocalCommand {
  if (
    !object(raw)
    || !strings(raw.command)
    || !raw.command.length
    || !raw.command[0].trim()
  ) {
    throw new Error(`${label}: command must be a non-empty array of arguments.`);
  }
  return {
    command: raw.command,
    timeoutSeconds: checkTimeout(raw.timeoutSeconds, label),
    cwd: checkCwd(raw.cwd, label),
  };
}

export function parseDeliveryConfig(raw: unknown): DeliveryConfig {
  if (!object(raw) || raw.version !== 1) {
    throw new Error(tr('Expected a Bananabox configuration with version: 1.'));
  }

  const files = raw.requiredFiles ?? [];
  if (!strings(files) || files.some((f) => !resolveInside('/project', f))) {
    throw new Error('requiredFiles must contain paths inside the project.');
  }
  const functions = raw.forbiddenFunctions ?? [];
  if (
    !strings(functions)
    || functions.some((f) => !/^[A-Za-z_]\w*$/.test(f))
  ) {
    throw new Error('forbiddenFunctions must contain C function names.');
  }
  if (raw.recipes !== undefined && !object(raw.recipes)) {
    throw new Error('recipes must be an object keyed by grader task name.');
  }

  const recipes: Record<string, ReproductionRecipe> = Object.create(null);
  for (const [name, r] of Object.entries(raw.recipes ?? {})) {
    const c = command(r, name);
    if (!object(r)) throw new Error(tr('Invalid recipe.'));
    if (r.stdin !== undefined && typeof r.stdin !== 'string') {
      throw new Error(`${name}: stdin must be a string.`);
    }
    if (
      r.expectedStdout !== undefined
      && typeof r.expectedStdout !== 'string'
    ) {
      throw new Error(`${name}: expectedStdout must be a string.`);
    }
    if (
      r.expectedExitCode !== undefined
      && (typeof r.expectedExitCode !== 'number'
        || !Number.isSafeInteger(r.expectedExitCode))
    ) {
      throw new Error(`${name}: expectedExitCode must be an integer.`);
    }
    if (r.expectedFromLog !== undefined && typeof r.expectedFromLog !== 'boolean') {
      throw new Error(`${name}: expectedFromLog must be a boolean.`);
    }
    recipes[name] = {
      ...c,
      build: r.build === undefined
        ? undefined
        : command(r.build, `${name}.build`),
      stdin: r.stdin as string | undefined,
      expectedStdout: r.expectedStdout as string | undefined,
      expectedExitCode: r.expectedExitCode as number | undefined,
      expectedFromLog: r.expectedFromLog as boolean | undefined,
    };
  }

  if (raw.graderTests !== undefined && !object(raw.graderTests)) {
    throw new Error('graderTests must be an object keyed by grader task name.');
  }
  let graderTests: DeliveryConfig['graderTests'];
  for (const [task, tests] of Object.entries(raw.graderTests ?? {})) {
    if (!object(tests)) throw new Error(`${task}: graderTests entries must be keyed by test name.`);
    graderTests ??= Object.create(null) as NonNullable<DeliveryConfig['graderTests']>;
    const steps: Record<string, TestStep> = Object.create(null);
    for (const [test, s] of Object.entries(tests)) steps[test] = testStep(s, `${task} / ${test}`);
    graderTests[task] = steps;
  }

  return {
    version: 1,
    build: raw.build === undefined ? undefined : command(raw.build, 'build'),
    tests: raw.tests === undefined ? undefined : command(raw.tests, 'tests'),
    requiredFiles: files,
    forbiddenFunctions: functions,
    recipes,
    ...(graderTests ? { graderTests } : {}),
  };
}

const SOURCES = new Set(['manual', 'trace', 'copilot', 'repository']);
const MAX_TEXT = 64 * 1024;
const shortText = (v: unknown, max = MAX_TEXT) => typeof v === 'string' && v.length <= max;

/** Same command rules as a recipe, except the command may be unknown (`null`). */
export function testStep(raw: unknown, label: string): TestStep {
  if (!object(raw)) throw new Error(`${label}: invalid test step.`);
  const known = raw.command !== null && raw.command !== undefined;
  const c = known ? command(raw, label) : null;
  const cwd = checkCwd(raw.cwd, label);
  const timeout = checkTimeout(raw.timeoutSeconds, label);
  if (raw.stdin !== undefined && !shortText(raw.stdin)) {
    throw new Error(`${label}: stdin must be a string.`);
  }
  if (raw.expectedStdout !== undefined && !shortText(raw.expectedStdout)) {
    throw new Error(`${label}: expectedStdout must be a string.`);
  }
  if (
    raw.expectedExitCode !== undefined
    && (typeof raw.expectedExitCode !== 'number'
      || !Number.isSafeInteger(raw.expectedExitCode))
  ) {
    throw new Error(`${label}: expectedExitCode must be an integer.`);
  }
  if (!SOURCES.has(raw.source as string)) {
    throw new Error(`${label}: source must be manual, trace, copilot or repository.`);
  }
  if (raw.needsEnv !== undefined && !shortText(raw.needsEnv, 200)) {
    throw new Error(`${label}: needsEnv must be a short string.`);
  }
  if (raw.why !== undefined && !shortText(raw.why, 200)) {
    throw new Error(`${label}: why must be a short string.`);
  }
  const step: TestStep = {
    command: c ? c.command : null,
    source: raw.source as TestStep['source'],
  };
  if (cwd !== undefined) step.cwd = cwd;
  if (timeout !== undefined) step.timeoutSeconds = timeout;
  for (const key of ['stdin', 'expectedStdout', 'needsEnv', 'why'] as const) {
    if (raw[key] !== undefined) step[key] = raw[key] as string;
  }
  if (raw.expectedExitCode !== undefined) step.expectedExitCode = raw.expectedExitCode as number;
  if (raw.setup !== undefined) {
    try {
      step.setup = parseSetup(raw.setup);
    } catch (e) {
      throw new Error(`${label}: ${(e as Error).message}`);
    }
    if (c && !/^\.\/[\w.-]+$/.test(c.command[0])) {
      throw new Error(`${label}: with a setup, the command must start with ./<binary>.`);
    }
  }
  return step;
}

async function readConfig(path: string): Promise<DeliveryConfig | null> {
  try {
    return parseDeliveryConfig(JSON.parse(await readFile(path, 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * The project's config: Bananabox's private copy once it saved one (it starts from the repository's
 * `.bananabox.json`, so nothing is lost), else the repository's file, else `null`.
 */
export async function loadDeliveryConfig(
  root: string,
): Promise<DeliveryConfig | null> {
  return (await readConfig(privateConfigPath(root))) ?? readConfig(join(root, CONFIG_FILE));
}

/** Saves to the private copy only: the repository is never written. */
export async function saveDeliveryConfig(
  root: string,
  config: DeliveryConfig,
): Promise<void> {
  const checked = parseDeliveryConfig(config);
  const path = privateConfigPath(root);
  await mkdir(store, { recursive: true });
  await writeFile(path, `${JSON.stringify(checked, null, 2)}\n`);
}
