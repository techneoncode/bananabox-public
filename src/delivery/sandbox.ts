import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SetupOp } from '../domain/sandboxSetup';

const exists = (path: string) => lstat(path).catch(() => null);

/**
 * Walks `path` from the sandbox root, creating missing folders, and refuses any existing
 * symlink on the way: nothing a setup step does may reach outside the sandbox.
 */
async function folders(root: string, parts: string[]): Promise<string> {
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const stat = await exists(current);
    if (stat?.isSymbolicLink()) {
      throw new Error(`setup: ${part} is a symlink, steps do not follow links.`);
    }
    if (stat && !stat.isDirectory()) {
      throw new Error(`setup: ${part} is not a folder.`);
    }
    if (!stat) await mkdir(current);
  }
  return current;
}

/** The step's own path, its folders made; it must not already be a symlink. */
async function place(root: string, path: string): Promise<string> {
  const parts = path.split('/');
  const full = join(await folders(root, parts.slice(0, -1)), parts[parts.length - 1]);
  if ((await exists(full))?.isSymbolicLink()) {
    throw new Error(`setup: ${path} is a symlink, steps do not follow links.`);
  }
  return full;
}

/** Applies validated setup steps inside `root`, in order. */
export async function applySetup(root: string, ops: readonly SetupOp[]): Promise<void> {
  for (const op of ops) {
    if ('mkdir' in op) {
      await folders(root, op.mkdir.split('/'));
    } else if ('write' in op) {
      await writeFile(await place(root, op.write), op.text ?? '');
    } else if ('chmod' in op) {
      const full = await place(root, op.chmod);
      if (!(await exists(full))) {
        throw new Error(`setup: ${op.chmod} does not exist.`);
      }
      await chmod(full, parseInt(op.mode, 8));
    } else if ('symlink' in op) {
      const full = await place(root, op.symlink);
      if (await exists(full)) {
        throw new Error(`setup: ${op.symlink} already exists.`);
      }
      await symlink(op.target, full);
    } else {
      const full = await place(root, op.touch);
      if (!(await exists(full))) await writeFile(full, '');
      const when = new Date(op.mtime);
      await utimes(full, when, when);
    }
  }
}

/** Gives back the permissions a test removed, without following links, then deletes the folder. */
export async function removeSandbox(dir: string): Promise<void> {
  const walk = async (path: string): Promise<void> => {
    const stat = await exists(path);
    if (!stat || stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      await chmod(path, 0o700).catch(() => undefined);
      const entries = await readdir(path).catch(() => [] as string[]);
      for (const entry of entries) await walk(join(path, entry));
    } else {
      await chmod(path, 0o600).catch(() => undefined);
    }
  };
  await walk(dir);
  await rm(dir, { recursive: true, force: true });
}

/** Runs `fn` in a fresh temporary folder prepared by `ops`; the folder is always removed. */
export async function withSandbox<T>(ops: readonly SetupOp[], fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bananabox-test-')));
  try {
    await applySetup(dir, ops);
    return await fn(dir);
  } finally {
    await removeSandbox(dir);
  }
}
