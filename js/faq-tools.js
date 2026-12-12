(() => {
  'use strict';

  const tools = document.querySelector('.faq-tools');
  const body = document.querySelector('.faq-body');
  if (!tools || !body) return;

  const search = tools.querySelector('.faq-search');
  const input = search.querySelector('input');
  const clear = search.querySelector('button');
  const output = tools.querySelector('output');
  const empty = tools.querySelector('.faq-empty');
  const topics = tools.querySelector('.faq-topics');
  const locale = document.documentElement.lang;
  const wide = matchMedia('(min-width: 960px)');
  const normalize = text => text.normalize('NFKC').toLocaleLowerCase(locale)
    .replace(/[\u064b-\u065f\u0640]/g, '').replace(/\s+/g, ' ').trim();
  const groups = Array.from(body.querySelectorAll('.faq-category'), group => {
    const title = group.querySelector('h2');
    const link = tools.querySelector(`a[href="#${CSS.escape(title.id)}"]`);
    const entries = Array.from(group.querySelectorAll('.faq-details'), details => ({
      details,
      text: normalize(`${title.textContent} ${details.textContent}`)
    }));
    return {group, link, entries};
  });
  const total = groups.reduce((sum, group) => sum + group.entries.length, 0);
  if (!total || groups.some(group => !group.link) || total !== body.querySelectorAll('.faq-details').length) return;

  const number = new Intl.NumberFormat(locale);
  let first;
  function filter() {
    const query = normalize(input.value);
    const words = query ? query.split(' ') : [];
    let count = 0;
    first = null;
    for (const {group, link, entries} of groups) {
      const before = count;
      for (const {details, text} of entries) {
        const match = words.every(word => text.includes(word));
        details.hidden = !match;
        if (match) {
          first ??= details;
          count++;
        }
      }
      group.hidden = link.hidden = count === before;
    }
    clear.hidden = !input.value;
    empty.hidden = count !== 0;
    topics.hidden = !count;
    output.textContent = count ? `${number.format(count)} / ${number.format(total)}` : empty.textContent.trim();
    output.classList.toggle('no-match', !count);
  }

  function reset() {
    input.value = '';
    filter();
    input.focus();
  }

  function revealFragment() {
    const target = document.getElementById(location.hash.slice(1));
    if (!target || !body.contains(target)) return;
    if (target.closest('[hidden]') || (target.matches('.faq-item') && target.querySelector('.faq-details[hidden]'))) {
      input.value = '';
      filter();
    }
    if (target.matches('.faq-item')) target.querySelector('details').open = true;
    target.scrollIntoView({behavior: 'instant'});
  }

  input.addEventListener('input', event => { if (!event.isComposing) filter(); });
  input.addEventListener('compositionend', filter);
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      reset();
    } else if (event.key === 'Enter' && first) {
      event.preventDefault();
      first.open = true;
      first.querySelector('summary').focus({preventScroll: true});
      first.scrollIntoView({block: 'start'});
    }
  });
  clear.addEventListener('click', reset);
  topics.addEventListener('click', event => {
    if (event.target.closest('a') && !wide.matches) topics.open = false;
  });
  wide.addEventListener('change', () => { topics.open = wide.matches; });
  window.addEventListener('pageshow', filter);
  window.addEventListener('hashchange', revealFragment);
  topics.open = wide.matches;
  search.hidden = false;
  filter();
  revealFragment();
})();
