// Enhance the destination links only when the interactive example is available.
(() => {
  const languages = document.querySelector('.header .site-languages');
  if (languages) {
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !languages.open) return;
      languages.open = false;
      languages.querySelector('summary').focus();
    });
    document.addEventListener('click', event => {
      if (!languages.contains(event.target)) languages.open = false;
    });
    languages.addEventListener('focusout', event => {
      if (event.relatedTarget && !languages.contains(event.relatedTarget)) languages.open = false;
    });
  }
  const demo = document.querySelector('.delivery');
  if (!demo) return;
  const examples = [
    ['Obsidian · Inbox.md', '指定したノートの末尾に追記', 'Obsidianに追記する方法'],
    ['メール · 自分の受信箱', '自分宛てのメールとして受信', '自分宛てにメールを送る方法'],
    ['Notion · SimpleMemo Inbox', 'メール送信とあわせて、1件ずつ保存', 'Notionと連携する方法']
  ];
  const preview = demo.querySelector('.delivery-preview');
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  const options = demo.querySelector('.delivery-options');
  const links = [...options.querySelectorAll('a')];
  const guide = demo.querySelector('.text-link');
  if (links.length !== examples.length || !guide || !preview) return;
  preview.id = 'delivery-preview';
  function showGuide(index) {
    guide.href = links[index].href;
    guide.textContent = examples[index][2] + ' ↗';
  }
  showGuide(0);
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
  const buttons = links.map((link, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = link.textContent;
    button.setAttribute('aria-controls', preview.id);
    button.setAttribute('aria-pressed', String(index === 0));
    button.addEventListener('click', () => {
      if (index === selected) return;
      buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      const [file, mode] = examples[index];
      preview.querySelector('.delivery-file').textContent = file;
      preview.querySelector('.delivery-mode').textContent = mode;
      preview.dataset.destination = index;
      options.style.setProperty('--choice', index);
      showGuide(index);
      play(Math.sign(index - selected));
      selected = index;
    });
    link.replaceWith(button);
    return button;
  });
  options.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1}[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    const button = buttons[(next + buttons.length) % buttons.length];
    button.focus();
    button.click();
  });
})();
