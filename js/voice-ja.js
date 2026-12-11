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
  const buttons = Array.from(demo.querySelectorAll('.delivery-options a'), (link, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = link.textContent;
    button.setAttribute('aria-pressed', String(index === 0));
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      const [file, mode] = examples[index];
      preview.querySelector('.delivery-file').textContent = file;
      preview.querySelector('.delivery-mode').textContent = mode;
      preview.dataset.destination = index;
      options.style.setProperty('--choice', index);
      if (motion.matches) {
        preview.querySelector('.delivery-text').animate([
          { clipPath: 'inset(0 100% 0 0)' },
          { clipPath: 'inset(0 0 0 0)' }
        ], { duration: 540, easing: 'ease-out' });
        preview.animate([
          { transform: 'translateY(10px) scale(.97)', opacity: .45 },
          { transform: 'none', opacity: 1 }
        ], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    });
    link.replaceWith(button);
    return button;
  });
})();
