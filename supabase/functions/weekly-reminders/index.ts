// ============================================================
// weekly-reminders — מייל תזכורת שבועי אוטומטי ללקוח (15.12.2026)
// ------------------------------------------------------------
// לכל לקוח שסומן customers.weekly_reminder: פעם בשבוע, ביום ובשעה
// שלו (customers.weekly_reminder_slot, או ברירת המחדל במופע
// settings.weekly_reminder_time = "שלישי 20:00", שעון ישראל), נשלח
// מתיבת העיתון (send-email ← GMAIL_USER) מייל חם שמבקש עדכון לגבי
// המודעות של השבוע לגיליון הקרוב. הלקוח פשוט משיב למייל, והתשובה חוזרת
// לאותה תיבה ששלחה (Reply-To = GMAIL_USER), לא לתיבת ברירת המחדל של send-email.
//
// תזמון: פעם בשעה (Dashboard → Integrations → Cron, כמו committee-digest:
// Authorization עם מפתח ה-anon + כותרת x-cron-secret עם CRON_SECRET).
// הפונקציה בודקת לבד למי הגיע הזמן עכשיו ושולחת רק לו.
//
// הגדרות (settings):
//   weekly_reminder_enabled  '1' = פעיל (מתג ראשי, כבוי כברירת מחדל)
//   weekly_reminder_time     ברירת מחדל ליום ושעה, למשל "שלישי 20:00"
//   weekly_reminder_subject  נושא (ריק = ברירת המחדל למטה)
//   weekly_reminder_body     גוף (ריק = ברירת המחדל למטה). משתנים:
//                            {name} {issue} {deadline} {sign}
//   weekly_reminder_sign     חתימה (ריק = "הצוות של <שם העיתון>")
// שורה שכל המשתנים בה ריקים (למשל {deadline} כשאין דדליין) — נמחקת.
//
// הגנות: לא שולח פעמיים לאותו לקוח בתוך 20 שעות; לא שולח בשבת
// (שישי 14:00 עד מוצאי שבת 21:00); לקוח בלי מייל מדולג ונרשם ביומן.
// אין שום פעולה כספית.
//
// פעולות מנהל מחובר (לא מהמתזמן):
//   {dry:true}               מה היה נשלח עכשיו + רשימת כל המנויים, בלי לשלוח
//   {test_to:"a@b.c", customer_id?}  שולח דוגמה אחת לכתובת הזאת בלבד
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a)), bb = enc.encode(String(b));
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length, 1);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const DEFAULT_TIME = 'שלישי 20:00';
export const DEFAULT_SUBJECT = 'נשמח לעדכון לגבי המודעות של השבוע — @@PAPER_NAME@@';
export const DEFAULT_BODY = `שלום {name},

מקווים שהשבוע עובר עליך טוב.
אנחנו כבר מתחילים לעבוד על {issue}, ונשמח לעדכון ממך לגבי המודעות של השבוע: יש מודעה חדשה, שינוי במודעה הקיימת, או שהשבוע מדלגים?
סגירת המודעות: {deadline}

אפשר פשוט להשיב למייל הזה, ואנחנו נדאג לכל השאר.

תודה רבה ושבוע טוב,
{sign}`;
export const DEFAULT_SIGN = 'הצוות של @@PAPER_NAME@@';

const HE_DAYS = {
  'ראשון': 0, 'שני': 1, 'שלישי': 2, 'רביעי': 3, 'חמישי': 4, 'שישי': 5, 'שבת': 6,
  'sun': 0, 'mon': 1, 'tue': 2, 'wed': 3, 'thu': 4, 'fri': 5, 'sat': 6
};
// "שלישי 20:00" / "יום שלישי 20:00" → {day:2, hour:20}; לא תקין → null
export function parseSlot(s) {
  const m = String(s || '').trim().replace(/^יום\s+/, '').match(/^(\S+)\s+(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return null;
  const day = HE_DAYS[m[1].toLowerCase()] ?? HE_DAYS[m[1]];
  const hour = Number(m[2]);
  if (day === undefined || !Number.isFinite(hour) || hour > 23) return null;
  return { day, hour };
}
function israelNow() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(new Date());
  const wd = (parts.find((p) => p.type === 'weekday')?.value || '').toLowerCase().slice(0, 3);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value) % 24;
  return { day: { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }[wd], hour };
}
function shabbatNow() {
  const { day, hour } = israelNow();
  return (day === 5 && hour >= 14) || (day === 6 && hour < 21);
}
// מילוי משתנים; שורה שהכילה משתנה וכל המשתנים שבה ריקים — נמחקת
// לאיזו כתובת נשלחת התזכורת: כתובת התזכורת הייעודית אם הוזנה ותקינה,
// אחרת כתובת המייל הרגילה של הלקוח.
export function reminderTo(c) {
  const own = String((c && c.weekly_reminder_email) || '').trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(own)) return own;
  return String((c && c.email) || '').trim();
}

export function render(tpl, vars) {
  return String(tpl || '').split('\n').map((line) => {
    const keys = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k in vars);
    if (keys.length && keys.every((k) => !String(vars[k] ?? '').trim())) return null;
    return line.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k] ?? '') : all));
  }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const heDeadline = (d) => {
  const t = new Date(d);
  if (isNaN(t.getTime())) return '';
  return 'יום ' + t.toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long' }).replace(/^יום\s+/, '') +
    ', ' + t.toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE);

    const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';
    const isScheduledCall = !!CRON_SECRET && timingSafeEqual(req.headers.get('x-cron-secret') || '', CRON_SECRET);
    // קריאה מתוזמנת עם כותרת x-cron-secret שלא עברה: מחזירים סיבה ברורה
    // (בלי לחשוף ערכים), כדי שיהיה אפשר לדעת אם הסוד חסר בפונקציה או שונה.
    if (!isScheduledCall && req.headers.get('x-cron-secret')) {
      return json({ error: CRON_SECRET ? 'סוד התזמון לא תואם ל-CRON_SECRET של הפונקציה' : 'CRON_SECRET לא מוגדר בסודות הפונקציה' }, 401);
    }
    if (!isScheduledCall) {
      const caller = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
      const { data: { user }, error } = await caller.auth.getUser();
      if (error || !user) return json({ error: 'לא מזוהה' }, 401);
      const { data: prof } = await svc.from('profiles').select('role, active').eq('id', user.id).single();
      if (!prof || prof.role !== 'admin' || prof.active === false) return json({ error: 'אין הרשאה — נדרש מנהל' }, 403);
    }
    const body = await req.json().catch(() => ({}));
    const dry = body?.dry === true && !isScheduledCall;
    const testTo = !isScheduledCall ? String(body?.test_to || '').trim() : '';

    const { data: sRows } = await svc.from('settings').select('key,value').in('key', [
      'weekly_reminder_enabled', 'weekly_reminder_time', 'weekly_reminder_subject', 'weekly_reminder_body', 'weekly_reminder_sign'
    ]);
    const st = {}; (sRows || []).forEach((r) => st[r.key] = r.value);
    if (st.weekly_reminder_enabled !== '1' && !dry && !testTo) return json({ ok: true, skipped: 'disabled' });
    if (shabbatNow() && !dry && !testTo) return json({ ok: true, skipped: 'shabbat' });

    const defSlot = parseSlot(st.weekly_reminder_time) || parseSlot(DEFAULT_TIME);
    const subjectTpl = String(st.weekly_reminder_subject || '').trim() || DEFAULT_SUBJECT;
    const bodyTpl = String(st.weekly_reminder_body || '').trim() || DEFAULT_BODY;
    const sign = String(st.weekly_reminder_sign || '').trim() || DEFAULT_SIGN;

    // הגיליון הקרוב: הראשון שעוד לא נסגר/פורסם ותאריך הפרסום שלו היום או אחריו
    const todayIL = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
    const { data: iss } = await svc.from('issues').select('id,issue_number,publish_date,ads_deadline,status')
      .gte('publish_date', todayIL).not('status', 'in', '("closed","published")')
      .order('publish_date', { ascending: true }).limit(1);
    const next = iss?.[0] || null;
    const issueTxt = next?.issue_number ? 'גיליון ' + next.issue_number : 'הגיליון הקרוב';
    const deadlineTxt = next?.ads_deadline && Date.parse(next.ads_deadline) > Date.now() ? heDeadline(next.ads_deadline) : '';
    const build = (c) => {
      const vars = { name: String(c?.contact_person || c?.name || '').trim(), issue: issueTxt, deadline: deadlineTxt, sign };
      return { subject: render(subjectTpl, vars).replace(/\s+/g, ' '), text: render(bodyTpl, vars) };
    };
    const send = async (to, c, msg) => {
      const res = await fetch(SUPABASE_URL + '/functions/v1/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SERVICE_ROLE, apikey: SERVICE_ROLE },
        body: JSON.stringify({ to, subject: msg.subject, body: msg.text, customer_id: c?.id || undefined, reply_to: Deno.env.get('GMAIL_USER') || undefined })
      });
      const out = await res.json().catch(() => ({}));
      return out?.ok ? { ok: true } : { ok: false, error: out?.detail || out?.error || 'http ' + res.status };
    };

    // ----- מייל בדיקה למנהל: דוגמה אחת, רק לכתובת שהוזנה -----
    if (testTo) {
      if (!EMAIL_RE.test(testTo)) return json({ ok: false, error: 'כתובת בדיקה לא תקינה' }, 400);
      let c = { name: 'לקוח לדוגמה' };
      if (body?.customer_id) {
        const { data: one } = await svc.from('customers').select('id,name,contact_person').eq('id', Number(body.customer_id)).single();
        if (one) c = { name: one.name, contact_person: one.contact_person };
      }
      const msg = build(c);
      msg.subject = '[בדיקה] ' + msg.subject;
      const r = await send(testTo, null, msg);
      return json({ ...r, test: true, to: testTo, subject: msg.subject, text: msg.text });
    }

    // weekly_reminder_email נוספה במיגרציה נפרדת; אם עוד לא הורצה, ממשיכים בלי
    const COLS = 'id,name,contact_person,email,weekly_reminder_slot,weekly_reminder_last_at';
    let { data: custs, error: cErr } = await svc.from('customers')
      .select(COLS + ',weekly_reminder_email').eq('weekly_reminder', true).order('name');
    if (cErr && /weekly_reminder_email/.test(cErr.message || '')) {
      ({ data: custs, error: cErr } = await svc.from('customers')
        .select(COLS).eq('weekly_reminder', true).order('name'));
    }
    if (cErr) return json({ ok: false, error: cErr.message }, 500);

    const nowIL = israelNow();
    const now = Date.now();
    const slotOf = (c) => parseSlot(c.weekly_reminder_slot) || defSlot;
    const due = (custs || []).filter((c) => {
      const s = slotOf(c);
      if (!s || s.day !== nowIL.day || s.hour !== nowIL.hour) return false;
      const last = c.weekly_reminder_last_at ? Date.parse(c.weekly_reminder_last_at) : 0;
      return !(last && now - last < 20 * 3600 * 1000);
    });

    if (dry) {
      const dn = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
      const slotTxt = (s) => s ? dn[s.day] + ' ' + String(s.hour).padStart(2, '0') + ':00' : '';
      return json({
        ok: true, dry: true, enabled: st.weekly_reminder_enabled === '1',
        issue: issueTxt, deadline: deadlineTxt,
        sample: build((custs || [])[0] || { name: 'לקוח לדוגמה' }),
        subscribers: (custs || []).map((c) => ({ id: c.id, name: c.name, email: reminderTo(c) || null, slot: slotTxt(slotOf(c)), last_at: c.weekly_reminder_last_at })),
        due_now: due.map((c) => c.id)
      });
    }

    let sent = 0; const errors = [];
    for (const c of due) {
      const stamp = { weekly_reminder_last_at: new Date().toISOString() };
      const to = reminderTo(c);
      if (!EMAIL_RE.test(to)) {
        // אין מייל — לא נשלח; נרשם כדי לא לנסות שוב באותה שעה
        await svc.from('customers').update(stamp).eq('id', c.id);
        await svc.from('interactions').insert({ entity_type: 'customer', entity_id: c.id, content: '⚠️ תזכורת שבועית במייל לא נשלחה — ללקוח אין כתובת מייל תקינה' });
        errors.push({ id: c.id, error: 'no-email' }); continue;
      }
      const msg = build(c);
      const r = await send(to, c, msg);
      if (r.ok) {
        sent++;
        await svc.from('customers').update(stamp).eq('id', c.id);
        await svc.from('interactions').insert({ entity_type: 'customer', entity_id: c.id, content: `📧 נשלח מייל תזכורת שבועי (עדכון מודעות ל${issueTxt}) ל-${to}` });
      } else {
        errors.push({ id: c.id, error: r.error });
        await svc.from('interactions').insert({ entity_type: 'customer', entity_id: c.id, content: `⚠️ מייל התזכורת השבועי ל-${to} נכשל: ${String(r.error).slice(0, 150)}` });
      }
    }
    return json({ ok: true, due: due.length, sent, errors });
  } catch (e) {
    return json({ ok: false, error: String(e?.message || e) }, 500);
  }
});
