(() => {
  'use strict';
  if (!window.IntersectionObserver) return;

  const header = document.querySelector('.global-nav[data-site-header]');
  const title = document.querySelector('main h1');
  if (header && title && header.querySelector('.global-nav__cta[data-cta-placement="nav"]') &&
      !document.querySelector('.sticky-cta, .floating-cta')) {
    const reading = new IntersectionObserver(([entry]) => {
      header.toggleAttribute('data-reading', !entry.isIntersecting && entry.boundingClientRect.bottom <= 0);
    });
    reading.observe(title);
  }

  const scenes = document.querySelectorAll('main .cta-box, .site-footer-intro, .first-note, .delivery-preview');
  if (!scenes.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const arrival = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      arrival.unobserve(entry.target);
      const scene = entry.target.closest('.delivery') || entry.target;
      scene.setAttribute('data-arrived', '');
    }
  }, {rootMargin: '0px 0px -8%'});
  scenes.forEach(scene => arrival.observe(scene));
})();
