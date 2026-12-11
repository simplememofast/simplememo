// Enhance the destination links only when the interactive example is available.
(() => {
  const demo = document.querySelector('.delivery');
  if (!demo) return;
  const examples = [
    ['Obsidian · Inbox.md', '指定したノートの末尾に追記'],
    ['メール · 自分の受信箱', '自分宛てのメールとして受信'],
    ['Notion · SimpleMemo Inbox', 'メール送信とあわせて、1件ずつ保存']
  ];
  const preview = demo.querySelector('.delivery-preview');
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  const options = demo.querySelector('.delivery-options');
  const message = preview.querySelector('.delivery-text');
  const animations = new Set();
  function stop() {
    for (const animation of animations) animation.cancel();
    animations.clear();
  }
  function play(direction) {
    stop();
    if (!motion.matches || !message.animate) return;
    const easing = 'cubic-bezier(.18,.76,.22,1)';
    animations.add(preview.animate([
      {translate: `${direction * 12}px 5px`, rotate: `${direction * .7}deg`},
      {translate: '0 0', rotate: '0deg'}
    ], {duration: 460, easing}));
    animations.add(message.animate([
      {clipPath: 'inset(0 100% 0 0)'},
      {clipPath: 'inset(0 0 0 0)'}
    ], {delay: 140, duration: 520, fill: 'backwards', easing}));
  }
  motion.addEventListener('change', stop);
  let selected = 0;
  const buttons = Array.from(demo.querySelectorAll('.delivery-options a'), (link, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = link.textContent;
    button.setAttribute('aria-pressed', String(index === 0));
    button.addEventListener('click', () => {
      if (index === selected) return;
      buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      const [file, mode] = examples[index];
      preview.querySelector('.delivery-file').textContent = file;
      preview.querySelector('.delivery-mode').textContent = mode;
      preview.dataset.destination = index;
      options.style.setProperty('--choice', index);
      play(Math.sign(index - selected));
      selected = index;
    });
    link.replaceWith(button);
    return button;
  });
})();
