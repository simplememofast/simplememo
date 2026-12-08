/** Accept only actual, current, route-scoped derived resources as a safety net. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const sha = text => createHash('sha256').update(text).digest('hex');
const safety = new Set(['assets/css/style.min.css', 'assets/css/safety-net.css']);

export function hasReviewedSearchSafetyNet(html, route, root) {
  if (!route || !html.includes('data-search-css=')) return false;
  const profiles = JSON.parse(fs.readFileSync(path.join(root, 'scripts/perf/search-css-profiles.json'), 'utf8'));
  // No commented, inert, body-only or script-string lookalikes count.
  const head = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)?.[1] || '';
  const active = head.match(/<style\b[^>]*>[\s\S]*?<\/style\s*>|<link\b[^>]*>/gi) || [];
  return (profiles[route] || []).some(rule => {
    if (!safety.has(rule.source)) return false;
    const original = fs.readFileSync(path.join(root, rule.source));
    const derived = fs.readFileSync(path.join(root, rule.asset));
    if (sha(original) !== rule.source_sha256 || sha(derived) !== rule.asset_sha256
      || !rule.asset.endsWith(`-${rule.asset_sha256.slice(0, 12)}.css`)) return false;
    const marker = `data-search-css="${path.basename(rule.source)}"`;
    const exact = rule.inline ? `<style ${marker}>${derived.toString('utf8')}</style>`
      : `<link rel="stylesheet" href="/${rule.asset}" ${marker}>`;
    return active.filter(tag => tag === exact).length === 1;
  });
}
