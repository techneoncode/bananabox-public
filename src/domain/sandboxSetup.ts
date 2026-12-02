/**
 * What a test needs on disk before its call, as data. Bananabox applies it
 * inside a fresh temporary folder, never through a shell. Paths are relative
 * to that folder and cannot leave it.
 */
export type SetupOp =
  | { mkdir: string }
  | { write: string; text?: string }
  | { chmod: string; mode: string }
  | { symlink: string; target: string }
  | { touch: string; mtime: string };

export const SETUP_MAX_OPS = 60;
export const SETUP_MAX_BYTES = 256 * 1024;
const PATH_MAX = 200;

/** A path inside the sandbox: relative, no `..`, no NUL, no leading `/` or `~`. */
export function sandboxPath(v: unknown): v is string {
  return typeof v === 'string'
    && v.length > 0
    && v.length <= PATH_MAX
    && !v.includes('\0')
    && !v.startsWith('/')
    && !v.startsWith('~')
    && !/^[a-zA-Z]:/.test(v)
    && !v.includes('\\')
    && v.split('/').every(part => part !== '..' && part !== '');
}

/**
 * Validates setup steps from `.bananabox.json` or Copilot. Throws with the first
 * problem. A symlink may point anywhere (a broken link is a fair test); later
 * steps never follow it, and that is checked again on disk when applied.
 */
export function parseSetup(raw: unknown): SetupOp[] {
  if (!Array.isArray(raw)) throw new Error('setup must be a list of steps.');
  if (raw.length > SETUP_MAX_OPS) {
    throw new Error(`setup has more than ${SETUP_MAX_OPS} steps.`);
  }
  let bytes = 0;
  return raw.map((op: Record<string, unknown>, i) => {
    const where = `setup step ${i + 1}`;
    if (!op || typeof op !== 'object' || Array.isArray(op)) {
      throw new Error(`${where}: not an object.`);
    }
    const keys = Object.keys(op);
    const only = (...allowed: string[]) => {
      if (keys.some(k => !allowed.includes(k))) {
        throw new Error(`${where}: unexpected field.`);
      }
    };
    if ('mkdir' in op) {
      only('mkdir');
      if (!sandboxPath(op.mkdir)) throw new Error(`${where}: invalid path.`);
      return { mkdir: op.mkdir };
    }
    if ('write' in op) {
      only('write', 'text');
      if (!sandboxPath(op.write)) throw new Error(`${where}: invalid path.`);
      if (op.text !== undefined && op.text !== null && typeof op.text !== 'string') {
        throw new Error(`${where}: text must be a string.`);
      }
      const text = typeof op.text === 'string' ? op.text : '';
      bytes += new TextEncoder().encode(text).length;
      if (text.includes('\0') || bytes > SETUP_MAX_BYTES) {
        throw new Error(`${where}: too much text.`);
      }
      return text ? { write: op.write, text } : { write: op.write };
    }
    if ('chmod' in op) {
      only('chmod', 'mode');
      if (!sandboxPath(op.chmod)) throw new Error(`${where}: invalid path.`);
      // setuid, setgid and sticky bits are allowed: tests check how -l shows
      // them. The sandbox is a 0700 mkdtemp folder of the user's own files, and
      // removeSandbox clears every mode before deleting.
      if (typeof op.mode !== 'string' || !/^0?[0-7]{3,4}$/.test(op.mode)) {
        throw new Error(`${where}: mode must be octal like "644" or "4755".`);
      }
      return {
        chmod: op.chmod,
        mode: op.mode.replace(/^0(?=[0-7]{3,4}$)/, ''),
      };
    }
    if ('symlink' in op) {
      only('symlink', 'target');
      if (!sandboxPath(op.symlink)) throw new Error(`${where}: invalid path.`);
      if (typeof op.target !== 'string'
        || !op.target
        || op.target.length > PATH_MAX
        || op.target.includes('\0')) {
        throw new Error(`${where}: invalid target.`);
      }
      return { symlink: op.symlink, target: op.target };
    }
    if ('touch' in op) {
      only('touch', 'mtime');
      if (!sandboxPath(op.touch)) throw new Error(`${where}: invalid path.`);
      if (typeof op.mtime !== 'string'
        || !Number.isFinite(Date.parse(op.mtime))) {
        throw new Error(`${where}: mtime must be a date.`);
      }
      return { touch: op.touch, mtime: op.mtime };
    }
    throw new Error(`${where}: unknown step.`);
  });
}

/** One line per step, for the Reproduce tab. */
export function describeSetup(op: SetupOp): string {
  if ('mkdir' in op) return `mkdir ${op.mkdir}`;
  if ('write' in op) {
    return op.text
      ? `write ${op.write} (${op.text.length} chars)`
      : `touch ${op.write}`;
  }
  if ('chmod' in op) return `chmod ${op.mode} ${op.chmod}`;
  if ('symlink' in op) return `ln -s ${op.target} ${op.symlink}`;
  return `touch -d ${op.mtime} ${op.touch}`;
}
