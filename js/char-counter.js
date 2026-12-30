/* 文章を貼ると、その場で文字数を数える欄。端末の中だけで数え、送信も保存もしない。 */
(function (root) {
  'use strict';

  // 絵文字や結合文字は、見た目の1文字を1と数える（Intl.Segmenter が無い環境では、コードポイントの数）
  var segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : null;

  function graphemeLength(text) {
    if (!segmenter) return Array.from(text).length;
    var total = 0;
    for (var iterator = segmenter.segment(text)[Symbol.iterator](); !iterator.next().done;) total += 1;
    return total;
  }

  // この範囲の文字同士は、隣り合っても1文字ずつ数えられる。
  // 結合する濁点（U+3099、U+309A、U+FF9E、U+FF9F）などは範囲外。
  var other = /[^\t\n\x20-\x7e\u3000-\u301f\u3041-\u3096\u309d-\u30ff\u4e00-\u9fff\uff01-\uff5e]/;

  function keepEnds(text, start, end) {
    if (end - start <= 2) return text.slice(start, end);
    return text[start] + text[end - 1];
  }

  function mixedLength(text) {
    // 空白を取り除くと結合の仕方が変わるので、取り除いた結果ごとに処理する。
    // 範囲内の連続部分は両端を残す。前後の文字との結合は分割器に任せ、
    // 省いた内側だけを UTF-16 の1単位につき1文字として加算する。
    var pattern = new RegExp(other.source, 'g');
    var start = 0, compact = '', match;
    var limit = 4 + Math.floor(text.length / 128);
    while ((match = pattern.exec(text))) {
      // 絵文字などが多い場合は、短縮のコストを避けてそのまま数える。
      if (--limit < 0) return graphemeLength(text);
      compact += keepEnds(text, start, match.index) + match[0];
      start = pattern.lastIndex;
    }
    compact += keepEnds(text, start, text.length);
    return text.length - compact.length + graphemeLength(compact);
  }

  function count(value) {
    var text = String(value).replace(/\r\n?/g, '\n');
    var length = other.test(text) ? mixedLength : function (s) { return s.length; };
    var written = text.replace(/\n/g, '');
    return {
      main: length(text.replace(/\s/g, '')),   // \s は全角の空白も含む
      all: length(text),
      lines: text ? text.length - written.length + 1 : 0,
      sheets: Math.ceil(length(written) / 400)
    };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { count: count };
  if (!root || !root.document) return;

  root.document.querySelectorAll('.char-counter').forEach(function (box) {
    var input = box.querySelector('textarea');
    var clear = box.querySelector('button');
    var status = box.querySelector('[role="status"]');
    var timer = 0;

    function show() {
      var result = count(input.value);
      Object.keys(result).forEach(function (name) {
        var target = box.querySelector('[data-count="' + name + '"]');
        if (target) target.textContent = result[name].toLocaleString();
      });
      clear.disabled = !input.value;
      // 読み上げは、入力が止まってから1回だけ
      status.setAttribute('aria-live', 'off');
      clearTimeout(timer);
      timer = setTimeout(function () {
        status.setAttribute('aria-live', 'polite');
        var number = status.querySelector('[data-count]');
        number.textContent = number.textContent;
      }, 800);
    }

    input.addEventListener('input', show);
    clear.addEventListener('click', function () { input.value = ''; show(); input.focus(); });
    box.hidden = false;
    show();
  });
})(typeof window === 'undefined' ? null : window);
