// בדיקות node לשליחת חשבוניות אוטומטית (js/auto-invoice.js) אחרי "אמת מול מודפס".
// הרצה: node tests/auto-invoice.test.mjs
// הקבצים הם סקריפטים של דפדפן — נטענים ב-vm עם db מזויף ו-invCall מדומה.
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const rd = f => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');
const stub = new Proxy(function () { return stub; }, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : stub), apply: () => stub });

function setup({ settings = {}, customers, issues, ads, docs = [], charges = [], payments = [], contracts = [], rcc = [], role = 'admin' }) {
  const calls = { inv: [], mail: [], clips: [], inter: [], upserts: [], updates: [] };
  const tables = { customers, issues, ads, documents: docs, settings: [], charges, payments, contracts, recurring_card_charges: rcc };
  const db = {
    from(t) {
      const q = { rows: (tables[t] || []).map(r => ({ ...r })) };
      const res = () => Promise.resolve({ data: q.rows, error: null });
      Object.assign(q, {
        select() { return q; },
        eq(c, v) { q.rows = q.rows.filter(r => r[c] === v); return q; },
        in(c, vs) { q.rows = q.rows.filter(r => vs.includes(r[c])); return q; },
        not(c, op, v) { const bad = v.replace(/[()"]/g, '').split(','); q.rows = q.rows.filter(r => !bad.includes(r[c])); return q; },
        ilike(c, p) { const re = new RegExp('^' + p.replace(/[-]/g, '\\-').replace(/%/g, '.*') + '$', 'i'); q.rows = q.rows.filter(r => re.test(r[c] || '')); return q; },
        maybeSingle() { return Promise.resolve({ data: q.rows[0] || null, error: null }); },
        update(v) {
          const u = { t, v, eqs: [] };
          const uq = { eq(c, val) { u.eqs.push([c, val]); return uq; }, then(a, b) {
            calls.updates.push(u);
            (tables[t] || []).forEach(r => { if (u.eqs.every(([c, val]) => r[c] === val)) Object.assign(r, v); });
            return Promise.resolve({ error: null }).then(a, b);
          } };
          return uq;
        },
        upsert(v) { calls.upserts.push(v); tables.settings = tables.settings.filter(x => x.key !== v.key).concat([v]); return Promise.resolve({ error: null }); },
        then(a, b) { return res().then(a, b); },
      });
      return q;
    },
    functions: { invoke(fn, { body }) { calls.mail.push({ fn, body }); return Promise.resolve({ data: { ok: true }, error: null }); } },
  };
  let docN = 1000;
  const ctx = vm.createContext({
    console, setTimeout, Date, JSON, Math, document: stub, window: {},
    cache: { settings, customers: customers.map(c => ({ ...c })), issues, priceList: [] },
    profile: { role, id: 'u1' }, db, _ezDate: d => d.split('-').reverse().join('/'),
    run: async (p) => (await p).data,
    toast() { }, esc: s => String(s), money: n => '₪' + n, nameOf: (t, id) => 'C' + id,
    today: () => '2026-11-24', ISSUE_TYPE_HE: {},
    addInteraction: async (t, id, txt) => { calls.inter.push([id, txt]); },
    invoicesOn: () => true,
    invCall: async (body, opts) => {
      calls.inv.push({ body: JSON.parse(JSON.stringify(body)), opts });
      (body.ad_ids || []).forEach(id => { const a = tables.ads.find(x => x.id === id); a.deal_stage = 'invoiced'; });
      tables.documents.push({ customer_id: body.customer_id, status: 'open', transaction_id: body.transaction_id });
      return { ok: true, document: { id: ++docN, doc_number: docN, doc_uuid: 'u' + docN }, pay_url: 'https://pay/x' };
    },
    adProofSendMonth: async (cid, iss, ym, o) => { calls.clips.push({ cid, iss, ym, o }); return { emailed: true }; },
    DOC_KIND_HE: { proforma: 'חשבון עסקה', tax_invoice: 'חשבונית מס' },
  });
  ctx.window = ctx;
  vm.runInContext(rd('issue-billing.js') + '\n' + rd('monthly-billing.js') + '\n'
    + 'var _pvState = null; async function _pvFinish(){ _pvState = null; }\n'
    + rd('auto-invoice.js') + '\n;globalThis.__t = { autoInvoiceAfterVerify, autoInvoicePlan, aiShowPicker, aiAutoList, aiReceiptAfterPayment, isAutoInvoiceCustomer, toggleAutoInvoice };', ctx);
  return { T: ctx.__t, calls, tables, ctx };
}

const CUST = [
  { id: 1, name: 'שבועי', email: 'a@x.co', order_doc_type: 'tax_invoice' },
  { id: 2, name: 'בלי מייל', email: '' },
  { id: 3, name: 'חודשי', email: 'm@x.co' },
  { id: 4, name: 'לא אוטומטי', email: 'n@x.co' },
];
const ISS = [
  { id: 10, issue_number: 100, print_date: '2026-11-10' },
  { id: 11, issue_number: 101, print_date: '2026-11-24' },
];
const mkAds = () => [
  { id: 1, issue_id: 11, customer_id: 1, price: 500, discount: 0, status: 'published', page_number: 3 },
  { id: 2, issue_id: 11, customer_id: 1, price: 0, discount: 0, status: 'published' },
  { id: 3, issue_id: 11, customer_id: 1, price: 200, discount: 0, status: 'published', deal_stage: 'invoiced' },
  { id: 4, issue_id: 11, customer_id: 2, price: 300, discount: 0, status: 'published' },
  { id: 5, issue_id: 10, customer_id: 3, price: 100, discount: 0, status: 'published' },
  { id: 6, issue_id: 11, customer_id: 3, price: 150, discount: 0, status: 'published' },
  { id: 7, issue_id: 11, customer_id: 4, price: 900, discount: 0, status: 'published' },
  { id: 8, issue_id: 11, customer_id: 1, price: 400, discount: 0, status: 'cancelled' },
];
// מצב ישן (ברירת מחדל כבויה) — רק לקוחות שהודלקו
const S = () => ({ auto_invoice_default: '0', auto_invoice_customers: '[1,2,3]', monthly_billing_customers: '[3]' });

// 1. שבועי: רק מודעות פתוחות עם מחיר; סוג מסמך מהכרטיס; תאריך = יום הדפוס; קישור תשלום; מייל נשלח
{
  const { T, calls } = setup({ settings: S(), customers: CUST, issues: ISS, ads: mkAds() });
  const html = await T.autoInvoiceAfterVerify(ISS[1]);
  const w = calls.inv.find(c => c.body.customer_id === 1);
  assert.ok(w, 'weekly invoice for customer 1');
  assert.deepStrictEqual(w.body.ad_ids, [1]);
  assert.strictEqual(w.body.doc_kind, 'tax_invoice');
  assert.strictEqual(w.body.doc_date, '2026-11-24');
  assert.strictEqual(w.body.pay_link, 'amount');
  assert.strictEqual(w.body.transaction_id, 'emu-iss11-cust1-tax_invoice');
  assert.ok(w.opts.stay);
  assert.ok(!calls.inv.some(c => c.body.customer_id === 4), 'non-auto customer untouched');
  // לקוח בלי מייל — המסמך מופק, לא נשלח, ומסומן
  assert.ok(calls.inv.some(c => c.body.customer_id === 2), 'no-email customer still invoiced');
  assert.ok(calls.inv.every(c => c.opts.noAskEmail), 'never pops the ask-email dialog');
  assert.ok(!calls.mail.some(x => x.body.customer_id === 2), 'no mail to customer without email');
  assert.ok(html.includes('אין מייל'));
  const m = calls.mail.find(x => x.body.customer_id === 1);
  assert.ok(m && m.body.attach_document_id && m.body.body.includes('https://pay/x'), 'mail with doc + pay link');
  // 2. חודשי: 24/11 + 7 ימים = דצמבר → זה הגיליון האחרון → חשבונית חודשית על שני הגיליונות
  const mo = calls.inv.find(c => c.body.customer_id === 3);
  assert.ok(mo, 'monthly invoice');
  assert.deepStrictEqual(mo.body.ad_ids.sort(), [5, 6]);
  assert.strictEqual(mo.body.transaction_id, 'emu-monthly-2026-11-cust3-proforma');
  assert.strictEqual(mo.body.doc_date, '2026-11-30');
  assert.strictEqual(calls.clips.length, 1);
  assert.ok(calls.clips[0].o.invoice, 'invoice attached to month clips mail');
  assert.ok(!calls.mail.some(x => x.body.customer_id === 3), 'monthly sent once (with clips)');
  // 3. אימות חוזר — לא מפיק שוב
  const before = calls.inv.length;
  await T.autoInvoiceAfterVerify(ISS[1]);
  assert.strictEqual(calls.inv.length, before, 'no double invoicing on re-verify');
}

// 3ב. פריטים פתוחים נשמרים (בלי מייל) — והפקה מוצלחת מנקה פריט קודם
{
  const { T, calls, tables } = setup({ settings: S(), customers: CUST, issues: ISS, ads: mkAds() });
  tables.settings.push({ key: 'auto_invoice_pending', value: JSON.stringify([{ k: 'iss11-c1', cid: 1, since: '2026-11-01' }, { k: 'old', cid: 9, since: '2026-11-01' }]) });
  await T.autoInvoiceAfterVerify(ISS[1]);
  const pend = JSON.parse(tables.settings.find(x => x.key === 'auto_invoice_pending').value);
  const keys = pend.map(p => p.k).sort();
  assert.deepStrictEqual(keys, ['iss11-c2', 'old'], 'c1 cleared, c2 added, unrelated kept');
  const c2 = pend.find(p => p.k === 'iss11-c2');
  assert.deepStrictEqual(c2.ad_ids, [4]);
  assert.strictEqual(c2.st, 'nomail');
  assert.strictEqual(c2.since, '2026-11-24');
}

// 4. גיליון באמצע החודש — חודשי לא מופק; שבועי כן
{
  const { T, calls } = setup({ settings: S(), customers: CUST, issues: ISS, ads: mkAds() });
  await T.autoInvoiceAfterVerify(ISS[0]);
  assert.ok(!calls.inv.some(c => c.body.customer_id === 3), 'monthly waits for month end');
}

// 5. EZcount שולח בעצמו → לא שולחים מייל נוסף
{
  const st = Object.assign(S(), { ezcount_autosend: '1' });
  const { T, calls } = setup({ settings: st, customers: CUST, issues: ISS, ads: mkAds() });
  await T.autoInvoiceAfterVerify(ISS[1]);
  assert.ok(!calls.mail.some(x => x.fn === 'send-email'), 'no extra send-email when EZcount autosend is on');
  assert.ok(!calls.clips[0].o.invoice, 'no duplicate invoice attachment');
}

// 6. ברירת מחדל כבויה ואין לקוחות אוטומטיים — לא נוגע בכלום
{
  const { T, calls } = setup({ settings: { auto_invoice_default: '0' }, customers: CUST, issues: ISS, ads: mkAds() });
  assert.strictEqual(await T.autoInvoiceAfterVerify(ISS[1]), '');
  assert.strictEqual(calls.inv.length, 0);
}

// 7. חשבונית גיליון קיימת (ידנית) — לא מפיקים שוב, מדווחים
{
  const { T, calls } = setup({ settings: S(), customers: CUST, issues: ISS, ads: mkAds(), docs: [{ customer_id: 1, status: 'open', transaction_id: 'emu-iss11-cust1-proforma' }] });
  const html = await T.autoInvoiceAfterVerify(ISS[1]);
  assert.ok(!calls.inv.some(c => c.body.customer_id === 1));
  assert.ok(html.includes('כבר הופקה'));
}

// 8. ברירת מחדל פעילה (לא מוגדר) — כל לקוח עם מודעות בגיליון, חוץ ממי שכובה
{
  const st = { auto_invoice_off_customers: '[2]', monthly_billing_customers: '[3]' };
  const { T, calls } = setup({ settings: st, customers: CUST, issues: ISS, ads: mkAds() });
  assert.ok(T.isAutoInvoiceCustomer(4) && T.isAutoInvoiceCustomer(99) && !T.isAutoInvoiceCustomer(2));
  await T.autoInvoiceAfterVerify(ISS[1]);
  const ids = calls.inv.map(c => c.body.customer_id).sort();
  assert.deepStrictEqual(ids, [1, 3, 4], 'default-on: 1 weekly, 3 monthly (month end), 4 weekly; 2 turned off');
  const c4 = calls.inv.find(c => c.body.customer_id === 4);
  assert.strictEqual(c4.body.doc_kind, 'proforma', 'default doc = חשבון עסקה');
  assert.deepStrictEqual(c4.body.ad_ids, [7]);
}

// 9. כיבוי ללקוח בברירת מחדל פעילה — נכנס לרשימת הכיבויים, לא נוגע ברשימה הישנה
{
  const { T, tables, ctx } = setup({ settings: {}, customers: CUST, issues: ISS, ads: mkAds() });
  ctx.openCustomerCard = undefined;
  await T.toggleAutoInvoice(4);
  assert.strictEqual(tables.settings.find(x => x.key === 'auto_invoice_off_customers').value, '[4]');
  assert.ok(!T.isAutoInvoiceCustomer(4));
  await T.toggleAutoInvoice(4);
  assert.ok(T.isAutoInvoiceCustomer(4));
  assert.ok(!tables.settings.some(x => x.key === 'auto_invoice_customers'));
}

// 10. חשבונית מס קבלה אחרי רישום תשלום
const mkPay = () => ({
  docs: [
    { id: 50, customer_id: 1, doc_kind: 'proforma', doc_number: 90018, doc_uuid: 'uuid-90018', status: 'issued' },
    { id: 51, customer_id: 1, doc_kind: 'proforma', doc_number: 90019, doc_uuid: 'uuid-90019', status: 'issued', settled_at: '2026-11-01' },
    { id: 52, customer_id: 4, doc_kind: 'proforma', doc_number: 90020, status: 'issued' },
  ],
  charges: [
    { id: 1, customer_id: 1, amount: 590, status: 'paid', invoice_number: '90018', notes: 'סונכרן מחשבונית #doc:90018' },
    { id: 2, customer_id: 1, amount: 590, status: 'partial', invoice_number: '90018', notes: '#doc:90018' },
    { id: 3, customer_id: 1, amount: 100, status: 'paid', notes: 'מודעה: בלי מסמך' },
    { id: 4, customer_id: 1, amount: 590, status: 'paid', notes: '#doc:90019' },
    { id: 5, customer_id: 4, amount: 300, status: 'paid', notes: '#doc:90020' },
    { id: 6, customer_id: 2, amount: 300, status: 'paid', notes: '#doc:90018' },
  ],
  payments: [
    { id: 1, charge_id: 1, customer_id: 1, amount: 290, method: 'transfer', paid_date: '2026-11-20', notes: '' },
    { id: 2, charge_id: 1, customer_id: 1, amount: 300, method: 'transfer', paid_date: '2026-11-22', notes: 'x' },
    { id: 3, charge_id: 5, customer_id: 4, amount: 300, method: 'transfer', paid_date: '2026-11-22' },
  ],
});
{
  const P = mkPay();
  const { T, calls, tables } = setup({ settings: { auto_invoice_off_customers: '[2]' }, customers: CUST, issues: ISS, ads: mkAds(), docs: P.docs, charges: P.charges, payments: P.payments });
  const res = await T.aiReceiptAfterPayment([1, 2, 3, 4, 6]);
  assert.strictEqual(calls.inv.length, 1, 'only the fully-paid, open, linkable proforma');
  const r = calls.inv[0];
  assert.strictEqual(r.body.doc_kind, 'invoice_receipt');
  assert.strictEqual(r.body.parent, 'uuid-90018');
  assert.strictEqual(r.body.payment.method, 'transfer');
  assert.strictEqual(r.body.payment.sum, 590);
  assert.strictEqual(r.body.payment.date, '22/11/2026');
  assert.strictEqual(r.body.vat_included, true);
  assert.strictEqual(r.body.transaction_id, 'emu-pay-90018-cust1');
  assert.ok(r.opts.noLedger && r.opts.stay && r.opts.noAskEmail, 'payment already in ledger — not recorded twice');
  const num = String(res.find(x => x.st === 'ok').num);
  assert.ok(tables.documents.find(d => d.id === 50).settled_at, 'proforma closed');
  assert.strictEqual(tables.documents.find(d => d.id === 50).settled_by_doc, num);
  assert.ok(tables.payments.filter(p => p.charge_id === 1).every(p => p.notes.includes('#doc:' + num)), 'payments tagged with receipt');
  assert.ok(calls.mail.some(x => x.body.customer_id === 1), 'receipt mailed');
  // אותו חיוב שוב — העסקה כבר סגורה, לא מפיק שוב
  await T.aiReceiptAfterPayment([1]);
  assert.strictEqual(calls.inv.length, 1, 'no double receipt');
}
// 10ב. צ׳ק / כמה אמצעים / עסקה בלי מזהה — לא מופק, נשאר פריט פתוח
{
  const P = mkPay();
  P.payments[1].method = 'check';
  const { T, calls, tables } = setup({ settings: {}, customers: CUST, issues: ISS, ads: mkAds(), docs: P.docs, charges: P.charges, payments: P.payments });
  await T.aiReceiptAfterPayment([1, 5]);
  assert.strictEqual(calls.inv.length, 0);
  const pend = JSON.parse(tables.settings.find(x => x.key === 'auto_invoice_pending').value);
  assert.deepStrictEqual(pend.map(p => p.k).sort(), ['pay-90018-c1', 'pay-90020-c4']);
  P.payments[0].method = 'check';
  const s2 = setup({ settings: {}, customers: CUST, issues: ISS, ads: mkAds(), docs: P.docs, charges: P.charges, payments: P.payments });
  const rr = await s2.T.aiReceiptAfterPayment([1]);
  assert.ok(rr[0].why.includes('צ׳ק'));
}
// 10ג. ברירת מחדל כבויה ולקוח לא הודלק / משתמש לא מנהל — לא נוגע
{
  const P = mkPay();
  const a = setup({ settings: { auto_invoice_default: '0' }, customers: CUST, issues: ISS, ads: mkAds(), docs: P.docs, charges: P.charges, payments: P.payments });
  await a.T.aiReceiptAfterPayment([1]);
  assert.strictEqual(a.calls.inv.length, 0);
  const b = setup({ settings: {}, role: 'agent', customers: CUST, issues: ISS, ads: mkAds(), docs: P.docs, charges: P.charges, payments: P.payments });
  await b.T.aiReceiptAfterPayment([1]);
  assert.strictEqual(b.calls.inv.length, 0);
}

// 11. מודעה ששולמה לפני חשבונית (חיוב "מודעה" ששולם) — לא מחויבת שוב
{
  const { T, calls } = setup({ settings: {}, customers: CUST, issues: ISS, ads: mkAds(), charges: [{ id: 9, customer_id: 4, ad_id: 7, amount: 900, status: 'paid' }] });
  const html = await T.autoInvoiceAfterVerify(ISS[1]);
  assert.ok(!calls.inv.some(c => c.body.customer_id === 4), 'paid ad not invoiced');
  assert.ok(html.includes('כבר שולמו'));
}

console.log('auto-invoice: all tests passed');

// 12. לקוח עם חוזה פעיל / הוראת קבע / חיוב אשראי חודשי — לא מקבל חשבון עסקה על הגיליון
//     חבילה שנוצלה — לא עוצרת.
{
  const CUST12 = [
    { id: 21, name: 'חוזה', email: 'c@x.co' },
    { id: 22, name: 'הו"ק', email: 'h@x.co' },
    { id: 23, name: 'אשראי', email: 'k@x.co' },
    { id: 24, name: 'חבילה נוצלה', email: 'u@x.co' },
    { id: 25, name: 'רגיל', email: 'r@x.co' },
    { id: 26, name: 'מודעת חוזה', email: 'w@x.co' },
    { id: 27, name: 'חוזה לא פעיל', email: 'z@x.co' },
  ];
  const ads12 = [
    { id: 41, issue_id: 11, customer_id: 21, price: 350, discount: 0, status: 'published' },
    { id: 42, issue_id: 11, customer_id: 22, price: 250, discount: 0, status: 'published' },
    { id: 43, issue_id: 11, customer_id: 23, price: 200, discount: 0, status: 'published' },
    { id: 44, issue_id: 11, customer_id: 24, price: 300, discount: 0, status: 'published' },
    { id: 45, issue_id: 10, customer_id: 24, price: 300, discount: 0, status: 'published', contract_id: 504 },
    { id: 46, issue_id: 11, customer_id: 25, price: 100, discount: 0, status: 'published' },
    { id: 47, issue_id: 11, customer_id: 26, price: 400, discount: 0, status: 'published', contract_id: 999 },
    { id: 48, issue_id: 11, customer_id: 27, price: 120, discount: 0, status: 'published' },
  ];
  const contracts = [
    { id: 501, customer_id: 21, active: true, total_inserts: 6, used_offset: 0 },
    { id: 502, customer_id: 22, active: true, is_standing_order: true, total_inserts: 4 },
    { id: 504, customer_id: 24, active: true, total_inserts: 1, used_offset: 0 },
    { id: 507, customer_id: 27, active: false, total_inserts: 6 },
  ];
  const { T, calls, tables } = setup({ settings: {}, customers: CUST12, issues: ISS, ads: ads12, contracts, rcc: [{ id: 1, customer_id: 23, active: true }] });
  const html = await T.autoInvoiceAfterVerify(ISS[1]);
  const billed = calls.inv.map(c => c.body.customer_id).sort();
  assert.deepStrictEqual(billed, [24, 25, 27], 'only no-contract / used-up / inactive-contract customers billed');
  assert.ok(!calls.mail.some(m => [21, 22, 23, 26].includes(m.body.customer_id)), 'no mail to contract customers');
  assert.ok(html.includes('חוזה פעיל (0 מתוך 6)') && html.includes('הוראת קבע') && html.includes('חיוב אשראי'), 'summary explains holds');
  const pend = JSON.parse((tables.settings.find(x => x.key === 'auto_invoice_pending') || { value: '[]' }).value);
  assert.ok(!pend.some(p => [21, 22, 23].includes(Number(p.cid))), 'holds are not saved as pending reminders');
}
console.log('auto-invoice: contract hold OK');

// 13. חלון בחירה: תוכנית בלי הפקה — כל לקוח עם מה לחייב, גם מי שלא מוגדר אוטומטי
{
  const { T, calls } = setup({ settings: S(), customers: CUST, issues: ISS, ads: mkAds() });
  const p = await T.autoInvoicePlan(ISS[1]);
  assert.strictEqual(calls.inv.length, 0, 'plan issues nothing');
  assert.strictEqual(calls.mail.length, 0, 'plan sends nothing');
  const plan = JSON.parse(JSON.stringify(p.res)).filter(r => r.st === 'plan');
  assert.deepStrictEqual(plan.map(r => r.cid).sort(), [1, 2, 3, 4], 'all customers with open ads, incl. non-auto');
  const c1 = plan.find(r => r.cid === 1);
  assert.strictEqual(c1.k, 'iss11-c1');
  assert.strictEqual(c1.total, 500);
  assert.strictEqual(c1.docKind, 'tax_invoice');
  assert.ok(plan.find(r => r.cid === 3).k.startsWith('m2026-11-c3'), 'monthly plan row at month end');
  assert.ok(T.isAutoInvoiceCustomer(1) && !T.isAutoInvoiceCustomer(4), 'defaults: auto checked, non-auto unchecked');
}

// 14. הפקה לפי הבחירה בלבד — גם ללקוח שלא מוגדר אוטומטי, ולא למי שבוטל בחלון
{
  const { T, calls } = setup({ settings: S(), customers: CUST, issues: ISS, ads: mkAds() });
  await T.autoInvoiceAfterVerify(ISS[1], { pick: new Set(['iss11-c4']) });
  assert.deepStrictEqual(calls.inv.map(c => c.body.customer_id), [4], 'only the picked customer');
  assert.deepStrictEqual([...calls.inv[0].body.ad_ids], [7]);
  // אימות חוזר — הלקוח שהופק כבר לא מופיע בתוכנית, השאר כן
  const p = await T.autoInvoicePlan(ISS[1]);
  const plan = JSON.parse(JSON.stringify(p.res)).filter(r => r.st === 'plan').map(r => r.cid).sort();
  assert.deepStrictEqual(plan, [1, 2, 3], 'invoiced customer leaves the plan');
}

// 15. "סיום ושמירה" באימות — פותח חלון ולא מפיק כלום לבד
{
  const { calls, ctx } = setup({ settings: {}, customers: CUST, issues: ISS, ads: mkAds() });
  vm.runInContext('_pvState = { issue: cache.issues[1] };', ctx);
  await ctx._pvFinish();
  assert.strictEqual(calls.inv.length, 0, 'finishing verify does not issue by itself');
  assert.strictEqual(calls.mail.length, 0);
}
console.log('auto-invoice: picker OK');
