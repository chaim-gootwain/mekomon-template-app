/* ============================================================
whatsapp-cloud.js — וואטסאפ לאנשי המכירות מהמספר של העיתון
------------------------------------------------------------
- כפתור "💬 וואטסאפ מהעיתון" בכרטיס הלקוח ובכרטיס הליד → חלון שליחה:
  בהמשך לשיחה / פנייה ראשונה (פרסומת) / גזיר אחרי פרסום / חשבונית לתשלום,
  והודעה חופשית בתוך 24 שעות מההודעה האחרונה של הלקוח.
- הסכמה להצעות בכרטיס (מתי ואיך), והסרה אוטומטית כשהלקוח עונה "הסרה".
- דף "וואטסאפ": שיחות השבוע, "מחכות לתשובה" למעלה, עם הזמן שנשאר לחלון. מותאם לטלפון.
- שיחה: בועות, סימון נמסר/נקרא, שדה תשובה כשהחלון פתוח, ובחירת תבנית כשהוא סגור.
- התראה: פעמון 🔔 + מונה בתפריט לשיחות שמחכות לתשובה; מייל לאיש המכירות נשלח מהשרת
  (whatsapp-webhook) עם קישור #wa=customer:ID שנפתח כאן (waDeepLink).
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
  const first = windowUntil ? 'text' : (['offer_followup', 'ad_clip', 'invoice_payment', 'offer_first'].find(k => !_waKindAllowed(k)) || 'offer_followup');
  _waRender(first);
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
  s.kind = kind;
  const modal = document.getElementById('viewModal');
  const optedOut = !!e.wa_opt_out_at;
  const consent = optedOut
    ? `<span class="pill red">ביקש הסרה ב-${esc(_waWhen(e.wa_opt_out_at))}: לא שולחים לו הודעות שיווק</span>`
    : e.wa_consent_at
      ? `<span class="pill green">הסכים להצעות ב-${esc(_waWhen(e.wa_consent_at))}${e.wa_consent_source ? ' (' + esc(e.wa_consent_source) + ')' : ''}</span>
         <button class="btn btn-sm btn-ghost" onclick="waConsentClear()">ביטול הסכמה</button>`
      : `<span class="pill amber">אין הסכמה להצעות</span>
         <label class="wa-sr" for="waConsentSrc">איך ניתנה ההסכמה</label>
         <select id="waConsentSrc" style="width:auto">${WA_CONSENT_SOURCES.map(x => `<option>${esc(x)}</option>`).join('')}</select>
         <button class="btn btn-sm" onclick="waConsentSet()">הלקוח הסכים</button>`;
  const left = s.windowUntil ? s.windowUntil.getTime() - Date.now() : 0;
  const banner = s.windowUntil && left > 0
    ? `<div class="wa-banner wa-open">אפשר לכתוב חופשי עד ${esc(_waWhen(s.windowUntil))} (${esc(_waLeft(left))})</div>`
    : `<div class="wa-banner wa-closed">${s.msgs.some(m => m.direction === 'in') ? 'עברו 24 שעות מההודעה האחרונה של הלקוח. ' : ''}אפשר לשלוח רק תבנית מאושרת.</div>`;
  const thread = s.msgs.length ? s.msgs.slice().reverse().map(m => {
    const out = m.direction === 'out';
    const tpl = out && m.kind && m.kind !== 'text' && WA_KINDS[m.kind] ? `<div class="wa-tpl">תבנית: ${esc(WA_KINDS[m.kind].label)}</div>` : '';
    return `<div class="wa-msg ${out ? 'wa-out' : 'wa-in'}">${tpl}<div class="wa-txt">${esc(m.content || '')}</div>
      <div class="wa-meta">${esc(_waWhen(m.sent_at))}${out ? ' · ' + esc(_waStatus(m.status)) : ''}${m.error ? ' · ' + esc(m.error) : ''}</div></div>`;
  }).join('') : '<p class="muted" style="font-size:.85rem;text-align:center">עוד אין הודעות וואטסאפ מהמערכת עם הכרטיס הזה.</p>';
  let composer;
  if (kind === 'text') {
    const chips = ['ad_clip', 'invoice_payment'].filter(k => !_waKindAllowed(k))
      .map(k => `<button class="btn btn-sm btn-ghost" onclick="_waRender('${k}')">${esc(WA_KINDS[k].label)}</button>`).join('');
    composer = `${chips ? `<div class="wa-chips">${chips}</div>` : ''}
      <div class="wa-compose">
        <label class="wa-sr" for="waText">תשובה ל${esc(e.name || 'לקוח')}</label>
        <textarea id="waText" rows="2" placeholder="כתוב תשובה..."></textarea>
        <button class="btn wa-send" id="waSendBtn" onclick="waSend()" aria-label="שליחה" ${s.phone ? '' : 'disabled'}>שליחה</button>
      </div>`;
  } else {
    const tplKinds = ['offer_followup', 'offer_first', 'ad_clip', 'invoice_payment'];
    const list = tplKinds.map(k => {
      const why = _waKindAllowed(k);
      return `<button class="wa-pick${k === kind ? ' on' : ''}" onclick="_waRender('${k}')" ${why ? 'disabled' : ''}>
        <b>${esc(WA_KINDS[k].label)}</b><span>${esc(why || WA_KINDS[k].desc)}</span></button>`;
    }).join('');
    let extra = '';
    if (kind === 'ad_clip' && s.issues.length) extra = `<div class="field"><label for="waIssue">גיליון</label><select id="waIssue">${s.issues.map(i => `<option value="${i.id}">גיליון ${esc(i.number)}</option>`).join('')}</select></div>`;
    if (kind === 'invoice_payment' && s.docs.length) extra = `<div class="field"><label for="waDoc">חשבונית</label><select id="waDoc">${s.docs.map(d => `<option value="${d.id}">${esc(d.doc_number)} · ${esc(money(d.total))} · ${esc(new Date(d.created_at).toLocaleDateString('he-IL'))}${d.pdf_url ? '' : ' (אין PDF)'}</option>`).join('')}</select></div>`;
    const blocked = _waKindAllowed(kind);
    const back = s.windowUntil ? `<button class="btn btn-ghost" onclick="_waRender('text')">חזרה לכתיבה חופשית</button>` : '';
    composer = `<div class="wa-picks-title">בחירת תבנית לשליחה</div>
      <div class="wa-picks">${list}</div>${extra}
      <div class="wa-compose-actions">
        <button class="btn wa-send" id="waSendBtn" onclick="waSend()" ${blocked || !s.phone ? 'disabled' : ''}>שליחת התבנית ל${esc(e.name || 'לקוח')}</button>${back}
      </div>`;
  }
  modal.innerHTML = `<div class="wa-chat">
    <div class="wa-head">
      <div class="wa-who"><b>${esc(e.name || '')}</b><span dir="ltr">${esc(s.phone || 'אין מספר בכרטיס')}</span></div>
      <button class="btn btn-sm btn-ghost" onclick="${s.type === 'customer' ? 'openCustomerCard' : 'openLeadCard'}(${s.id})">לכרטיס</button>
      <button class="btn btn-sm btn-ghost" onclick="openPage('whatsapp');document.getElementById('viewBack').classList.remove('open')">לשיחות</button>
    </div>
    ${banner}
    <div class="wa-consent">${consent}</div>
    <div class="wa-thread" id="waThread">${thread}</div>
    <input type="hidden" id="waKind" value="${esc(kind)}">
    <div class="wa-bottom">${composer}</div></div>`;
  document.getElementById('viewBack').classList.add('open');
  const th = document.getElementById('waThread'); if (th) th.scrollTop = th.scrollHeight;
}

function _waLeft(ms) {
  if (ms <= 0) return 'החלון נסגר';
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h ? 'עוד ' + h + ' שעות' : 'עוד ' + m + ' דקות';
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
      try { waBadgeRefresh(); } catch (e) { }
      waOpen(_wa.type, _wa.id);
      return;
    }
    toast('השליחה נכשלה' + (msg || (data && data.error) ? ': ' + (msg || data.error) : ''), true);
  } catch (e) { toast('שגיאה: ' + (e && e.message || e), true); }
  if (btn) btn.disabled = false;
}

/* ---------- שיחות: מקובצות לפי מספר, האחרונה קובעת ---------- */
// מחזיר שיחות של 7 הימים האחרונים. waiting = ההודעה האחרונה בשיחה היא של הלקוח.
// אצל איש מכירות ה-RLS מחזיר רק את הלקוחות והלידים שלו.
async function waConversations() {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const rows = await run(db.from('whatsapp_messages')
    .select('customer_id,lead_id,direction,from_phone,to_phone,content,kind,sent_at, customers(name,wa_opt_out_at), leads(name,wa_opt_out_at)')
    .gte('sent_at', since).order('sent_at', { ascending: false }).limit(600));
  const byPhone = new Map();
  for (const r of rows) {
    const ph = r.direction === 'in' ? r.from_phone : r.to_phone;
    const key = ph ? _waPhoneTail(ph) : (r.customer_id ? 'c' + r.customer_id : 'l' + r.lead_id);
    if (!key) continue;
    let c = byPhone.get(key);
    if (!c) { c = { key, phone: ph, last: r, lastIn: null, customer_id: null, lead_id: null, name: '', optOut: false }; byPhone.set(key, c); }
    if (!c.lastIn && r.direction === 'in') c.lastIn = r;
    if (!c.customer_id && r.customer_id) { c.customer_id = r.customer_id; c.name = r.customers ? r.customers.name : c.name; c.optOut = !!(r.customers && r.customers.wa_opt_out_at); }
    if (!c.customer_id && !c.lead_id && r.lead_id) { c.lead_id = r.lead_id; c.name = r.leads ? r.leads.name : c.name; c.optOut = !!(r.leads && r.leads.wa_opt_out_at); }
  }
  const now = Date.now();
  return [...byPhone.values()].map(c => {
    c.waiting = c.last.direction === 'in';
    c.leftMs = c.lastIn ? new Date(c.lastIn.sent_at).getTime() + 24 * 3600 * 1000 - now : 0;
    c.open = c.customer_id ? `waOpen('customer',${c.customer_id})` : c.lead_id ? `waOpen('lead',${c.lead_id})` : '';
    return c;
  });
}
async function waUnanswered() {
  if (!waOn() || !['admin', 'sales'].includes(profile.role)) return [];
  try { return (await waConversations()).filter(c => c.waiting && !c.optOut); } catch (e) { return []; }
}
async function waBadgeRefresh(list) {
  const b = document.getElementById('badge-whatsapp');
  if (!b) return;
  const n = (list || await waUnanswered()).length;
  b.textContent = n; b.classList.toggle('hidden', !n);
}

/* ---------- דף "וואטסאפ": שיחות, מותאם לטלפון ---------- */
let _waTab = 'waiting';
Pages.whatsapp = {
  title: 'וואטסאפ',
  render: async (el) => {
    const isAdmin = profile.role === 'admin';
    const switchHtml = isAdmin ? `<label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin-bottom:10px">
      <input type="checkbox" ${waOn() ? 'checked' : ''} onchange="waToggle(this.checked)" style="width:18px;height:18px">
      שליחת וואטסאפ מהמערכת פעילה (דורש את הסודות WHATSAPP_TOKEN ו-WHATSAPP_PHONE_NUMBER_ID ותבניות מאושרות ב-Meta)</label>` : '';
    if (!waOn()) { el.innerHTML = `<div class="card card-pad">${switchHtml}<p class="muted">שליחת וואטסאפ מהמערכת כבויה.</p></div>`; return; }
    let convs = [];
    try { convs = await waConversations(); } catch (e) { el.innerHTML = `<div class="card card-pad">${switchHtml}<p class="muted">טבלת ההודעות עוד לא קיימת — יש להריץ את המיגרציה whatsapp_cloud.</p></div>`; return; }
    const waiting = convs.filter(c => c.waiting && !c.optOut);
    waBadgeRefresh(waiting);
    const shown = _waTab === 'waiting' ? waiting : convs;
    const list = shown.map(c => {
      const name = c.name || 'מספר לא מזוהה';
      const tag = c.optOut ? '<span class="pill red">ביקש הסרה</span>'
        : c.leftMs > 0 ? `<span class="pill green">אפשר לענות ${esc(_waLeft(c.leftMs))}</span>`
          : '<span class="pill amber">החלון נסגר: רק תבנית</span>';
      const lastTxt = (c.last.direction === 'out' ? 'נשלח: ' : '') + String(c.last.content || '').slice(0, 120);
      const inner = `<span class="wa-av" aria-hidden="true">${esc(name.trim().charAt(0) || '?')}</span>
        <span class="wa-row-main"><span class="wa-row-top"><b>${esc(name)}</b><span class="muted">${esc(_waWhen(c.last.sent_at))}</span></span>
        <span class="wa-row-last">${esc(lastTxt)}</span><span>${tag}</span></span>`;
      return c.open ? `<button class="wa-row" onclick="${c.open}">${inner}</button>`
        : `<div class="wa-row">${inner}<span class="muted" dir="ltr" style="font-size:.75rem">${esc(c.phone || '')}</span></div>`;
    }).join('');
    el.innerHTML = `<div class="card card-pad wa-inbox">${switchHtml}
      <div class="wa-tabs" role="tablist">
        <button role="tab" aria-selected="${_waTab === 'waiting'}" class="${_waTab === 'waiting' ? 'on' : ''}" onclick="_waTab='waiting';openPage('whatsapp')">מחכות לתשובה (${waiting.length})</button>
        <button role="tab" aria-selected="${_waTab === 'all'}" class="${_waTab === 'all' ? 'on' : ''}" onclick="_waTab='all';openPage('whatsapp')">כל השיחות (${convs.length})</button>
      </div>
      <div class="wa-list">${list || `<div class="empty">${_waTab === 'waiting' ? 'אין שיחות שמחכות לתשובה' : 'אין שיחות בשבוע האחרון'}</div>`}</div>
      <p class="muted" style="font-size:.78rem;margin-top:8px">כל שיחה נשמרת גם בכרטיס הלקוח. אחרי הודעה של לקוח אפשר לענות לו חופשי במשך 24 שעות, ואחרי זה רק בתבנית.</p></div>`;
  }
};

/* ---------- קישור ישיר מהמייל: #wa=customer:12 / #wa=lead:5 / #wa=inbox ---------- */
function waDeepLink() {
  const m = /^#wa=(customer|lead|inbox)(?::(\d+))?$/.exec(location.hash || '');
  if (!m || !profile || !['admin', 'sales'].includes(profile.role)) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (m[1] === 'inbox' || !m[2]) { openPage('whatsapp'); return; }
  waOpen(m[1], Number(m[2]));
}
window.addEventListener('hashchange', () => { try { if (typeof profile !== 'undefined' && profile) waDeepLink(); } catch (e) { } });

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
