/* Progressive enhancement. One paint loop, only visible scenes, no input hijacking. */
(() => {
  'use strict';
  const root = document.querySelector('main[data-home-depth-root]');
  if (!root || !window.IntersectionObserver || !window.matchMedia) return;
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  const scenes = [...root.querySelectorAll('[data-depth-scene]')];
  const active = new Map();
  let observer, raf = 0, previous = 0;
  const abs = Math.abs, clamp = x => Math.min(1,Math.max(-1,x));
  function draw(now) {
    raf = 0;
    if (!active.size || preference.matches) return;
    const delta = previous ? Math.min(now - previous, 45) : 16;
    previous = now;
    const alpha = 1 - Math.exp(-delta / 94), vh = innerHeight;
    // Read geometry once, before any writes, to avoid alternating layout and paint.
    const next = [...active].map(([node,value]) => {
      const rect = node.getBoundingClientRect();
      const choreography = ['dispatch','capture','start'].includes(node.dataset.depthScene);
      const ideal = choreography
        ? clamp(2 * (vh * .83 - rect.top) / (vh * .66) - 1)
        : clamp((vh * .5 - (rect.top + rect.height * .5)) / (vh * .5 + rect.height * .22));
      const update = value === null ? ideal : value + (ideal-value)*alpha;
      return [node,abs(ideal-update)<.001 ? ideal:update,ideal,value];
    });
    let settling = false;
    for (const [node, value, ideal, old] of next) {
      active.set(node,value);
      if (old === null || abs(value-old) >= .00012 || ideal === value) {
        node.style.setProperty('--depth',value.toFixed(4));
        const arriving = Math.min(1,Math.max(0,-value * 1.45));
        node.style.setProperty('--arrival',(arriving * arriving * (3 - 2 * arriving)).toFixed(4));
        const progress = (value + 1) * .5;
        if (['capture','start'].includes(node.dataset.depthScene)) {
          node.style.setProperty('--travel-progress',progress.toFixed(4));
        }
        if (node.dataset.depthScene === 'dispatch') {
          const stagger = step => {
            const t = Math.min(1,Math.max(0,(progress-step) / .77));
            return (t * t * (3 - 2 * t)).toFixed(4);
          };
          node.style.setProperty('--travel-mail',stagger(.02));
          node.style.setProperty('--travel-vault',stagger(.10));
          node.style.setProperty('--travel-page',stagger(.18));
        }
      }
      if (abs(value-ideal) >= .001) settling = true;
    }
    if (settling) queue();
    else previous = 0;
  }
  function queue() {
    if (!raf && active.size && !preference.matches) raf = requestAnimationFrame(draw);
  }
  function sync(event) {
    if (event ? event.matches : preference.matches) {
      if (observer) observer.disconnect();
      observer = null;
      if (raf) cancelAnimationFrame(raf);
      raf = previous = 0;
      window.removeEventListener('scroll',queue);
      window.removeEventListener('resize',queue);
      active.clear();
      for (const scene of scenes) {
        scene.style.removeProperty('--depth');
        for (const property of ['--arrival','--travel-mail','--travel-vault','--travel-page','--travel-progress']) scene.style.removeProperty(property);
      }
      root.removeAttribute('data-home-depth');
      return;
    }
    if (observer) return;
    root.dataset.homeDepth = '';
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) active.set(entry.target,null);
        else active.delete(entry.target);
      }
      queue();
    },{rootMargin:'10% 0px'});
    for (const scene of scenes) observer.observe(scene);
    window.addEventListener('scroll',queue,{passive:true});
    window.addEventListener('resize',queue,{passive:true});
  }
  preference.addEventListener('change',sync);
  sync();
})();
