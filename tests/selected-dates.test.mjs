// בדיקות node: חוזה "תאריכים שמורים" — תאריך שלא תואם בדיוק משויך לגיליון הקרוב (js/subscriptions.js).
// הרצה: node tests/selected-dates.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const src = readFileSync(new URL('../js/subscriptions.js', import.meta.url), 'utf8');
const grab = name => {
  const i = src.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name);
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; }
  return src.slice(i, j + 1) + '\n';
};
const ctx = {};
vm.createContext(ctx);
vm.runInContext(grab('subNearestIssueId') + grab('subIssueMatches'), ctx);

// גיליונות פישמן 2026: חלוקה בשבת, דפוס בחמישי
const issues = [
  { id: 295, publish_date: '2026-07-18', print_date: '2026-07-16' },
  { id: 298, publish_date: '2026-08-08', print_date: '2026-08-06' },
  { id: 299, publish_date: '2026-08-15', print_date: '2026-08-13' },
  { id: 300, publish_date: '2026-08-22', print_date: '2026-08-20' },
  { id: 301, publish_date: '2026-08-29', print_date: '2026-08-27' },
  { id: 306, publish_date: '2026-10-04', print_date: '2026-10-01' },
  { id: 307, publish_date: '2026-10-10', print_date: '2026-10-08' },
  { id: 308, publish_date: '2026-10-17', print_date: '2026-10-15' },
];
const ct = { cadence: 'selected', selected_dates: ['2026-07-16', '2026-08-06', '2026-08-12', '2026-08-26', '2026-09-30', '2026-10-12'] };
const hit = issues.filter(i => ctx.subIssueMatches(i, ct, issues)).map(i => i.id);
assert.deepEqual(hit, [295, 298, 299, 301, 306, 307], 'כל ששת התאריכים מוצאים גיליון (כמו שהלקוח ביקש: 19/7, 9/8, 16/8, 30/8, 4/10, 11/10)');

// תאריך רחוק מכל גיליון (יותר מ-3 ימים) — לא משויך
assert.equal(ctx.subNearestIssueId('2026-09-15', issues), null);
// רק גיליון אחד ברשימה (כמו בתזכורת) — תאריך קרוב אליו עדיין תופס
assert.equal(ctx.subIssueMatches(issues[2], ct, [issues[2]]), true);
// גיליון שלא שמור — לא נכנס
assert.equal(ctx.subIssueMatches(issues[3], ct, issues), false);

console.log('✓ selected-dates: כל הבדיקות עברו');
