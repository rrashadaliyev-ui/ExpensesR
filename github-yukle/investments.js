/*
 * INVESTMENTS
 *   Each investment: first amount + later top-ups = invested.
 *   Current value is typed in by hand ("Update value"); profit = value − invested.
 *   "Sell / close" records the money taken out; closed investments show realized profit.
 * Investments are NOT expenses and never affect expense totals, but the money put in
 * (first amount and top-ups, on their dates) counts against that month's budget (data.js budgetSpent).
 */
(function () {
  'use strict';
  const U = App.U, UI = App.ui;
  const state = { show: 'active' }; // active | sold | all

  const signed = m => (m < 0 ? '−' : m > 0 ? '+' : '') + U.money(Math.abs(m));
  const pct = (part, whole) => (whole ? (part < 0 ? '−' : part > 0 ? '+' : '') + Math.abs(part / whole * 100).toFixed(1) + '%' : '');
  const cls = m => (m < 0 ? 'budget-over' : m > 0 ? 'budget-ok' : '');

  function render(root) {
    const D = App.data;
    const t = D.investTotals();
    const keep = v => state.show === 'all' || (state.show === 'active' ? !v.soldDate : !!v.soldDate);
    const list = D.investments.filter(keep).sort((a, b) => (!!a.soldDate - !!b.soldDate) || D.investValue(b) - D.investValue(a));

    root.innerHTML =
      '<div class="page-head"><div><h1>Investments</h1><p class="muted">Track what you invested, what it is worth now, and your profit or loss.</p></div>' +
      '<div class="head-actions"><button class="btn primary" data-new>+ New investment</button></div></div>' +
      '<section class="kpis">' +
      '<div class="card kpi"><div class="kpi-label">Invested</div><div class="kpi-value">' + U.money(t.invested) + '</div><div class="kpi-sub">' + t.active + ' active</div></div>' +
      '<div class="card kpi"><div class="kpi-label">Current value</div><div class="kpi-value">' + U.money(t.value) + '</div><div class="kpi-sub">Portfolio today</div></div>' +
      '<div class="card kpi"><div class="kpi-label">Profit / loss</div><div class="kpi-value ' + cls(t.profit) + '">' + signed(t.profit) + '</div><div class="kpi-sub">' + (pct(t.profit, t.invested) || '—') + '</div></div>' +
      '<div class="card kpi"><div class="kpi-label">Realized profit</div><div class="kpi-value ' + cls(t.realized) + '">' + signed(t.realized) + '</div><div class="kpi-sub">' + t.sold + ' closed</div></div>' +
      '</section>' +
      byKind() +
      '<nav class="tabs" role="tablist">' + [['active', 'Active'], ['sold', 'Closed'], ['all', 'All']].map(([k, l]) =>
        '<button role="tab" class="tab' + (state.show === k ? ' on' : '') + '" data-show="' + k + '">' + l + '</button>').join('') + '</nav>' +
      (list.length ? '<div class="debt-list">' + list.map(card).join('') + '</div>'
        : '<section class="card"><div class="empty"><p class="muted">' + (D.investments.length ? 'Nothing here.' : 'No investments yet.') + '</p>' +
          (D.investments.length ? '' : '<button class="btn primary" data-new>+ New investment</button>') + '</div></section>');

    UI.$$('[data-new]', root).forEach(b => b.addEventListener('click', () => investDialog(null)));
    UI.$$('[data-show]', root).forEach(b => b.addEventListener('click', () => { state.show = b.dataset.show; render(root); }));
    UI.$$('[data-edit]', root).forEach(b => b.addEventListener('click', () => investDialog(D.investment(b.dataset.edit))));
    UI.$$('[data-value]', root).forEach(b => b.addEventListener('click', () => valueDialog(b.dataset.value)));
    UI.$$('[data-topup]', root).forEach(b => b.addEventListener('click', () => topupDialog(b.dataset.topup)));
    UI.$$('[data-edit-top]', root).forEach(b => b.addEventListener('click', () => { const [id, cid] = b.dataset.editTop.split('|'); topupDialog(id, cid); }));
    UI.$$('[data-sell]', root).forEach(b => b.addEventListener('click', () => sellDialog(b.dataset.sell)));
    UI.$$('[data-reopen]', root).forEach(b => b.addEventListener('click', async () => {
      if (await UI.confirm({ title: 'Reopen investment?', message: 'It becomes active again and the sale is removed.', okText: 'Reopen' })) {
        await D.sellInvestment(b.dataset.reopen, null); UI.toast('Reopened');
      }
    }));
    UI.$$('[data-del]', root).forEach(b => b.addEventListener('click', async () => {
      const v = D.investment(b.dataset.del);
      if (await UI.confirm({ title: 'Delete investment?', message: U.esc(v.name) + ' · ' + U.money(D.invested(v)), okText: 'Delete', danger: true })) {
        await D.deleteInvestment(v.id); UI.toast('Deleted');
      }
    }));
    UI.$$('[data-del-top]', root).forEach(b => b.addEventListener('click', async () => {
      const [id, cid] = b.dataset.delTop.split('|');
      if (await UI.confirm({ title: 'Remove top-up?', message: U.esc(b.dataset.label), okText: 'Remove', danger: true })) { await D.removeContribution(id, cid); UI.toast('Removed'); }
    }));
  }

  // Share of the active portfolio per investment type.
  function byKind() {
    const D = App.data, act = D.investments.filter(v => !v.soldDate);
    if (act.length < 2) return '';
    const total = act.reduce((s, v) => s + D.investValue(v), 0) || 1;
    const rows = D.INVEST_KINDS.map(([k, label, icon]) => {
      const l = act.filter(v => v.kind === k);
      return { label, icon, value: l.reduce((s, v) => s + D.investValue(v), 0), n: l.length };
    }).filter(r => r.n).sort((a, b) => b.value - a.value);
    return '<section class="card"><h2>By type</h2><ul class="kind-bars">' + rows.map(r =>
      '<li><span class="kb-name">' + r.icon + ' <span>' + r.label + '</span></span><b>' + U.money(r.value) + '</b><span class="muted small">' + (r.value / total * 100).toFixed(1) + '%</span>' +
      '<div class="budget-bar ok thin"><span style="width:' + Math.max(0, Math.min(100, r.value / total * 100)).toFixed(1) + '%"></span></div></li>').join('') + '</ul></section>';
  }

  function card(v) {
    const D = App.data;
    const [, kindLabel, icon] = D.investKind(v.kind);
    const inv = D.invested(v), val = D.investValue(v), prof = val - inv;
    const tops = (v.contributions || []).slice().sort((a, b) => a.date.localeCompare(b.date));
    return '<article class="debt invest ' + (prof < 0 ? 'loss' : '') + (v.soldDate ? ' done' : '') + '">' +
      '<div class="debt-head"><span class="debt-avatar">' + icon + '</span>' +
      '<div class="debt-main"><b>' + U.esc(v.name) + '</b><span class="muted small"><span>' + kindLabel + '</span> · ' + U.esc(U.fmtDate(v.date)) + '</span></div>' +
      '<div class="debt-amt"><b>' + U.money(val) + '</b><span class="small ' + cls(prof) + '">' + signed(prof) + (inv ? ' (' + pct(prof, inv) + ')' : '') + '</span></div></div>' +
      '<div class="inv-lines muted small"><span>Invested <b>' + U.money(inv) + '</b></span>' +
      (v.soldDate ? '<span><span class="tag ok">Closed</span> ' + U.esc(U.fmtDate(v.soldDate)) + '</span>'
        : (v.currentValueMinor != null ? '<span>Value updated ' + U.esc(U.fmtDate(v.valueDate)) + '</span>' : '<span>No value entered yet</span>')) + '</div>' +
      (v.note ? '<p class="muted small debt-note">' + U.esc(v.note) + '</p>' : '') +
      (tops.length ? '<ul class="pay-list"><li><span>' + U.esc(U.fmtDate(v.date)) + ' · <span>First amount</span></span><span>' + U.money(v.amountMinor) + '</span><span></span></li>' + tops.map(c =>
        '<li><span>' + U.esc(U.fmtDate(c.date)) + ' · <span>Top-up</span></span><span>' + U.money(c.amountMinor) + '</span><span class="row-btns"><button class="icon-btn sm" data-edit-top="' + v.id + '|' + c.id + '" title="Edit" aria-label="Edit">✎</button><button class="icon-btn sm danger" data-del-top="' + v.id + '|' + c.id + '" data-label="' + U.esc(U.fmtDate(c.date) + ' · ' + U.money(c.amountMinor)) + '" aria-label="Remove top-up">✕</button></span></li>').join('') + '</ul>' : '') +
      '<div class="cat-actions">' +
      (v.soldDate ? '<button class="btn small ghost" data-sell="' + v.id + '">Edit sale</button><button class="btn small ghost" data-reopen="' + v.id + '">Reopen</button>'
        : '<button class="btn small primary" data-value="' + v.id + '">Update value</button><button class="btn small ghost" data-topup="' + v.id + '">+ Top-up</button><button class="btn small ghost" data-sell="' + v.id + '">Sell / close</button>') +
      '<span class="spacer"></span><button class="icon-btn" data-edit="' + v.id + '" title="Edit" aria-label="Edit">✎</button>' +
      '<button class="icon-btn danger" data-del="' + v.id + '" title="Delete" aria-label="Delete">🗑</button></div></article>';
  }

  function amountField(id, label, value, hint) {
    return '<div class="field"><label for="' + id + '">' + label + '</label><div class="amount-wrap"><input id="' + id + '" inputmode="decimal" autocomplete="off" placeholder="0.00" value="' + (value != null ? U.minorToInput(value) : '') + '">' +
      '<span class="cur">' + U.esc(App.data.settings.currency) + '</span></div>' + (hint ? '<p class="muted small">' + hint + '</p>' : '') + '</div>';
  }

  // Shared modal wiring: run save(body) on Save / Enter, show errors in the form.
  function formModal(title, html, save, okText) {
    const body = UI.h('<form novalidate>' + html + '<div class="form-error" hidden></div></form>');
    const m = UI.modal({ title, body, footer: '<button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-ok>' + (okText || 'Save') + '</button>' });
    let busy = false;
    const run = async () => {
      if (busy) return; busy = true;
      try { await save(body); m.close(); }
      catch (e) { const err = UI.$('.form-error', body); err.textContent = e.message; err.hidden = false; }
      busy = false;
    };
    UI.$('[data-ok]', m.el).addEventListener('click', run);
    body.addEventListener('submit', e => { e.preventDefault(); run(); });
    return body;
  }

  function investDialog(existing) {
    const D = App.data, v = existing || { kind: 'stocks', date: U.today() };
    formModal(existing ? 'Edit investment' : 'New investment',
      '<div class="row2"><div class="field"><label for="i-kind">Type</label><select id="i-kind">' + D.INVEST_KINDS.map(([k, l, ic]) =>
        '<option value="' + k + '"' + (v.kind === k ? ' selected' : '') + '>' + ic + ' ' + App.i18n.t(l) + '</option>').join('') + '</select></div>' +
      '<div class="field"><label for="i-name">Name <span class="req">*</span></label><input id="i-name" maxlength="60" autocomplete="off" placeholder="e.g. Apple shares" value="' + U.esc(v.name || '') + '"></div></div>' +
      '<div class="row2">' + amountField('i-amt', (existing && (v.contributions || []).length ? 'First amount' : 'Amount invested') + ' <span class="req">*</span>', existing ? v.amountMinor : null) +
      '<div class="field"><label for="i-date">Date <span class="req">*</span></label><input id="i-date" type="date" value="' + v.date + '"></div></div>' +
      amountField('i-val', 'Current value <span class="muted">(optional)</span>', v.currentValueMinor, 'Leave empty if you do not know it yet – the invested amount is used.') +
      '<div class="field"><label for="i-note">Note <span class="muted">(optional)</span></label><textarea id="i-note" rows="2" maxlength="500">' + U.esc(v.note || '') + '</textarea></div>',
      async body => {
        await D.saveInvestment({ id: existing && existing.id, kind: UI.$('#i-kind', body).value, name: UI.$('#i-name', body).value, amount: UI.$('#i-amt', body).value,
          date: UI.$('#i-date', body).value, currentValue: UI.$('#i-val', body).value, note: UI.$('#i-note', body).value });
        UI.toast('Saved');
      });
  }

  function valueDialog(id) {
    const D = App.data, v = D.investment(id);
    formModal('Update value', '<p>' + U.esc(v.name) + ' · <span class="muted">Invested</span> <b>' + U.money(D.invested(v)) + '</b></p>' +
      amountField('v-val', 'What is it worth today?', D.investValue(v)),
      async body => { await D.setInvestmentValue(id, UI.$('#v-val', body).value); UI.toast('Value updated'); });
  }

  // cid given = edit that top-up, otherwise add a new one.
  function topupDialog(id, cid) {
    const D = App.data, v = D.investment(id);
    const c = cid ? (v.contributions || []).find(x => x.id === cid) : null;
    formModal(c ? 'Edit top-up' : 'Add top-up', '<p>' + U.esc(v.name) + '</p><div class="row2">' + amountField('t-amt', 'Amount added', c ? c.amountMinor : null) +
      '<div class="field"><label for="t-date">Date</label><input id="t-date" type="date" value="' + (c ? c.date : U.today()) + '"></div></div>' +
      '<p class="muted small">Money you added to this investment later.</p>',
      async body => {
        if (c) await D.updateContribution(id, cid, UI.$('#t-amt', body).value, UI.$('#t-date', body).value);
        else await D.addContribution(id, UI.$('#t-amt', body).value, UI.$('#t-date', body).value);
        UI.toast('Top-up saved');
      });
  }

  // Also used to edit the sale of an already closed investment.
  function sellDialog(id) {
    const D = App.data, v = D.investment(id), sold = !!v.soldDate;
    formModal(sold ? 'Edit sale' : 'Sell / close', '<p>' + U.esc(v.name) + ' · <span class="muted">Invested</span> <b>' + U.money(D.invested(v)) + '</b></p><div class="row2">' +
      amountField('s-amt', 'Money received', D.investValue(v)) +
      '<div class="field"><label for="s-date">Date</label><input id="s-date" type="date" value="' + (sold ? v.soldDate : U.today()) + '"></div></div>' +
      (sold ? '' : '<p class="muted small">The investment moves to “Closed” and its profit counts as realized.</p>'),
      async body => { await D.sellInvestment(id, { amount: UI.$('#s-amt', body).value, date: UI.$('#s-date', body).value }); UI.toast(sold ? 'Saved' : 'Closed'); }, sold ? 'Save' : 'Close investment');
  }

  App.views = App.views || {};
  App.views.investments = { title: 'Investments', render, openDialog: investDialog };
})();
