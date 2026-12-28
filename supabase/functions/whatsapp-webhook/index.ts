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
// התראה במייל: לקוח שכתב → מייל לאיש המכירות שלו (בלי סוכן / מספר לא מזוהה → למנהלים),
//   עם תחילת ההודעה וקישור ישר לשיחה. פעם אחת לכל רצף (לא שוב תוך 30 דקות מאותו מספר).
//   כיבוי: settings.whatsapp_reply_email='0'. הקישור נבנה מ-settings.app_base_url.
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
/* קובץ שהלקוח שלח (תמונה/מסמך/הקלטה/סרטון): מורידים מ-Meta ושומרים ב-ad-files/conv/wa/.
   מחזיר [{path,name,mime}] או null. Meta מוחקים מדיה אחרי זמן קצר — לכן שומרים מיד. */
export function mediaOf(m) {
  const t = m?.type;
  if (!['image', 'document', 'audio', 'video', 'sticker'].includes(t)) return null;
  const o = m[t] || {};
  return o.id ? { id: String(o.id), mime: String(o.mime_type || ''), name: String(o.filename || '') } : null;
}
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' };
async function saveMedia(svc, msgId, med) {
  const token = Deno.env.get('WHATSAPP_TOKEN') || '';
  if (!token || !med) return null;
  const ver = Deno.env.get('WHATSAPP_API_VERSION') || 'v23.0';
  const meta = await fetch(`https://graph.facebook.com/${ver}/${encodeURIComponent(med.id)}`, { headers: { Authorization: 'Bearer ' + token } }).then((r) => r.ok ? r.json() : null).catch(() => null);
  if (!meta?.url) return null;
  // הוואטסאפ העסקי קיים רק במערכת — אין מקום אחר לפתוח בו את הקובץ, ולכן שומרים כמעט הכל.
  // התקרה: 50MB (מגבלת ההעלאה ב-Supabase). מעליה — מסמנים בשיחה שהלקוח שלח קובץ שלא נשמר.
  const mime = med.mime || meta.mime_type || 'application/octet-stream';
  if (Number(meta.file_size) > 50 * 1024 * 1024) return [{ path: null, name: med.name || 'קובץ', mime, size: Number(meta.file_size), too_big: true, src: 'wa' }];
  const res = await fetch(meta.url, { headers: { Authorization: 'Bearer ' + token } }).catch(() => null);
  if (!res || !res.ok || !res.body) return null;
  const ext = (med.name.match(/\.([A-Za-z0-9]{1,6})$/) || [])[1] || EXT[mime.split(';')[0]] || 'bin';
  const path = `conv/wa/${String(msgId).replace(/[^A-Za-z0-9_.-]/g, '_')}.${ext}`;
  // העברה בזרימה (בלי לטעון את כל הקובץ לזיכרון) ישר ל-Storage
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const up = await fetch(`${Deno.env.get('SUPABASE_URL')}/storage/v1/object/ad-files/${path}`, {
    method: 'POST', body: res.body, duplex: 'half',
    headers: { Authorization: 'Bearer ' + key, apikey: key, 'Content-Type': mime, 'x-upsert': 'true' },
  } as RequestInit).catch((e) => { console.error('whatsapp-webhook media upload', e); return null; });
  if (!up || !up.ok) { console.error('whatsapp-webhook media upload', up && up.status, up && await up.text().catch(() => '')); return [{ path: null, name: med.name || 'קובץ', mime, size: Number(meta.file_size) || null, too_big: true, src: 'wa' }]; }
  return [{ path, name: med.name || ('קובץ.' + ext), mime }];
}

// סדר מצבי מסירה: עדכון שמגיע באיחור לא יחזיר הודעה אחורה (למשל "נשלח" אחרי "נקרא")
export const STATUS_RANK = { failed: -1, sent: 1, delivered: 2, read: 3 };
export function statusesBelow(status) {
  const r = STATUS_RANK[status];
  if (r === undefined) return null;
  if (status === 'failed') return ['sent', 'delivered'];
  return Object.keys(STATUS_RANK).filter((k) => k !== 'failed' && STATUS_RANK[k] < r);
}
// קישור ישיר לשיחה במערכת (נפתח אחרי ההתחברות — whatsapp-cloud.js / waDeepLink)
export function replyLink(base, entity) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(b)) return '';
  if (entity && entity.type && Number(entity.id) > 0) return `${b}/#wa=${entity.type}:${Number(entity.id)}`;
  return `${b}/#wa=inbox`;
}
export function replyEmail(name, text, link) {
  const who = String(name || 'לקוח').slice(0, 80);
  const preview = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return {
    subject: `💬 ${who} ענה בוואטסאפ`,
    body: `${who} כתב בוואטסאפ:\n\n"${preview}"\n\n` +
      (link ? `לפתיחת השיחה: ${link}\n\n` : '') +
      'אפשר לענות לו חופשי עד 24 שעות מההודעה הזו.\n\n— @@PAPER_NAME@@'
  };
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

// מייל לאיש המכירות כשלקוח עונה — כשל כאן לעולם לא מפיל את קליטת ההודעה
async function notifyReply(svc, { cust, lead, from, text, msgId }) {
  const { data: setRows } = await svc.from('settings').select('key,value').in('key', ['whatsapp_reply_email', 'app_base_url']);
  const st = Object.fromEntries((setRows || []).map((r) => [r.key, r.value]));
  if (String(st.whatsapp_reply_email ?? '1') === '0') return;
  // רצף: אם כבר הגיעה הודעה מהמספר הזה ב-30 הדקות האחרונות — כבר נשלח מייל
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: recent } = await svc.from('whatsapp_messages').select('id').eq('direction', 'in').eq('from_phone', from)
    .neq('whatsapp_message_id', msgId).gte('created_at', since).limit(1);
  if (recent?.length) return;
  const ent = cust ? { type: 'customer', id: cust.id, agent_id: cust.agent_id } : lead ? { type: 'lead', id: lead.id, agent_id: lead.agent_id } : null;
  let name = '';
  if (ent) {
    const { data: row } = await svc.from(ent.type === 'customer' ? 'customers' : 'leads').select('name').eq('id', ent.id).maybeSingle();
    name = row?.name || '';
  }
  // נמענים: איש המכירות של הכרטיס; אין סוכן או אין לו משתמש → כל המנהלים הפעילים
  let profileIds = [];
  if (ent?.agent_id) {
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
    const e = String(data?.user?.email || '').trim();
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !emails.includes(e)) emails.push(e);
  }
  if (!emails.length) return;
  const mail = replyEmail(name || ('+' + from), text, replyLink(st.app_base_url, ent));
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  for (const to of emails) {
    await fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, apikey: key },
      body: JSON.stringify({ to, subject: mail.subject, body: mail.body })
    }).catch((e) => console.error('whatsapp-webhook mail', e));
  }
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
          let atts = null;
          try { atts = await saveMedia(svc, m.id, mediaOf(m)); } catch (e) { console.error('whatsapp-webhook media', e); }
          const { error: insErr } = await svc.from('whatsapp_messages').insert({
            attachment_url: atts ? JSON.stringify(atts) : null,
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
          if (!insErr && !isOptOut(text)) {
            try { await notifyReply(svc, { cust, lead, from, text, msgId: m.id }); } catch (e) { console.error('whatsapp-webhook notify', e); }
          }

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
