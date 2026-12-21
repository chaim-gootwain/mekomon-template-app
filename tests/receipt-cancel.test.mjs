// בדיקות node: ביטול קבלה רגילה בלי חשבונית זיכוי (js/invoices.js).
// הרצה: node tests/receipt-cancel.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const rd = f => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(rd('invoice-charge.js').match(/function _icTagIn[\s\S]*?\n}\n/)[0], ctx);
vm.runInContext(rd('invoice-charge.js').match(/function _icHasDocTag[^\n]*\n/)[0], ctx);
vm.runInContext(rd('invoices.js').match(/function _invReceiptRevertPlan[\s\S]*?\n}\n/)[0], ctx);
const plan = ctx._invReceiptRevertPlan;

// 1) קבלה שסגרה חשבונית מס במלואה — התשלום נמחק והחשבונית חוזרת ל"הופקה חשבונית"
{
  const charges = [{ id: 1, amount: 1180, status: 'paid', notes: 'סונכרן מחשבונית #doc:10050', invoice_number: '10050' }];
  const pays = [{ id: 11, charge_id: 1, amount: 1180, notes: 'תשלום מחשבונית #doc:20026' }];
  const r = plan('20026', pays, charges);
  assert.deepEqual([...r.payIds], [11]);
  assert.equal(r.paidSum, 1180);
  assert.deepEqual(JSON.parse(JSON.stringify(r.statusUpdates)), [{ id: 1, status: 'invoiced' }]);
  assert.equal(r.cancelCharges.length, 0);
  console.log('✓ 1 חשבונית חוזרת לפתוחה');
}

// 2) תשלום נוסף על אותו חיוב נשאר — החיוב חוזר ל"שולם חלקית"
{
  const charges = [{ id: 1, amount: 1000, status: 'paid', notes: 'מודעה', invoice_number: null }];
  const pays = [{ id: 11, charge_id: 1, amount: 600, notes: 'תשלום מחשבונית #doc:20026' }, { id: 12, charge_id: 1, amount: 400, notes: 'מזומן' }];
  const r = plan('20026', pays, charges);
  assert.deepEqual([...r.payIds], [11]);
  assert.deepEqual(JSON.parse(JSON.stringify(r.statusUpdates)), [{ id: 1, status: 'partial' }]);
  console.log('✓ 2 שולם חלקית');
}

// 3) מכירה ישירה שהקבלה יצרה מתבטלת; תג של מסמך אחר (200261) לא נתפס
{
  const charges = [{ id: 5, amount: 300, status: 'paid', notes: 'מכירה ישירה מחשבונית #doc:20026' }];
  const pays = [{ id: 51, charge_id: 5, amount: 300, notes: 'תשלום מחשבונית #doc:20026' }, { id: 52, charge_id: 9, amount: 50, notes: 'תשלום מחשבונית #doc:200261' }];
  const r = plan('20026', pays, charges);
  assert.deepEqual([...r.payIds], [51]);
  assert.deepEqual([...r.cancelCharges], [5]);
  assert.equal(r.statusUpdates.length, 0);
  console.log('✓ 3 מכירה ישירה מתבטלת, מסמך אחר לא נתפס');
}

// 4) ביטול קבלה לא עובר במסלול חשבונית הזיכוי
{
  const src = rd('invoices.js');
  const i = src.indexOf("if (d.doc_kind === 'receipt') { await invCancelReceipt(");
  const j = src.indexOf("doc_kind: 'credit', credit_ref");
  assert.ok(i > 0 && j > i, 'קבלה יוצאת לפני הפקת הזיכוי');
  console.log('✓ 4 קבלה לא מפיקה זיכוי');
}
console.log('הכל עבר');
