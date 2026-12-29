// ============================================================
// email-ingest — קליטת מיילים של לקוחות ולידים לשיחות במערכת
// ------------------------------------------------------------
// נקרא מסקריפט Google Apps Script שרץ בתיבת המייל של העיתון (ליד בני),
// כל 10 דקות (tools/apps-script/conversations-email.gs).
// אימות: כותרת x-ingest-token = הסוד EMAIL_INGEST_TOKEN (אותו ערך שמור
//        ב-Script Properties של הסקריפט). verify_jwt=false.
// קלט: { mailbox, messages: [{ id, rfc_id, thread_id, from, to, subject, date, text }] }
// נשמרים רק מיילים שהכתובת שלהם רשומה בכרטיס לקוח/ליד (conv_match_email);
// כל השאר נזרקים ולא נשמרים. מתג: settings.conv_email_enabled='1'.
// מייל נכנס חדש → מייל התראה לאיש המכירות של הכרטיס (כמו בוואטסאפ).
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function addrOf(s) {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(String(s || ''));
  const a = (m ? m[1] : String(s || '').split(',')[0]).trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a) ? a : '';
}
export function allAddrs(s) {
  return String(s || '').split(',').map(addrOf).filter(Boolean);
}
// רק התשובה החדשה, בלי ההיסטוריה המצוטטת שמתחתיה
export function stripQuoted(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const ln of lines) {
    const t = ln.trim();
    if (/^>/.test(t)) break;
    if (/^(On .+wrote:|בתאריך .+:|ב-.+ כתב.*:|-{2,}\s*Original Message|-{5,}\s*Forwarded message|From: .+@.+)$/i.test(t)) break;
    out.push(ln);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}
/* מייל שהועבר (Forward) מכתובת של העיתון: השולח האמיתי מופיע בגוף ("From:" / "מאת:") */
export function forwardedFrom(text) {
  const re = /^\s*(?:From|מאת)\s*:\s*(.*)$/gim;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const a = addrOf(m[1]);
    if (a) return a;
  }
  return '';
}
function sameSecret(a, b) {
  const ab = new TextEncoder().encode(String(a)), bb = new TextEncoder().encode(String(b));
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < Math.max(ab.length, bb.length, 1); i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

async function notifyEmailReply(svc, st, { ent, fromEmail, subject, text, msgId }) {
  if (String(st.whatsapp_reply_email ?? '1') === '0') return;
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: recent } = await svc.from('whatsapp_messages').select('id').eq('channel', 'email').eq('direction', 'in')
    .eq('from_email', fromEmail).neq('email_message_id', msgId).gte('created_at', since).limit(1);
  if (recent?.length) return;
  const { data: row } = await svc.from(ent.type === 'customer' ? 'customers' : 'leads').select('name').eq('id', ent.id).maybeSingle();
  const name = row?.name || fromEmail;
  let profileIds = [];
  if (ent.agent_id) {
    const { data: ag } = await svc.from('agents').select('profile_id').eq('id', ent.agent_id).maybeSingle();
    if (ag?.profile_id) profileIds = [ag.profile_id];
  }
  if (!profileIds.length) {
    const { data: admins } = await svc.from('profiles').select('id').eq('role', 'admin').eq('active', true).limit(10);
    profileIds = (admins || []).map((a) => a.id);
  }
  const emails = [];
  for (const pid of profileIds) {
    const { data } = await svc.auth.admin.getUserById(pid);
    const e = String(data?.user?.email || '').trim().toLowerCase();
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !emails.includes(e) && e !== String(st.conv_email_mailbox || '').toLowerCase()) emails.push(e);
  }
  const base = String(st.app_base_url || '').replace(/\/+$/, '');
  const link = /^https:\/\//.test(base) ? `${base}/#wa=${ent.type}:${ent.id}` : '';
  const preview = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  for (const to of emails) {
    await fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, apikey: key },
      body: JSON.stringify({
        to,
        subject: `✉️ ${String(name).slice(0, 80)} ענה במייל`,
        body: `${name} כתב במייל${subject ? ' (נושא: ' + String(subject).slice(0, 120) + ')' : ''}:\n\n"${preview}"\n\n` +
          (link ? `לפתיחת השיחה: ${link}\n\n` : '') + '— @@PAPER_NAME@@'
      })
    }).catch((e) => console.error('email-ingest mail', e));
  }
}

if (typeof Deno !== 'undefined' && Deno.serve) Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  const secret = Deno.env.get('EMAIL_INGEST_TOKEN') || '';
  if (!secret || !sameSecret(req.headers.get('x-ingest-token') || '', secret)) return json({ ok: false, error: 'unauthorized' }, 401);
  try {
    const svc = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
    const { data: setRows } = await svc.from('settings').select('key,value').in('key', ['conv_email_enabled', 'conv_email_mailbox', 'app_base_url', 'whatsapp_reply_email']);
    const st = Object.fromEntries((setRows || []).map((r) => [r.key, r.value]));
    if (String(st.conv_email_enabled || '0') !== '1') return json({ ok: true, skipped: 'disabled' });
    const body = await req.json().catch(() => ({}));
    const mailbox = addrOf(body?.mailbox);
    if (mailbox && mailbox !== String(st.conv_email_mailbox || '').toLowerCase()) {
      await svc.from('settings').upsert({ key: 'conv_email_mailbox', value: mailbox });
      st.conv_email_mailbox = mailbox;
    }
    const msgs = Array.isArray(body?.messages) ? body.messages.slice(0, 200) : [];
    // כתובות של העיתון עצמו (התיבה, הצוות, כתובת ההתראות) — לא משייכים לפיהן ללקוח.
    // לקוח שבטעות נרשמה אצלו כתובת של העיתון "תפס" כל מייל פנימי (29.12.2026: "קמח עץ השדה").
    const own = new Set([mailbox, String(st.conv_email_mailbox || '').toLowerCase(), String(st.whatsapp_reply_email || '').toLowerCase()].filter(Boolean));
    try {
      const { data: us } = await svc.auth.admin.listUsers({ page: 1, perPage: 200 });
      (us?.users || []).forEach((u) => { const e = String(u.email || '').toLowerCase(); if (e) own.add(e); });
    } catch (_) { /* בלי רשימת צוות — רק התיבה */ }
    let stored = 0, skipped = 0;
    for (const m of msgs) {
      const id = String(m?.id || '').slice(0, 200);
      if (!id) { skipped++; continue; }
      let from = addrOf(m.from);
      const tos = allAddrs(m.to);
      // מייל שהועבר מכתובת פנימית — משייכים לפי השולח המקורי שבגוף המייל
      let forwarded = false;
      if (from && from !== mailbox && own.has(from)) {
        const orig = forwardedFrom(m.text);
        if (!orig || own.has(orig)) { skipped++; continue; }
        from = orig; forwarded = true;
      }
      const out = !forwarded && !!mailbox && from === mailbox;
      // נכנס: לפי השולח. יוצא (תשובה שנכתבה ישר ב-Gmail): לפי הנמען הראשון שמוכר
      let match = null, other = '';
      for (const a of (out ? tos : [from])) {
        if (!a || a === mailbox || own.has(a)) continue;
        const { data } = await svc.rpc('conv_match_email', { p_email: a });
        const c = (data || []).find((x) => x.entity === 'customer') || (data || [])[0];
        if (c) { match = c; other = a; break; }
      }
      if (!match) { skipped++; continue; }
      const ent = { type: match.entity, id: match.id, agent_id: match.agent_id };
      const text = forwarded ? String(m.text || '').replace(/\r/g, '').trim().slice(0, 4000) : stripQuoted(m.text);
      const sentAt = m.date && !isNaN(Date.parse(m.date)) ? new Date(m.date).toISOString() : new Date().toISOString();
      // קבצים מצורפים (מסקריפט Apps Script בגרסה החדשה): [{name, mime, b64}] — נשמרים ב-ad-files/conv/email/
      const atts = [];
      for (const [i, a] of (Array.isArray(m.attachments) ? m.attachments.slice(0, 6) : []).entries()) {
        try {
          const name = String(a?.name || ('קובץ-' + (i + 1))).slice(0, 120);
          // קובץ שהסקריפט לא שלח בגלל הגודל — נרשם בשיחה כ"גדול מדי"
          if (a?.too_big || !a?.b64) { if (a?.too_big) atts.push({ path: null, name, mime: String(a.mime || ''), size: Number(a.size) || null, too_big: true, src: 'email' }); continue; }
          const bin = Uint8Array.from(atob(String(a.b64)), (c) => c.charCodeAt(0));
          if (bin.length > 15 * 1024 * 1024) { atts.push({ path: null, name, mime: String(a.mime || ''), size: bin.length, too_big: true, src: 'email' }); continue; }
          const safe = name.replace(/[^A-Za-z0-9_.-]/g, '_').slice(-60) || ('file' + i);
          const path = `conv/email/${id.replace(/[^A-Za-z0-9_.-]/g, '_')}/${i}-${safe}`;
          const { error: upErr } = await svc.storage.from('ad-files').upload(path, bin, { contentType: String(a.mime || 'application/octet-stream'), upsert: true });
          if (!upErr) atts.push({ path, name, mime: String(a.mime || '') });
        } catch (e) { console.error('email-ingest attachment', e); }
      }
      const { error } = await svc.from('whatsapp_messages').insert({
        attachment_url: atts.length ? JSON.stringify(atts) : null,
        channel: 'email',
        customer_id: ent.type === 'customer' ? ent.id : null,
        lead_id: ent.type === 'lead' ? ent.id : null,
        direction: out ? 'out' : 'in',
        sender_type: out ? 'agent' : 'customer',
        agent_id: ent.agent_id ?? null,
        content: text || '(מייל בלי טקסט)',
        subject: String(m.subject || '').slice(0, 300),
        from_email: out ? mailbox : other,
        to_email: out ? other : mailbox,
        kind: 'email',
        status: out ? 'sent' : 'received',
        sent_at: sentAt,
        email_message_id: id,
        email_rfc_id: String(m.rfc_id || '').slice(0, 300) || null,
        email_thread_id: String(m.thread_id || '').slice(0, 200) || null
      });
      if (error) { skipped++; continue; } // 23505 = כבר נקלט
      stored++;
      if (!out) {
        try { await notifyEmailReply(svc, st, { ent, fromEmail: other, subject: m.subject, text, msgId: id }); } catch (e) { console.error('email-ingest notify', e); }
      }
    }
    return json({ ok: true, stored, skipped });
  } catch (e) {
    return json({ ok: false, error: String(e?.message || e) }, 500);
  }
});
