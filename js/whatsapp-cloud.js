/* ============================================================
whatsapp-cloud.js — וואטסאפ לאנשי המכירות מהמספר של העיתון
------------------------------------------------------------
- כפתור "💬 וואטסאפ מהעיתון" בכרטיס הלקוח ובכרטיס הליד → חלון שליחה:
  בהמשך לשיחה / פנייה ראשונה (פרסומת) / גזיר אחרי פרסום / חשבונית לתשלום,
  והודעה חופשית בתוך 24 שעות מההודעה האחרונה של הלקוח.
- הסכמה להצעות בכרטיס (מתי ואיך), והסרה אוטומטית כשהלקוח עונה "הסרה".
- דף "וואטסאפ": שיחות שבהן הלקוח כתב בשבוע האחרון, עם הזמן שנשאר לחלון.
- השליחה עצמה בשרת (Edge Function whatsapp-send); כל הודעה נרשמת ביומן.
- מתג ראשי: settings.whatsapp_cloud_enabled. כבוי → הכפתורים מוסתרים.
============================================================ */

'use strict';

const WA_KINDS = {
  offer_followup: { label: 'בהמשך לשיחה', desc: 'שלום + שם הלקוח, כאן + שמך מהעיתון: בהמשך לשיחה, נוח לכם שנמשיך כאן בוואטסאפ? (כפתורים: כן / הסרה)' },
  offer_first: { label: 'פנייה ראשונה (פרסומת)', desc: 'פנייה ראשונה עם סימון "פרסומת", עם שם הלקוח ושמך. דורשת הסכמה מסומנת בכרטיס.' },
  ad_clip: { label: 'גזיר אחרי פרסום', desc: 'המודעה שהתפרסמה (תמונת העיצוב) עם מספר הגיליון ותודה.' },
  invoice_payment: { label: 'חשבונית לתשלום', desc: 'קובץ החשבונית, מספר וסכום, וכפתור "לתשלום" עם קישור לסליקה.' },
  text: { label: 'הודעה חופשית', desc: 'טקסט חופשי — רק עד 24 שעות מההודעה האחרונה של הלקוח.' },
};
const WA_CONSENT_SOURCES = ['בטלפון', 'בכתב / במייל', 'פנים אל פנים', 'בטופס באתר'];

function waOn() { return String((cache.settings || {}).whatsapp_cloud_enabled || '0') === '1'; }
function _waPhoneTail(p) { return String(p || '').replace(/\D/g, '').slice(-9); }
function _waIntl(p) { let s = String(p || '').replace(/\D/g, ''); if (s.startsWith('00')) s = s.slice(2); else if (s.startsWith('0')) s = '972' + s.slice(1); return s; }
function _waWhen(ts) { if (!ts) return ''; const d = new Date(ts); return d.toLocaleDateString('he-IL') + ' ' + d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }); }

let _wa = null; // { type, id, ent, msgs, windowUntil, issues, docs }

async function _waLoadEntity(type, id) {
  const cols = type === 'customer'
    ? 'id,name,contact_person,whatsapp,phone,agent_id,wa_consent_at,wa_consent_source,wa_opt_out_at'
    : 'id,name,phone,agent_id,wa_consent_at,wa_consent_source,wa_opt_out_at';
  const { data } = await db.from(type === 'customer' ? 'customers' : 'leads').select(cols).eq('id', id).limit(1);
  return data && data[0];
}

async function waOpen(type, id) {
  if (!waOn()) { toast('שליחת וואטסאפ מהמערכת כבויה', true); return; }
  const ent = await _waLoadEntity(type, id);
  if (!ent) { toast('הכרטיס לא נמצא', true); return; }
  const phone = type === 'customer' ? (ent.whatsapp || ent.phone) : ent.phone;
  const col = type === 'customer' ? 'customer_id' : 'lead_id';
  let msgs = [];
  try { msgs = await run(db.from('whatsapp_messages').select('direction,content,status,error,kind,sent_at').eq(col, id).order('sent_at', { ascending: false }).limit(40)); } catch (e) { }
  // חלון 24 שעות — לפי ההודעה הנכנסת האחרונה מהמספר הזה (גם אם עוד לא שויכה לכרטיס)
  let windowUntil = null;
  const tail = _waPhoneTail(phone);
  if (tail.length === 9) {
    try {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const lastIn = await run(db.from('whatsapp_messages').select('sent_at').eq('direction', 'in').eq('from_phone', _waIntl(phone)).gte('sent_at', since).order('sent_at', { ascending: false }).limit(1));
      if (lastIn.length) windowUntil = new Date(new Date(lastIn[0].sent_at).getTime() + 24 * 3600 * 1000);
    } catch (e) { }
  }
  let issues = [], docs = [];
  if (type === 'customer') {
    try {
      const ads = await run(db.from('ads').select('issue_id, issues(issue_number)').eq('customer_id', id).not('issue_id', 'is', null).order('created_at', { ascending: false }).limit(30));
      const seen = new Set();
      issues = ads.filter(a => a.issue_id && !seen.has(a.issue_id) && seen.add(a.issue_id)).map(a => ({ id: a.issue_id, number: a.issues ? a.issues.issue_number : '' })).slice(0, 10);
    } catch (e) { }
    try { docs = await run(db.from('documents').select('id,doc_number,total,created_at,pdf_url').eq('customer_id', id).eq('status', 'issued').order('created_at', { ascending: false }).limit(10)); } catch (e) { }
  }
  _wa = { type, id, ent, phone, msgs, windowUntil, issues, docs };
  _waRender(windowUntil ? 'text' : 'offer_followup');
}

function _waKindAllowed(kind) {
  const e = _wa.ent;
  if ((kind === 'offer_followup' || kind === 'offer_first' || kind === 'ad_clip') && e.wa_opt_out_at) return 'הלקוח ביקש הסרה';
  if (kind === 'offer_first' && !e.wa_consent_at) return 'צריך הסכמה מסומנת';
  if ((kind === 'ad_clip' || kind === 'invoice_payment') && _wa.type !== 'customer') return 'ללקוח בלבד';
  if (kind === 'ad_clip' && !_wa.issues.length) return 'אין מודעות בגיליונות';
  if (kind === 'invoice_payment' && !_wa.docs.length) return 'אין חשבוניות';
  if (kind === 'text' && !_wa.windowUntil) return 'החלון של 24 שעות סגור';
  return '';
}

function _waRender(kind) {
  const s = _wa, e = s.ent;
  const modal = document.getElementById('viewModal');
  const consent = e.wa_opt_out_at
    ? `<span class="pill red">ביקש הסרה ב-${esc(_waWhen(e.wa_opt_out_at))}</span>`
    : e.wa_consent_at
      ? `<span class="pill green">הסכים להצעות ב-${esc(_waWhen(e.wa_consent_at))}${e.wa_consent_source ? ' (' + esc(e.wa_consent_source) + ')' : ''}</span>
         <button class="btn btn-sm btn-ghost" onclick="waConsentClear()">ביטול הסכמה</button>`
      : `<span class="pill amber">אין הסכמה להצעות</span>
         <select id="waConsentSrc" style="width:auto">${WA_CONSENT_SOURCES.map(x => `<option>${esc(x)}</option>`).join('')}</select>
         <button class="btn btn-sm" onclick="waConsentSet()">הלקוח הסכים</button>`;
  const opts = Object.keys(WA_KINDS).map(k => {
    const why = _waKindAllowed(k);
    return `<option value="${k}" ${k === kind ? 'selected' : ''} ${why ? 'disabled' : ''}>${esc(WA_KINDS[k].label)}${why ? ' — ' + esc(why) : ''}</option>`;
  }).join('');
  let extra = '';
  if (kind === 'ad_clip') extra = `<div class="field"><label>גיליון</label><select id="waIssue">${s.issues.map(i => `<option value="${i.id}">גיליון ${esc(i.number)}</option>`).join('')}</select></div>`;
  if (kind === 'invoice_payment') extra = `<div class="field"><label>חשבונית</label><select id="waDoc">${s.docs.map(d => `<option value="${d.id}">${esc(d.doc_number)} · ${esc(money(d.total))} · ${esc(new Date(d.created_at).toLocaleDateString('he-IL'))}${d.pdf_url ? '' : ' (אין PDF)'}</option>`).join('')}</select></div>`;
  if (kind === 'text') extra = `<div class="field"><label>הודעה</label><textarea id="waText" rows="4"></textarea></div>
    <p class="muted" style="font-size:.8rem">אפשר לכתוב חופשי עד ${esc(_waWhen(s.windowUntil))}.</p>`;
  const blocked = _waKindAllowed(kind);
  const thread = s.msgs.length ? s.msgs.slice().reverse().map(m => `
      <div style="margin:4px 0;display:flex;${m.direction === 'in' ? 'justify-content:flex-start' : 'justify-content:flex-end'}">
        <div style="max-width:80%;padding:6px 10px;border-radius:10px;font-size:.85rem;white-space:pre-wrap;background:${m.direction === 'in' ? '#f1f5f9' : '#dcfce7'}">
          ${esc(m.content || '')}
          <div class="muted" style="font-size:.7rem;margin-top:2px">${esc(_waWhen(m.sent_at))}${m.direction === 'out' ? ' · ' + esc(_waStatus(m.status)) : ''}${m.error ? ' · ' + esc(m.error) : ''}</div>
        </div></div>`).join('')
    : '<p class="muted" style="font-size:.85rem">עוד אין הודעות וואטסאפ מהמערכת עם הכרטיס הזה.</p>';
  modal.innerHTML = `
    <h3>💬 וואטסאפ מהעיתון — ${esc(e.name || '')}</h3>
    <div style="font-size:.85rem;margin-bottom:6px">מספר: <b dir="ltr">${esc(s.phone || '—')}</b></div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">${consent}</div>
    <div style="max-height:240px;overflow:auto;border:1px solid #eef1f7;border-radius:10px;padding:6px;margin-bottom:10px">${thread}</div>
    <div class="field"><label>סוג הודעה</label><select id="waKind" onchange="_waRender(this.value)">${opts}</select></div>
    <p class="muted" style="font-size:.8rem;margin-top:-4px">${esc(WA_KINDS[kind].desc)}</p>
    ${extra}
    <div class="m-actions" style="margin-top:10px">
      <button class="btn" id="waSendBtn" onclick="waSend()" ${blocked || !s.phone ? 'disabled' : ''}>💬 שליחה</button>
      <button class="btn btn-ghost" onclick="${s.type === 'customer' ? 'openCustomerCard' : 'openLeadCard'}(${s.id})">סגירה</button>
    </div>
    ${blocked ? `<p class="muted" style="font-size:.8rem">לא זמין: ${esc(blocked)}</p>` : ''}`;
  document.getElementById('viewBack').classList.add('open');
}

function _waStatus(st) { return ({ sent: 'נשלחה', delivered: 'נמסרה', read: 'נקראה', failed: 'נכשלה', received: 'התקבלה' })[st] || st || ''; }

async function waConsentSet() {
  const src = (document.getElementById('waConsentSrc') || {}).value || '';
  const table = _wa.type === 'customer' ? 'customers' : 'leads';
  await run(db.from(table).update({ wa_consent_at: new Date().toISOString(), wa_consent_source: src, wa_consent_by: profile.id, wa_opt_out_at: null }).eq('id', _wa.id));
  try { await addInteraction(_wa.type, _wa.id, '✅ סומנה הסכמה לקבל הצעות בוואטסאפ (' + src + ')'); } catch (e) { }
  toast('ההסכמה נשמרה');
  waOpen(_wa.type, _wa.id);
}
async function waConsentClear() {
  const table = _wa.type === 'customer' ? 'customers' : 'leads';
  await run(db.from(table).update({ wa_consent_at: null, wa_consent_source: null, wa_consent_by: null }).eq('id', _wa.id));
  try { await addInteraction(_wa.type, _wa.id, '⛔ בוטלה ההסכמה לקבל הצעות בוואטסאפ'); } catch (e) { }
  toast('ההסכמה בוטלה');
  waOpen(_wa.type, _wa.id);
}

async function waSend() {
  const kind = (document.getElementById('waKind') || {}).value;
  if (!kind || _waKindAllowed(kind)) return;
  const body = { kind };
  body[_wa.type === 'customer' ? 'customer_id' : 'lead_id'] = _wa.id;
  if (kind === 'ad_clip') body.issue_id = Number((document.getElementById('waIssue') || {}).value) || 0;
  if (kind === 'text') {
    body.text = String((document.getElementById('waText') || {}).value || '').trim();
    if (!body.text) { toast('ההודעה ריקה', true); return; }
  }
  if (kind === 'invoice_payment') {
    const docId = Number((document.getElementById('waDoc') || {}).value) || 0;
    const doc = _wa.docs.find(d => d.id === docId);
    if (!doc) return;
    if (!doc.pdf_url) { toast('לחשבונית אין קובץ PDF', true); return; }
    if (typeof mgrPayLinkMint !== 'function') { toast('קישורי תשלום לא זמינים במערכת הזו', true); return; }
    toast('מכין קישור תשלום...');
    const r = await mgrPayLinkMint(_wa.id, Number(doc.total) || 0, { note: 'חשבונית ' + doc.doc_number });
    if (!r || r.err || !r.link || !r.link.url) { toast((r && r.err) || 'יצירת קישור התשלום נכשלה', true); return; }
    body.document_id = docId;
    body.pay_url = r.link.url;
  }
  const btn = document.getElementById('waSendBtn'); if (btn) btn.disabled = true;
  toast('שולח...');
  try {
    const { data, error } = await db.functions.invoke('whatsapp-send', { body });
    let msg = '';
    if (error) { try { const j = await error.context.json(); msg = j.error || ''; } catch (e) { } }
    if (!error && data && data.ok) {
      try { await addInteraction(_wa.type, _wa.id, '💬 נשלח וואטסאפ מהעיתון: ' + WA_KINDS[kind].label); } catch (e) { }
      toast('✅ נשלח');
      waOpen(_wa.type, _wa.id);
      return;
    }
    toast('השליחה נכשלה' + (msg || (data && data.error) ? ': ' + (msg || data.error) : ''), true);
  } catch (e) { toast('שגיאה: ' + (e && e.message || e), true); }
  if (btn) btn.disabled = false;
}

/* ---------- דף "וואטסאפ": שיחות פתוחות ---------- */
Pages.whatsapp = {
  title: 'וואטסאפ',
  render: async (el) => {
    const isAdmin = profile.role === 'admin';
    const switchHtml = isAdmin ? `<label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin-bottom:10px">
      <input type="checkbox" ${waOn() ? 'checked' : ''} onchange="waToggle(this.checked)" style="width:18px;height:18px">
      שליחת וואטסאפ מהמערכת פעילה (דורש את הסודות WHATSAPP_TOKEN ו-WHATSAPP_PHONE_NUMBER_ID ותבניות מאושרות ב-Meta)</label>` : '';
    if (!waOn()) { el.innerHTML = `<div class="card card-pad">${switchHtml}<p class="muted">שליחת וואטסאפ מהמערכת כבויה.</p></div>`; return; }
    let rows = [];
    try {
      const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
      rows = await run(db.from('whatsapp_messages').select('customer_id,lead_id,from_phone,content,sent_at, customers(name), leads(name)').eq('direction', 'in').gte('sent_at', since).order('sent_at', { ascending: false }).limit(300));
    } catch (e) { el.innerHTML = `<div class="card card-pad">${switchHtml}<p class="muted">טבלת ההודעות עוד לא קיימת — יש להריץ את המיגרציה whatsapp_cloud.</p></div>`; return; }
    const seen = new Set();
    const convs = rows.filter(r => { const k = r.from_phone; if (seen.has(k)) return false; seen.add(k); return true; });
    const now = Date.now();
    const list = convs.map(r => {
      const left = new Date(r.sent_at).getTime() + 24 * 3600 * 1000 - now;
      const name = r.customers ? r.customers.name : r.leads ? r.leads.name : 'מספר לא מזוהה';
      const open = r.customer_id ? `waOpen('customer',${r.customer_id})` : r.lead_id ? `waOpen('lead',${r.lead_id})` : '';
      return `<div class="notif-item" style="border:1px solid #eef1f7;border-radius:10px;margin-bottom:6px;${open ? 'cursor:pointer' : ''}" ${open ? `onclick="${open}"` : ''}>
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <b>${esc(name)}</b>
          <span class="pill ${left > 0 ? 'green' : ''}">${left > 0 ? 'חלון פתוח עוד ' + Math.floor(left / 3600000) + ' ש׳ ' + Math.floor((left % 3600000) / 60000) + ' ד׳' : 'החלון נסגר'}</span>
        </div>
        <div style="font-size:.85rem;margin-top:2px">${esc(String(r.content || '').slice(0, 140))}</div>
        <div class="muted" style="font-size:.75rem" dir="ltr">${esc(r.from_phone || '')} · ${esc(_waWhen(r.sent_at))}</div>
      </div>`;
    }).join('');
    el.innerHTML = `<div class="card card-pad">${switchHtml}
      <b>שיחות וואטסאפ — לקוחות שכתבו בשבוע האחרון</b>
      <p class="muted" style="font-size:.8rem">אחרי הודעה של לקוח אפשר לענות לו חופשי במשך 24 שעות. אחרי זה — רק בתבנית.</p>
      <div style="margin-top:8px">${list || '<div class="empty">אין הודעות נכנסות בשבוע האחרון</div>'}</div></div>`;
  }
};

async function waToggle(on) {
  await run(db.from('settings').upsert({ key: 'whatsapp_cloud_enabled', value: on ? '1' : '0' }));
  cache.settings.whatsapp_cloud_enabled = on ? '1' : '0';
  toast(on ? 'שליחת וואטסאפ הופעלה' : 'שליחת וואטסאפ כובתה');
  openPage('whatsapp');
}

/* ---------- כפתורים בכרטיס הלקוח ובכרטיס הליד ---------- */
(function () {
  const origC = window.openCustomerCard;
  if (typeof origC === 'function' && !origC._waWrapped) {
    const wrapped = async function (id) {
      const r = await origC.apply(this, arguments);
      try {
        if (waOn() && ['admin', 'sales'].includes(profile.role) && !document.getElementById('waBtn')) {
          const menu = document.getElementById('ccMoreMenu');
          const html = `<button id="waBtn" class="btn btn-sm btn-ghost" onclick="waOpen('customer',${id})">💬 וואטסאפ מהעיתון</button>`;
          if (menu) menu.insertAdjacentHTML('beforeend', html);
          else { const m = document.getElementById('viewModal'); if (m) { const d = document.createElement('div'); d.style.marginTop = '8px'; d.innerHTML = html; m.appendChild(d); } }
        }
      } catch (e) { console.error('wa customer btn', e); }
      return r;
    };
    wrapped._waWrapped = true;
    window.openCustomerCard = wrapped;
  }
  const origL = window.openLeadCard;
  if (typeof origL === 'function' && !origL._waWrapped) {
    const wrappedL = async function (id) {
      const r = await origL.apply(this, arguments);
      try {
        if (waOn() && ['admin', 'sales'].includes(profile.role) && !document.getElementById('waLeadBtn')) {
          const acts = document.querySelector('#viewModal .m-actions');
          const html = `<button id="waLeadBtn" class="btn btn-sm btn-ghost" onclick="waOpen('lead',${id})">💬 וואטסאפ מהעיתון</button>`;
          if (acts) acts.insertAdjacentHTML('beforeend', html);
        }
      } catch (e) { console.error('wa lead btn', e); }
      return r;
    };
    wrappedL._waWrapped = true;
    window.openLeadCard = wrappedL;
  }
})();
