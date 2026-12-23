/**
 * Search Console API の読み取りだけをする通信。書き込みのメソッド（sitemaps.submit・sites.add など）は持たない。
 * 定義: https://searchconsole.googleapis.com/$discovery/rest?version=v1
 *
 * 失敗は固定の語（code）だけで返す。bigquery.mjs の例外文にはサービスアカウントのアドレスが入るので、
 * message をログ・Issue・成果物へ渡さない。
 */
import * as bq from './bigquery.mjs';
import { LIMITS, ORIGIN, PROPERTY, classify } from './index-status.mjs';

const BASE = 'https://searchconsole.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const SITE = `${BASE}/webmasters/v3/sites/${encodeURIComponent(PROPERTY)}`;
const INDEX = 'sitemap.xml'; // 3つのサイトマップを束ねる索引
const RETRY = new Set([429, 500, 502, 503, 504]);
const QUOTA = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded', 'RATE_LIMIT_EXCEEDED']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = (code, status = null) => Object.assign(new Error(code), { code, status });

/** 403 と 429 の中身を、上限・API が無効・権限なしに分ける。応答の文は残さない。 */
function rejected(status, body) {
  const info = body?.error?.details?.find?.(d => d?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')?.reason;
  const reasons = [info, ...(body?.error?.errors ?? []).map(e => e?.reason)];
  if (status === 429 || status === 402 || reasons.some(r => QUOTA.has(r))) return fail('quota', status);
  if (status === 401) return fail('authentication_failed', status);
  if (reasons.some(r => r === 'SERVICE_DISABLED' || r === 'accessNotConfigured')) return fail('api_disabled', status);
  if (status === 403) return fail('permission_denied', status);
  return fail(status >= 500 ? 'server_error' : 'rejected', status);
}

/**
 * @param used      今日（Google の上限の1日）すでに使った呼び出し回数
 * @param deadline  これより後には新しい呼び出しを始めない（ミリ秒の時刻）
 */
export function createClient({ api = bq, fetchImpl = fetch, wait = sleep, clock = Date.now, used = 0, deadline = Infinity,
  spacing = 200, lanes = 12, attempts = 3, timeout = 30_000 } = {}) {
  let credentials, token, renewing = null, calls = 0, next = 0;

  async function authorize() {
    try { credentials ??= api.loadServiceAccount(); } catch { throw fail('credential_unavailable'); }
    for (let i = 1; ; i++) {
      let timer;
      try {
        token = await Promise.race([api.accessToken(credentials, { scope: SCOPE }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(fail('timeout')), timeout); })]);
        if (typeof token !== 'string' || !token) throw fail('no_token');
        return;
      } catch { if (i >= attempts) throw fail('authentication_failed'); await wait(1000 * 2 ** i); }
      finally { clearTimeout(timer); }
    }
  }

  /** 並列のうち1本だけが取り直し、ほかはそれを待つ。もう新しくなっていれば何もしない。 */
  const renew = async stale => { if (token === stale) await (renewing ??= authorize().finally(() => { renewing = null; })); };

  async function request(url, init) {
    if (!token) await renew(token);
    for (let i = 1, renewed = false; ; i++) {
      if (used + calls >= LIMITS.calls) throw fail('call_limit');
      const at = Math.max(next, clock());
      if (at >= deadline) throw fail('time_limit');
      next = at + spacing; calls++;
      if (at > clock()) await wait(at - clock());
      let response, body = null;
      const sent = token;
      try {
        response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout),
          headers: { authorization: `Bearer ${sent}`, ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
        body = await response.json();
      } catch {
        if (!response || response.ok) { // 通信の失敗か、途中で切れた応答
          if (i < attempts) { await wait(1000 * 2 ** i); continue; }
          throw fail('transport');
        }
      }
      if (response.ok) return body;
      if (response.status === 401 && !renewed) { renewed = true; await renew(sent); i--; continue; }
      if (RETRY.has(response.status) && i < attempts) { await wait((response.status === 429 ? 15_000 : 1000) * 2 ** i); continue; }
      throw rejected(response.status, body);
    }
  }

  return {
    get calls() { return calls; },
    /** 権限の確認。サイトを読めなければここで permission_denied か api_disabled になる（権限の無いサイトは 404 で返る）。 */
    async permission() {
      const site = await request(SITE).catch(error => { throw error.status === 404 ? fail('permission_denied', 404) : error; });
      if (site?.siteUrl !== PROPERTY || !/^[A-Za-z_]{1,40}$/.test(site.permissionLevel ?? '')) throw fail('malformed');
      return site.permissionLevel;
    },
    /** 索引だけを送信していると、中の3つは一覧に出ない。索引が一覧にあるときは、索引を指定してもう一度読む。 */
    async sitemaps() {
      const read = async query => {
        const body = await request(`${SITE}/sitemaps${query}`);
        if (body?.sitemap !== undefined && !Array.isArray(body.sitemap)) throw fail('malformed');
        return body?.sitemap ?? [];
      };
      const index = `${ORIGIN}/${INDEX}`, sent = await read('');
      return sent.some(s => s?.path === index) ? [...sent, ...await read(`?sitemapIndex=${encodeURIComponent(index)}`)] : sent;
    },
    async inspect(url) {
      const body = await request(`${BASE}/v1/urlInspection/index:inspect`,
        { method: 'POST', body: JSON.stringify({ inspectionUrl: url, siteUrl: PROPERTY, languageCode: 'en-US' }) });
      return classify(body, url);
    },
    /**
     * まとめて検査する。1ページだけの失敗は { ok: false } として残し、上限・権限・時間切れ・
     * 連続の失敗では残りを始めずに止める（止めた理由は stop。始めなかったページは results に入らない）。
     */
    async inspectAll(pages, { maxStreak = 30 } = {}) {
      const results = new Map(); let index = 0, streak = 0, stop = null;
      const lane = async () => {
        while (!stop && index < pages.length) {
          const page = pages[index++];
          try {
            const seen = await this.inspect(page.url);
            results.set(page.path, seen);
            streak = seen.ok ? 0 : streak + 1;
          } catch (error) {
            if (['server_error', 'rejected', 'transport'].includes(error.code)) { results.set(page.path, { ok: false, why: error.code }); streak++; }
            else stop ??= error.code ?? 'unexpected';
          }
          if (streak >= maxStreak) stop ??= 'unstable';
        }
      };
      await Promise.all(Array.from({ length: lanes }, lane));
      return { results, stop };
    },
  };
}

/** sitemaps.list の応答 → 公開してよい数だけ。件数は文字列（int64）で返る。一覧に無い物は 0 ではなく null（わからない）。 */
export function summarizeSitemaps(list, pages) {
  const local = new Map([[INDEX, null]]);
  for (const page of pages) local.set(page.map, (local.get(page.map) ?? 0) + 1);
  const integer = value => (/^\d{1,9}$/.test(String(value ?? '')) ? Number(value) : null);
  const byPath = new Map(list.map(s => [s?.path, s]));
  return [...local].map(([name, count]) => {
    const s = byPath.get(`${ORIGIN}/${name}`), web = s?.contents?.find?.(c => /^web$/i.test(c?.type ?? ''));
    return { name, listed: Boolean(s), local: count, submitted: integer(web?.submitted), errors: s ? integer(s.errors) ?? 0 : null,
      downloaded: /^\d{4}-\d{2}-\d{2}/.test(s?.lastDownloaded ?? '') ? s.lastDownloaded.slice(0, 10) : null };
  });
}
