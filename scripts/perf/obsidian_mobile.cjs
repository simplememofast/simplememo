'use strict';

// Mobile landing-page checks. Never send a test click to Apple or an analytics service.
const path = require('node:path');
const assert = require('node:assert/strict');

async function measure(browser, origin, output, width, height, reducedMotion) {
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: true, hasTouch: true, locale: 'ja-JP',
    reducedMotion, serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  let taps = 0;
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.isNavigationRequest() && url.origin === 'https://apps.apple.com') {
      return route.fulfill({ status: 204 });
    }
    if (url.origin === origin && request.method() === 'GET' && !url.pathname.startsWith('/cdn-cgi/')) return route.continue();
    return route.abort();
  });
  await page.addInitScript(() => {
    window.heroSequence = [];
    document.addEventListener('animationend', event => {
      if (event.target.closest('.lpr-hero')) window.heroSequence.push(event.animationName);
    });
  });
  const rect = selector => page.locator(selector).boundingBox();
  const tapStore = async selector => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().isNavigationRequest() && new URL(r.url()).origin === 'https://apps.apple.com'),
      page.locator(selector).tap(),
    ]);
    const url = new URL(response.url());
    taps++;
    assert.equal(url.pathname, '/jp/app/id6758438948');
    assert.equal(url.searchParams.get('ct'), 'web_obsidian_v1');
    assert.equal(url.searchParams.get('ppid'), '1408d7a4-3249-4c87-a079-e13032312579');
  };
  try {
    const response = await page.goto(origin + '/obsidian/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    assert.equal(response.status(), 200);
    assert.equal(page.url(), origin + '/obsidian/');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => document.querySelector('.lpr-hero')
      .getAnimations({ subtree: true }).every(a => a.playState === 'finished'));
    const sequence = await page.evaluate(() => window.heroSequence);
    const hero = '.lpr-ctas .lpr-btn-primary';
    const cta = await rect(hero);
    const margin = Math.round(height - cta.y - cta.height);
    const badge = page.locator('.lpr-obs-badge');
    assert.equal(await badge.evaluate(el => getComputedStyle(el).opacity), '1');
    assert((await badge.innerText()).includes(await page.locator('.lpr-typed').innerText()));
    await page.screenshot({ path: path.join(output, 'obsidian-hero-' + width + '.png') });
    await tapStore(hero);
    await page.locator('.lpr-ctas .lpr-btn-secondary').tap();
    await page.waitForFunction(() => document.querySelector('#lprStickyCta').getBoundingClientRect().bottom <= innerHeight + 1);
    const gaps = [];
    for (const tab of ['daily', 'inbox', 'mail']) {
      const selector = '#lpr-tab-' + tab;
      await page.locator(selector).tap();
      assert.equal(await page.locator(selector).getAttribute('aria-selected'), 'true');
      const row = await rect('#lprDemoContent .new:visible');
      gaps.push(Math.round((await rect('#lprStickyCta')).y - row.y - row.height));
      if (tab === 'inbox') await page.screenshot({ path: path.join(output, 'obsidian-inbox-' + width + '.png') });
    }
    await tapStore('#lprStickyCta a');
    await tapStore('.lpr-final .lpr-btn-primary');
    const motion = reducedMotion === 'reduce' ? !sequence.length :
      sequence.indexOf('dictate') >= 0 && sequence.indexOf('dictate') < sequence.indexOf('send') &&
      sequence.indexOf('send') < sequence.lastIndexOf('arrive');
    const ok = motion && margin >= 0 && gaps.every(gap => gap >= 0);
    return { ok, margin, gaps, motion, taps };
  } finally {
    await context.close();
  }
}

async function auditMobile(browser, origin, output) {
  for (const [width, height, motion] of [[320, 568, 'reduce'], [390, 844, 'no-preference']]) {
    const result = await measure(browser, origin, output, width, height, motion);
    const summary = 'Obsidian ' + width + 'x' + height + ' HTTP 200, ' + motion +
      ' motion OK=' + result.motion + ', Store taps=' + result.taps + ', CTA margin=' + result.margin +
      'px, daily/inbox/mail clearance=' + result.gaps.join('/') + 'px';
    if (process.env.GITHUB_ACTIONS) console.log('::' + (result.ok ? 'notice' : 'warning') + '::' + summary);
    else console.log(summary);
  }
}

module.exports = { auditMobile, measure };
