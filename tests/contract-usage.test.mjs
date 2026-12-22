// בדיקות node: פירוק ניצול חוזה — פורסם / שוריין / לא סומן (js/deals.js).
// הרצה: node tests/contract-usage.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const src = readFileSync(new URL('../js/deals.js', import.meta.url), 'utf8');
const ctx = { console, cache: {}, profile: {}, window: {}, document: { getElementById: () => null } };
vm.createContext(ctx);
vm.runInContext(src, ctx);

const iss = { 1: 'published', 2: { status: 'published', issue_number: 2 }, 3: 'planning' };

// 1) פורסמה נספרת, שוריינה לגיליון פתוח לא נספרת כפורסמה, מבוטלת לא נספרת בכלל
{
  const ct = { id: 7, total_inserts: 4, used_offset: 0 };
  const ads = [
    { contract_id: 7, status: 'published', issue_id: 1 },
    { contract_id: 7, status: 'placed', issue_id: 2 },     // בגיליון שיצא, בלי עמוד — לא הודפסה
    { contract_id: 7, status: 'placed', issue_id: 2, page_number: 12 }, // בעמוד — הודפסה, לא סומנה
    { contract_id: 7, status: 'committee', issue_id: 3 },  // שוריינה
    { contract_id: 7, status: 'cancelled', issue_id: 2 },
    { contract_id: 8, status: 'published', issue_id: 1 },  // חוזה אחר
  ];
  const b = ctx.ctUsageBreakdown(ct, ads, iss);
  assert.equal(b.used, 4);
  assert.equal(b.published, 2, 'פורסמה + הודפסה לפי האימות');
  assert.equal(b.printedOnly, 1);
  assert.equal(b.notPrinted, 1);
  assert.equal(b.reserved, 1);
  assert.equal(b.left, 0);
}

// 2) used_offset נכנס גם לנוצל וגם לפורסם (כמו בכרטיס הלקוח)
{
  const b = ctx.ctUsageBreakdown({ id: 2, total_inserts: 6, used_offset: 1 }, [{ contract_id: 2, status: 'published', issue_id: 1 }], iss);
  assert.equal(b.used, 2);
  assert.equal(b.published, 2);
  assert.equal(b.left, 4);
}

// 3) מודעה שפורסמה מתחילת החוזה, לא משויכת, באותו גודל או במחיר המודעה בחוזה — חשודה
{
  const ct = { id: 57, customer_id: 9, price_item_id: 6, total_inserts: 4, total_price: 750, start_date: '2026-11-22' };
  const info = { 1: { publish_date: '2026-12-05' }, 2: { publish_date: '2026-11-01' } };
  const ads = [
    { id: 1, customer_id: 9, issue_id: 1, status: 'published', price_item_id: 6, price: 250, contract_id: null }, // אותו גודל
    { id: 2, customer_id: 9, issue_id: 1, status: 'published', price_item_id: null, price: 187.5, contract_id: null }, // מחיר החוזה
    { id: 3, customer_id: 9, issue_id: 1, status: 'published', price_item_id: 4, price: 500, contract_id: null }, // אחר
    { id: 4, customer_id: 9, issue_id: 2, status: 'published', price_item_id: 6, price: 250, contract_id: null }, // לפני החוזה
    { id: 5, customer_id: 1, issue_id: 1, status: 'published', price_item_id: 6, price: 250, contract_id: null }, // לקוח אחר
  ];
  assert.deepEqual(ctx.ctUnlinkedSuspects(ct, ads, info).map(a => a.id), [1, 2]);
}

console.log('✓ contract-usage: כל הבדיקות עברו');
