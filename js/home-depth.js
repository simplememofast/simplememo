/* Keep the artwork at rest. Only the decorative icons move, once on entry. */
(() => {
  'use strict';
  const root = document.querySelector('main[data-home-depth-root]');
  if (!root) return;
  // The stylesheet defaults to centered lighting and poses. Place the
  // delivery tokens, capture card and setup marker at their destinations.
  for (const key of ['mail', 'vault', 'page', 'progress']) {
    root.style.setProperty('--travel-' + key, '1');
  }
  root.dataset.homeDepth = '';

  if (!window.IntersectionObserver || !window.matchMedia || !root.animate) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduce.matches) return;
  const active = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) {
        active.get(target)?.cancel();
        continue;
      }
      if (reduce.matches || active.has(target)) continue;
      const animation = target.animate([{ translate: '-12px 0' }, { translate: '0 0' }],
        { duration: 320, easing: 'ease-out' });
      active.set(target, animation);
      animation.onfinish = animation.oncancel = () => {
        observer.unobserve(target);
        active.delete(target);
      };
    }
  });
  root.querySelectorAll('.depth-dispatch__token, .depth-capture__card').forEach(icon => observer.observe(icon));
  reduce.addEventListener('change', () => {
    observer.disconnect();
    for (const animation of active.values()) animation.cancel();
  }, { once: true });
})();
