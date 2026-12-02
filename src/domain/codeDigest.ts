import { maskC } from './forbiddenFunctions';

/**
 * A compact view of a student's project for Copilot: a map of every source file
 * with its functions, plus the bodies of the functions a defense teacher is
 * most likely to ask about. Both fit a character budget so a request stays a
 * few thousand tokens.
 */

export interface Definition {
  kind: 'fn' | 'table';
  name: string;
  /** `name(params)`, whitespace collapsed; the table's name for a table. */
  sig: string;
  /** 1-based line of the name. */
  line: number;
  start: number;
  end: number;
}

export interface Digest {
  map: string;
  bodies: Array<{ path: string; fn: string; line: number; code: string }>;
  /** Every definition found, to place a question's function on a line. */
  outline: Array<{ path: string; name: string; line: number }>;
}

export const C_FILE = /\.(?:c|h|cc|cpp|cxx|hh|hpp|hxx)$/i;
export const SOURCE_FILE = /\.(?:c|h|cc|cpp|cxx|hh|hpp|hxx|py|hs|rs|js|ts|java|go|asm|s)$/i;
export const MAP_MAX = 3500;
export const BODIES_MAX = 9000;
const BODY_MAX = 2500;
const PARAMS_MAX = 60;
const KEYWORDS = /sort|pars|flag|algo|tree|hash|search|path|load|sprite|texture|event|exec|eval|handle|dispatch|command|cmd/i;
const SIDE = /(?:^|\/)(?:lib|libs|tests?|unit_tests|bonus)\//i;
const CONTROL = new Set([
  'if', 'for', 'while', 'switch', 'return', 'sizeof', 'catch',
]);

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Top-level function definitions and initialized arrays (dispatch tables) of a
 * C or C++ file. Works on the masked text, so braces in comments and strings
 * do not count. `namespace` and `extern "C"` blocks are seen through.
 */
export function outlineC(text: string): Definition[] {
  const masked = maskC(text);
  const out: Definition[] = [];
  // true for a block that is seen through
  const stack: boolean[] = [];
  let open = -1;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '{') {
      const depth = stack.filter(x => !x).length;
      const before = masked.slice(Math.max(0, i - 200), i);
      const through = depth === 0
        && /(?:\bnamespace\b[\w:\s]*|\bextern\s*)$/.test(before);
      if (depth === 0 && !through) open = i;
      stack.push(through);
    } else if (ch === '}') {
      const through = stack.pop();
      if (through === false && stack.every(x => x) && open >= 0) {
        const def = definition(text, masked, open, i + 1);
        if (def) out.push(def);
        open = -1;
      }
    }
  }
  return out;
}

// Bounds the backward search for a definition's head, keeping it linear.
const HEAD_MAX = 2000;

function definition(
  text: string,
  masked: string,
  brace: number,
  end: number,
): Definition | null {
  const from = Math.max(0, brace - HEAD_MAX);
  const head = masked.slice(from, brace);
  const lineOf = (at: number) => masked.slice(0, from + at).split('\n').length;
  // An initialized array or struct: `... NAME[] = {`.
  const table = /([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*=\s*$/.exec(head);
  if (table) {
    return {
      kind: 'table',
      name: table[1],
      sig: table[1],
      line: lineOf(table.index),
      start: declStart(masked, from + table.index),
      end,
    };
  }
  const close = /\)\s*(?:const\s*)?(?:noexcept\s*)?(?:override\s*)?(?:final\s*)?(?::[^;{}]*)?$/.exec(head);
  if (!close) return null;
  let depth = 0;
  let at = close.index;
  for (; at >= 0; at--) {
    if (head[at] === ')') depth++;
    else if (head[at] === '(' && --depth === 0) break;
  }
  if (at < 0) return null;
  const name = /((?:[A-Za-z_]\w*::)*~?[A-Za-z_]\w*|operator\s*\S+)\s*$/
    .exec(head.slice(0, at));
  if (!name || CONTROL.has(name[1])) return null;
  const params = collapse(text.slice(from + at + 1, from + close.index));
  const shown = params.length > PARAMS_MAX
    ? `${params.slice(0, PARAMS_MAX)}…`
    : params;
  return {
    kind: 'fn',
    name: name[1],
    sig: `${name[1]}(${shown})`,
    line: lineOf(name.index),
    start: declStart(masked, from + name.index),
    end,
  };
}

/** Back to the end of the previous statement or block, past blank and preprocessor lines. */
function declStart(masked: string, from: number): number {
  let at = from;
  while (at > 0 && !';{}'.includes(masked[at - 1])) at--;
  for (;;) {
    while (at < from && /\s/.test(masked[at])) at++;
    if (masked[at] !== '#') return at;
    const nl = masked.indexOf('\n', at);
    if (nl < 0 || nl >= from) return at;
    at = nl + 1;
  }
}

/** Comments, blank lines and indentation removed; strings kept. */
export function compactCode(text: string): string {
  return text
    .replace(/(\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
      (m, comment?: string) => (comment ? (comment.includes('\n') ? '\n' : '') : m))
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .join('\n');
}

/** How likely a teacher is to ask about this definition. */
export function definitionScore(
  def: Definition,
  masked: string,
  path: string,
  functions: ReadonlySet<string>,
): number {
  const body = masked.slice(def.start, def.end);
  if (def.kind === 'table') {
    const refs = new Set([...body.matchAll(/[A-Za-z_]\w*/g)].map(m => m[0]).filter(n => functions.has(n)));
    return refs.size >= 2 ? 10 + refs.size : 0;
  }
  if (def.name === 'main') return Infinity;
  const inner = body.slice(body.indexOf('{'));
  const lines = inner.split('\n').filter(l => l.trim()).length;
  const branches = (inner.match(/\b(?:if|for|while|case)\b|\?/g) ?? []).length;
  const short = def.name.replace(/^.*::/, '');
  const recursive = new RegExp(`\\b${short.replace(/[^\w]/g, '\\$&')}\\s*\\(`).test(inner);
  const score = Math.min(lines, 40) / 4 + 3 * branches + (recursive ? 5 : 0)
    + (/\bswitch\b/.test(inner) ? 6 : 0) + (KEYWORDS.test(def.name) ? 4 : 0);
  return SIDE.test(path) ? score * 0.3 : score;
}

const lineCount = (text: string) => text.split('\n').length;

/**
 * The map and the chosen bodies. `avoid` holds `path:function` pairs already
 * asked about: they are never picked again, so new questions look at other
 * code.
 */
export function buildDigest(
  files: ReadonlyArray<{ path: string; text: string }>,
  opts: { mapMax?: number; bodiesMax?: number; avoid?: readonly string[] } = {},
): Digest {
  const mapMax = opts.mapMax ?? MAP_MAX;
  const bodiesMax = opts.bodiesMax ?? BODIES_MAX;
  const avoid = new Set(opts.avoid ?? []);
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const parsed = sorted.map(f => {
    const c = C_FILE.test(f.path);
    return {
      ...f,
      masked: c ? maskC(f.text) : '',
      defs: c ? outlineC(f.text) : [],
    };
  });
  const functions = new Set(parsed.flatMap(
    f => f.defs.filter(d => d.kind === 'fn').map(d => d.name),
  ));
  const outline = parsed.flatMap(
    f => f.defs.map(d => ({ path: f.path, name: d.name, line: d.line })),
  );

  // Full signatures first, then side folders collapsed, then names only.
  const entry = (f: typeof parsed[number], names: boolean) => {
    const fns = f.defs.map(
      d => (d.kind === 'table' ? `[${d.name}]` : names ? d.name : d.sig),
    );
    return `${f.path} (${lineCount(f.text)}l)${fns.length ? `: ${fns.join(' ')}` : ''}`;
  };
  const render = (collapseSide: boolean, names: boolean) => {
    const lines: string[] = [];
    const side = new Map<string, { files: number; fns: number }>();
    for (const f of parsed) {
      const dir = SIDE.exec(f.path);
      if (collapseSide && dir) {
        const key = f.path.slice(0, f.path.lastIndexOf('/') + 1);
        const s = side.get(key) ?? { files: 0, fns: 0 };
        if (!side.has(key)) lines.push(`\u0000${key}`);
        side.set(key, { files: s.files + 1, fns: s.fns + f.defs.length });
      } else lines.push(entry(f, names));
    }
    return lines.map(l => {
      if (!l.startsWith('\u0000')) return l;
      const s = side.get(l.slice(1))!;
      return `${l.slice(1)}: ${s.files} files, ${s.fns} fns`;
    }).join('\n');
  };
  let map = render(false, false);
  if (map.length > mapMax) map = render(true, false);
  if (map.length > mapMax) map = render(true, true);
  if (map.length > mapMax) {
    const cut = map.lastIndexOf('\n', mapMax);
    map = `${map.slice(0, cut > 0 ? cut : mapMax)}\n…`;
  }

  // Best first, one per file on the first pass so questions spread out.
  const ranked = parsed.flatMap(f => f.defs
    .filter(d => !avoid.has(`${f.path}:${d.name}`))
    .map(d => ({
      f,
      d,
      score: definitionScore(d, f.masked, f.path, functions),
    })))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);
  const bodies: Digest['bodies'] = [];
  const taken = new Set<typeof ranked[number]>();
  const seenFiles = new Set<string>();
  let used = 0;
  const take = (x: typeof ranked[number]) => {
    let code = compactCode(x.f.text.slice(x.d.start, x.d.end));
    if (code.length > BODY_MAX) code = `${code.slice(0, BODY_MAX)}…`;
    if (used + code.length > bodiesMax) return;
    used += code.length;
    taken.add(x);
    seenFiles.add(x.f.path);
    bodies.push({ path: x.f.path, fn: x.d.name, line: x.d.line, code });
  };
  for (const x of ranked) if (!seenFiles.has(x.f.path)) take(x);
  for (const x of ranked) if (!taken.has(x)) take(x);
  return { map, bodies, outline };
}
