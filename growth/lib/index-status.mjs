/**
 * 登録状態の検査（.github/workflows/index-status.yml）の判定だけを集めたもの。
 * 通信・ファイル・時計には触らない。通信は index-status-api.mjs、リポジトリの読み取りは
 * index-status-site.mjs、手順は growth/scripts/index-status.mjs、読み方は docs/ops/index-status.md。
 *
 * - 登録されているかは URL Inspection API の verdict だけで決める（PASS が登録済み）。coverageState は
 *   画面の文言で、公式の一覧が無い。内訳にだけ使い、知らない文言は other にして件数を出す。
 * - 読めなかったページは「変化」にも「未登録」にも数えない。前回の行をそのまま残す。
 * - ページごとの結果は公開しない（Google APIs Terms 5(e)）。Issue・サマリ・ログに出してよいのは
 *   publicReport() が返す件数だけ。ページ名の入る物は暗号化した成果物にだけ入れる。
 */
import crypto from 'node:crypto';

const fail = code => Object.assign(new Error(code), { code });

export const REPO = 'simplememofast/simplememo';
export const WORKFLOW = '.github/workflows/index-status.yml';
export const STOP_ROUTE = 'index-status';
export const ORIGIN = 'https://simplememofast.com';
export const PROPERTY = 'sc-domain:simplememofast.com'; // seo-daily.yml の GSC_PROPERTY と同じ
export const RETENTION_DAYS = 90;
export const STATE_FILE = 'state.enc.json';
export const DETAIL_FILE = 'detail.enc.json';
export const SUMMARY_FILE = 'summary.json';

export const LIMITS = Object.freeze({
  // 公式の上限は1サイト 2,000件/日（webmaster-tools/limits）。数え直す時刻は公表されておらず、太平洋時間の0時とも、
  // 過去24時間とも言われる。どちらでも超えないよう、続く2日を足しても 2,000 に収まる数で止める。
  daily: 950,       // 1日に選ぶページ
  calls: 1000,      // 再試行と見直しを含めた1日の呼び出し
  cycleDays: 7,     // 登録済みのページを一巡する日数
  recheck: 200,     // 同じ回の最後に見直す件数
  massFloor: 20,    // 一度にこれ以上（かつ下の割合以上）外れたら、次の日にもう一度確かめるまで確定しない
  massRate: 0.05,
  massAgain: 4,     // 多く外れた後の続きの間は、7日に外れた数が知らせたときのこの倍になる日だけを、新しい出来事とみなす
  okRate: 0.9,      // 予定のこの割合を読めなければ「一部だけ」として落とす
  eventDays: 90,
  historyDays: 120,
  youngDays: 28,    // 公開からこの日数は、未登録でも待つ
  waitDays: 14,     // Google 側の待ちは、同じ区分がこの日数続いてから候補に出す
});

/** 停止スイッチ（data/emergency-stop.json）。経路が無い台帳は、止めたい日に止まらないので落とす。 */
export function routeStop(doc, route = STOP_ROUTE) {
  const agent = doc?.agents?.[route];
  if (typeof doc?.stopped !== 'boolean' || typeof agent?.stopped !== 'boolean') throw fail('stop_route_missing');
  return doc.stopped ? { stopped: true, scope: 'global' } : agent.stopped ? { stopped: true, scope: route } : { stopped: false, scope: null };
}

const DAY = 86_400_000;
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
export const jstDay = now => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
export const jstMinute = now => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
/** 呼び出し回数を数える日付（太平洋時間）。 */
export const quotaDay = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles',
  year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

// ---- 区分 ----

export const CLASSES = Object.freeze({
  indexed: '登録済み',
  discovered: '検出のみ（まだ読まれていない）',
  crawled: '読まれたが未登録',
  unknown: 'Google がまだ知らない',
  alternate: '別のページの代わりとして扱われた',
  dup_google: 'Google が別の正規URLを選んだ',
  dup_nouser: '重複（正規URLの指定なしと判断された）',
  noindex: 'noindex と判断された',
  robots: 'robots.txt で拒否と判断された',
  redirect: 'リダイレクトと判断された',
  fetch_error: '取得エラー',
  other: '知らない区分',
});
/** サイト側の設定と食い違う区分。サイトマップの全ページは index 可・自分が正規URLなので、出たらすぐ見る。 */
export const TECHNICAL = Object.freeze(['noindex', 'robots', 'redirect', 'fetch_error']);
export const CANONICAL = Object.freeze(['alternate', 'dup_google', 'dup_nouser']);
/** Google 側の待ち。日数がたつまで人の作業にしない。 */
export const WAITING = Object.freeze(['discovered', 'crawled', 'unknown']);

const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase()
  .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019\u201c\u201d"`]/g, "'").replace(/\s+/g, ' ').trim();
const COVERAGE = new Map(Object.entries({
  'submitted and indexed': 'indexed',
  'indexed, not submitted in sitemap': 'indexed',
  'indexed, though blocked by robots.txt': 'indexed',
  'discovered - currently not indexed': 'discovered',
  'crawled - currently not indexed': 'crawled',
  'url is unknown to google': 'unknown',
  'page with redirect': 'redirect',
  "excluded by 'noindex' tag": 'noindex',
  'alternate page with proper canonical tag': 'alternate',
  'duplicate, google chose different canonical than user': 'dup_google',
  'duplicate, submitted url not selected as canonical': 'dup_google',
  'duplicate without user-selected canonical': 'dup_nouser',
  'blocked by robots.txt': 'robots',
  'not found (404)': 'fetch_error',
  'soft 404': 'fetch_error',
  'server error (5xx)': 'fetch_error',
  'redirect error': 'fetch_error',
  'blocked due to unauthorized request (401)': 'fetch_error',
  'blocked due to access forbidden (403)': 'fetch_error',
  'blocked due to other 4xx issue': 'fetch_error',
}));
const FETCH_FAILED = new Set(['SOFT_404', 'NOT_FOUND', 'ACCESS_DENIED', 'SERVER_ERROR', 'REDIRECT_ERROR',
  'ACCESS_FORBIDDEN', 'BLOCKED_4XX', 'INTERNAL_CRAWL_ERROR', 'INVALID_URL']);

/** URL の指紋。書き方の違い（%E3… と日本語）は同じ物とみなす。 */
export function urlMark(value) {
  let text = value;
  try { const u = new URL(value); text = u.origin + decodeURIComponent(u.pathname) + u.search; } catch { /* URL として読めない値は、そのまま指紋にする */ }
  return `!${sha256(text).slice(0, 12)}`;
}
/** 正規URL: '=' は自分、それ以外は指紋だけ（第三者が選べる文字列を残さない。どのページかは報告を作るときに引く）。 */
function canonicalMark(value, url) {
  if (typeof value !== 'string' || !value) return null;
  const mark = urlMark(value);
  return mark === urlMark(url) ? '=' : mark;
}

/**
 * 応答1件 → { ok: false, why } か { ok: true, cls, blocked, cov, gcanon, crawled }。
 * blocked は「登録に残っているが robots.txt で拒否」。Google の文言（cov）は、知らない区分のときだけ残す。
 */
export function classify(body, url) {
  const r = body?.inspectionResult?.indexStatusResult;
  if (!r || typeof r !== 'object') return { ok: false, why: 'no_result' };
  if (typeof r.verdict !== 'string' || r.verdict === 'VERDICT_UNSPECIFIED') return { ok: false, why: 'no_verdict' };
  const text = COVERAGE.get(normalize(r.coverageState));
  let cls = 'other';
  if (r.verdict === 'PASS') cls = 'indexed';
  else if (text && text !== 'indexed') cls = text;
  else if (['BLOCKED_BY_META_TAG', 'BLOCKED_BY_HTTP_HEADER'].includes(r.indexingState)) cls = 'noindex';
  else if (r.robotsTxtState === 'DISALLOWED') cls = 'robots';
  else if (FETCH_FAILED.has(r.pageFetchState)) cls = 'fetch_error';
  const cov = String(r.coverageState ?? '');
  return {
    ok: true, cls, blocked: cls === 'indexed' && r.robotsTxtState === 'DISALLOWED',
    cov: cls !== 'other' ? null : /^[A-Za-z0-9 ,.'()/:‘’–-]{1,100}$/.test(cov) ? cov : '(想定外の値)',
    gcanon: canonicalMark(r.googleCanonical, url),
    crawled: /^\d{4}-\d{2}-\d{2}T/.test(r.lastCrawlTime ?? '') ? r.lastCrawlTime.slice(0, 10) : null,
  };
}

/** 前回の行と今回の結果の違い。初めての検査は基準であって、変化ではない。 */
export function changeKinds(row, seen) {
  if (!row.checked) return [];
  const kinds = [];
  if (row.cls === 'indexed' && seen.cls !== 'indexed') kinds.push('lost');
  else if (row.cls !== 'indexed' && seen.cls === 'indexed') kinds.push('gained');
  else if (row.cls !== seen.cls) kinds.push('moved');
  // 未登録になると正規URLの項目ごと消える。片方に無いときは「変わった」に数えない。
  if (row.gcanon && seen.gcanon && row.gcanon !== seen.gcanon) kinds.push('canonical');
  return kinds;
}
/** 同じ回にもう一度見る行。前の日に外れて見えた行（pend）は、今日も外れていれば2回目なので見直さない。 */
export const needsRecheck = (row, seen) => seen.ok && !(row.pend && seen.cls !== 'indexed')
  && changeKinds(row, seen).some(k => k === 'lost' || k === 'canonical');

// ---- 状態（前回までの記録） ----

export const STATE_SCHEMA = 1;
const COLUMNS = ['path', 'first', 'pub', 'cls', 'since', 'checked', 'crawled', 'gcanon', 'blocked', 'cov', 'fails', 'pend', 'pcls'];
const EMPTY_ROW = Object.freeze({ first: null, pub: null, cls: null, since: null, checked: null, crawled: null,
  gcanon: null, blocked: false, cov: null, fails: 0, pend: null, pcls: null });
export const blankRow = (path, first = null) => ({ path, ...EMPTY_ROW, first });

/** 成果物の大きさは誰でも読める。1ページの変化が長さに出ないよう、後ろを空白で埋めて粗い単位にそろえる。 */
const STATE_UNIT = 512 * 1024;
export function encodeState({ rows, ...head }) {
  const list = [...rows.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const text = JSON.stringify({ ...head, schema: STATE_SCHEMA, property: PROPERTY, columns: COLUMNS,
    rows: list.map(row => COLUMNS.map(c => row[c] ?? null)) });
  return text + ' '.repeat((STATE_UNIT - Buffer.byteLength(text) % STATE_UNIT) % STATE_UNIT);
}

/** 形が違う記録は読まない。黙って基準を作り直すと、その日の「外れた」が全部消える。 */
export function decodeState(text) {
  const doc = JSON.parse(text);
  if (doc.schema !== STATE_SCHEMA || doc.property !== PROPERTY || JSON.stringify(doc.columns) !== JSON.stringify(COLUMNS)
    || !Array.isArray(doc.rows) || !doc.rows.length || !Array.isArray(doc.events) || !Array.isArray(doc.history)) throw fail('state_invalid');
  const rows = new Map();
  for (const cells of doc.rows) {
    if (!Array.isArray(cells) || cells.length !== COLUMNS.length || typeof cells[0] !== 'string' || rows.has(cells[0])) throw fail('state_invalid');
    const row = Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i]]));
    if ([row.cls, row.pcls].some(c => c !== null && !Object.hasOwn(CLASSES, c))) throw fail('state_invalid');
    rows.set(row.path, row);
  }
  const { columns, ...rest } = doc;
  return { ...rest, rows };
}

/**
 * 記録の暗号化。鍵は、同じ段で使う Google の鍵から HKDF で作る（新しい secret を増やさない）。
 * Google の鍵を取り替えると前回の記録は読めなくなる。そのときは kid が変わるので、壊れた記録とは区別できる。
 */
export function stateKey(credentials) {
  const secret = credentials?.private_key;
  if (typeof secret !== 'string' || !secret.includes('PRIVATE KEY')) throw fail('credential_unavailable');
  const derive = (info, length) => Buffer.from(crypto.hkdfSync('sha256', secret, 'simplememo-index-status', info, length));
  return { key: derive('state-key-v1', 32), kid: derive('state-id-v1', 8).toString('hex') };
}
const AAD = Buffer.from('simplememo-index-status-state-v1');
export function sealState(text, { key, kid }) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { version: 1, algorithm: 'HKDF-SHA256+A256GCM', kid, iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
export function openState(envelope, { key, kid }) {
  if (envelope?.version !== 1 || envelope.algorithm !== 'HKDF-SHA256+A256GCM' || !/^[a-f0-9]{16}$/.test(envelope.kid ?? '')) throw fail('state_invalid');
  if (envelope.kid !== kid) throw fail('state_key_changed');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'), { authTagLength: 16 });
    decipher.setAAD(AAD); decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
  } catch { throw fail('state_invalid'); }
}

// ---- 今日の対象 ----

/**
 * 順番: 確認待ちと未検査 → 登録済みの一巡の分（cycleDays で一巡） → 毎日見る分（未登録・検索に出た記録が無い・robots.txt で拒否）。
 * 一巡の分を先に取るので、未登録が増えても、登録済みのページが外れたことに気づける。
 * どれも検査日が古い順、同じ日ならパスのハッシュ順。乱数も曜日も使わないので、休んだ日の分は翌日に先へ来る。
 * 選んだ中で、前の回に読めなかったページは最後に、失敗の少ない順で見る。いつも読めないページが先に並ぶと、続けて失敗したと見て
 * 毎日そこで止まり、一度だけ失敗したページまで順番が来ない。
 */
export function selectTargets({ pages, rows, today, room, cycleDays = LIMITS.cycleDays }) {
  const list = pages.map(page => {
    const row = rows.get(page.path), checked = row?.checked ?? '';
    const rank = row?.pend ? 0 : !checked ? (page.shown ? 2 : 1) : row.cls !== 'indexed' || row.blocked || !page.shown ? 3 : 9;
    // 今日「確認待ち」にした行は、同じ日の再実行では見直さない（別の日にもう一度外れて初めて確定する）。
    return { path: page.path, checked, rank, fails: row?.fails ?? 0, done: checked === today || row?.pend === today, order: sha256(page.path) };
  });
  const order = (a, b) => a.rank - b.rank || (a.checked < b.checked ? -1 : a.checked > b.checked ? 1 : 0) || (a.order < b.order ? -1 : 1);
  const open = list.filter(x => !x.done).sort(order), cycle = list.filter(x => x.rank === 9);
  const first = open.filter(x => x.rank < 3), turn = open.filter(x => x.rank === 9), daily = open.filter(x => x.rank === 3);
  const overdue = turn.filter(x => daysBetween(x.checked, today) >= cycleDays).length;
  const quota = Math.max(overdue, Math.ceil(cycle.length / cycleDays) - (cycle.length - turn.length), 0);
  const wanted = [...first, ...turn.slice(0, quota), ...daily], chosen = wanted.slice(0, Math.max(0, room));
  return { targets: chosen.sort((a, b) => a.fails - b.fails).map(x => x.path), wanted: wanted.length }; // 失敗の数が同じなら、上の順のまま
}

// ---- 今日の結果を記録へ重ねる ----

/** 続いた日数の数え方。待ちの区分どうし（検出のみ ⇄ まだ知らない）の行き来では、数え直さない。 */
const stage = cls => (WAITING.includes(cls) ? 'waiting' : cls);

/**
 * 「外れた」は2回見て決める。2回目は同じ回の最後の見直しで、それができなければ次の日（pend に日付、pcls に見えた区分を残す）。
 * 一度に多く外れた日（waiting）は、見直しても同じでも確定せず、次の日まで待つ。次の日も多くが外れていたら「一度に多く外れた」とし、
 * 最後に多かった日（mass.day）から一巡するまでは、その続き（after）とみなす。毎日「待つ」と「確定」を行き来しない。
 * 続きの間でも、この7日に外れた数が知らせたとき（mass.lost）の4倍になる日は、新しい出来事として次の日まで待つ。
 * 同じ出来事なら、一巡する間に増えるのは3倍半ほどまで。小さな事故の後の大きな事故や、Google の1日だけの誤りを見落とさない。
 * 見直しが動かずに確認待ちになっただけの日は、数が少なければ「多い」とは言わない。
 * 読めなかった行と、見直して結果が揺れた行は進めない（検査日も変えない。翌日、古い順で先に選ばれる）。
 * lately は、今日より前の6日に外れた数。
 */
export function settle({ rows, pages, results, rechecks = new Map(), today, mass = null, waiting = false, lately = 0 }) {
  const started = rows.size > 0, next = new Map(), events = [], losses = [];
  const run = { ok: 0, failed: 0, unconfirmed: 0, held: 0, confirmed: 0 };
  let compared = 0, lost = 0;
  const apply = (row, seen, kinds) => {
    if (kinds.length) events.push({ d: today, p: row.path, k: kinds, f: row.cls, t: seen.cls, fd: row.checked });
    if (kinds.includes('lost')) lost++;
    if (stage(row.cls) !== stage(seen.cls)) row.since = today;
    Object.assign(row, { cls: seen.cls, blocked: seen.blocked, cov: seen.cov, crawled: seen.crawled, gcanon: seen.gcanon, checked: today, pend: null, pcls: null });
  };
  for (const page of pages) {
    const row = { ...(rows.get(page.path) ?? blankRow(page.path, started ? today : null)) };
    row.pub = page.pub ?? row.pub;
    next.set(page.path, row);
    const first = results.get(page.path);
    if (!first) continue;
    if (!first.ok) { run.failed++; row.fails++; continue; }
    run.ok++; row.fails = 0;
    if (first.cls === 'indexed') Object.assign(row, { pend: null, pcls: null }); // 登録済みと読めた。正規URLだけが違うときの見直しは、下で決める
    if (row.cls === 'indexed') compared++;
    if (!needsRecheck(row, first)) {
      if (row.pend && first.cls !== 'indexed') run.confirmed++; // 別の日にも外れていた
      apply(row, first, changeKinds(row, first));
      continue;
    }
    const gone = first.cls !== 'indexed' && row.cls === 'indexed';
    const again = rechecks.get(page.path), seen = again?.ok ? again : first, kinds = changeKinds(row, seen);
    if (again?.ok && !kinds.length) { run.unconfirmed++; apply(row, again, []); continue; } // 見直すと前回と同じ
    const same = again?.ok && (gone ? again.cls !== 'indexed' : again.cls === first.cls && again.gcanon === first.gcanon);
    if (gone && (same || !again?.ok)) losses.push([row, seen, kinds, same]);
    else if (same) apply(row, seen, kinds);
    else run.unconfirmed++;
  }
  const limit = Math.max(LIMITS.massFloor, Math.ceil(compared * LIMITS.massRate)), begun = waiting && run.confirmed >= LIMITS.massFloor;
  const after = mass !== null && daysBetween(mass.day, today) < LIMITS.cycleDays;
  const many = !begun && losses.length >= limit && (!after || lately + lost + losses.length >= mass.lost * LIMITS.massAgain);
  for (const [row, seen, kinds, sure] of losses) {
    if (sure && !many) apply(row, seen, kinds);
    else { Object.assign(row, { pend: today, pcls: seen.cls }); run.held++; }
  }
  const pending = [...next.values()].filter(r => r.pend).length;
  return { rows: next, events, run, pending,
    mass: begun ? { day: today, lost: lately + lost } : after ? { ...mass, day: lost >= limit ? today : mass.day } : null,
    alarm: begun ? 'confirmed' : many || (waiting && pending >= LIMITS.massFloor) ? 'waiting' : after ? 'after' : null };
}

export function tally(rows) {
  const counts = Object.fromEntries(Object.keys(CLASSES).map(c => [c, 0]));
  let checked = 0;
  for (const row of rows.values()) if (row.checked) { checked++; counts[row.cls]++; }
  return { total: rows.size, checked, counts };
}

/** 記録に今日の1行を足す。同じ日にもう一度動いたら置き換える。 */
export function appendHistory(history, rows, today) {
  const { total, checked, counts } = tally(rows);
  return [...history.filter(h => h.d !== today && daysBetween(h.d, today) < LIMITS.historyDays), { d: today, total, checked, indexed: counts.indexed }];
}
export const keepEvents = (events, today) => events.filter(e => daysBetween(e.d, today) < LIMITS.eventDays);
export const lastWeek = (events, today) => events.filter(e => daysBetween(e.d, today) < 7);

// ---- 人が見るページ ----

/** held は触ってはいけないページ（測定中と料金記事）。候補には出さず、件数だけ残す。食い違いだけは、どのページでも出す。 */
export function reviewList({ rows, facts, held, today }) {
  const out = { technical: [], candidates: [], young: 0, waiting: 0, measuring: 0 };
  for (const row of rows.values()) {
    if (!row.checked || (row.cls === 'indexed' && !row.blocked)) continue;
    const fact = facts.get(row.path) ?? {}, born = row.pub ?? row.first;
    const item = { path: row.path, cls: row.cls, blocked: row.blocked, stay: row.blocked ? null : daysBetween(row.since, today), pub: born, links: fact.links ?? null,
      chars: fact.chars ?? null, shown: fact.shown ?? null, crawled: row.crawled, gcanon: row.gcanon, held: held.has(row.path) };
    if (row.blocked || TECHNICAL.includes(row.cls)) { out.technical.push(item); continue; }
    if (item.held) out.measuring++;
    else if (born && daysBetween(born, today) < LIMITS.youngDays) out.young++;
    else if (WAITING.includes(row.cls) && item.stay < LIMITS.waitDays) out.waiting++;
    else out.candidates.push(item);
  }
  const rank = Object.keys(CLASSES);
  const order = (a, b) => rank.indexOf(a.cls) - rank.indexOf(b.cls) || b.stay - a.stay || (a.path < b.path ? -1 : 1);
  out.technical.sort(order); out.candidates.sort(order);
  return out;
}

// ---- 報告 ----

export const LANGUAGES = Object.freeze({ ja: '日本語', en: '英語', 'zh-Hans': '中国語（簡体字）', 'zh-Hant': '中国語（繁体字）', ko: '韓国語',
  es: 'スペイン語', 'pt-BR': 'ポルトガル語', id: 'インドネシア語', ar: 'アラビア語', tr: 'トルコ語' });
const KINDS = Object.freeze({ lost: '外れた', gained: '入った', moved: '区分が変わった', canonical: '正規URLが変わった' });
const countKinds = events => Object.fromEntries(Object.keys(KINDS).map(k => [k, events.filter(e => e.k.includes(k)).length]));

/** 公開してよい件数だけを取り出す。ページ名・正規URL・Google の文言は1つも入れない。 */
export function publicReport({ status, code = null, now, run, rows, pages, events, history, review, sitemaps, rebuilt = null, mass = null }) {
  const today = jstDay(now), { total, checked, counts } = tally(rows);
  const days = [...rows.values()].map(r => r.checked).filter(Boolean).sort(), held = [...rows.values()].filter(r => r.pend);
  const languages = {};
  for (const page of pages) {
    const row = rows.get(page.path), l = (languages[page.lang] ??= { total: 0, indexed: 0, discovered: 0, crawled: 0, unknown: 0, other: 0 });
    l.total++;
    if (row?.checked) l[['indexed', ...WAITING].includes(row.cls) ? row.cls : 'other']++;
  }
  const previous = history.filter(h => h.d < today).at(-1) ?? null;
  return {
    schema: 1, status, code, at: now.toISOString(), today, run, total, checked, counts, languages, rebuilt, mass: mass?.day ?? null,
    pending: held.length, pending_technical: held.filter(r => TECHNICAL.includes(r.pcls)).length,
    oldest_days: days.length ? daysBetween(days[0], today) : null, latest: days.at(-1) ?? null, previous,
    changes: countKinds(events.filter(e => e.d === today)),
    changes7: countKinds(lastWeek(events, today)),
    review: review ? { technical: review.technical.length, candidates: review.candidates.length, young: review.young,
      waiting: review.waiting, measuring: review.measuring } : null,
    sitemaps, history: history.slice(-8),
  };
}

const n = value => Number(value).toLocaleString('en-US');
const signed = value => (value > 0 ? `+${n(value)}` : value < 0 ? `−${n(-value)}` : '');
const REPORT_URL = 'https://search.google.com/search-console/index?resource_id=sc-domain%3Asimplememofast.com';
const DOC_URL = `https://github.com/${REPO}/blob/main/docs/ops/index-status.md`;
/** 失敗の語 → 人が読む説明と次の一手。知らない語はそのまま出す。 */
export const CODES = Object.freeze({
  api_disabled: 'Google Cloud で Search Console API が有効になっていない',
  permission_denied: 'Search Console で、この処理のアカウントに閲覧の権限が無い',
  authentication_failed: 'Google の鍵で認証できない（鍵の失効や取り替えを確かめる）',
  credential_unavailable: 'Google の鍵が読めない',
  quota: '1日の上限に達した（残りは翌日）',
  unstable: '続けて失敗したので途中で止めた',
  time_limit: '時間の上限に達した（残りは翌日）',
  call_limit: '呼び出し回数の上限に達した（残りは翌日）',
  low_success: '読めなかったページが多い',
  server_error: 'Google 側の失敗（やり直しても読めなかった）',
  transport: 'Google と通信できなかった',
  rejected: 'Google に受け付けられなかった',
  malformed: 'Google の応答の形が想定と違う',
  holds_unreadable: '測定中のページの一覧が読めない（候補を出していない）',
  recipient_unavailable: '結果を暗号化する公開鍵が確かめられない',
  state_invalid: '前回の記録が壊れている',
  mass_waiting: '一度に多くのページが外れたように見える。次の日にもう一度確かめる',
  mass_confirmed: '一度に多くのページが外れ、次の日の検査でも同じだった',
  mass_after: '一度に多くのページが外れた後の、続きの日',
});
const STATUS_LINE = Object.freeze({
  ok: '正常',
  partial: '一部だけ',
  mass_loss: '要確認',
  access_pending: '準備待ち',
  failed: '失敗',
});

/** 読めなかった理由ごとの件数（多い順）。語は classify と index-status-api の決まった物だけ。 */
export const whyText = run => { const why = Object.entries(run.why ?? {}).sort((a, b) => b[1] - a[1]); return why.length ? `（${why.map(([k, v]) => `${k} ${n(v)}`).join('・')}）` : ''; };
const heldText = r => `${n(r.pending)}ページ${r.pending_technical ? `（うち、サイトの設定と食い違う判断 ${n(r.pending_technical)}）` : ''}`;
/** 公開 Issue とサマリの本文。入力は publicReport() の件数だけ。 */
export function renderPublic(r) {
  const why = r.code ? `（${CODES[r.code] ?? r.code}）` : '';
  const out = [`**${STATUS_LINE[r.status] ?? r.status}**${why} ／ 最終更新 ${jstMinute(new Date(r.at))} JST`, ''];
  if (!r.total) {
    out.push(r.status === 'access_pending' ? `Google 側の設定が終わると、次の回から検査が始まる。手順は [docs/ops/index-status.md](${DOC_URL})。`
      : `今回は検査できていない。見せられる前回の記録も無い。調べ方は [docs/ops/index-status.md](${DOC_URL})。`, '');
    return out.join('\n');
  }
  const failed = r.status === 'failed', almost = h => h.total - h.checked <= h.total / 100; // いつも読めない1ページのために「作成中」のままにしない
  if (failed) out.push(r.latest ? `> 今回は1ページも検査できていない。下の表は ${r.latest} までの記録。` : '> まだ1ページも検査できていない。', '');
  if (!failed || r.run.planned) out.push(`この回の検査 ${n(r.run.planned)}件（読めた ${n(r.run.ok)}・失敗 ${n(r.run.failed)}${whyText(r.run)}・未実施 ${n(r.run.skipped)}`
    + `${r.run.unconfirmed ? `・見直しで結果が揺れた ${n(r.run.unconfirmed)}` : ''}）${r.run.wanted > r.run.planned ? `・枠に入らず次の日へ回した ${n(r.run.wanted - r.run.planned)}件` : ''}`
    + ` ／ 一番古い検査は ${r.oldest_days ?? '—'}日前`, '');
  if (!almost(r)) out.push(`> 基準を作成中: ${n(r.checked)} / ${n(r.total)}ページ。全部そろうまで、下の件数はサイト全体の数ではない。`, '');
  if (r.pending) out.push(`> 確認待ち ${heldText(r)}: 外れたように見えるが、次の日にもう一度見てから決める。下の表では登録済みに数えている。`, '');
  if (r.mass) out.push(`> 一度に多くのページが外れた最後の日は ${r.mass}。それから${LIMITS.cycleDays}日、多く外れる日が無ければ「要確認」は消える。`, '');
  if (r.rebuilt) out.push('> Google の鍵が取り替えられ、前回の記録が読めないので、基準を作り直している。', '');
  out.push(`## 今の状態（サイトマップの ${n(r.total)}ページ）`, '', '| 状態 | ページ |', '|---|--:|');
  for (const [cls, label] of Object.entries(CLASSES)) if (r.counts[cls] || ['indexed', ...WAITING].includes(cls)) out.push(`| ${label} | ${n(r.counts[cls])} |`);
  if (r.checked < r.total) out.push(`| 未検査 | ${n(r.total - r.checked)} |`);
  if (failed) return `${out.join('\n')}\n`;
  // 基準ができる前の増減は、検査したページが増えただけのもの。
  if (r.previous && almost(r.previous) && almost(r)) {
    const pages = signed(r.total - r.previous.total);
    out.push('', `登録済みは前回（${r.previous.d}）から ${signed(r.counts.indexed - r.previous.indexed) || '増減なし'}${pages ? `（サイトマップのページ数は ${pages}）` : ''}。`);
  }
  const line = c => Object.entries(KINDS).map(([k, label]) => `${label} ${n(c[k])}`).join('・');
  out.push('', '## わかった変化', '', `- 今日: ${line(r.changes)}`, `- この7日: ${line(r.changes7)}`, '',
    `変化は、そのページを前回検査した日から今回までの間に起きたもの。登録済みのページは${LIMITS.cycleDays}日で一巡するので、その分の幅がある。`);
  if (r.review) {
    out.push('', '## 人が見るとよいページ', '',
      `- サイトの設定と食い違う判断（noindex・robots・リダイレクト・取得エラー）: **${n(r.review.technical)}件**`,
      `- 公開から${LIMITS.youngDays}日以上たち、登録されないままのページ: **${n(r.review.candidates)}件**`,
      `- まだ様子見: 公開から${LIMITS.youngDays}日未満 ${n(r.review.young)}件・待ちの区分になって${LIMITS.waitDays}日未満 ${n(r.review.waiting)}件・測定中か料金記事（触らない） ${n(r.review.measuring)}件`,
      '', `ページ名はここに出さない。[Search Console の「ページ」](${REPORT_URL})で見るか、受け手の鍵がある Mac で \`node growth/scripts/index-status.mjs show\` を実行する。`);
  }
  out.push('', '## 言語別', '', '| 言語 | ページ | 登録済み | 検出のみ | 読まれたが未登録 | まだ知らない | その他 |', '|---|--:|--:|--:|--:|--:|--:|');
  for (const lang of new Set([...Object.keys(LANGUAGES), ...Object.keys(r.languages)])) {
    const l = r.languages[lang];
    if (l) out.push(`| ${LANGUAGES[lang] ?? lang} | ${n(l.total)} | ${n(l.indexed)} | ${n(l.discovered)} | ${n(l.crawled)} | ${n(l.unknown)} | ${n(l.other)} |`);
  }
  if (!r.sitemaps) out.push('', '## サイトマップ', '', '今回は、サイトマップの一覧だけ読めなかった。ページの検査には影響しない。');
  else if (r.sitemaps.length) {
    out.push('', '## サイトマップ', '', '| ファイル | 今のページ数 | Google が数えたページ数 | Google が最後に読んだ日 | エラー |', '|---|--:|--:|---|--:|');
    const cell = value => (value === null ? '—' : n(value));
    for (const s of r.sitemaps) out.push(`| ${s.name} | ${cell(s.local)} | ${cell(s.submitted)} | ${s.listed ? s.downloaded ?? 'まだ' : '一覧に無い'} | ${cell(s.errors)} |`);
  }
  if (r.history.length > 1) {
    out.push('', '## 推移', '', '| 日 | 登録済み | 検査済み | ページ |', '|---|--:|--:|--:|');
    for (const h of r.history) out.push(`| ${h.d} | ${n(h.indexed)} | ${n(h.checked)} | ${n(h.total)} |`);
  }
  out.push('');
  return out.join('\n');
}

/** 次の回が残りを先に読むので、人がすることの無い失敗。知らせない（実行は赤くなり、続けば cron-health の Issue に並ぶ）。 */
export const PASSING = Object.freeze(['quota', 'unstable', 'time_limit', 'call_limit', 'low_success', 'server_error', 'transport', 'rejected', 'malformed']);
/**
 * 人に知らせる節目。これが前回（before）から変わった日だけコメントする（件数だけ。ページ名は入らない）。
 * - 読めなかった物と、人がすることの無い失敗の日は、前回の節目のままにする。「無くなった」とは言わない。
 * - 食い違いの件数は、おおよそ倍になるごとに1段。境目の行き来で毎日知らせないよう、減るときは2段か、0件で動かす。
 * - 多く外れた後の続きの日は、確定した日と同じ節目。
 */
export function alertKey(r, before = null) {
  const was = { status: null, technical: 0, sitemaps: 0, ...before }, passing = PASSING.includes(r.code);
  const level = r.review ? Math.ceil(Math.log2(r.review.technical + 1)) : was.technical;
  return JSON.stringify({
    status: passing ? was.status : ['ok', 'access_pending'].includes(r.status) ? null : `${r.status}:${r.code === 'mass_after' ? 'mass_confirmed' : r.code}`,
    technical: level === was.technical - 1 && level ? was.technical : level,
    sitemaps: r.sitemaps ? r.sitemaps.filter(s => s.errors > 0).length : was.sitemaps,
  });
}
export function alertText(r) {
  const lines = [];
  if (!['ok', 'access_pending'].includes(r.status)) lines.push(`- ${STATUS_LINE[r.status] ?? r.status}: ${CODES[r.code] ?? r.code}`);
  if (r.status === 'mass_loss') lines.push(`- 確認待ち ${heldText(r)}・この7日に外れた ${n(r.changes7.lost)}ページ`);
  if (r.review?.technical) lines.push(`- サイトの設定と食い違う判断が ${n(r.review.technical)}件`);
  const bad = (r.sitemaps ?? []).filter(s => s.errors > 0);
  if (bad.length) lines.push(`- サイトマップのエラー: ${bad.map(s => s.name).join('・')}`);
  return lines.join('\n');
}

const code = value => `\`${String(value).replace(/[`|\r\n]/g, '')}\``;
/** ページ名の入る報告。暗号化した成果物にだけ入れ、Mac の show で読む。 */
export function renderDetail(report, { pages, held = [], stuck = [], events, review, unknownTexts }) {
  const out = [renderPublic(report), '# ページごとの結果（公開しない）', ''], names = new Map(pages.map(p => [urlMark(p.url), code(p.path)]));
  const canon = mark => (mark === null ? '—' : mark === '=' ? 'このページ' : names.get(mark) ?? 'サイトマップに無いURL');
  const today = events.filter(e => e.d === report.today);
  out.push(`## 今日わかった変化 ${today.length}件`, '');
  for (const e of today) out.push(`- ${e.k.map(k => KINDS[k]).join('・')} ${code(e.p)} ${CLASSES[e.f]} → ${CLASSES[e.t]}（${e.fd} → ${e.d} の間）`);
  const table = items => ['| ページ | 状態 | 続いた日数 | Google が読んだ日 | Google が選んだ正規URL | 本文からのリンク | 本文の字数 | 公開日 | 検索に出た記録 |', '|---|---|--:|---|---|--:|--:|---|---|',
    ...items.map(i => `| ${code(i.path)}${i.held ? '（測定中）' : ''} | ${CLASSES[i.cls]}${i.blocked ? '（robots.txt で拒否）' : ''} | ${i.stay ?? '—'} | ${i.crawled ?? '—'} | ${canon(i.gcanon)} | ${i.links ?? '—'} | ${i.chars === null ? '—' : n(i.chars)} | ${i.pub ?? '—'} | ${i.shown === null ? '—' : i.shown ? 'あり' : 'なし'} |`)];
  if (held.length) out.push('', `## 確認待ち ${held.length}件`, '', '| ページ | 見えた状態 | 見えた日 |', '|---|---|---|', ...held.map(h => `| ${code(h.path)} | ${CLASSES[h.pcls]} | ${h.pend} |`));
  if (review) {
    out.push('', `## サイトの設定と食い違う判断 ${review.technical.length}件`, '', ...table(review.technical));
    out.push('', `## 公開から${LIMITS.youngDays}日以上たち、登録されないままのページ ${review.candidates.length}件`, '',
      '数値は並べているだけで、原因を示すものではない。', '', ...table(review.candidates));
  }
  if (stuck.length) out.push('', `## 続けて読めないページ ${stuck.length}件`, '', '| ページ | 続けて失敗した回数 | 最後に読めた日 |', '|---|--:|---|', ...stuck.map(r => `| ${code(r.path)} | ${r.fails} | ${r.checked ?? '—'} |`));
  if (unknownTexts.length) out.push('', '## 知らない文言', '', ...unknownTexts.map(t => `- ${code(t)}`));
  out.push('');
  return out.join('\n');
}
