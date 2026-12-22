/* 文章を貼ると、その場で文字数を数える欄。端末の中だけで数え、送信も保存もしない。 */
(function (root) {
  'use strict';

  // 絵文字や結合文字は、見た目の1文字を1と数える（Intl.Segmenter が無い環境では、コードポイントの数）
  var segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : null;

  function length(text) {
    if (!segmenter) return Array.from(text).length;
    var total = 0;
    for (var iterator = segmenter.segment(text)[Symbol.iterator](); !iterator.next().done;) total += 1;
    return total;
  }

  function count(value) {
    var text = String(value).replace(/\r\n?/g, '\n');
    var written = length(text.replace(/\n/g, ''));
    return {
      main: length(text.replace(/\s/g, '')),   // \s は全角の空白も含む
      all: length(text),
      lines: text ? text.split('\n').length : 0,
      sheets: Math.ceil(written / 400)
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
