/* WebKit can blur the summary without focusing a clicked link.
 * Keep the panel alive until that click dispatches. Outside clicks and
 * Escape still use the shared handler; keyboard focus changes are untouched. */
(function () {
  'use strict';
  var disclosure = document.querySelector('header > .site-language-utility > .site-languages');
  if (!disclosure) return;
  var clickingLink = false;
  disclosure.addEventListener('pointerdown', function (event) {
    clickingLink = event.isPrimary && event.button === 0 &&
      !!event.target.closest('.site-language-panel a[href]');
  }, true);
  disclosure.addEventListener('focusout', function (event) {
    if (clickingLink && !event.relatedTarget) event.stopPropagation();
  }, true);
  ['pointerup', 'pointercancel', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { clickingLink = false; }, true);
  });
})();
