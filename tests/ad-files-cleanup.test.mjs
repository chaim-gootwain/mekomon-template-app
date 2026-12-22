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
vm.runInContext([pick(/export function days[\s\S]*?\n\}/), pick(/export function summarize[\s\S]*?\n\}/), 'this.days = days; this.summarize = summarize;'].join('\n'), ctx);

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
assert.ok(!/id: 'filtered'/.test(ps), 'לשונית "סוננו" הוסרה');
assert.ok(/if \(status === 'filtered'\) \{ s\.stats\.filtered\+\+; return; \}/.test(ps), 'מפרסם מסונן לא נשמר');
assert.ok(/p\.status in \('converted', 'filtered'\)/.test(sql), 'מסוננים ומועברים נמחקים מיד');

console.log('ad-files-cleanup: all tests passed');
