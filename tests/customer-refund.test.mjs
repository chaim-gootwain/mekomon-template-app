// בדיקות node: החזר כספי ללקוח (js/customers.js) ותיקון עימוד בחלון השלמת חוב.
// הרצה: node tests/customer-refund.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const rd = f => readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');
const ctx = { console, money: v => '₪' + v };
vm.createContext(ctx);
vm.runInContext(rd('customers.js').match(/function _custRefundCheck[\s\S]*?\n}\n/)[0], ctx);
const chk = ctx._custRefundCheck;

assert.equal(chk(1573.33, 1573.33), null);
assert.equal(chk(500, 1573.33), null);
assert.ok(chk(0, 1573.33));
assert.ok(chk(-5, 1573.33));
assert.ok(chk(1600, 1573.33));
assert.ok(chk(10, 0));
console.log('✓ 1 בדיקת סכום ההחזר');

// חלון השלמת חוב טוען חיובים ותשלומים בעמודים (לא נחתך ב-1,000 שורות)
const rec = rd('invoice-reconcile.js');
assert.match(rec, /runAll\(\(f, t\) => db\.from\('charges'\)[^\n]*\.range\(f, t\)\)/);
assert.match(rec, /runAll\(\(f, t\) => db\.from\('payments'\)[^\n]*\.range\(f, t\)\)/);
assert.doesNotMatch(rec, /\(await db\.from\('charges'\)\.select\('invoice_number,notes'\)\)/);
console.log('✓ 2 חלון השלמת חוב קורא את כל הרשומות');
console.log('הכל עבר');
