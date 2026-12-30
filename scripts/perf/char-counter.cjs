'use strict';

// With Chrome and Playwright, compare two scripts on the same local article.
//   git show HEAD^:js/char-counter.js > /tmp/before.js
//   node scripts/perf/char-counter.cjs /tmp/before.js
//   node scripts/perf/char-counter.cjs
// Time synchronous input dispatch only. Value assignment, paint, and the
// independent check of the four displayed counts are outside the timer.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const origin = 'https://test.invalid';
const article = '/blog/iphone-memo-mojisu.html';
const ja = '会議の議事録と買い物リスト。次は本を借りる。\n連絡先 住所  月曜  12:00\n';
const phrases = [
  ['ja', ja],
  ['en', 'A meeting on Monday.\nCall the client.\n'],
  ['mixed', '👩🏽‍💻 Aか\u3099🇯🇵  \n'],
  ['ja+emoji', ja, '🙂'], // A long plain run followed by a surrogate pair.
];
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function inputs(page, offline) {
  const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
  const length = s => Array.from(segmenter.segment(s)).length;
  for (const [kind, phrase, suffix = ''] of phrases) {
    for (const size of [300, 5000, 50000]) {
      const value = phrase.repeat(Math.ceil(size / phrase.length)) + suffix;
      const { times, counts } = await page.evaluate(text => {
        const input = document.querySelector('#char-counter-text');
        const times = [];
        for (let i = 0; i < 13; i++) {
          input.value = text + (i % 2 ? '！' : '');
          const start = performance.now();
          input.dispatchEvent(new InputEvent('input', { bubbles: true }));
          times.push(performance.now() - start);
        }
        const fields = document.querySelectorAll('.char-counter [data-count]');
        return { times: times.slice(2), counts: Object.fromEntries([...fields].map(el => [el.dataset.count, el.textContent])) };
      }, value);
      assert.deepEqual(counts, {
        main: length(value.replace(/\s/g, '')).toLocaleString('ja-JP'),
        all: length(value).toLocaleString('ja-JP'),
        lines: value.split('\n').length.toLocaleString('ja-JP'),
        sheets: Math.ceil(length(value.replace(/\n/g, '')) / 400).toLocaleString('ja-JP'),
      });
      console.log(JSON.stringify({ offline, kind, units: value.length, medianMs: +median(times).toFixed(2) }));
    }
  }
}

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking', '--disable-sync', '--disable-component-update'] });
  try {
    console.log(JSON.stringify({ chrome: browser.version(), node: process.version, warmup: 2, samples: 11 }));
    for (const [cpu, delayMs] of [[1, 0], [5, 0], [1, 150], [5, 150]]) {
      const context = await browser.newContext({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 2,
        hasTouch: true, isMobile: true, locale: 'ja-JP', serviceWorkers: 'block' });
      const errors = [];
      let offline = false;
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (offline || url.origin !== origin || (url.pathname !== article && !/^\/(js|assets)\//.test(url.pathname))) {
          errors.push('Unexpected request to ' + url.origin);
          return route.abort();
        }
        const override = url.pathname === '/js/char-counter.js' && process.argv[2];
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        await route.fulfill({ path: override || path.join(root, url.pathname) });
      });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
      const loads = [];
      for (let i = 0; i < 5; i++) {
        await page.goto(origin + article);
        loads.push(await page.evaluate(() => performance.getEntriesByType('navigation')[0].loadEventEnd));
      }
      console.log(JSON.stringify({ cpu, delayMs, medianLoadMs: +median(loads).toFixed(2) }));
      await inputs(page, false);
      if (cpu === 1 && !delayMs) {
        offline = true;
        await context.setOffline(true);
        assert.equal(await page.evaluate(() => navigator.onLine), false);
        await inputs(page, true);
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
