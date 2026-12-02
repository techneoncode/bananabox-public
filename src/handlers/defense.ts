import { readFile, stat } from 'node:fs/promises';
import { BODIES_MAX, buildDigest, SOURCE_FILE } from '../domain/codeDigest';
import {
  ANSWER_MAX,
  buildGradePrompt,
  buildQuestionPrompt,
  parseGrades,
  parseQuestions,
  pendingAnswers,
  visiblePrep,
} from '../domain/defensePrompt';
import { subjectExcerpt } from '../domain/recipePrompt';
import { projectFiles, safeProjectPath } from '../delivery/git';
import { createT } from '../shared/i18n';
import type { DefensePrep } from '../shared/types';
import { config } from '../util/config';
import type { Controller } from '../controller';
import { subjectText } from './delivery';

/**
 * Defense rehearsal: Copilot drafts the questions a teacher may ask about the
 * student's code, then grades the answers against the keys it wrote. Kept per
 * project.
 */

const KEY = (projectId: number) => `bananabox.defense.v1:${projectId}`;
const FILE_MAX = 200_000;
const FILES_MAX = 400;
const SUBJECT_MAX = 1500;
const STORED_ANSWER_MAX = 4000;

type Busy = 'questions' | 'grading';
const busy = new Map<number, Busy>();

const stored = (c: Controller, projectId: number) =>
  c.context.globalState.get<DefensePrep>(KEY(projectId)) ?? null;
const store = (c: Controller, projectId: number, prep: DefensePrep) =>
  c.context.globalState.update(KEY(projectId), prep);

function reply(
  c: Controller,
  projectId: number,
  error: string | null = null,
): void {
  const prep = stored(c, projectId);
  c.post({
    type: 'defense',
    projectId,
    prep: prep && visiblePrep(prep),
    busy: busy.get(projectId) ?? null,
    error,
  });
}

export function loadDefense(c: Controller, projectId: number): void {
  reply(c, projectId);
}

/** Stores answers to known questions; returns the updated rehearsal. */
async function saveAnswers(
  c: Controller,
  projectId: number,
  answers: ReadonlyArray<{ id: number; answer: string }>,
): Promise<DefensePrep | null> {
  const prep = stored(c, projectId);
  if (!prep) return null;
  const known = answers.filter((a) =>
    prep.questions.some((q) => q.id === a.id),
  );
  if (!known.length) return prep;
  const next = {
    ...prep,
    answers: {
      ...prep.answers,
      ...Object.fromEntries(
        known.map((a) => [a.id, a.answer.slice(0, STORED_ANSWER_MAX)]),
      ),
    },
  };
  await store(c, projectId, next);
  return next;
}

export async function saveDefenseAnswer(
  c: Controller,
  projectId: number,
  id: number,
  answer: string,
): Promise<void> {
  await saveAnswers(c, projectId, [{ id, answer }]);
  reply(c, projectId);
}

/** The project's source files from the local clone; big and binary ones are skipped. */
async function sources(
  root: string,
): Promise<Array<{ path: string; text: string }>> {
  const out: Array<{ path: string; text: string }> = [];
  const files = (await projectFiles(root))
    .filter((f) => SOURCE_FILE.test(f))
    .slice(0, FILES_MAX);
  for (const path of files) {
    try {
      const full = await safeProjectPath(root, path);
      if ((await stat(full)).size > FILE_MAX) continue;
      const data = await readFile(full);
      if (!data.includes(0)) out.push({ path, text: data.toString('utf8') });
    } catch {
      // A file removed or a link outside the project since listing: left out.
    }
  }
  return out;
}

async function run(
  c: Controller,
  projectId: number,
  kind: Busy,
  work: () => Promise<void>,
): Promise<void> {
  if (busy.has(projectId)) return;
  busy.set(projectId, kind);
  reply(c, projectId);
  let error: string | null = null;
  try {
    await work();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  } finally {
    busy.delete(projectId);
  }
  reply(c, projectId, error);
}

/**
 * New questions. Functions asked about last time are left out, so the new set
 * looks elsewhere.
 */
export function prepareDefense(
  c: Controller,
  projectId: number,
  lang: 'en' | 'fr',
): Promise<void> {
  return run(c, projectId, 'questions', async () => {
    const t = createT(config.language());
    const project = c.projects.get(projectId);
    const root = project && (await c.localRoot(project));
    if (!project || !root) throw new Error(t('style.noLocalCopy'));
    const files = await sources(root);
    if (!files.length) throw new Error(t('defense.prep.noSources'));
    const previous = stored(c, projectId);
    const avoid = (previous?.questions ?? []).flatMap((q) =>
      q.file && q.fn ? [`${q.file}:${q.fn}`] : [],
    );
    const binary =
      c.subjectFunctions.get(c.functionScope(), projectId).makefile?.binary
      ?? null;
    const subject = subjectExcerpt(
      await subjectText(c, project).catch(() => ''),
      [],
      binary,
      SUBJECT_MAX,
    );
    // A smaller second candidate in case the model's input window is short.
    const digests = [BODIES_MAX, BODIES_MAX / 2].map((bodiesMax) =>
      buildDigest(files, { bodiesMax, avoid }),
    );
    const answer = await c.copilot.ask(
      digests.map((digest) => buildQuestionPrompt({ lang, digest, subject })),
      {
        confirm: (model, tokens) =>
          t('defense.prep.confirm', { model, tokens }),
        detail: t('defense.prep.confirmDetail'),
        justification: t('defense.prep.justification'),
        parse: (text) => parseQuestions(text, digests[0].outline),
      },
    );
    if (!answer) return;
    await store(c, projectId, {
      questions: answer.value,
      answers: {},
      grades: {},
      model: answer.model,
      createdAt: Date.now(),
      lang,
    });
  });
}

/**
 * Grades the answers that changed since their last grade, judging from the
 * question, its key and the answer only.
 */
export function checkDefense(
  c: Controller,
  projectId: number,
  typed: ReadonlyArray<{ id: number; answer: string }> = [],
): Promise<void> {
  return run(c, projectId, 'grading', async () => {
    const t = createT(config.language());
    const prep = await saveAnswers(c, projectId, typed);
    const pending = prep ? pendingAnswers(prep) : [];
    if (!prep || !pending.length) return;
    const items = pending.map((q) => ({
      id: q.id,
      question: q.text,
      key: q.key ?? '',
      answer: prep.answers[q.id].trim().slice(0, ANSWER_MAX),
    }));
    // Corrections are written in the language of the questions.
    const answer = await c.copilot.ask(
      [buildGradePrompt({ lang: prep.lang ?? config.language(), items })],
      {
        confirm: (model, tokens) =>
          t('defense.prep.gradeConfirm', { model, tokens, n: items.length }),
        detail: t('defense.prep.gradeConfirmDetail'),
        justification: t('defense.prep.justification'),
        parse: (text) => parseGrades(text, new Set(items.map((i) => i.id))),
      },
    );
    if (!answer) return;
    // Re-read: the student may have typed while Copilot was grading.
    const now = stored(c, projectId) ?? prep;
    const grades = { ...now.grades };
    for (const item of items) {
      const g = answer.value.get(item.id);
      if (g) grades[item.id] = { ...g, answer: prep.answers[item.id].trim() };
    }
    await store(c, projectId, { ...now, grades });
  });
}
