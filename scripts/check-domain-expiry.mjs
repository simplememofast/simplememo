#!/usr/bin/env node
/**
 * ドメインの有効期限を RDAP から読む。**「管理画面にしか無い」は事実ではなかった。**
 *
 *   node scripts/check-domain-expiry.mjs            # 取得して期限を出す（CIで走る）
 *   node scripts/check-domain-expiry.mjs --check    # CI: 台帳との食い違いで exit 1
 *   node scripts/check-domain-expiry.mjs --selftest # 解析の自己検査（ネットを見ない）
 *   node scripts/check-domain-expiry.mjs --write    # 台帳の next_due を更新する
 *   node scripts/check-domain-expiry.mjs --write --paid-confirmed
 *                                                   # 更新が済んだのを確かめた後だけ
 *
 * 【なぜ要るか】
 * `data/corporate-obligations.json` の `domain-renewal` は long らく
 * **未把握**で、理由に「レジストラの管理画面にしか無い」と書いてあった。
 * **それは違う。**gTLD の有効期限は RDAP で誰でも引ける公開情報で、
 * ICANN が全レジストラに提供を義務づけている。
 *
 * 期限が切れると**サイト・メールのFromドメイン・Universal Link が全部止まる**
 * （台帳の what_breaks より）。代替が無い critical なのに、
 * **誰も見ていない状態が「見られない」という誤った理由で続いていた。**
 *
 * 【取得はCI、解析はここ】
 * このリポジトリのエージェント環境はプロキシが RDAP への CONNECT を 403 で
 * 拒否する（`rdap.org` も `rdap.verisign.com` も届かない）。**GitHub の
 * ランナーからは届く** —— seo-daily.yml が iTunes Lookup で同じ形を使っている。
 * したがって解析は純関数にして手元で自己検査し、取得はCIに任せる。
 *
 * 【取れなかったことを「大丈夫」と書かない】
 * 取得に失敗した回は `unknown` を返し、**台帳の値を消さない**。
 * ネットワークが塞がれている環境で走らせても「期限なし」にはならない。
 * このリポジトリが繰り返し踏んでいる誤り（読めなかった＝異常なし）を持ち込まない。
 *
 * 【期限の日から先は、動いた日付を「更新が済んだ」と書かない】
 * [2026-12-24] .com は、更新されないまま期限が来ると、**支払いに失敗していても
 * レジストリが自動で1年延ばす。**期限の後の RDAP は、どちらの場合も翌年の日付を返す。
 * それまでの --write はこの日付をそのまま書く作りで、支払いに失敗していても「済み」に見えるところだった
 * （実際に起きたことは無い）。
 *
 *   期限の前に動いた   … 更新が済んだ（自動の延長は、期限が来てから起きる）。書く
 *   期限の日から動いた … `unconfirmed`。**書かない。**管理画面の契約期間で確かめて、--paid-confirmed で書く
 *
 * 書かなければ台帳の日付は過ぎたまま残り、check-corporate.mjs が期限の翌日
 * （UTC の日付で見るので、日本時間の朝9時）に落ちる。**知らせはそこから出る。**
 * だから --write は書かない回も 0 で終わる。seo-daily の週次の取り込みを止めない。
 *
 *   https://www.icann.org/resources/pages/epp-status-codes-2014-06-16-en （autoRenewPeriod）
 *   https://www.icann.org/en/registry-agreements/com/com-registry-agreement-appendix-7-1-12-2012-en （3.1.3）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LEDGER_PATH = path.join(ROOT, 'data/corporate-obligations.json');
export const DEADLINE_ID = 'domain-renewal';

/** 引く先。**1つ目が落ちたら2つ目**（rdap.org はブートストラップの転送）。 */
export const RDAP_ENDPOINTS = [
  'https://rdap.verisign.com/com/v1/domain/',
  'https://rdap.org/domain/',
];

/** 期限が近いと言い始める日数。**切れてから気づく種類のものなので長め。** */
export const WARN_DAYS = 60;

/**
 * 自動更新の決済が試行される日（期限の何日前か）。
 *
 * 【2026-09-01 追加】**この日付が要るのは、失敗が機械から見えないから。**
 * ムームードメインは期限の30日前に**1回だけ**課金し、**再試行しない。**
 * 落ちると**自動更新設定がOFFになる**。カードを直しても再決済されない
 * （data/corporate-obligations.json の deadlines[domain-renewal].payment_attempt）。
 *
 * **[2026-12-24 訂正] 「RDAP は成功しても失敗しても同じ日付を返す」と書いていたのは誤り。**
 * 期限の前に翌年へ動けば、更新は済んでいる。**失敗は日付に出ない。**期限の前は動かないだけで、
 * 期限の日から先は、失敗していても1年延びる（冒頭を参照）。
 * 上の WARN_DAYS は失敗していても鳴る。**鳴っていることは決済が通ったことを意味しない。**
 * 成否が分かるのは「自動更新が完了しました」という件名のメールと管理画面で、
 * どちらもここからは見えない。
 *
 * **だから機械にできるのは日付を出すところまで。**「いつ人が見に行けばよいか」を
 * 出しておかないと、60日警告を見た人が**何を確かめるべきか分からないまま消す。**
 */
export const PAYMENT_ATTEMPT_DAYS_BEFORE = 30;

/** 決済が試行される日。期限が取れていなければ null（推定しない）。 */
export function paymentAttemptDate(due, daysBefore = PAYMENT_ATTEMPT_DAYS_BEFORE) {
  if (!due) return null;
  const t = Date.parse(`${due}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t - daysBefore * 86400000).toISOString().slice(0, 10);
}

/**
 * RDAP の応答から有効期限を取り出す。**純関数。**
 *
 * RDAP は `events[].eventAction === 'expiration'` に期限を置く。
 * 大文字小文字と表記ゆれ（`expiration` / `Expiration`）があるので緩く当てるが、
 * **`registration` や `last changed` を期限と取り違えない**ように
 * 前方一致ではなく語で当てる。
 */
export function parseExpiry(doc) {
  if (!doc || !Array.isArray(doc.events)) return null;
  for (const e of doc.events) {
    const action = String(e?.eventAction ?? '').trim().toLowerCase();
    if (action !== 'expiration') continue;
    const iso = String(e?.eventDate ?? '');
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return null;
    return new Date(t).toISOString().slice(0, 10);
  }
  return null;
}

/**
 * RDAP の応答から**上位レジストラ名**を取り出す。**純関数。**
 *
 * [2026-08-28] **これは規約からは分からなかった問い。**
 * ムームードメイン利用規約 §2 は上位レジストラの規約を丸ごと取り込む構造で、
 * 本文は候補としてお名前.com と eNom を掲げるが、
 * **どれが simplememofast.com に乗っているかは書いていない。**
 * どちらかで景色が変わる —— お名前.com なら §32 が事業者登録者について
 * 「一切の責任を負わない」、eNom なら §18 が Washington 州法・JAMS 仲裁で、
 * 責任上限は $400 以下。**規約を読んでも閉じない不明が、RDAP には出ている。**
 *
 * RDAP は `entities[].roles` に `registrar` を持つ要素を置き、
 * 名前は jCard（`vcardArray`）の `fn` に入る。IANA ID は
 * `publicIds[].type === 'IANA Registrar ID'`。
 * **どちらも無いことがある**ので、取れなかったら null を返す ——
 * **取れなかったことを「上位レジストラが無い」と混ぜない。**
 */
export function parseRegistrar(doc) {
  if (!doc || !Array.isArray(doc.entities)) return null;
  for (const ent of doc.entities) {
    const roles = Array.isArray(ent?.roles) ? ent.roles : [];
    if (!roles.some((r) => String(r).trim().toLowerCase() === 'registrar')) continue;
    let name = null;
    const card = ent?.vcardArray;
    // jCard は ['vcard', [ ['fn', {}, 'text', '名前'], ... ]] という形。
    if (Array.isArray(card) && Array.isArray(card[1])) {
      for (const f of card[1]) {
        if (Array.isArray(f) && String(f[0]).toLowerCase() === 'fn' && typeof f[3] === 'string') {
          name = f[3];
          break;
        }
      }
    }
    let ianaId = null;
    for (const pid of (Array.isArray(ent?.publicIds) ? ent.publicIds : [])) {
      if (String(pid?.type ?? '').toLowerCase().includes('iana')) {
        ianaId = String(pid.identifier ?? '') || null;
        break;
      }
    }
    if (!name && !ianaId) return null;
    return { name, ianaId };
  }
  return null;
}

/** 残り日数。**同日は 0**（「切れていない」と「今日切れる」を混ぜない）。 */
export function daysUntil(dueYmd, todayYmd) {
  const due = Date.parse(`${dueYmd}T00:00:00Z`);
  const today = Date.parse(`${todayYmd}T00:00:00Z`);
  if (Number.isNaN(due) || Number.isNaN(today)) return null;
  return Math.round((due - today) / 86400000);
}

/**
 * 取得結果と台帳を突き合わせる。**取れなかったことを一致と書かない。**
 *
 * 返す verdict:
 *   unknown   … 取得できなかった。**台帳は触らない**
 *   fresh     … 取得できて、台帳と一致
 *   stale     … 取得できて、台帳と違う（--write で直す）
 *   expiring  … 取得できて、残りが WARN_DAYS 未満
 *   expired   … 取得できて、すでに過ぎている
 *   unconfirmed … 取得できて、台帳の期限の日を迎えた後に、それより先の日付が出ている。
 *                 更新が済んだのか、レジストリが延ばしただけかは決められない。**台帳は触らない**
 */
export function reconcile({ fetched, ledgerDue, today, warnDays = WARN_DAYS }) {
  if (!fetched) {
    return { verdict: 'unknown', due: ledgerDue ?? null, days: null,
             why: 'RDAP から取得できなかった。**台帳の値は据え置く**（取れないことは期限が無いことではない）' };
  }
  const days = daysUntil(fetched, today);
  if (days !== null && days < 0) {
    return { verdict: 'expired', due: fetched, days, why: '**すでに期限を過ぎている**' };
  }
  // **当日から決められない扱いにする。**today は日本時間、RDAP の日付は UTC で、
  // 当日の何時に期限を迎えるかは日付だけでは分からない。前日までなら、必ず期限の前。
  // 台帳が未把握の行は、比べる期限が無いのでここに当たらない（下の stale で値を入れる）。
  if (ledgerDue && today >= ledgerDue && fetched > ledgerDue) {
    return { verdict: 'unconfirmed', due: fetched, days,
             why: `台帳の期限 ${ledgerDue} を迎えた後なので、日付が ${fetched} でも**更新が済んだとは言えない**` };
  }
  if (days !== null && days < warnDays) {
    return { verdict: 'expiring', due: fetched, days, why: `残り ${days} 日` };
  }
  if (ledgerDue !== fetched) {
    return { verdict: 'stale', due: fetched, days,
             why: `台帳は ${ledgerDue ?? '未把握'} だが RDAP は ${fetched}` };
  }
  return { verdict: 'fresh', due: fetched, days, why: '台帳と一致' };
}

/**
 * --write で台帳の行に入れる値を返す。**純関数。**書かない回は null。
 *
 * 書かないのは、取れなかった回（unknown）と、更新が済んだか決められない回（unconfirmed）。
 * unconfirmed は、確かめた後に --paid-confirmed を付けたときだけ書き、**確かめた日も残す。**
 */
export function ledgerPatch(r, { today, registrar = null, paidConfirmed = false } = {}) {
  if (r.verdict === 'unknown') return null;
  if (r.verdict === 'unconfirmed' && !paidConfirmed) return null;
  const patch = {
    next_due: r.due,
    source: 'rdap',
    unconfirmed_reason: null,
    $derived: 'RDAP から取得。**手で書かない** — scripts/check-domain-expiry.mjs --write が正',
  };
  if (r.verdict === 'unconfirmed') {
    patch.renewal_confirmed_at = today;
    patch.$renewal_confirmed_at = `期限 ${r.due} への更新が済んだのを、管理画面の契約期間で確かめた日。`
      + '期限の日から先は RDAP の日付だけでは決められないので、--write --paid-confirmed で書いた';
  }
  // [2026-08-28] **上位レジストラも同じ応答から拾う。**
  // 規約（ムームードメイン §2）は上位レジストラ規約を丸ごと取り込むが、
  // **誰が乗っているかは書いていない。**契約条項の registrar 行はそこで止まっている。
  // 取れなければ書かない —— **取れなかったことを「無い」と混ぜない。**
  if (registrar) {
    patch.upstream_registrar = registrar.name;
    patch.upstream_registrar_iana_id = registrar.ianaId;
    patch.$upstream_registrar = '**RDAP から取得。手で書かない。**'
      + 'ムームードメイン利用規約 §2 が上位レジストラの規約を取り込む構造なので、'
      + '**誰が乗っているかで適用される責任条項が変わる**'
      + '（お名前.com なら事業者登録者に一切責任を負わない / eNom なら Washington 州法・'
      + 'JAMS 仲裁・上限 $400 以下）。contract_review の registrar 行の '
      + '$governing_law がこの値を待っている';
  }
  return patch;
}

async function fetchExpiry(domain, { fetchImpl = fetch } = {}) {
  for (const base of RDAP_ENDPOINTS) {
    try {
      const res = await fetchImpl(`${base}${encodeURIComponent(domain)}`, {
        headers: { Accept: 'application/rdap+json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) continue;
      const doc = await res.json();
      const parsed = parseExpiry(doc);
      // [2026-08-28] **同じ応答から上位レジストラも拾う。**
      // 期限が取れた endpoint の応答だけを使う（別の endpoint の名前を混ぜない）。
      // registrar が取れなくても期限は返す —— **片方が欠けても、取れたほうは捨てない。**
      if (parsed) return { expiry: parsed, source: base, registrar: parseRegistrar(doc) };
    } catch {
      // 次の endpoint へ。**最後まで落ちたら unknown**（例外で止めない）
    }
  }
  return { expiry: null, source: null, registrar: null };
}

export function readLedger() {
  return JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
}

export function findDeadline(doc) {
  return (doc.deadlines ?? []).find((d) => d.id === DEADLINE_ID) ?? null;
}

export function selftest() {
  const p = [];
  const eq = (got, want, msg) => { if (got !== want) p.push(`${msg}（got ${JSON.stringify(got)}）`); };

  // 解析
  eq(parseExpiry({ events: [{ eventAction: 'expiration', eventDate: '2027-03-14T04:00:00Z' }] }),
     '2027-03-14', '期限を取れない');
  eq(parseExpiry({ events: [{ eventAction: 'Expiration', eventDate: '2027-03-14T04:00:00Z' }] }),
     '2027-03-14', '大文字の eventAction を取れない');
  // **登録日を期限と取り違えない。**ここが一番high-costな読み違え。
  eq(parseExpiry({ events: [
       { eventAction: 'registration', eventDate: '2025-03-14T04:00:00Z' },
       { eventAction: 'last changed', eventDate: '2026-01-01T04:00:00Z' },
     ] }), null, '登録日や更新日を期限として拾っている');
  eq(parseExpiry({ events: [{ eventAction: 'expiration', eventDate: 'not-a-date' }] }), null,
     '壊れた日付を通している');
  eq(parseExpiry(null), null, 'null で落ちる');
  eq(parseExpiry({}), null, 'events が無いときに落ちる');

  // 上位レジストラ — **規約からは閉じなかった不明を、ここで閉じる**
  const REG = { entities: [
    { roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', '別の名前']]] },
    { roles: ['registrar'],
      vcardArray: ['vcard', [['version', {}, 'text', '4.0'], ['fn', {}, 'text', 'GMO Internet, Inc.']]],
      publicIds: [{ type: 'IANA Registrar ID', identifier: '49' }] },
  ] };
  eq(JSON.stringify(parseRegistrar(REG)), JSON.stringify({ name: 'GMO Internet, Inc.', ianaId: '49' }),
     'レジストラを取れない');
  // **registrant を registrar と取り違えない。**期限側で登録日を取り違える誤りと同じ形。
  eq(parseRegistrar({ entities: [{ roles: ['registrant'],
       vcardArray: ['vcard', [['fn', {}, 'text', '登録者']]] }] }), null,
     '**registrant をレジストラとして拾っている**');
  eq(parseRegistrar({ entities: [{ roles: ['Registrar'],
       vcardArray: ['vcard', [['fn', {}, 'text', 'eNom, LLC']]] }] })?.name, 'eNom, LLC',
     '大文字の roles を取れない');
  eq(parseRegistrar({ entities: [{ roles: ['registrar'] }] }), null,
     '名前もIDも無いのに何かを返している');
  eq(parseRegistrar({}), null, 'entities が無いときに落ちる');
  eq(parseRegistrar(null), null, 'null で落ちる');

  // 残り日数
  eq(daysUntil('2026-09-01', '2026-08-26'), 6, '残り日数が違う');
  eq(daysUntil('2026-08-26', '2026-08-26'), 0, '**同日は 0**（切れていないと今日切れるを混ぜない）');
  eq(daysUntil('2026-08-20', '2026-08-26'), -6, '過ぎたぶんが負にならない');

  // 突き合わせ — **取れなかった回**
  const unk = reconcile({ fetched: null, ledgerDue: '2027-03-14', today: '2026-08-26' });
  eq(unk.verdict, 'unknown', '取得失敗を unknown にしていない');
  eq(unk.due, '2027-03-14', '**取得失敗で台帳の値を消している**');

  const unk2 = reconcile({ fetched: null, ledgerDue: null, today: '2026-08-26' });
  eq(unk2.due, null, '未把握のまま unknown を返せていない');

  // 突き合わせ — 取れた回
  eq(reconcile({ fetched: '2027-03-14', ledgerDue: '2027-03-14', today: '2026-08-26' }).verdict,
     'fresh', '一致を fresh にしていない');
  eq(reconcile({ fetched: '2027-03-14', ledgerDue: null, today: '2026-08-26' }).verdict,
     'stale', '未把握との差を stale にしていない');
  eq(reconcile({ fetched: '2026-10-01', ledgerDue: '2026-10-01', today: '2026-08-26' }).verdict,
     'expiring', `残り ${WARN_DAYS} 日未満を expiring にしていない`);
  eq(reconcile({ fetched: '2026-08-01', ledgerDue: '2026-08-01', today: '2026-08-26' }).verdict,
     'expired', '過ぎているものを expired にしていない');
  // **期限が近いことは、台帳と一致していても言う。**一致を理由に黙らない
  eq(reconcile({ fetched: '2026-09-01', ledgerDue: '2026-09-01', today: '2026-08-26' }).verdict,
     'expiring', '台帳と一致していると期限切れ間近を黙っている');

  // 期限の日をまたいだ日付 —— **レジストリの自動の延長を「更新が済んだ」と読まない**
  const moved = (today) => reconcile({ fetched: '2028-01-30', ledgerDue: '2027-01-30', today });
  const written = (today, opt = {}) => ledgerPatch(moved(today), { today, ...opt });
  eq(moved('2027-01-29').verdict, 'stale', '期限の前に動いた日付を、更新が済んだものとして扱っていない');
  eq(written('2027-01-29')?.next_due, '2028-01-30', '期限の前に動いた日付を書いていない');
  eq(moved('2027-01-30').verdict, 'unconfirmed', '**期限の当日に出た翌年の日付を、更新済みと読んでいる**');
  eq(written('2027-01-30'), null, '**期限の当日に出た翌年の日付を、確かめずに書いている**');
  eq(moved('2027-01-31').verdict, 'unconfirmed', '**期限の翌日に出た翌年の日付を、更新済みと読んでいる**');
  eq(written('2027-01-31'), null, '**期限の翌日に出た翌年の日付を、確かめずに書いている**');
  // 確かめないまま次の期限の60日前まで来ても、expiring に化けて書かれないこと
  eq(written('2027-12-15'), null, '**長く放っておくと、確かめないまま書いている**');
  // 明示の指定 —— 書いて、確かめた日を残す
  const confirmed = written('2027-02-01', { paidConfirmed: true });
  eq(confirmed?.next_due, '2028-01-30', '確かめた後の指定を付けても書けない');
  eq(confirmed?.renewal_confirmed_at, '2027-02-01', '確かめた日が台帳に残らない');
  eq(written('2027-01-29', { paidConfirmed: true })?.renewal_confirmed_at, undefined,
     '日付だけで決まる回に、確かめた日を書いている');
  eq(ledgerPatch(unk, { today: '2027-02-01', paidConfirmed: true }), null,
     '**取れていないのに、確かめた指定だけで書いている**');
  // ほかの場合の判定は変えない
  eq(reconcile({ fetched: '2027-01-30', ledgerDue: '2027-01-30', today: '2027-01-30' }).verdict,
     'expiring', '当日でも、日付が動いていなければ expiring のまま');
  eq(reconcile({ fetched: '2027-01-30', ledgerDue: '2027-01-30', today: '2027-01-31' }).verdict,
     'expired', '過ぎた日付のままなら expired のまま');
  eq(reconcile({ fetched: '2028-01-30', ledgerDue: null, today: '2027-01-31' }).verdict,
     'stale', '未把握の行は、期限の日を比べられないので stale のまま');
  eq(reconcile({ fetched: '2027-06-30', ledgerDue: '2028-01-30', today: '2027-02-01' }).verdict,
     'stale', '期限が短くなったときは stale のまま');

  // 決済試行日 —— **期限から引くだけ。取れていなければ出さない。**
  eq(paymentAttemptDate('2027-01-30'), '2026-12-31', '決済試行日を期限の30日前に置いていない');
  eq(paymentAttemptDate(null), null, '**期限が無いのに決済日を推定している**');
  eq(paymentAttemptDate('not-a-date'), null, '壊れた日付から決済日を作っている');
  // 月またぎ・年またぎで壊れないこと（手計算だと落ちる形）
  eq(paymentAttemptDate('2027-03-01'), '2027-01-30', '月またぎで決済試行日がずれる');
  // WARN_DAYS は決済試行より前に鳴る必要がある。**逆転したら警告が手遅れになる。**
  eq(WARN_DAYS > PAYMENT_ATTEMPT_DAYS_BEFORE, true,
     '**60日警告が決済試行より後になっている** —— 鳴った時にはもう1回きりの課金が済んでいる');

  return p;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);

  if (argv.includes('--selftest')) {
    const problems = selftest();
    if (problems.length) {
      console.error('自己検査で問題:');
      for (const x of problems) console.error(`  - ${x}`);
      process.exit(1);
    }
    console.log('check-domain-expiry: 自己検査に問題なし。');
    process.exit(0);
  }

  const doc = readLedger();
  const entry = findDeadline(doc);
  if (!entry) {
    console.error(`data/corporate-obligations.json に "${DEADLINE_ID}" が無い`);
    process.exit(1);
  }
  const domain = entry.domain ?? 'simplememofast.com';
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // JST

  const ledgerDue = entry.next_due ?? null;
  const paidConfirmed = argv.includes('--paid-confirmed');

  const { expiry, source, registrar } = await fetchExpiry(domain);
  const r = reconcile({ fetched: expiry, ledgerDue, today });

  console.log(`ドメインの有効期限（${domain}）\n`);
  console.log(`  台帳: ${entry.next_due ?? '**未把握**'}`);
  console.log(`  RDAP: ${expiry ?? '**取得できず**'}${source ? `  (${source})` : ''}`);
  console.log(`  判定: ${r.verdict} — ${r.why}`);
  // **警告だけ出して「何を見るか」を言わないと、見た人が消して終わる。**
  const attempt = paymentAttemptDate(r.due);
  if (r.verdict === 'unconfirmed') {
    console.log('\n  .com は、支払いに失敗していても、期限を過ぎると登録の大もと（レジストリ）が日付を1年延ばす。');
    console.log('  **更新が済んだかは、ムームードメインの管理画面の「ドメイン一覧」で決める。**');
    console.log(`  契約期間が${r.due.slice(0, 4)}年まで延びていれば、済んでいる。「自動更新中」の表示だけでは決めない。`);
    console.log('  「自動更新が完了しました」という件名のメールは手がかり。よく似た偽のメールがあるので、リンクは開かない。');
    console.log('  済んでいた   → node scripts/check-domain-expiry.mjs --write --paid-confirmed');
    console.log('  済んでいない → 台帳は変えずに、すぐ管理画面から手で支払う');
  } else if (attempt) {
    console.log(`\n  決済の試行: ${attempt} ごろ（期限の ${PAYMENT_ATTEMPT_DAYS_BEFORE} 日前・**1回だけ・再試行なし**）`);
    console.log(`  → ${attempt} の数日後（**期限を待たない**）に、管理画面の「ドメイン一覧」で`);
    console.log(`     契約期間が${Number(r.due.slice(0, 4)) + 1}年まで延びたかを1回見ること。「自動更新中」の表示だけでは決めない`);
    console.log('     延びていなければ、期限の前に手で支払う（カードを直しても自動では再決済されない）');
    console.log('  **失敗は RDAP の日付に出ない。**期限の前に翌年へ動けば、更新は済んでいる。');
    console.log('  期限の日から先は、失敗していても登録の大もと（レジストリ）が日付を1年延ばす。');
  }
  if (r.verdict === 'unknown') {
    console.log('\n  **取得できなかったことを「期限なし」と読まないこと。**');
    console.log('  エージェント環境はプロキシが RDAP への CONNECT を拒否する。CIでは届く。');
  }

  if (argv.includes('--write')) {
    const patch = ledgerPatch(r, { today, registrar, paidConfirmed });
    if (patch) {
      Object.assign(entry, patch);
      fs.writeFileSync(LEDGER_PATH, `${JSON.stringify(doc, null, 2)}\n`);
      console.log(`\n  → 台帳を更新（${r.due}）`);
      if (patch.renewal_confirmed_at) console.log(`     確かめた日（${patch.renewal_confirmed_at}）も残した`);
    } else {
      console.log(r.verdict === 'unknown'
        ? '\n  → 書かない（取得できていない）'
        : '\n  → 書かない（更新が済んだかを、まだ確かめていない）');
    }
    if (paidConfirmed && r.verdict !== 'unconfirmed') {
      console.log('  --paid-confirmed は使っていない（効くのは判定が unconfirmed のときだけ）');
    }
  } else if (paidConfirmed) {
    console.log('\n  → 書いていない（--paid-confirmed は --write と一緒に付ける）');
  }

  if (argv.includes('--check')) {
    const problems = selftest();
    // **unknown では落とさない。**取れないことは、こちらの壊れではない。
    if (r.verdict === 'expired') problems.push(`ドメインの期限が過ぎている（${r.due}）`);
    if (r.verdict === 'stale') {
      problems.push(`台帳の next_due が RDAP と違う（台帳 ${entry.next_due ?? '未把握'} / RDAP ${r.due}）`
        + ' — `--write` を同じコミットに含めること');
    }
    if (r.verdict === 'unconfirmed') {
      problems.push(`台帳の期限 ${ledgerDue} を迎えた後に、RDAP の日付が ${r.due} になっている`
        + ' — 更新が済んだのを確かめてから、`--write --paid-confirmed` を同じコミットに含めること');
    }
    if (problems.length) {
      console.error('\nドメイン期限: 不整合');
      for (const x of problems) console.error(`  - ${x}`);
      process.exit(1);
    }
    console.log('\n問題なし。');
  }
}
