// alerts-engine — מנוע ההתראות הגנרי (שלב 2)
// ------------------------------------------------------------
// זרימה: alert_events (לא-מעובדים) → כללים פעילים → condition →
//        dedup+throttle → alerts + alert_deliveries → משלוח לערוצים.
// יצרני אירועים: סורקים יומיים (alerts_scan_all) + RPC גנרי
//                alerts_publish_event שכל מודול במערכת יכול לקרוא.
// פעולות (body.action): 'run' (ברירת מחדל: scan+process+deliver),
//                       'scan' | 'process' | 'deliver'.
// עקרונות-על: המנוע מודיע בלבד — לעולם לא מבצע פעולה כספית.
//             מתג ראשי (settings.alerts_enabled='1') כבוי → לא קורה כלום.
// הרשאות: מנהל פעיל (JWT) — או קריאה מתוזמנת עם מפתח ה-anon
//         (Scheduled Function / pg_cron+pg_net; אין בה חשיפת נתונים).
// ערוצים: inapp פעיל; email פעיל דרך send-email (Gmail) — דורש מתג
//         alerts_email_enabled + נמען settings.alerts_email_to;
//         whatsapp פעיל דרך WhatsApp Cloud API של Meta — דורש מתג
//         alerts_whatsapp_enabled + נמען settings.alerts_whatsapp_to
//         + הסודות WHATSAPP_TOKEN ו-WHATSAPP_PHONE_NUMBER_ID.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      'Content-Type': 'application/json'
    }
  });
}
const BATCH = 200; // תקרת עיבוד לריצה אחת — נגד הצפה
// השוואת סודות חסינת-תזמון — אורך שונה לא מקצר את הלולאה
function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a)), bb = enc.encode(String(b));
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length, 1);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}
/* ---------- עזרי מנוע ---------- */ // הצבת {placeholder} מתוך ה-payload בתבנית ההודעה של הכלל
function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k)=>vars[k] === undefined || vars[k] === null ? '' : String(vars[k]));
}
function moneyIL(v) {
  const n = Number(v);
  return Number.isFinite(n) ? '₪' + n.toLocaleString('he-IL', {
    maximumFractionDigits: 2
  }) : String(v ?? '');
}
// בדיקת condition של כלל מול payload של אירוע.
// קונבנציות גנריות: {"threshold": N}    → payload.balance (או payload.amount) >= N.
//                   {"hours_before": N} → payload.hours_left <= N.
// condition ריק → הכלל תמיד תואם. פיצ'רים עתידיים מוסיפים מפתחות משלהם כאן.
function conditionMatches(condition, payload) {
  const cond = condition || {};
  if (cond.threshold !== undefined) {
    const v = Number(payload?.balance ?? payload?.amount);
    if (!Number.isFinite(v) || v < Number(cond.threshold)) return false;
  }
  if (cond.hours_before !== undefined) {
    const h = Number(payload?.hours_left);
    if (!Number.isFinite(h) || h > Number(cond.hours_before)) return false;
  }
  return true;
}
// מפתח מניעת-כפילויות: debt_over:<customer_id>:<threshold> לאירוע החוב;
// ברירת מחדל גנרית לכל אירוע עתידי.
function dedupKeyFor(eventType, rule, payload) {
  if (eventType === 'debt_over_threshold') {
    return `debt_over:${payload?.customer_id}:${rule?.condition?.threshold ?? ''}`;
  }
  if (eventType === 'issue_deadline') {
    return `issue_deadline:${payload?.issue_id}`;
  }
  return `${eventType}:${rule.id}:${payload?.customer_id ?? payload?.issue_id ?? payload?.id ?? ''}`;
}
function buildAlertText(eventType, rule, payload) {
  const vars = {
    ...payload,
    balance: moneyIL(payload?.balance),
    threshold: moneyIL(rule?.condition?.threshold)
  };
  if (eventType === 'debt_over_threshold') {
    return {
      title: `חוב מעל הסף — ${payload?.customer_name || 'לקוח'}`,
      body: rule.template ? fillTemplate(rule.template, vars) : `ללקוח ${payload?.customer_name || ''} חוב פתוח של ${vars.balance} (מעל הסף ${vars.threshold})`,
      severity: 'warning'
    };
  }
  if (eventType === 'issue_deadline') {
    return {
      title: `דדליין מודעות מתקרב — גיליון ${payload?.issue_number ?? ''}`,
      body: rule.template ? fillTemplate(rule.template, vars) : `דדליין המודעות לגיליון ${payload?.issue_number ?? ''} בעוד ${payload?.hours_left ?? '?'} שעות`,
      severity: 'warning'
    };
  }
  if (eventType === 'payment_failed') {
    return {
      title: `תשלום נכשל — ${payload?.customer_name || 'לקוח'}`,
      body: rule.template ? fillTemplate(rule.template, { ...vars, amount: moneyIL(payload?.amount) }) : `תשלום של ${payload?.customer_name || ''} נכשל (${moneyIL(payload?.amount)})`,
      severity: 'critical'
    };
  }
  if (eventType === 'check_bounced') {
    return {
      title: `צ'ק חזר — ${payload?.customer_name || 'לקוח'}`,
      body: rule.template ? fillTemplate(rule.template, { ...vars, amount: moneyIL(payload?.amount) }) : `צ'ק של ${payload?.customer_name || ''} חזר (${moneyIL(payload?.amount)})`,
      severity: 'critical'
    };
  }
  return {
    title: rule.template ? fillTemplate(rule.template, vars) : eventType,
    body: rule.template ? fillTemplate(rule.template, vars) : JSON.stringify(payload),
    severity: 'info'
  };
}
/* ---------- שלבי המנוע ---------- */ // שלב א: סריקה — כל הסורקים (SQL, security definer).
// נפילה חזרה ל-alerts_scan_debts אם מיגרציית שלב 2 עוד לא הורצה במופע.
async function stepScan(svc) {
  let { data, error } = await svc.rpc('alerts_scan_all');
  if (error) ({ data, error } = await svc.rpc('alerts_scan_debts'));
  if (error) throw new Error('scan: ' + error.message);
  return {
    events_created: data ?? 0
  };
}
// שלב ב: עיבוד — אירועים לא-מעובדים → התראות + רשומות משלוח
async function stepProcess(svc) {
  const { data: events, error: eErr } = await svc.from('alert_events').select('*').is('processed_at', null).order('created_at', {
    ascending: true
  }).limit(BATCH);
  if (eErr) throw new Error('process/events: ' + eErr.message);
  if (!events?.length) return {
    events_processed: 0,
    alerts_created: 0,
    suppressed: 0
  };
  const types = [
    ...new Set(events.map((e)=>e.event_type))
  ];
  const { data: rules, error: rErr } = await svc.from('alert_rules').select('*').eq('enabled', true).in('event_type', types);
  if (rErr) throw new Error('process/rules: ' + rErr.message);
  let created = 0, suppressed = 0;
  for (const ev of events){
    const matching = (rules || []).filter((r)=>r.event_type === ev.event_type);
    for (const rule of matching){
      if (!conditionMatches(rule.condition, ev.payload)) continue;
      const dedupKey = dedupKeyFor(ev.event_type, rule, ev.payload);
      const throttleH = Number(rule.throttle_hours) > 0 ? Number(rule.throttle_hours) : 24;
      const since = new Date(Date.now() - throttleH * 3600 * 1000).toISOString();
      // בלימה: קיימת התראה פתוחה עם אותו מפתח, או התראה כלשהי בתוך חלון ה-throttle
      const { data: existing, error: dErr } = await svc.from('alerts').select('id,status,created_at').eq('dedup_key', dedupKey).or(`status.eq.new,created_at.gte.${since}`).limit(1);
      if (dErr) throw new Error('process/dedup: ' + dErr.message);
      if (existing?.length) {
        suppressed++;
        continue;
      }
      const txt = buildAlertText(ev.event_type, rule, ev.payload);
      const { data: alertRow, error: aErr } = await svc.from('alerts').insert({
        rule_id: rule.id,
        event_id: ev.id,
        title: txt.title,
        body: txt.body,
        severity: txt.severity,
        dedup_key: dedupKey,
        status: 'new'
      }).select('id').single();
      if (aErr) {
        // 23505 = הפרת האינדקס הייחודי החלקי (מרוץ) — נחשב כבלימה, לא ככשל
        if (String(aErr.code) === '23505') {
          suppressed++;
          continue;
        }
        throw new Error('process/insert: ' + aErr.message);
      }
      const channels = (rule.channels?.length ? rule.channels : [
        'inapp'
      ]).filter((c)=>[
          'inapp',
          'email',
          'whatsapp'
        ].includes(c));
      const rows = channels.map((c)=>({
          alert_id: alertRow.id,
          channel: c,
          status: 'queued'
        }));
      if (rows.length) {
        const { error: dvErr } = await svc.from('alert_deliveries').insert(rows);
        if (dvErr) throw new Error('process/deliveries: ' + dvErr.message);
      }
      created++;
    }
    const { error: mErr } = await svc.from('alert_events').update({
      processed_at: new Date().toISOString()
    }).eq('id', ev.id);
    if (mErr) throw new Error('process/mark: ' + mErr.message);
  }
  return {
    events_processed: events.length,
    alerts_created: created,
    suppressed
  };
}
/* ----- ערוצי המשלוח ----- */ // inapp: ההתראה כבר קיימת בטבלת alerts (זה הערוץ) — רק מסמנים שנשלח
async function sendInapp() {
  return {
    ok: true
  };
}
// email: שולח דרך פונקציית send-email הקיימת (Gmail SMTP).
// נמען: settings.alerts_email_to (ריק → לא שולחים). קריאה פנימית עם
// מפתח ה-service_role — send-email מזהה אותה ומדלגת על אימות משתמש.
async function sendEmailAlert(settings, alert) {
  const to = String(settings.alerts_email_to || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
    return {
      ok: false,
      error: 'no recipient (settings.alerts_email_to)'
    };
  }
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const res = await fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/send-email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
      apikey: key
    },
    body: JSON.stringify({
      to,
      subject: '📣 ' + (alert?.title || 'התראת מערכת'),
      body: (alert?.body || alert?.title || '') + '\n\n— מנוע ההתראות, @@PAPER_NAME@@'
    })
  });
  const out = await res.json().catch(()=>({}));
  return out?.ok ? {
    ok: true
  } : {
    ok: false,
    error: out?.detail || out?.error || 'http ' + res.status
  };
}
// whatsapp: WhatsApp Cloud API של Meta. הודעה יזומה חייבת תבנית מאושרת ב-Meta,
// ולכן נשלחת הודעת תבנית עם משתנה גוף אחד ({{1}}) שמכיל את ההתראה.
// סודות לכל מופע (Supabase → Edge Functions → Secrets), לא בקוד:
//   WHATSAPP_TOKEN            — טוקן קבוע של משתמש מערכת ב-Meta
//   WHATSAPP_PHONE_NUMBER_ID  — מזהה המספר השולח
// אופציונלי: WHATSAPP_TEMPLATE (ברירת מחדל mekomon_alert),
//            WHATSAPP_TEMPLATE_LANG (he), WHATSAPP_API_VERSION (v23.0).
// נמען: settings.alerts_whatsapp_to (ריק → לא שולחים).
// אין קשר ל-call-dial (Voicenter) — לא נוגעים בה.
function normalizeWaPhone(raw) {
  let p = String(raw || '').replace(/[^\d+]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  else if (p.startsWith('00')) p = p.slice(2);
  else if (p.startsWith('0')) p = '972' + p.slice(1); // 05X → 9725X
  return /^\d{10,15}$/.test(p) ? p : '';
}
// Meta לא מקבלים בפרמטר של תבנית שורות חדשות, טאבים או יותר מ-4 רווחים רצופים
function waParam(s) {
  return String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1000);
}
async function sendWhatsappAlert(settings, alert) {
  const token = Deno.env.get('WHATSAPP_TOKEN') || '';
  const phoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') || '';
  if (!token || !phoneId) {
    return {
      ok: false,
      error: 'channel not configured (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)'
    };
  }
  const to = normalizeWaPhone(settings.alerts_whatsapp_to);
  if (!to) {
    return {
      ok: false,
      error: 'no recipient (settings.alerts_whatsapp_to)'
    };
  }
  const tpl = Deno.env.get('WHATSAPP_TEMPLATE') || 'mekomon_alert';
  const lang = Deno.env.get('WHATSAPP_TEMPLATE_LANG') || 'he';
  const ver = Deno.env.get('WHATSAPP_API_VERSION') || 'v23.0';
  const parts = [
    alert?.title,
    alert?.body
  ].filter(Boolean).filter((v, i, a)=>a.indexOf(v) === i);
  const text = waParam(parts.join(' — ')) || 'התראת מערכת';
  const res = await fetch(`https://graph.facebook.com/${ver}/${encodeURIComponent(phoneId)}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: tpl,
        language: {
          code: lang
        },
        components: [
          {
            type: 'body',
            parameters: [
              {
                type: 'text',
                text
              }
            ]
          }
        ]
      }
    })
  });
  const out = await res.json().catch(()=>({}));
  const msgId = out?.messages?.[0]?.id;
  if (res.ok && msgId) return {
    ok: true,
    provider_msg_id: msgId
  };
  return {
    ok: false,
    error: out?.error?.message ? 'meta: ' + out.error.message : 'http ' + res.status
  };
}
// שלב ג: משלוח — עובר על רשומות queued ומסמן sent/failed
async function stepDeliver(svc, settings) {
  const { data: queued, error: qErr } = await svc.from('alert_deliveries').select('*, alerts(title, body)').eq('status', 'queued').order('created_at', {
    ascending: true
  }).limit(BATCH);
  if (qErr) throw new Error('deliver/queued: ' + qErr.message);
  if (!queued?.length) return {
    delivered: 0,
    failed: 0
  };
  let sent = 0, failed = 0;
  for (const d of queued){
    let res;
    if (d.channel === 'inapp') {
      res = await sendInapp();
    } else if (d.channel === 'email') {
      res = settings.alerts_email_enabled === '1' ? await sendEmailAlert(settings, d.alerts) : {
        ok: false,
        error: 'channel disabled'
      };
    } else if (d.channel === 'whatsapp') {
      res = settings.alerts_whatsapp_enabled === '1' ? await sendWhatsappAlert(settings, d.alerts) : {
        ok: false,
        error: 'channel disabled'
      };
    } else {
      res = {
        ok: false,
        error: 'unknown channel'
      };
    }
    const patch = res.ok ? {
      status: 'sent',
      sent_at: new Date().toISOString(),
      error: null,
      ...res.provider_msg_id ? {
        provider_msg_id: res.provider_msg_id
      } : {}
    } : {
      status: 'failed',
      error: res.error || 'send failed'
    };
    const { error: uErr } = await svc.from('alert_deliveries').update(patch).eq('id', d.id);
    if (uErr) throw new Error('deliver/update: ' + uErr.message);
    res.ok ? sent++ : failed++;
  }
  return {
    delivered: sent,
    failed
  };
}
/* ---------- HTTP ---------- */ Deno.serve(async (req)=>{
  if (req.method === 'OPTIONS') return new Response('ok', {
    headers: cors
  });
  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE);
    // ----- אימות הקורא -----
    // מסלול 1: קריאה מתוזמנת (Scheduled Function / pg_cron) — מזוהה בסוד ייעודי
    //          בכותרת x-cron-secret (secret בשם CRON_SECRET). מפתח ה-anon לבדו
    //          אינו אישור: הוא ציבורי ומוטמע בכל דפדפן, וכל גולש יכול להריץ
    //          את המנוע איתו בלולאה. הקורא המתוזמן ממשיך לשלוח Authorization
    //          עם ה-anon (בשביל שער ה-JWT של הפלטפורמה) ומוסיף את הכותרת.
    // מסלול 2: משתמש מחובר — חייב להיות מנהל פעיל (כמו admin-users).
    const authHeader = req.headers.get('Authorization') || '';
    const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';
    const givenSecret = req.headers.get('x-cron-secret') || '';
    const isScheduledCall = !!CRON_SECRET && timingSafeEqual(givenSecret, CRON_SECRET);
    if (!isScheduledCall) {
      const caller = createClient(SUPABASE_URL, ANON, {
        global: {
          headers: {
            Authorization: authHeader
          }
        }
      });
      const { data: { user }, error: uErr } = await caller.auth.getUser();
      if (uErr || !user) return json({
        error: 'לא מזוהה'
      }, 401);
      const { data: prof } = await svc.from('profiles').select('role, active').eq('id', user.id).single();
      if (!prof || prof.role !== 'admin' || prof.active === false) {
        return json({
          error: 'אין הרשאה — נדרש מנהל'
        }, 403);
      }
    }
    // ----- מתג ראשי -----
    const { data: sRows } = await svc.from('settings').select('key,value').in('key', [
      'alerts_enabled',
      'alerts_email_enabled',
      'alerts_whatsapp_enabled',
      'alerts_email_to',
      'alerts_whatsapp_to'
    ]);
    const settings = {};
    (sRows || []).forEach((r)=>settings[r.key] = r.value);
    if (settings.alerts_enabled !== '1') {
      return json({
        ok: true,
        skipped: 'alerts_disabled'
      });
    }
    let action = 'run';
    try {
      action = (await req.json())?.action || 'run';
    } catch (_) {}
    const out = {
      ok: true,
      action
    };
    if (action === 'scan' || action === 'run') Object.assign(out, await stepScan(svc));
    if (action === 'process' || action === 'run') Object.assign(out, await stepProcess(svc));
    if (action === 'deliver' || action === 'run') Object.assign(out, await stepDeliver(svc, settings));
    if (![
      'run',
      'scan',
      'process',
      'deliver'
    ].includes(action)) {
      return json({
        error: 'פעולה לא מוכרת'
      }, 400);
    }
    return json(out);
  } catch (e) {
    return json({
      error: e && e.message ? e.message : String(e)
    }, 500);
  }
});
