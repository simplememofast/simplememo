import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../js/contact-form.js', import.meta.url), 'utf8');
function page(locale = 'ja', response = { status: 200, data: { success: true } }) {
  const elements = Object.fromEntries(['form', 'body', 'email', 'submit', 'status', 'counter',
    'device', 'os', 'version', 'steps', 'expected', 'actual'].map(key => [key, {
    value: '', textContent: '', handlers: {}, attributes: {}, disabled: false,
    addEventListener(event, callback) { this.handlers[event] = callback; },
    setAttribute(key, value) { this.attributes[key] = value; },
    focus() { this.focused = true; }
  }]));
  elements.form.reset = () => Object.values(elements).forEach(el => { el.value = ''; });
  const requests = [];
  const document = {
    getElementById(id) { return elements[id.replace('inquiry-', '')]; },
    documentElement: { getAttribute() { return locale; } },
    addEventListener() {}
  };
  vm.runInNewContext(source, { document, fetch: async (url, options) => {
    requests.push({ url, payload: JSON.parse(options.body) });
    const answer = typeof response === 'function' ? await response(requests.length) : response;
    if (answer instanceof Error) throw answer;
    return { status: answer.status, json: async () => {
      if (answer.data instanceof Error) throw answer.data;
      return answer.data;
    } };
  }});
  return { elements, requests, async submit() {
    elements.form.handlers.submit({ preventDefault() {} });
    await new Promise(setImmediate);
  }};
}

test('ordinary inquiries do not acquire empty reproduction sections or inferred device facts', async () => {
  const p = page();
  p.elements.body.value = '  A question  ';
  await p.submit();
  assert.equal(p.requests[0].payload.body, 'A question');
  assert.equal(p.requests[0].payload.app_version, null);
  assert.equal(p.requests[0].payload.device, '');
  assert.equal(p.requests[0].payload.os, '');
});

for (const locale of ['ja', 'en']) {
  test(`${locale} reproduction details and explicit version reach the existing request body`, async () => {
    const p = page(locale);
    Object.assign(p.elements.body, { value: 'Sync fails' });
    p.elements.steps.value = 'Open Watch app\nTap send';
    p.elements.expected.value = 'Memo delivered';
    p.elements.actual.value = 'Still waiting';
    p.elements.version.value = ' 5.8.20 ';
    p.elements.device.value = 'Apple Watch Series 9';
    p.elements.os.value = 'watchOS 26';
    p.elements.steps.handlers.input();
    const count = p.elements.counter.textContent;
    await p.submit();
    const { payload } = p.requests[0];
    assert.ok(payload.body.includes(locale === 'ja' ? '再現手順:\n' : 'Steps to reproduce:\n'));
    assert.ok(payload.body.includes('Open Watch app\nTap send'));
    assert.ok(payload.body.includes('Memo delivered'));
    assert.ok(payload.body.includes('Still waiting'));
    assert.equal(payload.app_version, '5.8.20');
    assert.equal(payload.device, 'Apple Watch Series 9');
    assert.equal(count, `${payload.body.length} / 4000`);
    assert.equal(p.elements.steps.value, '');
    assert.equal(p.elements.counter.textContent, '0 / 4000');
  });
}

test('combined text and headings enforce the server limit without truncation or sending', async () => {
  const p = page();
  p.elements.body.value = 'a'.repeat(3990);
  p.elements.steps.value = 'b'.repeat(100);
  await p.submit();
  assert.equal(p.requests.length, 0);
  assert.equal(p.elements.status.attributes.role, 'alert');
  assert.equal(p.elements.steps.value.length, 100);
});

test('partial details are optional and empty sections are omitted', async () => {
  const p = page();
  p.elements.body.value = 'Problem';
  p.elements.steps.value = '   ';
  p.elements.actual.value = 'Waiting';
  await p.submit();
  assert.equal(p.requests[0].payload.body, 'Problem\n\n実際の結果:\nWaiting');
});

for (const response of [{ status: 429, data: {} }, new Error('offline')]) {
  test(`failed delivery retains reproduction details (${response.status || response.message})`, async () => {
    const p = page('en', response);
    p.elements.body.value = 'Problem';
    p.elements.steps.value = 'Open app';
    await p.submit();
    assert.equal(p.elements.steps.value, 'Open app');
    assert.equal(p.elements.body.value, 'Problem');
    assert.equal(p.elements.submit.disabled, false);
    assert.equal(p.elements.status.attributes.role, 'alert');
  });
}

test('empty primary message still requests a description', async () => {
  const p = page();
  p.elements.steps.value = 'Open app';
  await p.submit();
  assert.equal(p.requests.length, 0);
  assert.equal(p.elements.body.focused, true);
});

// The limit counts UTF-16 units of everything that is sent: an emoji is 2, a newline is 1, and
// the headings added for the reproduction fields count too. Outer spaces are trimmed first.
const HEADING = '\n\n再現手順:\n';
for (const [name, fill] of [
  ['text', n => ({ body: 'あ'.repeat(n) })],
  ['emoji', n => ({ body: '😀'.repeat(Math.floor(n / 2)) + 'a'.repeat(n % 2) })],
  ['newlines', n => ({ body: `a${'\n'.repeat(n - 2)}b` })],
  ['outer spaces', n => ({ body: ` \n${'a'.repeat(n)}\n ` })],
  ['reproduction fields', n => ({ body: 'a'.repeat(1000), steps: 'b'.repeat(n - 1000 - HEADING.length) })],
]) {
  test(`${name}: 3,999 and 4,000 units are sent whole; 4,001 is refused without a request`, async () => {
    for (const units of [3999, 4000, 4001]) {
      const p = page();
      const fields = fill(units);
      for (const [key, value] of Object.entries(fields)) p.elements[key].value = value;
      p.elements.body.handlers.input();
      assert.equal(p.elements.counter.textContent, `${units} / 4000`);
      await p.submit();
      if (units <= 4000) {
        assert.equal(p.requests.length, 1, `${units}`);
        assert.equal(p.requests[0].payload.body.length, units);
        assert.equal(p.requests[0].payload.body, fields.body.trim() + (fields.steps ? HEADING + fields.steps : ''));
        assert.equal(p.elements.status.textContent, '送信しました。内容を確認します。');
      } else {
        assert.equal(p.requests.length, 0);
        assert.equal(p.elements.status.textContent, '内容が長すぎます（4,000文字まで）。');
        assert.equal(p.elements.status.attributes.role, 'alert');
        assert.equal(p.elements.submit.disabled, false);
        for (const [key, value] of Object.entries(fields)) assert.equal(p.elements[key].value, value, 'the report stays on screen');
      }
    }
  });
}

test('a disabled button blocks a second press while sending; the form can be sent again after a failure', async () => {
  let answer;
  const p = page('en', attempt => (attempt === 1 ? new Promise(resolve => { answer = resolve; }) : { status: 200, data: { success: true, auto_replied: true } }));
  // As in a browser: neither a click nor the Enter key submits while the only submit button is disabled.
  const press = async () => { if (!p.elements.submit.disabled) await p.submit(); };
  p.elements.body.value = 'Problem';
  await press();
  assert.equal(p.elements.submit.disabled, true);
  assert.equal(p.elements.status.textContent, 'Sending…');
  assert.equal(p.elements.status.attributes.role, 'status');
  await press();
  assert.equal(p.requests.length, 1);
  answer(new Error('offline'));
  await new Promise(setImmediate);
  assert.equal(p.elements.submit.disabled, false);
  assert.equal(p.elements.body.value, 'Problem');
  await press();
  assert.deepEqual(p.requests[1], p.requests[0], 'the retry sends the same report');
  assert.equal(p.elements.status.textContent, 'Sent. An automatic reply is on its way to your inbox.');
  await press();
  assert.equal(p.requests.length, 2, 'nothing is left to send after a success');
});

// What the page says today when the status and the body of an answer do not agree. The body decides,
// except that 429 is always the daily limit. This records the behaviour; it does not argue for it.
for (const [status, data, says] of [
  [200, { success: true }, "Sent. We'll read it."],
  [200, { success: false }, "Couldn't send."],
  [200, { success: 'true' }, "Couldn't send."],
  [200, {}, "Couldn't send."],
  [200, null, "Couldn't send."],
  [200, new SyntaxError('not JSON'), "Couldn't send."],
  [500, { success: false }, "Couldn't send."],
  [500, new SyntaxError('not JSON'), "Couldn't send."],
  [500, { success: true }, "Sent. We'll read it."],
  [429, { success: true }, "You've reached today's limit."],
  [429, new SyntaxError('not JSON'), "You've reached today's limit."],
]) {
  const body = data instanceof Error ? 'a body that is not JSON' : JSON.stringify(data);
  test(`HTTP ${status} with ${body}: ${says}`, async () => {
    const p = page('en', { status, data });
    p.elements.body.value = 'Problem';
    p.elements.steps.value = 'Open app';
    await p.submit();
    const sent = says.startsWith('Sent.');
    assert.ok(p.elements.status.textContent.startsWith(says), p.elements.status.textContent);
    assert.equal(p.elements.status.attributes.role, sent ? 'status' : 'alert');
    assert.deepEqual([p.elements.body.value, p.elements.steps.value], sent ? ['', ''] : ['Problem', 'Open app']);
    assert.equal(p.elements.submit.disabled, false);
  });
}
