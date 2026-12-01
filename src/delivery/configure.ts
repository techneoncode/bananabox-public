import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { shellSplit } from '../codingStyle/shell';
import { CONFIG_FILE, loadDeliveryConfig, privateConfigPath, saveDeliveryConfig } from './config';
import type { DeliveryConfig, TestStep } from '../shared/deliveryTypes';
import { tr } from '../util/text';

export type Translate = (
  key: string,
  params?: Record<string, number | string>,
) => string;

const empty = (): DeliveryConfig => ({
  version: 1,
  requiredFiles: [],
  forbiddenFunctions: [],
  recipes: Object.create(null),
});

/** Shell operators a command must not contain: commands run without a shell, so these would be literal arguments. */
export const SHELL_TOKENS = ['&&', '|', '||', ';', '>', '<', '>>'];

const validate = (v: string): string | undefined => {
  if (!v.trim()) return undefined;

  const args = shellSplit(v);
  return args.some((a) => SHELL_TOKENS.includes(a))
    ? tr('Use a command with arguments, without pipes or redirections.')
    : undefined;
};

/** Opens the config to edit by hand: the private copy, or the repository's file when that one is broken. */
async function openConfigFile(path: string) {
  await vscode.window.showTextDocument(
    await vscode.workspace.openTextDocument(vscode.Uri.file(path)),
  );
}

export async function configureChecks(
  root: string,
  t: Translate,
  advanced = false,
): Promise<boolean> {
  if (!vscode.workspace.isTrusted) throw new Error(t('delivery.trust'));

  const own = privateConfigPath(root);
  if (advanced && existsSync(own)) {
    await openConfigFile(own);
    return false;
  }

  let config: DeliveryConfig | null;
  try {
    config = await loadDeliveryConfig(root);
  } catch {
    await openConfigFile(existsSync(own) ? own : join(root, CONFIG_FILE));
    return false;
  }

  if (!config && !advanced) {
    const makefile = ['Makefile', 'makefile', 'GNUmakefile'].find((f) =>
      existsSync(join(root, f)),
    );
    const make = makefile ? await readFile(join(root, makefile), 'utf8') : '';
    const build = await vscode.window.showInputBox({
      title: t('delivery.setupBuild'),
      prompt: t('delivery.commandPrompt'),
      value: makefile
        ? /^re\s*:/m.test(make)
          ? 'make re'
          : 'make'
        : '',
      placeHolder: 'make re',
      validateInput: validate,
    });
    if (build === undefined) return false;

    const tests = await vscode.window.showInputBox({
      title: t('delivery.setupTests'),
      prompt: t('delivery.commandPrompt'),
      value: /^tests_run\s*:/m.test(make) ? 'make tests_run' : '',
      placeHolder: 'make tests_run',
      validateInput: validate,
    });
    if (tests === undefined) return false;

    config = empty();
    if (build.trim()) {
      config.build = { command: shellSplit(build), timeoutSeconds: 60 };
    }
    if (tests.trim()) {
      config.tests = { command: shellSplit(tests), timeoutSeconds: 60 };
    }
    await saveDeliveryConfig(root, config);
    return true;
  }

  // The private copy starts from the repository's file, if any.
  await saveDeliveryConfig(root, config ?? empty());
  await openConfigFile(own);
  return false;
}

/**
 * One test command to save; `legacy`: the task has no per-test detail, so the older task-level
 * recipe this step replaces is removed.
 */
export interface StepUpdate {
  task: string;
  test: string;
  step: TestStep | null;
  legacy: boolean;
}

/**
 * Saves (or, with `null`, forgets) the commands believed to reproduce grader tests, in one write.
 * Validation is the config's own: if any step is invalid, nothing is written.
 */
export async function saveTestSteps(root: string, updates: readonly StepUpdate[], t: Translate): Promise<void> {
  if (!vscode.workspace.isTrusted) throw new Error(t('delivery.trust'));
  if (updates.some(u => u.step?.command?.some((a) => SHELL_TOKENS.includes(a)))) {
    throw new Error(tr('Use a command with arguments, without pipes or redirections.'));
  }
  const config = (await loadDeliveryConfig(root)) ?? empty();
  const all = { ...config.graderTests };
  for (const { task, test, step, legacy } of updates) {
    if (legacy) delete config.recipes[task];
    const tests = { ...all[task] };
    if (step) tests[test] = step;
    else delete tests[test];
    if (Object.keys(tests).length) all[task] = tests;
    else delete all[task];
  }
  config.graderTests = all;
  await saveDeliveryConfig(root, config);
}
