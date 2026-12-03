(function () {
  'use strict';
  const U = App.U, C = App.calc, UI = App.ui;
  const state = { period: C.defaultPeriod('month') };

  // s = { total (regular + one-time), count, ot (one-time part) }
  function kpi(label, s, extra) {
    return '<div class="card kpi"><div class="kpi-label">' + label + '</div><div class="kpi-value">' + U.money(s.total) + '</div>' +
      '<div class="kpi-sub">' + s.count + ' expense' + (s.count === 1 ? '' : 's') + (extra || '') + '</div>' + otLine(s.ot) + '</div>';
  }
  const otLine = ot => (ot ? '<a href="#/onetime" class="kpi-sub ot-incl">incl. one-time: ' + U.money(ot) + '</a>' : '');

  // One-time expenses are counted in every Dashboard total (but not in categories, charts or the budget).
  function onetimeIn(range) {
    return App.data.onetime.filter(o => (!range.from || o.date >= range.from) && (!range.to || o.date <= range.to)).reduce((s, o) => s + o.amountMinor, 0);
  }

  function change(cur, prev) {
    if (!prev) return '';
    const d = (cur - prev) / prev * 100;
    const cls = d > 0 ? 'up' : 'down';
    return ' · <span class="delta ' + cls + '" title="Compared with the previous period">' + (d > 0 ? '▲ ' : '▼ ') + Math.abs(d).toFixed(0) + '%</span>';
  }

  function render(root) {
    const D = App.data, all = D.expenses;
    const t = U.today();
    const r = p => C.range(p);
    const sumIn = range => { const l = C.filter(all, range), ot = onetimeIn(range); return { total: C.sum(l) + ot, regular: C.sum(l), count: l.length, ot }; };
    const today = sumIn({ from: t, to: t });
    const week = sumIn(r({ type: 'week', anchor: t }));
    const month = sumIn(r({ type: 'month', anchor: t }));
    const lastMonth = sumIn(r(C.shift({ type: 'month', anchor: t }, -1)));
    const lastWeek = sumIn(r(C.shift({ type: 'week', anchor: t }, -1)));

    const range = C.range(state.period);
    const list = C.filter(all, range);
    const catTotal = C.sum(list);                  // regular expenses only (categories, donut)
    const periodOt = onetimeIn(range);
    const total = catTotal + periodOt;              // shown as "Total in period", used for the daily average
    const bd = C.breakdown(list);
    const subs = C.subcategoryList(bd, false);
    const prevP = C.previous(state.period);
    const prevTotal = prevP ? C.sum(C.filter(all, C.range(prevP))) + onetimeIn(C.range(prevP)) : 0;
    const days = range.from ? U.daysBetween(range.from, range.to < t ? range.to : (range.from > t ? range.to : t)) + 1 : null;
    const topCat = bd[0], topSub = subs[0];
    const recent = all.slice().sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt)).slice(0, 8);

    const show = k => !isHidden(k);
    const hiddenCount = BOXES.filter(([k]) => isHidden(k)).length;
    const recentHtml = '<section class="card"><div class="card-head"><h2>Recent transactions</h2><span class="spacer"></span><a href="#/expenses" class="link">View all →</a>' + hideBtn('recent') + '</div>' +
      (recent.length ? '<ul class="tx-list">' + recent.map(e => '<li data-id="' + e.id + '" tabindex="0">' +
        '<span class="tx-icon" style="--c:' + D.catColor(e.categoryId) + '">' + U.esc(D.catIcon(e.subcategoryId || e.categoryId)) + '</span>' +
        '<span class="tx-main"><b>' + U.esc(e.title) + '</b><small>' + U.esc(D.catName(e.categoryId) + (e.subcategoryId ? ' › ' + D.catName(e.subcategoryId) : '')) + ' · ' + U.esc(U.fmtDate(e.date)) + '</small></span>' +
        '<span class="tx-amt">' + UI.editableAmount(e) + '</span></li>').join('') + '</ul>'
        : '<div class="empty"><p>No expenses yet.</p><button class="btn primary" data-add>Add your first expense</button><p class="muted small">or load sample data in <a href="#/settings">Settings</a> to explore.</p></div>') +
      '</section>';
    const twoCharts = show('donut') && show('subs');

    root.innerHTML =
      '<div class="page-head"><div><h1>Dashboard</h1></div>' +
      '<div class="head-actions"><button class="btn ghost" data-customize>Customize</button><button class="btn primary" data-add>+ Add expense</button></div></div>' +
      (show('quick') ? quickRow() : '') +

      (show('kpis') ? '<section class="kpis">' +
      kpi('All time', sumIn({ from: null, to: null })) +
      kpi('Today', today) +
      kpi('This week', week, change(week.total, lastWeek.total)) +
      kpi('This month', month, change(month.total, lastMonth.total)) +
      '</section>' : '') +
      (isHidden('budget') && isHidden('debts') ? '' :
        '<div class="mini-cards' + (isHidden('budget') || isHidden('debts') ? ' single' : '') + '">' +
        (isHidden('budget') ? '' : budgetCard()) + (isHidden('debts') ? '' : debtPanel()) + '</div>') +
      (show('recent') ? recentHtml : '') +

      (show('period') ? '<section class="card"><div class="card-head"><h2>Analysis period</h2><span class="spacer"></span><div data-pp></div>' + hideBtn('period') + '</div>' +
      '<div class="summary-row">' +
      '<div><div class="kpi-label">Total in period</div><div class="kpi-value">' + U.money(total) + '</div><div class="kpi-sub">' + list.length + ' expenses' + (prevP ? change(total, prevTotal) : '') + '</div>' + otLine(periodOt) + '</div>' +
      '<div><div class="kpi-label">Daily average</div><div class="kpi-value sm">' + (days && days > 0 ? U.money(Math.round(total / days)) : '—') + '</div><div class="kpi-sub">' + (days ? days + ' day' + (days === 1 ? '' : 's') : 'All time') + '</div></div>' +
      '<div><div class="kpi-label">Most expensive category</div><div class="kpi-value sm">' + (topCat ? U.esc(topCat.icon + ' ' + topCat.name) : '—') + '</div><div class="kpi-sub">' + (topCat ? U.money(topCat.total) + ' · ' + U.fmtPct(topCat.pct) : 'No data') + '</div></div>' +
      '<div><div class="kpi-label">Most expensive subcategory</div><div class="kpi-value sm">' + (topSub ? U.esc(topSub.name) : '—') + '</div><div class="kpi-sub">' + (topSub ? U.esc(topSub.parentName) + ' · ' + U.money(topSub.total) : 'No data') + '</div></div>' +
      '</div></section>' : '') +

      (show('donut') || show('subs') ? '<section class="' + (twoCharts ? 'grid2' : 'grid1') + '">' +
      (show('donut') ? '<div class="card"><div class="card-head"><h2>By category</h2>' + periodTag() + '<span class="spacer"></span><a href="#/breakdown" class="link">Details →</a>' + hideBtn('donut') + '</div>' +
      (bd.length ? '<div class="donut-wrap"><div class="chart-box donut"><canvas data-donut></canvas><div class="donut-center"><span>' + U.money(catTotal) + '</span><small>total</small></div></div>' +
        '<ul class="legend">' + bd.map(c => '<li><span class="dot" style="background:' + c.color + '"></span><span class="name">' + U.esc(c.icon + ' ' + c.name) + '</span><span class="val">' + U.money(c.total) + '</span><span class="pct">' + U.fmtPct(c.pct) + '</span></li>').join('') + '</ul></div>'
        : empty()) + '</div>' : '') +
      (show('subs') ? '<div class="card"><div class="card-head"><h2>Top subcategories</h2>' + periodTag() + '<span class="spacer"></span>' + hideBtn('subs') + '</div>' +
      (subs.length ? '<div class="chart-box" style="height:' + Math.max(160, Math.min(10, subs.length) * 34 + 40) + 'px"><canvas data-subs></canvas></div>' : empty()) + '</div>' : '') +
      '</section>' : '') +

      (show('trend') ? '<section class="card"><div class="card-head"><h2>Spending trend</h2>' + periodTag() + '<span class="muted small" data-unit></span><span class="spacer"></span>' + hideBtn('trend') + '</div>' +
      (list.length ? '<div class="chart-box" style="height:260px"><canvas data-trend></canvas></div>' : empty()) + '</section>' : '') +

      (hiddenCount ? '<p class="hidden-note muted small"><span>' + hiddenCount + ' hidden box' + (hiddenCount === 1 ? '' : 'es') + '</span> · <button class="linklike" data-show-all>Show all</button> · <button class="linklike" data-customize>Choose…</button></p>' : '');

    const ppBox = UI.$('[data-pp]', root);
    if (ppBox) UI.periodPicker(ppBox, state.period, p => { state.period = p; render(root); });
    UI.$$('[data-customize]', root).forEach(b => b.addEventListener('click', customizeDialog));
    const sa = UI.$('[data-show-all]', root);
    if (sa) sa.addEventListener('click', () => D.saveSettings({ hiddenPanels: [] }));
    const bc = UI.$('.budget-card', root);
    if (bc) bc.addEventListener('click', e => { if (!e.target.closest('[data-hide-panel],a')) location.hash = '#/budget'; });
    UI.$$('[data-hide-panel]', root).forEach(b => b.addEventListener('click', async e => {
      e.stopPropagation();
      const key = b.dataset.hidePanel;
      await D.saveSettings({ hiddenPanels: (D.settings.hiddenPanels || []).concat([key]) });
      UI.toast('Hidden. Bring it back with Customize.', 'ok', { label: 'Undo', fn: () => D.saveSettings({ hiddenPanels: (D.settings.hiddenPanels || []).filter(k => k !== key) }) });
    }));
    UI.$$('[data-new-debt]', root).forEach(b => b.addEventListener('click', () => App.views.debts.openDialog(null, b.dataset.newDebt)));
    UI.$$('[data-debt]', root).forEach(li => li.addEventListener('click', () => { location.hash = '#/debts'; }));
    UI.$$('[data-fav]', root).forEach(b => b.addEventListener('click', async ev => {
      if (ev.target.closest('.x')) {
        ev.stopPropagation();
        await D.removeFavourite(b.dataset.fav); UI.toast('Removed from favourites'); return;
      }
      if (b.disabled) return;
      b.disabled = true; // prevent double taps creating two expenses
      try {
        const rec = await D.quickAdd(b.dataset.fav);
        UI.toast('Expense saved: ' + U.money(rec.amountMinor), 'ok', { label: 'Undo', fn: async () => { await D.deleteExpenses([rec.id]); UI.toast('Removed'); } });
      } catch (e) { UI.toast(e.message, 'err'); }
      setTimeout(() => { b.disabled = false; }, 800);
    }));
    UI.$$('[data-add]', root).forEach(b => b.addEventListener('click', () => UI.expenseForm()));
    UI.$$('.tx-list li', root).forEach(li => {
      li.addEventListener('click', () => UI.expenseDetails(li.dataset.id));
      li.addEventListener('keydown', e => { if (e.key === 'Enter') UI.expenseDetails(li.dataset.id); });
    });
    if (bd.length && show('donut')) UI.doughnut(UI.$('[data-donut]', root), bd);
    if (subs.length && show('subs')) UI.hbar(UI.$('[data-subs]', root), subs.slice(0, 10).map(s => ({ name: s.name + ' (' + s.parentName + ')', total: s.total, color: s.color })));
    if (list.length && show('trend')) {
      const unit = C.autoUnit(range.from, range.to, list);
      UI.$('[data-unit]', root).textContent = { day: 'per day', week: 'per week', month: 'per month', year: 'per year' }[unit];
      UI.trend(UI.$('[data-trend]', root), C.series(list, unit, range.from, range.to), { type: unit === 'day' && (range.from ? U.daysBetween(range.from, range.to) > 14 : true) ? 'line' : 'bar' });
    }
  }

  // One-tap buttons for favourite expenses (saved with today's date).
  function quickRow() {
    const D = App.data, favs = D.favourites();
    if (!favs.length) return '';
    return '<div class="quick" aria-label="Quick add">' + hideBtn('quick') + '<span class="quick-label">Quick add</span>' + favs.map(f =>
      '<button class="fav" data-fav="' + f.id + '" title="' + U.esc(f.title) + '"><span>' + U.esc(D.catIcon(f.subcategoryId || f.categoryId)) + '</span><span>' + U.esc(f.title) + '</span><b>' + U.money(f.amountMinor) + '</b>' +
      '<span class="x" role="button" aria-label="Remove from favourites" title="Remove from favourites">✕</span></button>').join('') + '</div>';
  }

  // Every Dashboard box can be closed (✕) and brought back with Customize or Settings → Dashboard boxes.
  const BOXES = [['kpis', 'Totals (all time, today, week, month)'], ['quick', 'Quick add buttons'], ['budget', 'Monthly budget'], ['debts', 'Borrowed & Lent'],
    ['recent', 'Recent transactions'], ['period', 'Analysis period'], ['donut', 'By category'], ['subs', 'Top subcategories'], ['trend', 'Spending trend']];
  const isHidden = key => (App.data.settings.hiddenPanels || []).includes(key);
  // When the Analysis period box is closed, the charts still follow its period, so name it on them.
  const periodTag = () => (isHidden('period') ? '<span class="tag">' + U.esc(C.label(state.period)) + '</span>' : '');

  // Checkbox list of all boxes. Used by the Customize dialog and by Settings.
  function boxToggles() {
    return '<div class="panel-toggles">' + BOXES.map(([k, l]) =>
      '<label class="check-row"><input type="checkbox" data-panel="' + k + '"' + (isHidden(k) ? '' : ' checked') + '> <span>' + l + '</span></label>').join('') + '</div>';
  }
  function wireToggles(box) {
    UI.$$('[data-panel]', box).forEach(cb => cb.addEventListener('change', () => {
      const hidden = new Set(App.data.settings.hiddenPanels || []);
      cb.checked ? hidden.delete(cb.dataset.panel) : hidden.add(cb.dataset.panel);
      App.data.saveSettings({ hiddenPanels: Array.from(hidden) });
    }));
  }
  function customizeDialog() {
    const body = UI.h('<div><p class="muted small">Tick the boxes you want to see on the Dashboard.</p>' + boxToggles() + '</div>');
    wireToggles(body);
    UI.modal({ title: 'Customize Dashboard', body, footer: '<button class="btn primary" data-close>Done</button>' });
  }
  const hideBtn = key => '<button class="icon-btn sm panel-hide" data-hide-panel="' + key + '" title="Hide from dashboard" aria-label="Hide from dashboard">✕</button>';

  // Borrowed & lent panel: totals, open loans and buttons to add one.
  function debtPanel() {
    const D = App.data, t = D.debtTotals();
    const open = D.debts.filter(d => D.debtLeft(d) > 0)
      .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.date.localeCompare(a.date)).slice(0, 4);
    return '<section class="card debt-panel">' +
      '<div class="card-head"><h2><a href="#/debts" class="plain-link">🤝 Borrowed &amp; Lent</a></h2>' + hideBtn('debts') + '</div>' +
      '<div class="debt-sum"><span>Owed to you <b class="budget-ok">' + U.money(t.lent) + '</b></span><span>You owe <b class="budget-over">' + U.money(t.borrowed) + '</b></span></div>' +
      (open.length ? '<ul class="debt-mini">' + open.map(d => {
        const overdue = d.dueDate && d.dueDate < U.today();
        return '<li data-debt="' + d.id + '"><span class="dot ' + d.type + '"></span><span class="who">' + U.esc(d.person) + '</span>' +
          (d.dueDate ? '<span class="muted small ' + (overdue ? 'budget-over' : '') + '">' + (overdue ? 'Overdue since' : 'Due') + ' ' + U.esc(U.fmtDate(d.dueDate)) + '</span>' : '<span></span>') +
          '<b class="' + (d.type === 'lent' ? 'budget-ok' : 'budget-over') + '">' + U.money(D.debtLeft(d)) + '</b></li>';
      }).join('') + '</ul>' : '<p class="muted small">No open loans.</p>') +
      '<div class="btn-row"><button class="btn small primary" data-new-debt="lent">+ I lent</button><button class="btn small ghost" data-new-debt="borrowed">+ I borrowed</button>' +
      '<span class="spacer"></span><a href="#/debts" class="link">View all →</a></div></section>';
  }

  // "X left of Y" card for the current month's budget (or a prompt to set one).
  // Same numbers as the Budget page: spent includes one-time, investments and loans taken from the budget.
  function budgetCard() {
    const m = U.today().slice(0, 7);
    const budget = App.data.monthBudget(m), spent = App.data.budgetSpent(m).total;
    if (budget == null) return '<section class="card kpi budget-card" tabindex="0">' + hideBtn('budget') + '<div class="kpi-label">Monthly budget</div><div class="kpi-sub">No budget set for this month. <a href="#/budget">Set your monthly budget →</a></div></section>';
    const left = budget - spent, pct = spent / budget * 100;
    const status = left < 0 ? 'over' : pct >= 80 ? 'warn' : 'ok';
    const daysLeft = U.daysBetween(U.today(), U.endOfMonth(U.today())) + 1;
    return '<section class="card kpi budget-card" tabindex="0">' + hideBtn('budget') + '<div class="kpi-label">Monthly budget · ' + U.esc(U.monthName(m + '-01')) + '</div>' +
      '<div class="kpi-value budget-' + status + '">' + (left < 0 ? U.money(-left) + ' over budget' : U.money(left) + ' left') + '</div>' +
      '<div class="kpi-sub">Spent ' + U.money(spent) + ' of ' + U.money(budget) + ' (' + U.fmtPct(pct) + ')' + (left > 0 ? ' · ' + U.money(Math.floor(left / daysLeft)) + ' per day for ' + daysLeft + ' days' : '') + '</div>' +
      '<div class="budget-bar ' + status + '"><span style="width:' + Math.min(100, pct).toFixed(1) + '%"></span></div></section>';
  }

  function empty() { return '<div class="empty small"><p class="muted">No expenses in this period.</p></div>'; }

  App.views = App.views || {};
  App.views.dashboard = { title: 'Dashboard', render, boxToggles, wireToggles };
})();
