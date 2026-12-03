/*
 * CALENDAR
 *   A month grid with each day's total. Click a day to see its expenses below the grid:
 *   change any amount on the spot (click it), edit or delete an expense, or add one on that day.
 *   Any month of any year can be opened (‹ › buttons or the month box).
 */
(function () {
  'use strict';
  const U = App.U, C = App.calc, UI = App.ui;
  const state = { month: U.today().slice(0, 7), day: U.today() };

  const monthLabel = m => U.monthName(m + '-01');

  function render(root) {
    const D = App.data, t = U.today();
    const m = state.month, first = m + '-01', last = U.endOfMonth(first);
    if (state.day.slice(0, 7) !== m) state.day = t.slice(0, 7) === m ? t : first;
    const list = C.filter(D.expenses, { from: first, to: last });
    const byDay = {};
    list.forEach(e => { (byDay[e.date] = byDay[e.date] || []).push(e); });
    const totals = Object.fromEntries(Object.entries(byDay).map(([d, l]) => [d, C.sum(l)]));
    const max = Math.max(0, ...Object.values(totals));
    const monthTotal = C.sum(list);
    const budget = D.monthBudget(m), budgetSpent = D.budgetSpent(m).total;

    // Grid: start on the user's first weekday.
    const ws = Number(D.settings.weekStart) || 0;
    const lead = (U.parseDate(first).getDay() - ws + 7) % 7;
    const daysIn = U.parseDate(last).getDate();
    const heads = Array.from({ length: 7 }, (_, i) => U.fmtDate('2023-01-0' + (1 + (ws + i) % 7), { weekday: 'short' }));
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<div class="cal-cell blank"></div>';
    for (let d = 1; d <= daysIn; d++) {
      const ds = m + '-' + String(d).padStart(2, '0');
      const tot = totals[ds] || 0;
      const heat = tot && max ? 0.12 + 0.5 * tot / max : 0;
      cells += '<button class="cal-cell' + (ds === t ? ' today' : '') + (ds === state.day ? ' sel' : '') + (ds > t ? ' future' : '') + '" data-day="' + ds + '"' +
        (heat ? ' style="--heat:' + heat.toFixed(2) + '"' : '') + ' aria-label="' + U.esc(U.fmtDate(ds)) + '">' +
        '<span class="cal-d">' + d + '</span>' + (tot ? '<span class="cal-amt">' + U.esc(shortMoney(tot)) + '</span>' : '') + '</button>';
    }

    const dayList = (byDay[state.day] || []).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const dayTotal = C.sum(dayList);

    root.innerHTML =
      '<div class="page-head"><div><h1>Calendar</h1></div>' +
      '<div class="head-actions"><button class="btn primary" data-add>+ Add expense</button></div></div>' +

      '<section class="card"><div class="card-head cal-head">' +
      '<div class="pp-nav"><button class="icon-btn" data-prev aria-label="Previous month">‹</button><span class="pp-label">' + U.esc(monthLabel(m)) + '</span>' +
      '<button class="icon-btn" data-next aria-label="Next month">›</button>' + (m !== t.slice(0, 7) ? '<button class="btn small ghost" data-now>This month</button>' : '') + '</div>' +
      '<input type="month" class="month-jump" value="' + m + '" aria-label="Go to month">' +
      '</div>' +
      '<div class="cal-sum"><span>Month total <b>' + U.money(monthTotal) + '</b></span><span class="muted">' + list.length + ' expenses</span>' +
      (budget != null ? '<span>Budget <b>' + U.money(budget) + '</b></span><span class="' + (budget - budgetSpent < 0 ? 'budget-over' : 'budget-ok') + '">' +
        (budget - budgetSpent < 0 ? U.money(budgetSpent - budget) + ' over' : U.money(budget - budgetSpent) + ' left') + '</span>' : '') + '</div>' +
      '<div class="cal-grid">' + heads.map(h => '<div class="cal-wd">' + U.esc(h) + '</div>').join('') + cells + '</div></section>' +

      '<section class="card" data-day-panel><div class="card-head"><div><h2>' + U.esc(U.fmtDate(state.day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + '</h2>' +
      '<p class="muted small">' + (dayList.length ? '<span>Total</span> <b>' + U.money(dayTotal) + '</b> · <span>Click an amount to change it.</span>' : 'No expenses on this day.') + '</p></div>' +
      '<button class="btn small primary" data-add-day>+ Add on this day</button></div>' +
      (dayList.length ? '<ul class="tx-list">' + dayList.map(e => '<li data-id="' + e.id + '">' +
        '<span class="tx-icon" style="--c:' + D.catColor(e.categoryId) + '">' + U.esc(D.catIcon(e.subcategoryId || e.categoryId)) + '</span>' +
        '<span class="tx-main"><b>' + U.esc(e.title) + '</b><small>' + U.esc(D.catName(e.categoryId) + (e.subcategoryId ? ' › ' + D.catName(e.subcategoryId) : '')) + ' · ' + U.esc(e.paymentMethod) + '</small></span>' +
        '<span class="tx-amt">' + UI.editableAmount(e) + '</span>' +
        '<span class="row-actions"><button class="icon-btn sm" data-edit title="Edit" aria-label="Edit">✎</button><button class="icon-btn sm danger" data-del title="Delete" aria-label="Delete">🗑</button></span></li>').join('') + '</ul>' : '') +
      '</section>';

    const go = mo => { state.month = mo; render(root); };
    UI.$('[data-prev]', root).addEventListener('click', () => go(U.addMonths(first, -1).slice(0, 7)));
    UI.$('[data-next]', root).addEventListener('click', () => go(U.addMonths(first, 1).slice(0, 7)));
    const now = UI.$('[data-now]', root); if (now) now.addEventListener('click', () => { state.day = t; go(t.slice(0, 7)); });
    const jump = UI.$('.month-jump', root);
    jump.addEventListener('change', () => { if (/^\d{4}-\d{2}$/.test(jump.value)) go(jump.value); });
    UI.$$('[data-day]', root).forEach(b => b.addEventListener('click', () => {
      state.day = b.dataset.day; render(root);
      const p = UI.$('[data-day-panel]', root);
      if (p && window.innerWidth <= 860) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    UI.$('[data-add]', root).addEventListener('click', () => UI.expenseForm(null, { date: state.day }));
    UI.$('[data-add-day]', root).addEventListener('click', () => UI.expenseForm(null, { date: state.day }));
    UI.$$('[data-day-panel] li', root).forEach(li => {
      const id = li.dataset.id;
      UI.$('[data-edit]', li).addEventListener('click', () => UI.expenseForm(D.expense(id)));
      UI.$('[data-del]', li).addEventListener('click', async () => {
        const e = D.expense(id);
        if (await UI.confirm({ title: 'Delete expense?', message: 'Delete <b>' + U.esc(e.title) + '</b> (' + U.money(e.amountMinor) + ', ' + U.esc(U.fmtDate(e.date)) + ')? This cannot be undone.', okText: 'Delete', danger: true })) {
          await UI.deleteWithUndo([id]);
        }
      });
      UI.$('.tx-main', li).addEventListener('click', () => UI.expenseDetails(id));
    });
  }

  // Compact amount for the small day cells: 1234.5 → "1.2k", 87.4 → "87".
  function shortMoney(minor) {
    const v = minor / 100;
    if (v >= 10000) return Math.round(v / 1000) + 'k';
    if (v >= 1000) return (Math.round(v / 100) / 10) + 'k';
    return String(Math.round(v));
  }

  App.views = App.views || {};
  App.views.calendar = { title: 'Calendar', render };
})();
