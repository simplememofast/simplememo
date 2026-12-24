import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Exercise the requested article palette in the existing three-engine render job.
export async function checkArticlePalette(browser, url, output, engine) {
  const results = [];
  for (const width of [320, 390, 768, 1440]) {
    const context = await browser.newContext({viewport: {width, height: 900}, reducedMotion: 'reduce'});
    try {
      const page = await context.newPage();
      await page.goto(url + '/blog/obsidian-voice-input.html', {waitUntil: 'networkidle'});
      const state = await page.evaluate(() => {
        const style = getComputedStyle(document.body);
        return {background: style.backgroundColor, color: style.color,
          overflow: document.documentElement.scrollWidth - innerWidth,
          title: document.querySelector('h1')?.textContent};
      });
      assert.equal(state.background, 'rgb(8, 7, 12)', 'Original Japanese black background');
      assert.equal(state.color, 'rgb(238, 234, 245)', 'Readable original text color');
      assert(state.title && state.overflow <= 1, 'Article title present and no page overflow');
      await page.screenshot({path: path.join(output, `${engine}-article-${width}.png`), fullPage: true});
      const faq = page.locator('details').first();
      await faq.locator('summary').click();
      assert(await faq.evaluate(n => n.open), 'FAQ remains operable');
      await page.emulateMedia({media: 'print'});
      assert.equal(await page.locator('body').evaluate(n => getComputedStyle(n).backgroundColor), 'rgb(255, 255, 255)', 'Print background remains white');
      await page.emulateMedia({media: 'screen'});
      await page.goto(url + '/es/blog/obsidian-voice-input.html', {waitUntil: 'networkidle'});
      // Until 2026-12-23 only the Japanese article was black. #2673 rewrote it in every
      // language on the shared dark article layout, so the translation must match.
      assert.equal(await page.locator('body').evaluate(n => getComputedStyle(n).backgroundColor), 'rgb(8, 7, 12)', 'Translated article shares the black article background');
      results.push({width, ...state, status: 'success'});
    } finally { await context.close(); }
  }
  fs.writeFileSync(path.join(output, `${engine}-article-palette.json`), JSON.stringify(results, null, 2));
}
