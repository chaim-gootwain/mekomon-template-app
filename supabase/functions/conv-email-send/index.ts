// ============================================================
// conv-email-send — מייל ללקוח/ליד מתוך מסך השיחות
// ------------------------------------------------------------
// קלט: { customer_id | lead_id, subject, text, new_topic? }
// הרשאות: מנהל או איש מכירות פעיל; איש מכירות — רק ללקוחות/לידים שלו.
// מתג: settings.conv_email_enabled='1'.
// דרך השליחה:
//   1. עדיף — מתיבת המייל המשותפת של אנשי המכירות עצמה, דרך סקריפט Google
//      בחשבון הזה (Apps Script כאפליקציית אינטרנט). סודות: EMAIL_SEND_URL + EMAIL_INGEST_TOKEN.
//      תשובה = reply למייל האחרון של הלקוח באותו שרשור Gmail, כך שאצל הלקוח
//      הכל בשרשור אחד ומאותה כתובת.
//   2. גיבוי — send-email (חשבון המייל של המערכת) עם In-Reply-To/References
//      ו"השב אל" לתיבה המשותפת: אותו שרשור אצל הלקוח, אבל כתובת שולח אחרת.
// כל מייל נרשם בשיחה (whatsapp_messages, channel='email').
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

export function replySubject(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  return /^(re|השב|תשובה)\s*:/i.test(t) ? t : 'Re: ' + t;
}

if (typeof Deno !== 'undefined' && Deno.serve) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const svc = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await svc.auth.getUser(jwt);
    const user = u?.user;
    if (!user) return json({ ok: false, error: 'לא מזוהה' }, 401);
    const { data: prof } = await svc.from('profiles').select('role,active').eq('id', user.id).single();
    if (!prof || prof.active === false || !['admin', 'sales'].includes(prof.role)) return json({ ok: false, error: 'אין הרשאה' }, 403);
    const isAdmin = prof.role === 'admin';
    const { data: agentRows } = await svc.from('agents').select('id,name').eq('profile_id', user.id).limit(1);
    const agent = agentRows?.[0] || null;

    const { data: setRows } = await svc.from('settings').select('key,value').in('key', ['conv_email_enabled', 'conv_email_mailbox']);
    const st = Object.fromEntries((setRows || []).map((r) => [r.key, r.value]));
    if (String(st.conv_email_enabled || '0') !== '1') return json({ ok: false, error: 'מיילים מהשיחות כבויים' }, 400);

    const body = await req.json().catch(() => ({}));
    const customerId = Number(body?.customer_id) || 0;
    const leadId = Number(body?.lead_id) || 0;
    if (!!customerId === !!leadId) return json({ ok: false, error: 'צריך לקוח או ליד אחד' }, 400);
    const text = String(body?.text || '').trim().slice(0, 8000);
    if (!text) return json({ ok: false, error: 'המייל ריק' }, 400);

    const { data: ent } = customerId
      ? await svc.from('customers').select('id,name,email,agent_id').eq('id', customerId).maybeSingle()
      : await svc.from('leads').select('id,name,email,agent_id').eq('id', leadId).maybeSingle();
    if (!ent) return json({ ok: false, error: 'הכרטיס לא נמצא' }, 404);
    if (!isAdmin && (!agent || ent.agent_id !== agent.id)) return json({ ok: false, error: 'אפשר לשלוח רק ללקוחות ולידים שלך' }, 403);
    const to = String(ent.email || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({ ok: false, error: 'אין כתובת מייל תקינה בכרטיס' }, 400);

    // המשך השרשור: המייל האחרון בשיחה (עדיף של הלקוח)
    const col = customerId ? 'customer_id' : 'lead_id';
    const { data: last } = await svc.from('whatsapp_messages').select('direction,subject,email_rfc_id,email_thread_id,email_message_id')
      .eq('channel', 'email').eq(col, ent.id).order('sent_at', { ascending: false }).limit(10);
    const lastIn = (last || []).find((m) => m.direction === 'in' && m.email_message_id) || null;
    const lastAny = (last || [])[0] || null;
    const newTopic = !!body?.new_topic || !lastAny;
    const subject = newTopic ? String(body?.subject || '').trim().slice(0, 200) || 'הודעה מ@@PAPER_NAME@@'
      : replySubject(lastAny.subject) || String(body?.subject || '').trim() || 'הודעה מ@@PAPER_NAME@@';

    let via = '', sentId = null, threadId = null, err = '';
    const scriptUrl = Deno.env.get('EMAIL_SEND_URL') || '';
    const token = Deno.env.get('EMAIL_INGEST_TOKEN') || '';
    if (/^https:\/\/script\.google\.com\//.test(scriptUrl) && token) {
      try {
        const r = await fetch(scriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'follow',
          body: JSON.stringify({ token, to, subject, text, reply_to_message_id: newTopic ? '' : (lastIn?.email_message_id || '') })
        });
        const out = await r.json().catch(() => ({}));
        if (out?.ok) { via = 'mailbox'; sentId = out.message_id || null; threadId = out.thread_id || null; }
        else err = 'script: ' + (out?.error || 'http ' + r.status);
      } catch (e) { err = 'script: ' + String(e?.message || e); }
    }
    if (!via) {
      const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
      const r = await fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, apikey: key },
        body: JSON.stringify({ to, subject, body: text, reply_to: st.conv_email_mailbox || '', in_reply_to: newTopic ? '' : (lastIn?.email_rfc_id || lastAny?.email_rfc_id || '') })
      });
      const out = await r.json().catch(() => ({}));
      if (out?.ok) via = 'system';
      else err = (err ? err + ' · ' : '') + (out?.detail || out?.error || 'http ' + r.status);
    }

    await svc.from('whatsapp_messages').insert({
      channel: 'email',
      customer_id: customerId || null,
      lead_id: leadId || null,
      direction: 'out',
      sender_type: isAdmin ? 'manager' : 'agent',
      agent_id: agent?.id ?? null,
      content: text,
      subject,
      from_email: via === 'mailbox' ? (st.conv_email_mailbox || null) : null,
      to_email: to,
      kind: 'email',
      status: via ? 'sent' : 'failed',
      error: via ? null : err,
      email_message_id: sentId,
      email_thread_id: threadId || lastAny?.email_thread_id || null,
      created_by: user.id
    });
    if (!via) return json({ ok: false, error: err || 'השליחה נכשלה' }, 502);
    return json({ ok: true, via, subject });
  } catch (e) {
    return json({ ok: false, error: String(e?.message || e) }, 500);
  }
});
