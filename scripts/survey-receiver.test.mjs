// 部品も本物を読む: functions/ の全部から経路の一覧を作る
/**
 * /api/survey（ロードマップのアンケートの受け口）が返す答えを固定する試験。
 * 送り先への通信は差し替えるので、外へは何も送らない。
 *
 * 本文の長さは、2つの物差しで見ている。どちらも上限は 16,384。
 *   - Content-Length があるとき … バイト数。本文を読む前に断る。
 *   - 読んだあと                … 文字列の長さ（UTF-16 の単位数）。
 * 日本語は1文字が3バイトなので、2つの答えは一致しない。どちらも今のまま保つ。
 * 読むのは、上限を超えたと決まる所（3 × 16,384 + 3 バイト）まで。
 *
 * 実行: node --test scripts/survey-receiver.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { onRequest } from '../functions/api/survey.js';
import { buildRoutes, handlerChain, runChain } from './lib/pages-functions.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGE = 'https://simplememofast.com/api/survey';
const UPSTREAM = 'https://api.simplememofast.com/v1/survey/response';
const LIMIT = 16 * 1024;
const BAD_ORIGIN = [403, { ok: false, error: 'bad_origin' }];
const TOO_LARGE = [413, { ok: false, error: 'too_large' }];
const BAD_JSON = [400, { ok: false, error: 'bad_json' }];
const BAD_BODY = [400, { ok: false, error: 'bad_body' }];
const ACCEPTED = [200, { ok: true }];

const encode = text => new TextEncoder().encode(text);
const bytes = (...parts) => Uint8Array.from(parts.flatMap(part => [...(typeof part === 'string' ? encode(part) : part)]));
const BOM = [0xef, 0xbb, 0xbf];

/** size バイトずつに切って流す。1文字の途中でも切る。 */
function inChunks(data, size) {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= data.length) return controller.close();
      controller.enqueue(data.slice(at, at + size));
      at += size;
    },
  });
}

/** 長さが units（UTF-16 の単位数）ちょうどの JSON を、letter で埋めて作る。 */
function jsonOf(units, letter) {
  const room = units - JSON.stringify({ free_text: '' }).length;
  const filled = letter.repeat(Math.floor(room / letter.length));
  const body = JSON.stringify({ free_text: filled + 'a'.repeat(room - filled.length) });
  assert.equal(body.length, units);
  return body;
}

/** 受け口へ1回送り、答えと「送り先へ渡した物」を返す。 */
async function send(body, { method = 'POST', headers = {}, url = PAGE, upstream = () => Response.json({ ok: true }), handler = onRequest } = {}) {
  const forwarded = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    forwarded.push({ target, ...init });
    return upstream();
  };
  try {
    const request = new Request(url, { method, headers, body, duplex: 'half' });
    const response = await handler({ request });
    const text = await response.text();
    if (text) {
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.equal(response.headers.get('cache-control'), 'no-store', 'アンケートの答えはキャッシュに残さない');
    }
    return { answer: [response.status, text ? JSON.parse(text) : null], headers: response.headers, forwarded };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('受け付けた本文は JSON に組み直して送り先へ渡し、送り先の答えをそのまま返す', async () => {
  const { answer, forwarded } = await send('{ "survey_id": "roadmap-2026-08",\n "free_text": "日本語 😀" }', {
    headers: { Origin: 'https://simplememofast.com', 'cf-connecting-ip': '192.0.2.7' },
    upstream: () => Response.json({ ok: true, id: 'r-1' }, { status: 201 }),
  });
  assert.deepEqual(answer, [201, { ok: true, id: 'r-1' }]);
  assert.deepEqual(forwarded, [{
    target: UPSTREAM,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '192.0.2.7' },
    body: '{"survey_id":"roadmap-2026-08","free_text":"日本語 😀"}',
  }]);
});

test('読者の IP が分からないときは、空のまま渡す', async () => {
  const { forwarded } = await send('{}');
  assert.equal(forwarded[0].headers['cf-connecting-ip'], '');
});

test('別の origin からの送信は断る。同じ origin（プレビューも）と、Origin の無い送信は通す', async () => {
  const preview = 'https://abc123.simplememo-596.pages.dev';
  for (const [headers, url, expected] of [
    [{ Origin: 'https://simplememofast.com' }, PAGE, ACCEPTED],
    [{ Origin: preview }, `${preview}/api/survey`, ACCEPTED],
    [{}, PAGE, ACCEPTED],
    [{ Origin: 'https://example.com' }, PAGE, BAD_ORIGIN],
    [{ Origin: 'http://simplememofast.com' }, PAGE, BAD_ORIGIN],
    [{ Origin: 'https://simplememofast.com' }, `${preview}/api/survey`, BAD_ORIGIN],
    [{ Origin: 'null' }, PAGE, BAD_ORIGIN],
  ]) {
    const { answer, forwarded } = await send('{}', { url, headers });
    assert.deepEqual(answer, expected, `${JSON.stringify(headers)} → ${url}`);
    assert.equal(forwarded.length, expected === ACCEPTED ? 1 : 0, '断った送信は送り先へ渡さない');
  }
});

test('宣言された長さは、本文を読む前にバイト数で見る', async () => {
  const unread = () => new ReadableStream({ pull() { assert.fail('本文を読んだ'); } }, { highWaterMark: 0 });
  assert.deepEqual((await send(unread(), { headers: { 'content-length': String(LIMIT + 1) } })).answer, TOO_LARGE);
  assert.deepEqual((await send('{}', { headers: { 'content-length': String(LIMIT) } })).answer, ACCEPTED);
  assert.deepEqual((await send('{}', { headers: { 'content-length': 'unknown' } })).answer, ACCEPTED);
  // 出どころの確認が先。
  assert.deepEqual((await send(unread(), { headers: { Origin: 'https://example.com', 'content-length': String(LIMIT + 1) } })).answer, BAD_ORIGIN);
});

test('長さの宣言が無い本文は、読んだあとの文字列の長さで見る（16,384 まで通す）', async () => {
  for (const letter of ['a', 'é', 'あ', '😀']) {
    const fits = jsonOf(LIMIT, letter);
    for (const size of [1000, 4096, 65536]) {
      const { answer, forwarded } = await send(inChunks(encode(fits), size));
      assert.deepEqual(answer, ACCEPTED, `${letter} を ${size} バイトずつ`);
      assert.equal(forwarded[0].body, fits, `${letter} を ${size} バイトずつ受け取っても、文字が欠けない`);
      const over = await send(inChunks(encode(jsonOf(LIMIT + 1, letter)), size));
      assert.deepEqual(over.answer, TOO_LARGE, `${letter} を ${size} バイトずつ`);
      assert.equal(over.forwarded.length, 0);
    }
  }
});

test('上限いっぱいの本文が取りうる最大のバイト数でも、長さでは断らない', async () => {
  // 1単位は最大3バイト。先頭の BOM（3バイト）は文字列に入らない。JSON ではないので bad_json になる。
  const three = 'あ'.repeat(LIMIT);
  const cut = new Uint8Array(LIMIT * 3).map((_, i) => [0xf0, 0x9f, 0x98][i % 3]); // 途中で切れた絵文字は1つの U+FFFD
  assert.deepEqual((await send(bytes(three))).answer, BAD_JSON);
  assert.deepEqual((await send(bytes(BOM, three))).answer, BAD_JSON);
  assert.deepEqual((await send(cut)).answer, BAD_JSON);
  assert.deepEqual((await send(bytes(BOM, cut))).answer, BAD_JSON);
  assert.deepEqual((await send(bytes(BOM, three, 'a'))).answer, TOO_LARGE);
  assert.deepEqual((await send(bytes(BOM, cut, 'a'))).answer, TOO_LARGE);
});

test('上限を超えたと決まった所で読むのをやめ、送り手の後始末は待たない', { timeout: 10_000 }, async () => {
  const enough = LIMIT * 3 + 3;
  // cancel は「残りは要らない」という合図。終わらなくても、失敗しても、答えは変わらない。
  for (const cancel of [() => {}, () => new Promise(() => {}), () => Promise.reject(new Error('gone'))]) {
    for (const size of [1000, 16384, 65536]) {
      let sent = 0;
      let cancelled = 0;
      const body = new ReadableStream({
        pull(controller) {
          if (sent > 4 * 1024 * 1024) return controller.close();
          controller.enqueue(new Uint8Array(size).fill(0x61));
          sent += size;
        },
        cancel() { cancelled += 1; return cancel(); },
      }, { highWaterMark: 0 });
      const { answer, forwarded } = await send(body);
      assert.deepEqual(answer, TOO_LARGE);
      assert.equal(forwarded.length, 0);
      assert.equal(cancelled, 1);
      assert.ok(sent > enough && sent - size <= enough, `${size} バイトずつ送って ${sent} バイト読んだ`);
    }
  }
});

test('先頭の BOM は読み飛ばし、UTF-8 として読めない所は U+FFFD にして受け付ける', async () => {
  assert.equal((await send(bytes(BOM, '{"a":"b"}'))).forwarded[0].body, '{"a":"b"}');
  assert.equal((await send(bytes('{"a":"', [0xff, 0xe3, 0x81], '"}'))).forwarded[0].body, '{"a":"\ufffd\ufffd"}');
});

test('途中で読めなくなった本文は bad_body', async () => {
  const broken = sent => new ReadableStream({
    start(controller) { controller.enqueue(encode(sent)); },
    pull(controller) { controller.error(new Error('connection reset')); },
  });
  for (const sent of ['', '{"a":', 'a'.repeat(LIMIT + 1)]) {
    const { answer, forwarded } = await send(broken(sent));
    assert.deepEqual(answer, BAD_BODY, `${sent.length} 文字を送ったあと`);
    assert.equal(forwarded.length, 0);
  }
});

test('JSON のオブジェクトでない本文は bad_json', async () => {
  for (const body of [undefined, '', ' ', '{broken', '{"a":1}{', 'null', 'true', '1', '"text"', '[]', '[{"a":1}]']) {
    const { answer, forwarded } = await send(body);
    assert.deepEqual(answer, BAD_JSON, String(body));
    assert.equal(forwarded.length, 0);
  }
});

const EXPLAINED = ['survey_disabled', 'db_unavailable', 'rate_limited', 'empty_response'];

test('ページに言葉がある失敗だけをそのまま通し、ほかの失敗は survey_unavailable にまとめる', async () => {
  for (const error of EXPLAINED) {
    const { answer } = await send('{}', { upstream: () => Response.json({ ok: false, error, extra: 1 }, { status: 503 }) });
    assert.deepEqual(answer, [503, { ok: false, error, extra: 1 }]);
  }
  for (const [status, payload] of [[404, { error: 'not_found' }], [400, { ok: false, error: 'invalid' }], [500, {}], [500, null], [429, { error: 'other' }]]) {
    const { answer } = await send('{}', { upstream: () => Response.json(payload, { status }) });
    assert.deepEqual(answer, [status, { ok: false, error: 'survey_unavailable' }], JSON.stringify(payload));
  }
  // 成功の状態で返った答えは、中身を見ずに通す。
  const { answer } = await send('{}', { upstream: () => Response.json({ ok: false, error: 'other' }) });
  assert.deepEqual(answer, [200, { ok: false, error: 'other' }]);
});

test('受け口が返す失敗には、日本語と英語のページの両方に言葉がある', () => {
  for (const page of ['roadmap/index.html', 'en/roadmap/index.html']) {
    const html = fs.readFileSync(`${ROOT}/${page}`, 'utf8');
    for (const code of [...EXPLAINED, 'survey_unavailable']) assert.ok(html.includes(`code === '${code}'`), `${page}: ${code}`);
  }
});

test('送り先の答えが JSON でなければ、中身を出さずに upstream_error', async () => {
  for (const [text, status] of [['<!DOCTYPE html><h1>Bad gateway</h1>', 502], ['<html></html>', 200], ['', 200]]) {
    const { answer } = await send('{}', { upstream: () => new Response(text, { status }) });
    assert.deepEqual(answer, [502, { ok: false, error: 'upstream_error' }], text);
  }
});

test('送り先へつながらないときは upstream_unreachable', async () => {
  const { answer } = await send('{}', { upstream: () => { throw new TypeError('network'); } });
  assert.deepEqual(answer, [502, { ok: false, error: 'upstream_unreachable' }]);
});

test('POST のほかは受け付けない。OPTIONS には使える方法を返す', async () => {
  for (const method of ['GET', 'PUT', 'DELETE']) {
    assert.deepEqual((await send(undefined, { method })).answer, [405, { ok: false, error: 'method_not_allowed' }], method);
  }
  const { answer, headers, forwarded } = await send(undefined, { method: 'OPTIONS' });
  assert.deepEqual(answer, [204, null]);
  assert.equal(headers.get('allow'), 'POST, OPTIONS');
  assert.equal(forwarded.length, 0);
});

test('サイト全体の入口（functions/_middleware.js）を通しても、同じ受け口に同じ本文が届く', async () => {
  const { routes, problems } = await buildRoutes(ROOT);
  assert.deepEqual(problems, []);
  const chain = handlerChain(routes, 'POST', '/api/survey');
  assert.deepEqual(chain.map(step => step.ref.file), ['functions/_middleware.js', 'functions/api/survey.js']);
  const { answer, forwarded } = await send(inChunks(encode(jsonOf(LIMIT, 'あ')), 1000), {
    handler: ({ request }) => runChain(chain, request, { assets: () => assert.fail('静的ファイルへ抜けた'), env: {} }),
  });
  assert.deepEqual(answer, ACCEPTED);
  assert.equal(forwarded[0].body, jsonOf(LIMIT, 'あ'));
});
