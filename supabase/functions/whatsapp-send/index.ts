// ============================================================
// whatsapp-send — שליחת וואטסאפ ללקוח/ליד מהמספר של העיתון
// (WhatsApp Cloud API של Meta). נקרא מכרטיס הלקוח/הליד במערכת.
// ------------------------------------------------------------
// קלט: { kind, customer_id | lead_id, issue_id?, document_id?, pay_url?, text? }
// סוגים (kind) — כל אחד הוא תבנית מאושרת ב-Meta, חוץ מ-text:
//   offer_followup  — בהמשך לשיחה (Marketing). חסום אם הלקוח ביקש הסרה או אם אין WHATSAPP_APP_SECRET.
//   offer_first     — פנייה ראשונה עם "פרסומת" (Marketing). דורש הסכמה מסומנת בכרטיס ו-WHATSAPP_APP_SECRET.
//   ad_clip         — המודעה שפורסמה (כותרת תמונה). ללקוח בלבד; חסום אם הלקוח ביקש הסרה.
//   invoice_payment — חשבונית + כפתור תשלום (Utility, כותרת מסמך). ללקוח בלבד.
//   text            — הודעה חופשית, רק בתוך 24 שעות מההודעה האחרונה של הלקוח.
// הרשאות: מנהל או איש מכירות פעיל; איש מכירות — רק ללקוחות/לידים שלו.
// מתג ראשי: settings.whatsapp_cloud_enabled='1'.
// סודות: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID.
// אופציונלי: WHATSAPP_TEMPLATE_LANG (he), WHATSAPP_API_VERSION (v23.0).
// כל שליחה (גם כושלת) נרשמת ב-whatsapp_messages.
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const KINDS = ['offer_followup', 'offer_first', 'ad_clip', 'invoice_payment', 'text'];
const TEMPLATE_NAMES = { offer_followup: 'offer_followup', offer_first: 'offer_first', ad_clip: 'ad_clip', invoice_payment: 'invoice_payment' };

export function normalizeWaPhone(raw) {
  let p = String(raw || '').replace(/[^\d+]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  else if (p.startsWith('00')) p = p.slice(2);
  else if (p.startsWith('0')) p = '972' + p.slice(1);
  return /^\d{10,15}$/.test(p) ? p : '';
}
// Meta לא מקבלים בפרמטר שורות חדשות, טאבים או יותר מ-4 רווחים רצופים
export function waParam(s) {
  return String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1000);
}
export function moneyPlain(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : '';
}
// הטוקן שבסוף קישור התשלום (…/pay?t=<טוקן>) — זה החלק המשתנה בכפתור התבנית
export function payTokenFrom(url) {
  try { return new URL(String(url || '')).searchParams.get('t') || ''; } catch (_) { return ''; }
}
// תיאור ההודעה ליומן: שם התבנית והערכים שמולאו בה (נוסח התבנית עצמו שמור ב-Meta
// ושונה בין עיתונים, ולכן לא משוכפל כאן)
export const KIND_LABELS = { offer_followup: 'בהמשך לשיחה', offer_first: 'פנייה ראשונה (פרסומת)', ad_clip: 'גזיר אחרי פרסום', invoice_payment: 'חשבונית לתשלום', text: 'הודעה חופשית' };
export function renderPreview(kind, p) {
  if (kind === 'text') return String(p[0] || '');
  return `[${KIND_LABELS[kind] || kind}] ` + p.map((v) => waParam(v)).join(' · ');
}
export function buildTemplateBody(name, lang, bodyParams, header, buttonParam) {
  const components = [];
  if (header) components.push({ type: 'header', parameters: [header] });
  components.push({ type: 'body', parameters: bodyParams.map((t) => ({ type: 'text', text: waParam(t) || '-' })) });
  if (buttonParam) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: buttonParam }] });
  return { type: 'template', template: { name, language: { code: lang }, components } };
}

async function graphSend(phoneId, token, to, payload) {
  const ver = Deno.env.get('WHATSAPP_API_VERSION') || 'v23.0';
  const res = await fetch(`https://graph.facebook.com/${ver}/${encodeURIComponent(phoneId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload })
  });
  const out = await res.json().catch(() => ({}));
  const id = out?.messages?.[0]?.id;
  if (res.ok && id) return { ok: true, id };
  return { ok: false, error: out?.error?.message ? 'meta: ' + out.error.message : 'http ' + res.status };
}

if (typeof Deno !== 'undefined' && Deno.serve) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const svc = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
    // ----- מי שולח -----
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await svc.auth.getUser(jwt);
    const user = u?.user;
    if (!user) return json({ ok: false, error: 'לא מזוהה' }, 401);
    const { data: prof } = await svc.from('profiles').select('role,active').eq('id', user.id).single();
    if (!prof || prof.active === false || !['admin', 'sales'].includes(prof.role)) return json({ ok: false, error: 'אין הרשאה' }, 403);
    const isAdmin = prof.role === 'admin';
    const { data: agentRows } = await svc.from('agents').select('id,name').eq('profile_id', user.id).limit(1);
    const agent = agentRows?.[0] || null;

    // ----- מתג וסודות -----
    const { data: sw } = await svc.from('settings').select('value').eq('key', 'whatsapp_cloud_enabled').maybeSingle();
    if (String(sw?.value || '0') !== '1') return json({ ok: false, error: 'שליחת וואטסאפ מהמערכת כבויה' }, 400);
    const token = Deno.env.get('WHATSAPP_TOKEN') || '';
    const phoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') || '';
    if (!token || !phoneId) return json({ ok: false, error: 'וואטסאפ לא מוגדר (חסרים WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)' }, 400);
    const lang = Deno.env.get('WHATSAPP_TEMPLATE_LANG') || 'he';

    // ----- קלט -----
    const body = await req.json().catch(() => ({}));

    // ----- בדיקת חיבור (מנהל בלבד): האם חשבון הוואטסאפ העסקי מחובר לאפליקציה -----
    // waba_check: מחזיר את מצב המספר ואת האפליקציות המחוברות; subscribe=true מחבר את האפליקציה
    // (בלי זה Meta לא שולחים הודעות נכנסות ל-webhook). לא שולח שום הודעה.
    if (body?.action === 'waba_check') {
      if (!isAdmin) return json({ ok: false, error: 'אין הרשאה' }, 403);
      const waba = String(body?.waba_id || '').replace(/\D/g, '');
      if (!waba) return json({ ok: false, error: 'חסר waba_id' }, 400);
      const ver = Deno.env.get('WHATSAPP_API_VERSION') || 'v23.0';
      const g = async (path, method = 'GET') => {
        const r = await fetch(`https://graph.facebook.com/${ver}/${path}`, { method, headers: { Authorization: 'Bearer ' + token } });
        const o = await r.json().catch(() => ({}));
        return r.ok ? o : { error: o?.error?.message || ('http ' + r.status) };
      };
      const phone = await g(`${encodeURIComponent(phoneId)}?fields=display_phone_number,status,platform_type,code_verification_status,name_status`);
      // אילו הרשאות יש לטוקן ועל אילו חשבונות (מזהים בלבד, בלי הטוקן עצמו)
      const dbg = await g(`debug_token?input_token=${encodeURIComponent(token)}`);
      const d = dbg?.data || {};
      const token_info = dbg?.error ? { error: dbg.error } : {
        app_id: d.app_id || null, type: d.type || null, is_valid: d.is_valid ?? null,
        expires_at: d.expires_at ?? null, scopes: d.scopes || [],
        granular_scopes: (d.granular_scopes || []).map((x) => ({ scope: x.scope, target_ids: x.target_ids || [] })),
      };
      let subscribed = await g(`${waba}/subscribed_apps`);
      let subscribe_result = null;
      if (body?.subscribe === true) {
        subscribe_result = await g(`${waba}/subscribed_apps`, 'POST');
        subscribed = await g(`${waba}/subscribed_apps`);
      }
      const apps = Array.isArray(subscribed?.data) ? subscribed.data.map((a) => a?.whatsapp_business_api_data?.name || a?.whatsapp_business_api_data?.id || a?.id || '?') : null;
      return json({ ok: true, phone, token_info, apps, subscribed_error: subscribed?.error || null, subscribe_result });
    }

    const kind = String(body?.kind || '');
    if (!KINDS.includes(kind)) return json({ ok: false, error: 'סוג הודעה לא מוכר' }, 400);
    const customerId = Number(body?.customer_id) || 0;
    const leadId = Number(body?.lead_id) || 0;
    if (!!customerId === !!leadId) return json({ ok: false, error: 'צריך לקוח או ליד אחד' }, 400);

    // ----- הנמען -----
    let ent;
    if (customerId) {
      const { data } = await svc.from('customers').select('id,name,contact_person,whatsapp,phone,agent_id,wa_consent_at,wa_opt_out_at').eq('id', customerId).maybeSingle();
      ent = data && { ...data, display: data.contact_person || data.name, phoneRaw: data.whatsapp || data.phone };
    } else {
      const { data } = await svc.from('leads').select('id,name,phone,agent_id,wa_consent_at,wa_opt_out_at').eq('id', leadId).maybeSingle();
      ent = data && { ...data, display: data.name, phoneRaw: data.phone };
    }
    if (!ent) return json({ ok: false, error: 'הלקוח לא נמצא' }, 404);
    if (!isAdmin && (!agent || ent.agent_id !== agent.id)) return json({ ok: false, error: 'אפשר לשלוח רק ללקוחות ולידים שלך' }, 403);
    const to = normalizeWaPhone(ent.phoneRaw);
    if (!to) return json({ ok: false, error: 'אין מספר טלפון תקין בכרטיס' }, 400);
    const senderName = agent?.name || 'צוות @@PAPER_NAME@@';

    // ----- כללי הסכמה, הסרה וחלון 24 שעות -----
    // הצעות נשלחות רק כשהחיבור לקבלת תשובות עובד (WHATSAPP_APP_SECRET שמור) — אחרת "הסרה" של לקוח לא נקלטת
    if (['offer_followup', 'offer_first'].includes(kind) && !Deno.env.get('WHATSAPP_APP_SECRET')) return json({ ok: false, error: 'הצעות נחסמות עד שקבלת התשובות מ-Meta מחוברת (חסר WHATSAPP_APP_SECRET)' }, 400);
    if (['offer_followup', 'offer_first', 'ad_clip'].includes(kind) && ent.wa_opt_out_at) return json({ ok: false, error: 'הלקוח ביקש הסרה — אי אפשר לשלוח לו הודעות שיווק' }, 400);
    if (kind === 'offer_first' && !ent.wa_consent_at) return json({ ok: false, error: 'פנייה ראשונה דורשת הסכמה מסומנת בכרטיס' }, 400);
    if (['ad_clip', 'invoice_payment'].includes(kind) && !customerId) return json({ ok: false, error: 'גזיר וחשבונית נשלחים רק ללקוח' }, 400);
    if (kind === 'text') {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { data: lastIn } = await svc.from('whatsapp_messages').select('id').eq('direction', 'in').eq('from_phone', to).gte('sent_at', since).limit(1);
      if (!lastIn?.length) return json({ ok: false, error: 'הודעה חופשית אפשרית רק עד 24 שעות מההודעה האחרונה של הלקוח' }, 400);
    }

    // ----- בניית ההודעה -----
    let payload, preview, attachmentUrl = null, params;
    if (kind === 'offer_followup' || kind === 'offer_first') {
      params = [ent.display, senderName];
      payload = buildTemplateBody(TEMPLATE_NAMES[kind], lang, params, null, null);
    } else if (kind === 'ad_clip') {
      const issueId = Number(body?.issue_id) || 0;
      if (!issueId) return json({ ok: false, error: 'חסר גיליון' }, 400);
      const { data: issue } = await svc.from('issues').select('issue_number').eq('id', issueId).maybeSingle();
      const { data: ads } = await svc.from('ads').select('id').eq('customer_id', customerId).eq('issue_id', issueId).not('status', 'in', '("cancelled","rejected")');
      const adIds = (ads || []).map((a) => a.id);
      if (!issue || !adIds.length) return json({ ok: false, error: 'ללקוח אין מודעה בגיליון הזה' }, 400);
      const { data: files } = await svc.from('ad_files').select('storage_path,file_name').in('ad_id', adIds).eq('kind', 'design').order('created_at', { ascending: false }).limit(10);
      const img = (files || []).find((f) => /\.(png|jpe?g)$/i.test(String(f.file_name || f.storage_path)));
      if (!img) return json({ ok: false, error: 'אין תמונת עיצוב (JPG/PNG) למודעה — אפשר לשלוח את הגזיר במייל' }, 400);
      const { data: s } = await svc.storage.from('ad-files').createSignedUrl(img.storage_path, 3600);
      if (!s?.signedUrl) return json({ ok: false, error: 'לא הצלחתי להכין את התמונה' }, 500);
      attachmentUrl = s.signedUrl;
      params = [ent.display, String(issue.issue_number ?? '')];
      payload = buildTemplateBody(TEMPLATE_NAMES.ad_clip, lang, params, { type: 'image', image: { link: s.signedUrl } }, null);
    } else if (kind === 'invoice_payment') {
      const docId = Number(body?.document_id) || 0;
      const { data: doc } = await svc.from('documents').select('id,customer_id,doc_number,total,pdf_url,status').eq('id', docId).maybeSingle();
      if (!doc || doc.customer_id !== customerId || doc.status !== 'issued') return json({ ok: false, error: 'החשבונית לא נמצאה אצל הלקוח' }, 400);
      if (!doc.pdf_url) return json({ ok: false, error: 'לחשבונית אין קובץ PDF' }, 400);
      const payToken = payTokenFrom(body?.pay_url);
      if (!payToken) return json({ ok: false, error: 'חסר קישור תשלום' }, 400);
      attachmentUrl = doc.pdf_url;
      params = [ent.display, String(doc.doc_number ?? ''), moneyPlain(doc.total)];
      payload = buildTemplateBody(TEMPLATE_NAMES.invoice_payment, lang, params,
        { type: 'document', document: { link: doc.pdf_url, filename: `חשבונית ${doc.doc_number ?? ''}.pdf` } }, payToken);
    } else {
      const text = String(body?.text || '').trim().slice(0, 4000);
      if (!text) return json({ ok: false, error: 'ההודעה ריקה' }, 400);
      params = [text];
      payload = { type: 'text', text: { body: text, preview_url: false } };
    }
    preview = renderPreview(kind, params);

    // ----- שליחה ותיעוד -----
    const r = await graphSend(phoneId, token, to, payload);
    await svc.from('whatsapp_messages').insert({
      customer_id: customerId || null,
      lead_id: leadId || null,
      direction: 'out',
      sender_type: isAdmin ? 'manager' : 'agent',
      agent_id: agent?.id ?? null,
      content: preview,
      attachment_url: attachmentUrl ? '(קובץ מצורף)' : null,
      to_phone: to,
      kind,
      template_name: TEMPLATE_NAMES[kind] || null,
      status: r.ok ? 'sent' : 'failed',
      error: r.ok ? null : r.error,
      whatsapp_message_id: r.ok ? r.id : null,
      created_by: user.id
    });
    if (!r.ok) return json({ ok: false, error: r.error }, 502);
    return json({ ok: true, id: r.id, preview });
  } catch (e) {
    return json({ ok: false, error: String(e?.message || e) }, 500);
  }
});
