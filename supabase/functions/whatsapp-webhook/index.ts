// ============================================================
// whatsapp-webhook — קבלת הודעות וסטטוסים מ-WhatsApp Cloud API של Meta
// ------------------------------------------------------------
// GET  — אימות ה-webhook מול Meta (hub.verify_token = WHATSAPP_VERIFY_TOKEN).
// POST — הודעות נכנסות ועדכוני סטטוס. כל בקשה נבדקת בחתימת
//        X-Hub-Signature-256 עם WHATSAPP_APP_SECRET; בלי חתימה תקינה — נדחית.
// הודעה נכנסת: נשמרת ב-whatsapp_messages ומשויכת ללקוח/ליד לפי המספר.
//   "הסרה" (כפתור או מילה) → wa_opt_out_at בכרטיס, ולא נשלחות אליו הצעות.
//   "כן, אשמח" / "כן, נמשיך כאן" → הסכמה בכרטיס (אם עוד לא סומנה).
// סטטוס (sent/delivered/read/failed) → מעדכן את ההודעה היוצאת, רק קדימה (לא נקרא → נשלח).
// verify_jwt=false (Meta לא שולחים JWT) — האימות הוא החתימה.
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export function isOptOut(text) {
  const t = String(text || '').trim();
  return /^(הסר|הסרה|הסירו|הסרה מרשימת התפוצה|stop|unsubscribe)[.!\s]*$/i.test(t) || t === 'הסרה מרשימת התפוצה';
}
export function isOptIn(text) {
  const t = String(text || '').trim();
  return t === 'כן, אשמח' || t === 'כן, נמשיך כאן';
}
export function inboundText(m) {
  if (!m) return '';
  if (m.type === 'text') return m.text?.body || '';
  if (m.type === 'button') return m.button?.text || m.button?.payload || '';
  if (m.type === 'interactive') return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
  if (m.type === 'image') return '[תמונה]' + (m.image?.caption ? ' ' + m.image.caption : '');
  if (m.type === 'document') return '[מסמך]' + (m.document?.filename ? ' ' + m.document.filename : '');
  if (m.type === 'audio') return '[הודעה קולית]';
  if (m.type === 'video') return '[סרטון]';
  return '[' + (m.type || 'הודעה') + ']';
}
// סדר מצבי מסירה: עדכון שמגיע באיחור לא יחזיר הודעה אחורה (למשל "נשלח" אחרי "נקרא")
export const STATUS_RANK = { failed: -1, sent: 1, delivered: 2, read: 3 };
export function statusesBelow(status) {
  const r = STATUS_RANK[status];
  if (r === undefined) return null;
  if (status === 'failed') return ['sent', 'delivered'];
  return Object.keys(STATUS_RANK).filter((k) => k !== 'failed' && STATUS_RANK[k] < r);
}
async function hmacHex(secret, raw) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, raw);
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function signatureOk(secret, raw, header) {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const want = await hmacHex(secret, raw);
  const got = header.slice(7);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

if (typeof Deno !== 'undefined' && Deno.serve) Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const vt = Deno.env.get('WHATSAPP_VERIFY_TOKEN') || '';
    if (vt && url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === vt) {
      return new Response(url.searchParams.get('hub.challenge') || '', { status: 200 });
    }
    return new Response('forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await signatureOk(Deno.env.get('WHATSAPP_APP_SECRET') || '', raw, req.headers.get('x-hub-signature-256') || ''))) {
    return new Response('bad signature', { status: 401 });
  }
  let body;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch (_) { return new Response('ok'); }
  const svc = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
  const myPhoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') || '';

  try {
    for (const entry of body?.entry || []) {
      for (const ch of entry?.changes || []) {
        const v = ch?.value || {};
        if (myPhoneId && v?.metadata?.phone_number_id && v.metadata.phone_number_id !== myPhoneId) continue;

        // סטטוסים של הודעות יוצאות
        for (const st of v.statuses || []) {
          if (!st?.id || !st?.status) continue;
          const below = statusesBelow(st.status);
          if (!below || !below.length) continue;
          const patch = { status: st.status };
          if (st.status === 'failed') patch.error = 'meta: ' + (st.errors?.[0]?.title || st.errors?.[0]?.message || 'failed');
          await svc.from('whatsapp_messages').update(patch).eq('whatsapp_message_id', st.id).eq('direction', 'out').in('status', below);
        }

        // הודעות נכנסות
        for (const m of v.messages || []) {
          const from = String(m?.from || '').replace(/\D/g, '');
          if (!from || !m?.id) continue;
          const text = inboundText(m);
          const { data: matches } = await svc.rpc('wa_match_phone', { p_phone: from });
          const cust = (matches || []).find((x) => x.entity === 'customer');
          const lead = (matches || []).find((x) => x.entity === 'lead');
          const sentAt = m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString();
          const { error: insErr } = await svc.from('whatsapp_messages').insert({
            customer_id: cust?.id ?? null,
            lead_id: cust ? null : (lead?.id ?? null),
            direction: 'in',
            sender_type: 'customer',
            agent_id: (cust || lead)?.agent_id ?? null,
            content: text,
            from_phone: from,
            kind: 'in',
            status: 'received',
            sent_at: sentAt,
            whatsapp_message_id: m.id
          });
          if (insErr && String(insErr.code) === '23505') continue; // Meta שלחו שוב את אותה הודעה

          const custIds = (matches || []).filter((x) => x.entity === 'customer').map((x) => x.id);
          const leadIds = (matches || []).filter((x) => x.entity === 'lead').map((x) => x.id);
          if (isOptOut(text)) {
            const now = new Date().toISOString();
            if (custIds.length) await svc.from('customers').update({ wa_opt_out_at: now }).in('id', custIds);
            if (leadIds.length) await svc.from('leads').update({ wa_opt_out_at: now }).in('id', leadIds);
          } else if (isOptIn(text)) {
            const patch = { wa_consent_at: new Date().toISOString(), wa_consent_source: 'תשובה בוואטסאפ', wa_opt_out_at: null };
            if (custIds.length) await svc.from('customers').update(patch).in('id', custIds).is('wa_consent_at', null);
            if (leadIds.length) await svc.from('leads').update(patch).in('id', leadIds).is('wa_consent_at', null);
          }
        }
      }
    }
  } catch (e) {
    console.error('whatsapp-webhook', e);
  }
  // תמיד 200 — אחרת Meta שולחים שוב ושוב
  return new Response('ok', { status: 200 });
});
