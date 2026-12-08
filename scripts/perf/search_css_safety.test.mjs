import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hasReviewedSearchSafetyNet } from './search_css_safety.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'scripts/perf/search-css-profiles.json'), 'utf8'));

test('real checked-in output keeps the reviewed overflow safety rules', () => {
  for (const [route, entries] of Object.entries(manifest)) {
    const rule = entries.find(e => /\/(style\.min|safety-net)\.css$/.test(e.source));
    if (!rule) continue; // some routes still read shared CSS normally
    const marker = `data-search-css="${path.basename(rule.source)}"`;
    const derived = fs.readFileSync(path.join(root, rule.asset), 'utf8');
    const tag = rule.inline ? `<style ${marker}>${derived}</style>`
      : `<link rel="stylesheet" href="/${rule.asset}" ${marker}>`;
    const html = fs.readFileSync(path.join(root, route), 'utf8');
    assert.equal(hasReviewedSearchSafetyNet(html, route, root), true, route);
    assert.equal(hasReviewedSearchSafetyNet(html, 'unlisted/index.html', root), false, route);
    for (const bogus of [`<!-- ${tag} -->`, `<template>${tag}</template>`, `<script>${tag}</script>`, tag + tag, tag.replace(marker, marker.replace('css"', 'bad"'))]) {
      assert.equal(hasReviewedSearchSafetyNet(html.replace(tag, bogus), route, root), false, route);
    }
  }
});
