/* Japanese homepage only. No listeners survive the reduced-motion preference. */
(() => {
  'use strict';
  const scene = document.querySelector('[data-compose-scene]');
  if (!scene || !window.matchMedia || !window.IntersectionObserver) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
  // Phrase-sized breaths keep the original Japanese memo legible without harsh jumps.
  const beats = [[0,0],[125,0],[320,23],[385,23],[635,43],[690,43],[950,67],[1010,67],[1260,88],[1310,88],[1530,100]];
  let observer, active = false, enabled = false, started = false, typed = false;
  let raf = 0, previous = 0, elapsed = 0, lastTyped = -1, pointerX = 0, pointerY = 0;
  let target = {x:0,y:0}, smoothed = {x:0,y:0}, travel;
  const blend = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);
  const set = (property, value) => scene.style.setProperty('--compose-' + property, value);

  function reveal(at) {
    const index = beats.findIndex(([time]) => time >= at);
    if (index <= 0) return index === 0 ? 0 : 100;
    const [a, x] = beats[index - 1], [b, y] = beats[index];
    const t = (at - a) / (b - a);
    return blend(x, y, blend(t, smooth(t), .55));
  }

  function frame(now) {
    raf = 0;
    if (!enabled || !active) return;
    const delta = Math.min(previous ? now - previous : 16, 40);
    previous = now;
    const bounds = scene.getBoundingClientRect();
    const height = window.innerHeight;
    const p = clamp((height * .91 - bounds.top) / (height * .68 + bounds.height * .19));
    const motion = 1 - Math.exp(-delta / 100);
    const next = travel === undefined ? p : blend(travel, p, motion);
    travel = Math.abs(p - next) < .001 ? p : next;
    const ease = smooth(travel);
    // Turn from an oblique silhouette into a readable front view, then settle.
    const drift = Math.sin(ease * Math.PI);
    smoothed.x = blend(smoothed.x, target.x, motion);
    smoothed.y = blend(smoothed.y, target.y, motion);
    pointerX = smoothed.x;
    pointerY = smoothed.y;
    set('rx', (blend(13, -3, ease) - 6 * drift - 4 * pointerY).toFixed(2) + 'deg');
    set('ry', (blend(-30, 2, ease) + 9 * drift + 7 * pointerX).toFixed(2) + 'deg');
    set('rz', (blend(-19, 3, ease) + 5 * drift + 1.4 * pointerX).toFixed(2) + 'deg');
    set('x', (blend(-12, 4, ease) + 10 * drift).toFixed(2) + 'px');
    set('y', (blend(26, -12, ease) - 10 * drift).toFixed(2) + 'px');
    set('scale', (blend(.88, 1, ease) + .028 * drift).toFixed(4));
    set('light-x', (blend(-15, 8, ease) + 12 * pointerX).toFixed(2) + 'px');
    set('field-turn', (blend(-9, 5, ease)).toFixed(2) + 'deg');

    if (!started && bounds.top <= height * .59 && bounds.bottom >= height * .39) started = true;
    if (started && !typed) {
      elapsed += delta;
      const next = clamp(reveal(elapsed), 0, 100);
      if (next !== lastTyped) {
        set('type', next.toFixed(2) + '%');
        lastTyped = next;
      }
      typed = elapsed >= beats[beats.length - 1][0];
      set('caret', typed ? '0' : String(.68 + .32 * Math.cos(elapsed / 130)));
      if (typed) {
        set('type', '100%');
        scene.dataset.composeFinished = '';
      }
    }
    if ((started && !typed) || Math.abs(p - travel) > .001 || Math.abs(pointerX - target.x) + Math.abs(pointerY - target.y) > .008) queue();
    else previous = 0;
  }

  function queue() {
    if (enabled && active && !raf) raf = requestAnimationFrame(frame);
  }

  function point(event) {
    if (!fine.matches || event.pointerType === 'touch') return;
    const r = scene.getBoundingClientRect();
    target = {x:clamp(2 * (event.clientX - r.left) / r.width - 1, -1, 1),
      y:clamp(2 * (event.clientY - r.top) / r.height - 1, -1, 1)};
    queue();
  }
  function resetPoint() { target = {x:0,y:0}; queue(); }

  function sync() {
    if (reduce.matches) {
      enabled = false;
      active = false;
      if (observer) observer.disconnect();
      window.removeEventListener('scroll', queue);
      window.removeEventListener('resize', queue);
      scene.removeEventListener('pointermove', point);
      scene.removeEventListener('pointerleave', resetPoint);
      if (raf) cancelAnimationFrame(raf);
      raf = previous = 0;
      delete scene.dataset.composeEnhanced;
      return;
    }
    if (enabled) return;
    enabled = true;
    scene.dataset.composeEnhanced = '';
    set('type', typed ? '100%' : '0%');
    observer = new IntersectionObserver(([entry]) => {
      active = entry.isIntersecting;
      if (!active) travel = undefined;
      previous = 0;
      queue();
    }, {rootMargin:'12% 0px'});
    observer.observe(scene);
    window.addEventListener('scroll', queue, {passive:true});
    window.addEventListener('resize', queue, {passive:true});
    scene.addEventListener('pointermove', point, {passive:true});
    scene.addEventListener('pointerleave', resetPoint, {passive:true});
  }
  reduce.addEventListener('change', sync);
  sync();
})();
