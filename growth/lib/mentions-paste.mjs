// 固定6語の観測（growth/data/mentions/）を、AI を使わずに人が行うための中身。検索も通信もしない。
// 人が自分のブラウザで検索した画面を貼り付けると、題名と URL だけを取り出して、いつもの記録の形にする。
// ブラウザの中（growth/scripts/mentions-paste-tool.mjs が作る1枚の HTML）と試験で同じ物を動かすため、import を持たない。

/** この経路の名前。経路が違う回どうしは比べない。 */
export const ROUTE = 'Google Search web results pasted by a person from their own signed-in browser window (may be personalized); unquoted query; first page only';
export const MIN_RESULTS = 5; // 2026-09-13 以降の実績は最少9件
export const MAX_URL = 2000; // 過去の記録でいちばん長い URL は232字
export const MAX_GAP_DAYS = 10; // check-mentions.mjs と同じ（試験で照合する）

/** 検索語の照合。check-mentions.mjs と同じゆるめ方。 */
export const normalizeQuery = (s) => String(s).replace(/["“”\s]/g, '').toLowerCase();
/** 貼った画面の検索語の照合。Google が「simplememofast」を「simple memo fast」に直した画面を見分けるため、空白は残す。 */
const words = (s) => String(s).replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** 過去の記録には、日本語のままの URL と %XX の URL が混ざる。比べるときだけ表記をそろえる。 */
export const urlKey = (u) => {
  let href; try { href = new URL(u).href; } catch { return String(u); }
  try { return decodeURIComponent(href); } catch { return href; }
};

// ---- 取り出し ----

// Google の中のページは採らない。ログインした画面には、本人のメール・予定・ドライブの物が出ることがあり、記録は公開される。
// だれでも見られると分かっている所だけ、ふつうの検索結果として扱う。
const GOOGLE = /(^|\.)google(\.[a-z]{2,3}){1,2}$|(^|\.)(googleadservices|googlesyndication|googleusercontent|gstatic|doubleclick)\.(com|net)$/i;
const PUBLIC_GOOGLE = /^(play|support|developers|cloud|workspace|sites|store|books|scholar|patents|chromewebstore|blog|ai)\.google\.com$/i;
const inGoogle = (host) => GOOGLE.test(host) && !PUBLIC_GOOGLE.test(host);
const TRACKING = /^(srsltid|ved|usg|sa|sca_esv|sxsrf|ei|gclid|gbraid|wbraid|fbclid|utm_[a-z]+)$/i;
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (all, e) => {
  if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? all;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
/** 1行・300字まで（growth/data/mentions/README.md の決まり）。画面に見えない文字と制御文字は空白にする。 */
const oneLine = (html) => [...decode(html.replace(/<[^>]*>/g, ' ')).replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ').trim()].slice(0, 300).join('');
const attribute = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? decode(m[1] ?? m[2]) : null;
};
const parse = (href) => { try { return new URL(href, 'https://www.google.com'); } catch { return null; } };

/** 検索結果のリンク先。Google 自身・広告・http(s) 以外は null。 */
function destination(link) {
  let u = link;
  if (inGoogle(u.hostname)) {
    if (u.pathname !== '/url') return null;
    try { u = new URL(u.searchParams.get('q') || u.searchParams.get('url')); } catch { return null; }
  }
  if (!/^https?:$/.test(u.protocol) || inGoogle(u.hostname) || u.username || u.password) return null;
  u = new URL(u.href);
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.href;
}

/**
 * 貼り付けた HTML から、見出し（h3）を囲むリンクだけを採る。AI の概要・「他の人はこちらも質問」・画像・広告は落ちる。
 * アカウント名・メール・現在地の文は、見出しでもリンク先でもないので残らない。
 *
 * asked  = その画面が実際に調べた語。上の「画像」などのタブから読む（関連する検索や言い換えの提案には、別の語が入っている）
 * hidden = 行き先が暗号化された結果の数。Google はログインしていない画面で、リンクを /goto?url=… に変える（2026-08 ごろから）
 * long   = URL が長すぎて外した数。more = 次のページへのリンクがあるか（無ければ、途中までの選択かもしれない）
 */
export function extract(html) {
  const rows = [], seen = new Set(), page = { rows, asked: null, hidden: 0, long: 0, more: false };
  for (const [, tag, inner] of String(html).matchAll(/<a((?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = attribute(tag, 'href'), link = href === null ? null : parse(href);
    if (!link) continue;
    const own = inGoogle(link.hostname), q = link.searchParams;
    if (own && link.pathname === '/search') {
      if (q.get('q') && (q.has('udm') || q.has('tbm'))) page.asked ??= oneLine(q.get('q'));
      if (q.has('start')) page.more = true;
    }
    if (/\sdata-(rw|pcu|text-ad)\s*=/i.test(tag)) continue; // 広告
    const title = oneLine(/<h3\b[^>]*>([\s\S]*?)<\/h3\s*>/i.exec(inner)?.[1] ?? '');
    if (!title) continue;
    if (own && link.pathname === '/goto') { page.hidden++; continue; }
    const url = destination(link);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    if (url.length > MAX_URL) page.long++; else rows.push({ title, url });
  }
  return page;
}

/**
 * この貼り付けを記録に使えない理由。空なら使える。others はほかの語の取り出し結果。
 * page.few は、結果が本当に少ないことを人が画面で確かめた印。
 */
export function pasteProblems(query, page, others = []) {
  const problems = [], ids = (p) => p.rows.map((r) => r.url).sort().join('\n');
  if (page.hidden) problems.push(`行き先の URL が隠れた結果が${page.hidden}件ある。Google にログインしていないと隠れるので、ふだんのウィンドウでログインしてから検索し直す。それでも隠れるときは、手順書 4-1 の「手で作る」へ`);
  if (!page.asked) problems.push('調べた語を読めない。検索結果の画面を、上の「画像」などのタブも含めて全部選び、コピーし直す');
  else if (words(page.asked) !== words(query)) problems.push(`「${page.asked}」の結果が貼られている。Google が語を直していたら、画面の「元の検索キーワード」を押してからコピーし直す`);
  if (!page.hidden && page.rows.length < MIN_RESULTS && !page.few) problems.push(`検索結果が${page.rows.length}件しか読めない。画面全体を選んでコピーし直す`);
  if (page.rows.length && others.some((o) => ids(o) === ids(page))) problems.push('ほかの検索語と同じ結果が貼られている');
  return problems;
}

// ---- 分類 ----

const OWN = [
  [/(^|\.)simplememofast\.com$/, /./], [/(^|\.)simplememo-596\.pages\.dev$/, /./],
  [/^apps\.apple\.com$/, /\/id6758438948(?:[/?]|$)/], [/(^|\.)prtimes\.jp$/, /\.000182412\.html/],
  [/^(x|twitter)\.com$/, /^\/simplememofast(?:[/?]|$)/i], [/^note\.com$/, /^\/simplememo(?:[/?]|$)/], [/^zenn\.dev$/, /^\/simplememo(?:[/?]|$)/],
  [/^dev\.to$/, /^\/simple_memo(?:[/?]|$)/], [/(^|\.)hatena\.ne\.jp$/, /\/simplememofast(?:[/?]|$)/], [/^speakerdeck\.com$/, /^\/simplememo(?:[/?]|$)/],
  [/^www\.producthunt\.com$/, /\/simple-memo-captio-style/], [/^alternativeto\.net$/, /\/simple-memo--captio-style/],
];
/**
 * 最初の分類。mention=言及、comparison=比較・競合などの参照面。us=自社に関係するか。
 * 前に見た URL は、そのときの分類を引き継ぐ。初めての URL は、人が画面で確かめて直す（題名だけで自社と決めない）。
 */
export function classify(query, url, known) {
  const before = known[urlKey(url)];
  if (before) return { kind: before.kind, us: before.us, basis: 'history' };
  const u = new URL(url), at = urlKey(u.origin + u.pathname + u.search).slice(u.origin.length);
  if (OWN.some(([host, path]) => host.test(u.hostname) && path.test(at))) return { kind: 'mention', us: true, basis: 'own' };
  return { kind: normalizeQuery(query) === 'simplememofast' ? 'mention' : 'comparison', us: false, basis: 'new' };
}

// ---- 過去の記録 ----

const items = (q) => [...(q.new_mentions ?? []).map((r) => ({ url: r.url, kind: 'mention', us: r.mentions_us === true })),
  ...(q.competitor_listicles ?? []).map((r) => ({ url: r.url, kind: 'comparison', us: r.includes_us === true }))];
const routeOf = (s) => s.queries?.[0]?.search_observation?.search_route ?? null;

/** 日付順の記録から、道具に持たせる分だけを取り出す。 */
export function summarize(snapshots) {
  const known = {};
  for (const s of snapshots) for (const { url, kind, us } of s.queries.flatMap(items)) {
    const k = urlKey(url);
    known[k] = { kind, us, first: known[k]?.first ?? s.date, last: s.date };
  }
  const brief = (s) => (s ? { date: s.date, queries: s.queries.map((q) => ({ q: q.q, urls: [...new Set(items(q).map((r) => urlKey(r.url)))] })) } : null);
  return { known, previous: brief(snapshots.at(-1)), sameRoute: brief(snapshots.filter((s) => routeOf(s) === ROUTE).at(-1)) };
}

// ---- 記録を作る ----

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400e3);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const CONTEXT = {
  history: (r) => `過去のURL完全一致記録の分類（${r.us ? '自社/自社発信に関連' : r.kind === 'mention' ? '自社とは無関係・同名/類似名の別物など' : '関連する比較・競合/参照面'}）を引き継ぐ。タイトル・URLのみで本文は未確認。`,
  own: () => '今回初観測。URLが自社のサイト・アカウント・配布ページの決まった形に一致。タイトル・URLのみで本文は未確認。',
  new: (r) => `今回初観測。人がタイトルとURLを見て「${r.us ? '自社/自社発信に関連' : r.kind === 'mention' ? '自社とは無関係・同名/類似名の別物など' : '関連する比較・競合/参照面'}」と分類。本文は未確認（falseは非掲載の断定ではない）。`,
};

/** 何日空いたか。上限を超えたら、人の書いた理由つきの行（gaps.json の acknowledged に足す）を返す。 */
export function gapFor(history, date, why) {
  const days = daysBetween(history.previous.date, date);
  if (days <= MAX_GAP_DAYS) return null;
  if (!String(why ?? '').trim()) throw new Error(`前回から${days}日空いた。上限${MAX_GAP_DAYS}日を超えた理由を書く`);
  return { from: history.previous.date, to: date, days, why: String(why).replace(/\s+/g, ' ').trim() };
}

/** pages は [{ q, more, few, rows: [{ title, url, kind, us, basis }] }]。from・to は貼り付けた最初と最後の時刻（UTC の ISO）。 */
export function buildSnapshot({ pages, queries, history, from, to }) {
  const date = to.slice(0, 10), { previous, sameRoute, known } = history;
  if (JSON.stringify(pages.map((p) => p.q)) !== JSON.stringify(queries)) throw new Error('6つの検索語がそろっていない');
  if (Date.parse(to) - Date.parse(from) > 86400e3) throw new Error('最初の貼り付けから1日以上たっている。6つとも貼り直す');
  if (daysBetween(previous.date, date) < 1) throw new Error(`${previous.date} の記録がもうある。日付は UTC で付けるので、日本時間の朝9時を過ぎてから、画面を貼り直して作る`);
  const base = sameRoute ?? previous, limit = sameRoute ? null : `前回（${previous.date}）は検索の経路が違う。順位・新規掲載・増減の比較には使えない。`;
  const out = pages.map(({ q, rows, more, few }, i) => {
    const row = (r, j) => ({ title: r.title, url: r.url, verified: false, context: CONTEXT[r.basis](r),
      observation: { body_scope: 'search_metadata_only', published_date: null, new_publication_verified: false },
      [r.kind === 'mention' ? 'mentions_us' : 'includes_us']: r.us, search_result_evidence_key: `search_${i}_${j}`,
      already_observed: Boolean(known[urlKey(r.url)]), first_observed_date: known[urlKey(r.url)]?.first ?? date, last_previously_observed_date: known[urlKey(r.url)]?.last ?? null });
    const made = rows.map((r, j) => [r.kind, row(r, j)]), of = (kind) => made.filter(([k]) => k === kind).map(([, r]) => r);
    return { q, new_mentions: of('mention'), competitor_listicles: of('comparison'),
      search_observation: { query_complete: true, returned_result_headers: rows.length, retained_result_headers: rows.length, retention_limit: null,
        complete_search_inventory: false, raw_response_saved: false, next_page_link_seen: Boolean(more), ...(few ? { few_results_confirmed_by_person: true } : {}),
        search_route: ROUTE, ...(limit ? { comparable_with_previous: false, comparison_limit: limit } : {}),
        checked_window_utc: { from, to } } };
  });
  const urls = (page) => new Set(page.rows.map((r) => urlKey(r.url)));
  const all = new Set(pages.flatMap((p) => [...urls(p)])), before = new Set(base.queries.flatMap((q) => q.urls)), same = [...all].filter((u) => before.has(u)).length;
  const each = pages.map((p) => { const old = new Set(base.queries.find((q) => normalizeQuery(q.q) === normalizeQuery(p.q))?.urls), now = urls(p); return `「${p.q}」${[...now].filter((u) => old.has(u)).length}/${now.size}`; });
  const total = pages.reduce((n, p) => n + p.rows.length, 0), fresh = [...all].filter((u) => !known[u]).length;
  return { date,
    note: `固定6クエリを、人が自分のふだんのブラウザの Google 検索（引用符なし・1ページ目だけ）で調べ、画面を貼り付けて取り出した計${total}件のタイトルとURLを記録した（${from}〜${to} UTC）。AI は使っていない。ログインした画面なので、本人向けの並びが混ざりうる。`
      + '取り出しは機械の規則で、広告・画像・Google 自身のリンクと、見出しの無いリンクを除いた。どのページの本文も開いておらず、全項目 verified=false・body_scope=search_metadata_only。next_page_link_seen=false の語は、画面を途中までしか選べていない可能性がある。'
      + '分類は、過去の記録とURLが完全一致するものは直近の分類を引き継ぎ、初めてのURLは人がタイトルとURLを見て決めた。mentions_us=false と includes_us=false は未確認を示し、不掲載の断定ではない。'
      + `new_mentions は今回観測の項目名で、新規公開・新規獲得を意味しない。検索順位・流入・因果効果を認定しない。${limit ?? `比べる相手は、同じ経路の直近の ${base.date}。`}日付は UTC。`,
    queries: out,
    diff_from_last: `前回 ${previous.date} から${daysBetween(previous.date, date)}日後。${sameRoute ? `同じ経路の直近は ${base.date}。` : '検索の経路が前回と違うため、同一条件の増減比較は不可。'}`
      + `返却は計${total}件・重複を除いて${all.size}URL。${base.date} の${before.size}URLとの完全一致は${same}URL（${each.join('・')}）、今回だけは${all.size - same}URL、${base.date} だけは${before.size - same}URL。`
      + `全スナップショットとの完全一致では${fresh}URLが今回初観測。本文は読んでおらず、言及の増減・掲載の開始/終了・検索順位の変化は示さない。`,
    actions_suggested: ['検索ヒットだけで掲載依頼や施策化はしない。過去投稿の表記訂正・外部掲載依頼・メール送信は行わない。',
      `次の観測は ${addDays(date, 7)} を目安に行う。${addDays(date, MAX_GAP_DAYS + 1)} 09:00 JST までに次が無いと、検査が落ちてサイトの更新が止まる。`] };
}
