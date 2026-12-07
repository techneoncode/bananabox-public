import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative } from 'node:path';
import * as vscode from 'vscode';
import { fresh } from '../api/requestGuard';
import type { ProjectRules } from '../codingStyle/api';
import { saveTestSteps, type StepUpdate } from '../delivery/configure';
import { privateConfigPath, testStep } from '../delivery/config';
import {
  planReproduction,
  undetailedTestNames,
} from '../delivery/reproducePlan';
import { buildRecipePrompt } from '../domain/recipePrompt';
import { buildReviewPrompt, parseReview } from '../domain/recipeReview';
import { recipeExport, recipeImport } from '../domain/reproduction';
import type { RecipeSuggestion } from '../domain/recipeSuggestion';
import { extractPdfText } from '../services/pdfText';
import { discoverPlan } from '../delivery/discovery';
import {
  changes,
  deliveryGitState,
  diffText,
  safeProjectPath,
  snapshot,
} from '../delivery/git';
import { effectiveFunctions } from '../domain/functionRules';
import { parseRemote } from '../domain/git';
import { gitBytes, validCommit } from '../git/commitData';
import { remoteChangedFiles } from '../git/github';
import { gitPush } from '../git/repoDetector';
import type { DeliveryStep } from '../shared/deliveryTypes';
import { milestoneChecks, type Milestone } from '../domain/milestones';
import { createT } from '../shared/i18n';
import type { ProjectVM } from '../shared/types';
import * as prompts from '../ui/prompts';
import { config } from '../util/config';
import type { Controller, Surface } from '../controller';

export function clearDelivery(c: Controller): void {
  c.readiness.clear();
  c.reproduction.clear();
  c.guided.clear();
  c.subjectFunctions.clear();
  c.localWatchers.forEach((w) => w.dispose());
  c.localWatchers.clear();
  c.deliveryRoots.clear();
}

export function pushDelivery(c: Controller, id: number, only?: Surface): void {
  c.post(
    {
      type: 'graderCommand',
      projectId: id,
      command: c.graderCommand.get(c.functionScope(), id),
    },
    only,
  );
  c.post(
    {
      type: 'functionRules',
      projectId: id,
      names: c.customFunctions(id),
      subject: c.subjectFunctions.get(c.functionScope(), id),
      disabled: c.functionRules.disabled(c.functionScope(), id),
    },
    only,
  );
  c.post(
    {
      type: 'readiness',
      projectId: id,
      readiness: c.readiness.get(id) ?? null,
    },
    only,
  );
  c.post(
    {
      type: 'reproduction',
      projectId: id,
      reproduction: c.reproduction.get(id) ?? null,
    },
    only,
  );
  c.post(
    { type: 'guided', projectId: id, guided: c.guided.get(id) ?? null },
    only,
  );
}

export function invalidateDelivery(c: Controller, uri: vscode.Uri): void {
  for (const id of c.localWatchers.keys()) {
    const root = c.deliveryRoots.get(id);
    if (
      root &&
      (uri.fsPath === root ||
        uri.fsPath.startsWith(`${root}/`) ||
        uri.fsPath.startsWith(`${root}\\`))
    ) {
      c.readiness.invalidate(id);
    }
  }
}

export function functionScope(c: Controller) {
  return `${config.apiBaseUrl()}|${c.auth.snapshot.login ?? ''}`;
}

export function customFunctions(c: Controller, id: number) {
  return c.functionRules.get(c.functionScope(), id);
}

/**
 * The subject's requirements for the project whose local copy holds `file`
 * (allowed functions, Makefile rules), for the coding style lens. Reading the
 * subject starts here when it never was.
 */
export function projectRules(
  c: Controller,
  file: string,
): ProjectRules | undefined {
  if (!c.auth.isSignedIn) return undefined;

  let best: { id: number; root: string } | undefined;
  for (const id of c.projects.localProjectIds()) {
    const root = c.projects.localPath(id);
    if (!root) continue;
    const rel = relative(root, file);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    if (!best || root.length > best.root.length) best = { id, root };
  }

  const project = best && c.projects.get(best.id);
  if (!best || !project) return undefined;

  const scope = c.functionScope();
  const subject = c.subjectFunctions.get(scope, best.id);
  if (
    subject.status !== 'reading'
    && (!subject.makefile || !subject.forbidden)
  ) {
    void c.subjectFunctions.ensure(scope, project).catch(() => undefined);
  }
  const allowedFunctions = (subject.names.length || subject.forbidden?.length)
    && !c.functionRules.disabled(scope, best.id)
    ? effectiveFunctions(subject, customFunctions(c, best.id))
    : undefined;
  return {
    root: best.root,
    allowedFunctions,
    makefile: subject.makefile,
    source: subject.doc,
  };
}

export async function watchLocal(c: Controller, project: ProjectVM) {
  if (c.localWatchers.has(project.id)) return;

  const session = c.auth.accessToken;
  const root = await c.localRoot(project);
  if (
    !root ||
    session !== c.auth.accessToken ||
    c.localWatchers.has(project.id)
  ) {
    return;
  }

  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(root, '**/*'),
  );
  c.deliveryRoots.set(project.id, root);
  const changed = async (uri: vscode.Uri) => {
    if (
      uri.fsPath.includes('/.git/') ||
      uri.fsPath.includes('\\.git\\')
    ) {
      return;
    }
    if (
      c.readiness.get(project.id)?.generatedOutputs?.includes(
        relative(root, uri.fsPath).split('\\').join('/'),
      )
    ) {
      return;
    }
    if (c.readiness.get(project.id)?.status === 'running') return;

    try {
      await gitBytes(root, ['check-ignore', '--', uri.fsPath]);
      return;
    } catch {}
    if (c.readiness.get(project.id)?.status !== 'running') {
      c.readiness.invalidate(project.id);
    }
  };
  // Bananabox's copy of the config lives outside the repository, so hand
  // edits to it must refresh the checks too.
  const own = privateConfigPath(root);
  const configWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(dirname(own), basename(own)),
  );
  const configChanged = () => {
    if (c.readiness.get(project.id)?.status !== 'running') {
      c.readiness.invalidate(project.id);
    }
  };
  const subscriptions = [
    watcher,
    watcher.onDidChange(changed),
    watcher.onDidCreate(changed),
    watcher.onDidDelete(changed),
    configWatcher,
    configWatcher.onDidChange(configChanged),
    configWatcher.onDidCreate(configChanged),
    configWatcher.onDidDelete(configChanged),
  ];
  c.localWatchers.set(project.id, {
    dispose: () => subscriptions.forEach((s) => s.dispose()),
  });
}

export async function checkReadiness(c: Controller, projectId?: number) {
  const project = projectId === undefined
    ? c.projects.current
    : c.projects.get(projectId);
  if (!project) return null;

  const root = await c.localRoot(project);
  if (!root) {
    c.toast('warn', createT(config.language())('style.noLocalCopy'));
    return null;
  }
  await c.watchLocal(project);
  if (!(await vscode.workspace.saveAll(false))) return null;

  const latest = c.grader.get(project.id)?.history?.at(-1);
  const report = latest
    ? await c.grader.detail(project.id, latest.id).catch(() => undefined)
    : undefined;
  const scope = c.functionScope();
  const custom = c.customFunctions(project.id);
  const allowed = c.functionRules.disabled(scope, project.id)
    ? null
    : c.subjectFunctions.ensure(scope, project).then(
      (s) => effectiveFunctions(s, custom),
      () => custom,
    );
  return c.readiness.check(
    project.id,
    root,
    undefined,
    report,
    allowed,
    c.graderCommand.get(scope, project.id),
  );
}

export async function loadComparisonFiles(
  c: Controller,
  surface: Surface,
  id: number,
  before: number,
  after: number,
) {
  const history = c.grader.get(id)?.history;
  const a = history?.find((r) => r.id === before);
  const b = history?.find((r) => r.id === after);
  if (!a || !b) return;

  const session = c.auth.accessToken;
  let files: string[] | null = null;
  const project = c.projects.get(id);
  const root = project && (await c.localRoot(project));
  if (validCommit(a.commit) && validCommit(b.commit)) {
    if (root) {
      try {
        const diff = await gitBytes(root, [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--name-only',
          '-z',
          a.commit,
          b.commit,
          '--',
        ]);
        files = diff.toString().split('\0').filter(Boolean);
      } catch {}
    }
    if (files === null && project?.repoLink) {
      files = await remoteChangedFiles(project.repoLink, a.commit, b.commit)
        .catch(() => null);
    }
  }
  if (session === c.auth.accessToken && c.auth.isSignedIn) {
    c.post(
      { type: 'comparisonFiles', projectId: id, before, after, files },
      surface,
    );
  }
}

/** Replays the chosen grader tasks locally, building once first. */
export async function reproduce(
  c: Controller,
  projectId: number,
  resultId: number,
  tasks: string[],
  drafts: unknown[] = [],
) {
  if (
    !Array.isArray(tasks) ||
    !tasks.length ||
    !tasks.every((x) => typeof x === 'string') ||
    !Number.isSafeInteger(resultId) ||
    !c.grader.get(projectId)?.history.some((r) => r.id === resultId)
  ) {
    return;
  }
  const session = c.auth.accessToken;
  const detail = await c.grader.detail(projectId, resultId);
  if (!tasks.some((name) => detail.tasks.some((t) => t.name === name))) return;

  const project = c.projects.get(projectId);
  const root = project && (await c.localRoot(project));
  const t = createT(config.language());
  if (!root) {
    c.toast('warn', t('style.noLocalCopy'));
    return;
  }

  const plan = await discoverPlan(
    root,
    detail,
    c.graderCommand.get(c.functionScope(), projectId),
  );
  const job = await planReproduction(root, detail, tasks, plan);
  // Run what the tab shows: an unsaved draft replaces its test's saved step,
  // once validated like a save.
  const invalid: string[] = [];
  for (const draft of drafts as Array<{
    task?: unknown;
    test?: unknown;
    step?: unknown;
  }>) {
    const test = job.tasks
      .find((x) => x.task === draft?.task)
      ?.tests.find((x) => x.name === draft?.test);
    if (!test) continue;
    try {
      test.step = testStep(draft.step, `${draft.task} / ${draft.test}`);
    } catch (e) {
      invalid.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (invalid.length) {
    c.toast(
      'error',
      t('reproduce.saveErrors', { n: invalid.length, first: invalid[0] }),
    );
  }
  if (
    !c.auth.isSignedIn ||
    session !== c.auth.accessToken ||
    !(await vscode.workspace.saveAll(false))
  ) {
    return;
  }
  await c.reproduction.run(projectId, root, job);
}

/**
 * Saves commands for grader tests from the Reproduce tab, one or every draft
 * at once. A `null` step forgets the saved one. Steps that fail validation are
 * reported, and the others are still saved.
 */
export async function saveReproductionSteps(
  c: Controller,
  projectId: number,
  resultId: number,
  items: unknown,
): Promise<number> {
  const t = createT(config.language());
  const project = c.projects.get(projectId);
  const root = project && (await c.localRoot(project));
  if (!root || !Array.isArray(items) || items.length > 500) return 0;
  if (!c.grader.get(projectId)?.history.some((r) => r.id === resultId)) {
    return 0;
  }
  const detail = await c.grader.detail(projectId, resultId);
  const updates: StepUpdate[] = [];
  const errors: string[] = [];
  for (const item of items as Array<{
    task?: unknown;
    test?: unknown;
    step?: unknown;
  }>) {
    const { task, test } = item ?? {};
    if (typeof task !== 'string' || typeof test !== 'string') continue;
    const graded = detail.tasks.find((x) => x.name === task);
    if (!graded) continue;
    const legacy = !graded.tests?.length;
    const names = legacy
      ? [...undetailedTestNames(graded), graded.name]
      : graded.tests!.map((x) => x.name);
    if (!names.includes(test)) continue;
    try {
      updates.push({
        task,
        test,
        legacy,
        step: item.step === null
          ? null
          : testStep(item.step, `${task} / ${test}`),
      });
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  try {
    if (updates.length) await saveTestSteps(root, updates, t);
    if (errors.length) {
      c.toast(
        'error',
        t('reproduce.saveErrors', { n: errors.length, first: errors[0] }),
      );
    } else if (updates.length > 1) {
      c.toast('info', t('reproduce.savedAll', { n: updates.length }));
    }
  } catch (e) {
    c.toast('error', e instanceof Error ? e.message : String(e));
  }
  await pushRecipe(c, projectId, resultId);
  return updates.length;
}

/**
 * Saves the commands of a JSON file someone exported, for the tests of this
 * grader run that have the same task and test name. Each command goes through
 * the same validation as one typed in the tab.
 */
export async function importRecipes(
  c: Controller,
  projectId: number,
  resultId: number,
) {
  if (!c.grader.get(projectId)?.history.some((r) => r.id === resultId)) return;

  const t = createT(config.language());
  const [file] = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { JSON: ['json'] },
    openLabel: t('reproduce.importOpen'),
  }) ?? [];
  if (!file) return;

  let items: ReturnType<typeof recipeImport>;
  try {
    const bytes = await vscode.workspace.fs.readFile(file);
    items = bytes.length > 5_000_000
      ? null
      : recipeImport(JSON.parse(Buffer.from(bytes).toString('utf8')));
  } catch {
    items = null;
  }
  if (!items) {
    c.toast('error', t('reproduce.importInvalid'));
    return;
  }

  if (!items.length) {
    c.toast('warn', t('reproduce.importNone'));
    return;
  }

  const safe = await reviewImported(c, items, t);
  if (!safe?.length) return;
  if (!(await saveReproductionSteps(c, projectId, resultId, safe))) {
    c.toast('warn', t('reproduce.importNone'));
  }
}

/**
 * The commands of an imported file come from someone else and run here, so
 * Copilot reads them first, in one request, and the ones it flags are dropped.
 * Without Copilot the user decides. Null: nothing may be imported.
 */
async function reviewImported<T extends { test: string; step: unknown }>(
  c: Controller,
  items: T[],
  t: ReturnType<typeof createT>,
): Promise<T[] | null> {
  if (!c.copilot.ready()) {
    const anyway = t('reproduce.importAnyway');
    const answer = await vscode.window.showWarningMessage(
      t('reproduce.importNoCopilot'),
      { modal: true },
      anyway,
    );
    return answer === anyway ? items : null;
  }

  try {
    const answer = await c.copilot.ask([buildReviewPrompt(items)], {
      confirm: (model, tokens) =>
        t('reproduce.importReviewConfirm', { model, tokens, n: items.length }),
      detail: t('reproduce.importReviewDetail'),
      justification: t('reproduce.importReviewJustification'),
      parse: (text) => parseReview(text, items.length),
    });
    if (!answer) return null;

    const flagged = answer.value;
    if (flagged.size) {
      const [i, why] = flagged.entries().next().value!;
      c.toast(
        'warn',
        t('reproduce.importFlagged', {
          n: flagged.size,
          first: `${items[i].test}: ${why}`,
        }),
      );
    }
    return items.filter((_, i) => !flagged.has(i));
  } catch (e) {
    c.toast('error', e instanceof Error ? e.message : String(e));
    return null;
  }
}

/**
 * Sends the Reproduce tab what we believe the grader ran for a result: the
 * build, then per task the test steps with the grader's own verdicts. Nothing
 * runs here.
 */
export async function pushRecipe(
  c: Controller,
  projectId: number,
  resultId: number,
  only?: Surface,
) {
  if (
    !Number.isSafeInteger(resultId) ||
    !c.grader.get(projectId)?.history.some((r) => r.id === resultId)
  ) {
    return;
  }
  const project = c.projects.get(projectId);
  try {
    const detail = await c.grader.detail(projectId, resultId);
    const root = project && (await c.localRoot(project));
    if (!root) {
      c.post(
        {
          type: 'recipe',
          projectId,
          resultId,
          recipe: null,
          error: createT(config.language())('style.noLocalCopy'),
        },
        only,
      );
      return;
    }
    const plan = await discoverPlan(
      root,
      detail,
      c.graderCommand.get(c.functionScope(), projectId),
    );
    const job = await planReproduction(
      root,
      detail,
      detail.tasks.map((x) => x.name),
      plan,
    );
    c.post({ type: 'recipe', projectId, resultId, recipe: job, error: null }, only);
  } catch (e) {
    c.post(
      {
        type: 'recipe',
        projectId,
        resultId,
        recipe: null,
        error: e instanceof Error ? e.message : String(e),
      },
      only,
    );
  }
}

/** Opens every recipe of a grader run, with the grader's verdicts and the last local run, as one JSON document. */
export async function exportRecipes(
  c: Controller,
  projectId: number,
  resultId: number,
) {
  if (
    !Number.isSafeInteger(resultId) ||
    !c.grader.get(projectId)?.history.some((r) => r.id === resultId)
  ) {
    return;
  }
  const project = c.projects.get(projectId);
  const root = project && (await c.localRoot(project));
  if (!root) {
    c.toast('warn', createT(config.language())('style.noLocalCopy'));
    return;
  }
  try {
    const detail = await c.grader.detail(projectId, resultId);
    const plan = await discoverPlan(
      root,
      detail,
      c.graderCommand.get(c.functionScope(), projectId),
    );
    const job = await planReproduction(
      root,
      detail,
      detail.tasks.map((x) => x.name),
      plan,
    );
    const doc = await vscode.workspace.openTextDocument({
      language: 'json',
      content: JSON.stringify(
        recipeExport(project.name, detail, job, c.reproduction.get(projectId)),
        null,
        2,
      ),
    });
    await vscode.window.showTextDocument(doc, { preview: false });
  } catch (e) {
    c.toast('error', e instanceof Error ? e.message : String(e));
  }
}

export async function compareCommits(
  c: Controller,
  id: number,
  before: number,
  after: number,
) {
  const history = c.grader.get(id)?.history;
  const a = history?.find((r) => r.id === before);
  const b = history?.find((r) => r.id === after);
  if (
    !a?.commit ||
    !b?.commit ||
    !validCommit(a.commit) ||
    !validCommit(b.commit)
  ) {
    return;
  }

  const p = c.projects.get(id);
  const root = p && (await c.localRoot(p));
  if (root) {
    try {
      await c.showChanges(root, a.commit, b.commit);
      return;
    } catch {}
  }

  const remote = p?.repoLink ? parseRemote(p.repoLink) : null;
  if (remote?.host === 'github.com') {
    await vscode.env.openExternal(
      vscode.Uri.parse(
        `https://github.com/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}/compare/${a.commit}...${b.commit}`,
      ),
    );
  } else {
    c.toast('warn', createT(config.language())('compare.noDiff'));
  }
}

export async function showChanges(
  c: Controller,
  root: string,
  before?: string,
  after?: string,
  generated: string[] = [],
) {
  let text = await diffText(root, before, after);
  if (!before) {
    const listing = await gitBytes(root, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
    ]);
    const untracked = listing.toString().split('\0').filter(Boolean);
    for (const file of untracked) {
      if (generated.includes(file)) continue;
      const data = await readFile(await safeProjectPath(root, file));
      const body = data.includes(0)
        ? '[binary]'
        : data
          .toString('utf8')
          .slice(0, 100_000)
          .split('\n')
          .map((l) => `+${l}`)
          .join('\n');
      text += `\n+++ ${file}\n${body}\n`;
    }
  }
  const doc = await vscode.workspace.openTextDocument({
    language: 'diff',
    content: text || createT(config.language())('delivery.noChanges'),
  });
  await vscode.window.showTextDocument(doc, { preview: true });
}

export async function guidedDelivery(
  c: Controller,
  projectId?: number,
  milestone: Milestone = 'delivery',
) {
  const project = projectId === undefined
    ? c.projects.current
    : c.projects.get(projectId);
  if (!project) return;

  const t = createT(config.language());
  const session = c.auth.accessToken;
  if (!vscode.workspace.isTrusted) {
    c.toast('warn', t('delivery.trust'));
    return;
  }
  const root = await c.localRoot(project);
  if (!root) {
    c.toast('warn', t('style.noLocalCopy'));
    return;
  }

  let verified: string | undefined;
  let generated: string[] = [];
  const valid = () =>
    c.auth.isSignedIn &&
    session === c.auth.accessToken &&
    c.guided.get(project.id)?.status !== 'paused';
  await c.guided.start(project.id, {
    valid,
    execute: async (step: DeliveryStep) => {
      if (!valid()) return false;
      if (step === 'save') return vscode.workspace.saveAll(false);

      if (step === 'check') {
        const vm = await c.checkReadiness(project.id);
        if (!vm || vm.status !== 'done' || vm.stale) return false;

        const failures = milestoneChecks(milestone, vm.checks, vm, {
          c: vm.c ?? true,
          disabled: config.disabledChecks()[milestone],
        }, t).filter((ch) => ch.status === 'fail' && ch.id !== 'git');
        const style = c.style.get(project.id);
        if (failures.some((ch) => ch.id === 'style') && style) {
          const decision = await prompts.styleGate({
            name: project.name,
            ...style,
          });
          if (decision !== 'ignore') {
            if (decision === 'fix') await c.revealFirstIssue(root, style);
            return false;
          }
        }
        if (failures.some((ch) => ch.id !== 'style')) {
          c.toast('warn', t('delivery.fixFirst'));
          return false;
        }

        generated = vm.generatedOutputs ?? [];
        verified = (await snapshot(root, generated)).fingerprint;
        return valid();
      }

      if (
        verified !== (await snapshot(root, generated)).fingerprint ||
        vscode.workspace.textDocuments.some(
          (d) => d.isDirty && d.uri.fsPath.startsWith(`${root}/`),
        )
      ) {
        c.readiness.invalidate(project.id);
        c.toast('warn', t('delivery.changed'));
        return false;
      }

      if (step === 'review') {
        const files = await changes(root, generated);
        if (!files.length) return true;

        const review = t('delivery.viewChanges');
        const next = t('delivery.continue');
        let choice = await vscode.window.showInformationMessage(
          t('delivery.reviewTitle'),
          review,
          next,
        );
        while (choice === review) {
          await c.showChanges(root, undefined, undefined, generated);
          choice = await vscode.window.showInformationMessage(
            t('delivery.reviewTitle'),
            next,
          );
        }
        return choice === next;
      }

      if (step === 'commit') {
        const files = await changes(root, generated);
        if (!files.length) return true;

        const selected = await vscode.window.showQuickPick(
          files.map((file) => ({ label: file, picked: true })),
          {
            canPickMany: true,
            title: t('delivery.pickFiles'),
            placeHolder: t('delivery.pickFilesHint'),
          },
        );
        if (!selected?.length) return false;

        const message = await vscode.window.showInputBox({
          title: t('delivery.commitMessage'),
          prompt: t('delivery.commitPrompt', { n: selected.length }),
          value: t('delivery.defaultCommit', { name: project.name }),
          validateInput: (v) =>
            v.trim() ? undefined : t('delivery.messageRequired'),
        });
        if (message === undefined) return false;
        if (!valid()) return false;
        if (verified !== (await snapshot(root, generated)).fingerprint) {
          c.readiness.invalidate(project.id);
          return false;
        }

        await gitBytes(root, [
          '--literal-pathspecs',
          'add',
          '--',
          ...selected.map((f) => f.label),
        ]);
        await gitBytes(root, [
          '--literal-pathspecs',
          'commit',
          '--only',
          '-m',
          message,
          '--',
          ...selected.map((f) => f.label),
        ]);

        const git = await deliveryGitState(root, generated);
        if (git?.dirty) {
          c.toast('warn', t('delivery.remainingChanges'));
          return false;
        }
        return true;
      }

      if (step === 'push') {
        const git = await deliveryGitState(root, generated);
        if (!git || git.dirty) {
          c.toast('warn', t('delivery.remainingChanges'));
          return false;
        }
        if (git.hasUpstream && git.ahead === 0) return true;

        const push = t('delivery.push');
        let remote: string | undefined;
        if (!git.hasUpstream) {
          const names = (await gitBytes(root, ['remote']))
            .toString()
            .trim()
            .split('\n')
            .filter(Boolean);
          remote = await vscode.window.showQuickPick(names, {
            title: t('delivery.pickRemote'),
          });
          if (!remote || !git.branch) return false;
        }
        if (
          await vscode.window.showInformationMessage(
            t('delivery.pushTitle'),
            {
              modal: true,
              detail: `${project.name} · ${git.branch ?? ''}${remote ? ` → ${remote}` : ''}`,
            },
            push,
          ) !== push ||
          !valid()
        ) {
          return false;
        }

        if (remote) {
          await gitBytes(root, [
            'push',
            '--set-upstream',
            '--',
            remote,
            git.branch!,
          ]);
        } else {
          await gitPush(root);
        }
        return true;
      }

      const state = await deliveryGitState(root, generated);
      if (!state?.hasUpstream || state.dirty || state.ahead) return false;
      if (milestone !== 'delivery') return true;

      await fresh(() => c.grader.load(project));
      const grader = c.grader.get(project.id);
      if (
        !grader?.canRun ||
        grader.running ||
        (grader.quota?.remaining ?? 0) <= 0
      ) {
        c.toast('warn', t('delivery.graderUnavailable'));
        return false;
      }

      const run = t('grader.run');
      const unknown =
        c.readiness
          .get(project.id)
          ?.checks.filter((ch) => ch.status === 'unknown') ?? [];
      const detail = [
        t('run.tokens', {
          left: grader.quota!.remaining,
          total: grader.quota!.total,
        }),
        unknown.length
          ? t('delivery.finalUnchecked', {
            checks: unknown
              .map((ch) => t(`delivery.check.${ch.id}`))
              .join(', '),
          })
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const choice = await vscode.window.showWarningMessage(
        t('delivery.finalTitle'),
        { modal: true, detail },
        run,
      );
      if (
        choice !== run ||
        !valid() ||
        verified !== (await snapshot(root, generated)).fingerprint
      ) {
        return false;
      }
      return c.runGrader(project.id, {
        root,
        fingerprint: verified!,
        generated,
      });
    },
  });

  await c.refreshCommitStates();
}

const subjectTexts = new Map<string, string>();

/** Subject text for the Copilot prompt, cached per subject document (a few at most). */
export async function subjectText(
  c: Controller,
  project: ProjectVM,
): Promise<string> {
  const doc = await c.subject.functionsDocument(project);
  if (!doc) return '';
  const key = `${project.id}:${doc.name}`;
  const known = subjectTexts.get(key);
  if (known !== undefined) return known;
  const text = await extractPdfText(doc.bytes);
  subjectTexts.set(key, text);
  if (subjectTexts.size > 4) {
    subjectTexts.delete(subjectTexts.keys().next().value!);
  }
  return text;
}

/**
 * Asks the user's Copilot to draft commands for the chosen tasks' tests that
 * have no saved command (`all` also includes those that have one, to compare
 * with another model). The drafts go back to the Reproduce tab only: nothing
 * is saved or run here.
 */
export async function suggestRecipe(
  c: Controller,
  projectId: number,
  resultId: number,
  tasks: string[],
  skip: string[] = [],
  fix: Array<{ task: string; test: string }> = [],
  all = false,
) {
  if (
    !Array.isArray(tasks) ||
    !tasks.every((x) => typeof x === 'string') ||
    !Number.isSafeInteger(resultId) ||
    !c.grader.get(projectId)?.history.some((r) => r.id === resultId)
  ) {
    return;
  }
  const t = createT(config.language());
  const reply = (
    suggestion: RecipeSuggestion | null,
    error: string | null,
    nothingLeft = false,
  ) =>
    c.post({
      type: 'recipeSuggestion',
      projectId,
      resultId,
      suggestion,
      error,
      ...(nothingLeft ? { nothingLeft } : {}),
    });
  try {
    const project = c.projects.get(projectId);
    const root = project && (await c.localRoot(project));
    if (!project || !root) return reply(null, t('style.noLocalCopy'));
    const detail = await c.grader.detail(projectId, resultId);
    const plan = await discoverPlan(
      root,
      detail,
      c.graderCommand.get(c.functionScope(), projectId),
    );
    const wanted = new Set(tasks);
    const skipped = new Set(skip);
    // When fixing: the saved recipes of these tests, with what they gave in
    // the last local run.
    const fixing = new Set(fix.map((x) => `${x.task}\u0000${x.test}`));
    const run = c.reproduction.get(projectId);
    const ranHere = run?.resultId === resultId ? run : undefined;
    // Old trace-format tasks count as one test named after the task. A step
    // guessed from the repository is asked again like a missing one: such
    // guesses rarely match the grader.
    const job = await planReproduction(
      root,
      detail,
      detail.tasks.map((x) => x.name),
      plan,
    );
    const tests = job.tasks
      .filter((task) => fixing.size || wanted.has(task.task))
      .flatMap((task) => task.tests
        .filter((tc) => fixing.size
          ? fixing.has(`${task.task}\u0000${tc.name}`)
          : (all || !tc.step?.command || tc.step.source === 'repository')
            && !skipped.has(`${task.task}\u0000${tc.name}`))
        .map((tc) => {
          const graded = detail.tasks.find((x) => x.name === task.task);
          const gradedTest = graded?.tests?.find((x) => x.name === tc.name);
          const passed = gradedTest
            ? gradedTest.passed
            : graded?.status === 'passed';
          const step = tc.step;
          const local = ranHere?.tasks
            .find((x) => x.task === task.task)
            ?.tests.find((x) => x.name === tc.name);
          return {
            task: task.task,
            name: tc.name,
            passed,
            ...(!gradedTest && graded?.achievement
              ? { about: graded.achievement }
              : {}),
            comment: gradedTest?.comment ?? (passed
              ? ''
              : tc.oracle.message || graded?.trace.slice(-300) || ''),
            ...(fixing.size && step && local
              && !['pending', 'running', 'needsCommand', 'needsEnv', 'cancelled']
                .includes(local.status)
              ? {
                previous: {
                  step,
                  exit: local.exitCode,
                  stdout: local.stdout,
                  stderr: local.stderr,
                  timedOut: local.timedOut,
                },
              }
              : {}),
          };
        }));
    if (!tests.length) return reply(null, t('copilot.nothing'), !all);

    const make = plan.makefiles.find((m) => m.directory === '.')
      ?? plan.makefiles[0];
    const binary = make?.name
      ?? c.subjectFunctions.get(c.functionScope(), projectId).makefile?.binary
      ?? null;
    const prompt = buildRecipePrompt({
      binary,
      targets: make?.targets ?? [],
      tests,
      subject: await subjectText(c, project).catch(() => ''),
    });
    const suggestion = await c.copilot.suggest(
      prompt,
      tests.map((x) => ({ task: x.task, test: x.name })),
      binary,
    );
    if (suggestion) reply(suggestion, null);
  } catch (e) {
    reply(null, e instanceof Error ? e.message : String(e));
  }
}
