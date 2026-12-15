// בדיקות node לתזכורת השבועית ללקוח (supabase/functions/weekly-reminders + js/issues.js).
// הרצה: node tests/weekly-reminders.test.mjs
// הפונקציה היא קוד Deno — מחלצים ממנה את העזרים הטהורים (parseSlot, render,
// נוסחי ברירת המחדל) ומריצים ב-vm. בודקים גם שנוסחי ברירת המחדל בכרטיס
// ההגדרות (issues.js) זהים לאלה שבפונקציה.
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const ts = readFileSync(new URL('../supabase/functions/weekly-reminders/index.ts', import.meta.url), 'utf8');
const pick = (re) => { const m = ts.match(re); assert.ok(m, 'לא נמצא בקוד: ' + re); return m[0].replace(/^export /, ''); };
const code = [
  pick(/export const DEFAULT_TIME = [^\n]+/),
  pick(/export const DEFAULT_SUBJECT = [^\n]+/),
  pick(/export const DEFAULT_BODY = `[\s\S]*?`;/),
  pick(/export const DEFAULT_SIGN = [^\n]+/),
  pick(/const HE_DAYS = \{[\s\S]*?\};/),
  pick(/export function parseSlot[\s\S]*?\n\}/),
  pick(/export function render[\s\S]*?\n\}/),
  pick(/export function reminderTo[\s\S]*?\n\}/),
].join('\n');
const ctx = vm.createContext({});
vm.runInContext(code + '\n;globalThis.__t = { DEFAULT_TIME, DEFAULT_SUBJECT, DEFAULT_BODY, DEFAULT_SIGN, parseSlot, render, reminderTo };', ctx);
const T = ctx.__t;

// parseSlot
assert.deepStrictEqual({ ...T.parseSlot('שלישי 20:00') }, { day: 2, hour: 20 });
assert.deepStrictEqual({ ...T.parseSlot('יום שלישי 20:00') }, { day: 2, hour: 20 });
assert.deepStrictEqual({ ...T.parseSlot('tue 9') }, { day: 2, hour: 9 });
assert.strictEqual(T.parseSlot(''), null);
assert.strictEqual(T.parseSlot('שלישי 25:00'), null);
assert.strictEqual(T.parseSlot('מחר 20:00'), null);
assert.deepStrictEqual({ ...T.parseSlot(T.DEFAULT_TIME) }, { day: 2, hour: 20 });

// render: מילוי, ומחיקת שורה שהמשתנה בה ריק
const full = T.render(T.DEFAULT_BODY, { name: 'רחל', issue: 'גיליון 312', deadline: 'יום רביעי, 14:00', sign: 'בני' });
assert.ok(full.startsWith('שלום רחל,'));
assert.ok(full.includes('לעבוד על גיליון 312'));
assert.ok(full.includes('סגירת המודעות: יום רביעי, 14:00'));
assert.ok(full.endsWith('בני'));
assert.ok(!/\{\w+\}/.test(full), 'נשאר משתנה לא ממולא');
const noDl = T.render(T.DEFAULT_BODY, { name: 'רחל', issue: 'הגיליון הקרוב', deadline: '', sign: 'בני' });
assert.ok(!noDl.includes('סגירת המודעות'), 'שורת דדליין ריקה הייתה צריכה לרדת');
assert.ok(!/\n{3,}/.test(noDl));
// משתנה לא מוכר נשאר כמו שהוא; שורה בלי משתנים לא נמחקת
assert.strictEqual(T.render('א {x}\nב', { name: '' }), 'א {x}\nב');

// כרטיס ההגדרות מציג את אותם נוסחי ברירת מחדל כמו הפונקציה
const js = readFileSync(new URL('../js/issues.js', import.meta.url), 'utf8');
const jsConst = (n) => { const m = js.match(new RegExp('const ' + n + " = ('(?:[^'\\\\]|\\\\.)*');")); assert.ok(m, 'חסר ' + n + ' ב-issues.js'); return vm.runInNewContext(m[1]); };
assert.strictEqual(jsConst('WR_DEFAULT_TIME'), T.DEFAULT_TIME);
assert.strictEqual(jsConst('WR_DEFAULT_SUBJECT'), T.DEFAULT_SUBJECT);
assert.strictEqual(jsConst('WR_DEFAULT_BODY'), T.DEFAULT_BODY);
assert.strictEqual(jsConst('WR_DEFAULT_SIGN'), T.DEFAULT_SIGN);

console.log('✓ weekly-reminders: כל הבדיקות עברו');

// reminderTo: כתובת תזכורת נפרדת גוברת, ריקה או שגויה נופלת לכתובת הרגילה
assert.strictEqual(T.reminderTo({ email: 'a@x.co', weekly_reminder_email: 'b@y.co' }), 'b@y.co');
assert.strictEqual(T.reminderTo({ email: 'a@x.co', weekly_reminder_email: '' }), 'a@x.co');
assert.strictEqual(T.reminderTo({ email: 'a@x.co', weekly_reminder_email: ' not-an-email ' }), 'a@x.co');
assert.strictEqual(T.reminderTo({ email: ' a@x.co ' }), 'a@x.co');
assert.strictEqual(T.reminderTo({}), '');
