(() => {
  'use strict';
  if (!window.IntersectionObserver) return;

  const header = document.querySelector('.global-nav[data-site-header]');
  const title = document.querySelector('main h1');
  const install = header?.querySelector('.global-nav__cta[data-cta-placement="nav"]');
  if (install && title && !document.querySelector('.sticky-cta, .floating-cta, .lpr-sticky-cta')) {
    const languages = install.previousElementSibling;
    if (languages?.matches('.site-languages')) {
      const compact = matchMedia('(max-width: 767px)');
      const alignControls = () => {
        const [first, second] = compact.matches ? [install, languages] : [languages, install];
        if (first.nextElementSibling === second) return;
        if (first.matches(':focus-within')) first.after(second);
        else second.before(first);
      };
      alignControls();
      compact.addEventListener('change', alignControls);
    }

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
