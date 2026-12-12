/**
 * お問い合わせフォーム — /v1/inquiry へ送る。
 *
 * 【なぜフォームにするか】
 * これまでの窓口は `mailto:` だけで、**機械はメールを読めない。**
 * ⑧カスタマーサポートの各タスクが「基盤そのものが未整備」で止まっていた原因が
 * ここで、受け口が構造化されて初めて自動分類・自動返信・CSAT計測がつながる。
 *
 * 【mailto は消さない】
 * JSが動かない環境・フォームが落ちている日でも連絡手段が消えないように、
 * メールアドレスはページに残す。**新しい経路を足すのであって、
 * 既存の経路を人質にしない。**
 *
 * 【送信結果を誤魔化さない】
 * 失敗を「送信しました」と出さない。429（上限）と500（保存失敗）は
 * ユーザーから見て意味が違うので、文言も分ける。
 * 迷ったらメールへ誘導する — **こちらの都合で連絡を諦めさせない。**
 */

(function () {
  'use strict';

  var ENDPOINT = 'https://api.simplememofast.com/v1/inquiry';
  var MAX_BODY = 4000;
  /**
   * 端末・OSの上限。relay 側も 64 字で刈る（src/inquiry.ts の fact()）。
   *
   * **UAから作らない。** ブラウザが知っているのは「フォームを開いた環境」で、
   * 「不具合が起きている端末」ではない。iOSアプリの不具合をMacから報告されたら
   * `os: macOS` という**間違った事実**が入る —— 欠測より悪い。
   * さらに Apple は型番をUAに出さない（どのiPhoneも "iPhone"）ので、
   * それを device に入れると日報が「端末は取れている」と読める一方、
   * どの機種かは分からないまま。**数字だけ埋まって再現できない。**
   *
   * 埋まらない日は relay 側が「N件中 端末0件」と正直に出す。
   */
  var MAX_FACT = 64;

  var form = document.getElementById('inquiry-form');
  if (!form) return;

  var bodyEl = document.getElementById('inquiry-body');
  var emailEl = document.getElementById('inquiry-email');
  var submitEl = document.getElementById('inquiry-submit');
  var statusEl = document.getElementById('inquiry-status');
  var counterEl = document.getElementById('inquiry-counter');
  // 再現ファクト。**UAから作らない**（下の MAX_FACT のコメント参照）
  var deviceEl = document.getElementById('inquiry-device');
  var osEl = document.getElementById('inquiry-os');
  var versionEl = document.getElementById('inquiry-version');
  var reproduction = ['steps', 'expected', 'actual'].map(function (key) {
    return { key: key, el: document.getElementById('inquiry-' + key) };
  });
  var headings = {
    ja: { steps: globalThis.SimpleMemoI18n.text("再現手順"), expected: globalThis.SimpleMemoI18n.text("期待した結果"), actual: globalThis.SimpleMemoI18n.text("実際の結果") },
    en: { steps: 'Steps to reproduce', expected: 'Expected result', actual: 'Actual result' }
  };

  // Keep the existing body retention/deletion contract. Never infer actions or
  // device versions from the browser, and never silently truncate a report.
  function messageBody() {
    var body = (bodyEl.value || '').trim();
    reproduction.forEach(function (field) {
      var value = field.el ? (field.el.value || '').trim() : '';
      if (value) body += '\n\n' + headings[currentLocale()][field.key] + ':\n' + value;
    });
    return body.trim();
  }

  function updateCounter() {
    if (!counterEl) return;
    var length = messageBody().length;
    counterEl.textContent = length + ' / ' + MAX_BODY;
    counterEl.setAttribute('data-over-limit', String(length > MAX_BODY));
    bodyEl.setAttribute('aria-invalid', String(length > MAX_BODY));
  }

  /** 表示言語。lang.js が <html lang> を切り替えるので、送信時点の値を読む。 */
  function currentLocale() {
    var l = (document.documentElement.getAttribute('lang') || 'ja').toLowerCase();
    return l.indexOf('en') === 0 ? 'en' : 'ja';
  }

  var MESSAGES = {
    ja: {
      sending: globalThis.SimpleMemoI18n.text("送信しています…"),
      ok: globalThis.SimpleMemoI18n.text("送信しました。内容を確認します。"),
      okReplied: globalThis.SimpleMemoI18n.text("送信しました。折り返しの自動返信をメールでお送りしました。"),
      empty: globalThis.SimpleMemoI18n.text("お問い合わせ内容を入力してください。"),
      tooLong: globalThis.SimpleMemoI18n.text("内容が長すぎます（4,000文字まで）。"),
      rateLimited: globalThis.SimpleMemoI18n.text("本日の送信上限に達しました。お手数ですが support@simplememofast.com へメールでご連絡ください。"),
      failed: globalThis.SimpleMemoI18n.text("送信できませんでした。お手数ですが support@simplememofast.com へメールでご連絡ください。")
    },
    en: {
      sending: 'Sending…',
      ok: "Sent. We'll read it.",
      okReplied: 'Sent. An automatic reply is on its way to your inbox.',
      empty: 'Please write your message.',
      tooLong: 'That message is too long (4,000 characters max).',
      rateLimited: "You've reached today's limit. Please email support@simplememofast.com instead.",
      failed: "Couldn't send. Please email support@simplememofast.com instead."
    }
  };

  /** 任意欄を1つ整える。空白だけは送らない（「取れた」に数えさせない）。 */
  function factOf(el) {
    if (!el) return '';
    return (el.value || '').trim().slice(0, MAX_FACT);
  }

  function say(kind, key) {
    var m = MESSAGES[currentLocale()][key];
    statusEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    statusEl.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    statusEl.textContent = m;
    statusEl.className = 'inquiry-form__status inquiry-form__status--' + kind;
  }

  if (counterEl && bodyEl) {
    bodyEl.addEventListener('input', updateCounter);
    reproduction.forEach(function (field) {
      if (field.el) field.el.addEventListener('input', updateCounter);
    });
    updateCounter();
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (submitEl.disabled) return;

    if (!(bodyEl.value || '').trim()) {
      bodyEl.setAttribute('aria-invalid', 'true');
      say('error', 'empty');
      bodyEl.focus();
      return;
    }
    if (emailEl.value && emailEl.reportValidity && !emailEl.reportValidity()) return;
    var body = messageBody();
    if (body.length > MAX_BODY) {
      updateCounter();
      say('error', 'tooLong');
      bodyEl.focus();
      return;
    }

    submitEl.disabled = true;
    var fields = [bodyEl, emailEl, deviceEl, osEl, versionEl].concat(reproduction.map(function (field) { return field.el; })).filter(Boolean);
    var submitted = fields.map(function (field) { return field.value; });
    say('pending', 'sending');

    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        body: body,
        email: (emailEl.value || '').trim(),
        locale: currentLocale(),
        device: factOf(deviceEl),
        os: factOf(osEl),
        app_version: factOf(versionEl) || null
      })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data };
      });
    }).then(function (r) {
      if (r.status === 429) { say('error', 'rateLimited'); return; }
      if (r.status < 200 || r.status >= 300 || !r.data || r.data.success !== true) { say('error', 'failed'); return; }
      // **自動返信が出たかどうかで文言を変える。**「返信しました」と書いておいて
      // 何も届かないのが、この経路でいちばん信用を失う壊れ方。
      say('ok', r.data.auto_replied ? 'okReplied' : 'ok');
      if (fields.every(function (field, index) { return field.value === submitted[index]; })) form.reset();
      updateCounter();
    }).catch(function () {
      say('error', 'failed');
    }).then(function () {
      submitEl.disabled = false;
    });
  });
  submitEl.disabled = false;
})();
