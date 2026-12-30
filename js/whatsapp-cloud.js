/* ============================================================
whatsapp-cloud.js — וואטסאפ לאנשי המכירות מהמספר של העיתון
------------------------------------------------------------
- כפתור "💬 וואטסאפ מהעיתון" בכרטיס הלקוח ובכרטיס הליד → חלון שליחה:
  בהמשך לשיחה / פנייה ראשונה (פרסומת) / גזיר אחרי פרסום / חשבונית לתשלום,
  והודעה חופשית בתוך 24 שעות מההודעה האחרונה של הלקוח.
- הסכמה להצעות בכרטיס (מתי ואיך), והסרה אוטומטית כשהלקוח עונה "הסרה".
- דף "שיחות" (וואטסאפ ומייל): שיחות השבוע, "מחכות לתשובה" למעלה, עם הזמן שנשאר לחלון. מותאם לטלפון.
- שיחה: בועות, סימון נמסר/נקרא, שדה תשובה כשהחלון פתוח, ובחירת תבנית כשהוא סגור.
- התראה: פעמון 🔔 + מונה בתפריט לשיחות שמחכות לתשובה; מייל לאיש המכירות נשלח מהשרת
  (whatsapp-webhook / email-ingest) עם קישור #wa=customer:ID שנפתח כאן (waDeepLink).
  כשהמערכת פתוחה: צליל קצר כשנכנסת הודעה חדשה, ומונה בכותרת הלשונית — "(2) ...".
- מיילים באותו חלון (settings.conv_email_enabled): כל לקוח/ליד = שיחה אחת רציפה בכל ערוץ.
  התשובה יוצאת באותו ערוץ שבו הלקוח כותב; בחירת ערוץ רק כשיש הודעות בשניהם.
  מייל = תשובה באותו שרשור (Re:), או "נושא חדש" עם קו מפריד בשיחה (conv-email-send).
- "שיחה חדשה" (מהכרטיס או ממסך השיחות): בחירת לקוח/ליד וערוץ, השלמת טלפון/מייל
  שנשמרת בכרטיס. אם כבר יש שיחה באותו ערוץ — נפתחת השיחה הקיימת.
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
const WA_EMAIL_DEFAULT_SUBJ = 'פרסום בעיתון @@PAPER_NAME@@';
const WA_CONSENT_SOURCES = ['בטלפון', 'בכתב / במייל', 'פנים אל פנים', 'בטופס באתר'];

function waOn() { return String((cache.settings || {}).whatsapp_cloud_enabled || '0') === '1'; }
function emailConvOn() { return String((cache.settings || {}).conv_email_enabled || '0') === '1'; }
function convOn() { return waOn() || emailConvOn(); }
const WA_CH_LABEL = { whatsapp: 'וואטסאפ', email: 'מייל' };
function _waCh(m) { return m && m.channel === 'email' ? 'email' : 'whatsapp'; }
function _waSubjKey(s) { return String(s || '').replace(/^\s*((re|fwd?|השב|תשובה)\s*:\s*)+/i, '').trim(); }
function _waPhoneTail(p) { return String(p || '').replace(/\D/g, '').slice(-9); }
function _waIntl(p) { let s = String(p || '').replace(/\D/g, ''); if (s.startsWith('00')) s = s.slice(2); else if (s.startsWith('0')) s = '972' + s.slice(1); return s; }
function _waWhen(ts) { if (!ts) return ''; const d = new Date(ts); return d.toLocaleDateString('he-IL') + ' ' + d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }); }

// זמן קצר לרשימה: היום → שעה, אתמול → "אתמול", אחרת → תאריך
function _waShort(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  if (diff === 1) return 'אתמול';
  if (diff < 7) return d.toLocaleDateString('he-IL', { weekday: 'long' });
  return d.toLocaleDateString('he-IL');
}
function _waDayLabel(ts) {
  const d = new Date(ts), now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return 'היום';
  if (diff === 1) return 'אתמול';
  return d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' });
}
function _waTime(ts) { return ts ? new Date(ts).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : ''; }
// סימני מסירה כמו בוואטסאפ: ✓ נשלחה, ✓✓ נמסרה, ✓✓ כחול נקראה
function _waTicks(st) {
  const label = _waStatus(st);
  if (st === 'read') return `<span class="wa-tick wa-tick-read" title="${esc(label)}" aria-label="${esc(label)}">✓✓</span>`;
  if (st === 'delivered') return `<span class="wa-tick" title="${esc(label)}" aria-label="${esc(label)}">✓✓</span>`;
  if (st === 'failed') return `<span class="wa-tick wa-tick-fail" title="${esc(label)}" aria-label="${esc(label)}">!</span>`;
  return `<span class="wa-tick" title="${esc(label)}" aria-label="${esc(label)}">✓</span>`;
}
// במחשב, כשדף השיחות פתוח — השיחה נפתחת בצד, ליד הרשימה; בטלפון — בחלון מלא
function _waPane() {
  const pane = document.getElementById('waPane');
  return pane && window.matchMedia('(min-width: 1000px)').matches ? pane : null;
}

let _wa = null; // { type, id, ent, msgs, windowUntil, issues, docs }

async function _waLoadEntity(type, id) {
  const cols = type === 'customer'
    ? 'id,name,contact_person,whatsapp,phone,email,agent_id,wa_consent_at,wa_consent_source,wa_opt_out_at'
    : 'id,name,phone,email,agent_id,wa_consent_at,wa_consent_source,wa_opt_out_at';
  const { data } = await db.from(type === 'customer' ? 'customers' : 'leads').select(cols).eq('id', id).limit(1);
  return data && data[0];
}

async function waOpen(type, id, opts) {
  opts = opts || {};
  if (!convOn()) { toast('השיחות עם לקוחות כבויות במערכת', true); return; }
  const ent = await _waLoadEntity(type, id);
  if (!ent) { toast('הכרטיס לא נמצא', true); return; }
  const phone = type === 'customer' ? (ent.whatsapp || ent.phone) : ent.phone;
  const col = type === 'customer' ? 'customer_id' : 'lead_id';
  let msgs = [];
  try { msgs = await run(db.from('whatsapp_messages').select('channel,direction,content,status,error,kind,subject,sent_at,attachment_url').eq(col, id).order('sent_at', { ascending: false }).limit(60)); } catch (e) {
    try { msgs = await run(db.from('whatsapp_messages').select('direction,content,status,error,kind,sent_at').eq(col, id).order('sent_at', { ascending: false }).limit(60)); } catch (e2) { }
  }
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
  const chans = new Set(msgs.map(_waCh));
  // הערוץ: מה שביקשו → הערוץ של ההודעה האחרונה → מה שפעיל
  let channel = opts.channel || (msgs.length ? _waCh(msgs[0]) : (waOn() ? 'whatsapp' : 'email'));
  if (channel === 'whatsapp' && !waOn()) channel = 'email';
  if (channel === 'email' && !emailConvOn()) channel = 'whatsapp';
  _wa = { type, id, ent, phone, msgs, windowUntil, issues, docs, channel, chans, newTopic: false };
  _waRender(_waFirstKind());
}
function _waFirstKind() {
  if (_wa.channel === 'email') return 'email';
  return _wa.windowUntil ? 'text' : (['offer_followup', 'ad_clip', 'invoice_payment', 'offer_first'].find(k => !_waKindAllowed(k)) || 'offer_followup');
}
function waSwitchChannel(ch) { _wa.channel = ch; _wa.newTopic = false; _waRender(_waFirstKind()); }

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
  const isEmail = s.channel === 'email';
  const modal = document.getElementById('viewModal');
  const both = waOn() && emailConvOn() && (s.chans.size > 1 || s.forcePick);
  const picker = both ? `<div class="wa-tabs" role="tablist" aria-label="ערוץ התשובה">
      <button role="tab" aria-selected="${!isEmail}" class="${!isEmail ? 'on' : ''}" onclick="waSwitchChannel('whatsapp')">וואטסאפ</button>
      <button role="tab" aria-selected="${isEmail}" class="${isEmail ? 'on' : ''}" onclick="waSwitchChannel('email')">מייל</button></div>` : '';
  const optedOut = !!e.wa_opt_out_at;
  const consent = isEmail ? '' : optedOut
    ? `<span class="pill red">ביקש הסרה ב-${esc(_waWhen(e.wa_opt_out_at))}: לא שולחים לו הודעות שיווק</span>`
    : e.wa_consent_at
      ? `<span class="pill green">הסכים להצעות ב-${esc(_waWhen(e.wa_consent_at))}${e.wa_consent_source ? ' (' + esc(e.wa_consent_source) + ')' : ''}</span>
         <button class="btn btn-sm btn-ghost" onclick="waConsentClear()">ביטול הסכמה</button>`
      : `<span class="pill amber">אין הסכמה להצעות</span>
         <label class="wa-sr" for="waConsentSrc">איך ניתנה ההסכמה</label>
         <select id="waConsentSrc" style="width:auto">${WA_CONSENT_SOURCES.map(x => `<option>${esc(x)}</option>`).join('')}</select>
         <button class="btn btn-sm" onclick="waConsentSet()">הלקוח הסכים</button>`;
  const left = s.windowUntil ? s.windowUntil.getTime() - Date.now() : 0;
  const banner = isEmail
    ? `<div class="wa-banner wa-mail">שיחה במייל: אפשר לענות תמיד${e.email ? '' : '. אין כתובת מייל בכרטיס.'}</div>`
    : s.windowUntil && left > 0
      ? `<div class="wa-banner wa-open">אפשר לכתוב חופשי עד ${esc(_waWhen(s.windowUntil))} (${esc(_waLeft(left))})</div>`
      : `<div class="wa-banner wa-closed">${s.msgs.some(m => m.direction === 'in' && _waCh(m) === 'whatsapp') ? 'עברו 24 שעות מההודעה האחרונה של הלקוח. ' : ''}אפשר לשלוח רק תבנית מאושרת.</div>`;
  // ציר אחד לשני הערוצים; במייל — קו מפריד כשהנושא מתחלף
  let lastSubj = null, lastDay = null;
  const showCh = s.chans.size > 1;
  setTimeout(_waAttsThumbs, 0);
  const thread = s.msgs.length ? s.msgs.slice().reverse().map(m => {
    const out = m.direction === 'out', ch = _waCh(m);
    let sep = '';
    const dk = new Date(m.sent_at).toDateString();
    if (dk !== lastDay) { sep += `<div class="wa-day"><span>${esc(_waDayLabel(m.sent_at))}</span></div>`; lastDay = dk; }
    if (ch === 'email') {
      const k = _waSubjKey(m.subject);
      if (k !== lastSubj) { sep += `<div class="wa-sep"><span>נושא: ${esc(k || '(בלי נושא)')} · ${esc(new Date(m.sent_at).toLocaleDateString('he-IL'))}</span></div>`; lastSubj = k; }
    }
    const tag = ch === 'email' ? `<div class="wa-tpl wa-tpl-mail">${showCh ? 'מייל · ' : ''}${esc(m.subject || '')}</div>`
      : (out && m.kind && m.kind !== 'text' && WA_KINDS[m.kind]) ? `<div class="wa-tpl">${showCh ? 'וואטסאפ · ' : ''}תבנית: ${esc(WA_KINDS[m.kind].label)}</div>`
        : showCh ? '<div class="wa-tpl">וואטסאפ</div>' : '';
    return `${sep}<div class="wa-msg ${out ? 'wa-out' : 'wa-in'}${ch === 'email' ? ' wa-email' : ''}">${tag}<div class="wa-txt">${_waLinkify(m.content || '')}</div>${_waAttsHtml(m.attachment_url)}
      <div class="wa-meta">${m.error ? `<span class="wa-err">${esc(m.error)}</span>` : ''}<span>${esc(_waTime(m.sent_at))}</span>${out ? _waTicks(m.status) : ''}</div></div>`;
  }).join('') : '<div class="wa-empty-thread">עוד אין הודעות עם הכרטיס הזה.<br>ההודעה הראשונה פותחת את השיחה.</div>';
  let composer;
  if (isEmail) {
    const lastMail = s.msgs.find(m => _waCh(m) === 'email');
    const newTopic = s.newTopic || !lastMail;
    const subj = newTopic ? WA_EMAIL_DEFAULT_SUBJ : (/^\s*re\s*:/i.test(lastMail.subject || '') ? lastMail.subject : 'Re: ' + (lastMail.subject || ''));
    const tpls = (typeof _commTemplate === 'function') ? ['thanks', 'payment', 'ad_ok'].map(k => `<button class="btn btn-sm btn-ghost" onclick="waEmailTpl('${k}')">${esc({ thanks: 'תודה', payment: 'תזכורת תשלום', ad_ok: 'אישור מודעה' }[k])}</button>`).join('') : '';
    composer = `${!e.email ? `<div class="field"><label for="waEmailAddr">כתובת מייל (תישמר בכרטיס)</label><input id="waEmailAddr" type="email" dir="ltr" placeholder="name@example.com"></div>` : `<div class="muted" style="font-size:.8rem">התשובה יוצאת במייל אל <b dir="ltr">${esc(e.email)}</b>.</div>`}
      <div class="field"><label for="waSubj">נושא${newTopic ? '' : ' (תשובה באותו שרשור)'}</label><input id="waSubj" value="${esc(subj)}" ${newTopic ? '' : 'readonly'}></div>
      ${lastMail ? `<label style="display:inline-flex;gap:6px;align-items:center;font-size:.85rem;cursor:pointer;width:auto"><input type="checkbox" ${newTopic ? 'checked' : ''} onchange="_wa.newTopic=this.checked;_waRender('email')"> נושא חדש</label>` : ''}
      ${tpls ? `<div class="wa-chips">${tpls}</div>` : ''}
      <div class="wa-compose">
        <label class="wa-sr" for="waText">המייל ל${esc(e.name || 'לקוח')}</label>
        <textarea id="waText" rows="3" placeholder="כתוב את המייל..."></textarea>
        <button class="btn wa-send wa-send-mail" id="waSendBtn" onclick="waSendEmail()">שליחה במייל</button>
      </div>`;
  } else if (kind === 'text') {
    const chips = ['ad_clip', 'invoice_payment'].filter(k => !_waKindAllowed(k))
      .map(k => `<button class="btn btn-sm btn-ghost" onclick="_waRender('${k}')">${esc(WA_KINDS[k].label)}</button>`).join('');
    composer = `${chips ? `<div class="wa-chips">${chips}</div>` : ''}
      <div class="wa-compose">
        <label class="wa-sr" for="waText">תשובה ל${esc(e.name || 'לקוח')}</label>
        <textarea id="waText" rows="2" placeholder="כתוב תשובה..."></textarea>
        <button class="btn wa-send" id="waSendBtn" onclick="waSend()" ${s.phone ? '' : 'disabled'}>שליחה</button>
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
    const phoneField = s.phone ? '' : `<div class="field"><label for="waPhoneAddr">מספר וואטסאפ (יישמר בכרטיס)</label><input id="waPhoneAddr" type="tel" dir="ltr" placeholder="050-0000000"></div>`;
    composer = `${phoneField}<div class="wa-picks-title">בחירת תבנית לשליחה</div>
      <div class="wa-picks">${list}</div>${extra}
      <div class="wa-compose-actions">
        <button class="btn wa-send" id="waSendBtn" onclick="waSend()" ${blocked ? 'disabled' : ''}>שליחת התבנית ל${esc(e.name || 'לקוח')}</button>${back}
      </div>`;
  }
  const pane = _waPane();
  const host = pane || modal;
  const initial = esc(String(e.name || '?').trim().charAt(0) || '?');
  host.innerHTML = `<div class="wa-chat${pane ? ' wa-in-pane' : ''}">
    <div class="wa-head">
      <span class="wa-av wa-av-${isEmail ? 'email' : 'whatsapp'}" aria-hidden="true">${initial}</span>
      <div class="wa-who"><b>${esc(e.name || '')}</b><span><span class="wa-ch wa-ch-${s.channel}">${WA_CH_LABEL[s.channel]}</span> <span dir="ltr">${esc(isEmail ? (e.email || 'אין מייל בכרטיס') : (s.phone || 'אין מספר בכרטיס'))}</span></span></div>
      <button class="btn btn-sm btn-ghost" onclick="${s.type === 'customer' ? 'openCustomerCard' : 'openLeadCard'}(${s.id})">לכרטיס</button>
      ${pane ? '' : `<button class="btn btn-sm btn-ghost" onclick="openPage('whatsapp');document.getElementById('viewBack').classList.remove('open')">לשיחות</button>`}
    </div>
    ${picker}${banner}
    ${consent ? `<div class="wa-consent">${consent}</div>` : ''}
    <div class="wa-thread" id="waThread">${thread}</div>
    <input type="hidden" id="waKind" value="${esc(kind)}">
    <div class="wa-bottom">${composer}</div></div>`;
  if (pane) {
    document.querySelectorAll('.wa-row.active').forEach(r => r.classList.remove('active'));
    const row = document.querySelector(`.wa-row[data-key="${s.type === 'customer' ? 'c' : 'l'}${s.id}"]`);
    if (row) row.classList.add('active');
  } else document.getElementById('viewBack').classList.add('open');
  const th = document.getElementById('waThread'); if (th) th.scrollTop = th.scrollHeight;
}

function waEmailTpl(key) {
  const c = { name: _wa.ent.name, contact_person: _wa.ent.contact_person };
  const t = _commTemplate(key, c);
  const ta = document.getElementById('waText'); if (ta) ta.value = t.body || '';
  const sj = document.getElementById('waSubj'); if (sj && !sj.readOnly && (!sj.value || sj.value === WA_EMAIL_DEFAULT_SUBJ)) sj.value = t.subject || sj.value;
}

// כתובת/מספר שהוזנו בשיחה — נשמרים בכרטיס לפני השליחה
async function _waSaveContact(field, value) {
  const table = _wa.type === 'customer' ? 'customers' : 'leads';
  const patch = {}; patch[field] = value;
  await run(db.from(table).update(patch).eq('id', _wa.id));
  _wa.ent[field] = value;
  try { await addInteraction(_wa.type, _wa.id, (field === 'email' ? '✉️ נוספה כתובת מייל: ' : '📱 נוסף מספר טלפון: ') + value); } catch (e) { }
}

async function waSendEmail() {
  const ta = document.getElementById('waText');
  const text = String((ta || {}).value || '').trim();
  if (!text) { toast('המייל ריק', true); return; }
  const addr = document.getElementById('waEmailAddr');
  if (addr) {
    const v = String(addr.value || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { toast('כתובת מייל לא תקינה', true); return; }
    try { await _waSaveContact('email', v); } catch (e) { toast('לא הצלחתי לשמור את המייל בכרטיס', true); return; }
  }
  const newTopic = _wa.newTopic || !_wa.msgs.some(m => _waCh(m) === 'email');
  // מייל ראשון בלי נושא: לא חוסמים (אנשי מכירות פספסו את השדה ונתקעו) — נושא ברירת מחדל
  const subject = String((document.getElementById('waSubj') || {}).value || '').trim() || (newTopic ? WA_EMAIL_DEFAULT_SUBJ : '');
  const body = { text, subject, new_topic: newTopic };
  body[_wa.type === 'customer' ? 'customer_id' : 'lead_id'] = _wa.id;
  const btn = document.getElementById('waSendBtn'); if (btn) btn.disabled = true;
  toast('שולח...');
  try {
    const { data, error } = await db.functions.invoke('conv-email-send', { body });
    let msg = '';
    if (error) { try { const j = await error.context.json(); msg = j.error || ''; } catch (e) { } }
    if (!error && data && data.ok) {
      try { await addInteraction(_wa.type, _wa.id, '📧 נשלח מייל מהשיחות: ' + (data.subject || subject)); } catch (e) { }
      toast('✅ המייל נשלח');
      try { waBadgeRefresh(); } catch (e) { }
      await waOpen(_wa.type, _wa.id, { channel: 'email' });
      _waListRefresh();
      return;
    }
    toast('השליחה נכשלה' + (msg || (data && data.error) ? ': ' + (msg || data.error) : ''), true);
  } catch (e) { toast('שגיאה: ' + (e && e.message || e), true); }
  if (btn) btn.disabled = false;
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
  const ph = document.getElementById('waPhoneAddr');
  if (ph) {
    const v = String(ph.value || '').trim();
    if (String(v).replace(/\D/g, '').length < 9) { toast('מספר טלפון לא תקין', true); return; }
    try { await _waSaveContact(_wa.type === 'customer' ? 'whatsapp' : 'phone', v); _wa.phone = v; } catch (e) { toast('לא הצלחתי לשמור את המספר בכרטיס', true); return; }
  }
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
      await waOpen(_wa.type, _wa.id);
      _waListRefresh();
      return;
    }
    toast('השליחה נכשלה' + (msg || (data && data.error) ? ': ' + (msg || data.error) : ''), true);
  } catch (e) { toast('שגיאה: ' + (e && e.message || e), true); }
  if (btn) btn.disabled = false;
}

/* ---------- שיחות: אחת לכל לקוח/ליד, האחרונה קובעת ---------- */
// שיחות של 7 הימים האחרונים, בשני הערוצים. waiting = ההודעה האחרונה היא של הלקוח.
// אצל איש מכירות ה-RLS מחזיר רק את הלקוחות והלידים שלו.
async function waConversations() {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  let rows;
  try {
    rows = await run(db.from('whatsapp_messages')
      .select('channel,customer_id,lead_id,direction,from_phone,to_phone,from_email,content,subject,kind,sent_at, customers(name,wa_opt_out_at), leads(name,wa_opt_out_at)')
      .gte('sent_at', since).order('sent_at', { ascending: false }).limit(800));
  } catch (e) { // לפני מיגרציית המיילים
    rows = await run(db.from('whatsapp_messages')
      .select('customer_id,lead_id,direction,from_phone,to_phone,content,kind,sent_at, customers(name,wa_opt_out_at), leads(name,wa_opt_out_at)')
      .gte('sent_at', since).order('sent_at', { ascending: false }).limit(800));
  }
  const byKey = new Map();
  for (const r of rows) {
    const ch = _waCh(r);
    const ph = r.direction === 'in' ? r.from_phone : r.to_phone;
    const key = r.customer_id ? 'c' + r.customer_id : r.lead_id ? 'l' + r.lead_id : ch === 'email' ? 'e' + (r.from_email || '') : 'p' + _waPhoneTail(ph);
    if (key.length < 2) continue;
    let c = byKey.get(key);
    if (!c) {
      c = { key, phone: ph, email: r.from_email || '', last: r, lastWaIn: null, chans: new Set(), customer_id: r.customer_id || null, lead_id: r.customer_id ? null : (r.lead_id || null), name: '', optOut: false };
      if (r.customers) { c.name = r.customers.name; c.optOut = !!r.customers.wa_opt_out_at; }
      else if (r.leads) { c.name = r.leads.name; c.optOut = !!r.leads.wa_opt_out_at; }
      byKey.set(key, c);
    }
    c.chans.add(ch);
    if (!c.lastWaIn && ch === 'whatsapp' && r.direction === 'in') c.lastWaIn = r;
  }
  const now = Date.now();
  return [...byKey.values()].map(c => {
    c.channel = _waCh(c.last);
    c.waiting = c.last.direction === 'in';
    c.leftMs = c.lastWaIn ? new Date(c.lastWaIn.sent_at).getTime() + 24 * 3600 * 1000 - now : 0;
    c.open = c.customer_id ? `waOpen('customer',${c.customer_id})` : c.lead_id ? `waOpen('lead',${c.lead_id})` : '';
    c.etype = c.customer_id ? 'customer' : c.lead_id ? 'lead' : '';
    c.eid = c.customer_id || c.lead_id || 0;
    return c;
  });
}
async function waUnanswered() {
  if (!convOn() || !['admin', 'sales'].includes(profile.role)) return [];
  try { return (await waConversations()).filter(c => c.waiting && !(c.optOut && c.channel === 'whatsapp')); } catch (e) { return []; }
}
async function waBadgeRefresh(list) {
  const n = (list || await waUnanswered()).length;
  const b = document.getElementById('badge-whatsapp');
  if (b) { b.textContent = n; b.classList.toggle('hidden', !n); }
  _convTitle(n);
  return n;
}

/* ---------- צליל ומונה בכותרת הלשונית (כשהמערכת פתוחה) ---------- */
let _convBaseTitle = null, _convLastCount = null, _convTimer = null;
function _convTitle(n) {
  if (_convBaseTitle === null) _convBaseTitle = document.title.replace(/^\(\d+\)\s*/, '');
  document.title = (n ? '(' + n + ') ' : '') + _convBaseTitle;
}
function _convBeep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
    const ctx = new Ctx(), o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.4);
    o.onended = () => { try { ctx.close(); } catch (e) { } };
  } catch (e) { }
}
async function convWatchTick() {
  if (!convOn() || !profile || !['admin', 'sales'].includes(profile.role)) return;
  const list = await waUnanswered();
  const n = await waBadgeRefresh(list);
  if (_convLastCount !== null && n > _convLastCount) { _convBeep(); _waListRefresh(); }
  _convLastCount = n;
}
function convWatchInit() {
  if (_convTimer) clearInterval(_convTimer);
  if (!convOn() || !profile || !['admin', 'sales'].includes(profile.role)) return;
  convWatchTick();
  _convTimer = setInterval(convWatchTick, 90 * 1000);
}

/* ---------- דף "שיחות": שני הערוצים (וואטסאפ ומייל), מותאם לטלפון ---------- */
// במחשב: רשימה בצד ושיחה פתוחה לידה. בטלפון: רשימה, ולחיצה פותחת את השיחה במסך מלא.
let _waTab = 'waiting', _waQ = '', _waConvs = [];
function _waRowHtml(c) {
  const name = c.name || (c.channel === 'email' ? c.email : '') || 'מספר לא מזוהה';
  const chPills = [...c.chans].map(ch => `<span class="wa-ch wa-ch-${ch}">${WA_CH_LABEL[ch]}</span>`).join('');
  const tag = c.channel === 'email' ? ''
    : c.optOut ? '<span class="pill red">ביקש הסרה</span>'
      : c.leftMs > 0 ? `<span class="pill green">${esc(_waLeft(c.leftMs))} לענות</span>`
        : '<span class="pill amber">רק תבנית</span>';
  const lastTxt = (c.last.direction === 'out' ? 'את/ה: ' : '') + (c.channel === 'email' && c.last.subject ? c.last.subject + ' · ' : '') + String(c.last.content || '').slice(0, 120);
  const waitingDot = c.waiting && !(c.optOut && c.channel === 'whatsapp') ? '<span class="wa-dot" aria-label="מחכה לתשובה"></span>' : '';
  const inner = `<span class="wa-av wa-av-${c.channel}" aria-hidden="true">${esc(String(name).trim().charAt(0) || '?')}</span>
    <span class="wa-row-main"><span class="wa-row-top"><b>${esc(name)}</b><span class="wa-row-time${waitingDot ? ' on' : ''}">${esc(_waShort(c.last.sent_at))}</span></span>
    <span class="wa-row-mid"><span class="wa-row-last">${esc(lastTxt)}</span>${waitingDot}</span><span class="wa-row-tags">${chPills}${tag}</span></span>`;
  const key = c.customer_id ? 'c' + c.customer_id : c.lead_id ? 'l' + c.lead_id : '';
  const active = _wa && key && key === (_wa.type === 'customer' ? 'c' : 'l') + _wa.id && _waPane() ? ' active' : '';
  return c.open ? `<button class="wa-row${active}" data-key="${key}" onclick="${c.open}">${inner}</button>`
    : `<div class="wa-row">${inner}<span class="muted" dir="ltr" style="font-size:.75rem">${esc(c.phone || c.email || '')}</span></div>`;
}
function _waListHtml() {
  const waiting = _waConvs.filter(c => c.waiting && !(c.optOut && c.channel === 'whatsapp'));
  let shown = _waTab === 'waiting' ? waiting : _waConvs;
  const q = _waQ.trim().toLowerCase();
  if (q) shown = shown.filter(c => [c.name, c.email, c.phone].some(v => String(v || '').toLowerCase().includes(q)));
  return shown.map(_waRowHtml).join('') || `<div class="empty">${q ? 'לא נמצאו שיחות' : _waTab === 'waiting' ? 'אין שיחות שמחכות לתשובה' : 'אין שיחות בשבוע האחרון'}</div>`;
}
function _waTabsHtml() {
  const waitingN = _waConvs.filter(c => c.waiting && !(c.optOut && c.channel === 'whatsapp')).length;
  return `<button role="tab" aria-selected="${_waTab === 'waiting'}" class="${_waTab === 'waiting' ? 'on' : ''}" onclick="_waSetTab('waiting')">מחכות לתשובה${waitingN ? ` <span class="wa-count">${waitingN}</span>` : ''}</button>
    <button role="tab" aria-selected="${_waTab === 'all'}" class="${_waTab === 'all' ? 'on' : ''}" onclick="_waSetTab('all')">כל השיחות (${_waConvs.length})</button>`;
}
function _waSetTab(t) { _waTab = t; _waPaintList(); }
function waListSearch(v) { _waQ = v || ''; const box = document.getElementById('waListBox'); if (box) box.innerHTML = _waListHtml(); }
function _waPaintList() {
  const box = document.getElementById('waListBox'), tabs = document.getElementById('waTabs');
  if (box) box.innerHTML = _waListHtml();
  if (tabs) tabs.innerHTML = _waTabsHtml();
}
// אחרי שליחה, ובכל בדיקה תקופתית: מרעננים רק את הרשימה, בלי לסגור את השיחה הפתוחה
async function _waListRefresh() {
  if (!document.getElementById('waListBox')) return;
  try { _waConvs = await waConversations(); } catch (e) { return; }
  _waPaintList();
  waBadgeRefresh(_waConvs.filter(c => c.waiting && !(c.optOut && c.channel === 'whatsapp')));
}
Pages.whatsapp = {
  title: 'שיחות',
  render: async (el) => {
    const isAdmin = profile.role === 'admin';
    const switchHtml = isAdmin ? `<details class="wa-settings"><summary>הגדרות ערוצים</summary>
      <label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin:8px 0">
        <input type="checkbox" ${waOn() ? 'checked' : ''} onchange="waToggle(this.checked)" style="width:18px;height:18px">
        וואטסאפ מהמערכת פעיל (דורש את הסודות WHATSAPP_TOKEN ו-WHATSAPP_PHONE_NUMBER_ID ותבניות מאושרות ב-Meta)</label>
      <label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin:8px 0">
        <input type="checkbox" ${emailConvOn() ? 'checked' : ''} onchange="waEmailToggle(this.checked)" style="width:18px;height:18px">
        מיילים בשיחות פעילים (דורש את הסקריפט בתיבת המייל המשותפת והסוד EMAIL_INGEST_TOKEN)</label>
      ${(cache.settings || {}).conv_email_mailbox ? `<div class="muted" style="font-size:.8rem">תיבת המייל של השיחות: <b dir="ltr">${esc(cache.settings.conv_email_mailbox)}</b></div>` : ''}
      </details>` : '';
    if (!convOn()) { el.innerHTML = `<div class="card card-pad">${switchHtml}<p class="muted">השיחות עם לקוחות כבויות במערכת.</p></div>`; return; }
    try { _waConvs = await waConversations(); } catch (e) { el.innerHTML = `<div class="card card-pad">${switchHtml}<p class="muted">טבלת ההודעות עוד לא קיימת — יש להריץ את המיגרציה whatsapp_cloud.</p></div>`; return; }
    waBadgeRefresh(_waConvs.filter(c => c.waiting && !(c.optOut && c.channel === 'whatsapp')));
    el.innerHTML = `<div class="wa-layout">
      <aside class="card wa-side">
        ${switchHtml}
        <div class="wa-side-head">
          <b>שיחות עם לקוחות</b>
          <button class="btn btn-sm" onclick="waNewConv()">+ שיחה חדשה</button>
        </div>
        <label class="wa-sr" for="waSearch">חיפוש שיחה</label>
        <input id="waSearch" class="wa-search" type="search" placeholder="חיפוש לפי שם, טלפון או מייל" value="${esc(_waQ)}" oninput="waListSearch(this.value)">
        <div class="wa-tabs" role="tablist" id="waTabs">${_waTabsHtml()}</div>
        <div class="wa-list" id="waListBox">${_waListHtml()}</div>
        <p class="wa-foot">התשובה יוצאת באותו ערוץ שבו הלקוח כותב. בוואטסאפ אפשר לענות חופשי 24 שעות מההודעה של הלקוח, ואחרי זה רק בתבנית. כל שיחה נשמרת גם בכרטיס.</p>
      </aside>
      <section class="card wa-pane" id="waPane" aria-live="polite">
        <div class="wa-pane-empty"><div class="wa-pane-icon" aria-hidden="true">💬</div><b>בחרו שיחה מהרשימה</b><span>השיחה תיפתח כאן, ואפשר לענות בלי לצאת מהמסך.</span></div>
      </section>
    </div>`;
    // במחשב: פותחים מיד את השיחה הראשונה שמחכה לתשובה
    if (_waPane()) {
      const first = _waConvs.find(c => c.open && c.waiting && !(c.optOut && c.channel === 'whatsapp'));
      if (first) { try { await waOpen(first.etype, first.eid); } catch (e) { } }
    }
  }
};

/* ---------- שיחה חדשה: מהכרטיס או ממסך השיחות ---------- */
// אם כבר יש שיחה עם הלקוח בערוץ שנבחר — נפתחת השיחה הקיימת (שיחה אחת רציפה לכל ערוץ)
let _waNew = null;
async function waStart(type, id) {
  if (!convOn()) { toast('השיחות עם לקוחות כבויות במערכת', true); return; }
  const col = type === 'customer' ? 'customer_id' : 'lead_id';
  let has = [];
  try { has = await run(db.from('whatsapp_messages').select('id').eq(col, id).limit(1)); } catch (e) { }
  if (has.length) return waOpen(type, id);
  return waNewConv(type, id);
}
async function waNewConv(type, id) {
  _waNew = { type: type || null, id: id || null, name: '', results: [] };
  if (type && id) { const ent = await _waLoadEntity(type, id); _waNew.name = ent ? ent.name : ''; }
  _waNewRender();
}
function _waNewRender() {
  const n = _waNew, modal = document.getElementById('viewModal');
  const chans = [waOn() ? 'whatsapp' : null, emailConvOn() ? 'email' : null].filter(Boolean);
  const pick = n.id ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>${esc(n.name || '')}</b>
      <span class="muted">${n.type === 'customer' ? 'לקוח' : 'ליד'}</span>
      ${n.fixed ? '' : '<button class="btn btn-sm btn-ghost" onclick="_waNew.id=null;_waNewRender()">החלפה</button>'}</div>`
    : `<div class="field"><label for="waNewQ">לקוח או ליד</label><input id="waNewQ" placeholder="שם, טלפון או מייל" oninput="waNewSearch(this.value)" autocomplete="off"></div>
       <div class="wa-list">${n.results.map((r, i) => `<button class="wa-row" onclick="waNewPick(${i})"><span class="wa-row-main"><b>${esc(r.name)}</b>
         <span class="muted" style="font-size:.8rem">${r.type === 'customer' ? 'לקוח' : 'ליד'}${r.phone ? ' · <span dir="ltr">' + esc(r.phone) + '</span>' : ''}${r.email ? ' · <span dir="ltr">' + esc(r.email) + '</span>' : ''}</span></span></button>`).join('')}</div>`;
  modal.innerHTML = `<h3>שיחה חדשה</h3>
    ${pick}
    ${n.id ? `<div class="field" style="margin-top:10px"><span style="font-weight:600">איך הלקוח ביקש להמשיך?</span>
      <div class="wa-tabs" style="margin-top:6px">${chans.map(ch => `<button onclick="waNewGo('${ch}')">${ch === 'email' ? 'במייל' : 'בוואטסאפ'}</button>`).join('')}</div></div>
      <p class="muted" style="font-size:.8rem">אם כבר יש שיחה בערוץ הזה, היא תיפתח ותמשיך מאותה נקודה. בוואטסאפ ההודעה הראשונה יוצאת בתבנית "בהמשך לשיחה". אם חסרים מספר או מייל, אפשר להוסיף אותם בשיחה והם יישמרו בכרטיס.</p>` : ''}
    <div class="m-actions"><button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button></div>`;
  document.getElementById('viewBack').classList.add('open');
  const q = document.getElementById('waNewQ'); if (q) { q.value = n.q || ''; q.focus(); }
}
let _waNewT = null;
function waNewSearch(q) {
  _waNew.q = q;
  clearTimeout(_waNewT);
  _waNewT = setTimeout(async () => {
    const t = String(q || '').trim().replace(/[,()%*]/g, '');
    if (t.length < 2) { _waNew.results = []; _waNewRender(); return; }
    const f = ['name', 'phone', 'email'].map(c => c + '.ilike.%' + t + '%').join(',');
    let cs = [], ls = [];
    try { cs = await run(db.from('customers').select('id,name,phone,email').or(f).limit(8)); } catch (e) { }
    try { ls = await run(db.from('leads').select('id,name,phone,email').or(f).not('status', 'in', '("won","lost")').limit(8)); } catch (e) { }
    _waNew.results = cs.map(r => ({ ...r, type: 'customer' })).concat(ls.map(r => ({ ...r, type: 'lead' })));
    _waNewRender();
  }, 300);
}
function waNewPick(i) { const r = _waNew.results[i]; if (!r) return; _waNew.type = r.type; _waNew.id = r.id; _waNew.name = r.name; _waNewRender(); }
function waNewGo(ch) { if (!_waNew || !_waNew.id) return; waOpen(_waNew.type, _waNew.id, { channel: ch }); }

/* ---------- קישור ישיר מהמייל: #wa=customer:12 / #wa=lead:5 / #wa=inbox ---------- */
function waDeepLink() {
  try { convWatchInit(); } catch (e) { }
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
  convWatchInit();
  openPage('whatsapp');
}
async function waEmailToggle(on) {
  await run(db.from('settings').upsert({ key: 'conv_email_enabled', value: on ? '1' : '0' }));
  cache.settings.conv_email_enabled = on ? '1' : '0';
  toast(on ? 'מיילים בשיחות הופעלו' : 'מיילים בשיחות כובו');
  convWatchInit();
  openPage('whatsapp');
}

/* ---------- כפתורים בכרטיס הלקוח ובכרטיס הליד ---------- */
(function () {
  const origC = window.openCustomerCard;
  if (typeof origC === 'function' && !origC._waWrapped) {
    const wrapped = async function (id) {
      const r = await origC.apply(this, arguments);
      try {
        if (convOn() && ['admin', 'sales'].includes(profile.role) && !document.getElementById('waBtn')) {
          const menu = document.getElementById('ccMoreMenu');
          const html = `<button id="waBtn" class="btn btn-sm btn-ghost" onclick="waStart('customer',${id})">💬 שיחה עם הלקוח</button>`;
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
        if (convOn() && ['admin', 'sales'].includes(profile.role) && !document.getElementById('waLeadBtn')) {
          const acts = document.querySelector('#viewModal .m-actions');
          const html = `<button id="waLeadBtn" class="btn btn-sm btn-ghost" onclick="waStart('lead',${id})">💬 שיחה עם הליד</button>`;
          if (acts) acts.insertAdjacentHTML('beforeend', html);
        }
      } catch (e) { console.error('wa lead btn', e); }
      return r;
    };
    wrappedL._waWrapped = true;
    window.openLeadCard = wrappedL;
  }
})();

/* קבצים שהלקוח שלח (וואטסאפ / מייל) — נשמרים ב-ad-files/conv/ ע"י whatsapp-webhook / email-ingest.
   attachment_url = JSON [{path,name,mime}]. תמונה מוצגת כתמונה קטנה, כל השאר כקישור. */
function _waAttsList(v) {
  if (!v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a.filter(x => x && (x.path || x.too_big)) : []; } catch (e) { return []; }
}
function _waAttsHtml(v) {
  const list = _waAttsList(v);
  if (!list.length) return '';
  return '<div class="wa-atts" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">' + list.map(a => {
    if (a.too_big || !a.path) {
      const mb = a.size ? ' (' + Math.round(a.size / 1048576) + 'MB)' : '';
      const how = a.src === 'email' ? 'הקובץ נמצא במייל עצמו בתיבת העיתון' : 'בקש מהלקוח לשלוח אותו כקישור (דרייב / WeTransfer) או במייל';
      return `<span class="muted" style="font-size:.8rem;border:1px dashed var(--line);border-radius:8px;padding:4px 8px">📎 ${esc(a.name || 'קובץ')}${mb} — לא נשמר (גדול מדי). ${how}</span>`;
    }
    const img = /^image\//.test(a.mime || '');
    return img
      ? `<a href="#" onclick="event.preventDefault();_waAttOpen('${esc(a.path)}')" title="${esc(a.name || '')}"><img data-wa-att="${esc(a.path)}" alt="${esc(a.name || 'תמונה')}" style="max-width:220px;max-height:180px;border-radius:8px;border:1px solid var(--line);background:#fff;min-width:60px;min-height:40px"></a>`
      : `<button type="button" class="btn btn-sm btn-ghost" onclick="_waAttOpen('${esc(a.path)}')">📎 ${esc(a.name || 'קובץ')}</button>`;
  }).join('') + '</div>';
}
async function _waAttUrl(path) {
  const { data, error } = await db.storage.from('ad-files').createSignedUrl(path, 3600);
  return error || !data ? null : data.signedUrl;
}
async function _waAttOpen(path) {
  const u = await _waAttUrl(path);
  if (!u) { toast('הקובץ לא נמצא', true); return; }
  window.open(u, '_blank', 'noopener');
}
async function _waAttsThumbs() {
  for (const el of document.querySelectorAll('img[data-wa-att]')) {
    if (el.src) continue;
    const u = await _waAttUrl(el.getAttribute('data-wa-att'));
    if (u) el.src = u; else el.replaceWith(document.createTextNode('[התמונה לא נמצאה]'));
  }
}
/* קישורים בהודעה (דרייב, WeTransfer, Dropbox...) — לחיצים, נפתחים בלשונית חדשה */
function _waLinkify(t) {
  return esc(t).replace(/(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer" style="word-break:break-all">${u}</a>`);
}
