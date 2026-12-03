/*
 * DATA LAYER (business rules)
 * ---------------------------
 * Keeps an in-memory copy of all records, validates every change, writes it through
 * App.storage, then emits a "change" event so every screen recalculates immediately.
 *
 * Records
 *   Category    { id, name, parentId (null = top-level category, else id of parent),
 *                 color, icon, archived, archivedAt, createdAt, updatedAt }
 *   Expense     { id, title, amountMinor (integer cents), categoryId, subcategoryId (or null),
 *                 date "YYYY-MM-DD" (when it was spent), paymentMethod, notes,
 *                 createdAt (ISO, when it was entered), updatedAt }
 *   Settings    { id: "app", currency, weekStart, theme, schemaVersion }
 *
 * Historical safety
 *   Expenses reference categories by id, so renaming a category never changes history.
 *   A category that still has expenses is never physically deleted: it is "archived"
 *   (hidden from pickers, still shown in reports) unless the user moves its expenses first.
 */
(function () {
  'use strict';
  const U = App.U;

  const PAYMENT_METHODS = ['Cash', 'Card', 'Bank Transfer', 'Other'];
  const SCHEMA_VERSION = 1;
  const DEFAULT_SETTINGS = { id: 'app', currency: 'AZN', weekStart: 1, theme: 'system', schemaVersion: SCHEMA_VERSION };

  const PALETTE = ['#2563eb', '#16a34a', '#ea580c', '#9333ea', '#db2777', '#0891b2', '#ca8a04', '#dc2626',
    '#4f46e5', '#059669', '#c2410c', '#7c3aed', '#0d9488', '#be123c', '#65a30d', '#475569'];
  const ICONS = ['🍔', '🛒', '🍽️', '☕', '🛵', '🚗', '⛽', '🚕', '🚌', '🏠', '💡', '💧', '🌐', '🛍️', '👕', '💻',
    '🧴', '💊', '🏥', '🎓', '🎬', '🎮', '✈️', '🏨', '🎁', '🐾', '👶', '💼', '📱', '🏋️', '💇', '🔧', '📚', '💳', '🧾', '📦'];

  // Azerbaijani names of the default categories / subcategories (English → Azerbaijani).
  const DEFAULT_NAMES_AZ = {
    Food: 'Qida', Groceries: 'Ərzaq', Restaurants: 'Restoranlar', Coffee: 'Kofe', Delivery: 'Çatdırılma',
    Transportation: 'Nəqliyyat', Fuel: 'Yanacaq', Taxi: 'Taksi', 'Public Transport': 'İctimai nəqliyyat',
    Home: 'Ev', Rent: 'Kirayə', Electricity: 'Elektrik', Water: 'Su', Internet: 'İnternet',
    Shopping: 'Alış-veriş', Clothes: 'Geyim', Electronics: 'Elektronika', 'Personal Items': 'Şəxsi əşyalar'
  };
  const DEFAULT_NAMES_EN = Object.fromEntries(Object.entries(DEFAULT_NAMES_AZ).map(([en, az]) => [az, en]));
  const defaultName = (en, lang) => (lang === 'az' ? DEFAULT_NAMES_AZ[en] || en : en);
  const curLang = () => (App.i18n && App.i18n.lang) || 'en';

  const DEFAULT_CATEGORIES = [
    ['Food', '🍔', ['Groceries', 'Restaurants', 'Coffee', 'Delivery']],
    ['Transportation', '🚗', ['Fuel', 'Taxi', 'Public Transport']],
    ['Home', '🏠', ['Rent', 'Electricity', 'Water', 'Internet']],
    ['Shopping', '🛍️', ['Clothes', 'Electronics', 'Personal Items']]
  ];

  // Investment types and one-time expense types: [key, English label, icon]. Labels are translated by i18n.
  const INVEST_KINDS = [['stocks', 'Stocks & funds', '📈'], ['deposit', 'Bank deposit', '🏦'], ['realestate', 'Real estate', '🏠'],
    ['gold', 'Gold & metals', '🥇'], ['crypto', 'Crypto', '🪙'], ['business', 'Business', '💼'], ['other', 'Other', '📦']];
  const ONETIME_KINDS = [['home', 'Home & repair', '🔨'], ['furniture', 'Furniture & appliances', '🛋️'], ['electronics', 'Electronics', '💻'],
    ['vehicle', 'Vehicle', '🚗'], ['medical', 'Medical', '🏥'], ['education', 'Education', '🎓'], ['travel', 'Travel', '✈️'],
    ['events', 'Wedding & events', '🎉'], ['gifts', 'Gifts', '🎁'], ['fees', 'Documents & fees', '📄'], ['other', 'Other', '📦']];

  const listeners = [];
  const D = {
    PAYMENT_METHODS, PALETTE, ICONS,
    expenses: [],
    categories: [],
    debts: [],
    investments: [],
    onetime: [],
    INVEST_KINDS, ONETIME_KINDS,
    settings: Object.assign({}, DEFAULT_SETTINGS),
    catById: new Map(),

    on(fn) { listeners.push(fn); },
    emit(reason) { listeners.forEach(fn => { try { fn(reason); } catch (e) { console.error(e); } }); },

    async load() {
      await App.storage.init();
      const [expenses, categories, settings, debts, investments, onetime] = await Promise.all([
        App.storage.getAll('expenses'), App.storage.getAll('categories'), App.storage.getAll('settings'), App.storage.getAll('debts'),
        App.storage.getAll('investments'), App.storage.getAll('onetime')
      ]);
      this.expenses = expenses;
      this.categories = categories;
      this.debts = debts;
      this.investments = investments;
      this.onetime = onetime;
      this.settings = Object.assign({}, DEFAULT_SETTINGS, settings.find(s => s.id === 'app') || {});
      this.reindex();
      if (!settings.length && !categories.length && !expenses.length) {
        await this.seedDefaultCategories();
        await App.storage.put('settings', this.settings);
      }
      this.loaded = true;
    },

    // Re-read everything from storage (used to pick up changes made on another device).
    async reload() {
      const [expenses, categories, settings, debts, investments, onetime] = await Promise.all([
        App.storage.getAll('expenses'), App.storage.getAll('categories'), App.storage.getAll('settings'), App.storage.getAll('debts'),
        App.storage.getAll('investments'), App.storage.getAll('onetime')
      ]);
      const sig = l => l.length + ':' + l.reduce((m, r) => (r.updatedAt || '') > m ? r.updatedAt : m, '');
      const newSettings = Object.assign({}, DEFAULT_SETTINGS, settings.find(s => s.id === 'app') || {});
      const changed = sig(expenses) !== sig(this.expenses) || sig(categories) !== sig(this.categories) ||
        sig(debts) !== sig(this.debts) || sig(investments) !== sig(this.investments) || sig(onetime) !== sig(this.onetime) ||
        JSON.stringify(newSettings) !== JSON.stringify(this.settings);
      this.expenses = expenses; this.categories = categories; this.debts = debts; this.investments = investments; this.onetime = onetime;
      this.settings = newSettings;
      this.reindex();
      if (changed) this.emit('sync');
    },

    reindex() { this.catById = new Map(this.categories.map(c => [c.id, c])); },

    /* ================= Categories ================= */

    cat(id) { return id ? this.catById.get(id) || null : null; },
    topCategories(includeArchived) {
      return this.categories.filter(c => !c.parentId && (includeArchived || !c.archived)).sort(byName);
    },
    subcategories(parentId, includeArchived) {
      return this.categories.filter(c => c.parentId === parentId && (includeArchived || !c.archived)).sort(byName);
    },
    catName(id) {
      const c = this.cat(id);
      if (!c) return '(unknown)';
      return c.name + (c.archived ? ' (deleted)' : '');
    },
    catColor(id) {
      const c = this.cat(id);
      if (!c) return '#94a3b8';
      return c.parentId ? (this.cat(c.parentId) || c).color : c.color;
    },
    catIcon(id) { const c = this.cat(id); return (c && c.icon) || (c && c.parentId && this.catIcon(c.parentId)) || '🏷️'; },
    expenseCountFor(catId) {
      return this.expenses.filter(e => e.categoryId === catId || e.subcategoryId === catId).length;
    },

    async saveCategory(input) {
      const name = String(input.name || '').trim();
      if (!name) throw new Error('Name is required.');
      if (name.length > 60) throw new Error('Name is too long (max 60 characters).');
      const parentId = input.parentId || null;
      if (parentId) {
        const p = this.cat(parentId);
        if (!p || p.parentId) throw new Error('Parent category not found.');
      }
      const clash = this.categories.find(c => (c.parentId || null) === parentId && !c.archived &&
        U.norm(c.name) === U.norm(name) && c.id !== input.id);
      if (clash) throw new Error((parentId ? 'A subcategory' : 'A category') + ' named "' + clash.name + '" already exists here.');

      const now = new Date().toISOString();
      let rec;
      if (input.id) {
        const old = this.cat(input.id);
        if (!old) throw new Error('Category not found.');
        rec = Object.assign({}, old, { name, color: input.color || old.color, icon: input.icon || old.icon, updatedAt: now });
      } else {
        const usedColors = this.topCategories(true).map(c => c.color);
        rec = {
          id: U.uid(), name, parentId,
          color: input.color || PALETTE.find(p => !usedColors.includes(p)) || PALETTE[this.categories.length % PALETTE.length],
          icon: input.icon || (parentId ? '' : '🏷️'),
          archived: false, archivedAt: null, createdAt: now, updatedAt: now
        };
      }
      await App.storage.put('categories', rec);
      upsert(this.categories, rec); this.reindex();
      this.emit('categories');
      return rec;
    },

    /*
     * Delete a category or subcategory.
     *   options.moveTo = { categoryId, subcategoryId }  -> move affected expenses first, then delete permanently
     *   no moveTo and expenses exist                     -> archive (soft delete, history preserved)
     *   no expenses at all                               -> delete permanently
     */
    async deleteCategory(id, options) {
      const c = this.cat(id);
      if (!c) throw new Error('Category not found.');
      const ids = [id].concat(c.parentId ? [] : this.categories.filter(s => s.parentId === id).map(s => s.id));
      const affected = this.expenses.filter(e => ids.includes(e.categoryId) || ids.includes(e.subcategoryId));
      const now = new Date().toISOString();

      if (options && options.moveTo) {
        const tgt = options.moveTo;
        this.validateCategoryPair(tgt.categoryId, tgt.subcategoryId || null, true);
        if (ids.includes(tgt.categoryId) || ids.includes(tgt.subcategoryId)) throw new Error('Choose a different target category.');
        const moved = affected.map(e => Object.assign({}, e, { categoryId: tgt.categoryId, subcategoryId: tgt.subcategoryId || null, updatedAt: now }));
        // Subcategory being deleted, moving to its own parent with no sub = keep category
        await App.storage.putMany('expenses', moved);
        moved.forEach(m => upsert(this.expenses, m));
        await App.storage.removeMany('categories', ids);
        this.categories = this.categories.filter(x => !ids.includes(x.id));
        this.reindex(); this.emit('categories');
        return { mode: 'moved', count: moved.length };
      }

      if (affected.length) {
        // Archive only the items that are actually referenced; delete unused subcategories.
        const used = new Set(); affected.forEach(e => { used.add(e.categoryId); if (e.subcategoryId) used.add(e.subcategoryId); });
        const toArchive = ids.filter(x => used.has(x) || x === id).map(x => Object.assign({}, this.cat(x), { archived: true, archivedAt: now, updatedAt: now }));
        const toDelete = ids.filter(x => !used.has(x) && x !== id);
        await App.storage.putMany('categories', toArchive);
        if (toDelete.length) await App.storage.removeMany('categories', toDelete);
        toArchive.forEach(r => upsert(this.categories, r));
        this.categories = this.categories.filter(x => !toDelete.includes(x.id));
        this.reindex(); this.emit('categories');
        return { mode: 'archived', count: affected.length };
      }

      await App.storage.removeMany('categories', ids);
      this.categories = this.categories.filter(x => !ids.includes(x.id));
      this.reindex(); this.emit('categories');
      return { mode: 'deleted', count: 0 };
    },

    async restoreCategory(id) {
      const c = this.cat(id);
      if (!c) return;
      const now = new Date().toISOString();
      const recs = [Object.assign({}, c, { archived: false, archivedAt: null, updatedAt: now })];
      const p = c.parentId && this.cat(c.parentId);
      if (p && p.archived) recs.push(Object.assign({}, p, { archived: false, archivedAt: null, updatedAt: now }));
      for (const r of recs) {
        const clash = this.categories.find(x => (x.parentId || null) === (r.parentId || null) && !x.archived && x.id !== r.id && U.norm(x.name) === U.norm(r.name));
        if (clash) throw new Error('An active category named "' + clash.name + '" already exists. Rename it first.');
      }
      await App.storage.putMany('categories', recs);
      recs.forEach(r => upsert(this.categories, r)); this.reindex();
      this.emit('categories');
    },

    validateCategoryPair(categoryId, subcategoryId, requireActive) {
      const c = this.cat(categoryId);
      if (!c || c.parentId) throw new Error('Please choose a category.');
      if (requireActive && c.archived) throw new Error('This category was deleted. Choose another one.');
      if (subcategoryId) {
        const s = this.cat(subcategoryId);
        if (!s || s.parentId !== categoryId) throw new Error('Subcategory does not belong to the selected category.');
        if (requireActive && s.archived) throw new Error('This subcategory was deleted. Choose another one.');
      }
    },

    /*
     * Rename the default categories into the given language ('az' or 'en').
     * Only names that are still exactly a default name are changed – anything the user
     * created or renamed is left alone. Expenses are linked by id, so history is unaffected.
     */
    async translateDefaultCategories(lang) {
      const map = lang === 'az' ? DEFAULT_NAMES_AZ : DEFAULT_NAMES_EN;
      const now = new Date().toISOString();
      const changed = [];
      this.categories.forEach(c => {
        const target = map[c.name];
        if (!target) return;
        const clash = this.categories.some(x => x.id !== c.id && (x.parentId || null) === (c.parentId || null) && U.norm(x.name) === U.norm(target));
        if (!clash) changed.push(Object.assign({}, c, { name: target, updatedAt: now }));
      });
      if (!changed.length) return 0;
      await App.storage.putMany('categories', changed);
      changed.forEach(r => upsert(this.categories, r)); this.reindex();
      this.emit('categories');
      return changed.length;
    },

    async seedDefaultCategories() {
      const now = new Date().toISOString();
      const recs = [];
      const lang = curLang();
      DEFAULT_CATEGORIES.forEach(([name, icon, subs], i) => {
        const id = U.uid();
        recs.push({ id, name: defaultName(name, lang), parentId: null, color: PALETTE[i], icon, archived: false, archivedAt: null, createdAt: now, updatedAt: now });
        subs.forEach(s => recs.push({ id: U.uid(), name: defaultName(s, lang), parentId: id, color: PALETTE[i], icon: '', archived: false, archivedAt: null, createdAt: now, updatedAt: now }));
      });
      await App.storage.putMany('categories', recs);
      this.categories = this.categories.concat(recs); this.reindex();
    },

    /* ================= Expenses ================= */

    expense(id) { return this.expenses.find(e => e.id === id) || null; },

    // Validates and normalises raw form input. Throws Error with a user-friendly message.
    validateExpense(input, existing) {
      let title = String(input.title || '').trim(); // optional: filled with the category name below
      if (title.length > 120) throw new Error('Title is too long (max 120 characters).');
      let amountMinor = input.amountMinor;
      if (amountMinor == null) {
        const p = U.parseAmount(input.amount);
        if (!p.ok) throw new Error(p.error);
        amountMinor = p.value;
      }
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error('Amount must be greater than zero.');
      // Foreign currency: the typed amount is in `currency`; convert it to the main currency with `rate`
      // (1 unit of currency = rate units of the main currency). The original is kept for display.
      let origCurrency = null, origAmountMinor = null, rate = null;
      const main = this.settings.currency;
      if (input.currency && input.currency !== main) {
        rate = typeof input.rate === 'number' ? input.rate : U.parseRate(input.rate);
        if (!rate) throw new Error('Please enter the exchange rate.');
        origCurrency = input.currency; origAmountMinor = amountMinor;
        amountMinor = Math.round(origAmountMinor * rate);
        if (amountMinor <= 0) throw new Error('Amount must be greater than zero.');
      }
      if (!U.isValidDateStr(input.date)) throw new Error('Please choose a valid date.');
      const categoryId = input.categoryId || null;
      const subcategoryId = input.subcategoryId || null;
      // Existing expenses may keep an archived category they already had; new choices must be active.
      const unchangedCats = existing && existing.categoryId === categoryId && (existing.subcategoryId || null) === subcategoryId;
      this.validateCategoryPair(categoryId, subcategoryId, !unchangedCats);
      // No title typed → use the subcategory (or category) name, e.g. "Groceries".
      if (!title) title = this.cat(subcategoryId || categoryId).name;
      const paymentMethod = PAYMENT_METHODS.includes(input.paymentMethod) ? input.paymentMethod : 'Other';
      const notes = String(input.notes || '').trim().slice(0, 1000);
      return { title, amountMinor, origCurrency, origAmountMinor, rate, date: input.date, categoryId, subcategoryId, paymentMethod, notes };
    },

    /*
     * Change the MAIN currency (the one all totals use).
     *   mode 'convert' – every stored amount is multiplied by rate (1 old = rate new): expenses, debts,
     *                    budgets and favourites. Foreign expenses keep their original amount.
     *   mode 'label'   – only the currency code changes (amounts were already in that currency).
     */
    async changeMainCurrency(newCur, mode, rateInput) {
      const old = this.settings.currency;
      if (!newCur || newCur === old) return;
      if (mode === 'label') { await this.saveSettings({ currency: newCur }); this.emit('restore'); return; }
      const rate = typeof rateInput === 'number' ? rateInput : U.parseRate(rateInput);
      if (!rate) throw new Error('Please enter the exchange rate.');
      const conv = m => (m == null ? m : Math.max(1, Math.round(m * rate)));
      const now = new Date().toISOString();
      const exps = this.expenses.map(e => {
        const r = Object.assign({}, e, { updatedAt: now });
        if (e.origCurrency === newCur) {          // was a foreign expense in the new main currency → now a normal one
          r.amountMinor = e.origAmountMinor; r.origCurrency = null; r.origAmountMinor = null; r.rate = null;
        } else if (e.origCurrency) {               // still foreign: keep original, recompute rate against the new main currency
          r.amountMinor = conv(e.amountMinor); r.rate = Math.round(r.amountMinor / e.origAmountMinor * 1e6) / 1e6;
        } else {                                   // normal expense: it was in the old main currency → remember that
          r.amountMinor = conv(e.amountMinor); r.origCurrency = old; r.origAmountMinor = e.amountMinor; r.rate = rate;
        }
        return r;
      });
      const debts = this.debts.map(d => {
        const r = Object.assign({}, d, { amountMinor: conv(d.amountMinor), updatedAt: now,
          payments: (d.payments || []).map(p => Object.assign({}, p, { amountMinor: conv(p.amountMinor) })) });
        // Rounding each repayment separately must not leave a fully repaid loan with 0.01 open.
        if (this.debtLeft(d) === 0 && r.payments.length) {
          const diff = r.amountMinor - r.payments.reduce((a, p) => a + p.amountMinor, 0);
          r.payments[r.payments.length - 1].amountMinor += diff;
        }
        return r;
      });
      const s = this.settings;
      const monthly = Object.fromEntries(Object.entries(s.monthlyBudgets || {}).map(([k, v]) => [k, conv(v)]));
      const favourites = (s.favourites || []).map(f => Object.assign({}, f, { amountMinor: conv(f.amountMinor) }));
      await App.storage.putMany('expenses', exps);
      const investments = this.investments.map(v => Object.assign({}, v, { amountMinor: conv(v.amountMinor), updatedAt: now,
        currentValueMinor: v.currentValueMinor == null ? null : conv(v.currentValueMinor), soldMinor: v.soldMinor == null ? null : conv(v.soldMinor),
        contributions: (v.contributions || []).map(c => Object.assign({}, c, { amountMinor: conv(c.amountMinor) })) }));
      const onetime = this.onetime.map(o => Object.assign({}, o, { amountMinor: conv(o.amountMinor), updatedAt: now }));
      await App.storage.putMany('debts', debts);
      await App.storage.putMany('investments', investments);
      await App.storage.putMany('onetime', onetime);
      this.expenses = exps; this.debts = debts; this.investments = investments; this.onetime = onetime;
      const savingsTransfers = (s.savingsTransfers || []).map(t => Object.assign({}, t, { amountMinor: conv(t.amountMinor) }));
      await this.saveSettings({ currency: newCur, monthlyBudgets: monthly, defaultBudget: s.defaultBudget ? conv(s.defaultBudget) : s.defaultBudget, favourites, savingsTransfers });
      this.emit('restore');
    },

    async addExpense(input) {
      const clean = this.validateExpense(input);
      const now = new Date().toISOString();
      const rec = Object.assign({ id: U.uid() }, clean, { createdAt: now, updatedAt: now });
      await App.storage.put('expenses', rec);
      this.expenses.push(rec);
      this.emit('expenses');
      return rec;
    },

    async updateExpense(id, input) {
      const old = this.expense(id);
      if (!old) throw new Error('Expense not found. It may have been deleted.');
      const clean = this.validateExpense(input, old);
      const rec = Object.assign({}, old, clean, { updatedAt: new Date().toISOString() });
      await App.storage.put('expenses', rec);
      upsert(this.expenses, rec);
      this.emit('expenses');
      return rec;
    },

    async deleteExpenses(ids) {
      if (!ids.length) return;
      await App.storage.removeMany('expenses', ids);
      const set = new Set(ids);
      this.expenses = this.expenses.filter(e => !set.has(e.id));
      this.emit('expenses');
    },

    // Bulk move selected expenses to another category/subcategory.
    async recategorize(ids, categoryId, subcategoryId) {
      this.validateCategoryPair(categoryId, subcategoryId || null, true);
      const now = new Date().toISOString();
      const recs = ids.map(id => this.expense(id)).filter(Boolean)
        .map(e => Object.assign({}, e, { categoryId, subcategoryId: subcategoryId || null, updatedAt: now }));
      await App.storage.putMany('expenses', recs);
      recs.forEach(r => upsert(this.expenses, r));
      this.emit('expenses');
    },

    /* ================= Settings ================= */

    async saveSettings(patch) {
      this.settings = Object.assign({}, this.settings, patch, { id: 'app' });
      await App.storage.put('settings', this.settings);
      this.emit('settings');
    },

    /* ================= Monthly budget ================= *
     * settings.monthlyBudgets      { "YYYY-MM": amountMinor }  – budget set for one specific month
     * settings.defaultBudget       amountMinor | null           – applies to every month from defaultBudgetFrom onwards
     * settings.defaultBudgetFrom   "YYYY-MM"                    – first month the default applies to
     *   (so past months that never had a budget don't show fake "savings")
     * settings.noBudgetMonths      ["YYYY-MM"]                  – months removed from the budget/savings
     *   (needed because the default budget would otherwise still apply to them)
     */
    budgetFor(month) {
      const s = this.settings;
      if ((s.noBudgetMonths || []).includes(month)) return null;
      const one = s.monthlyBudgets && s.monthlyBudgets[month];
      if (one != null) return one;
      if (s.defaultBudget && s.defaultBudgetFrom && month >= s.defaultBudgetFrom) return s.defaultBudget;
      return null;
    },

    // scope: 'month' = only this month, 'onwards' = this month and every month after it
    async setBudget(month, amountInput, scope) {
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Invalid month.');
      let minor = null;
      if (String(amountInput == null ? '' : amountInput).trim() !== '') {
        const p = U.parseAmount(amountInput);
        if (!p.ok) throw new Error(p.error);
        minor = p.value;
      }
      const monthly = Object.assign({}, this.settings.monthlyBudgets || {});
      let skipped = (this.settings.noBudgetMonths || []).slice();
      const patch = {};
      if (scope === 'onwards') {
        // Keep earlier months exactly as they were by freezing their current budget (removed months stay removed).
        const oldFrom = this.settings.defaultBudgetFrom, oldDef = this.settings.defaultBudget;
        if (oldDef && oldFrom && oldFrom < month) {
          for (let m = oldFrom; m < month; m = U.addMonths(m + '-01', 1).slice(0, 7)) if (monthly[m] == null && !skipped.includes(m)) monthly[m] = oldDef;
        }
        Object.keys(monthly).forEach(m => { if (m >= month) delete monthly[m]; });
        skipped = skipped.filter(m => m < month);
        patch.defaultBudget = minor;
        patch.defaultBudgetFrom = minor ? month : null;
      } else if (minor == null) {
        // Remove this one month: drop its own budget and, if the "every month" budget covers it, skip it.
        delete monthly[month];
        const s = this.settings;
        if (s.defaultBudget && s.defaultBudgetFrom && month >= s.defaultBudgetFrom && !skipped.includes(month)) skipped.push(month);
      } else {
        monthly[month] = minor;
        skipped = skipped.filter(m => m !== month);
      }
      patch.monthlyBudgets = monthly;
      patch.noBudgetMonths = skipped;
      await this.saveSettings(patch);
    },

    // Savings row "Delete": the month no longer has a budget, so it drops out of the savings.
    // Returns the previous values so the caller can offer Undo.
    /*
     * What counts against a month's budget ("spent"):
     *   expenses + one-time expenses + investments (first amount and top-ups, on their dates)
     *   + money lent with "deduct from budget" − repayments of those loans (in the month they come back).
     */
    budgetSpent(month) {
      const from = month + '-01', to = U.endOfMonth(from), inM = d => d >= from && d <= to;
      const sum = l => l.reduce((s, x) => s + x.amountMinor, 0);
      const expenses = sum(this.expenses.filter(e => inM(e.date)));
      const onetime = sum(this.onetime.filter(o => inM(o.date)));
      let invest = 0, lent = 0, repaid = 0;
      this.investments.forEach(v => {
        if (inM(v.date)) invest += v.amountMinor;
        (v.contributions || []).forEach(c => { if (inM(c.date)) invest += c.amountMinor; });
      });
      this.debts.forEach(d => {
        if (d.type !== 'lent' || !d.fromBudget) return;
        if (inM(d.date)) lent += d.amountMinor;
        (d.payments || []).forEach(p => { if (inM(p.date)) repaid += p.amountMinor; });
      });
      return { expenses, onetime, invest, lent, repaid, total: expenses + onetime + invest + lent - repaid };
    },

    /* ================= Savings → budget transfers ================= *
     * settings.savingsTransfers = [{ id, month "YYYY-MM", amountMinor, note, date, createdAt }]
     * A transfer raises that month's budget and lowers total savings by the same amount.
     * (If the month then ends unspent, the money simply returns to savings: no double counting.)
     */
    transfersTo(month) { return (this.settings.savingsTransfers || []).filter(t => t.month === month).reduce((s, t) => s + t.amountMinor, 0); },
    // Budget incl. money moved in from savings (null = no budget at all).
    monthBudget(month) {
      const b = this.budgetFor(month), t = this.transfersTo(month);
      return b == null && !t ? null : (b || 0) + t;
    },
    // One row per month from the first budget/transfer up to the current month.
    savingsRows() {
      const s = this.settings, cur = U.today().slice(0, 7);
      const starts = Object.keys(s.monthlyBudgets || {}).concat(s.defaultBudgetFrom ? [s.defaultBudgetFrom] : [], (s.savingsTransfers || []).map(t => t.month))
        .filter(m => m <= cur).sort();
      if (!starts.length) return [];
      const rows = [];
      for (let m = starts[0]; m <= cur; m = U.addMonths(m + '-01', 1).slice(0, 7)) {
        const budget = this.monthBudget(m);
        if (budget == null) continue;
        const spent = this.budgetSpent(m).total;
        rows.push({ month: m, base: this.budgetFor(m) || 0, moved: this.transfersTo(m), budget, spent, saved: budget - spent, finished: m < cur });
      }
      return rows;
    },
    // Total savings = finished months' savings − everything moved to budgets.
    savingsTotal(excludeTransferId) {
      const saved = this.savingsRows().filter(r => r.finished).reduce((a, r) => a + r.saved, 0);
      const moved = (this.settings.savingsTransfers || []).filter(t => t.id !== excludeTransferId).reduce((a, t) => a + t.amountMinor, 0);
      return saved - moved;
    },
    async saveTransfer(input) {
      if (!/^\d{4}-\d{2}$/.test(input.month || '')) throw new Error('Please choose a month.');
      const p = U.parseAmount(input.amount);
      if (!p.ok) throw new Error(p.error);
      const list = (this.settings.savingsTransfers || []).slice();
      const old = input.id ? list.find(t => t.id === input.id) : null;
      // Check against savings without this transfer, but counting the month's own change.
      const tmp = Object.assign({}, this.settings, { savingsTransfers: list.filter(t => t.id !== (old && old.id)) });
      const keep = this.settings; this.settings = tmp;
      const available = this.savingsTotal();
      this.settings = keep;
      if (p.value > available) throw new Error('You only have ' + U.money(Math.max(0, available)) + ' in savings.');
      const now = new Date().toISOString();
      const rec = Object.assign({}, old || { id: U.uid(), date: U.today(), createdAt: now },
        { month: input.month, amountMinor: p.value, note: String(input.note || '').trim().slice(0, 200), updatedAt: now });
      await this.saveSettings({ savingsTransfers: old ? list.map(t => (t.id === old.id ? rec : t)) : list.concat([rec]) });
      return rec;
    },
    async deleteTransfer(id) {
      const before = (this.settings.savingsTransfers || []).slice();
      await this.saveSettings({ savingsTransfers: before.filter(t => t.id !== id) });
      return before;
    },

    // Remove a month from budget & savings completely: its own budget, the "every month" budget for it,
    // and money moved into it from savings (otherwise the row stays). Returns the old values for Undo.
    async removeBudgetMonth(month) {
      const before = { monthlyBudgets: Object.assign({}, this.settings.monthlyBudgets || {}), noBudgetMonths: (this.settings.noBudgetMonths || []).slice(),
        savingsTransfers: (this.settings.savingsTransfers || []).slice() };
      await this.setBudget(month, '', 'month');
      if (before.savingsTransfers.some(t => t.month === month)) await this.saveSettings({ savingsTransfers: before.savingsTransfers.filter(t => t.month !== month) });
      return before;
    },

    /* ================= Quick-add favourites ================= *
     * settings.favourites = [{ id, title, amountMinor, categoryId, subcategoryId, paymentMethod }]
     */
    favourites() {
      return (this.settings.favourites || []).filter(f => { const c = this.cat(f.categoryId); return c && !c.archived; });
    },
    async addFavourite(src) {
      const list = (this.settings.favourites || []).slice();
      const same = f => U.norm(f.title) === U.norm(src.title) && f.amountMinor === src.amountMinor && f.categoryId === src.categoryId && (f.subcategoryId || null) === (src.subcategoryId || null);
      if (list.some(same)) return false;
      if (list.length >= 12) throw new Error('You can have up to 12 favourites. Remove one first.');
      list.push({ id: U.uid(), title: src.title, amountMinor: src.amountMinor, categoryId: src.categoryId, subcategoryId: src.subcategoryId || null, paymentMethod: src.paymentMethod || 'Cash' });
      await this.saveSettings({ favourites: list });
      return true;
    },
    async removeFavourite(id) {
      await this.saveSettings({ favourites: (this.settings.favourites || []).filter(f => f.id !== id) });
    },
    // One tap: saves the favourite as a new expense dated today.
    quickAdd(favId) {
      const f = (this.settings.favourites || []).find(x => x.id === favId);
      if (!f) throw new Error('Favourite not found.');
      return this.addExpense({ title: f.title, amountMinor: f.amountMinor, categoryId: f.categoryId, subcategoryId: f.subcategoryId, paymentMethod: f.paymentMethod, date: U.today() });
    },

    /* ================= Borrowed & lent ================= *
     * Debt { id, type: 'lent' (someone owes you) | 'borrowed' (you owe someone), person, amountMinor,
     *        date, dueDate|null, note, fromBudget (lent only), payments: [{ id, date, amountMinor }], createdAt, updatedAt }
     * Kept separate from expenses: lending or borrowing money is not spending. Only a 'lent' record with
     * fromBudget counts against the budget (see budgetSpent).
     */
    debt(id) { return this.debts.find(d => d.id === id) || null; },
    debtPaid(d) { return (d.payments || []).reduce((s, p) => s + p.amountMinor, 0); },
    debtLeft(d) { return Math.max(0, d.amountMinor - this.debtPaid(d)); },
    debtTotals() {
      const open = t => this.debts.filter(d => d.type === t).reduce((s, d) => s + this.debtLeft(d), 0);
      return { lent: open('lent'), borrowed: open('borrowed') };
    },

    async saveDebt(input) {
      const type = input.type === 'borrowed' ? 'borrowed' : 'lent';
      const person = String(input.person || '').trim();
      if (!person) throw new Error('Please enter a name.');
      if (person.length > 60) throw new Error('Name is too long (max 60 characters).');
      let amountMinor = input.amountMinor;
      if (amountMinor == null) { const p = U.parseAmount(input.amount); if (!p.ok) throw new Error(p.error); amountMinor = p.value; }
      if (!U.isValidDateStr(input.date)) throw new Error('Please choose a valid date.');
      const dueDate = input.dueDate ? (U.isValidDateStr(input.dueDate) ? input.dueDate : null) : null;
      if (input.dueDate && !dueDate) throw new Error('Please choose a valid due date.');
      const note = String(input.note || '').trim().slice(0, 500);
      // Money you lent can be taken out of that month's budget (repayments then come back to the budget).
      const fromBudget = type === 'lent' && !!input.fromBudget;
      const now = new Date().toISOString();
      let rec;
      if (input.id) {
        const old = this.debt(input.id);
        if (!old) throw new Error('Record not found.');
        if (amountMinor < this.debtPaid(old)) throw new Error('Amount cannot be less than what was already repaid.');
        rec = Object.assign({}, old, { type, person, amountMinor, date: input.date, dueDate, note, fromBudget, updatedAt: now });
      } else {
        rec = { id: U.uid(), type, person, amountMinor, date: input.date, dueDate, note, fromBudget, payments: [], createdAt: now, updatedAt: now };
      }
      await App.storage.put('debts', rec);
      upsert(this.debts, rec);
      this.emit('debts');
      return rec;
    },

    async addDebtPayment(id, amountInput, date) {
      const d = this.debt(id);
      if (!d) throw new Error('Record not found.');
      const p = U.parseAmount(amountInput);
      if (!p.ok) throw new Error(p.error);
      if (p.value > this.debtLeft(d)) throw new Error('Repayment is more than what is left (' + U.money(this.debtLeft(d)) + ').');
      if (!U.isValidDateStr(date)) throw new Error('Please choose a valid date.');
      const rec = Object.assign({}, d, { payments: (d.payments || []).concat([{ id: U.uid(), date, amountMinor: p.value }]), updatedAt: new Date().toISOString() });
      await App.storage.put('debts', rec);
      upsert(this.debts, rec);
      this.emit('debts');
      return rec;
    },

    async updateDebtPayment(id, paymentId, amountInput, date) {
      const d = this.debt(id);
      if (!d) throw new Error('Record not found.');
      const old = (d.payments || []).find(p => p.id === paymentId);
      if (!old) throw new Error('Record not found.');
      const p = U.parseAmount(amountInput);
      if (!p.ok) throw new Error(p.error);
      const leftWithout = this.debtLeft(d) + old.amountMinor;
      if (p.value > leftWithout) throw new Error('Repayment is more than what is left (' + U.money(leftWithout) + ').');
      if (!U.isValidDateStr(date)) throw new Error('Please choose a valid date.');
      const rec = Object.assign({}, d, { payments: d.payments.map(x => (x.id === paymentId ? Object.assign({}, x, { amountMinor: p.value, date }) : x)), updatedAt: new Date().toISOString() });
      await App.storage.put('debts', rec);
      upsert(this.debts, rec);
      this.emit('debts');
      return rec;
    },

    async removeDebtPayment(id, paymentId) {
      const d = this.debt(id);
      if (!d) return;
      const rec = Object.assign({}, d, { payments: (d.payments || []).filter(p => p.id !== paymentId), updatedAt: new Date().toISOString() });
      await App.storage.put('debts', rec);
      upsert(this.debts, rec);
      this.emit('debts');
    },

    async deleteDebt(id) {
      await App.storage.remove('debts', id);
      this.debts = this.debts.filter(d => d.id !== id);
      this.emit('debts');
    },

    /* ================= Investments ================= *
     * Investment { id, name, kind (INVEST_KINDS key), date, amountMinor (first amount put in),
     *   contributions: [{ id, date, amountMinor }] (later top-ups),
     *   currentValueMinor|null + valueDate|null (what it is worth now, updated by hand),
     *   soldDate|null + soldMinor|null (closed: money taken out), note, createdAt, updatedAt }
     * invested = amount + top-ups; value = sold amount, else current value, else invested; profit = value − invested.
     * Kept separate from expenses: investing is not spending.
     */
    investment(id) { return this.investments.find(v => v.id === id) || null; },
    invested(v) { return v.amountMinor + (v.contributions || []).reduce((s, c) => s + c.amountMinor, 0); },
    investValue(v) { return v.soldDate ? v.soldMinor : (v.currentValueMinor != null ? v.currentValueMinor : this.invested(v)); },
    investProfit(v) { return this.investValue(v) - this.invested(v); },
    investTotals() {
      const act = this.investments.filter(v => !v.soldDate), sold = this.investments.filter(v => v.soldDate);
      const sum = (l, f) => l.reduce((s, v) => s + f(v), 0);
      return { invested: sum(act, v => this.invested(v)), value: sum(act, v => this.investValue(v)),
        profit: sum(act, v => this.investProfit(v)), realized: sum(sold, v => this.investProfit(v)), active: act.length, sold: sold.length };
    },
    investKind(key) { return INVEST_KINDS.find(k => k[0] === key) || INVEST_KINDS[INVEST_KINDS.length - 1]; },

    async saveInvestment(input) {
      const name = String(input.name || '').trim();
      if (!name) throw new Error('Please enter a name.');
      if (name.length > 60) throw new Error('Name is too long (max 60 characters).');
      const kind = INVEST_KINDS.some(k => k[0] === input.kind) ? input.kind : 'other';
      const p = U.parseAmount(input.amount); if (!p.ok) throw new Error(p.error);
      if (!U.isValidDateStr(input.date)) throw new Error('Please choose a valid date.');
      let currentValueMinor = null;
      if (String(input.currentValue == null ? '' : input.currentValue).trim() !== '') {
        const c = U.parseAmount(input.currentValue, { allowZero: true }); if (!c.ok) throw new Error(c.error); currentValueMinor = c.value;
      }
      const note = String(input.note || '').trim().slice(0, 500);
      const now = new Date().toISOString();
      const old = input.id ? this.investment(input.id) : null;
      if (input.id && !old) throw new Error('Record not found.');
      const valueChanged = !old || old.currentValueMinor !== currentValueMinor;
      const rec = Object.assign(old ? Object.assign({}, old) : { id: U.uid(), contributions: [], soldDate: null, soldMinor: null, createdAt: now },
        { name, kind, amountMinor: p.value, date: input.date, currentValueMinor, note, updatedAt: now,
          valueDate: currentValueMinor == null ? null : (valueChanged ? U.today() : old.valueDate) });
      return this._putInvestment(rec);
    },
    async _putInvestment(rec) {
      await App.storage.put('investments', rec);
      upsert(this.investments, rec);
      this.emit('investments');
      return rec;
    },
    async setInvestmentValue(id, valueInput) {
      const v = this.investment(id); if (!v) throw new Error('Record not found.');
      const c = U.parseAmount(valueInput, { allowZero: true }); if (!c.ok) throw new Error(c.error);
      return this._putInvestment(Object.assign({}, v, { currentValueMinor: c.value, valueDate: U.today(), updatedAt: new Date().toISOString() }));
    },
    async addContribution(id, amountInput, date) {
      const v = this.investment(id); if (!v) throw new Error('Record not found.');
      const p = U.parseAmount(amountInput); if (!p.ok) throw new Error(p.error);
      if (!U.isValidDateStr(date)) throw new Error('Please choose a valid date.');
      // A top-up also raises the current value by the same amount (if a value was entered).
      const patch = { contributions: (v.contributions || []).concat([{ id: U.uid(), date, amountMinor: p.value }]), updatedAt: new Date().toISOString() };
      if (v.currentValueMinor != null) patch.currentValueMinor = v.currentValueMinor + p.value;
      return this._putInvestment(Object.assign({}, v, patch));
    },
    async updateContribution(id, cid, amountInput, date) {
      const v = this.investment(id); if (!v) throw new Error('Record not found.');
      const old = (v.contributions || []).find(x => x.id === cid); if (!old) throw new Error('Record not found.');
      const p = U.parseAmount(amountInput); if (!p.ok) throw new Error(p.error);
      if (!U.isValidDateStr(date)) throw new Error('Please choose a valid date.');
      const patch = { contributions: v.contributions.map(x => (x.id === cid ? Object.assign({}, x, { amountMinor: p.value, date }) : x)), updatedAt: new Date().toISOString() };
      if (v.currentValueMinor != null) patch.currentValueMinor = Math.max(0, v.currentValueMinor + p.value - old.amountMinor);
      return this._putInvestment(Object.assign({}, v, patch));
    },
    async removeContribution(id, cid) {
      const v = this.investment(id); if (!v) return;
      const c = (v.contributions || []).find(x => x.id === cid); if (!c) return;
      const patch = { contributions: v.contributions.filter(x => x.id !== cid), updatedAt: new Date().toISOString() };
      if (v.currentValueMinor != null) patch.currentValueMinor = Math.max(0, v.currentValueMinor - c.amountMinor);
      return this._putInvestment(Object.assign({}, v, patch));
    },
    // Close (sell / withdraw) an investment, or reopen it with sold = null.
    async sellInvestment(id, sold) {
      const v = this.investment(id); if (!v) throw new Error('Record not found.');
      const patch = { updatedAt: new Date().toISOString() };
      if (!sold) { patch.soldDate = null; patch.soldMinor = null; }
      else {
        const p = U.parseAmount(sold.amount, { allowZero: true }); if (!p.ok) throw new Error(p.error);
        if (!U.isValidDateStr(sold.date)) throw new Error('Please choose a valid date.');
        if (sold.date < v.date) throw new Error('The sale date cannot be before the start date.');
        patch.soldDate = sold.date; patch.soldMinor = p.value;
      }
      return this._putInvestment(Object.assign({}, v, patch));
    },
    async deleteInvestment(id) {
      await App.storage.remove('investments', id);
      this.investments = this.investments.filter(v => v.id !== id);
      this.emit('investments');
    },

    /* ================= One-time expenses ================= *
     * OneTime { id, title, kind (ONETIME_KINDS key), amountMinor, date, note, createdAt, updatedAt }
     * Big, rare purchases (a car, a wedding, a renovation). Kept apart from regular expenses so that
     * monthly totals, budgets and averages stay realistic.
     */
    onetimeItem(id) { return this.onetime.find(o => o.id === id) || null; },
    onetimeKind(key) { return ONETIME_KINDS.find(k => k[0] === key) || ONETIME_KINDS[ONETIME_KINDS.length - 1]; },
    async saveOnetime(input) {
      const title = String(input.title || '').trim();
      if (!title) throw new Error('Title is required.');
      if (title.length > 80) throw new Error('Title is too long (max 80 characters).');
      const kind = ONETIME_KINDS.some(k => k[0] === input.kind) ? input.kind : 'other';
      const p = U.parseAmount(input.amount); if (!p.ok) throw new Error(p.error);
      if (!U.isValidDateStr(input.date)) throw new Error('Please choose a valid date.');
      const note = String(input.note || '').trim().slice(0, 500);
      const now = new Date().toISOString();
      const old = input.id ? this.onetimeItem(input.id) : null;
      if (input.id && !old) throw new Error('Record not found.');
      const rec = Object.assign(old ? Object.assign({}, old) : { id: U.uid(), createdAt: now },
        { title, kind, amountMinor: p.value, date: input.date, note, updatedAt: now });
      await App.storage.put('onetime', rec);
      upsert(this.onetime, rec);
      this.emit('onetime');
      return rec;
    },
    async deleteOnetime(id) {
      await App.storage.remove('onetime', id);
      this.onetime = this.onetime.filter(o => o.id !== id);
      this.emit('onetime');
    },

    /* ================= Backup / Restore ================= */

    backupObject() {
      return {
        app: 'expense-manager', schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(),
        stores: { expenses: this.expenses, categories: this.categories, settings: [this.settings], debts: this.debts,
          investments: this.investments, onetime: this.onetime }
      };
    },

    async restoreBackup(obj) {
      if (!obj || obj.app !== 'expense-manager' || !obj.stores) throw new Error('This file is not an Expense Manager backup.');
      const cats = obj.stores.categories || [], exps = obj.stores.expenses || [];
      if (!Array.isArray(cats) || !Array.isArray(exps)) throw new Error('Backup file is damaged.');
      const catIds = new Set(cats.map(c => c.id));
      for (const c of cats) if (!c.id || !c.name) throw new Error('Backup contains an invalid category.');
      for (const e of exps) {
        if (!e.id || !Number.isSafeInteger(e.amountMinor) || !U.isValidDateStr(e.date) || !catIds.has(e.categoryId))
          throw new Error('Backup contains an invalid expense (id ' + (e.id || '?') + ').');
      }
      const settings = [Object.assign({}, DEFAULT_SETTINGS, (obj.stores.settings || [])[0] || {}, { id: 'app' })];
      const debts = Array.isArray(obj.stores.debts) ? obj.stores.debts : []; // older backups have no debts
      for (const d of debts) if (!d.id || !Number.isSafeInteger(d.amountMinor)) throw new Error('Backup contains an invalid debt record.');
      // Older backups have no investments / one-time expenses.
      const investments = Array.isArray(obj.stores.investments) ? obj.stores.investments : [];
      for (const v of investments) if (!v.id || !Number.isSafeInteger(v.amountMinor)) throw new Error('Backup contains an invalid investment record.');
      const onetime = Array.isArray(obj.stores.onetime) ? obj.stores.onetime : [];
      for (const o of onetime) if (!o.id || !Number.isSafeInteger(o.amountMinor) || !U.isValidDateStr(o.date)) throw new Error('Backup contains an invalid one-time expense.');
      await App.storage.replaceAll({ stores: { expenses: exps, categories: cats, settings, debts, investments, onetime } });
      this.expenses = exps; this.categories = cats; this.settings = settings[0]; this.debts = debts; this.investments = investments; this.onetime = onetime;
      this.reindex();
      this.emit('restore');
      return { expenses: exps.length, categories: cats.length };
    },

    // Deletes all records AND the budget data kept in settings (budgets, savings transfers, favourites).
    // Preferences (language, theme, currency, week start, hidden boxes/sections) are kept.
    async clearAll() {
      this.settings = Object.assign({}, this.settings, { monthlyBudgets: {}, defaultBudget: null, defaultBudgetFrom: null, noBudgetMonths: [], savingsTransfers: [], favourites: [] });
      await App.storage.replaceAll({ stores: { expenses: [], categories: [], settings: [this.settings], debts: [], investments: [], onetime: [] } });
      this.expenses = []; this.categories = []; this.debts = []; this.investments = []; this.onetime = []; this.reindex();
      await this.seedDefaultCategories();
      this.emit('restore');
    },

    /* ================= Import (CSV / Excel rows) ================= */

    /*
     * rows: array of objects keyed by column header. Recognised headers (case-insensitive):
     *   Date, Title (or Description), Amount, Category, Subcategory, Payment Method, Notes
     * Missing categories/subcategories are created automatically.
     */
    async importRows(rows) {
      const pick = (row, names) => {
        for (const k of Object.keys(row)) if (names.includes(U.norm(k).replace(/[\s_]+/g, ''))) return row[k];
        return '';
      };
      const result = { added: 0, skipped: 0, errors: [], createdCategories: 0 };
      const newCats = [], newExps = [];
      const now = new Date().toISOString();
      const findOrMake = (name, parentId) => {
        name = String(name || '').trim();
        if (!name) return null;
        let c = this.categories.concat(newCats).find(x => (x.parentId || null) === parentId && !x.archived && U.norm(x.name) === U.norm(name));
        if (!c) {
          const used = this.topCategories(true).concat(newCats.filter(x => !x.parentId)).map(x => x.color);
          const parent = parentId && (this.cat(parentId) || newCats.find(x => x.id === parentId));
          c = { id: U.uid(), name: name.slice(0, 60), parentId, color: parent ? parent.color : (PALETTE.find(p => !used.includes(p)) || PALETTE[newCats.length % PALETTE.length]),
            icon: parentId ? '' : '🏷️', archived: false, archivedAt: null, createdAt: now, updatedAt: now };
          newCats.push(c);
        }
        return c;
      };

      rows.forEach((row, i) => {
        const line = i + 2; // +1 header, +1 human counting
        try {
          const date = normaliseImportDate(pick(row, ['date', 'expensedate']));
          if (!date) throw new Error('invalid or missing date');
          const title = String(pick(row, ['title', 'description', 'expense', 'name']) || '').trim();
          const amountRaw = pick(row, ['amount', 'sum', 'value', 'cost']);
          const parsed = typeof amountRaw === 'number' ? U.parseAmount(amountRaw.toFixed(2)) : U.parseAmount(amountRaw);
          if (!parsed.ok) throw new Error(parsed.error.toLowerCase());
          const catName = pick(row, ['category']);
          if (!String(catName || '').trim()) throw new Error('missing category');
          const cat = findOrMake(catName, null);
          const sub = findOrMake(pick(row, ['subcategory', 'sub-category', 'sub']), cat.id);
          const pm = String(pick(row, ['paymentmethod', 'payment', 'method']) || '').trim();
          const paymentMethod = PAYMENT_METHODS.find(p => U.norm(p) === U.norm(pm)) || (pm ? 'Other' : 'Cash');
          newExps.push({
            id: U.uid(), title: (title || cat.name).slice(0, 120), amountMinor: parsed.value, date,
            categoryId: cat.id, subcategoryId: sub ? sub.id : null, paymentMethod,
            notes: String(pick(row, ['notes', 'note', 'comment']) || '').trim().slice(0, 1000),
            createdAt: now, updatedAt: now
          });
        } catch (e) {
          result.skipped++;
          if (result.errors.length < 20) result.errors.push('Row ' + line + ': ' + e.message);
        }
      });

      if (newCats.length) await App.storage.putMany('categories', newCats);
      if (newExps.length) await App.storage.putMany('expenses', newExps);
      this.categories = this.categories.concat(newCats); this.reindex();
      this.expenses = this.expenses.concat(newExps);
      result.added = newExps.length; result.createdCategories = newCats.length;
      this.emit('import');
      return result;
    },

    /* ================= Sample data (for trying the app) ================= */

    async addSampleData() {
      const pickSub = name => this.categories.find(c => c.parentId && !c.archived && (c.name === name || c.name === DEFAULT_NAMES_AZ[name]));
      const samples = [
        ['Groceries', 'Supermarket', 25, 70], ['Restaurants', 'Dinner out', 20, 60], ['Coffee', 'Coffee', 3, 7],
        ['Delivery', 'Food delivery', 12, 30], ['Fuel', 'Fuel', 30, 60], ['Taxi', 'Taxi ride', 4, 15],
        ['Public Transport', 'Metro card top-up', 5, 10], ['Electricity', 'Electricity bill', 25, 45],
        ['Internet', 'Internet subscription', 30, 30], ['Clothes', 'Clothes', 40, 120], ['Electronics', 'Gadget', 50, 300]
      ].map(([sub, title, min, max]) => ({ sub: pickSub(sub), title, min, max })).filter(s => s.sub);
      if (!samples.length) throw new Error('Sample data needs the default subcategories (e.g. Groceries, Fuel).');
      const rent = pickSub('Rent');
      const now = new Date().toISOString();
      const recs = [];
      const today = U.today();
      let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let d = 0; d < 120; d++) {
        const date = U.addDays(today, -d);
        const n = Math.floor(rnd() * 3);
        for (let k = 0; k < n; k++) {
          const s = samples[Math.floor(rnd() * samples.length)];
          const amount = Math.round((s.min + rnd() * (s.max - s.min)) * 100);
          recs.push({ id: U.uid(), title: s.title, amountMinor: amount, date, categoryId: s.sub.parentId, subcategoryId: s.sub.id,
            paymentMethod: PAYMENT_METHODS[Math.floor(rnd() * 3)], notes: 'Sample data', createdAt: now, updatedAt: now });
        }
        if (rent && date.endsWith('-01')) recs.push({ id: U.uid(), title: 'Monthly rent', amountMinor: 50000, date, categoryId: rent.parentId,
          subcategoryId: rent.id, paymentMethod: 'Bank Transfer', notes: 'Sample data', createdAt: now, updatedAt: now });
      }
      await App.storage.putMany('expenses', recs);
      this.expenses = this.expenses.concat(recs);
      this.emit('import');
      return recs.length;
    },

    async removeSampleData() {
      const ids = this.expenses.filter(e => e.notes === 'Sample data').map(e => e.id);
      await this.deleteExpenses(ids);
      return ids.length;
    }
  };

  function byName(a, b) { return a.name.localeCompare(b.name); }
  function upsert(list, rec) { const i = list.findIndex(x => x.id === rec.id); if (i >= 0) list[i] = rec; else list.push(rec); }

  // Accepts YYYY-MM-DD, DD.MM.YYYY, DD/MM/YYYY, Excel date serials and JS Dates.
  function normaliseImportDate(v) {
    if (v instanceof Date && !isNaN(v)) return U.toDateStr(v);
    if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial date
      const d = new Date(Math.round((v - 25569) * 86400000));
      return U.toDateStr(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
    const s = String(v || '').trim();
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return check(m[1], m[2], m[3]);
    if ((m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/))) return check(m[3], m[2], m[1]);
    return null;
    function check(y, mo, d) { const r = y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0'); return U.isValidDateStr(r) ? r : null; }
  }

  App.data = D;
})();
