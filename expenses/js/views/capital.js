/*
 * INVESTMENTS & ONE-TIME EXPENSES: one section, one menu item.
 * Wraps the two pages (investments.js, onetime.js) with a switch on top.
 * Routes #/investments and #/onetime both show this section, with that tab active.
 */
(function () {
  'use strict';
  const TABS = [['investments', '💰', 'Investments'], ['onetime', '🧱', 'One-time expenses']];

  function wrap(key) {
    const inner = App.views[key];
    return {
      title: inner.title, openDialog: inner.openDialog, inner,
      render(root) {
        root.innerHTML = '<nav class="module-switch" aria-label="Investments & one-time expenses">' + TABS.map(([k, icon, label]) =>
          '<a href="#/' + k + '" class="' + (k === key ? 'on' : '') + '"' + (k === key ? ' aria-current="page"' : '') + '><span>' + icon + '</span> <span>' + label + '</span></a>').join('') +
          '</nav><div data-sub></div>';
        inner.render(root.querySelector('[data-sub]'));
      }
    };
  }

  App.views.investments = wrap('investments');
  App.views.onetime = wrap('onetime');
})();
