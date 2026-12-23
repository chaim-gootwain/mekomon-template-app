/* ============================================================
invoices.js — הפקת חשבוניות דרך EZcount
------------------------------------------------------------
- מוזרק לכרטיס הלקוח בלי לגעת בקוד הקיים (עטיפת openCustomerCard)
- מאחורי דגל: settings.ezcount_enabled ('0' כברירת מחדל)
- טופס מרובה-שורות · שורה אוטומטית (גיליון+תאריך) · "סיכום חודש"
- המספור תמיד אצל EZcount; אנחנו רק שולחים ושומרים תוצאה
============================================================ */

'use strict';

function invoicesOn() { return String((cache.settings || {}).ezcount_enabled || '0') === '1'; }
function invMode() { return (cache.settings || {}).ezcount_mode === 'production' ? 'אמיתי' : 'בדיקה'; }

const DOC_KIND_HE = {
  proforma: 'חשבון עסקה', tax_invoice: 'חשבונית מס',
  invoice_receipt: 'חשבונית מס-קבלה', receipt: 'קבלה', credit: 'חשבונית זיכוי',
};
const INV_PAY_METHODS = [
  { v: 'cash', t: 'מזומן' }, { v: 'check', t: 'צ׳ק' }, { v: 'transfer', t: 'העברה' },
  { v: 'bit', t: 'ביט' }, { v: 'paybox', t: 'פייבוקס' }, { v: 'credit', t: 'אשראי' },
];
/* רשימת הבנקים בישראל — לתפריט הבחירה בפרטי צ׳ק (גם במסך וגם בבוט) */
const INV_BANKS = [
  'בנק הפועלים', 'בנק לאומי', 'בנק דיסקונט', 'בנק מזרחי-טפחות', 'הבנק הבינלאומי',
  'בנק ירושלים', 'בנק יהב', 'בנק מסד', 'מרכנתיל דיסקונט', 'בנק אוצר החייל',
  'בנק הדואר', 'וואן זירו (One Zero)',
];

function invEnsureStyles() {
  if (document.getElementById('invFxStyles')) return;
  const s = document.createElement('style');
  s.id = 'invFxStyles';
  s.textContent = `
  .inv-panel{margin-top:16px;border:1px solid var(--line,#e5e7eb);border-radius:14px;padding:14px;background:#fbfdff}
  .inv-head{font-weight:800;color:@@COLOR_BRAND@@;margin-bottom:8px}
  .inv-banner{background:#fff7e6;border:1px solid #ffe0a3;border-radius:10px;padding:10px 12px;margin-bottom:8px;
    display:flex;align-items:center;gap:10px;flex-wrap:wrap;color:#8a5a00}
  .inv-ov{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;
    background:rgba(17,20,40,.55);backdrop-filter:blur(2px);padding:16px;overflow:auto}
  .inv-box{background:#fff;border-radius:16px;max-width:640px;width:100%;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:92vh;overflow:auto}
  .inv-box h3{margin:0 0 12px;color:@@COLOR_BRAND@@}
  .inv-line{display:grid;grid-template-columns:1fr 60px 84px 62px 30px;gap:6px;align-items:center;margin-bottom:6px}
  .inv-line input{padding:6px 8px;border:1px solid var(--line,#e5e7eb);border-radius:8px;width:100%}
  .inv-line .rm{cursor:pointer;color:#c0392b;font-weight:900;text-align:center}
  .inv-lh{display:grid;grid-template-columns:1fr 60px 84px 62px 30px;gap:6px;font-size:.75rem;color:#8890a6;margin-bottom:4px}
  .inv-total{font-weight:800;color:#1c2438;margin:10px 0}
  `;
  document.head.appendChild(s);
}

/* מסמכים שזוכו: מספר מסמך מקורי → מספר חשבונית הזיכוי. מזוהה מהערת הזיכוי
   ("זיכוי למסמך N") או משורת הפריט ("ביטול / זיכוי — … N") שנשמרו ב-raw._sent */
function _invCreditedMap(docs) {
  const map = {};
  (docs || []).forEach(d => {
    if (d.doc_kind !== 'credit' || d.status !== 'issued') return;
    const sent = (d.raw && d.raw._sent) || {};
    // זיכוי חלקי לא מבטל את המסמך המקורי — המסמך נשאר בתוקף
    if (_invIsPartialCredit(d)) return;
    let m = String(sent.comment || '').match(/זיכוי למסמך\s*([0-9A-Za-z-]+)/);
    if (!m) { const it = (sent.items || [])[0]; m = String((it && it.details) || '').match(/ביטול \/ זיכוי —.*?\s([0-9]+)\s*$/); }
    if (m) map[m[1]] = String(d.doc_number || '');
  });
  return map;
}

async function loadCustomerDocs(cid) {
  try {
    const { data } = await db.from('documents').select('*').eq('customer_id', cid).order('created_at', { ascending: false });
    const docs = data || [];
    // מסמך שהופקה עליו חשבונית זיכוי — מוצג כ"בוטל" (ומתוקן במסד, למסמכים שזוכו לפני התיקון)
    try {
      const cred = _invCreditedMap(docs);
      for (const d of docs) {
        const by = cred[String(d.doc_number || '').trim()];
        if (!by || d.doc_kind === 'credit') continue;
        d._creditedBy = by;
        if (d.status === 'issued') { d.status = 'cancelled'; db.from('documents').update({ status: 'cancelled' }).eq('id', d.id).then(() => { }); }
      }
    } catch (e) { }
    // חשבון עסקה / חשבונית מס שהופקו בלי רשומת חוב (סנכרון שנכשל) — מסומנים בכרטיס עם כפתור השלמה
    try {
      if (docs.some(d => d.status === 'issued' && ['proforma', 'tax_invoice'].includes(d.doc_kind)) && typeof _icHasDocTag === 'function') {
        // רק חיובים חיים — חוב שבוטל לא נחשב "נרשם"
        const chg = ((await db.from('charges').select('invoice_number,notes,status').eq('customer_id', cid)).data || []).filter(c => !['cancelled', 'lost'].includes(c.status));
        const pays = (await db.from('payments').select('notes').eq('customer_id', cid)).data || [];
        docs.forEach(d => {
          const num = String(d.doc_number || '').trim();
          if (!num || d.status !== 'issued' || !['proforma', 'tax_invoice'].includes(d.doc_kind)) return;
          const has = chg.some(c => _icHasDocTag(c.notes, num) || String(c.invoice_number || '').trim() === num) || pays.some(p => _icHasDocTag(p.notes, num));
          if (!has && _invDocGross(d) > 0) d._noLedger = true;
        });
      }
    } catch (e) { }
    return docs;
  } catch (e) { return []; }
}
/* סכום המסמך: total, ואם חסר — הסה"כ ש-EZcount חישב (raw.calculatedData.price_total) */
function _invDocGross(d) {
  const t = Number(d && d.total);
  if (Number.isFinite(t) && t > 0) return t;
  const cd = d && d.raw && d.raw.calculatedData;
  const g = cd ? Number(cd.price_total) : 0;
  return Number.isFinite(g) && g > 0 ? Math.round(g * 100) / 100 : 0;
}
/* רישום חוב פתוח למסמך שהופק בלי רשומת חוב — דרך מנגנון "השלמת חוב מחשבוניות" (כולל בדיקת כפילות) */
async function invDocToLedger(docId) {
  // רישום חוב = הוספת charge — לסוכן אין הרשאה, ולכן מנהל בלבד
  if (profile.role !== 'admin') { toast('רישום חוב בכרטסת — פעולת מנהל', true); return; }
  const d = (await db.from('documents').select('*').eq('id', docId).limit(1)).data?.[0];
  if (!d) { toast('מסמך לא נמצא', true); return; }
  const gross = _invDocGross(d);
  if (!(gross > 0)) { toast('לא נמצא סכום למסמך — יש לרשום חוב ידנית בכרטסת', true); return; }
  const cd = (d.raw && d.raw.calculatedData) || {};
  if (!confirm('לרשום חוב פתוח של ' + money(gross) + ' עבור ' + (DOC_KIND_HE[d.doc_kind] || 'מסמך') + ' ' + d.doc_number + '?')) return;
  _invRecItems = [{
    docId: d.id, num: String(d.doc_number).trim(), kind: d.doc_kind, isPay: false, cust: d.customer_id,
    name: (cache.customers || []).find(x => x.id === d.customer_id)?.name || ('לקוח #' + d.customer_id),
    gross, vat: Number(cd.vat_price) || 0, date: (cd.date && /^\d{4}-\d{2}-\d{2}/.test(cd.date) ? String(cd.date).slice(0, 10) : String(d.created_at || today()).slice(0, 10)),
  }];
  await invRecMark(d.id, 'open');
  document.getElementById('viewBack')?.classList.remove('open');
  if (typeof openCustomerCard === 'function') openCustomerCard(d.customer_id);
}

function invStatusPill(s) {
  if (s === 'issued') return '<span class="pill green">הופק</span>';
  if (s === 'pending_allocation') return '<span class="pill amber">ממתין להקצאה</span>';
  if (s === 'failed') return '<span class="pill red">נכשל</span>';
  if (s === 'cancelled') return '<span class="pill red">בוטל</span>';
  return esc(s);
}

function invPanelHtml(cust, docs, issMap) {
  issMap = issMap || {};
  const _issForDoc = (d) => {
    const m = String(d.transaction_id || '').match(/emu-iss(\d+)-cust/);
    if (m) { const iss = ((typeof cache !== 'undefined' && cache.issues) || []).find(i => i.id === Number(m[1])); if (iss) return 'גיליון ' + iss.issue_number; }
    return issMap[d.doc_number] || '';
  };
  const hasOrderDoc = docs.some(d => ['proforma', 'tax_invoice', 'invoice_receipt'].includes(d.doc_kind) && d.status !== 'failed');
  const orderKind = cust.order_doc_type === 'tax_invoice' ? 'tax_invoice' : 'proforma';
  const banner = !hasOrderDoc
    ? `<div class="inv-banner">📄 עדיין לא הופק מסמך להזמנה —
        <button class="btn btn-sm" onclick="invIssueOrder(${cust.id})">הנפק ${DOC_KIND_HE[orderKind]}</button></div>`
    : '';
  const rows = docs.map(d => `<tr>
      <td>${DOC_KIND_HE[d.doc_kind] || esc(d.doc_kind)}${(() => { const _g = _issForDoc(d); return _g ? `<div style="font-size:.72rem;color:var(--muted)">${esc(_g)}</div>` : ''; })()}</td>
      <td dir="ltr">${esc(d.doc_number) || '—'}</td>
      <td>${heDate(d.created_at)}</td>
      <td>${_invDocGross(d) > 0 ? money(_invDocGross(d)) : (d.total != null ? money(d.total) : '—')}${d._noLedger ? `<div style="font-size:.72rem;color:var(--danger,#c0392b);margin-top:2px">⚠ לא נרשם בחוב</div>` : ''}</td>
      <td>${invStatusPill(d.status)}${d._creditedBy ? `<div style="font-size:.72rem;color:var(--muted);margin-top:2px">זיכוי ${esc(d._creditedBy)}</div>` : ''}</td>
      <td>${d.pdf_url ? `<a class="btn btn-sm btn-ghost" href="${esc(d.pdf_url)}" target="_blank" rel="noopener">PDF</a>` : ''}
          ${d._noLedger && profile.role === 'admin' ? `<button class="btn btn-sm" style="background:#d35400;color:#fff" onclick="invDocToLedger(${d.id})" title="המסמך הופק אבל החוב לא נרשם — יוצר חוב פתוח בכרטסת">📌 רשום בחוב</button>` : ''}
          ${d.status === 'issued' && ['proforma', 'tax_invoice'].includes(d.doc_kind) && !d.settled_at && ((d.raw && d.raw.doc_uuid) || d.doc_uuid)
      ? `<button class="btn btn-sm" onclick="invIssueReceiptFor(${d.id})">🧾 ${d.doc_kind === 'tax_invoice' ? 'קבלה' : 'מס-קבלה'}</button>` : ''}
          ${d.status === 'issued' && ['proforma', 'tax_invoice'].includes(d.doc_kind) && d.settled_at
      ? `<span class="pill green" title="שולם — נסגר במסמך תשלום">✓ שולם${d.settled_by_doc ? ' · ' + esc(d.settled_by_doc) : ''}</span>` : ''}
          ${d.status === 'issued' && d.doc_kind === 'proforma' && !d.settled_at && typeof profile !== 'undefined' && profile.role === 'admin'
      ? `<button class="btn btn-sm btn-ghost" onclick="invReissue(${d.id})" title="מפיק חשבון עסקה חדש עם אותן שורות (כולל המשפט הקבוע של הלקוח), ומבטל את הישן ביטול פנימי">🔁 הפק מחדש</button>` : ''}
          ${d.status === 'issued' && ['tax_invoice', 'invoice_receipt'].includes(d.doc_kind) && typeof profile !== 'undefined' && profile.role === 'admin'
      ? `<button class="btn btn-sm btn-ghost" onclick="invPartialCreditOpen(${d.id})" title="חשבונית זיכוי על חלק מהסכום — המסמך המקורי נשאר בתוקף">↩️ זיכוי חלקי</button>` : ''}
          ${d.status === 'issued' && d.doc_kind !== 'credit' && !_invIsReceiptReversal(d)
      ? `<button class="btn btn-sm btn-danger-ghost" onclick="invCredit(${d.id})">🚫 ביטול</button>` : ''}</td>
    </tr>`).join('');
  return `<div class="inv-panel">
    <div class="inv-head">🧾 חשבוניות (EZcount · מצב ${invMode()})</div>
    ${banner}
    <div class="m-actions" style="flex-wrap:wrap;margin:8px 0">
      <button class="btn btn-sm btn-ghost" onclick="invIssueOrder(${cust.id})">+ חשבון עסקה / חשבונית מס</button>
      <button class="btn btn-sm" onclick="invIssuePayment(${cust.id})">+ מס-קבלה / קבלה (תשלום)</button>
    </div>
    ${docs.length
      ? `<div class="table-wrap"><table class="data"><thead><tr><th>סוג</th><th>מספר</th><th>תאריך</th><th>סכום</th><th>סטטוס</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<p class="muted">עדיין לא הופקו מסמכים</p>'}
  </div>`;
}

function _ezDate(d) { // yyyy-mm-dd -> dd/mm/yyyy
  if (!d) return undefined;
  const p = String(d).split('-');
  return (p.length === 3) ? `${p[2]}/${p[1]}/${p[0]}` : undefined;
}
function _dmy(dateStr) { // date -> dd/mm/yyyy
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d)) return '';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}
// התאריך של הגיליון (יום ה' הדפוס): print_date אם קיים, אחרת publish_date
function _issueDate(iss) { return _dmy(iss.print_date || iss.publish_date); }
function _issueLineText(iss) {
  const num = iss.issue_number ?? iss.number ?? iss.id;
  const dt = _issueDate(iss);
  return dt ? `גיליון ${num} — ${dt}` : `גיליון ${num}`;
}

/* ---------- טעינת גיליונות + מצב הטופס ---------- */
let _invIssues = [];
let _invState = null; // {cid, kind, isPayment, lines:[{details,amount,price}], issueId, vatInc, method, date}

async function invLoadIssues() {
  try {
    const { data } = await db.from('issues').select('id,issue_number,publish_date,print_date').order('issue_number', { ascending: false }).limit(60);
    _invIssues = data || [];
  } catch (e) { _invIssues = []; }
}
function _nearestIssueId() {
  if (!_invIssues.length) return null;
  const today = new Date().toISOString().slice(0, 10);
  // הקרוב: הגיליון הראשון שתאריכו >= היום; אחרת האחרון
  const upcoming = _invIssues.slice().reverse().find(i => (i.publish_date || '') >= today);
  return (upcoming || _invIssues[0]).id;
}
// חלון "סיכום חודש": 25 לחודש ומעלה, או עד ה-5 לחודש הבא
function _inMonthWindow() { const d = new Date().getDate(); return d >= 25 || d <= 5; }
// גיליונות של חודש החיוב (אם היום <=5 → החודש שעבר; אחרת החודש הנוכחי)
function _monthIssues() {
  const now = new Date();
  let y = now.getFullYear(), m = now.getMonth(); // 0-based
  if (now.getDate() <= 5) { m -= 1; if (m < 0) { m = 11; y -= 1; } }
  const pref = `${y}-${String(m + 1).padStart(2, '0')}`;
  return _invIssues.filter(i => (i.publish_date || '').startsWith(pref))
    .sort((a, b) => (a.issue_number || 0) - (b.issue_number || 0));
}

async function invIssueOrder(cid) {
  if (typeof checkCustomerStatusGate === 'function') { const _okS = await checkCustomerStatusGate(cid, 'הפקת חשבונית'); if (!_okS) return; }
  const c = _customers.find(x => x.id === cid) || await custLoad(cid, { required: true });
  const kind = c.order_doc_type === 'tax_invoice' ? 'tax_invoice' : 'proforma';
  await invOpenModal(c, kind, false);
}
async function invIssuePayment(cid) {
  const c = _customers.find(x => x.id === cid) || await custLoad(cid, { required: true });
  const docs = await loadCustomerDocs(cid);
  const hasTaxInvoice = docs.some(d => d.doc_kind === 'tax_invoice' && d.status !== 'failed');
  const kind = hasTaxInvoice ? 'receipt' : 'invoice_receipt';
  await invOpenModal(c, kind, true);
}

/* הנפקת מסמך תשלום המשויך למסמך מקור (parent):
   אחרי חשבון עסקה → חשבונית מס קבלה · אחרי חשבונית מס → קבלה */
async function invIssueReceiptFor(docId) {
  const d = await run(db.from('documents').select('*').eq('id', docId).single());
  if (!d) { toast('מסמך לא נמצא', true); return; }
  if (d.settled_at) { toast('המסמך כבר נסגר במסמך תשלום' + (d.settled_by_doc ? ' ' + d.settled_by_doc : '') + ' — לא מפיקים קבלה נוספת', true); return; }
  const parentUuid = (d.raw && d.raw.doc_uuid) || d.doc_uuid || null;
  if (!parentUuid) { toast('חסר מזהה מסמך לשיוך', true); return; }
  const kind = d.doc_kind === 'tax_invoice' ? 'receipt' : 'invoice_receipt';
  if (typeof checkCustomerStatusGate === 'function') { const _ok = await checkCustomerStatusGate(d.customer_id, 'הנפקת קבלה'); if (!_ok) return; }
  const c = _customers.find(x => x.id === d.customer_id) || await custLoad(d.customer_id, { required: true });
  await invOpenModal(c, kind, true, { parentUuid, amount: d.total, srcLabel: DOC_KIND_HE[d.doc_kind] || 'מסמך', srcNumber: d.doc_number });
}

async function invOpenModal(c, kind, isPayment, opts = {}) {
  invEnsureStyles();
  await invLoadIssues();
  const issueId = _nearestIssueId();
  const iss = _invIssues.find(i => i.id === issueId);
  document.getElementById('viewBack')?.classList.remove('open');
  const _line = opts.parentUuid
    ? { details: 'תשלום עבור ' + (opts.srcLabel || 'חשבונית') + (opts.srcNumber ? ' ' + opts.srcNumber : ''), amount: 1, price: (opts.amount != null ? opts.amount : '') }
    : { details: iss ? _issueLineText(iss) : 'מודעת פרסום', amount: 1, price: '' };
  const _lines = (opts.lines && opts.lines.length)
    ? opts.lines.map(l => ({ details: l.details, amount: (l.amount != null ? l.amount : 1), price: (l.price != null ? l.price : '') }))
    : [_line];
  // סוכנות (פיצ'ר #7): ברירת המחדל של "על שם מי" נקבעת בהגדרות הסוכנות
  const _agency = (c.agency_id && (cache.agencies || []).find(a => a.id === c.agency_id)) || null;
  _invState = {
    cid: c.id, name: c.name, kind, isPayment, issueId: (opts.issueId != null ? opts.issueId : issueId),
    parentUuid: opts.parentUuid || null, srcNumber: opts.srcNumber || null,
    hpMissing: !(c.business_id && String(c.business_id).trim()),
    agency: _agency, billTo: (_agency && _agency.invoice_target === 'agency') ? 'agency' : 'customer',
    orderRef: opts.orderRef || '',
    lines: _lines,
    adIds: (Array.isArray(opts.adIds) && opts.adIds.length) ? opts.adIds.slice() : null,
    payLink: 'amount', // קישור לתשלום באשראי על המסמך: amount (סכום המסמך) / balance (כל היתרה) / none
    onDone: typeof opts.onDone === 'function' ? opts.onDone : null, // הפקה רצופה — חזרה לקורא במקום לכרטיס
    contractId: opts.contractId || null, // חשבונית על חוזה שלם → סימון "חויב מראש"
    srcLabel2: opts.label || null,
    baseComment: opts.comment || '', // הערת המסמך המקורי (הפקה מחדש) — אם לא נקבעה הערה אחרת
    vatInc: (opts.vatInc != null ? opts.vatInc : (isPayment ? true : false)), method: 'cash', date: '',
    docDate: today(),
    openCharges: [],
    // transaction_id יציב לכל פתיחת מודאל: ניסיון חוזר מאותו מודאל שולח את אותו
    // מזהה, ו-EZcount + ezcount-doc מזהים כפילות במקום להפיק מסמך מס שני
    txn: 'emu-inv-' + c.id + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
  };
  // חשבון עסקה / חשבונית מס ידני מכרטיס הלקוח: חיובי מודעות פתוחים (נוצרו בפרסום) —
  // מוצגים עם תיבות סימון; מודעה שסומנה נכנסת לחשבונית והחיוב שלה מוחלף בה (בלי כפל)
  _invState.adCh = [];
  if (!isPayment && !opts.parentUuid && !(opts.lines && opts.lines.length) && !(Array.isArray(opts.adIds) && opts.adIds.length) && !opts.contractId) {
    try {
      const chs = (await db.from('charges').select('id,ad_id,amount,description').eq('customer_id', c.id)
        .not('ad_id', 'is', null).in('status', ['pending', 'overdue']).order('issued_date', { ascending: true })).data || [];
      if (chs.length) {
        const paid = new Set(((await db.from('payments').select('charge_id').in('charge_id', chs.map(x => x.id))).data || []).map(p => p.charge_id));
        const adRows = (await db.from('ads').select('id,issue_id,deal_stage').in('id', chs.map(x => x.ad_id))).data || [];
        chs.filter(x => !paid.has(x.id)).forEach(x => {
          const ad = adRows.find(a => a.id === x.ad_id) || {};
          if (['invoiced', 'paid'].includes(ad.deal_stage)) return;
          const iss = (cache.issues || []).find(i => i.id === ad.issue_id) || _invIssues.find(i => i.id === ad.issue_id);
          _invState.adCh.push({ chargeId: x.id, adId: x.ad_id, amount: Number(x.amount) || 0, on: false,
            label: String(x.description || 'מודעה') + (iss ? ' — גיליון ' + iss.issue_number : '') });
        });
      }
    } catch (e) { _invState.adCh = []; }
  }
  // תשלום ללא שיוך למסמך-אב — טוענים את החוב הפתוח כדי להציג למה התשלום ייזקף
  if (isPayment && !opts.parentUuid) {
    try {
      const rows = (await db.from('charges').select('id,amount,description').eq('customer_id', c.id)
        .in('status', ['pending', 'invoiced', 'partial', 'overdue']).order('issued_date', { ascending: true })).data || [];
      const withBal = [];
      for (const ch of rows) {
        const pays = (await db.from('payments').select('amount').eq('charge_id', ch.id)).data || [];
        const bal = Number(ch.amount) - pays.reduce((s, p) => s + Number(p.amount), 0);
        if (bal > 0.001) withBal.push({ desc: ch.description || 'חיוב', bal: Math.round(bal * 100) / 100 });
      }
      _invState.openCharges = withBal;
    } catch (e) { _invState.openCharges = []; }
  }
  const ov = document.createElement('div');
  ov.className = 'inv-ov'; ov.id = 'invOv';
  ov.addEventListener('click', e => { if (e.target === ov) invCloseModal(); });
  document.body.appendChild(ov);
  invRenderModal();
}
function invCloseModal() { document.getElementById('invOv')?.remove(); _invState = null; }

function invRenderModal() {
  const s = _invState; if (!s) return;
  const issOpts = `<option value="" ${!s.issueId ? 'selected' : ''}>— ללא שורת גיליון —</option>` + _invIssues.map(i => `<option value="${i.id}" ${i.id === s.issueId ? 'selected' : ''}>גיליון ${i.issue_number} · ${_issueDate(i) || ''}</option>`).join('');
  const lines = s.lines.map((ln, i) => `<div class="inv-line">
      <input value="${esc(ln.details)}" oninput="invLineSet(${i},'details',this.value)" placeholder="תיאור">
      <input type="number" value="${ln.amount}" oninput="invLineSet(${i},'amount',this.value)">
      <input type="number" value="${ln.price}" oninput="invLineSet(${i},'price',this.value)" placeholder="מחיר">
      <input type="number" value="${ln.disc || ''}" min="0" max="100" oninput="invLineSet(${i},'disc',this.value)" placeholder="% הנחה" title="אחוז הנחה לשורה — יופיע בתיאור הפריט">
      <span class="rm" onclick="invRmLine(${i})" title="הסר">✕</span>
    </div>`).join('');
  let total = 0; s.lines.forEach(l => total += (Number(l.amount) || 0) * (Number(l.price) || 0));
  const payFields = s.isPayment ? `
    <div class="grid2" style="margin-top:10px">
      <div class="field"><label>אמצעי תשלום</label><select id="invMethod" onchange="invSetMethod(this.value)">
        ${INV_PAY_METHODS.map(m => `<option value="${m.v}" ${m.v === s.method ? 'selected' : ''}>${m.t}</option>`).join('')}</select></div>
      <div class="field"><label>תאריך תשלום</label><input type="date" value="${s.date}" onchange="_invState.date=this.value"></div>
    </div>` : '';
  // פרטי צ׳ק — חובה בקבלה/חשבונית-מס-קבלה על תשלום בצ׳ק (הוראות ניהול פנקסים)
  const checkFields = (s.isPayment && s.method === 'check') ? `
    <div style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:9px;padding:9px 11px;margin-top:8px">
      <div class="muted" style="font-size:.8rem;margin-bottom:6px">פרטי הצ׳ק — חובה לרשום בקבלה על תשלום בצ׳ק</div>
      <div class="grid2">
        <div class="field"><label>שם הבנק</label><select onchange="invSetCheckBank(this.value)">
          <option value="">— בחר בנק —</option>
          ${INV_BANKS.map(b => `<option value="${esc(b)}" ${b === s.checkBank ? 'selected' : ''}>${esc(b)}</option>`).join('')}
          <option value="__other" ${(s.checkBankOther || (s.checkBank && !INV_BANKS.includes(s.checkBank))) ? 'selected' : ''}>אחר…</option>
        </select></div>
        ${(s.checkBankOther || (s.checkBank && !INV_BANKS.includes(s.checkBank))) ? `<div class="field"><label>שם הבנק (אחר)</label><input value="${esc(s.checkBank || '')}" oninput="_invState.checkBank=this.value" placeholder="שם הבנק"></div>` : ''}
        <div class="field"><label>מס' צ׳ק</label><input value="${esc(s.checkNum || '')}" dir="ltr" oninput="_invState.checkNum=this.value" placeholder="מספר הצ׳ק"></div>
        <div class="field"><label>סניף</label><input value="${esc(s.checkBranch || '')}" dir="ltr" oninput="_invState.checkBranch=this.value" placeholder="מס' סניף"></div>
        <div class="field"><label>מס' חשבון</label><input value="${esc(s.checkAccount || '')}" dir="ltr" oninput="_invState.checkAccount=this.value" placeholder="מס' חשבון"></div>
        <div class="field"><label>תאריך פירעון</label><input type="date" value="${s.checkDue || ''}" onchange="_invState.checkDue=this.value"></div>
      </div>
    </div>` : '';
  document.getElementById('invOv').innerHTML = `<div class="inv-box">
    <h3>הנפקת ${DOC_KIND_HE[s.kind]} — ${esc(s.name)}</h3>
    ${s.srcLabel2 ? `<div class="muted" style="font-size:.8rem;margin:-4px 0 10px">🔗 ${esc(s.srcLabel2)}${s.adIds ? ' · ' + s.adIds.length + ' מודעות ישויכו לחשבונית' : ''}</div>` : ''}
    ${s.agency ? `<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:9px;padding:8px 11px;margin:0 0 10px;font-size:.85rem;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      🏢 לקוח דרך סוכנות <b>${esc(s.agency.name)}</b> · המסמך על שם:
      <select onchange="_invState.billTo=this.value" style="padding:3px 8px;border-radius:6px;border:1px solid #bfdbfe">
        <option value="customer" ${s.billTo === 'customer' ? 'selected' : ''}>הלקוח — ${esc(s.name)}</option>
        <option value="agency" ${s.billTo === 'agency' ? 'selected' : ''}>הסוכנות — ${esc(s.agency.invoice_name || s.agency.name)}</option>
      </select></div>` : ''}
    ${s.hpMissing ? `<div style="background:#fdecec;border:1px solid #f5b5b5;color:#b91c1c;border-radius:9px;padding:8px 11px;margin:0 0 10px;font-size:.84rem;display:flex;align-items:center;gap:8px;flex-wrap:wrap">⚠ ללקוח אין <b>ח.פ / עוסק</b> — מומלץ להשלים לפני ההפקה. <button class="btn btn-sm" style="background:var(--brand)" onclick="invCloseModal(); customerEdit(${s.cid})">✎ השלמת ח.פ</button></div>` : ''}
    ${(s.isPayment && !s.parentUuid) ? ((s.openCharges && s.openCharges.length)
      ? `<div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:9px;padding:8px 11px;margin:0 0 10px;font-size:.84rem">
          <b>חוב פתוח (${s.openCharges.length}) — ${money(s.openCharges.reduce((t, o) => t + o.bal, 0))}:</b>
          <div style="margin-top:4px">${s.openCharges.map(o => `<div>• ${esc(o.desc)} — ${money(o.bal)}</div>`).join('')}</div>
          <div class="muted" style="margin-top:4px">התשלום ייזקף אוטומטית לחוב הפתוח (הישן קודם).</div>
        </div>`
      : `<div class="muted" style="font-size:.82rem;margin:0 0 8px">אין חוב פתוח ללקוח — בחר/י גיליון או "📅 סיכום חודש" לייחוס התשלום.</div>`) : ''}
    ${!s.isPayment ? `<div class="field"><label>סוג מסמך</label>
      <select onchange="invSetKind(this.value)">
        <option value="proforma" ${s.kind === 'proforma' ? 'selected' : ''}>חשבון עסקה</option>
        <option value="tax_invoice" ${s.kind === 'tax_invoice' ? 'selected' : ''}>חשבונית מס</option>
      </select></div>
      <div class="field"><label>💳 קישור לתשלום באשראי (על המסמך ובמייל)</label>
      <select onchange="_invState.payLink=this.value">
        <option value="amount" ${s.payLink === 'amount' ? 'selected' : ''}>על סכום המסמך</option>
        <option value="balance" ${s.payLink === 'balance' ? 'selected' : ''}>על כל היתרה הפתוחה</option>
        <option value="none" ${s.payLink === 'none' ? 'selected' : ''}>בלי קישור</option>
      </select></div>` : (!s.parentUuid ? `<div class="field"><label>סוג מסמך</label>
      <select onchange="invSetKind(this.value)">
        <option value="invoice_receipt" ${s.kind === 'invoice_receipt' ? 'selected' : ''}>חשבונית מס קבלה (תשלום מיידי)</option>
        <option value="receipt" ${s.kind === 'receipt' ? 'selected' : ''}>קבלה</option>
      </select></div>` : '')}
    <div class="field"><label>תאריך המסמך</label>
      <input type="date" value="${s.docDate || ''}" onchange="_invState.docDate=this.value"></div>
    <div class="field"><label>מס' הזמנה של הלקוח (יודפס על המסמך)</label>
      <input value="${esc(s.orderRef || '')}" dir="ltr" oninput="_invState.orderRef=this.value" placeholder="למשל PO-1234"></div>
    <div class="field"><label>גיליון (לשורה האוטומטית)</label>
      <select onchange="invSetIssue(this.value)">${issOpts}</select></div>
    ${(!s.isPayment && s.adCh && s.adCh.length) ? `<div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:9px;padding:8px 11px;margin:0 0 10px;font-size:.85rem">
      <b>חיובי מודעות פתוחים — לכלול בחשבונית?</b>
      <div class="muted" style="font-size:.76rem;margin:2px 0 6px">מודעה שתסומן תתווסף כשורה, והחיוב הנפרד שלה יוחלף בחשבונית (בלי חוב כפול)</div>
      ${s.adCh.map((o, i) => `<label style="display:flex;gap:8px;align-items:center;padding:3px 0;cursor:pointer">
        <input type="checkbox" style="width:auto" ${o.on ? 'checked' : ''} onchange="invAdChToggle(${i}, this.checked)">
        <span style="flex:1">${esc(o.label)}</span><b>${money(o.amount)}</b></label>`).join('')}
    </div>` : ''}
    <div class="inv-lh"><span>תיאור</span><span>כמות</span><span>מחיר</span><span>% הנחה</span><span></span></div>
    <div id="invLinesBox">${lines}</div>
    <div class="m-actions" style="flex-wrap:wrap;margin-top:6px">
      <button class="btn btn-sm btn-ghost" onclick="invAddLine()">+ הוסף שורה</button>
      ${(_inMonthWindow() || (typeof isMonthlyCustomer === 'function' && isMonthlyCustomer(s.cid))) ? `<button class="btn btn-sm btn-ghost" onclick="invMonthSummary()">📅 סיכום חודש</button>` : ''}
    </div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:10px;cursor:pointer">
      <input type="checkbox" ${s.vatInc ? 'checked' : ''} onchange="_invState.vatInc=this.checked; invUpdateTotal()" style="width:18px;height:18px"> המחירים כוללים מע"מ</label>
    ${payFields}
    ${checkFields}
    <div class="inv-total" id="invTotal" style="display:block;text-align:right">${_invTotalsHtml()}</div>
    <div class="m-actions" style="justify-content:flex-start;gap:8px">
      <button class="btn" onclick="invSubmit()">הפק ${DOC_KIND_HE[s.kind]}</button>
      <button class="btn btn-ghost" onclick="invCloseModal()">ביטול</button>
    </div>
  </div>`;
}
/* סימון חיוב מודעה פתוח: מוסיף/מסיר שורה בחשבונית (המחיר לפני מע"מ; ב"כולל מע"מ" — מגולם) */
function invAdChToggle(i, on) {
  const s = _invState; if (!s || !s.adCh || !s.adCh[i]) return;
  const o = s.adCh[i]; o.on = !!on;
  s.lines = s.lines.filter(l => l._adCh !== o.chargeId);
  if (on) {
    // שורת ברירת המחדל הריקה (בלי מחיר) מוחלפת בשורת המודעה
    s.lines = s.lines.filter(l => Number(l.price) > 0 || l._adCh);
    const price = s.vatInc ? Math.round(o.amount * (1 + _invVatRate()) * 100) / 100 : o.amount;
    s.lines.push({ details: o.label, amount: 1, price, disc: 0, _adCh: o.chargeId });
  }
  if (!s.lines.length) s.lines.push({ details: '', amount: 1, price: '' });
  invRenderModal();
}
function invLineSet(i, k, v) { if (_invState && _invState.lines[i]) { _invState.lines[i][k] = v; invUpdateTotal(); } }
/* פירוט מלא: בסיס / מע"מ / סה"כ — משתנה חי לפי "כולל מע"מ" (תצוגה מקדימה) */
/* מחיר נטו לשורה אחרי הנחת אחוז (פיצ'ר #5) */
function _invLineNet(l) {
  const disc = Math.min(100, Math.max(0, Number(l.disc) || 0));
  return Math.round((Number(l.amount) || 0) * (Number(l.price) || 0) * (1 - disc / 100) * 100) / 100;
}
function _invVatRate() { const v = Number((cache.settings || {}).vat_rate); return (isFinite(v) && v > 0 ? v : 18) / 100; }
function _invTotals() {
  const s = _invState; let net = 0; (s ? s.lines : []).forEach(l => net += _invLineNet(l));
  const rate = _invVatRate(); let base, vat, total;
  if (s && s.vatInc) { total = net; base = Math.round(net / (1 + rate) * 100) / 100; vat = Math.round((total - base) * 100) / 100; }
  else { base = net; vat = Math.round(net * rate * 100) / 100; total = Math.round((net + vat) * 100) / 100; }
  return { base, vat, total, vatInc: !!(s && s.vatInc) };
}
function _invTotalsHtml() {
  const b = _invTotals();
  return `<div style="display:flex;justify-content:space-between;font-size:.9rem;color:#555"><span>בסיס (לפני מע"מ)</span><span>${money(b.base)}</span></div>
    <div style="display:flex;justify-content:space-between;font-size:.9rem;color:#555;margin-top:2px"><span>מע"מ ${Math.round(_invVatRate() * 100)}%</span><span>${money(b.vat)}</span></div>
    <div style="display:flex;justify-content:space-between;font-weight:800;font-size:1.1rem;margin-top:6px;padding-top:6px;border-top:1px solid var(--line,#e5e7eb)"><span>סה"כ לתשלום</span><span>${money(b.total)}</span></div>
    <div class="muted" style="font-size:.75rem;margin-top:4px">${b.vatInc ? 'המחירים שהוזנו כוללים מע"מ (המע"מ מחולץ מתוכם)' : 'המחירים שהוזנו לפני מע"מ — מתווסף ${Math.round(_invVatRate() * 100)}%'}</div>`;
}
function invUpdateTotal() {
  const el = document.getElementById('invTotal');
  if (el) el.innerHTML = _invTotalsHtml();
}
function invAddLine() { _invState.lines.push({ details: '', amount: 1, price: '', disc: 0 }); invRenderModal(); }
function invRmLine(i) { _invState.lines.splice(i, 1); if (!_invState.lines.length) _invState.lines.push({ details: '', amount: 1, price: '' }); invRenderModal(); }
function invSetKind(k) { if (_invState) { _invState.kind = k; invRenderModal(); } }
function invSetMethod(v) { if (_invState) { _invState.method = v; invRenderModal(); } }
function invSetCheckBank(v) {
  if (!_invState) return;
  if (v === '__other') { _invState.checkBank = ''; _invState.checkBankOther = true; }
  else { _invState.checkBank = v; _invState.checkBankOther = false; }
  invRenderModal();
}
function invSetIssue(id) {
  if (!id) { _invState.issueId = null; if (_invState.lines[0]) _invState.lines[0].details = ''; invRenderModal(); return; }
  _invState.issueId = Number(id);
  const iss = _invIssues.find(i => i.id === _invState.issueId);
  if (iss && _invState.lines[0]) _invState.lines[0].details = _issueLineText(iss);
  invRenderModal();
}
function invMonthSummary() {
  const issues = _monthIssues();
  if (!issues.length) { toast('לא נמצאו גיליונות לחודש הזה', true); return; }
  // מחליף את השורות בשורה לכל גיליון של החודש
  _invState.lines = issues.map(i => ({ details: _issueLineText(i), amount: 1, price: '' }));
  invRenderModal();
  toast(`נוספו ${issues.length} שורות — גיליונות החודש`);
}

async function invSubmit() {
  const s = _invState; if (!s) return;
  const items = s.lines.filter(l => (l.details || '').trim() && Number(l.price) > 0)
    .map(l => {
      const disc = Math.min(100, Math.max(0, Number(l.disc) || 0));
      const unit = disc ? Math.round(Number(l.price) * (1 - disc / 100) * 100) / 100 : (Number(l.price) || 0);
      return { details: l.details + (disc ? ` (כולל הנחה ${disc}%)` : ''), amount: Number(l.amount) || 1, price: unit };
    });
  if (!items.length) { toast('הוסף לפחות שורה אחת עם תיאור ומחיר', true); return; }
  const cid = s.cid;
  const body = { customer_id: cid, doc_kind: s.kind, items, vat_included: !!s.vatInc, transaction_id: s.txn ? s.txn + '-' + s.kind : undefined };
  // חשבונית על שם הסוכנות (פיצ'ר #7) — דריסת שם/ח.פ במסמך בלבד; החוב נשאר על הלקוח
  if (s.agency && s.billTo === 'agency') {
    body.bill_to_name = s.agency.invoice_name || s.agency.name;
    if (s.agency.business_id) body.bill_to_crn = s.agency.business_id;
    body.comment = ((body.comment ? body.comment + ' · ' : '') + 'עבור ' + s.name);
  }
  if (s.docDate) body.doc_date = s.docDate; // תאריך המסמך (YYYY-MM-DD)
  if ((s.orderRef || '').trim()) body.comment = 'הזמנה מס\' ' + s.orderRef.trim(); // מס' הזמנת הלקוח — מודפס בהערת המסמך
  if (s.isPayment && s.date) body.pay_date = s.date; // תאריך התשלום לספר החוב (YYYY-MM-DD)
  if (s.isPayment) {
    // סכום הקבלה חייב להיות ברוטו (כולל מע"מ) כדי להתאים לסכום החשבונית:
    // אם המחירים "פלוס מע"מ" (vatInc=false) — EZcount יוסיף 18% לשורות, אז גם הקבלה חייבת לכלול מע"מ.
    let base = 0; items.forEach(it => base += it.amount * it.price);
    // קבלה בלבד: הסכום שהוזן הוא הסכום הסופי (אין שורות מע"מ). חשבונית מס-קבלה: מגלמים מע"מ אם המחירים "פלוס מע"מ".
    const gross = (s.vatInc || s.kind === 'receipt') ? base : Math.round(base * (1 + _invVatRate()) * 100) / 100;
    body.payment = { method: s.method, sum: gross, date: _ezDate(s.date) };
    // פרטי צ׳ק — חובה על פי הוראות ניהול פנקסים; חוסמים הפקה בלי שם בנק ומס' צ׳ק
    if (s.method === 'check') {
      const _bank = (s.checkBank || '').trim(), _num = (s.checkNum || '').trim();
      if (!_bank || !_num) { toast('בתשלום בצ׳ק חובה למלא שם בנק ומס\' צ׳ק', true); return; }
      body.payment.bank_name = _bank;
      body.payment.check_number = _num;
      if ((s.checkBranch || '').trim()) body.payment.branch = s.checkBranch.trim();
      if ((s.checkAccount || '').trim()) body.payment.account = s.checkAccount.trim();
      if (s.checkDue) body.payment.date = _ezDate(s.checkDue); // תאריך הפירעון של הצ׳ק
    }
    if (s.kind === 'receipt') delete body.items; // קבלה בלבד — בלי פירוט חשבונית
  }
  if (s.parentUuid) body.parent = s.parentUuid; // שיוך המסמך למסמך המקור (חשבון עסקה / חשבונית מס)
  const _issueIds = new Set(); if (s.issueId) _issueIds.add(s.issueId);
  s.lines.forEach(ln => { const m = (_invIssues || []).find(i => _issueLineText(i) === (ln.details || '')); if (m) _issueIds.add(m.id); });
  if (_issueIds.size) { try { const { data: _mAds } = await db.from('ads').select('id').eq('customer_id', cid).in('issue_id', [..._issueIds]).not('status', 'in', '("cancelled","rejected")'); if (_mAds) body.ad_ids = _mAds.map(a => a.id); } catch (e) { } }
  // שיוך מפורש של מודעות לחשבונית (הפקה מחוזה / ממודעה בודדת) — גובר על נגזרת הגיליון
  if (s.adIds && s.adIds.length) body.ad_ids = s.adIds;
  // מודעות שסומנו מתוך "חיובי מודעות פתוחים" — רק אם השורה שלהן עדיין בחשבונית
  const _selAds = (s.adCh || []).filter(o => o.on && s.lines.some(l => l._adCh === o.chargeId)).map(o => o.adId);
  if (_selAds.length) body.ad_ids = [...new Set([...(body.ad_ids || []), ..._selAds])];
  // חשבונית על חוזה שלם — אחרי ההפקה החוזה יסומן "חויב מראש" (invCall)
  if (s.contractId) body.contract_ref = s.contractId;
  // רושמים על החשבונית לאיזה גיליון(ות) היא שייכת — נשמר בהערת המסמך ובתיאור החיוב
  if (_issueIds.size && !body.comment) {
    const _nums = [..._issueIds].map(iid => { const _i = (_invIssues || []).find(x => x.id === iid); return _i ? _i.issue_number : null; }).filter(Boolean).sort((a, b) => a - b);
    if (_nums.length) body.comment = 'גיליון ' + _nums.join(', ');
  }
  if (!body.comment && (s.baseComment || '').trim()) body.comment = s.baseComment.trim();
  const _tb = _invTotals();
  if (!confirm('תצוגה מקדימה — לפני הפקה:\n\n' + (DOC_KIND_HE[s.kind] || s.kind) + ' ל' + s.name +
    '\nבסיס: ' + money(_tb.base) + '  ·  מע"מ ' + Math.round(_invVatRate() * 100) + '%: ' + money(_tb.vat) +
    '\nסה"כ לתשלום: ' + money(_tb.total) +
    '\nתאריך המסמך: ' + (s.docDate || today()) +
    '\n\nלהפיק? (לאחר ההפקה לא ניתן לבטל בקלות)')) return;
  if (!s.isPayment) body.pay_link = s.payLink || 'amount';
  const _onDone = s.onDone;
  invCloseModal();
  await invCall(body, { stay: !!_onDone });
  if (_onDone) { try { await _onDone(); } catch (e) { console.error('invoice onDone', e); } }
}

/* ── הפקה מחדש של חשבון עסקה ─────────────────────────────────────
   חשבון עסקה אינו מסמך מס, ולכן אפשר להחליף אותו: נפתח חלון הפקה עם אותן
   שורות, אותו מע"מ ואותה הערה. ההערה הקבועה של הלקוח (invoice_fixed_notes) והקישור
   לתשלום מתווספים כרגיל ב-invCall. רק אחרי שהחדש הופק בהצלחה — הישן מבוטל ביטול
   פנימי (החוב שלו נסגר), והמודעות עוברות לחדש בלי לחזור אחורה בשלב.
   חסום אם הישן כבר נסגר במס-קבלה או שנרשם עליו תשלום. */
function _invCleanComment(c) {
  return String(c || '')
    .replace(/★★[^★]*★★\s*/g, '')                    // המשפט הקבוע — יתווסף מחדש בעדכני
    .replace(/\s*·?\s*לתשלום מאובטח באשראי:\s*\S+/g, '') // קישור התשלום הישן — נוצר חדש
    .trim();
}
async function invReissue(docId) {
  if (typeof profile === 'undefined' || profile.role !== 'admin') { toast('הפקה מחדש — למנהל בלבד', true); return; }
  const d = await run(db.from('documents').select('*').eq('id', docId).single());
  if (!d || d.doc_kind !== 'proforma' || d.status !== 'issued') { toast('אפשר להפיק מחדש רק חשבון עסקה פעיל', true); return; }
  if (d.settled_at) { toast('חשבון העסקה כבר נסגר במסמך תשלום — אי אפשר להחליף אותו', true); return; }
  const num = String(d.doc_number || '').trim();
  // החוב של המסמך הישן — אם כבר נרשם עליו תשלום, לא מחליפים (התשלום היה מתנתק)
  let oldCharges = [];
  if (num) {
    const { data: chs } = await db.from('charges').select('id,notes,description,status').eq('customer_id', d.customer_id)
      .ilike('notes', '%#doc:' + num + '%').in('status', ['pending', 'invoiced', 'partial', 'overdue']);
    oldCharges = (chs || []).filter(c => _icHasDocTag(c.notes, num));
    if (oldCharges.length) {
      const { data: pays } = await db.from('payments').select('id').in('charge_id', oldCharges.map(c => c.id)).limit(1);
      if ((pays && pays.length) || oldCharges.some(c => c.status === 'partial')) { toast('נרשם תשלום על חשבון עסקה ' + num + ' — אי אפשר להחליף אותו. הפק מס-קבלה כרגיל', true); return; }
    }
  }
  const sent = (d.raw && d.raw._sent) || null;
  let lines, vatInc, comment;
  if (sent && Array.isArray(sent.items) && sent.items.length) {
    lines = sent.items.map(it => ({ details: it.details, amount: Number(it.amount) || 1, price: Number(it.price) || 0 }));
    vatInc = !!sent.vat_included;
    comment = _invCleanComment(sent.comment);
  } else {
    // מסמך ישן שלא נשמר בו פירוט השורות — שורה אחת בסכום הכולל (כולל מע"מ), לעריכה בחלון
    const gross = _invDocGross(d) || Number(d.total) || 0;
    const desc = oldCharges.length ? String(oldCharges[0].description || '').split(' — ').slice(1).join(' — ') : '';
    comment = _invCleanComment(desc);
    lines = [{ details: comment || 'פרסום', amount: 1, price: gross || '' }];
    vatInc = true;
  }
  if (!confirm('הפקה מחדש של חשבון עסקה ' + num + '\n\nייפתח חלון הפקה עם אותן שורות — אפשר לבדוק ולתקן לפני ההפקה.' +
    (sent ? '' : '\n⚠ במסמך הזה לא נשמר פירוט השורות — תופיע שורה אחת בסכום הכולל.') +
    '\nרק אחרי שהחדש יופק, הישן יבוטל ביטול פנימי (חשבון עסקה אינו מסמך מס — אין זיכוי).')) return;
  const c = _customers.find(x => x.id === d.customer_id) || await custLoad(d.customer_id, { required: true });
  let txn = null;
  await invOpenModal(c, 'proforma', false, {
    lines, vatInc, comment, issueId: 0, label: 'הפקה מחדש של חשבון עסקה ' + num,
    onDone: async () => {
      // ההפקה הצליחה? (onDone נקרא גם אחרי כישלון)
      const { data: nd } = await db.from('documents').select('*').eq('transaction_id', txn).eq('status', 'issued').limit(1);
      const nw = nd && nd[0];
      if (!nw) { toast('המסמך החדש לא הופק — חשבון העסקה ' + num + ' נשאר בתוקף', true); openCustomerCard(d.customer_id); return; }
      const nnum = String(nw.doc_number || '');
      try {
        if (oldCharges.length) await db.from('charges').update({ status: 'cancelled', notes: 'בוטל — הוחלף בחשבון עסקה ' + nnum + ' #doc:' + num }).in('id', oldCharges.map(x => x.id));
        await db.from('documents').update({ status: 'cancelled' }).eq('id', d.id);
        // המודעות נשארות "חשבונית הופקה" — הקישור שלהן עובר למסמך החדש, כדי שביטול עתידי שלו יחזיר אותן נכון
        if (d.ad_links && !nw.ad_links) { try { await db.from('documents').update({ ad_links: d.ad_links }).eq('id', nw.id); } catch (e) { } }
        try { await addInteraction('customer', d.customer_id, '🔁 חשבון עסקה ' + num + ' הוחלף בחשבון עסקה ' + nnum + ' (הישן בוטל ביטול פנימי)'); } catch (e) { }
        toast('✓ הופק חשבון עסקה ' + nnum + ' · הישן (' + num + ') בוטל');
      } catch (e) { toast('החדש הופק, אבל ביטול הישן נכשל — בטל את ' + num + ' ידנית: ' + (e.message || e), true); }
      openCustomerCard(d.customer_id);
    },
  });
  txn = _invState && _invState.txn ? _invState.txn + '-proforma' : null;
}

async function invCredit(docId, opts = {}) {
  const { data: d } = await db.from('documents').select('*').eq('id', docId).single();
  if (!d) return;
  const num = String(d.doc_number || '').trim();
  // סוכן: ביטול / זיכוי עובר לאישור מנהל (כמו ההפקה עצמה)
  if (typeof profile !== 'undefined' && profile.role === 'sales' && !opts.approved) { await invApprovalSubmitCancel(d); return; }
  // חשבון עסקה אינו מסמך מס — ביטול פנימי בלבד (בלי חשבונית זיכוי שמזכה מע"מ)
  // מה יקרה למודעות — מוצג בחלון האישור, לפני שמשהו משתנה
  let _adsNote = ''; try { _adsNote = await invDocAdsPreview(d); } catch (e) { }
  _adsNote = _adsNote ? '\n\n' + _adsNote : '';
  if (d.doc_kind === 'proforma') {
    if (!confirm('לבטל את חשבון העסקה ' + num + '?\n(ביטול פנימי בלבד — לא מופקת חשבונית זיכוי, כי חשבון עסקה אינו מסמך מס)' + _adsNote)) return;
    try {
      const { data: chs } = await db.from('charges').select('id,notes').eq('customer_id', d.customer_id).ilike('notes', '%#doc:' + num + '%').in('status', ['pending', 'invoiced', 'partial', 'overdue']);
      // התאמה מדויקת — שביטול מסמך 123 לא יבטל בטעות את החוב של מסמך 1234
      const _exact = (chs || []).filter(c => _icHasDocTag(c.notes, num));
      if (_exact.length) await db.from('charges').update({ status: 'cancelled', notes: 'בוטל — חשבון עסקה ' + num + ' #doc:' + num }).in('id', _exact.map(c => c.id));
      await db.from('documents').update({ status: 'cancelled' }).eq('id', d.id);
      let _nAds = 0; try { _nAds = await invRevertDocAds(d); } catch (e) { console.error('revert ads', e); }
      try { await addInteraction('customer', d.customer_id, '🚫 בוטל חשבון עסקה ' + num + ' (ביטול פנימי — ללא זיכוי מס)' + (_nAds ? ' · ' + _nAds + ' מודעות הוחזרו לשלב הקודם' : '')); } catch (e) { }
      toast('✓ חשבון העסקה בוטל והחוב הוסר' + (_nAds ? ' · ' + _nAds + ' מודעות הוחזרו לשלב הקודם' : ''));
      if (typeof openCustomerCard === 'function') openCustomerCard(d.customer_id);
    } catch (e) { toast('שגיאה: ' + (e.message || e), true); }
    return;
  }
  // קבלה רגילה אינה מסמך מס על הכנסה — ביטולה לא מפיק חשבונית זיכוי (שמזכה מע"מ
  // ומקטינה הכנסה). מבטלים רק את הקבלה ואת רישום התשלום, והחוב שהיא סגרה חוזר לפתוח.
  if (d.doc_kind === 'receipt') { await invCancelReceipt(d, _adsNote); return; }
  // מסמכי מס (חשבונית מס / מס-קבלה) — חשבונית זיכוי (330) כדין, מזכה מע"מ
  if (!confirm('לבטל את "' + (DOC_KIND_HE[d.doc_kind] || d.doc_kind) + ' ' + num + '" ע"י הפקת חשבונית זיכוי?' + _adsNote)) return;
  const parentUuid = (d.raw && d.raw.doc_uuid) || d.doc_uuid || null;
  const body = {
    // transaction_id נגזר מהמסמך המקורי — זיכוי שני לאותו מסמך מזוהה ככפילות
    transaction_id: 'emu-credit-' + (num || d.id),
    customer_id: d.customer_id, doc_kind: 'credit', credit_ref: num || null, vat_included: true,
    items: [{ details: 'ביטול / זיכוי — ' + (DOC_KIND_HE[d.doc_kind] || '') + ' ' + num, amount: 1, price: (Number(d.total) || Number(d.raw && d.raw.calculatedData && d.raw.calculatedData.price_total) || 0) }],
    comment: 'זיכוי למסמך ' + num,
  };
  if (parentUuid) body.parent = parentUuid;
  // בלי סכום ידוע נוצר מסמך זיכוי על ₪0 שלא סוגר שום חוב — עוצרים במקום
  if (!(Number(body.items[0].price) > 0)) {
    toast('לא אותר סכום המסמך המקורי — לא ניתן להפיק זיכוי אוטומטי. הפק זיכוי ידני בחשבונית ירוקה/EZcount', true);
    return;
  }
  const r = await invCall(body);
  if (r && r.ok) {
    // המסמך המקורי בוטל בזיכוי — מסומן "בוטל" (בלי כפתורי ביטול/קבלה, ולא נספר בהשלמת חוב)
    try { await db.from('documents').update({ status: 'cancelled' }).eq('id', d.id); } catch (e) { }
    let _nAds = 0; try { _nAds = await invRevertDocAds(d); } catch (e) { console.error('revert ads', e); }
    if (_nAds) {
      try { await addInteraction('customer', d.customer_id, '↩️ זיכוי למסמך ' + num + ' — ' + _nAds + ' מודעות הוחזרו לשלב הקודם'); } catch (e) { }
      toast('✓ הזיכוי הופק · ' + _nAds + ' מודעות הוחזרו לשלב הקודם');
      if (typeof openCustomerCard === 'function') openCustomerCard(d.customer_id);
    }
  }
}

/* ── חשבונית זיכוי חלקית ───────────────────────────────────────────
   זיכוי (330) על חלק מסכום חשבונית מס / מס-קבלה — למשל מודעות ששולמו ולא
   פורסמו. בניגוד ל"ביטול", המסמך המקורי נשאר בתוקף, המודעות לא משתנות,
   והתשלומים שלו לא מבוטלים. סימון: הערת המסמך מתחילה ב"זיכוי חלקי למסמך". */
function _invIsPartialCredit(d) {
  if (!d || d.doc_kind !== 'credit') return false;
  const sent = (d.raw && d.raw._sent) || {};
  return /^\s*(?:★★[^\n]*\n)?זיכוי חלקי למסמך/.test(String(sent.comment || '')) || !!(d.raw && d.raw._partialOf);
}
/* מספר המסמך שזיכוי חלקי מתייחס אליו (או null) */
function _invPartialCreditRef(d) {
  if (!_invIsPartialCredit(d)) return null;
  if (d.raw && d.raw._partialOf) return String(d.raw._partialOf);
  const m = String(((d.raw && d.raw._sent) || {}).comment || '').match(/זיכוי חלקי למסמך\s*([0-9A-Za-z-]+)/);
  return m ? m[1] : null;
}
/* סכום המסמך המקורי (כולל מע"מ) */
function _invDocTotalGross(d) {
  const cd = d && d.raw && d.raw.calculatedData;
  const t = Number(d && d.total) > 0 ? Number(d.total) : (cd && Number(cd.price_total) > 0 ? Number(cd.price_total) : 0);
  return Math.round(t * 100) / 100;
}
/* כמה כבר זוכה חלקית על המסמך, מתוך רשימת מסמכי הלקוח. פונקציה טהורה. */
function _invPartialCreditedSum(num, docs) {
  num = String(num || '').trim();
  return Math.round((docs || []).filter(x => x.status === 'issued' && _invPartialCreditRef(x) === num)
    .reduce((s, x) => s + Math.abs(_invDocTotalGross(x)), 0) * 100) / 100;
}
/* גוף ההפקה לזיכוי חלקי. מחזיר { body } או { error }. פונקציה טהורה.
   transaction_id נגזר מהמסמך + הסכום + מספר הזיכויים הקודמים: לחיצה כפולה
   לא מפיקה שני זיכויים, אבל זיכוי נוסף בהמשך אפשרי. */
function _invPartialCreditBody(d, gross, reason, alreadyCredited, kindHe) {
  const num = String((d && d.doc_number) || '').trim();
  if (!num) return { error: 'למסמך אין מספר' };
  if (!['tax_invoice', 'invoice_receipt'].includes(d.doc_kind)) return { error: 'זיכוי אפשרי רק על חשבונית מס או חשבונית מס-קבלה' };
  if (d.status !== 'issued') return { error: 'המסמך אינו בתוקף' };
  const total = _invDocTotalGross(d);
  if (!(total > 0)) return { error: 'לא אותר סכום המסמך המקורי' };
  const amt = Math.round(Number(gross) * 100) / 100;
  if (!(amt > 0)) return { error: 'יש להזין סכום זיכוי גדול מ-0' };
  const left = Math.round((total - (Number(alreadyCredited) || 0)) * 100) / 100;
  if (amt > left + 0.001) return { error: 'הסכום גבוה מהיתרה שאפשר לזכות (' + left + ')' };
  if (Math.abs(amt - total) < 0.005 && !(Number(alreadyCredited) > 0)) return { error: 'לזיכוי על כל הסכום יש להשתמש בכפתור "ביטול"' };
  const why = String(reason || '').trim();
  if (!why) return { error: 'יש לכתוב סיבה לזיכוי' };
  const body = {
    transaction_id: 'emu-pcredit-' + num + '-' + Math.round(amt * 100) + '-' + Math.round((Number(alreadyCredited) || 0) * 100),
    customer_id: d.customer_id, doc_kind: 'credit', vat_included: true,
    partial_credit: true, partial_ref: num,
    items: [{ details: 'זיכוי — ' + why + ' (ל' + (kindHe || 'מסמך') + ' ' + num + ')', amount: 1, price: amt }],
    comment: 'זיכוי חלקי למסמך ' + num + ' — ' + why,
  };
  const parentUuid = (d.raw && d.raw.doc_uuid) || d.doc_uuid || null;
  if (parentUuid) body.parent = parentUuid;
  return { body };
}

let _invPcState = null;
async function invPartialCreditOpen(docId) {
  if (typeof profile === 'undefined' || profile.role !== 'admin') { toast('זיכוי — למנהל בלבד', true); return; }
  const d = await run(db.from('documents').select('*').eq('id', docId).single());
  if (!d) { toast('מסמך לא נמצא', true); return; }
  const docs = (await db.from('documents').select('id,doc_kind,status,doc_number,total,raw').eq('customer_id', d.customer_id).eq('doc_kind', 'credit')).data || [];
  const already = _invPartialCreditedSum(d.doc_number, docs);
  const total = _invDocTotalGross(d);
  const c = (cache.customers || []).find(x => x.id === d.customer_id) || {};
  _invPcState = { d, already, total, name: c.name || ('לקוח #' + d.customer_id) };
  const kindHe = DOC_KIND_HE[d.doc_kind] || 'מסמך';
  const modal = document.getElementById('viewModal');
  modal.innerHTML = `
    <h3>↩️ חשבונית זיכוי — ${esc(_invPcState.name)}</h3>
    <p class="muted" style="font-size:.85rem">זיכוי על חלק מהסכום. ${esc(kindHe)} ${esc(d.doc_number)} נשארת בתוקף, והמודעות לא משתנות. החזר הכסף ללקוח נעשה בנפרד.</p>
    <div style="margin:8px 0;font-size:.9rem">סכום המסמך: <b>${money(total)}</b>${already > 0 ? ` · כבר זוכה: <b>${money(already)}</b>` : ''} · אפשר לזכות עד: <b>${money(Math.round((total - already) * 100) / 100)}</b></div>
    <label>סכום הזיכוי (כולל מע"מ)</label>
    <input type="number" id="pcAmt" step="0.01" min="0" oninput="_invPcPreview()">
    <label style="margin-top:8px">סיבת הזיכוי (תודפס על המסמך)</label>
    <input type="text" id="pcWhy" placeholder="למשל: 4 חצאי עמוד ששולמו ולא פורסמו" oninput="_invPcPreview()">
    <div id="pcPrev" style="margin-top:10px;font-size:.9rem"></div>
    <div class="m-actions" style="margin-top:12px">
      <button class="btn" onclick="invPartialCreditIssue()">הפק חשבונית זיכוי</button>
      <button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">ביטול</button>
    </div>`;
  document.getElementById('viewBack').classList.add('open');
  _invPcPreview();
}
function _invPcPreview() {
  const el = document.getElementById('pcPrev'); if (!el || !_invPcState) return;
  const amt = Number((document.getElementById('pcAmt') || {}).value) || 0;
  const r = _invPartialCreditBody(_invPcState.d, amt, (document.getElementById('pcWhy') || {}).value, _invPcState.already, DOC_KIND_HE[_invPcState.d.doc_kind]);
  if (r.error) { el.innerHTML = amt > 0 ? `<span style="color:var(--danger,#c0392b)">${esc(r.error)}</span>` : ''; return; }
  const vat = _invVatRate(); const base = Math.round(amt / (1 + vat) * 100) / 100;
  el.innerHTML = `בסיס: <b>${money(base)}</b> · מע"מ ${Math.round(vat * 100)}%: <b>${money(Math.round((amt - base) * 100) / 100)}</b> · סה"כ זיכוי: <b>${money(amt)}</b>`;
}
async function invPartialCreditIssue() {
  if (!_invPcState) return;
  const { d } = _invPcState;
  const amt = Number((document.getElementById('pcAmt') || {}).value) || 0;
  const why = (document.getElementById('pcWhy') || {}).value;
  const kindHe = DOC_KIND_HE[d.doc_kind] || 'מסמך';
  const r = _invPartialCreditBody(d, amt, why, _invPcState.already, kindHe);
  if (r.error) { toast(r.error, true); return; }
  const vat = _invVatRate(); const base = Math.round(amt / (1 + vat) * 100) / 100;
  if (!confirm('תצוגה מקדימה — לפני הפקה:\n\nחשבונית זיכוי ל' + _invPcState.name +
    '\nעל ' + kindHe + ' ' + d.doc_number + ' (המסמך נשאר בתוקף)' +
    '\nסיבה: ' + String(why).trim() +
    '\nבסיס: ' + money(base) + '  ·  מע"מ: ' + money(Math.round((amt - base) * 100) / 100) +
    '\nסה"כ זיכוי: ' + money(amt) +
    '\n\nלהפיק? (מסמך מס רשמי ב-EZcount)')) return;
  document.getElementById('viewBack').classList.remove('open');
  const res = await invCall(r.body);
  if (res && res.ok && res.document && res.document.id) {
    try { await db.from('documents').update({ raw: Object.assign({}, res.document.raw || {}, { _partialOf: String(d.doc_number) }) }).eq('id', res.document.id); } catch (e) { }
  }
  try { await addInteraction('customer', d.customer_id, '↩️ חשבונית זיכוי חלקית על ' + kindHe + ' ' + d.doc_number + ' — ' + money(amt) + ' · ' + String(why).trim()); } catch (e) { }
  _invPcState = null;
  if (typeof openCustomerCard === 'function') openCustomerCard(d.customer_id);
}

/* קבלת ביטול: קבלה (400) עם סכום שלילי שמבטלת קבלה קודמת ב-EZcount. אותה
   אסור לבטל שוב — ביטולה היה מפיק קבלה חיובית חדשה. */
function _invIsReceiptReversal(d) {
  if (!d || d.doc_kind !== 'receipt') return false;
  return Number(d.total) < 0 || !!(d.raw && d.raw._reverses);
}
/* גוף ההפקה של קבלת הביטול. לפי EZcount: "לביטול הקבלה מוציאים שוב את אותה
   הקבלה (type 400) רק שכל הנתונים צריכים להיות שליליים". אותו אמצעי תשלום,
   אותו סכום בסימן הפוך. transaction_id נגזר מהקבלה — לחיצה כפולה לא מפיקה
   שני ביטולים. בלי סכום ידוע — null (לא מפיקים קבלה על ₪0). פונקציה טהורה. */
function _invReceiptReverseBody(d, fallbackSum) {
  const num = String((d && d.doc_number) || '').trim();
  if (!num) return null;
  const cd = d.raw && d.raw.calculatedData;
  let sum = Number(d.total) > 0 ? Number(d.total) : (cd && Number(cd.price_total) > 0 ? Number(cd.price_total) : Number(fallbackSum) || 0);
  sum = Math.round(sum * 100) / 100;
  if (!(sum > 0)) return null;
  return {
    transaction_id: 'emu-rcpt-cancel-' + num,
    customer_id: d.customer_id, doc_kind: 'receipt',
    payment: { method: d.payment_method || 'transfer', sum: -sum },
    comment: 'ביטול קבלה מס\' ' + num,
  };
}

/* ── ביטול קבלה רגילה (בלי חשבונית זיכוי) ─────────────────────────
   _invReceiptRevertPlan: מה לבטל בכרטסת. תשלומים עם תג הקבלה נמחקים;
   כל חיוב שהם סגרו חוזר לסטטוס לפי מה ששולם עליו בלעדיהם; חיוב "מכירה
   ישירה" שהקבלה עצמה יצרה (כשלא היה חוב פתוח) מבוטל. פונקציה טהורה. */
function _invReceiptRevertPlan(num, payments, charges) {
  const tagged = (payments || []).filter(p => _icHasDocTag(p.notes, num));
  const payIds = tagged.map(p => p.id);
  const gone = new Set(payIds);
  const paidSum = Math.round(tagged.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
  const chargeIds = [...new Set(tagged.map(p => p.charge_id).filter(Boolean))];
  const cancelCharges = [], statusUpdates = [];
  for (const id of chargeIds) {
    const ch = (charges || []).find(c => c.id === id);
    if (!ch) continue;
    // חיוב שהקבלה עצמה יצרה (לא היה חוב פתוח לסגור) — מתבטל יחד איתה
    if (_icHasDocTag(ch.notes, num) && /מכירה ישירה/.test(ch.notes || '')) { cancelCharges.push(id); continue; }
    const rest = (payments || []).filter(p => p.charge_id === id && !gone.has(p.id)).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const amt = Number(ch.amount) || 0;
    const st = rest >= amt - 0.001 ? 'paid' : (rest > 0.001 ? 'partial' : (ch.invoice_number || /#doc:/.test(ch.notes || '') ? 'invoiced' : 'pending'));
    if (st !== ch.status) statusUpdates.push({ id, status: st });
  }
  return { payIds, paidSum, cancelCharges, statusUpdates };
}

async function invCancelReceipt(d, adsNote) {
  const num = String(d.doc_number || '').trim();
  if (!num) { toast('לקבלה אין מספר — לא ניתן לאתר את התשלום שלה', true); return; }
  if (_invIsReceiptReversal(d)) { toast('זו קבלת ביטול של קבלה קודמת — אותה לא מבטלים', true); return; }
  const cid = d.customer_id;
  const pays = ((await db.from('payments').select('id,charge_id,amount,notes').eq('customer_id', cid).ilike('notes', '%#doc:' + num + '%')).data || [])
    .filter(p => _icHasDocTag(p.notes, num));
  const chIds = [...new Set(pays.map(p => p.charge_id).filter(Boolean))];
  const chs = chIds.length ? ((await db.from('charges').select('id,amount,status,notes,invoice_number').in('id', chIds)).data || []) : [];
  const allPays = chIds.length ? ((await db.from('payments').select('id,charge_id,amount,notes').in('charge_id', chIds)).data || []) : [];
  const plan = _invReceiptRevertPlan(num, [...allPays, ...pays.filter(p => !allPays.some(a => a.id === p.id))], chs);
  const rev = _invReceiptReverseBody(d, plan.paidSum);
  if (!rev) { toast('לא אותר סכום הקבלה ' + num + ' — לא ניתן לבטל אותה ב-EZcount אוטומטית. שום דבר לא שונה', true); return; }
  if (!confirm('לבטל את הקבלה ' + num + '?\n\n' +
    '• ב-EZcount תופק קבלת ביטול: קבלה על ' + money(rev.payment.sum) + ' (אותה קבלה בסכום שלילי — כך EZcount מבטל קבלה).\n' +
    '• לא מופקת חשבונית זיכוי — קבלה אינה מסמך הכנסה.\n' +
    (plan.payIds.length ? '• רישום התשלום (' + money(plan.paidSum) + ') יימחק מהכרטסת, והחוב שהקבלה סגרה יחזור לפתוח.' : '• לא נמצא בכרטסת תשלום של הקבלה — הכרטסת לא תשתנה.') + (adsNote || ''))) return;
  // קודם EZcount: אם ההפקה נכשלה — לא משנים כלום במערכת
  let data = null;
  try {
    const r = await db.functions.invoke('ezcount-doc', { body: rev });
    if (r.error) {
      let msg = 'שגיאה';
      try { if (r.error.context && typeof r.error.context.json === 'function') { const j = await r.error.context.json(); msg = j.detail || j.error || msg; } } catch (e) { }
      throw new Error(msg);
    }
    data = r.data;
  } catch (e) { toast('הביטול ב-EZcount נכשל: ' + (e.message || e) + ' — שום דבר לא שונה', true); return; }
  if (!data || !data.ok) { toast('הביטול ב-EZcount נכשל: ' + ((data && data.error) || 'לא ידוע') + ' — שום דבר לא שונה', true); return; }
  const revNum = (data.document && data.document.doc_number) ? String(data.document.doc_number) : '';
  try { if (data.document && data.document.id) await db.from('documents').update({ raw: { ...(data.document.raw || {}), _reverses: num } }).eq('id', data.document.id); } catch (e) { }
  try {
    if (plan.payIds.length) { const { error } = await db.from('payments').delete().in('id', plan.payIds); if (error) throw error; }
    for (const u of plan.statusUpdates) { const { error } = await db.from('charges').update({ status: u.status }).eq('id', u.id); if (error) throw error; }
    if (plan.cancelCharges.length) { const { error } = await db.from('charges').update({ status: 'cancelled' }).in('id', plan.cancelCharges); if (error) throw error; }
    // מסמך המקור שהקבלה סגרה — חוזר ל"פתוח" (כדי ש"לקוח שילם" יציע אותו שוב)
    try { await db.from('documents').update({ settled_at: null, settled_by_doc: null }).eq('customer_id', cid).eq('settled_by_doc', num); } catch (e) { }
    await db.from('documents').update({ status: 'cancelled' }).eq('id', d.id);
    try { await invRevertDocAds(d); } catch (e) { console.error('revert ads', e); }
    try { await addInteraction('customer', cid, '🚫 בוטלה קבלה ' + num + ' · ב-EZcount הופקה קבלת ביטול ' + revNum + (plan.payIds.length ? ' · נמחק תשלום ' + money(plan.paidSum) : '')); } catch (e) { }
    toast('✓ הקבלה ' + num + ' בוטלה · ב-EZcount הופקה קבלת ביטול ' + revNum + (plan.payIds.length ? ' · התשלום הוסר מהכרטסת' : ''));
  } catch (e) { toast('קבלת הביטול ' + revNum + ' הופקה ב-EZcount, אבל עדכון הכרטסת נכשל: ' + (e.message || e), true); }
  if (typeof openCustomerCard === 'function') openCustomerCard(cid);
}

/* ── קישור מסמך ↔ מודעות ─────────────────────────────────────────
   בהפקה: מסמנים את המודעות "חשבונית הופקה" ושומרים על המסמך
   (documents.ad_links) את השלב שהיה להן קודם + מצב "חויב מראש" של החוזה.
   בביטול/זיכוי: מחזירים בדיוק את מה שהמסמך הזה שינה. מודעה שכבר הייתה
   "חויבה/שולמה" לפני המסמך לא נרשמת — ביטולו לא נוגע בה. */
async function invLinkAdsToDoc(doc, adIds, contractId) {
  const ids = new Set((adIds || []).map(Number).filter(Boolean));
  let contractPrev = null;
  if (contractId) {
    try {
      const { data: k } = await db.from('contracts').select('prepaid').eq('id', contractId).single();
      contractPrev = !!(k && k.prepaid);
      const { data: kAds } = await db.from('ads').select('id').eq('contract_id', contractId).not('status', 'in', '("cancelled","rejected")');
      (kAds || []).forEach(a => ids.add(a.id));
    } catch (e) { }
  }
  let changed = [];
  if (ids.size) {
    const { data: cur } = await db.from('ads').select('id,deal_stage').in('id', [...ids]);
    changed = (cur || []).filter(a => !['invoiced', 'paid'].includes(a.deal_stage)).map(a => ({ id: a.id, prev: a.deal_stage || null }));
  }
  // שמירה רק כשלמסמך עוד אין קישור — "מסמך קיים" שחוזר (duplicate) לא דורס את המקור
  if (doc && doc.id && !doc.ad_links && (changed.length || contractId)) {
    const links = { ads: changed };
    if (contractId) links.contract = { id: contractId, prev_prepaid: contractPrev };
    try { await db.from('documents').update({ ad_links: links }).eq('id', doc.id); } catch (e) { /* עמודת ad_links אולי לא קיימת במופע — לא חוסם */ }
  }
  if (ids.size) {
    await db.from('ads').update({ deal_stage: 'invoiced' }).in('id', [...ids]).or('deal_stage.is.null,deal_stage.neq.paid');
    // עדכון הפלטפלן הפתוח (מודעות בזיכרון) — אחרת עריכה שם מחזירה את הערך הישן
    if (typeof _fpAds !== 'undefined' && Array.isArray(_fpAds)) _fpAds.forEach(a => { if (ids.has(a.id) && a.deal_stage !== 'paid') a.deal_stage = 'invoiced'; });
  }
  if (contractId) await markContractPrepaid(contractId);
}

/* תצוגה מקדימה לחלון אישור הביטול: מה invRevertDocAds תעשה למודעות — בלי לשנות כלום.
   אותם תנאים בדיוק כמו בפונקציה עצמה. */
async function invDocAdsPreview(d) {
  if (!d) return '';
  if (d.settled_at) return '📌 המודעות לא ישתנו — המסמך כבר נסגר במסמך תשלום שנשאר בתוקף, והמודעות נשארות מחויבות.';
  const links = d.ad_links;
  if (links && typeof links === 'object') {
    const ads = Array.isArray(links.ads) ? links.ads : [];
    let n = 0;
    if (ads.length) {
      const { data: cur } = await db.from('ads').select('id,deal_stage').in('id', ads.map(a => a.id));
      n = (cur || []).filter(a => a.deal_stage === 'invoiced').length;
    }
    const parts = [];
    if (n) parts.push('📌 ' + n + ' מודעות יחזרו לשלב שלפני החשבונית (לא חויבו).');
    else if (ads.length) parts.push('📌 המודעות לא ישתנו — המודעות של המסמך כבר שולמו או ששונו ידנית.');
    else parts.push('📌 למסמך לא משויכות מודעות — שום מודעה לא תשתנה.');
    if (links.contract && links.contract.id && links.contract.prev_prepaid === false) parts.push('📌 החוזה יחזור למצב "לא חויב מראש".');
    return parts.join('\n');
  }
  return '📌 מסמך ישן — לא נשמר בו אילו מודעות חויבו. אם יימצאו מודעות מתאימות, תישאל עליהן בנפרד.';
}

/* ביטול מסמך → החזרת המודעות לשלב שהיה להן לפני ההפקה. מחזיר מס' מודעות ששוחזרו. */
async function invRevertDocAds(d) {
  // חשבון עסקה שכבר נסגר במס-קבלה — המודעות חויבו בפועל במסמך התשלום שנשאר בתוקף
  if (!d || d.settled_at) return 0;
  const links = d.ad_links;
  if (links && typeof links === 'object') {
    let n = 0;
    const ads = Array.isArray(links.ads) ? links.ads : [];
    if (ads.length) {
      // רק מודעות שעדיין "חשבונית הופקה" — מודעה ששולמה או שונתה ידנית בינתיים נשארת
      const { data: cur } = await db.from('ads').select('id,deal_stage').in('id', ads.map(a => a.id));
      const still = new Set((cur || []).filter(a => a.deal_stage === 'invoiced').map(a => a.id));
      const byPrev = {};
      ads.filter(a => still.has(a.id)).forEach(a => { const k = a.prev || ''; (byPrev[k] = byPrev[k] || []).push(a.id); });
      for (const [prev, ids] of Object.entries(byPrev)) {
        await db.from('ads').update({ deal_stage: prev || null }).in('id', ids).eq('deal_stage', 'invoiced');
        n += ids.length;
      }
    }
    if (links.contract && links.contract.id && links.contract.prev_prepaid === false) {
      try { await db.from('contracts').update({ prepaid: false }).eq('id', links.contract.id); } catch (e) { }
    }
    return n;
  }
  // מסמך ישן (לפני שנשמר הקישור) — מאתרים לפי הגיליונות שרשומים בחיוב של המסמך,
  // ומבקשים אישור: אולי המודעות חויבו גם במסמך אחר (למשל ביטול כפילות)
  const num = String(d.doc_number || '').trim();
  if (!num) return 0;
  const _c1 = (await db.from('charges').select('description,notes,invoice_number').eq('customer_id', d.customer_id).eq('invoice_number', num)).data || [];
  const _c2 = (await db.from('charges').select('description,notes,invoice_number').eq('customer_id', d.customer_id).ilike('notes', '%#doc:' + num + '%')).data || [];
  const nums = new Set();
  _c1.concat(_c2).filter(c => String(c.invoice_number || '') === num || _icHasDocTag(c.notes, num)).forEach(c => {
    const m = String(c.description || '').match(/גיליון[ ]*([0-9][0-9, ]*)/);
    if (m) (m[1].match(/\d+/g) || []).forEach(x => nums.add(Number(x)));
  });
  if (!nums.size) return 0;
  const { data: iss } = await db.from('issues').select('id,issue_number').in('issue_number', [...nums]);
  if (!iss || !iss.length) return 0;
  const { data: ads } = await db.from('ads').select('id').eq('customer_id', d.customer_id).eq('deal_stage', 'invoiced')
    .in('issue_id', iss.map(i => i.id)).not('status', 'in', '("cancelled","rejected")');
  if (!ads || !ads.length) return 0;
  if (!confirm('מסמך ישן — לא נשמר בו אילו מודעות חויבו.\nנמצאו ' + ads.length + ' מודעות של הלקוח בגיליון ' + [...nums].sort((a, b) => a - b).join(', ') +
    ' שמסומנות "חשבונית הופקה".\n\nלהחזיר אותן ל"סוכם"?\n(בטל אם הן חויבו גם במסמך אחר שנשאר בתוקף)')) return 0;
  await db.from('ads').update({ deal_stage: 'agreed' }).in('id', ads.map(a => a.id)).eq('deal_stage', 'invoiced');
  return ads.length;
}

/* סימון חוזה "חויב מראש" אחרי הפקת חשבונית עליו: הדגל + המודעות
   הקיימות של החוזה. מודעות עתידיות ייוולדו מסומנות (subscriptions.js). */
async function markContractPrepaid(contractId) {
  await db.from('contracts').update({ prepaid: true }).eq('id', contractId);
  await db.from('ads').update({ deal_stage: 'invoiced' }).eq('contract_id', contractId)
    .not('status', 'in', '("cancelled","rejected")').or('deal_stage.is.null,deal_stage.neq.paid');
}

/* מזהה עסקה אחרי ביטול: transaction_id קבוע (חודשי / גיליון / צ'אט) מגן מכפילות,
   אבל אחרי שהמסמך בוטל — אותו מזהה מחזיר מ-EZcount את המסמך המבוטל במקום להפיק
   חדש. לכן הפקה מחדש מקבלת סיומת R1, R2... (רק כשקיים מסמך מבוטל במזהה הקודם). */
function invTxnVariant(txn, n) {
  if (!n) return txn;
  const suf = '-R' + n;
  return (txn.length + suf.length <= 45 ? txn : txn.slice(0, 45 - suf.length)) + suf;
}
async function invFreshTxn(txn) {
  if (!txn) return txn;
  const cands = []; for (let n = 0; n <= 9; n++) cands.push(invTxnVariant(txn, n));
  try {
    const { data } = await db.from('documents').select('transaction_id,status').in('transaction_id', cands);
    const cancelled = new Set((data || []).filter(d => d.status === 'cancelled').map(d => d.transaction_id));
    // המזהה הראשון שאינו של מסמך מבוטל — אם יש בו מסמך תקף, השרת יחזיר אותו (הגנת הכפילות נשמרת)
    return cands.find(c => !cancelled.has(c)) || txn;
  } catch (e) { return txn; }
}

/* קישור לתשלום באשראי למסמך חיוב (חשבון עסקה / חשבונית מס), דרך נקודת הקצה pay-link
   של המופע (mgrPayLinkMint). body.pay_link: 'amount' (ברירת מחדל — סכום המסמך כולל מע"מ),
   'balance' (כל היתרה הפתוחה), 'none'. מסמך תשלום / מופע בלי סליקה / סוכן ללקוח לא שלו — בלי קישור. */
async function invPayLinkFor(body) {
  const mode = body.pay_link || 'amount';
  if (mode === 'none' || !['proforma', 'tax_invoice'].includes(body.doc_kind) || !body.customer_id) return null;
  if (typeof mgrPayLinkMint !== 'function') return null;
  try {
    let amt = 0;
    if (mode === 'amount') {
      const base = (body.items || []).reduce((t, it) => t + (Number(it.amount) || 0) * (Number(it.price) || 0), 0);
      amt = Math.round((body.vat_included ? base : base * (1 + _invVatRate())) * 100) / 100;
      if (!(amt > 0)) return null;
    }
    const r = await mgrPayLinkMint(Number(body.customer_id), amt, amt > 0 ? { note: String(body.comment || '').slice(0, 120) } : {});
    if (r && r.link && r.link.url) return r.link.url;
    if (r && r.err) console.warn('pay-link', r.err);
  } catch (e) { console.warn('pay-link', e); }
  return null;
}

/* ללקוח אין מייל: חלון קטן — הזנת מייל, שמירה בכרטיס הלקוח ושליחת המסמך שהופק
   (send-email עם attach_document_id — מוריד את ה-PDF בשרת). "דלג" — ממשיכים בלי. */
function invAskEmailAndSend(cid, doc, kind, payUrl) {
  return new Promise(resolve => {
    const c = (cache.customers || []).find(x => x.id === cid) || {};
    const label = (DOC_KIND_HE[kind] || 'מסמך') + (doc.doc_number ? ' ' + doc.doc_number : '');
    document.getElementById('invMailOv')?.remove();
    const ov = document.createElement('div');
    ov.id = 'invMailOv';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.45);padding:16px';
    ov.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:440px;width:100%;padding:18px;box-shadow:0 20px 60px rgba(0,0,0,.3)">
      <h3 style="margin:0 0 6px">✉️ ללקוח אין מייל</h3>
      <p style="font-size:.9rem;margin:0 0 10px">${esc(label)} הופק ל<b>${esc(c.name || 'לקוח')}</b>, אבל אין לו מייל בכרטיס. הזן מייל — הוא יישמר בכרטיס והמסמך יישלח אליו עכשיו.</p>
      <input type="email" id="invMailInp" dir="ltr" placeholder="name@example.com" style="width:100%">
      <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
        <button class="btn" id="invMailBtn">💾 שמור ושלח</button>
        <button class="btn btn-ghost" id="invMailSkip">דלג</button>
      </div></div>`;
    document.body.appendChild(ov);
    const done = () => { ov.remove(); resolve(); };
    ov.querySelector('#invMailSkip').onclick = done;
    const inp = ov.querySelector('#invMailInp');
    setTimeout(() => inp.focus(), 50);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') ov.querySelector('#invMailBtn').click(); });
    ov.querySelector('#invMailBtn').onclick = async () => {
      const em = String(inp.value || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { toast('כתובת מייל לא תקינה', true); return; }
      const btn = ov.querySelector('#invMailBtn'); btn.disabled = true; btn.textContent = 'שולח...';
      try {
        const up = await db.from('customers').update({ email: em }).eq('id', cid);
        if (up.error) throw up.error;
        if (c.id) c.email = em;
        const { data, error } = await db.functions.invoke('send-email', { body: {
          to: em, customer_id: cid, attach_document_id: doc.id,
          subject: label + ' — @@PAPER_NAME@@',
          body: 'שלום ' + (c.name || '') + ',\nמצורף ' + label + '.\n' + (payUrl ? 'לתשלום מאובטח באשראי: ' + payUrl + '\n' : '') + 'תודה רבה, @@PAPER_NAME@@ · @@PAPER_PHONE@@',
        } });
        if (error || !data || !data.ok) {
          let m = '';
          try { if (error && error.context && typeof error.context.json === 'function') { const j = await error.context.json(); m = j.detail || j.error || ''; } } catch (e) { }
          throw new Error(m || (data && (data.detail || data.error)) || 'שליחת המייל נכשלה');
        }
        try { await addInteraction('customer', cid, '✉️ ' + label + ' נשלח במייל ל-' + em + ' (המייל נוסף לכרטיס)'); } catch (e) { }
        toast('✅ המייל נשמר בכרטיס ו' + label + ' נשלח ל-' + em);
        done();
      } catch (e) {
        btn.disabled = false; btn.textContent = '💾 שמור ושלח';
        toast('נכשל: ' + String(e && e.message || e), true);
      }
    };
  });
}

/* opts.stay — הפקה רצופה (חיוב הגיליון): לא קופצים לכרטיס הלקוח אחרי ההפקה,
   רק הודעת אישור + התראה אם ללקוח אין מייל, והקורא חוזר לרשימה ללקוח הבא */
/* משפט קבוע בחשבונית ללקוח — settings.invoice_fixed_notes = {"<cid>": "טקסט"}.
   מתווסף להערות של כל מסמך שמופק ללקוח דרך invCall (גיליון / חודשי / אוטומטי / ידני). */
const INV_FIXED_KEY = 'invoice_fixed_notes';
function _invFixedMap() { try { const o = JSON.parse((cache.settings || {})[INV_FIXED_KEY] || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } }
function invFixedNote(cid) { return cid ? String(_invFixedMap()[String(Number(cid))] || '').trim() : ''; }
async function invFixedNoteEdit(cid) {
  if (typeof profile === 'undefined' || profile.role !== 'admin') return;
  cid = Number(cid);
  const cur = invFixedNote(cid);
  const v = prompt('משפט קבוע שיופיע בהערות של כל חשבונית ללקוח זה (ריק = ללא):', cur);
  if (v === null) return;
  const m = _invFixedMap();
  const t = String(v).replace(/\s+/g, ' ').trim().slice(0, 300);
  if (t) m[String(cid)] = t; else delete m[String(cid)];
  const val = JSON.stringify(m);
  try {
    await run(db.from('settings').upsert({ key: INV_FIXED_KEY, value: val }, { onConflict: 'key' }));
    if (cache.settings) cache.settings[INV_FIXED_KEY] = val;
    toast(t ? '✓ המשפט יופיע בכל חשבונית של הלקוח' : 'המשפט הקבוע הוסר');
    try { await addInteraction('customer', cid, t ? '🧾 משפט קבוע בחשבונית: ' + t : '🧾 הוסר המשפט הקבוע בחשבונית'); } catch (e) { }
  } catch (e) { toast('שמירה נכשלה', true); }
  if (typeof openCustomerCard === 'function') openCustomerCard(cid);
}

/* נעילת transaction_id בזמן הפקה — EZcount מחזיר שגיאה 3.1 ומזהיר מחסימה (DOS)
   כששולחים אותו transaction_id במקביל (למשל לחיצה כפולה על "הפק ושלח", או הפקה
   אוטומטית שרצה בזמן הפקה ידנית). בקשה שנייה עם אותו מזהה נעצרת כאן ולא נשלחת. */
const _invTxnBusy = new Set();
function invTxnLock(txn) {
  if (!txn) return true;
  const k = String(txn);
  if (_invTxnBusy.has(k)) return false;
  _invTxnBusy.add(k);
  return true;
}
function invTxnUnlock(txn) { if (txn) _invTxnBusy.delete(String(txn)); }
const INV_TXN_BUSY_MSG = 'המסמך הזה כבר בהפקה — המתן לסיום (לא נשלח שוב)';

async function invCall(body, opts = {}) {
  const _lockTxn = body && body.transaction_id;
  if (!invTxnLock(_lockTxn)) { toast(INV_TXN_BUSY_MSG, true); return { ok: false, error: INV_TXN_BUSY_MSG }; }
  try { return await _invCallInner(body, opts); } finally { invTxnUnlock(_lockTxn); }
}
async function _invCallInner(body, opts = {}) {
  // סוכן: חשבון עסקה / חשבונית מס עוברים לאישור מנהל (לא מופקים ישירות)
  if (invNeedsApproval(body)) return invApprovalSubmit(body, opts.src);
  toast('מפיק מסמך...');
  try {
    if (body.transaction_id) body.transaction_id = await invFreshTxn(body.transaction_id);
    // קישור לתשלום באשראי — מודפס בהערות המסמך (מגיע ללקוח גם במייל של EZcount)
    const _origComment = body.comment;
    const _payUrl = await invPayLinkFor(body);
    if (_payUrl) body.comment = (body.comment ? body.comment + ' · ' : '') + 'לתשלום מאובטח באשראי: ' + _payUrl;
    // משפט קבוע ללקוח (כרטיס הלקוח → כספים) — בראש ההערות, בשורה נפרדת ובולטת
    const _fixed = invFixedNote(body.customer_id);
    if (_fixed) body.comment = '★★ ' + _fixed + ' ★★' + (body.comment ? '\n' + body.comment : '');
    const _payMode = body.pay_link; delete body.pay_link;
    const { data, error } = await db.functions.invoke('ezcount-doc', { body });
    // ספר החוב / התיאור הפנימי — בלי הקישור
    body.comment = _origComment; if (_payMode) body.pay_link = _payMode;
    if (error) {
      let msg = 'שגיאה';
      try { if (error.context && typeof error.context.json === 'function') { const j = await error.context.json(); msg = j.detail || j.error || msg; } } catch (e) { }
      toast('נכשל: ' + msg, true);
      if (body.customer_id && !opts.stay) openCustomerCard(body.customer_id);
      return;
    }
    if (data && data.ok) {
      const _num = (data.document && data.document.doc_number) ? data.document.doc_number : '';
      let _needEmail = false;
      if (opts.stay) {
        const _c = (cache.customers || []).find(x => x.id === Number(body.customer_id)) || {};
        const _em = String(_c.email || '').trim();
        const _auto = String((cache.settings || {}).ezcount_autosend || '') === '1';
        const _pl = _payUrl ? ' · כולל קישור לתשלום באשראי' : '';
        if (!_em) { _needEmail = true; toast('✅ הופק מסמך ' + _num + ' ל' + (_c.name || 'לקוח') + _pl + ' · ⚠ ללקוח אין מייל — המסמך לא נשלח אליו', true); }
        else toast('✅ הופק מסמך ' + _num + ' ל' + (_c.name || 'לקוח') + (_auto ? ' · נשלח במייל ל-' + _em : '') + _pl);
      } else toast('✅ הופק מסמך ' + _num + ' — ה-PDF יהיה מוכן בעוד רגע');
      // opts.noLedger: התשלום כבר רשום בספר החוב (מס-קבלה אוטומטית אחרי "רישום תשלום") — לא רושמים שוב
      if (typeof applyInvoiceToLedger === 'function' && !opts.noLedger) { try { await applyInvoiceToLedger(body, data.document); } catch (e) { console.error('ledger sync', e); toast('⚠ שגיאה בסנכרון ספר החוב' + (e && e.message ? ': ' + e.message : '') + ' — בדוק כרטסת הלקוח ידנית', true); } }
      // מסמך תשלום המשויך למסמך מקור (parent) — מסמנים את המקור כסגור,
      // כדי ש"לקוח שילם" בצ'אט לא יציע אותו שוב (קבלה כפולה). עד עכשיו
      // רק הצ'אט סימן settled_at; הפקה מכרטיס הלקוח השאירה אותו "פתוח".
      if (body.parent && ['invoice_receipt', 'receipt'].includes(body.doc_kind) && body.customer_id) {
        try {
          const { data: _srcs } = await db.from('documents').select('*').eq('customer_id', body.customer_id)
            .in('doc_kind', ['proforma', 'tax_invoice']).is('settled_at', null).limit(100);
          const _src = (_srcs || []).find(d => typeof _icProformaUuid === 'function' && _icProformaUuid(d) === body.parent);
          if (_src) await db.from('documents').update({
            settled_at: new Date().toISOString(),
            settled_by_doc: (data.document && data.document.doc_number) ? String(data.document.doc_number) : null,
          }).eq('id', _src.id);
        } catch (e) { /* עמודת settled_at אולי לא קיימת במופע — לא חוסם */ }
      }
      // סימון המודעות "חשבונית הופקה" + שמירת הקישור על המסמך (לשחזור בביטול).
      // חשבונית על חוזה שלם: גם דגל "חויב מראש" (מודעות עתידיות מהחוזה ייוולדו מסומנות)
      try { await invLinkAdsToDoc(data.document, body.ad_ids, body.contract_ref || null); } catch (e) { console.error('mark invoiced', e); }
      // הפקה רצופה ללקוח בלי מייל — הזדמנות להוסיף מייל ולשלוח את המסמך מיד
      if (_needEmail && !opts.noAskEmail && data.document && data.document.id) await invAskEmailAndSend(Number(body.customer_id), data.document, body.doc_kind, _payUrl);
    } else if (data && data.status === 'pending_allocation') {
      toast('ממתין למספר הקצאה מרשות המסים — בדוק ב-EZcount', true);
    } else {
      toast('נכשל: ' + (data && data.error ? data.error : ''), true);
    }
    if (body.customer_id && !opts.stay) openCustomerCard(body.customer_id);
    if (data && _payUrl) data.pay_url = _payUrl; // לשליחה אוטומטית — הקישור לגוף המייל
    return data;
  } catch (e) { toast('שגיאה: ' + e, true); }
}

/* עטיפת openCustomerCard — מזריק את פאנל החשבוניות אחרי רינדור הכרטיס */
(function () {
  const orig = window.openCustomerCard;
  if (typeof orig === 'function' && !orig._invWrapped) {
    const wrapped = async function (id) {
      const r = await orig.apply(this, arguments);
      try {
        if (invoicesOn()) {
          const c = (typeof _customers !== 'undefined' && _customers.find(x => x.id === id)) || ((typeof cache !== 'undefined' && cache.customers) || []).find(x => x.id === id) || { id, order_doc_type: 'proforma' };
          const docs = await loadCustomerDocs(id);
          const _issMap = {};
          try {
            const { data: _chs } = await db.from('charges').select('invoice_number,description,notes').eq('customer_id', id);
            (_chs || []).forEach(ch => {
              const _num = ch.invoice_number || ((String(ch.notes || '').match(/#doc:([0-9]+)/) || [])[1]);
              const _m = String(ch.description || '').match(/גיליון[ ]*[0-9][0-9, ]*/);
              if (_num && _m) _issMap[_num] = _m[0].trim();
            });
          } catch (e) { }
          invEnsureStyles();
          const modal = document.getElementById('viewModal');
          if (modal) { const div = document.createElement('div'); div.innerHTML = invPanelHtml(c, docs, _issMap); (document.getElementById('ccInvoices') || modal).appendChild(div); }
        }
      } catch (e) { console.error('inv panel', e); }
      return r;
    };
    wrapped._invWrapped = true;
    window.openCustomerCard = wrapped;
  }
})();

/* ── חשבונית מס קבלה ישירות מכרטיס הלקוח ──────────────────────────
   מפיק מסמך תשלום (invoice_receipt) עם החוב הפתוח של הלקוח נטען דינמית,
   ומוסיף כפתור לצד "הפקת חשבונית" בכרטיס הלקוח. */
async function invIssueReceiptDirect(cid) {
  if (typeof checkCustomerStatusGate === 'function') {
    const _okS = await checkCustomerStatusGate(cid, 'הפקת חשבונית מס קבלה');
    if (!_okS) return;
  }
  const c = _customers.find(x => x.id === cid) || await custLoad(cid, { required: true });
  await invOpenModal(c, 'invoice_receipt', true);
}

/* ============================================================
   הפקת חשבונית ממודעות (שיוך ישיר) — פיצ'ר "סנכרון בין השדות"
   ------------------------------------------------------------
   בונה שורות מתוך שורות מודעה (ads) ומעביר ad_ids מפורשים ל-invOpenModal,
   כדי שאפשר להפיק חשבונית ישירות ממודעה בודדת או מחבילת מודעות של חוזה.
   בורר סוג-מסמך (חשבון עסקה / חשבונית מס / מס-קבלה) — הפקה רק אחרי אישור.
   ============================================================ */
function _invAdLine(a) {
  const _iss = ((typeof cache !== 'undefined' && cache.issues) || []).find(i => i.id === a.issue_id);
  const _issTxt = _iss ? ' — גיליון ' + _iss.issue_number : '';
  const _type = (typeof nameOf === 'function' ? nameOf('priceList', a.price_item_id) : '') || '';
  const details = (a.title && String(a.title).trim()) ? String(a.title).trim() + _issTxt
    : ((_type || 'מודעת פרסום') + _issTxt);
  const price = Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0));
  return { details, amount: 1, price };
}

let _invPick = null; // {cust, lines, adIds, label}
function invPickDocKind(cust, lines, adIds, label) {
  _invPick = { cust, lines, adIds, label: label || null };
  document.getElementById('invPickOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'invPickOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  const total = lines.reduce((s, l) => s + (Number(l.amount) || 1) * (Number(l.price) || 0), 0);
  const close = "document.getElementById('invPickOv').remove();";
  const open = (kind, pay, vatInc) => `${close} invOpenModal(_invPick.cust, '${kind}', ${pay}, {lines:_invPick.lines, adIds:_invPick.adIds, label:_invPick.label${vatInc != null ? ', vatInc:' + vatInc : ''}})`;
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:14px;padding:18px;max-width:460px;width:92%;direction:rtl">
    <h3 style="margin:0 0 4px">🧾 הפקת חשבונית — ${esc(cust.name)}</h3>
    <p class="muted" style="font-size:.83rem;margin:0 0 4px">${label ? esc(label) + ' · ' : ''}${lines.length} שורות · ${money(total)} (לפני מע"מ)</p>
    <div class="muted" style="font-size:.78rem;margin:0 0 14px">אפשר לערוך את השורות במסך הבא לפני ההפקה.</div>
    <div style="display:flex;flex-direction:column;gap:10px">
      <button class="btn" onclick="${open('proforma', false)}">חשבון עסקה</button>
      <button class="btn" onclick="${open('tax_invoice', false)}">חשבונית מס</button>
      <button class="btn" onclick="${open('invoice_receipt', true, false)}">חשבונית מס קבלה</button>
      <button class="btn btn-ghost" onclick="${close}">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
}

/* הפקה מרשימת מודעות (עם שיוך ad_ids) */
async function invIssueFromAds(cust, adRows, label) {
  if (!cust) { toast('לקוח לא נמצא', true); return; }
  if (!adRows || !adRows.length) { toast('אין מודעות לחיוב', true); return; }
  if (typeof checkCustomerStatusGate === 'function') {
    const _ok = await checkCustomerStatusGate(cust.id, 'הפקת חשבונית'); if (!_ok) return;
  }
  const lines = adRows.map(_invAdLine).filter(l => l.price > 0);
  if (!lines.length) { toast('למודעות שנבחרו אין מחיר', true); return; }
  invPickDocKind(cust, lines, adRows.map(a => a.id), label);
}

/* הפקה ממודעה בודדת (מכרטיס הלקוח / מהגיליון) — נושאת את שיוך החוזה שלה */
async function invIssueFromAd(adId) {
  const a = (await run(db.from('ads').select('*').eq('id', adId).limit(1)))[0];
  if (!a) { toast('מודעה לא נמצאה', true); return; }
  const cust = (typeof _customers !== 'undefined' && (_customers || []).find(x => x.id === a.customer_id))
    || ((typeof cache !== 'undefined' && cache.customers) || []).find(x => x.id === a.customer_id)
    || await custLoad(a.customer_id);
  let label = 'מודעה בודדת';
  if (a.contract_id) {
    const _ct = (await run(db.from('contracts').select('id,price_item_id,total_inserts').eq('id', a.contract_id).limit(1)))[0];
    if (_ct) label = 'משויך לחוזה #' + _ct.id + (typeof nameOf === 'function' ? ' — ' + (nameOf('priceList', _ct.price_item_id) || '') : '');
  }
  await invIssueFromAds(cust, [a], label);
}

/* ============================================================
   אישור מנהל לחשבוניות של סוכן (2026-12-07)
   ------------------------------------------------------------
   סוכן (role 'sales') שמפיק חשבון עסקה / חשבונית מס — מכל מסך — לא מפיק
   ישירות: הבקשה נשמרת ב-invoice_requests (status 'pending_approval',
   final_fields = גוף ההפקה המלא). המנהל מאשר → invCall מהחשבון שלו (כולל
   רישום החוב והחלפת חיובי המודעות), או דוחה עם סיבה. מ-7.12.2026 גם קבלה
   ומס-קבלה עוברים לאישור (לסוכן אין הרשאה לרשום תשלום בכרטסת).
   דורש מיגרציה 2026-12-07_invoice_approval.sql.
   ============================================================ */
const INV_APPROVAL_KINDS = ['proforma', 'tax_invoice', 'invoice_receipt', 'receipt'];
function invNeedsApproval(body) {
  return typeof profile !== 'undefined' && profile && profile.role === 'sales' && body && INV_APPROVAL_KINDS.includes(body.doc_kind);
}
/* סכום המסמך לתצוגה (כולל מע"מ) מתוך שורות הגוף */
function _invApprTotal(body) {
  if (body.action === 'cancel') return Number(body.total) || 0;
  // מסמך תשלום: הסכום שהתקבל (ברוטו) — בקבלה אין שורות פריט
  if (body.payment && Number(body.payment.sum) > 0) return Math.round(Number(body.payment.sum) * 100) / 100;
  let base = 0; (body.items || []).forEach(it => base += (Number(it.amount) || 1) * (Number(it.price) || 0));
  return Math.round((body.vat_included ? base : base * (1 + _invVatRate())) * 100) / 100;
}
async function invApprovalSubmit(body, src) {
  const custName = nameOf('customers', body.customer_id) || ('לקוח #' + body.customer_id);
  const total = _invApprTotal(body);
  const text = (DOC_KIND_HE[body.doc_kind] || 'חשבונית') + ' ל' + custName + ' — ' + money(total);
  const { error } = await db.from('invoice_requests').insert({
    user_id: profile.id, raw_text: text, status: 'pending_approval', final_fields: body,
    parsed_json: { approval: true, src: src || 'card', customer_id: body.customer_id, total },
  });
  if (error) {
    toast('שליחה לאישור נכשלה' + (/check constraint/i.test(error.message || '') ? ' — צריך להריץ את מיגרציית 2026-12-07_invoice_approval' : ': ' + error.message), true);
    return { ok: false, error: error.message };
  }
  try { await addInteraction('customer', body.customer_id, '📨 נשלח לאישור מנהל: ' + text); } catch (e) { }
  toast('📨 נשלח לאישור מנהל — ' + text + '. המסמך יופק אחרי האישור');
  return { ok: false, pending_approval: true };
}

/* בקשת ביטול של סוכן: final_fields = { action:'cancel', doc_id, ... } */
async function invApprovalSubmitCancel(d) {
  const num = String(d.doc_number || '').trim();
  const kindHe = DOC_KIND_HE[d.doc_kind] || 'מסמך';
  const gross = (typeof _invDocGross === 'function') ? _invDocGross(d) : (Number(d.total) || 0);
  const why = prompt('בקשה לביטול ' + kindHe + ' ' + num + ' — הבקשה תעבור לאישור מנהל.\nסיבת הביטול:', '');
  if (why === null) return;
  const custName = nameOf('customers', d.customer_id) || ('לקוח #' + d.customer_id);
  const text = 'ביטול ' + kindHe + ' ' + num + ' ל' + custName + (gross ? ' — ' + money(gross) : '');
  const { error } = await db.from('invoice_requests').insert({
    user_id: profile.id, raw_text: text, status: 'pending_approval',
    final_fields: { action: 'cancel', doc_id: d.id, customer_id: d.customer_id, doc_kind: d.doc_kind, doc_number: num, total: gross, reason: (why || '').trim().slice(0, 300) },
    parsed_json: { approval: true, src: 'cancel', customer_id: d.customer_id, total: gross },
  });
  if (error) { toast('שליחת הבקשה לאישור נכשלה: ' + error.message, true); return; }
  try { await addInteraction('customer', d.customer_id, '📨 נשלחה לאישור מנהל בקשה ל' + text + (why ? ' (' + why + ')' : '')); } catch (e) { }
  toast('📨 בקשת הביטול נשלחה לאישור מנהל');
}

async function invApprovalsLoad() {
  const { data, error } = await db.from('invoice_requests').select('*').eq('status', 'pending_approval').order('created_at', { ascending: true });
  return error ? [] : (data || []);
}
/* חלון האישור למנהל */
async function invApprovalsOpen() {
  if (profile.role !== 'admin') return;
  const reqs = await invApprovalsLoad();
  const who = uid => { const a = (cache.agents || []).find(x => x.profile_id === uid); return a ? a.name : 'סוכן'; };
  document.getElementById('viewModal').innerHTML = `
    <h3>📨 חשבוניות ממתינות לאישור</h3>
    <p class="muted" style="font-size:.85rem">מסמכים שסוכנים ביקשו להפיק (חשבון עסקה, חשבונית מס, קבלה, מס-קבלה). אישור — המסמך מופק מהחשבון שלך, כולל הרישום בכרטסת.</p>
    ${reqs.length ? reqs.map(r => {
      const b = r.final_fields || {};
      if (b.action === 'cancel') return `<div class="card" style="padding:12px;margin:10px 0;border-right:4px solid var(--danger,#c0392b)">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <b>🚫 ביטול ${esc(DOC_KIND_HE[b.doc_kind] || 'מסמך')} ${esc(b.doc_number || '')} · ${esc(nameOf('customers', b.customer_id) || '')}</b>
          <b>${b.total ? money(b.total) : ''}</b>
        </div>
        <div class="muted" style="font-size:.8rem;margin:2px 0 6px">ביקש/ה: ${esc(who(r.user_id))} · ${heDateTime(r.created_at)}</div>
        ${b.reason ? `<div style="font-size:.85rem">סיבה: ${esc(b.reason)}</div>` : ''}
        <div class="muted" style="font-size:.78rem;margin-top:4px">${b.doc_kind === 'proforma' ? 'חשבון עסקה — ביטול פנימי (החוב מוסר)' : 'מסמך מס — תופק חשבונית זיכוי'}</div>
        <div class="m-actions" style="margin-top:8px">
          <button class="btn" onclick="invApprovalApprove(${r.id})">✅ אשר ובטל</button>
          <button class="btn btn-ghost" onclick="invApprovalReject(${r.id})">✕ דחה</button>
          <button class="btn btn-ghost" onclick="openCustomerCard(${Number(b.customer_id)})">כרטיס לקוח</button>
        </div></div>`;
      const lines = (b.items || []).filter(it => Number(it.price) > 0).map(it => `<div>• ${esc(it.details)} — ${Number(it.amount) || 1} × ${money(it.price)}</div>`).join('');
      return `<div class="card" style="padding:12px;margin:10px 0">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <b>${esc(DOC_KIND_HE[b.doc_kind] || 'חשבונית')} · ${esc(nameOf('customers', b.customer_id) || '')}</b>
          <b>${money(_invApprTotal(b))} <span class="muted" style="font-weight:400;font-size:.8rem">(כולל מע"מ)</span></b>
        </div>
        <div class="muted" style="font-size:.8rem;margin:2px 0 6px">ביקש/ה: ${esc(who(r.user_id))} · ${heDateTime(r.created_at)}${b.doc_date ? ' · תאריך המסמך: ' + esc(b.doc_date) : ''}</div>
        <div style="font-size:.85rem">${lines || '<span class="muted">אין שורות</span>'}</div>
        ${b.payment ? `<div style="font-size:.85rem;margin-top:4px">💰 תשלום: ${money(b.payment.sum)} · ${esc((typeof INV_PAY_METHODS !== 'undefined' && (INV_PAY_METHODS.find(m => m.v === b.payment.method) || {}).t) || b.payment.method || '')}${b.payment.check_number ? ' · צ׳ק ' + esc(b.payment.check_number) + (b.payment.bank_name ? ' (' + esc(b.payment.bank_name) + ')' : '') : ''}${b.parent ? ' · משויך למסמך מקור' : ''}</div>` : ''}
        ${b.comment ? `<div class="muted" style="font-size:.8rem;margin-top:4px">הערה: ${esc(b.comment)}</div>` : ''}
        <div class="m-actions" style="margin-top:8px">
          <button class="btn" onclick="invApprovalApprove(${r.id})">✅ אשר והפק</button>
          <button class="btn btn-ghost" onclick="invApprovalReject(${r.id})">✕ דחה</button>
          <button class="btn btn-ghost" onclick="openCustomerCard(${Number(b.customer_id)})">כרטיס לקוח</button>
        </div></div>`;
    }).join('') : '<div class="empty" style="margin-top:12px">✓ אין חשבוניות ממתינות לאישור</div>'}
    <div class="m-actions" style="margin-top:12px"><button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button></div>`;
  document.getElementById('viewBack').classList.add('open');
}
const _invApprBusy = new Set();
async function invApprovalApprove(reqId) {
  if (profile.role !== 'admin' || _invApprBusy.has(reqId)) return;
  _invApprBusy.add(reqId);
  try {
    const r = ((await db.from('invoice_requests').select('*').eq('id', reqId).limit(1)).data || [])[0];
    if (!r || r.status !== 'pending_approval') { toast('הבקשה כבר טופלה', true); invApprovalsOpen(); return; }
    const body = Object.assign({}, r.final_fields || {});
    if (body.action === 'cancel') {
      // ביטול: invCredit מבקש אישור משלו ומבצע; מצליח = המסמך מסומן "בוטל"
      const { data: lock } = await db.from('invoice_requests').update({ status: 'draft' }).eq('id', reqId).eq('status', 'pending_approval').select('id');
      if (!lock || !lock.length) { toast('הבקשה כבר טופלה', true); invApprovalsOpen(); return; }
      await invCredit(Number(body.doc_id), { approved: true });
      const doc = ((await db.from('documents').select('status').eq('id', Number(body.doc_id)).limit(1)).data || [])[0];
      if (doc && doc.status === 'cancelled') {
        await db.from('invoice_requests').update({ status: 'issued', error_message: null }).eq('id', reqId);
        try { await addInteraction('customer', body.customer_id, '✅ אושר ביטול ' + (DOC_KIND_HE[body.doc_kind] || '') + ' ' + (body.doc_number || '') + ' (בקשת סוכן)'); } catch (e) { }
      } else {
        await db.from('invoice_requests').update({ status: 'pending_approval' }).eq('id', reqId);
      }
      return;
    }
    if (!confirm('להפיק ' + (DOC_KIND_HE[body.doc_kind] || 'חשבונית') + ' ל' + (nameOf('customers', body.customer_id) || 'לקוח') + ' על ' + money(_invApprTotal(body)) + '?')) return;
    // נעילה: מסמנים "בטיפול" לפני ההפקה — אישור כפול (שני מכשירים) לא יפיק פעמיים
    const { data: lock } = await db.from('invoice_requests').update({ status: 'draft' }).eq('id', reqId).eq('status', 'pending_approval').select('id');
    if (!lock || !lock.length) { toast('הבקשה כבר טופלה', true); invApprovalsOpen(); return; }
    const d = await invCall(body, { stay: true });
    if (d && d.ok) {
      const doc = d.document || {};
      await db.from('invoice_requests').update({ status: 'issued', icount_doc_number: doc.doc_number ? String(doc.doc_number) : null, icount_doc_url: doc.pdf_url || null, error_message: null }).eq('id', reqId);
      try { await addInteraction('customer', body.customer_id, '✅ אושר והופק ' + (DOC_KIND_HE[body.doc_kind] || '') + (doc.doc_number ? ' ' + doc.doc_number : '') + ' (בקשת סוכן)'); } catch (e) { }
    } else {
      // ההפקה לא הצליחה — הבקשה חוזרת לתור (אפשר לנסות שוב או לדחות)
      await db.from('invoice_requests').update({ status: 'pending_approval', error_message: String((d && d.error) || 'ההפקה נכשלה').slice(0, 300) }).eq('id', reqId);
    }
  } finally { _invApprBusy.delete(reqId); }
  invApprovalsOpen();
}
async function invApprovalReject(reqId) {
  if (profile.role !== 'admin') return;
  const why = prompt('סיבת הדחייה (תוצג לסוכן):', '');
  if (why === null) return;
  const r = ((await db.from('invoice_requests').select('final_fields,status').eq('id', reqId).limit(1)).data || [])[0];
  if (!r || r.status !== 'pending_approval') { toast('הבקשה כבר טופלה', true); invApprovalsOpen(); return; }
  await run(db.from('invoice_requests').update({ status: 'rejected', error_message: (why || '').trim().slice(0, 300) || 'נדחה' }).eq('id', reqId).eq('status', 'pending_approval'));
  try { const b = r.final_fields || {}; await addInteraction('customer', b.customer_id, '✕ נדחתה בקשת ' + (DOC_KIND_HE[b.doc_kind] || 'חשבונית') + (why ? ': ' + why : '')); } catch (e) { }
  toast('הבקשה נדחתה');
  invApprovalsOpen();
}
/* פופאפ בכניסה למנהל (שרשרת afterLogin) */
async function invApprovalsCheckPending() {
  try {
    if (typeof profile === 'undefined' || profile.role !== 'admin') return false;
    const vb = document.getElementById('viewBack');
    if (vb && vb.classList.contains('open')) return false;
    const reqs = await invApprovalsLoad();
    if (!reqs.length) return false;
    await invApprovalsOpen();
    return true;
  } catch (e) { return false; }
}
