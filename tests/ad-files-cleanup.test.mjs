// בדיקות node למחיקה האוטומטית של קבצי מודעות ומפרסמים פוטנציאליים
// (supabase/functions/ad-files-cleanup + js/reports.js + js/prospects.js).
// הרצה: node tests/ad-files-cleanup.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const ts = readFileSync(new URL('../supabase/functions/ad-files-cleanup/index.ts', import.meta.url), 'utf8');
const pick = (re) => { const m = ts.match(re); assert.ok(m, 'לא נמצא בקוד: ' + re); return m[0].replace(/^export /, ''); };
const ctx = {};
vm.createContext(ctx);
vm.runInContext([pick(/export function days[\s\S]*?\n\}/), pick(/export function summarize[\s\S]*?\n\}/), pick(/export function monthlyDue[\s\S]*?\n\}/), 'this.days = days; this.summarize = summarize; this.monthlyDue = monthlyDue;'].join('\n'), ctx);

// פעם בחודש: ה-1 לחודש, ואם הוא שבת — ה-2 (יום ראשון)
assert.strictEqual(ctx.monthlyDue(1, 3), true);
assert.strictEqual(ctx.monthlyDue(1, 6), false, 'לא בשבת');
assert.strictEqual(ctx.monthlyDue(2, 0), true, 'ה-1 היה שבת → יום ראשון ה-2');
assert.strictEqual(ctx.monthlyDue(2, 4), false, 'ה-2 רגיל — כבר רץ ב-1');
assert.strictEqual(ctx.monthlyDue(15, 2), false);

// הגדרה ריקה / 0 / שלילית / טקסט = כבוי
assert.strictEqual(ctx.days(''), 0);
assert.strictEqual(ctx.days(null), 0);
assert.strictEqual(ctx.days('0'), 0);
assert.strictEqual(ctx.days('-5'), 0);
assert.strictEqual(ctx.days('abc'), 0);
assert.strictEqual(ctx.days('30'), 30);
assert.strictEqual(ctx.days(' 30 '), 30);

const s = ctx.summarize([
  { kind: 'ad', path: 'staff/a.pdf', size_bytes: 1048576 },
  { kind: 'ad', path: 'staff/b.pdf', size_bytes: 1048576 },
  { kind: 'prospect_image', path: 'prospects/x.jpg', size_bytes: 524288 },
  { kind: 'prospect_row', path: '17', size_bytes: 0 },
]);
assert.deepStrictEqual({ ...s }, { ad_files: 2, ad_mb: 2, prospect_rows: 1, prospect_images: 1, prospect_mb: 0.5 });

// מנהל בלי run:true = תצוגה מקדימה בלבד; המתזמן מוחק
assert.ok(/const dry = !isScheduledCall && body\?\.run !== true;/.test(ts), 'ברירת המחדל למנהל חייבת להיות תצוגה מקדימה');
// שתי ההגדרות כבויות → לא קוראים לרשימה בכלל
assert.ok(ts.indexOf('if (!adDays && !proDays)') < ts.indexOf("svc.rpc('ad_files_retention_candidates'"));
// לא מוחק בשבת
assert.ok(/if \(!dry && shabbatNow\(\)\)/.test(ts));
// ארכיון הגיליונות לא נוגעים בו
assert.ok(!/issues-archive/.test(ts.replace(/^\/\/.*$/gm, '')), 'הפונקציה לא אמורה לגעת בארכיון הגיליונות');

// המיגרציה: רק service_role מריץ את הרשימה, וההגדרות כבויות כברירת מחדל
const sql = readFileSync(new URL('../migrations/2026-12-22_ad_files_retention.sql', import.meta.url), 'utf8');
assert.ok(/revoke all on function public\.ad_files_retention_candidates\(int, int\) from public, anon, authenticated/.test(sql));
assert.ok(/\('ad_files_retention_days', ''\), \('prospects_retention_days', ''\)/.test(sql));
assert.ok(/recurring_ads/.test(sql), 'מודעות קבועות חייבות להיות מוגנות');

// config.toml: הפונקציה מאמתת בעצמה
const cfg = readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8');
assert.ok(/\[functions\.ad-files-cleanup\]\s*\n(#.*\n)*verify_jwt = false/.test(cfg));

// דוח לקוח: הגזיר רק מהגיליון, לא מקובץ המודעה
const rep = readFileSync(new URL('../js/reports.js', import.meta.url), 'utf8');
const fetchFn = rep.slice(rep.indexOf('async function custPubsFetch'), rep.indexOf('async function reportCustomerRun'));
assert.ok(!/from\('ad_files'\)/.test(fetchFn), 'הגזיר לא אמור להישלף מ-ad_files');
assert.ok(/const clips = \[\];/.test(fetchFn));

// מפרסם שהועבר ללידים נמחק מהרשימה
const ps = readFileSync(new URL('../js/prospects.js', import.meta.url), 'utf8');
assert.ok(/from\('prospects'\)\.delete\(\)\.eq\('id', id\)/.test(ps));
assert.ok(!/id: 'converted'/.test(ps), 'לשונית "הועברו ללידים" הוסרה');
assert.ok(/id: 'filtered', t: 'סוננו'/.test(ps), 'לשונית "סוננו" קיימת');
assert.ok(!/s\.stats\.filtered\+\+; return;/.test(ps), 'מפרסם מסונן נשמר');
assert.ok(/unknown: '❓ מיקום לא ידוע'/.test(ps), 'תווית מיקום לא ידוע');
assert.ok(/p\.status = 'converted' or p\.created_at/.test(sql), 'מועברים נמחקים מיד; מסוננים אחרי 30 יום');
assert.ok(!/'converted', 'filtered'/.test(sql), 'מסוננים לא נמחקים מיד — הם בלשונית "סוננו"');

// "לא רלוונטי" נשאר כרשומה בלי צילום
assert.ok(/p\.status <> 'rejected'/.test(sql), 'שורת לא רלוונטי לא נמחקת');
assert.ok(/'converted', 'rejected'\) or p\.created_at/.test(sql), 'הצילום של לא רלוונטי נמחק');
assert.ok(/update\(\{ image_path: null \}\)/.test(ts), 'מנקים את הקישור לצילום שנמחק');

// סינון מהודק: לוח/קטנות, ותחומים שנלמדו מ"לא רלוונטי"
assert.ok(/ad\.size === 'classified' \|\| ad\.size === 'small'/.test(ps));
const pick2 = (re) => { const m = ps.match(re); assert.ok(m, 'לא נמצא: ' + re); return m[0]; };
const c2 = {}; vm.createContext(c2);
vm.runInContext([pick2(/function psFieldKey[^\n]+/), pick2(/function psLines[^\n]+/), pick2(/const PS_LEARN_MIN = \d+;/), pick2(/function psExcludeFields[\s\S]*?\n\}/), 'this.f = psExcludeFields; this.k = psFieldKey;'].join('\n'), c2);
const rows = [
  ...Array(3).fill({ status: 'rejected', field: 'תיווך נדל"ן' }),
  ...Array(2).fill({ status: 'rejected', field: 'הובלות' }),
  ...Array(5).fill({ status: 'converted', field: 'רהיטים' }),
  ...Array(3).fill({ status: 'rejected', field: 'גיוס עובדים' }),
];
let ex = c2.f(rows, {});
assert.deepStrictEqual([...ex.learned].sort(), [c2.k('גיוס עובדים'), c2.k('תיווך נדל"ן')].sort());
ex = c2.f(rows, { prospect_exclude_fields: 'הובלות\nדרושים', prospect_keep_fields: 'גיוס עובדים' });
assert.ok(ex.list.includes('הובלות') && ex.list.includes('דרושים'));
assert.ok(!ex.list.includes('גיוס עובדים'), 'רשימת "לא לסנן" גוברת על הלמידה');
const ea = readFileSync(new URL('../supabase/functions/extract-advertisers/index.ts', import.meta.url), 'utf8');
assert.ok(/buildSystem\(paperName, region, contentRules, excludeFields\)/.test(ea));
assert.ok(/'far', 'unknown'\]/.test(ea) && /אחרת unknown/.test(ea), 'בלי מיקום → מיקום לא ידוע, לא רחוק');

// הרשימה נשלפת בעמודים (השרת מחזיר עד 1000 שורות בקריאה)
assert.ok(/\.range\(from, from \+ PAGE - 1\)/.test(ts) && /const PAGE = 1000;/.test(ts), 'שליפה בעמודים');

console.log('ad-files-cleanup: all tests passed');
