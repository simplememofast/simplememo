import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

function source(file) {
  if (path.isAbsolute(file) || path.normalize(file).split(path.sep)[0] === '..') {
    throw new Error('Fixture path outside the repository: ' + file);
  }
  return path.join(root, file);
}

/** The CLI and its static relative imports. Supply data files and dynamic imports separately. */
export function withLocalImports(entry) {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = fs.readFileSync(source(file), 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(?:[^;'"`]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      visit(path.posix.join(path.posix.dirname(file), m[1]));
    }
  };
  visit(entry);
  return [...seen];
}

export function copyInto(dir, files) {
  for (const file of files) {
    const from = source(file);
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(from, target);
  }
}
