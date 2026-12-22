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
    // The heading is the LCP element: it may rise into place, but never start transparent.
    assert.deepEqual(await page.locator('.lpr-hero-h').evaluate(heading => [getComputedStyle(heading).opacity,
      heading.getAnimations().some(a => a.effect.getKeyframes().some(k => 'opacity' in k))]), ['1', false]);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => document.querySelector('.lpr-hero')
      .getAnimations({ subtree: true }).every(a => a.playState === 'finished'));
    const sequence = await page.evaluate(() => window.heroSequence);
    const hero = '.lpr-ctas .lpr-btn-primary';
    const cta = await rect(hero);
    const margin = Math.round(height - cta.y - cta.height);
    const free = await rect('.lpr-free');
    const freeMargin = Math.round(height - free.y - free.height);
    const badge = page.locator('.lpr-obs-badge');
    assert.equal(await badge.evaluate(el => getComputedStyle(el).opacity), '1');
    assert((await badge.innerText()).includes(await page.locator('.lpr-typed').innerText()));
    await page.screenshot({ path: path.join(output, 'obsidian-hero-' + width + '.png') });
    await tapStore(hero);
    await page.locator('.lpr-ctas .lpr-btn-secondary').tap();
    await page.waitForFunction(() => document.querySelector('#lprStickyCta').getBoundingClientRect().bottom <= innerHeight + 1);
    // Finish native smooth scrolling before Playwright taps a moving tab.
    await page.evaluate(async () => {
      let stable = 0, previous = scrollY;
      for (let frame = 0; frame < 120 && stable < 4; frame++) {
        await new Promise(requestAnimationFrame);
        stable = previous === scrollY ? stable + 1 : 0;
        previous = scrollY;
      }
    });
    const gaps = [];
    for (const tab of ['daily', 'inbox', 'mail']) {
      const selector = '#lpr-tab-' + tab;
      await page.locator(selector).tap();
      assert.equal(await page.locator(selector).getAttribute('aria-selected'), 'true');
      await page.waitForFunction(() => document.querySelector('.lpr-demo-stage')
        .getAnimations({ subtree: true }).every(a => a.playState === 'finished'));
      const row = await rect('#lprDemoContent .new:visible');
      gaps.push(Math.round((await rect('#lprStickyCta')).y - row.y - row.height));
      if (tab === 'inbox') await page.screenshot({ path: path.join(output, 'obsidian-inbox-' + width + '.png') });
    }
    await tapStore('#lprStickyCta a');
    const final = '.lpr-final .lpr-btn-primary';
    await tapStore(final);
    // Check both boundaries, including when the header covers the first link
    // and when only the first few pixels of the last link have entered.
    const handoff = await page.evaluate(async ([hero, final]) => {
      const bar = document.querySelector('#lprStickyCta');
      const header = document.querySelector('[data-site-header]');
      const visibleAt = async (selector, y) => {
        scrollBy({ top: document.querySelector(selector).getBoundingClientRect().top - y, behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return bar.classList.contains('show') && !bar.inert;
      };
      const covered = await visibleAt(hero, header.getBoundingClientRect().bottom - 44);
      const entering = await visibleAt(final, innerHeight - 5);
      const reached = await visibleAt(final, innerHeight / 2);
      return covered && entering && !reached;
    }, [hero, final]);
    const motion = reducedMotion === 'reduce' ? !sequence.length :
      sequence.indexOf('dictate') >= 0 && sequence.indexOf('dictate') < sequence.indexOf('send') &&
      sequence.indexOf('send') < sequence.lastIndexOf('arrive');
    const ok = motion && handoff && margin >= 0 && freeMargin >= 0 && gaps.every(gap => gap >= 0);
    return { ok, margin, freeMargin, gaps, motion, taps, handoff };
  } finally {
    await context.close();
  }
}

async function auditMobile(browser, origin, output) {
  for (const [width, height, motion] of [[320, 568, 'reduce'], [390, 844, 'no-preference'], [844, 390, 'no-preference'], [568, 320, 'reduce']]) {
    const result = await measure(browser, origin, output, width, height, motion);
    const summary = 'Obsidian ' + width + 'x' + height + ' HTTP 200, ' + motion +
      ' motion OK=' + result.motion + ', Store taps=' + result.taps + ', CTA margin=' + result.margin +
      'px, free margin=' + result.freeMargin + 'px, sticky handoff=' + result.handoff +
      ', daily/inbox/mail clearance=' + result.gaps.join('/') + 'px';
    if (process.env.GITHUB_ACTIONS) console.log('::' + (result.ok ? 'notice' : 'warning') + ' file=obsidian/index.html,line=1::' + summary);
    else console.log(summary);
  }
}

module.exports = { auditMobile, measure };
