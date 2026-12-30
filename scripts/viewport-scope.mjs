#!/usr/bin/env node
/** Step `scope` of viewport-full-report.yml: hands the marker line to the measurement step if nothing has to be rendered. */
import fs from 'node:fs';
import { unchangedLine } from './lib/viewport-health.mjs';
import { unchangedBase } from './lib/viewport-scope.mjs';

let base = null;
try {
  base = unchangedBase({ head: process.env.PR_HEAD });
} catch (e) {
  console.log(`The comparison with the base failed: ${e.message.split('\n')[0]}`);
}
// Do not print the marker here: this step can end in the second in which the measurement step starts.
if (base) fs.appendFileSync(process.env.GITHUB_OUTPUT, `unchanged=${unchangedLine(base)}\n`);
console.log(base ? `Nothing that is rendered or measured differs from ${base}. No page is rendered.` : 'Every page is rendered.');
