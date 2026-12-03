/*
 * ONE-TIME EXPENSES
 *   Big, rare purchases (a car, a wedding, a renovation, a laptop) kept apart from regular
 *   expenses so category totals and averages stay realistic.
 *   They ARE counted in the Dashboard totals (dashboard.js onetimeIn) and in the monthly Budget
 *   (data.js budgetSpent), but not in categories, the Expenses list or Reports.
 */
(function () {
  'use strict';
  const U = App.U, UI = App.ui;
  const state = { year: 'all', kind: '' };

  function render(root) {
    const D = App.data;
    const years = Array.from(new Set(D.onetime.map(o => o.date.slice(0, 4)).concat([U.today().slice(0, 4)]))).sort().reverse();
    if (state.year !== 'all' && !years.includes(state.year)) state.year = 'all';
    const inYear = D.onetime.filter(o => state.year === 'all' || o.date.slice(0, 4) === state.year);
    const list = inYear.filter(o => !state.kind || o.kind === state.kind).sort((a, b) => b.date.localeCompare(a.date) || b.amountMinor - a.amountMinor);
    const total = inYear.reduce((s, o) => s + o.amountMinor, 0);
    const thisYear = U.today().slice(0, 4);
    const yearTotal = D.onetime.filter(o => o.date.slice(0, 4) === thisYear).reduce((s, o) => s + o.amountMinor, 0);
    const largest = inYear.reduce((m, o) => (!m || o.amountMinor > m.amountMinor ? o : m), null);
    const shownTotal = list.reduce((s, o) => s + o.amountMinor, 0);

    root.innerHTML =
      '<div class="page-head"><div><h1>One-time expenses</h1><p class="muted">Big, rare purchases – kept apart so your monthly spending stays realistic.</p></div>' +
      '<div class="head-actions">' + (D.onetime.length ? '<button class="btn ghost" data-csv>Export CSV</button>' : '') + '<button class="btn primary" data-new>+ One-time expense</button></div></div>' +
      '<section class="kpis three">' +
      '<div class="card kpi"><div class="kpi-label">' + (state.year === 'all' ? 'Total (all years)' : 'Total in ' + state.year) + '</div><div class="kpi-value">' + U.money(total) + '</div><div class="kpi-sub">' + inYear.length + ' items</div></div>' +
      '<div class="card kpi"><div class="kpi-label">This year</div><div class="kpi-value">' + U.money(yearTotal) + '</div><div class="kpi-sub">≈ ' + U.money(Math.round(yearTotal / 12)) + ' per month</div></div>' +
      '<div class="card kpi"><div class="kpi-label">Largest</div><div class="kpi-value">' + (largest ? U.money(largest.amountMinor) : '—') + '</div><div class="kpi-sub">' + (largest ? U.esc(largest.title) : '') + '</div></div>' +
      '</section>' +
      '<p class="muted small ot-note">ℹ️ Counted in the Dashboard totals and the monthly budget. Not in categories or Reports.</p>' +
      '<nav class="tabs" role="tablist">' + [['all', 'All years']].concat(years.map(y => [y, y])).map(([k, l]) =>
        '<button role="tab" class="tab' + (state.year === k ? ' on' : '') + '" data-year="' + k + '">' + l + '</button>').join('') + '</nav>' +
      byKind(inYear, total) +
      '<section class="card"><div class="card-head"><h2>' + (state.kind ? D.onetimeKind(state.kind)[2] + ' <span>' + D.onetimeKind(state.kind)[1] + '</span>' : 'All items') + '</h2>' +
      '<select data-kind aria-label="Type"><option value="">All types</option>' + D.ONETIME_KINDS.map(([k, l, ic]) => '<option value="' + k + '"' + (state.kind === k ? ' selected' : '') + '>' + ic + ' ' + App.i18n.t(l) + '</option>').join('') + '</select></div>' +
      (list.length ? '<ul class="ot-list">' + list.map(row).join('') + '</ul><div class="ot-total"><span>Total</span><b>' + U.money(shownTotal) + '</b></div>'
        : '<div class="empty small"><p class="muted">' + (D.onetime.length ? 'Nothing here.' : 'No one-time expenses yet.') + '</p></div>') +
      '</section>';

    UI.$$('[data-new]', root).forEach(b => b.addEventListener('click', () => dialog(null)));
    UI.$$('[data-year]', root).forEach(b => b.addEventListener('click', () => { state.year = b.dataset.year; render(root); }));
    UI.$$('[data-pick-kind]', root).forEach(b => b.addEventListener('click', () => { state.kind = state.kind === b.dataset.pickKind ? '' : b.dataset.pickKind; render(root); }));
    UI.$('[data-kind]', root).addEventListener('change', e => { state.kind = e.target.value; render(root); });
    UI.$$('[data-edit]', root).forEach(b => b.addEventListener('click', () => dialog(D.onetimeItem(b.dataset.edit))));
    UI.$$('[data-del]', root).forEach(b => b.addEventListener('click', async () => {
      const o = D.onetimeItem(b.dataset.del);
      if (await UI.confirm({ title: 'Delete one-time expense?', message: U.esc(o.title) + ' · ' + U.money(o.amountMinor), okText: 'Delete', danger: true })) {
        await D.deleteOnetime(o.id); UI.toast('Deleted');
      }
    }));
    const csv = UI.$('[data-csv]', root);
    if (csv) csv.addEventListener('click', () => {
      const rows = [['Date', 'Title', 'Type', 'Amount', 'Note']].concat(D.onetime.slice().sort((a, b) => a.date.localeCompare(b.date))
        .map(o => [o.date, o.title, App.i18n.t(D.onetimeKind(o.kind)[1]), U.minorToNumber(o.amountMinor), o.note || '']));
      UI.download('one-time-expenses-' + U.today() + '.csv', UI.toCSV(rows), 'text/csv;charset=utf-8');
    });
  }

  function byKind(items, total) {
    const D = App.data;
    if (!items.length) return '';
    const rows = D.ONETIME_KINDS.map(([k, label, icon]) => {
      const l = items.filter(o => o.kind === k);
      return { k, label, icon, value: l.reduce((s, o) => s + o.amountMinor, 0), n: l.length };
    }).filter(r => r.n).sort((a, b) => b.value - a.value);
    return '<section class="card"><h2>By type</h2><ul class="kind-bars">' + rows.map(r =>
      '<li class="clickable' + (state.kind === r.k ? ' on' : '') + '" data-pick-kind="' + r.k + '"><span class="kb-name">' + r.icon + ' <span>' + r.label + '</span></span><b>' + U.money(r.value) + '</b>' +
      '<span class="muted small">' + (r.value / (total || 1) * 100).toFixed(1) + '%</span>' +
      '<div class="budget-bar thin"><span style="width:' + Math.min(100, r.value / (total || 1) * 100).toFixed(1) + '%;background:var(--accent)"></span></div></li>').join('') + '</ul></section>';
  }

  function row(o) {
    const [, label, icon] = App.data.onetimeKind(o.kind);
    return '<li><span class="ot-icon">' + icon + '</span><div class="ot-main"><b>' + U.esc(o.title) + '</b>' +
      '<span class="muted small">' + U.esc(U.fmtDate(o.date)) + ' · <span>' + label + '</span></span>' + (o.note ? '<span class="muted small">' + U.esc(o.note) + '</span>' : '') + '</div>' +
      '<b class="ot-amt">' + U.money(o.amountMinor) + '</b>' +
      '<span class="ot-act"><button class="icon-btn" data-edit="' + o.id + '" title="Edit" aria-label="Edit">✎</button><button class="icon-btn danger" data-del="' + o.id + '" title="Delete" aria-label="Delete">🗑</button></span></li>';
  }

  function dialog(existing) {
    const D = App.data, o = existing || { kind: state.kind || 'home', date: U.today() };
    const body = UI.h('<form novalidate>' +
      '<div class="field"><label for="o-title">Title <span class="req">*</span></label><input id="o-title" maxlength="80" autocomplete="off" placeholder="e.g. New refrigerator" value="' + U.esc(o.title || '') + '"></div>' +
      '<div class="field"><label for="o-kind">Type</label><select id="o-kind">' + D.ONETIME_KINDS.map(([k, l, ic]) => '<option value="' + k + '"' + (o.kind === k ? ' selected' : '') + '>' + ic + ' ' + App.i18n.t(l) + '</option>').join('') + '</select></div>' +
      '<div class="row2"><div class="field"><label for="o-amt">Amount <span class="req">*</span></label><div class="amount-wrap"><input id="o-amt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="' + (o.amountMinor ? U.minorToInput(o.amountMinor) : '') + '"><span class="cur">' + U.esc(D.settings.currency) + '</span></div></div>' +
      '<div class="field"><label for="o-date">Date <span class="req">*</span></label><input id="o-date" type="date" value="' + o.date + '"></div></div>' +
      '<div class="field"><label for="o-note">Note <span class="muted">(optional)</span></label><textarea id="o-note" rows="2" maxlength="500">' + U.esc(o.note || '') + '</textarea></div>' +
      '<div class="form-error" hidden></div></form>');
    const m = UI.modal({ title: existing ? 'Edit one-time expense' : 'New one-time expense', body, footer: '<button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>' });
    let saving = false;
    const save = async () => {
      if (saving) return; saving = true;
      try {
        await D.saveOnetime({ id: existing && existing.id, title: UI.$('#o-title', body).value, kind: UI.$('#o-kind', body).value,
          amount: UI.$('#o-amt', body).value, date: UI.$('#o-date', body).value, note: UI.$('#o-note', body).value });
        UI.toast('Saved'); m.close();
      } catch (e) { const err = UI.$('.form-error', body); err.textContent = e.message; err.hidden = false; }
      saving = false;
    };
    UI.$('[data-ok]', m.el).addEventListener('click', save);
    body.addEventListener('submit', e => { e.preventDefault(); save(); });
  }

  App.views = App.views || {};
  App.views.onetime = { title: 'One-time expenses', render, openDialog: dialog };
})();
