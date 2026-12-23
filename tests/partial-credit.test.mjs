// בדיקות node: חשבונית זיכוי חלקית (js/invoices.js + js/invoice-charge.js).
// הרצה: node tests/partial-credit.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const rd = f => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');
const grab = (src, name) => src.match(new RegExp('function ' + name + '[\\s\\S]*?\\n}\\n'))[0];
const ctx = { console };
vm.createContext(ctx);
const inv = rd('invoices.js'), ch = rd('invoice-charge.js');
for (const n of ['_invIsPartialCredit', '_invPartialCreditRef', '_invDocTotalGross', '_invPartialCreditedSum', '_invPartialCreditBody', '_invCreditedMap']) vm.runInContext(grab(inv, n), ctx);
vm.runInContext(grab(ch, '_icPartialCreditPlan'), ctx);
const J = x => JSON.parse(JSON.stringify(x));

const doc = { id: 7, doc_kind: 'invoice_receipt', status: 'issued', doc_number: '30100', customer_id: 42, total: 2360, raw: { doc_uuid: 'U-1' } };

// 1) גוף תקין: זיכוי, parent, הערה, מזהה עסקה יציב
{
  const r = ctx._invPartialCreditBody(doc, 1573.33, '4 חצאי עמוד שלא פורסמו', 0, 'חשבונית מס-קבלה');
  assert.ok(r.body);
  assert.equal(r.body.doc_kind, 'credit');
  assert.equal(r.body.parent, 'U-1');
  assert.equal(r.body.items[0].price, 1573.33);
  assert.equal(r.body.vat_included, true);
  assert.equal(r.body.partial_ref, '30100');
  assert.ok(!('credit_ref' in r.body), 'זיכוי חלקי לא שולח credit_ref (שמבטל את כל החוב)');
  assert.match(r.body.comment, /^זיכוי חלקי למסמך 30100/);
  assert.equal(r.body.transaction_id, ctx._invPartialCreditBody(doc, 1573.33, 'x', 0, '').body.transaction_id);
  console.log('✓ 1 גוף הזיכוי');
}
// 2) שגיאות: סכום חסר/גבוה, סיבה חסרה, סכום מלא, סוג מסמך
{
  assert.ok(ctx._invPartialCreditBody(doc, 0, 'x', 0).error);
  assert.ok(ctx._invPartialCreditBody(doc, 2400, 'x', 0).error);
  assert.ok(ctx._invPartialCreditBody(doc, 100, '  ', 0).error);
  assert.match(ctx._invPartialCreditBody(doc, 2360, 'x', 0).error, /ביטול/);
  assert.ok(ctx._invPartialCreditBody(doc, 1000, 'x', 1500).error, 'מעל היתרה אחרי זיכוי קודם');
  assert.ok(ctx._invPartialCreditBody({ ...doc, doc_kind: 'proforma' }, 100, 'x', 0).error);
  assert.ok(ctx._invPartialCreditBody({ ...doc, status: 'cancelled' }, 100, 'x', 0).error);
  console.log('✓ 2 בדיקות תקינות');
}
// 3) זיכוי חלקי לא מסמן את המקור כמבוטל; זיכוי מלא כן
{
  const pc = { doc_kind: 'credit', status: 'issued', doc_number: '50001', total: 500, raw: { _sent: { comment: 'זיכוי חלקי למסמך 30100 — סיבה' } } };
  const pcFixed = { doc_kind: 'credit', status: 'issued', doc_number: '50003', total: 100, raw: { _sent: { comment: '★★ משפט קבוע ★★\nזיכוי חלקי למסמך 30100 — סיבה' } } };
  const full = { doc_kind: 'credit', status: 'issued', doc_number: '50002', raw: { _sent: { comment: 'זיכוי למסמך 30200' } } };
  const m = ctx._invCreditedMap([pc, pcFixed, full]);
  assert.equal(m['30100'], undefined);
  assert.equal(m['30200'], '50002');
  assert.equal(ctx._invPartialCreditRef(pcFixed), '30100');
  assert.equal(ctx._invPartialCreditedSum('30100', [pc, pcFixed, full]), 600);
  console.log('✓ 3 זיכוי חלקי לא מבטל את המקור');
}
// 4) ספר החוב: חוב פתוח מוקטן; עודף לשורת זיכוי; לא מתחת למה ששולם
{
  let p = ctx._icPartialCreditPlan(500, [{ id: 1, amount: 2360, paid: 0, notes: 'a' }]);
  assert.deepEqual(J(p.updates), [{ id: 1, amount: 1860, status: null, notes: 'a' }]);
  assert.equal(p.leftover, 0);
  p = ctx._icPartialCreditPlan(500, [{ id: 1, amount: 2360, paid: 2000, notes: 'a' }]);
  assert.deepEqual(J(p.updates), [{ id: 1, amount: 2000, status: 'paid', notes: 'a' }]);
  assert.equal(p.leftover, 140);
  p = ctx._icPartialCreditPlan(300, [{ id: 1, amount: 300, paid: 0, notes: '' }]);
  assert.equal(p.updates[0].status, 'cancelled');
  p = ctx._icPartialCreditPlan(1573.33, []);
  assert.equal(p.updates.length, 0); assert.equal(p.leftover, 1573.33);
  console.log('✓ 4 תכנון ספר החוב');
}
console.log('הכל עבר');
