// בדיקות node: חבילה שחויבה מראש לא מחויבת שוב (js/deals.js).
// הרצה: node tests/package-prepaid.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const rd = f => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');

function load(tables) {
  const updates = [];
  const db = {
    from(t) {
      const q = { rows: (tables[t] || []).map(r => ({ ...r })) };
      Object.assign(q, {
        select() { return q; },
        eq(c, v) { q.rows = q.rows.filter(r => r[c] === v); return q; },
        in(c, vs) { q.rows = q.rows.filter(r => vs.includes(r[c])); return q; },
        limit() { return q; },
        then(a, b) { return Promise.resolve({ data: q.rows, error: null }).then(a, b); },
        update(v) {
          const u = { t, v, ids: null, orNotBilled: false };
          const uq = {
            in(c, vs) { u.ids = vs; return uq; },
            or(f) { if (/deal_stage\.not\.in\.\(invoiced,paid\)/.test(f)) u.orNotBilled = true; return uq; },
            select() { return uq; },
            then(a, b) {
              updates.push(u);
              const hit = (tables[t] || []).filter(r => u.ids.includes(r.id) && (!u.orNotBilled || !['invoiced', 'paid'].includes(r.deal_stage)));
              hit.forEach(r => Object.assign(r, v));
              return Promise.resolve({ data: hit.map(r => ({ id: r.id })), error: null }).then(a, b);
            },
          };
          return uq;
        },
      });
      return q;
    },
  };
  const ctx = { db, console, toast() {}, nameOf: () => '', cache: { settings: {} }, profile: { role: 'admin' }, window: {}, document: { getElementById: () => null } };
  vm.createContext(ctx);
  vm.runInContext(rd('invoices.js').match(/function _invDocGross[\s\S]*?\n}\n/)[0], ctx);
  vm.runInContext(rd('deals.js'), ctx);
  return { ctx, updates, tables };
}

// 1) מסמך על סכום החבילה (כולל מע"מ) נמצא; חשבונית מס עדיפה על חשבון עסקה; מבוטל לא נחשב
{
  const { ctx } = load({});
  const ct = { total_price: 9000 };
  const docs = [
    { doc_number: '90107', doc_kind: 'proforma', status: 'issued', total: 10620 },
    { doc_number: '10033', doc_kind: 'tax_invoice', status: 'issued', total: 10620 },
    { doc_number: '90226', doc_kind: 'proforma', status: 'cancelled', total: 10620 },
  ];
  assert.equal(ctx._pkgDocMatch(ct, docs, 18).doc_number, '10033');
  assert.equal(ctx._pkgDocMatch(ct, [docs[0]], '18').doc_number, '90107');
  assert.equal(ctx._pkgDocMatch(ct, [docs[2]], 18), null, 'מסמך מבוטל לא נחשב');
  assert.equal(ctx._pkgDocMatch(ct, [{ doc_number: '1', doc_kind: 'tax_invoice', status: 'issued', total: 531 }], 18), null, 'מסמך של מודעה בודדת לא נחשב');
  assert.equal(ctx._pkgDocMatch(ct, [{ doc_number: '2', doc_kind: 'tax_invoice', status: 'issued', total: 9000 }], 18).doc_number, '2', 'סכום לפני מע"מ נחשב');
  assert.equal(ctx._pkgDocMatch({ total_price: 0 }, docs, 18), null);
  console.log('✓ 1 זיהוי מסמך על החבילה');
}

// 2) שיוך לחבילה שחויבה מראש מסמן את המודעות "חשבונית הופקה" — רק מודעות שטרם חויבו
{
  const tables = {
    contracts: [{ id: 7, prepaid: true }, { id: 8, prepaid: false }],
    ads: [{ id: 1, deal_stage: null }, { id: 2, deal_stage: 'agreed' }, { id: 3, deal_stage: 'paid' }, { id: 4, deal_stage: null }],
  };
  const { ctx } = load(tables);
  const n = await ctx.pkgMarkPrepaidAds(7, [1, 2, 3]);
  assert.equal(n, 2);
  assert.deepEqual(tables.ads.map(a => a.deal_stage), ['invoiced', 'invoiced', 'paid', null]);
  console.log('✓ 2 שיוך לחבילה שחויבה מסמן את המודעות');
}

// 3) חבילה שלא חויבה מראש — שום שינוי
{
  const tables = { contracts: [{ id: 8, prepaid: false }], ads: [{ id: 4, deal_stage: null }] };
  const { ctx, updates } = load(tables);
  assert.equal(await ctx.pkgMarkPrepaidAds(8, [4]), 0);
  assert.equal(updates.length, 0);
  assert.equal(tables.ads[0].deal_stage, null);
  assert.equal(await ctx.pkgMarkPrepaidAds(null, [4]), 0);
  console.log('✓ 3 חבילה רגילה לא משתנה');
}

// 4) המיגרציה: הטריגר מדלג על מודעה מחבילה שחויבה מראש
{
  const sql = readFileSync(new URL('../migrations/2026-12-21_ad_publish_skip_prepaid_package.sql', import.meta.url), 'utf8');
  assert.match(sql, /create or replace function public\.on_ad_published\(\)/);
  assert.match(sql, /not exists \(select 1 from public\.contracts k where k\.id = new\.contract_id and k\.prepaid\)/);
  assert.match(sql, /coalesce\(new\.deal_stage, ''\) not in \('invoiced', 'paid'\)/);
  console.log('✓ 4 הטריגר מדלג על חבילה שחויבה');
}
console.log('הכל עבר');
