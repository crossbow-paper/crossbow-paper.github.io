(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const menu = $('.menu'), links = $('#mobile-menu');
  function closeMenu() { menu.setAttribute('aria-expanded', 'false'); links.hidden = true; }
  menu.addEventListener('click', () => {
    if (!links.hidden) { closeMenu(); return; }
    links.hidden = false; menu.setAttribute('aria-expanded', 'true');
  });
  links.addEventListener('click', closeMenu);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !links.hidden) { closeMenu(); menu.focus(); } });
  matchMedia('(min-width:701px)').addEventListener('change', closeMenu);

})();
