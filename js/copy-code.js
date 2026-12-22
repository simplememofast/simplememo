/* コードの例に付ける「コピー」ボタン。スクリプトが動かないときはボタンを出さない（文字を選んでコピーできる）。 */
(function () {
  'use strict';
  if (!navigator.clipboard) return;
  document.querySelectorAll('.guide-code').forEach(function (box) {
    var button = box.querySelector('.guide-copy');
    var code = box.querySelector('pre');
    if (!button || !code) return;
    var words = button.children;   // [コピー, コピーしました]
    button.hidden = false;
    button.addEventListener('click', function () {
      navigator.clipboard.writeText(code.textContent).then(function () {
        words[0].hidden = true;
        words[1].hidden = false;
        setTimeout(function () { words[0].hidden = false; words[1].hidden = true; }, 2000);
      }, function () {
        // 許可されなかったときは、手でコピーできるように選んでおく
        var range = document.createRange();
        range.selectNodeContents(code);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    });
  });
})();
