import { compareVersions, parseSemver } from './remotePolicy';

/** One released version of CHANGELOG.md; `body` is the markdown under its heading. */
export interface ChangelogEntry {
  version: string;
  date: string;
  body: string;
}

const HEADING = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/;

function isVersion(value: string): boolean {
  try {
    parseSemver(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the `## [<version>] - <date>` sections of a Keep a Changelog file.
 * Non-semver headings such as `[Unreleased]` are skipped, and so is anything
 * inside a code fence.
 */
export function parseChangelog(markdown: string): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let current: { version: string; date: string; lines: string[] } | undefined;
  let fenced = false;
  const close = () => {
    if (!current) return;
    const { version, date, lines } = current;
    entries.push({ version, date, body: lines.join('\n').trim() });
  };
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && line.startsWith('## ')) {
      close();
      const match = HEADING.exec(line);
      current = match && isVersion(match[1])
        ? { version: match[1], date: match[2] ?? '', lines: [] }
        : undefined;
    } else {
      current?.lines.push(line);
    }
  }
  close();
  return entries;
}

/** The entries newer than `installed` and not newer than `target`, newest first. */
export function selectChangelog(
  entries: ChangelogEntry[],
  installed: string,
  target: string,
): ChangelogEntry[] {
  return entries
    .filter(e => compareVersions(e.version, installed) > 0
      && compareVersions(e.version, target) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}
