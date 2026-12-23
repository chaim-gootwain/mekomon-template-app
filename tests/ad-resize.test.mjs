// בדיקות node: שינוי גודל מודעה מהפלטפלן (fpResizeAd ב-js/issues.js) —
// מחיר לפי מחירון מתעדכן, מחיר ידני/מודעה שחויבה/חבילה לא משתנים בלי בחירה.
// הרצה: node tests/ad-resize.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const rd = f => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');

function load({ ad, charges = [], contracts = [], adsOfContract = {}, customer = {} }) {
  const updates = [];
  const els = {};
  const el = id => (els[id] ||= { innerHTML: '', classList: { add() {}, remove() {} } });
  const db = {
    from(t) {
      if (t === 'ads') return {
        update(v) { return { eq(c, id) { updates.push({ id, v: JSON.parse(JSON.stringify(v)) }); return Promise.resolve({ data: null, error: null }); } }; },
      };
      const rows = t === 'charges' ? charges : t === 'contracts' ? contracts : [];
      const q = { rows: rows.map(r => ({ ...r })) };
      Object.assign(q, {
        select() { return q; }, limit() { return q; },
        eq(c, v) { q.rows = q.rows.filter(r => r[c] === v); return q; },
        then(a, b) { return Promise.resolve({ data: q.rows, error: null }).then(a, b); },
      });
      return q;
    },
  };
  const ctx = {
    db, console, toast() {}, esc: s => String(s ?? ''), money: v => '₪' + v, nameOf: () => '',
    run: p => p, addInteraction: async () => {}, canSeePrices: () => true,
    cache: { settings: {}, priceList: [{ id: 1, name: 'רבע עמוד', price: 250 }, { id: 2, name: 'חצי עמוד', price: 450 }, { id: 3, name: 'עמוד מלא', price: 800 }], customers: [] },
    custFixedDiscountAmount: (cid, price) => customer.pct ? Math.round(price * customer.pct) / 100 : 0,
    packagesWithRemaining: async () => contracts.filter(c => c.id !== ad.contract_id).map(ct => ({ ct, left: 3, total: 5 })),
    pkgMarkPrepaidAds: async () => 1,
    profile: { role: 'admin' }, window: {}, document: { getElementById: el, addEventListener() {} }, Pages: {}, setTimeout, localStorage: { getItem: () => null, setItem() {} },
  };
  vm.createContext(ctx);
  vm.runInContext(rd('issues.js'), ctx);
  vm.runInContext('_fpIssue = { id: 9, issue_number: 318, issue_type: "regular", pages_count: 40 }; _fpAds = [ad]; _fpPaint = () => {};', Object.assign(ctx, { ad }));
  return { ctx, updates, body: () => el('fpRzBody').innerHTML };
}

const tick = () => new Promise(r => setTimeout(r, 0));

// 1. מחיר לפי המחירון → מתעדכן אוטומטית, כולל ההנחה הקבועה
{
  const ad = { id: 5, customer_id: 1, price_item_id: 1, price: 250, discount: 25, page_number: 4, status: 'placed' };
  const { ctx, updates } = load({ ad, customer: { pct: 10 } });
  ctx.window.fpResizeAd(5);
  await ctx.window._fpRzPick(3); await tick();
  assert.deepStrictEqual(updates[0].v, { price_item_id: 3, price: 800, discount: 80 });
  assert.strictEqual(ad.page_number, 4, 'העמוד נשאר');
}

// 2. מחיר ידני → שאלה; "גודל בלבד" לא נוגע במחיר
{
  const ad = { id: 6, customer_id: 1, price_item_id: 1, price: 200, discount: 0, page_number: 4 };
  const { ctx, updates, body } = load({ ad });
  ctx.window.fpResizeAd(6);
  await ctx.window._fpRzPick(2);
  assert.strictEqual(updates.length, 0, 'לא נכתב כלום לפני בחירה');
  assert.match(body(), /_fpRzChoose\('list'\)/);
  await ctx.window._fpRzChoose('size');
  assert.deepStrictEqual(updates[0].v, { price_item_id: 2 });
}

// 3. מודעה עם חיוב קיים → רק גודל בלבד מוצע
{
  const ad = { id: 7, customer_id: 1, price_item_id: 1, price: 250, discount: 0 };
  const { ctx, updates, body } = load({ ad, charges: [{ id: 1, ad_id: 7, status: 'pending', amount: 250 }] });
  ctx.window.fpResizeAd(7);
  await ctx.window._fpRzPick(3);
  assert.doesNotMatch(body(), /'list'/);
  await ctx.window._fpRzChoose('size');
  assert.deepStrictEqual(updates[0].v, { price_item_id: 3 });
}

// 4. מודעה מחבילה שחויבה מראש, יש חבילה בגודל החדש → העברה; הוצאה מנקה את סימון החבילה
{
  const ad = { id: 8, customer_id: 1, price_item_id: 1, price: 250, discount: 0, contract_id: 11, deal_stage: 'invoiced' };
  const contracts = [{ id: 11, customer_id: 1, price_item_id: 1, prepaid: true, total_inserts: 5, total_price: 1000 },
                     { id: 12, customer_id: 1, price_item_id: 3, prepaid: true, total_inserts: 5, total_price: 3000 }];
  const { ctx, updates, body } = load({ ad, contracts });
  ctx.window.fpResizeAd(8);
  await ctx.window._fpRzPick(3);
  assert.match(body(), /'move'/); assert.match(body(), /'out'/);
  await ctx.window._fpRzChoose('move');
  assert.deepStrictEqual(updates[0].v, { price_item_id: 3, contract_id: 12 });
}
{
  const ad = { id: 9, customer_id: 1, price_item_id: 1, price: 250, discount: 0, contract_id: 11, deal_stage: 'invoiced' };
  const contracts = [{ id: 11, customer_id: 1, price_item_id: 1, prepaid: true, total_inserts: 5, total_price: 1000 }];
  const { ctx, updates } = load({ ad, contracts });
  ctx.window.fpResizeAd(9);
  await ctx.window._fpRzPick(3);
  await ctx.window._fpRzChoose('out');
  assert.deepStrictEqual(updates[0].v, { price_item_id: 3, contract_id: null, price: 800, discount: 0, deal_stage: null });
}

// 5. תוכן מערכת — גודל בלבד, בלי כסף
{
  const ad = { id: 10, is_system: true, price_item_id: 1, price: 0, discount: 0 };
  const { ctx, updates } = load({ ad });
  ctx.window.fpResizeAd(10);
  await ctx.window._fpRzPick(2);
  assert.deepStrictEqual(updates[0].v, { price_item_id: 2 });
}

console.log('✓ ad-resize: all passed');
