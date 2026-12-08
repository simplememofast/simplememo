/* Japanese homepage only. No listeners survive the reduced-motion preference. */
(() => {
  'use strict';
  const scene = document.querySelector('[data-compose-scene]');
  if (!scene || !window.matchMedia || !window.IntersectionObserver) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
  // Keyframe cadence: the original Japanese memo is revealed in pauses, not auto-scrolled.
  const beats = [[0,0],[150,0],[330,23],[420,23],[695,43],[785,43],[1050,67],[1150,67],[1450,88],[1525,88],[1760,100]];
  let observer, active = false, enabled = false, started = false, typed = false;
  let raf = 0, previous = 0, elapsed = 0, lastTyped = -1, pointerX = 0, pointerY = 0;
  let target = {x:0,y:0}, smoothed = {x:0,y:0};
  const set = (property, value) => scene.style.setProperty('--compose-' + property, value);

  function reveal(at) {
    const index = beats.findIndex(([time]) => time >= at);
    if (index <= 0) return index === 0 ? 0 : 100;
    const [a, x] = beats[index - 1], [b, y] = beats[index];
    const interpolated = x + (y - x) * (at - a) / (b - a);
    return Math.round(interpolated * .26) / .26;
  }

  function frame(now) {
    raf = 0;
    if (!enabled || !active) return;
    const delta = Math.min(previous ? now - previous : 16, 40);
    previous = now;
    const bounds = scene.getBoundingClientRect();
    const height = window.innerHeight;
    const p = clamp((height * .80 - bounds.top) / (height * .58 + bounds.height * .22));
    const ease = p * p * (3 - 2 * p);
    const motion = Math.min(1, delta * .014);
    smoothed.x += (target.x - smoothed.x) * motion;
    smoothed.y += (target.y - smoothed.y) * motion;
    pointerX = smoothed.x;
    pointerY = smoothed.y;
    set('rx', (7 - 12 * ease - 5 * pointerY).toFixed(2) + 'deg');
    set('ry', (-15 + 25 * ease + 7 * pointerX).toFixed(2) + 'deg');
    set('rz', (-10 + 14 * ease + 1.7 * pointerX).toFixed(2) + 'deg');
    set('y', (15 - 29 * ease).toFixed(2) + 'px');
    set('light-x', (48 + 13 * pointerX + 6 * ease).toFixed(2) + '%');

    // Let the writer enter the viewing area before beginning the single sequence.
    if (!started && bounds.top <= height * .59 && bounds.bottom >= height * .39) started = true;
    if (started && !typed) {
      elapsed += delta;
      const next = clamp(reveal(elapsed), 0, 100);
      if (next !== lastTyped) {
        set('type', next.toFixed(2) + '%');
        lastTyped = next;
      }
      typed = elapsed >= beats[beats.length - 1][0];
      set('caret', typed ? '0' : '1');
      if (typed) {
        set('type', '100%');
        scene.dataset.composeFinished = '';
      }
    }
    if ((started && !typed) || Math.abs(pointerX - target.x) + Math.abs(pointerY - target.y) > .008) queue();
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
