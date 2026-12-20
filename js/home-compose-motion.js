/* Reveal the memo once, without tying the phone's tilt or position to scrolling. */
(() => {
  'use strict';
  const scene = document.querySelector('[data-compose-scene]');
  const ink = scene?.querySelector('.compose-scene__ink');
  if (!ink?.animate || !window.IntersectionObserver || !window.matchMedia) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduce.matches) return;

  let reveal;
  function finish() {
    observer.disconnect();
    reduce.removeEventListener('change', finish);
    delete scene.dataset.composeEnhanced;
    scene.style.removeProperty('--compose-type');
    reveal?.cancel();
  }
  const observer = new IntersectionObserver(([entry]) => {
    if (reduce.matches || (reveal && !entry.isIntersecting)) return finish();
    if (reveal || entry.intersectionRatio < .2) return;
    // Shrink the white mask over the original screenshot, keeping the text
    // and keyboard stationary. The unenhanced screenshot is fully readable.
    reveal = ink.animate([
      { transformOrigin: 'right', transform: 'scaleX(1)' },
      { transformOrigin: 'right', transform: 'scaleX(0)' }
    ], { duration: 840, easing: 'steps(18, end)', fill: 'forwards' });
    reveal.onfinish = finish;
  }, { threshold: [0, .2] });
  // Cover before entry so a slow scroll never hides already visible text.
  scene.style.setProperty('--compose-type', '0%');
  scene.dataset.composeEnhanced = '';
  reduce.addEventListener('change', finish);
  observer.observe(scene);
})();
