// May a pull request finish viewport-full-report.yml without rendering? Only if every file that differs from the
// base is one that no page loads and the measurement does not use: then each page renders as it did before.
import { execFileSync } from 'node:child_process';

// Ledgers, documents and analysis code. Everything else is rendered, also the pages and images in these folders.
// Add a class only if its harmlessness needs no explanation. A full measurement reports a page that requests one
// of these files (serve() in check-viewport-overflow.mjs), so the list cannot become wrong unnoticed.
const NOT_RENDERED = /^(?:data|docs|growth)\/.+\.(?:json|md|mjs|py|sql)$/;
export const notRendered = file => NOT_RENDERED.test(file);

/**
 * The base commit if HEAD, the merge of pull request head `head`, changes nothing rendered; otherwise null.
 * The comparison is with HEAD's own first parent, the base it was merged into. The event names an older one if main
 * moved. A shallow clone hides the parents from `git log`, but the commit object still names them.
 */
export function unchangedBase({ head, repo = process.cwd() }) {
  const git = (...args) => execFileSync('git', args,
    { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const [header] = git('cat-file', 'commit', 'HEAD').split('\n\n', 1);
  const parents = [...header.matchAll(/^parent ([0-9a-f]{40})$/gm)].map(m => m[1]);
  if (parents.length !== 2 || parents[1] !== head) return null;
  const [base] = parents;
  try {
    git('cat-file', '-e', `${base}^{tree}`);
  } catch {
    git('fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', base); // names need no file contents
  }
  // --no-renames lists both sides of a rename.
  const files = git('diff-tree', '-r', '-z', '--name-only', '--no-renames', base, 'HEAD').split('\0').slice(0, -1);
  return files.length > 0 && files.every(notRendered) ? base : null;
}
