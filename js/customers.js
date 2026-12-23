/* ============================================================
customers.js — מודול לקוחות
------------------------------------------------------------
- רשימת לקוחות עם חיפוש וסינון
- כרטיס לקוח מרכז: פרטים, מודעות, חוזים, חיובים, תשלומים,
יתרת חוב, ציר זמן, קישור פורטל אישי
- סטטוס מוקפא / רשימה שחורה עם סיבה
============================================================ */

'use strict';

let _customers = [];
let _custDebt = {};

const CUSTOMER_STATUS = { active: ['פעיל', 'green'], frozen: ['מוקפא', 'amber'], blacklist: ['רשימה שחורה', 'red'] };
// סטטוס CRM (פיצ'ר #13) — ממד נפרד מהסטטוס התפעולי שלמעלה:
// איפה הלקוח במחזור החיים, לא האם מותר לעבוד איתו.
const CRM_STATUS = { prospect: ['מתעניין', 'amber'], active: ['פעיל', 'green'], past: ['לקוח בעבר', ''] };

/* ---- שיפורים: הנחה קבועה · שער סטטוס · מפת חוב · מיפוי תנאי תשלום בייבוא ---- */
function _custFind(id) { return (cache.customers || []).find(x => x.id === id) || (_customers || []).find(x => x.id === id) || null; }

/* סכום ההנחה הקבועה (₪) של הלקוח על מחיר נתון */
function custFixedDiscountAmount(customerId, price) {
  const c = _custFind(customerId); const pct = c && Number(c.fixed_discount);
  if (!pct || !(price > 0)) return 0;
  return Math.round(price * pct / 100 * 100) / 100;
}

/* שער סטטוס: רשימה שחורה חוסמת, מוקפא מזהיר. מחזיר true אם מותר להמשיך */
async function checkCustomerStatusGate(customerId, actionLabel) {
  try {
    let c = _custFind(customerId);
    // שורת מטמון בלי עמודת status (מופע ישן / נפילה ל-_custColsOld) — משלימים מה-DB,
    // אחרת השער "רואה" undefined ומאשר גם לקוח ברשימה שחורה
    if (!c || c.status === undefined) { try { c = await run(db.from('customers').select('status,status_reason,name').eq('id', customerId).single()); } catch (e) { return true; } }
    if (!c) return true;
    const who = c.name || 'הלקוח';
    if (c.status === 'blacklist') { toast('⛔ ' + who + ' ברשימה שחורה' + (c.status_reason ? ' — ' + c.status_reason : '') + '. ' + (actionLabel || 'הפעולה') + ' חסומה.', true); return false; }
    if (c.status === 'frozen') { return confirm('⚠ ' + who + ' מסומן כמוקפא' + (c.status_reason ? ' — ' + c.status_reason : '') + '.\nלהמשיך ב' + (actionLabel || 'פעולה') + ' בכל זאת?'); }
    return true;
  } catch (e) { return true; }
}

/* מפת יתרת חוב לכל הלקוחות (לרשימה) */
async function _loadCustDebt() {
  const map = {};
  try {
    const open = await runAll((f, t) => db.from('charges').select('id,customer_id,amount,due_date,status').in('status', ['pending', 'invoiced', 'partial', 'overdue']).order('id').range(f, t));
    if (!open.length) return map;
    const ids = open.map(c => c.id); const paid = {};
    try { const pays = await runAllIn((f, t) => db.from('payments').select('charge_id,amount').order('id').range(f, t), 'charge_id', ids); pays.forEach(pp => { paid[pp.charge_id] = (paid[pp.charge_id] || 0) + Number(pp.amount); }); } catch (e) { }
    const T = today();
    open.forEach(c => { const bal = Number(c.amount) - (paid[c.id] || 0); if (bal > 0.001) { const m = map[c.customer_id] = map[c.customer_id] || { debt: 0, overdue: false }; m.debt += bal; if (c.status === 'overdue' || (c.due_date && c.due_date < T)) m.overdue = true; } });
  } catch (e) { console.error('cust debt', e); }
  return map;
}

/* מיפוי תנאי תשלום מטקסט חופשי (לייבוא) */
function _importTerms(v) { const x = String(v || '').replace(/\s/g, ''); if (/60/.test(x)) return 'net60'; if (/30/.test(x)) return 'net30'; return 'immediate'; }

Pages.customers = {
render: async (el) => {
_customers = await custLoadAll();
const canWrite = ['admin', 'sales'].includes(profile.role);
el.innerHTML = `
<div class="page-head">
<h2>לקוחות <span class="muted" style="font-size:.9rem">(${_customers.length})</span></h2>
<div class="actions">
${canWrite ? `
<input type="file" id="custImportFile" class="hidden" accept=".xlsx,.xls,.csv" onchange="customersImport()">
<button class="btn btn-ghost" onclick="document.getElementById('custImportFile').click()">⬆ ייבוא מאקסל</button>
<button class="btn btn-ghost" onclick="customersExport()">⬇ ייצוא לאקסל</button>
${profile.role === 'admin' ? `<button class="btn btn-ghost" onclick="customerMergeOpen()">🔗 מיזוג כפולים</button>` : ''}
<button class="btn" onclick="customerAdd()">+ לקוח חדש</button>` : ''}
</div>
</div>
<div class="filter-bar">
<input id="custSearch" placeholder="חיפוש שם / טלפון / תחום..." oninput="customersDraw()" style="min-width:220px">
<select id="custAgentFilter" onchange="customersDraw()">
<option value="">כל הסוכנים</option>
${agentFilterOptions('', _customers.map(c => c.agent_id))}
</select>
<select id="custStatusFilter" onchange="customersDraw()">
<option value="">כל הסטטוסים</option>
<option value="active">פעילים</option>
<option value="frozen">מוקפאים</option>
<option value="blacklist">רשימה שחורה</option>
</select>
<button class="btn btn-sm btn-ghost" onclick="document.getElementById('custMoreFilters').classList.toggle('hidden')">פילטרים נוספים ▾</button>
<span id="custMoreFilters" class="hidden" style="display:contents">
<select id="custCrmFilter" onchange="customersDraw()">
<option value="">כל סטטוסי ה-CRM</option>
<option value="prospect">מתעניינים</option>
<option value="active">פעילים</option>
<option value="past">לקוחות בעבר</option>
</select>
<select id="custTagFilter" onchange="customersDraw()">
<option value="">כל התגיות</option>
${(typeof custAllTags==='function'?custAllTags():[]).map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
</select>
</span>
</div>
<div id="custBulkBar" class="hidden"></div>
<div class="card" id="custTable"></div>`;
if (typeof _custSelected !== 'undefined') _custSelected.clear();
customersDraw();
_loadCustDebt().then(m => { _custDebt = m; if (document.getElementById('custTable')) customersDraw(); });
}
};

/* סינון הרשימה לפי חיפוש/סוכן/סטטוס — משותף לתצוגה ולייצוא */
function _customersFiltered() {
const term = (document.getElementById('custSearch')?.value || '').trim();
const agent = document.getElementById('custAgentFilter')?.value || '';
const status = document.getElementById('custStatusFilter')?.value || '';
const crm = document.getElementById('custCrmFilter')?.value || '';
const tag = document.getElementById('custTagFilter')?.value || '';
return _customers.filter(c =>
(!agent || c.agent_id === Number(agent)) &&
(!status || c.status === status) &&
(!crm || (c.crm_status || 'active') === crm) &&
(!tag || (c.tags || []).includes(tag)) &&
(!term || [c.name, c.phone, c.whatsapp, c.contact_person, c.field, c.email, c.business_id, c.city, c.invoice_name].some(v => (v || '').includes(term))));
}

/* ייצוא הרשימה המסוננת ל-CSV/Excel */
function customersExport() {
const rows = _customersFiltered();
if (!rows.length) { toast('אין לקוחות לייצוא', true); return; }
const data = rows.map(c => [
c.name || '', c.contact_person || '', c.phone || '', c.whatsapp || '', c.email || '',
c.city || '', c.field || '', nameOf('agents', c.agent_id) || '', PAY_TERMS[c.payment_terms] || '',
(_custDebt[c.id] && _custDebt[c.id].debt) || 0, (CUSTOMER_STATUS[c.status] || [''])[0]]);
exportCsv('לקוחות_' + today(), ['שם העסק', 'איש קשר', 'טלפון', 'וואטסאפ', 'מייל', 'יישוב', 'תחום', 'סוכן', 'תנאי תשלום', 'יתרת חוב', 'סטטוס'], data);
toast('✓ יוצאו ' + rows.length + ' לקוחות');
}

function customersDraw() {
const rows = _customersFiltered();
const _sel = (typeof _custSelected !== 'undefined') ? _custSelected : new Set();
const _allSel = rows.length && rows.every(r => _sel.has(r.id));
renderTable(document.getElementById('custTable'), rows, [
{ h: `<input type="checkbox" id="custSelAll" title="בחר הכל" ${_allSel ? 'checked' : ''} onclick="custSelAllVisible(this.checked)">`, f: r => `<input type="checkbox" class="custSelChk" ${_sel.has(r.id) ? 'checked' : ''} onclick="event.stopPropagation()" onchange="custToggleSel(${r.id}, this.checked)">` },
{ h: 'שם העסק', f: r => `<b>${esc(r.name)}</b>` },
{ h: 'איש קשר', f: r => esc(r.contact_person) },
{ h: 'טלפון', f: r => `<span dir="ltr">${esc(r.phone)}</span>` },
{ h: 'תחום', f: r => esc(r.field) },
{ h: 'תגיות', f: r => (typeof custTagChips === 'function' ? custTagChips(r.tags) : '') },
{ h: 'סוכן', f: r => esc(nameOf('agents', r.agent_id)) },
{ h: 'תנאי תשלום', f: r => PAY_TERMS[r.payment_terms] || '' },
{ h: 'יתרת חוב', f: r => { const d = _custDebt[r.id]; if (!d || !(d.debt > 0)) return '<span class="muted">—</span>'; return `<b style="color:${d.overdue ? '#b91c1c' : '#334155'}">${money(d.debt)}${d.overdue ? ' ⏰' : ''}</b>`; } },
{ h: 'סטטוס', f: r => { const s = CUSTOMER_STATUS[r.status]; return `<span class="pill ${s[1]}">${s[0]}</span>`; } },
{ h: 'CRM', f: r => { const s = CRM_STATUS[r.crm_status || 'active']; return s ? `<span class="pill ${s[1]}">${s[0]}</span>` : ''; } },
], { onRow: r => openCustomerCard(r.id), empty: 'אין לקוחות תואמים' });
if (typeof custBulkBarUpdate === 'function') custBulkBarUpdate();
}

const CUSTOMER_FIELDS = [
{ type: 'section', label: 'זיהוי' },
{ name: 'name', label: 'שם לקוח', required: true },
{ name: 'crm_status', label: 'סטטוס CRM', type: 'select', default: 'active',
  options: [{ v: 'prospect', t: 'מתעניין' }, { v: 'active', t: 'פעיל' }, { v: 'past', t: 'לקוח בעבר' }] },
{ name: 'agency_id', label: 'סוכנות פרסום (אם מגיע דרך סוכנות)', type: 'select', options: 'agencies' },
{ name: 'regular_advertiser', label: 'מפרסם קבוע (נכלל בתזכורות סגירת גיליון)', type: 'checkbox' },
{ name: 'invoice_name', label: 'שם לחשבונית' },
{ type: 'html', html: '<button type="button" class="btn btn-sm btn-ghost" onclick="custInvoiceCopy()">⬅ זהה לשם הלקוח</button>' },
{ name: 'business_id', label: 'ח.פ / עוסק', dir: 'ltr' },
{ name: 'order_doc_type', label: 'מסמך בהזמנה (EZcount)', type: 'select', options: [{ v: 'proforma', t: 'חשבון עסקה (ברירת מחדל)' }, { v: 'tax_invoice', t: 'חשבונית מס' }] },
{ name: 'contact_person', label: 'איש קשר' },
{ name: 'contact_role', label: 'תפקיד איש הקשר' },
{ name: 'phone', label: 'טלפון', dir: 'ltr' },
{ name: 'whatsapp', label: 'וואטסאפ / טלפון נוסף', dir: 'ltr' },
{ name: 'email', label: 'אימייל', dir: 'ltr' },
{ name: 'mailing_list', label: '📧 רשימת תפוצה — מקבל את הגליון במייל', type: 'checkbox' },
{ name: 'weekly_reminder', label: '📧 תזכורת שבועית במייל — בקשת עדכון על המודעות של השבוע', type: 'checkbox' },
{ name: 'weekly_reminder_email', label: 'מייל לתזכורת (ריק = האימייל הרגיל של הלקוח)', dir: 'ltr' },
{ name: 'weekly_reminder_slot', label: 'יום ושעה לתזכורת (ריק = ברירת המחדל, למשל "שלישי 20:00")' },
{ name: 'address', label: 'כתובת' },
{ name: 'city', label: 'יישוב' },
{ name: 'field', label: 'תחום' },
{ type: 'section', label: 'חיוב וכספים' },
{ name: 'agent_id', label: 'סוכן קבוע', type: 'select', options: 'agents' },
{ name: 'payment_terms', label: 'תנאי תשלום', type: 'select', required: true, default: 'immediate',
options: [{ v: 'immediate', t: 'מיידי' }, { v: 'net30', t: 'שוטף+30' }, { v: 'net60', t: 'שוטף+60' }] },
{ name: 'pay_method', label: 'אמצעי תשלום מועדף', type: 'select',
options: [{ v: 'transfer', t: 'העברה בנקאית' }, { v: 'check', t: 'צ׳ק' }, { v: 'credit', t: 'אשראי' }, { v: 'cash', t: 'מזומן' }] },
{ name: 'fixed_discount', label: 'הנחה קבועה (%)', type: 'number' },
{ name: 'credit_limit', label: 'תקרת חוב / מסגרת אשראי (₪)', type: 'number' },
{ type: 'section', label: 'הערות' },
{ name: 'notes', label: 'הערות', type: 'textarea' },
];

/* יומן שינויים: השוואת ערכים ישנים/חדשים לפי שדות הטופס (לתיעוד בציר הזמן) */
function _custDiff(oldObj, newRec) {
const labels = {}; CUSTOMER_FIELDS.forEach(f => { if (f.name) labels[f.name] = f.label; });
const out = [];
Object.keys(newRec || {}).forEach(k => {
if (!labels[k]) return;
const ov = oldObj[k] == null ? '' : String(oldObj[k]);
const nv = newRec[k] == null ? '' : String(newRec[k]);
if (ov !== nv) out.push(`${labels[k]}: "${ov || '—'}" ← "${nv || '—'}"`);
});
return out;
}

/* העתקת שם הלקוח לשדה שם החשבונית בלחיצה */
function custInvoiceCopy() {
const n = document.getElementById('f_name');
const inv = document.getElementById('f_invoice_name');
if (n && inv) { inv.value = n.value; toast('הועתק שם הלקוח'); }
}

function customerAdd() {
openForm('לקוח חדש', custFields(), {}, async (rec) => {
// סוכן אחר (שם זהה / טלפון) — חסימה לסוכן, אישור למנהל
await crossAgentGuard(rec, 'לקוח');
if (rec.phone) {
const dups = await run(db.rpc('check_duplicate_phone', { p_phone: rec.phone }));
if (dups.length && !confirm(`הטלפון כבר קיים אצל "${dups[0].name}". להוסיף בכל זאת?`)) return;
}
const _nm = (rec.name || '').trim();
const _dupC = (cache.customers || []).find(x => (x.name || '').trim() === _nm);
if (_dupC && confirm('כבר קיים לקוח בשם "' + _nm + '".\nאישור = לפתוח את הכרטיס הקיים כדי להזין/לעדכן את הנתונים · ביטול = להוסיף כלקוח חדש נפרד')) { openCustomerCard(_dupC.id); return; }
const data = await run(custInsert(rec));
await addInteraction('customer', data.id, 'הלקוח נוצר');
await refreshCache();
toast('הלקוח נוסף');
openPage('customers');
});
}

/* יצירת לקוח חדש בטופס המלא — לשימוש חוזר מכל מסלול (הזנת גיליון / ייבוא PDF).
   פותח את אותו חלון "לקוח חדש" עם כל השדות (ח.פ, שם לחשבונית, כתובת וכו').
   onDone(customer) נקרא אחרי היצירה כדי לבחור את הלקוח בהקשר שממנו נקרא. */
function customerCreateFull(preName, onDone) {
const seed = preName ? { name: String(preName).trim() } : {};
openForm('לקוח חדש', custFields(), seed, async (rec) => {
// סוכן אחר (שם זהה / טלפון) — חסימה לסוכן, אישור למנהל
await crossAgentGuard(rec, 'לקוח');
if (rec.phone) {
const dups = await run(db.rpc('check_duplicate_phone', { p_phone: rec.phone }));
if (dups.length && !confirm(`הטלפון כבר קיים אצל "${dups[0].name}". להוסיף בכל זאת?`)) return;
}
const _nm = (rec.name || '').trim();
const _dupC = (cache.customers || []).find(x => (x.name || '').trim() === _nm);
if (_dupC && confirm('כבר קיים לקוח בשם "' + _nm + '".\nאישור = להשתמש בלקוח הקיים · ביטול = ליצור לקוח חדש נפרד')) {
await refreshCache();
if (typeof onDone === 'function') await onDone(_dupC);
return;
}
const data = await run(custInsert(rec));
try { await addInteraction('customer', data.id, 'הלקוח נוצר'); } catch (e) { }
await refreshCache();
toast('✓ לקוח נוסף');
if (typeof onDone === 'function') await onDone(data);
});
}

async function customerEdit(id) {
// כשהכרטיס נפתח שלא מדף הלקוחות המטמון עשוי להיות ריק — נטען מהמסד במקום לקרוס
let c = (_customers || []).find(x => x.id === id);
if (!c) c = await custLoad(id);
if (!c) { toast('הלקוח לא נמצא', true); return; }
document.getElementById('viewBack').classList.remove('open');
openForm('עריכת לקוח — ' + c.name, custFields(), c, async (rec) => {
const _changes = _custDiff(c, rec);
await run(db.from('customers').update(await custCleanRec(rec)).eq('id', id));
if (_changes.length) { try { await addInteraction('customer', id, '✏️ עריכה: ' + _changes.join(' · ')); } catch (e) { } }
await refreshCache();
toast('נשמר');
openPage('customers');
});
}

/* --- כרטיס הלקוח: מרכז את כל המידע --- */
const _custAutoLinkDone = new Set();
async function openCustomerCard(id) {
_ccEnsureCss();
let c = _customers.find(x => x.id === id);
if (!c) c = await custLoad(id, { required: true });
const canWrite = ['admin', 'sales'].includes(profile.role);
const canMoney = ['admin', 'sales'].includes(profile.role);
// מודעות שלא שויכו לחבילה פעילה באותו גודל — משויכות לבד לפני שהמונה מחושב
if (canMoney && typeof pkgAutoLink === 'function') { try { const _n = await pkgAutoLink([id]); if (_n) toast(`🔗 ${_n} מודעות שויכו אוטומטית לחבילה`); } catch (e) { } }

// כל הנתונים הקשורים נטענים במקביל
const [ads, contracts, charges, payments, notes, _portalToken] = await Promise.all([
run(db.from('ads').select('*').eq('customer_id', id).order('created_at', { ascending: false }).limit(300)),
canMoney ? run(db.from('contracts').select('*').eq('customer_id', id).order('created_at', { ascending: false })) : [],
canMoney ? runAll((f, t) => db.from('charges').select('*').eq('customer_id', id).order('issued_date', { ascending: false }).order('id').range(f, t)) : [],
canMoney ? runAll((f, t) => db.from('payments').select('*').eq('customer_id', id).order('paid_date', { ascending: false }).order('id').range(f, t)) : [],
loadTimeline('customer', id),
custPortalToken(id),
]);

// חיוב מודעה כפול שכבר כלול בחשבונית של אותו גיליון — משויך אוטומטית (וטוענים מחדש)
if (canMoney && !_custAutoLinkDone.has(id)) {
  _custAutoLinkDone.add(id); // פעם אחת לכרטיס בסשן — בלי לולאה
  try {
    const _n = await custAutoLinkDupCharges(charges, ads);
    if (_n) { toast(`🔗 ${_n} חיובים כפולים שויכו אוטומטית לחשבונית`); return openCustomerCard(id); }
  } catch (e) { console.warn('auto link dup charges', e); }
}
const totalCharged = charges.filter(x => !['cancelled', 'lost'].includes(x.status)).reduce((s, x) => s + Number(x.amount), 0);
const totalPaid = payments.reduce((s, x) => s + Number(x.amount), 0);
const debt = totalCharged - totalPaid;
const liveAds = ads.filter(a => !['cancelled', 'rejected'].includes(a.status));
const adRevenue = liveAds.reduce((s, a) => s + Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0)), 0);
const issuesSet = new Set(liveAds.map(a => a.issue_id).filter(Boolean));
const openCh = charges.filter(x => ['pending', 'invoiced', 'partial', 'overdue'].includes(x.status));
// "באיחור" = מה שעוד פתוח בחיובים שעבר מועדם: סכום החיוב פחות התשלומים שמשויכים אליו
// (חיוב ששולם חלקית ועבר מועדו מסומן overdue), ולא יותר מיתרת החוב — תשלום שלא שויך
// לחיוב מסוים מוריד את היתרה, אבל לא משנה את סטטוס החיובים
const _paidByCharge = {};
payments.forEach(p => { if (p.charge_id) _paidByCharge[p.charge_id] = (_paidByCharge[p.charge_id] || 0) + Number(p.amount || 0); });
const overdueAmt = Math.max(0, Math.min(debt,
  charges.filter(x => x.status === 'overdue').reduce((s, x) => s + Math.max(0, Number(x.amount || 0) - (_paidByCharge[x.id] || 0)), 0)));
const nextIssue = (cache.issues || []).filter(i => (i.publish_date || '') >= today()).sort((a, b) => String(a.publish_date || '').localeCompare(String(b.publish_date || '')))[0];
const bookedNext = !!(nextIssue && liveAds.some(a => a.issue_id === nextIssue.id));
const churnGap = Number((cache.settings || {}).churn_gap_issues) || 4;
const _lastAdIssue = liveAds.map(a => (cache.issues || []).find(i => i.id === a.issue_id)).filter(Boolean).sort((a, b) => String(b.publish_date || '').localeCompare(String(a.publish_date || '')))[0];
let churnGapCount = 0, churnRisk = false;
if (liveAds.length && _lastAdIssue) { churnGapCount = (cache.issues || []).filter(i => (i.publish_date || '') > (_lastAdIssue.publish_date || '') && (i.publish_date || '') <= today()).length; churnRisk = churnGapCount >= churnGap; }
const creditLimit = Number(c.credit_limit) || 0;
const overLimit = creditLimit > 0 && debt > creditLimit;
const st = CUSTOMER_STATUS[c.status];

const portalUrl = location.href.replace(/index\.html.*$/, '').replace(/\/$/, '') + '/portal/?t=' + (_portalToken || '');

const modal = document.getElementById('viewModal');
modal.innerHTML = `
<div class="cc-head"><h3>${esc(c.name)} <span class="pill ${st[1]}">${st[0]}</span>${(c.crm_status && c.crm_status !== 'active' && CRM_STATUS[c.crm_status]) ? ` <span class="pill ${CRM_STATUS[c.crm_status][1]}">${CRM_STATUS[c.crm_status][0]}</span>` : ''}${(() => { const ag = c.agency_id && (cache.agencies || []).find(a => a.id === c.agency_id); return ag ? ` <span class="pill blue" title="לקוח דרך סוכנות">🏢 ${esc(ag.name)}</span>` : ''; })()}</h3>
${(c.tags && c.tags.length) || canWrite ? `<span class="cc-tags">${(c.tags || []).map(t => `<span class="ctag"${canWrite ? ` onclick="custEditTags(${id})" title="עריכת תגיות"` : ''}>${esc(t)}</span>`).join('')}${canWrite ? `<button class="cc-addtag" onclick="custEditTags(${id})">+ תגית</button>` : ''}</span>` : ''}
<span style="flex:1"></span>
<button class="btn btn-sm btn-ghost" onclick="custToggleDetails(this)">כל הפרטים ▾</button>
</div>
${c.status !== 'active' && c.status_reason ? `<p style="color:var(--danger);font-size:.85rem;margin-top:-10px">סיבה: ${esc(c.status_reason)}</p>` : ''}
${(canWrite && !(c.business_id && String(c.business_id).trim())) ? `<div style="background:#fdecec;border:1px solid #f5b5b5;color:#b91c1c;border-radius:9px;padding:8px 12px;margin:6px 0;font-size:.86rem;display:flex;align-items:center;gap:8px;flex-wrap:wrap">⚠ חסר <b>ח.פ / עוסק</b> — יש להשלים לפני הפקת חשבונית. <button class="btn btn-sm" style="background:var(--brand)" onclick="customerEdit(${id})">✎ השלמת ח.פ</button></div>` : ''}
<div class="cc-meta">
${c.phone ? `<span dir="ltr">📞 ${esc(c.phone)}</span>` : (canWrite ? `<button class="cc-add" onclick="custEditFocus(${id},'phone')"><b>+</b> הוסף טלפון</button>` : '')}
${nameOf('agents', c.agent_id) ? `<span>סוכן: <b>${esc(nameOf('agents', c.agent_id))}</b></span>` : (canWrite ? `<button class="cc-add" onclick="custEditFocus(${id},'agent_id')"><b>+</b> הוסף סוכן</button>` : '')}
${PAY_TERMS[c.payment_terms] ? `<span>תנאי תשלום: <b>${PAY_TERMS[c.payment_terms]}</b></span>` : ''}
</div>
<div id="ccGrid" class="grid3 hidden" style="font-size:.9rem">
<div><label>איש קשר</label><b>${esc(c.contact_person) || '—'}</b></div>
<div><label>שם לחשבונית</label><b>${esc(c.invoice_name) || esc(c.name)}</b></div>
<div><label>ח.פ / עוסק</label><b dir="ltr">${esc(c.business_id) || '—'}</b></div>
<div><label>טלפון</label><b dir="ltr">${esc(c.phone) || '—'}</b></div>
<div><label>אימייל</label><b dir="ltr">${esc(c.email) || '—'}</b></div>
<div><label>וואטסאפ</label><b dir="ltr">${esc(c.whatsapp) || '—'}</b></div>
<div><label>עיר</label><b>${esc(c.city) || '—'}</b></div>
<div><label>תחום</label><b>${esc(c.field) || '—'}</b></div>
<div><label>סוכן</label><b>${esc(nameOf('agents', c.agent_id)) || '—'}</b></div>
<div><label>תנאי תשלום</label><b>${PAY_TERMS[c.payment_terms]}</b></div>
<div><label>לקוח מאז</label><b>${heDate(c.became_customer_at)}</b></div>
${canMoney ? `<div><label>סה"כ חויב</label><b>${money(totalCharged)}</b></div>` : ''}
</div>

${canMoney ? `
<div class="cc-kpis">
<div class="cc-kpi" style="flex:2;min-width:200px;background:${debt > 0 ? '#fef2f2' : '#f0fdf4'};border:1px solid ${debt > 0 ? '#fecaca' : '#bbf7d0'};border-radius:12px;padding:12px 14px">
<div style="font-size:.78rem;color:#64748b">יתרת חוב</div>
<div style="font-size:1.7rem;font-weight:800;color:${debt > 0 ? '#b91c1c' : '#15803d'}">${money(debt) || '₪0'}</div>
<div style="font-size:.76rem;color:#475569;margin-top:2px">${openCh.length} חיובים פתוחים${overdueAmt > 0 ? ` · <b style="color:#b91c1c">${money(overdueAmt)} באיחור</b>` : ''}${creditLimit > 0 ? ` · מסגרת ${money(creditLimit)}${overLimit ? ' <b style="color:#b91c1c">חריגה!</b>' : ''}` : ''}</div>
</div>
<div class="cc-kpi" style="flex:1;min-width:160px;background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;justify-content:center;gap:2px"><div style="font-size:.78rem;color:#64748b">הכנסות ממודעות</div><div style="display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap"><span style="font-size:1.35rem;font-weight:800;color:#0369a1">${money(adRevenue) || '₪0'}</span><span style="font-size:.88rem;font-weight:700;color:#7e22ce">${issuesSet.size} גיליונות</span></div></div>
</div>
${(() => {
  // גיליון קרוב + סיכון נטישה: כששניהם חלים — שורה אחת עם כפתור להוספת מודעה לגיליון הקרוב
  const notBooked = !!(nextIssue && !bookedNext);
  const nextTxt = nextIssue ? 'גיליון ' + nextIssue.issue_number + (nextIssue.publish_date ? ' (' + heDate(nextIssue.publish_date) + ')' : '') : '';
  const addBtn = (notBooked && canWrite) ? `<button class="btn btn-sm" style="margin-inline-start:auto" onclick="adAdd({customer_id:${id}, issue_id:${nextIssue.id}})">+ מודעה לגיליון ${nextIssue.issue_number}</button>` : '';
  const box = (bg, bd, fg, html) => `<div class="cc-alert" style="background:${bg};border:1px solid ${bd};color:${fg}">${html}</div>`;
  if (churnRisk && notBooked) return box('#fef2f2', '#fecaca', '#991b1b', `<span>⚠ <b>בסיכון נטישה</b> — לא פרסם ${churnGapCount} גיליונות ברצף · טרם הזמין ל${nextTxt}</span>${addBtn}`);
  let out = '';
  if (nextIssue) out += bookedNext
    ? box('#f0fdf4', '#bbf7d0', '#15803d', `<span>✓ מוזמן לגיליון הקרוב — ${nextTxt}</span>`)
    : box('#fffbeb', '#fde68a', '#92400e', `<span>⚠ טרם הזמין לגיליון הקרוב — ${nextTxt}</span>${addBtn}`);
  if (churnRisk) out += box('#fef2f2', '#fecaca', '#991b1b', `<span>⚠ <b>בסיכון נטישה</b> — לא פרסם ${churnGapCount} גיליונות ברצף</span>`);
  return out;
})()}
${overLimit ? `<div style="margin:-4px 0 10px;font-size:.85rem;padding:8px 10px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b">⛔ <b>חריגה ממסגרת אשראי</b> — חוב ${money(debt)} מתוך מסגרת ${money(creditLimit)}</div>` : ''}
${(() => { const b = (payments || []).filter(p => p.bounced); if (!b.length) return ''; const last = b[0]; return `<div style="margin:-4px 0 10px;font-size:.85rem;padding:8px 10px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b">↩️ <b>צ'ק שחזר</b> — ${b.length === 1 ? money(last.amount) : b.length + ' תשלומים בסך ' + money(b.reduce((s, p) => s + Number(p.amount || 0), 0))}${last.bounced_date ? ' · אחרון: ' + heDate(last.bounced_date) : ''}${last.bounced_reason ? ' · ' + esc(last.bounced_reason) : ''}</div>`; })()}
` : ''}
${canWrite ? `<div class="cc-toolbar">
<button class="cc-tbtn cc-lbl cc-primary" onclick="adAdd({customer_id:${id}})">${_ccIco('plus')}מודעה חדשה</button>
<div class="cc-mwrap">
<button class="cc-tbtn cc-lbl" onclick="ccMenu(event,'ccInvMenu')">${_ccIco('doc')}מסמכים <span class="cc-caret">▾</span></button>
<div id="ccInvMenu" class="cc-menu hidden">
<button class="btn" onclick="ccMenuClose();invIssueOrder(${id})">🧾 הפקת חשבונית</button>
<button class="btn" onclick="ccMenuClose();invIssueReceiptDirect(${id})">🧾 חשבונית מס קבלה${debt > 0 ? ' <span class="pill red" style="font-size:.66rem">חוב פתוח</span>' : ''}</button>
<button class="btn" onclick="ccMenuClose();window.openQuoteForm ? openQuoteForm({customer_id:${id}, recipient_name:'${escJs(c.name)}'}) : toast('בטעינה')">📝 הצעת מחיר</button>
<button class="btn" onclick="ccMenuClose();dealNew(${id})">💼 עסקה חדשה</button>
<div class="cc-msep"></div>
<button id="csBtn" class="btn" onclick="ccMenuClose();customerStatement(${id})">📄 כרטסת / דו"ח חוב</button>
${(typeof waRemindersOn === 'function' && waRemindersOn() && debt > 0) ? `<button class="btn" onclick="ccMenuClose();debtReminderSend(${id})">💬 שלח תזכורת חוב</button>` : ''}
<button class="btn" onclick="ccMenuClose();custPayLinkOpen(${id})">💳 קישור לתשלום באשראי</button>
${(profile.role === 'admin' && typeof crOpen === 'function') ? `<button class="btn" onclick="ccMenuClose();crOpen(${id})">🔁 חיוב אוטומטי חודשי (אשראי)</button>` : ''}
</div>
</div>
<div class="cc-mwrap">
<button class="cc-tbtn cc-lbl" onclick="ccMenu(event,'ccMoreMenu')">פעולות <span class="cc-caret">▾</span></button>
<div id="ccMoreMenu" class="cc-menu hidden">
${phoneBtn(c.phone, 'customer', id)}
${(c.whatsapp || c.phone) ? `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${_ccIntl(c.whatsapp || c.phone)}">💬 וואטסאפ</a>` : ''}
<button class="btn" onclick="ccMenuClose();customerEdit(${id})">✎ עריכת פרטים</button>
<button class="btn" onclick="ccMenuClose();customerAddNote(${id})">＋ הוסף הערה</button>
${typeof auditShow === 'function' ? `<button class="btn" onclick="ccMenuClose();auditShow('customers', ${id}, '${escJs(c.name)}')">🕘 היסטוריית שינויים</button>` : ''}
<button class="btn" onclick="ccMenuClose();customerStatusChange(${id})">🔄 שינוי סטטוס</button>
<button class="btn" onclick="custPortalShow()">🔗 קישור פורטל</button>
${profile.role === 'admin' ? `<button class="btn" onclick="ccMenuClose();custMergeInto(${id})">🔗 איחוד לקוח כפול לתוך הכרטיס הזה</button>` : ''}
${profile.role === 'admin' ? `<div class="cc-msep"></div><button class="btn btn-danger-ghost" onclick="ccMenuClose();customerDelete(${id})">🗑 מחיקת לקוח</button>` : ''}
</div>
</div>
<span style="flex:1"></span>
<button class="cc-tbtn cc-close" data-tip="סגירת הכרטיס" aria-label="סגירת הכרטיס" onclick="document.getElementById('viewBack').classList.remove('open')">${_ccIco('x')}</button>
</div>
<div id="ccPortalBox" class="hidden" style="margin-top:8px">
${_portalToken
  ? `<div style="display:flex;gap:8px">
<input readonly value="${esc(portalUrl)}" dir="ltr" style="font-size:.78rem" onclick="this.select()">
<button class="btn btn-sm btn-ghost" onclick="navigator.clipboard.writeText('${esc(portalUrl)}').then(()=>toast('הקישור הועתק'))">העתקה</button>
<button class="btn btn-sm btn-danger-ghost" onclick="portalTokenReset(${id})">חידוש קישור</button>
</div>`
  : `<p style="color:var(--danger);font-size:.86rem;margin:4px 0">שגיאה בטעינת קישור הפורטל - נסה לרענן</p>`}
</div>` : `<div class="m-actions"><button class="btn btn-sm btn-ghost" style="margin-right:auto" onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button></div>`}

<div class="tabs cc-tabs" style="margin-top:16px">
<button class="active" onclick="custTab(this,'ccAds')">מודעות<span class="cc-tcnt">${ads.length}</span></button>
${canMoney ? `<button onclick="custTab(this,'ccMoney')">כספים<span class="cc-tcnt">${charges.length + payments.length}</span></button>` : ''}
${(['admin', 'sales'].includes(profile.role) && custFilesTasksOn()) ? `<button onclick="custTab(this,'ccExtra')">קבצים ומשימות</button>` : ''}
<div class="cc-mwrap cc-tmore">
<button id="ccTabMore" onclick="ccMenu(event,'ccTabMenu')">עוד ▾</button>
<div id="ccTabMenu" class="cc-menu hidden">
<button class="btn" onclick="ccMenuClose();custTab(document.getElementById('ccTabMore'),'ccTimeline','ציר זמן')">ציר זמן</button>
<button class="btn" onclick="ccMenuClose();custTab(document.getElementById('ccTabMore'),'ccContacts','אנשי קשר')">אנשי קשר <span class="muted">(${((c.contacts) || []).length})</span></button>
</div>
</div>
</div>

<div id="ccAds" class="cc-tab">
${custAdsGroupedHtml(ads, id)}
</div>
${canMoney ? `
<div id="ccMoney" class="cc-tab hidden">
<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:.9rem;margin-bottom:14px;background:#f8fafc;border:1px solid #eef2f7;border-radius:10px;padding:10px 12px">
<span>יתרת חוב: <b style="color:${debt > 0 ? '#b91c1c' : '#15803d'}">${money(debt) || '₪0'}</b></span>
<span>סה"כ חויב: <b>${money(totalCharged)}</b></span>
<span>שולם: <b>${money(totalPaid)}</b></span>
<span>${openCh.length} חיובים פתוחים</span>
${debt < -0.005 && profile.role === 'admin' ? `<button class="btn btn-sm" style="margin-inline-start:auto" onclick="custRefundOpen(${id}, ${Math.round(-debt * 100) / 100})" title="רישום כסף שהוחזר ללקוח מיתרת הזכות שלו — בכרטסת בלבד, בלי מסמך ב-EZcount">💸 החזר כספי</button>` : ''}
</div>
<div id="ccContracts">
<div style="margin:0 0 6px"><b>חבילות</b>${contracts.length ? ` <span class="muted">(${contracts.length})</span>` : ''}</div>
${contracts.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>חבילה</th><th>נוצל</th><th>מחיר</th><th>מצב</th><th></th></tr></thead><tbody>
${contracts.map(ct => `<tr><td>${esc(nameOf('priceList', ct.price_item_id))} × ${ct.total_inserts}${ct.is_standing_order ? ' <span class="pill amber" title="הוראת קבע חודשית">🔁 הו"ק</span>' : ''}</td>
<td id="ctUsed${ct.id}">—</td><td>${money(ct.total_price)}</td>
<td>${ct.active ? '<span class="pill green">פעיל</span>' : '<span class="pill">הסתיים</span>'}${ct.prepaid ? ' <span class="pill blue" title="הופקה חשבונית על החבילה — המודעות שלה לא מחויבות בנפרד">חויבה ✓</span>' : ''}<div id="ctPre${ct.id}"></div></td>
<td>${(typeof invoicesOn === 'function' && invoicesOn() && ['admin', 'sales'].includes(profile.role) && typeof contractInvoice === 'function') ? `<button class="btn btn-sm" onclick="event.stopPropagation(); contractInvoice(${ct.id})" title="הפק חשבונית על החבילה">🧾 הפק</button>` : ''}</td></tr>`).join('')}
</tbody></table></div>` : '<p class="muted" style="margin:0">אין חבילות</p>'}
${contracts.filter(ct => Array.isArray(ct.payment_plan) && ct.payment_plan.length).map(ct => `<div style="margin-top:14px"><b>לוח תשלומים — ${esc(nameOf('priceList', ct.price_item_id))}</b>${(typeof dealPlanHtml==='function'?dealPlanHtml(ct):'')}</div>`).join('')}
</div>
<div id="ccBilling" style="margin-top:14px"></div>
<div id="ccInvoices"></div>
<div style="margin:16px 0 6px"><b>כרטסת (חיובים ותשלומים)</b></div>
${_custLedgerHtml(charges, payments, ads)}
</div>` : ''}
<div id="ccContacts" class="cc-tab hidden">${typeof custContactsRender === 'function' ? custContactsRender(c) : ''}</div>
<div id="ccTimeline" class="cc-tab hidden">${timelineHtml(notes)}</div>
<div id="ccExtra" class="cc-tab hidden" style="margin-top:6px"></div>`;

document.getElementById('viewBack').classList.add('open');

// חבילה שנראה שכבר חויבה (יש מסמך על סכומה) אבל לא סומנה — הצעה לסמן,
// כדי שהמודעות שלה לא יחויבו שוב בנפרד
let _ccDocs = null;
const _ccPkgDocs = async () => { if (_ccDocs === null) { _ccDocs = (typeof loadCustomerDocs === 'function') ? await loadCustomerDocs(id) : []; } return _ccDocs; };
for (const ct of contracts) {
  if (!ct.active || ct.prepaid || ct.is_standing_order || typeof pkgMarkPaidOpen !== 'function' || !['admin', 'sales'].includes(profile.role)) continue;
  if (!(Number(ct.total_inserts) > 1)) continue;
  try {
    const hit = (typeof _pkgDocMatch === 'function') ? _pkgDocMatch(ct, await _ccPkgDocs(), (cache.settings || {}).vat_rate) : null;
    const el = document.getElementById('ctPre' + ct.id);
    if (el && hit) el.innerHTML = `<button class="btn btn-sm" style="margin-top:4px;font-size:.78rem;background:#fffbeb;border:1px solid #f59e0b;color:#92400e" onclick="event.stopPropagation(); pkgMarkPaidOpen(${ct.id}, '${esc(String(hit.doc_number || ''))}')" title="נמצא מסמך על סכום החבילה — סמן שהיא כבר חויבה, כדי שהמודעות שלה לא יחויבו שוב">⚠ נראה שכבר חויבה (${esc(String(hit.doc_number || ''))}) — סמן</button>`;
    else if (el) el.innerHTML = `<button class="btn btn-sm btn-ghost" style="margin-top:4px;font-size:.75rem" onclick="event.stopPropagation(); pkgMarkPaidOpen(${ct.id}, '')" title="החבילה חויבה במסמך אחר — סמן, כדי שהמודעות שלה לא יחויבו שוב בנפרד">סמן שכבר חויבה</button>`;
  } catch (e) { }
}

// ניצול חוזים — שאילתה קטנה לכל חוזה (קריא ופשוט לדיבוג)
for (const ct of contracts) {
const _rows = (await db.from('ads').select('contract_id,status,issue_id,page_number').eq('contract_id', ct.id)).data || [];
const _issIds = [...new Set(_rows.map(a => a.issue_id).filter(Boolean))];
const _issSt = {};
if (_issIds.length) { try { ((await db.from('issues').select('id,status').in('id', _issIds)).data || []).forEach(i => { _issSt[i.id] = i.status; }); } catch (e) { } }
const _b = ctUsageBreakdown(ct, _rows, _issSt);
const cel = document.getElementById('ctUsed' + ct.id);
if (cel) {
const _used = _b.used, _tot = ct.total_inserts || 0;
const _done = _tot && _used >= _tot;
const _note = [_b.reserved ? `${_b.reserved} שוריינו` : '', _b.printedOnly ? `⚠ ${_b.printedOnly} הודפסו ולא סומנו "פורסמה"` : '', _b.notPrinted ? `⚠ ${_b.notPrinted} לא הודפסו` : ''].filter(Boolean).join(' · ');
cel.innerHTML = `${_b.published} פורסמו מתוך ${_tot}` + (_note ? `<div class="muted" style="font-size:.74rem">${_note}</div>` : '') + (_done ? ` <span class="pill red" style="cursor:pointer" title="העסקה נוצלה — לחדש" onclick="if(window.contractEdit)contractEdit(${ct.id})">⚠ לחדש</span>` : (_tot && _used === _tot - 1 ? ' <span class="pill amber">נשאר 1</span>' : ''));
// מודעות שפורסמו מתחילת החוזה וחויבו בנפרד — נספרות בחוזה רק אחרי אישור
if (ct.active && !_done && typeof _pkgBilledSuspects === 'function' && ['admin', 'sales'].includes(profile.role)) {
  try {
    const _bs = (await _pkgBilledSuspects(ct)).length;
    if (_bs) cel.innerHTML += `<div><button class="btn btn-sm btn-ghost" style="margin-top:4px;font-size:.78rem;border:1px dashed #f59e0b;color:#92400e" onclick="pkgLinkBilledOpen(${ct.id})" title="מודעות שפורסמו מתחילת החוזה וחויבו בנפרד — לאשר אם לספור אותן בחוזה">🔗 ${_bs} מודעות שחויבו בנפרד — לספור בחוזה?</button></div>`;
  } catch (e) { }
}
// מודעות של הלקוח שלא שויכו לשום חבילה (למשל הוזנו לפני שהחבילה נוצרה) — הצעה לשייך
if (ct.active && !_done && typeof pkgLinkExistingOpen === 'function' && ['admin', 'sales'].includes(profile.role)) {
  try {
    // רק מודעות שטרם חויבו (אותו תנאי כמו בחלון השיוך)
    const { count: _un } = await db.from('ads').select('id', { count: 'exact', head: true })
      .eq('customer_id', ct.customer_id).is('contract_id', null).not('status', 'in', '("cancelled","rejected")')
      .or('deal_stage.is.null,deal_stage.not.in.(invoiced,paid)');
    if (_un) cel.innerHTML += `<div><button class="btn btn-sm btn-ghost" style="margin-top:4px;font-size:.78rem" onclick="pkgLinkExistingOpen(${ct.id})" title="מודעות של הלקוח שלא שויכו לחבילה — לא נספרות בניצול">🔗 ${_un} מודעות לא משויכות — שייך</button></div>`;
  } catch (e) { }
}
}
}
}

/* מעבר לשונית. לשוניות מתפריט "עוד" מסמנות את כפתור "עוד" כפעיל ומציגות עליו את שמן (label) */
function custTab(btn, id, label) {
const bar = btn.closest('.tabs') || btn.parentElement;
bar.querySelectorAll(':scope > button, :scope > .cc-tmore > button').forEach(b => b.classList.toggle('active', b === btn));
const more = document.getElementById('ccTabMore');
if (more) more.textContent = (btn === more && label) ? label + ' ▾' : 'עוד ▾';
document.querySelectorAll('.cc-tab').forEach(t => t.classList.toggle('hidden', t.id !== id));
}

/* "+ הוסף טלפון / סוכן" בכרטיס — פותח את טופס עריכת הלקוח (עם בדיקות הכפילות הרגילות) וממקד את השדה */
async function custEditFocus(id, field) {
await customerEdit(id);
setTimeout(() => { const el = document.getElementById('f_' + field); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 80);
}

/* נירמול טלפון לפורמט בינ"ל לוואטסאפ */
/* ---------- קישור לתשלום באשראי — מכרטיס הלקוח (מנהל וסוכן) ----------
   אותה נקודת קצה של סוכן המקומון (/.netlify/functions/pay-link, דרך
   mgrPayLinkMint): קישור קבוע לסליקה; אחרי תשלום הקבלה והרישום בכרטסת
   אוטומטיים. סוכן — רק ללקוחות שלו (נאכף בשרת). מופע בלי סליקה → הודעה. */
let _cpl = null;
async function custPayLinkOpen(cid) {
  if (!['admin', 'sales'].includes(profile.role)) return;
  if (typeof mgrPayLinkMint !== 'function') { toast('קישורי תשלום לא זמינים במערכת הזו', true); return; }
  toast('מכין קישור תשלום...');
  let cust = null, r = null;
  try {
    const { data } = await db.from('customers').select('id,name,email,phone,whatsapp').eq('id', cid).limit(1);
    cust = data && data[0];
    if (cust) r = await mgrPayLinkMint(cid, 0, {});
  } catch (e) { r = { err: 'יצירת הקישור נכשלה: ' + String(e && e.message || e).slice(0, 120) }; }
  if (!cust) { toast('הלקוח לא נמצא', true); return; }
  if (!r || r.err || !r.link) { toast((r && r.err) || 'יצירת הקישור נכשלה', true); return; }
  const hasEmail = !!String(cust.email || '').trim(), hasPhone = !!String(cust.whatsapp || cust.phone || '').trim();
  _cpl = { cid, cust, url: r.link.url, balance: Number(r.link.balance) || 0, fixed: 0, note: '', maxPay: Number(r.link.max_payments) || 0 };
  const payOpts = '<option value="0">ברירת המחדל של המערכת</option>' +
    Array.from({ length: 12 }, (_, i) => i + 1).map(n => `<option value="${n}">${n === 1 ? 'תשלום אחד (בלי תשלומים)' : 'עד ' + n + ' תשלומים'}</option>`).join('');
  document.getElementById('cplOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'cplOv';
  ov.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.45);padding:16px';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  ov.innerHTML = `<div style="background:#fff;border-radius:16px;max-width:560px;width:100%;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:92vh;overflow:auto">
    <h3 style="margin:0 0 10px">💳 קישור לתשלום — ${esc(cust.name)}</h3>
    <div style="font-size:.85rem;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px;margin-bottom:10px">
      יתרה פתוחה כרגע: <b>${money(_cpl.balance) || '₪0'}</b>. בלי סכום — דף התשלום נפתח על כל היתרה בזמן הלחיצה.
      אחרי התשלום הקבלה והרישום בכרטסת אוטומטיים — אין צורך לרשום ידנית.</div>
    <div class="grid2">
      <div class="field"><label>סכום בש"ח כולל מע"מ (ריק = כל היתרה)</label><input type="number" id="cplAmt" step="any" min="0" oninput="custPayLinkMsg()"></div>
      <div class="field"><label>מקסימום תשלומים</label><select id="cplMax">${payOpts}</select></div>
    </div>
    <div class="field"><label>על מה התשלום (רק עם סכום; יודפס על המסמך)</label><input type="text" id="cplNote" maxlength="120" oninput="custPayLinkMsg()"></div>
    <div class="grid2">
      <div class="field"><label>ערוץ</label><select id="cplCh">
        <option value="whatsapp" ${hasPhone ? '' : 'disabled'}>וואטסאפ${hasPhone ? '' : ' — אין טלפון בכרטיס'}</option>
        <option value="email" ${hasEmail ? (hasPhone ? '' : 'selected') : 'disabled'}>מייל${hasEmail ? ' (' + esc(cust.email) + ')' : ' — אין בכרטיס'}</option>
        <option value="copy" ${!hasPhone && !hasEmail ? 'selected' : ''}>העתקת הקישור בלבד</option>
      </select></div>
      <div class="field"><label>הקישור</label><input type="text" id="cplUrl" dir="ltr" readonly onclick="this.select()" value="${esc(_cpl.url)}"></div>
    </div>
    <div class="field"><label>נוסח ההודעה</label><textarea id="cplMsg" rows="5"></textarea></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="cplBtn" onclick="custPayLinkSend()">💳 שליחה</button>
      <button class="btn btn-ghost" onclick="document.getElementById('cplOv').remove()">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
  custPayLinkMsg();
}
function _cplText(url, amt, note) {
  return 'שלום ' + (_cpl.cust.name || '') + ',\n' +
    'לנוחיותך קישור לתשלום ' + (amt > 0 ? 'של ' + money(amt) + (note ? ' (' + note + ')' : '') : 'היתרה') + ' באשראי:\n' + url + '\n' +
    (amt > 0 ? 'הקבלה נשלחת אוטומטית לאחר התשלום.\n' : 'הדף נפתח על היתרה הפתוחה נכון לרגע התשלום, והקבלה נשלחת אוטומטית.\n') +
    'תודה רבה, @@PAPER_NAME@@ · @@PAPER_PHONE@@';
}
function custPayLinkMsg() {
  if (!_cpl) return;
  const amt = Number((document.getElementById('cplAmt') || {}).value) > 0 ? Number(document.getElementById('cplAmt').value) : 0;
  const note = String((document.getElementById('cplNote') || {}).value || '').trim();
  const box = document.getElementById('cplMsg');
  if (box) box.value = _cplText(_cpl.url, amt, note);
}
async function custPayLinkSend() {
  const s = _cpl; if (!s) return;
  const btn = document.getElementById('cplBtn');
  const amtRaw = document.getElementById('cplAmt').value;
  const amt = amtRaw === '' || !(Number(amtRaw) > 0) ? 0 : Math.round(Number(amtRaw) * 100) / 100;
  const note = amt > 0 ? String(document.getElementById('cplNote').value || '').trim().slice(0, 120) : '';
  const maxNow = Number(document.getElementById('cplMax').value) || 0;
  const ch = document.getElementById('cplCh').value;
  let msg = String(document.getElementById('cplMsg').value || '').trim();
  if (btn) { btn.disabled = true; btn.textContent = 'מכין...'; }
  // סכום / הערה / תשלומים שונו → קישור חדש (ומחליפים אותו בהודעה)
  if (amt !== s.fixed || note !== s.note || maxNow !== s.maxPay) {
    const r = await mgrPayLinkMint(s.cid, amt, { note, max_payments: maxNow }).catch(e => ({ err: String(e && e.message || e).slice(0, 120) }));
    if (r.err || !r.link) { if (btn) { btn.disabled = false; btn.textContent = '💳 שליחה'; } toast(r.err || 'יצירת הקישור נכשלה', true); return; }
    msg = msg.split(s.url).join(r.link.url);
    Object.assign(s, { url: r.link.url, fixed: amt, note, maxPay: maxNow, balance: Number(r.link.balance) || s.balance });
    document.getElementById('cplUrl').value = s.url;
  }
  if (!msg.includes(s.url)) { if (btn) { btn.disabled = false; btn.textContent = '💳 שליחה'; } toast('נוסח ההודעה חייב לכלול את הקישור', true); return; }
  try {
    if (ch === 'email') {
      const { data, error } = await db.functions.invoke('send-email', { body: { to: s.cust.email, subject: 'קישור לתשלום — @@PAPER_NAME@@', body: msg, customer_id: s.cid } });
      if (error || !data || !data.ok) throw new Error((data && (data.detail || data.error)) || 'שליחת המייל נכשלה');
    } else if (ch === 'whatsapp') {
      window.open('https://wa.me/' + _ccIntl(s.cust.whatsapp || s.cust.phone) + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
    } else {
      try { await navigator.clipboard.writeText(s.url); } catch (e) { }
    }
  } catch (e) { if (btn) { btn.disabled = false; btn.textContent = '💳 שליחה'; } toast('נכשל: ' + String(e && e.message || e), true); return; }
  const amtTxt = (s.fixed ? 'על סכום ' + money(s.fixed) : 'על כל היתרה') + (s.note ? ' — ' + s.note : '');
  const chTxt = ch === 'email' ? 'מייל' : ch === 'whatsapp' ? 'וואטסאפ' : 'הועתק';
  try { await addInteraction('customer', s.cid, '💳 קישור תשלום באשראי ' + amtTxt + ' (' + chTxt + ') — יתרה ' + money(s.balance)); } catch (e) { }
  document.getElementById('cplOv')?.remove();
  _cpl = null;
  toast(ch === 'email' ? '✅ הקישור נשלח במייל' : ch === 'whatsapp' ? '✅ נפתח וואטסאפ עם הקישור — לחץ שם "שלח"' : '✅ הקישור הועתק');
}

function _ccIntl(p) { let s = String(p || '').replace(/\D/g, ''); if (s.startsWith('0')) s = '972' + s.slice(1); else if (!s.startsWith('972')) s = '972' + s; return s; }

/* גודל מודעה כמילה (במקום שבר): "1/4" → "רבע עמוד". שם טקסטואלי נשמר כמו שהוא */
function _ccSizeLabel(name) {
  const s = String(name == null ? '' : name).trim();
  if (!s) return '';
  const M = { '1/1': 'עמוד שלם', '1': 'עמוד שלם', '1/2': 'חצי עמוד', '1/3': 'שליש עמוד', '1/4': 'רבע עמוד', '1/6': 'שישית עמוד', '1/8': 'שמינית עמוד', '1/16': 'אחד חלקי 16 עמוד' };
  const key = s.replace(/\s+/g, '');
  if (M[key]) return M[key];
  const f = key.match(/(\d+\/\d+)/);
  if (f && M[f[1]]) return M[f[1]];
  return s;
}

/* מודעות הלקוח — קוביה מצומצמת בצד, סגורה כברירת מחדל, מקובצת לפי גיליון */
function custAdsGroupedHtml(ads, custId) {
  const hd = (extra) => `<div class="cc-ab-hd" onclick="ccAdsBoxToggle()"><span class="cc-ab-ic">📢</span><span class="cc-ab-ttl">מודעות</span>${extra}<span class="cc-ab-chev">▾</span></div>`;
  if (!ads.length) return `<div class="cc-adsbox" id="ccAdsBox">${hd('')}<div class="cc-ab-sum">אין מודעות</div></div>`;
  const nextIssue = (cache.issues || []).filter(i => (i.publish_date || '') >= today()).sort((a, b) => String(a.publish_date || '').localeCompare(String(b.publish_date || '')))[0];
  const nextId = nextIssue ? nextIssue.id : null;
  const groups = {};
  ads.forEach(a => { const k = a.issue_id || 0; (groups[k] = groups[k] || []).push(a); });
  const keys = Object.keys(groups).map(Number).sort((k1, k2) => {
    const i1 = (cache.issues || []).find(i => i.id === k1) || {}, i2 = (cache.issues || []).find(i => i.id === k2) || {};
    return String(i2.publish_date || '').localeCompare(String(i1.publish_date || ''));
  });
  const liveAll = ads.filter(a => !['cancelled', 'rejected'].includes(a.status));
  const total = liveAll.reduce((s, a) => s + Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0)), 0);
  const canEdit = (typeof profile !== 'undefined' && ['admin', 'sales'].includes(profile.role) && typeof DEAL_STAGES !== 'undefined');
  const canInv = (typeof invoicesOn === 'function' && invoicesOn() && typeof profile !== 'undefined' && ['admin', 'sales'].includes(profile.role) && typeof invIssueFromAd === 'function');
  const RECENT = 4;
  const body = keys.map((k, gi) => {
    const list = groups[k];
    const iss = (cache.issues || []).find(i => i.id === k);
    const isNext = k === nextId;
    const hid = gi >= RECENT ? ' cc-ad-hid hidden' : '';
    const title = k === 0 ? 'ללא גיליון' : ('גיליון ' + (iss ? iss.issue_number : k) + (iss && iss.publish_date ? ' · ' + heDate(iss.publish_date) : ''));
    const gz = (k && typeof adProofOpen === 'function') ? `<button class="cc-ab-gz" title="הוכחת פרסום" onclick="event.stopPropagation();adProofOpen(${k}, ${custId})">🖼️ גזיר</button>` : '';
    const head = `<div class="cc-ab-gh${isNext ? ' next' : ''}"><span class="cc-ab-gt">${isNext ? '<span class="cc-ab-dot"></span>' : ''}${esc(title)}${isNext ? ' <span class="pill green">הקרוב</span>' : ''}</span>${gz}</div>`;
    const rows = list.map(a => {
      const off = ['cancelled', 'rejected'].includes(a.status) ? ' cc-ab-off' : '';
      const size = _ccSizeLabel(nameOf('priceList', a.price_item_id));
      const label = (a.page_number ? 'עמ׳ ' + a.page_number : '') + (a.page_number && size ? ' · ' : '') + size;
      const stat = canEdit
        ? `<span class="cc-ab-stat" title="שינוי סטטוס" onclick="ccStatToggle(this)">${pill('ad', a.status)}<select class="cc-stat-sel hidden" onclick="event.stopPropagation()" onchange="adStatusSet(${a.id}, this.value).then(function(){ openCustomerCard(${custId}); })"><option value="">— סטטוס —</option>${Object.entries(DEAL_STAGES).map(([v, t]) => `<option value="${v}" ${a.deal_stage === v ? 'selected' : ''}>${t[0]}</option>`).join('')}</select></span>`
        : pill('ad', a.status);
      const inv = (!['cancelled', 'rejected'].includes(a.status) && canInv)
        ? (['invoiced', 'paid'].includes(a.deal_stage) ? '<span class="cc-ab-inv" title="חשבונית כבר הופקה">🧾</span>' : `<button class="cc-ab-invbtn" title="הפק חשבונית למודעה זו" onclick="event.stopPropagation(); invIssueFromAd(${a.id})">🧾</button>`)
        : '';
      // עריכת המודעה ישירות מהכרטיס — מחיר/הנחה/גודל/תיאור/לקוח/גיליון. אחרי
      // שמירה הכרטיס נפתח מחדש עם הערכים המעודכנים (וכך גם החוב/החשבונית).
      const ed = (canEdit && typeof adEdit === 'function')
        ? `<button class="cc-ab-edbtn" title="עריכת המודעה (מחיר, גודל, תיאור)" onclick="event.stopPropagation(); adEdit(${a.id}, function(){ openCustomerCard(${custId}); })">✎</button>`
        : '';
      // פורסמה ועדיין לא הופקה עליה חשבונית — שלא תישכח
      const unbilled = a.status === 'published' && !['invoiced', 'paid'].includes(a.deal_stage) && (Number(a.price) - Number(a.discount || 0)) > 0
        ? ' <span class="pill red" style="font-size:.68rem" title="המודעה פורסמה ועוד לא הופקה עליה חשבונית">⚠ פורסמה ולא חויבה</span>' : '';
      return `<div class="cc-ab-ad${off}">${stat}<span class="cc-ab-nm">${esc(label) || esc(a.title) || '—'}${unbilled}</span><span class="cc-ab-pr">${money(a.price - a.discount)}</span>${ed}${inv}</div>`;
    }).join('');
    return `<div class="cc-ab-grp${hid}">${head}${rows}</div>`;
  }).join('');
  const moreCount = keys.length - RECENT;
  // שורת הסיכום בקוביה הסגורה: הגיליון האחרון שבו פורסם (הסכום ומספר הגיליונות כבר מופיעים בכרטיסים למעלה)
  const lastKey = keys.find(k => k && groups[k].some(a => !['cancelled', 'rejected'].includes(a.status)));
  const lastIss = lastKey ? (cache.issues || []).find(i => i.id === lastKey) : null;
  const _unb = liveAll.filter(a => a.status === 'published' && !['invoiced', 'paid'].includes(a.deal_stage) && (Number(a.price) - Number(a.discount || 0)) > 0).length;
  const sumTxt0 = lastIss ? `אחרונה: גיליון ${esc(String(lastIss.issue_number))}${lastIss.publish_date ? ' · ' + heDate(lastIss.publish_date) : ''}` : `${keys.length} גיליונות · סה"כ <b>${money(total)}</b>`;
  const sumTxt = sumTxt0 + (_unb ? ` · <span style="color:var(--danger,#c0392b);font-weight:700">⚠ ${_unb} פורסמו ולא חויבו</span>` : '');
  return `<div class="cc-adsbox" id="ccAdsBox">
    ${hd(`<span class="cc-ab-cnt">${liveAll.length}</span>`)}
    <div class="cc-ab-sum">${sumTxt}</div>
    <div class="cc-ab-body">
      ${body}
      ${moreCount > 0 ? `<button class="cc-ab-more" onclick="ccAdsToggleMore(this)">▾ הצג עוד ${moreCount} גיליונות</button>` : ''}
    </div>
  </div>`;
}

/* קוביית המודעות: פתיחה/סגירה, בורר סטטוס נסתר, והצג/הסתר גיליונות ישנים */
function ccAdsBoxToggle() {
  const b = document.getElementById('ccAdsBox');
  if (b) b.classList.toggle('open');
}
function ccStatToggle(el) {
  const sel = el.querySelector('.cc-stat-sel') || (el.parentElement && el.parentElement.querySelector('.cc-stat-sel'));
  if (!sel) return;
  sel.classList.toggle('hidden');
  if (!sel.classList.contains('hidden') && sel.focus) sel.focus();
}
function ccAdsToggleMore(btn) {
  const grps = document.querySelectorAll('.cc-ad-hid');
  if (!grps.length) return;
  const show = grps[0].classList.contains('hidden');
  grps.forEach(g => g.classList.toggle('hidden', !show));
  btn.textContent = show ? '▴ הצג פחות' : '▾ הצג עוד גיליונות';
}

function customerAddNote(id) {
const content = prompt('מה לתעד?');
if (!content) return;
addInteraction('customer', id, content).then(() => { toast('נרשם'); openCustomerCard(id); });
}

function customerStatusChange(id) {
const c = _customers.find(x => x.id === id);
document.getElementById('viewBack').classList.remove('open');
openForm('שינוי סטטוס — ' + c.name, [
{ name: 'status', label: 'סטטוס', type: 'select', required: true,
options: [{ v: 'active', t: 'פעיל' }, { v: 'frozen', t: 'מוקפא' }, { v: 'blacklist', t: 'רשימה שחורה' }] },
{ name: 'status_reason', label: 'סיבה (להקפאה/רשימה שחורה)' },
], c, async (rec) => {
await run(db.from('customers').update(rec).eq('id', id));
await addInteraction('customer', id, 'סטטוס שונה ל: ' + CUSTOMER_STATUS[rec.status][0] + (rec.status_reason ? ' — ' + rec.status_reason : ''));
toast('עודכן');
openPage('customers');
});
}

/* --- מחיקת לקוח (מנהל בלבד) — נחסמת אם ללקוח יש היסטוריה --- */
async function customerDelete(id) {
  const c = _customers.find(x => x.id === id);
  if (!confirm(`למחוק לצמיתות את הלקוח "${c ? c.name : ''}"?\nהפעולה בלתי-הפיכה.\n(אם ללקוח יש מודעות / חיובים / חוזים — המחיקה תיחסם אוטומטית.)`)) return;
  try {
    await run(db.rpc('delete_customer', { p_customer_id: id }));
    document.getElementById('viewBack')?.classList.remove('open');
    await refreshCache();
    toast('🗑 הלקוח נמחק');
    openPage('customers');
  } catch (e) { /* run shows the block message */ }
}

/* ---------- ייבוא לקוחות מאקסל ----------
עמודות מזוהות אוטומטית לפי הכותרת בשורה הראשונה:
שם (חובה) · טלפון · אימייל · איש קשר · כתובת · תחום · ח.פ · הערות
כפילות לפי טלפון או שם — מדולגת ומדווחת בסוף */
/* ==================== ייבוא לקוחות מאקסל (פיצ'ר #14) ====================
   פרסור → זיהוי עמודות אוטומטי → מסך אישור (תצוגה מקדימה + כפילויות +
   עמודות לא מזוהות שנשמרות כהערות שוליים) → הכנסה במנות. */

const _CI_FIELD_NAMES = {
  name: ['שם העסק', 'שם עסק', 'שם הלקוח', 'שם לקוח', 'עסק', 'שם'],
  phone: ['טלפון', 'נייד', 'פלאפון', 'סלולרי', 'phone'],
  email: ['אימייל', 'מייל', 'דוא', 'email'],
  contact_person: ['איש קשר', 'איש', 'קשר'],
  address: ['כתובת'],
  city: ['יישוב', 'ישוב', 'עיר'],
  whatsapp: ['וואטסאפ', 'ווטסאפ', 'whatsapp', 'טלפון נוסף', 'נייד נוסף'],
  field: ['תחום', 'ענף', 'קטגוריה'],
  business_id: ['ח.פ', 'חפ', 'עוסק', 'ע.מ'],
  payment_terms: ['תנאי תשלום', 'תשלום', 'שוטף'],
  notes: ['הערות', 'הערה'],
  agent: ['סוכן'],
};
function _ciIsKnownKey(key) {
  const k = String(key || '').trim();
  return Object.values(_CI_FIELD_NAMES).some(list => list.some(n => k === n || k.includes(n)));
}

let _ciData = null; // {toInsert, skipped, extraCols}

async function customersImport() {
  const input = document.getElementById('custImportFile');
  const file = input.files[0];
  if (!file) return;
  input.value = '';
  let rows;
  try { rows = await readSpreadsheet(file); }
  catch (e) { toast('לא הצלחתי לקרוא את הקובץ: ' + e.message, true); return; }
  if (!rows.length) { toast('הקובץ ריק או שאין שורת כותרות', true); return; }

  // runAll — קריאה בודדת מוגבלת ל-1000 שורות, ומעל 1000 לקוחות בדיקת
  // הכפילויות פספסה קיימים והיבוא יצר אותם שוב
  const existing = await runAll((f, t) => db.from('customers').select('id,name,phone').order('id').range(f, t));
  // השוואת טלפונים מנורמלת (9 ספרות אחרונות) — 050-1234567 / 0501234567 /
  // +972501234567 הם אותו מספר; השוואת מחרוזת גולמית יצרה כפילויות ביבוא
  const _phKey = p => String(p || '').replace(/\D/g, '').slice(-9);
  const knownPhones = new Set(existing.map(c => _phKey(c.phone)).filter(k => k.length >= 7));
  const knownNames = new Set(existing.map(c => (c.name || '').trim()).filter(Boolean));

  const F = _CI_FIELD_NAMES;
  const toInsert = [], skipped = [];
  const extraCols = new Set();
  for (const row of rows) {
    const name = pickField(row, F.name);
    if (!name) { skipped.push('(שורה בלי שם)'); continue; }
    const phone = pickField(row, F.phone);
    const phKey = _phKey(phone);
    if ((phKey.length >= 7 && knownPhones.has(phKey)) || knownNames.has(name)) { skipped.push(name); continue; }
    // הערות שוליים: כל עמודה שלא זוהתה נאספת ל"הערות" — שום מידע לא הולך לאיבוד
    const extras = [];
    Object.keys(row).forEach(k => {
      const v = String(row[k] ?? '').trim();
      if (v && !_ciIsKnownKey(k)) { extras.push(k.trim() + ': ' + v); extraCols.add(k.trim()); }
    });
    const baseNotes = pickField(row, F.notes);
    toInsert.push({
      name, phone,
      email: pickField(row, F.email),
      contact_person: pickField(row, F.contact_person),
      address: pickField(row, F.address),
      city: pickField(row, F.city),
      whatsapp: pickField(row, F.whatsapp),
      field: pickField(row, F.field),
      business_id: pickField(row, F.business_id),
      payment_terms: _importTerms(pickField(row, F.payment_terms)),
      notes: baseNotes,
      _extras: extras.join(' · '),
      agent_id: matchAgent(row, null), // עמודת "סוכן" בקובץ
    });
    if (phKey.length >= 7) knownPhones.add(phKey);
    knownNames.add(name);
  }

  if (!toInsert.length) { toast('אין שורות חדשות לייבוא (הכל כפול או ריק)', true); return; }
  _ciData = { toInsert, skipped, extraCols: [...extraCols] };
  _ciReview();
}

/* מסך האישור — תצוגה מקדימה לפני ההכנסה */
function _ciReview() {
  const d = _ciData; if (!d) return;
  const prev = d.toInsert.slice(0, 8);
  document.getElementById('ciOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'ciOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(17,20,40,.55);display:flex;align-items:center;justify-content:center;z-index:99997;padding:16px;direction:rtl';
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:16px;padding:20px;max-width:720px;width:96%;max-height:88vh;overflow:auto">
    <h3 style="margin:0 0 4px">⬆ אישור ייבוא לקוחות</h3>
    <div class="stats" style="margin:10px 0">
      ${stat(d.toInsert.length, 'לקוחות חדשים לייבוא')}
      ${stat(d.skipped.length, 'דולגו (כפולים / בלי שם)', d.skipped.length ? 'red' : '')}
      ${stat(d.extraCols.length, 'עמודות לא מזוהות')}
    </div>
    ${d.extraCols.length ? `<label style="display:flex;gap:8px;align-items:center;cursor:pointer;background:#fff7e6;border:1px solid #ffe0a3;border-radius:10px;padding:9px 12px;font-size:.88rem">
      <input type="checkbox" id="ciExtras" checked style="width:17px;height:17px">
      לצרף להערות הלקוח את העמודות שלא זוהו: <b>${d.extraCols.map(esc).join(', ')}</b>
    </label>` : ''}
    <div class="table-wrap" style="margin-top:10px"><table class="data">
      <thead><tr><th>שם</th><th>טלפון</th><th>יישוב</th><th>סוכן</th><th>הערות (כולל שוליים)</th></tr></thead>
      <tbody>${prev.map(r => `<tr><td><b>${esc(r.name)}</b></td><td dir="ltr">${esc(r.phone || '—')}</td>
        <td>${esc(r.city || '—')}</td><td>${esc(nameOf('agents', r.agent_id) || '—')}</td>
        <td style="font-size:.8rem">${esc([r.notes, r._extras].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}
      ${d.toInsert.length > prev.length ? `<tr><td colspan="5" class="muted">ועוד ${d.toInsert.length - prev.length} שורות...</td></tr>` : ''}</tbody>
    </table></div>
    ${d.skipped.length ? `<details style="margin-top:8px"><summary class="muted" style="cursor:pointer;font-size:.82rem">מי דולג (${d.skipped.length})</summary>
      <p class="muted" style="font-size:.8rem">${d.skipped.slice(0, 40).map(esc).join(', ')}${d.skipped.length > 40 ? '...' : ''}</p></details>` : ''}
    <div style="display:flex;gap:8px;margin-top:14px">
      <button class="btn" onclick="customersImportCommit()">✓ ייבא ${d.toInsert.length} לקוחות</button>
      <button class="btn btn-ghost" onclick="document.getElementById('ciOv').remove(); _ciData=null">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
}

async function customersImportCommit() {
  const d = _ciData; if (!d) return;
  const withExtras = !d.extraCols.length || document.getElementById('ciExtras')?.checked;
  const rows = d.toInsert.map(r => {
    const { _extras, ...rec } = r;
    rec.notes = [rec.notes, withExtras ? _extras : ''].filter(Boolean).join(' · ') || null;
    return rec;
  });
  document.getElementById('ciOv')?.remove();
  toast('מייבא...');
  // הכנסה במנות של 50 — יציב גם לקבצים גדולים
  for (let i = 0; i < rows.length; i += 50)
    await run(db.from('customers').insert(rows.slice(i, i + 50)));
  await refreshCache();
  toast(`✓ יובאו ${rows.length} לקוחות` + (d.skipped.length ? ` · דולגו ${d.skipped.length}` : ''));
  _ciData = null;
  openPage('customers');
}

async function portalTokenReset(id) {
if (!confirm('לחדש את הקישור? הקישור הישן יפסיק לעבוד מיידית.')) return;
await run(db.rpc('reset_portal_token', { p_customer_id: id }));
_customers = await custLoadAll();
await refreshCache();
toast('קישור חדש הונפק');
openCustomerCard(id);
}

/* ---- כרטיס לקוח נקי: תפריט "עוד", פרטים מלאים, קישור פורטל ---- */
function custToggleDetails(btn) { const g = document.getElementById('ccGrid'); if (!g) return; const open = g.classList.toggle('hidden') === false; if (btn) btn.textContent = open ? 'פחות פרטים ▲' : 'כל הפרטים ▾'; }
function custPortalShow() { const b = document.getElementById('ccPortalBox'); if (b) { b.classList.toggle('hidden'); const inp = b.querySelector('input'); if (inp && !b.classList.contains('hidden')) inp.select(); } }

/* ---- כרטיס לקוח: סרגל אייקונים אחיד + תפריטים נפתחים ---- */
function _ccIco(n) {
if (n === 'dots') return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
const p = { plus: '<path d="M12 5v14M5 12h14"/>', doc: '<path d="M8 2h8l4 4v16H4V2h4Z"/><path d="M8 2v4h8"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>' };
return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (p[n] || '') + '</svg>';
}
function ccMenuClose() { document.querySelectorAll('.cc-menu').forEach(x => x.classList.add('hidden')); }
function ccMenu(ev, id) {
if (ev) ev.stopPropagation();
const m = document.getElementById(id); if (!m) return;
const wasHidden = m.classList.contains('hidden');
ccMenuClose();
if (wasHidden) m.classList.remove('hidden');
}
function _ccEnsureCss() {
if (document.getElementById('ccCardCss')) return;
const st = document.createElement('style'); st.id = 'ccCardCss';
st.textContent = `
.cc-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}
.cc-tsep{width:1px;height:24px;background:var(--line,#e5e7eb)}
.cc-tbtn{width:42px;height:42px;border-radius:11px;border:1px solid var(--line,#e5e7eb);background:#fff;display:inline-grid;place-items:center;cursor:pointer;color:var(--brand);position:relative;padding:0;text-decoration:none;transition:background .15s,border-color .15s}
.cc-tbtn:hover{background:#eef0fb;border-color:#dfe3f5}
.cc-tbtn svg{width:19px;height:19px}
.cc-tbtn.cc-primary{background:var(--brand);border-color:var(--brand);color:#fff}
.cc-tbtn.cc-primary:hover{filter:brightness(.94)}
.cc-tbtn.cc-danger{color:#dc2626}
.cc-tbtn.cc-danger:hover{background:#fef2f2;border-color:#fde0e0}
.cc-tbtn.cc-wa{color:#12a150}
.cc-tbtn[data-tip]:hover::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 7px);left:50%;transform:translateX(-50%);background:#1e2340;color:#fff;font-size:11px;font-weight:600;white-space:nowrap;padding:3px 8px;border-radius:6px;pointer-events:none;z-index:60}
.cc-cx{position:absolute;bottom:5px;inset-inline-start:6px;width:0;height:0;border-inline:3px solid transparent;border-top:4px solid currentColor;opacity:.5}
.cc-mwrap{position:relative;display:inline-block}
.cc-menu{position:absolute;top:calc(100% + 6px);inset-inline-start:0;z-index:30;min-width:220px;background:#fff;border:1px solid var(--line,#e5e7eb);border-radius:12px;box-shadow:0 10px 30px rgba(20,25,50,.16);padding:6px}
.cc-menu .btn{display:flex!important;width:100%;justify-content:flex-start;align-items:center;gap:8px;border:none!important;background:none!important;box-shadow:none!important;border-radius:8px;padding:9px 11px!important;margin:0;font-size:.86rem;color:#1e2340;text-align:start}
.cc-menu .btn:hover{background:#eef0fb!important}
.cc-menu .btn-danger-ghost{color:#dc2626!important}
.cc-menu .cc-msep{height:1px;background:var(--line,#eef0f5);margin:5px 4px}
.cc-head{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;margin-bottom:6px}
.cc-head h3{margin:0}
.cc-tags{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.cc-tags .ctag[onclick]{cursor:pointer}
.cc-addtag{background:none;border:1px dashed #cbd2e0;color:#64748b;border-radius:99px;padding:2px 10px;font-size:.78rem;cursor:pointer;line-height:1.5}
.cc-addtag:hover{border-color:var(--brand);color:var(--brand)}
.cc-meta{font-size:.9rem;color:#475569;margin:2px 0 10px;display:flex;gap:6px 18px;flex-wrap:wrap;align-items:center}
.cc-meta b{color:#1e293b;font-weight:600}
.cc-add{background:none;border:0;padding:0;color:#64748b;font-size:.88rem;cursor:pointer}
.cc-add b{color:var(--brand)}
.cc-add:hover{color:var(--brand);text-decoration:underline}
.cc-alert{margin:-4px 0 10px;font-size:.85rem;padding:8px 10px;border-radius:8px;display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap}
.cc-tbtn.cc-lbl{width:auto;padding:0 14px;gap:7px;display:inline-flex;align-items:center;font-weight:600;font-size:.88rem;color:#1e2340;white-space:nowrap}
.cc-tbtn.cc-lbl.cc-primary{color:#fff}
.cc-tbtn.cc-lbl svg{width:17px;height:17px}
.cc-caret{font-size:.7rem;opacity:.6}
.cc-tbtn.cc-close{color:#64748b}
.cc-tcnt{display:inline-block;margin-inline-start:6px;font-size:.72rem;font-weight:700;background:#f1f3f8;color:#64748b;border-radius:99px;padding:0 7px;line-height:1.6;font-variant-numeric:tabular-nums}
.tabs button.active .cc-tcnt{background:#eef0fb;color:var(--brand)}
@media (max-width:480px){.cc-tabs>button,.cc-tabs>.cc-tmore>button{padding:9px 9px}}
.cc-adsbox{width:min(320px,100%);border:1px solid var(--line,#e6e8ef);border-radius:12px;background:#fbfcfe;overflow:hidden}
.cc-ab-hd{display:flex;align-items:center;gap:8px;padding:11px 13px;cursor:pointer;user-select:none;background:#fff}
.cc-ab-hd:hover{background:#f7f9ff}
.cc-ab-ic{font-size:15px}
.cc-ab-ttl{font-weight:700;font-size:14px}
.cc-ab-cnt{margin-inline-start:auto;font-size:12px;color:var(--brand);font-weight:700;background:#eef0fb;border-radius:20px;padding:2px 9px}
.cc-ab-chev{color:#7a8194;font-size:11px;transition:transform .15s;margin-inline-start:6px}
.cc-adsbox.open .cc-ab-chev{transform:rotate(180deg)}
.cc-ab-sum{padding:0 13px 11px;font-size:12px;color:#7a8194}
.cc-ab-body{display:none;border-top:1px solid var(--line,#e6e8ef);padding:6px 0 4px}
.cc-adsbox.open .cc-ab-body{display:block}
.cc-ab-grp{padding:3px 0}
.cc-ab-grp+.cc-ab-grp{border-top:1px solid #f0f2f8}
.cc-ab-gh{display:flex;align-items:center;gap:7px;padding:7px 13px 4px;font-size:12px;color:#5a6172;font-weight:700}
.cc-ab-gh.next .cc-ab-gt{color:var(--brand)}
.cc-ab-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--brand);margin-inline-end:5px}
.cc-ab-gz{margin-inline-start:auto;font-size:11px;font-weight:700;color:var(--brand);background:#eef0fb;border:0;border-radius:7px;padding:3px 8px;cursor:pointer;white-space:nowrap}
.cc-ab-gz:hover{background:#e2e6fb}
.cc-ab-ad{display:flex;align-items:center;gap:8px;padding:5px 13px;font-size:13px}
.cc-ab-ad.cc-ab-off{opacity:.5;text-decoration:line-through}
.cc-ab-nm{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-ab-pr{color:#6b7280;font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}
.cc-ab-stat{display:inline-flex;align-items:center;gap:4px;cursor:pointer}
.cc-ab-stat .cc-stat-sel{font-size:.72rem;max-width:120px}
.cc-ab-invbtn{border:1px solid var(--line,#e6e8ef);background:#fff;border-radius:7px;padding:1px 6px;font-size:12px;cursor:pointer;line-height:1.4}
.cc-ab-invbtn:hover{background:#eef0fb}
.cc-ab-inv{font-size:12px;opacity:.55}
.cc-ab-edbtn{border:1px solid var(--line,#e6e8ef);background:#fff;border-radius:7px;padding:1px 6px;font-size:12px;cursor:pointer;line-height:1.4;color:var(--brand)}
.cc-ab-edbtn:hover{background:#eef0fb}
.cc-ab-more{width:100%;background:none;border:0;border-top:1px solid var(--line,#e6e8ef);color:var(--brand);font-weight:700;font-size:12px;padding:9px;cursor:pointer;margin-top:4px}
.cc-ab-more:hover{background:#f7f9ff}
`;
document.head.appendChild(st);
document.addEventListener('click', e => { if (!e.target.closest('.cc-mwrap')) ccMenuClose(); });
}

/* כרטסת מאוחדת: חיובים + תשלומים כרונולוגית עם יתרה רצה.
   מנהל: כפתור ✕ על חיוב פתוח — ביטול חיוב כפול (למשל: הפרסומים נרשמו
   כחוב וגם החשבונית שהופקה נרשמה כחוב על אותו כסף). */
/* חשד לחיוב כפול: חיוב מודעה פתוח (נוצר בפרסום) לגיליון שכבר הופקה עליו חשבונית
   ללקוח הזה ("… — גיליון 310"). קורה כשהמודעה נקלטה אחרי ההפקה ולא שויכה למסמך.
   מחזיר מפה chargeId -> מס' המסמך החשוד. */
function _custDupAdCharges(live, ads) {
  const out = {};
  const docIssues = []; // [{inv, nums:Set}]
  live.forEach(c => {
    if (!/מחשבונית/.test(c.notes || '') || !(Number(c.amount) > 0)) return;
    const m = String(c.description || '').match(/גיליון\s*([\d,\s]+)/);
    if (m) docIssues.push({ inv: c.invoice_number || '', nums: new Set(m[1].split(/[,\s]+/).filter(Boolean)) });
  });
  if (!docIssues.length) return out;
  live.forEach(c => {
    if (!c.ad_id || !['pending', 'invoiced', 'partial', 'overdue'].includes(c.status)) return;
    const ad = (ads || []).find(a => a.id === c.ad_id);
    const iss = ad && (cache.issues || []).find(i => i.id === ad.issue_id);
    if (!iss) return;
    const hit = docIssues.find(d => d.nums.has(String(iss.issue_number)));
    if (hit) out[c.id] = hit.inv || '—';
  });
  return out;
}

function _custLedgerHtml(charges, payments, ads) {
  const live = (charges || []).filter(c => !['cancelled', 'lost'].includes(c.status));
  const dupOf = _custDupAdCharges(live, ads);
  // חיוב מודעה פתוח שכבר יש לו חשבונית (אותו גיליון, או סכום = מחיר המודעה / כולל מע"מ) — כפתור "שייך לחשבונית"
  const _vat = 1 + ((Number((cache.settings || {}).vat_rate) > 0 ? Number(cache.settings.vat_rate) : 18) / 100);
  const _invCh = live.filter(c => !c.ad_id && c.invoice_number && /מחשבונית/.test(c.notes || '') && Number(c.amount) > 0);
  const _linkTo = c => {
    if (!c.ad_id || !['pending', 'overdue'].includes(c.status)) return null;
    if (dupOf[c.id] && dupOf[c.id] !== '—') return dupOf[c.id];
    const a = Number(c.amount) || 0; if (!(a > 0)) return null;
    // חשבונית שמשויכת לגיליון ("גיליון 314") — רק מודעה מאותו גיליון; התאמת סכום לבדה
    // אינה ראיה (לקוח קבוע באותו מחיר = שני פרסומים אמיתיים באותו סכום)
    const _ad = (ads || []).find(x => x.id === c.ad_id);
    const _adIss = _ad && (cache.issues || []).find(i => i.id === _ad.issue_id);
    const _issOk = x => {
      const mm = String(x.description || '').match(/גיליון\s*([\d,\s-]+)/);
      if (!mm) return true;
      const nums = mm[1].split(/[,\s-]+/).filter(Boolean);
      return !!_adIss && nums.includes(String(_adIss.issue_number));
    };
    const m = _invCh.filter(x => (Math.abs(Number(x.amount) - a * _vat) < 0.05 || Math.abs(Number(x.amount) - a) < 0.01) && _issOk(x));
    return m.length === 1 ? String(m[0].invoice_number) : null; // רק התאמה חד-משמעית
  };
  // שורת זיכוי שלילית על מסמך שמעולם לא נרשם בספר החוב — יוצרת יתרת זכות כוזבת
  const _hasTag = (num) => (charges || []).some(x => typeof _icHasDocTag === 'function' && _icHasDocTag(x.notes, num)) ||
    (payments || []).some(p => typeof _icHasDocTag === 'function' && _icHasDocTag(p.notes, num));
  const _orphanCredit = c => {
    if (!(Number(c.amount) < 0)) return null;
    const m = String(c.description || '').match(/\(למסמך\s*([0-9A-Za-z-]+)\)/);
    return (m && !_hasTag(m[1])) ? m[1] : null;
  };
  const rows = [];
  live.forEach(c => rows.push({ date: c.issued_date, type: 'charge', desc: c.description || 'חיוב', amount: Number(c.amount) || 0, inv: c.invoice_number, status: c.status, id: c.id, cid: c.customer_id, linkTo: _linkTo(c), orphan: _orphanCredit(c) }));
  (payments || []).forEach(p => rows.push({ date: p.paid_date, type: 'pay', desc: 'תשלום' + (PAY_METHODS[p.method] ? ' · ' + PAY_METHODS[p.method] : '') + (p.notes ? ' · ' + p.notes : ''), amount: Number(p.amount) || 0 }));
  rows.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  if (!rows.length) return '<p class="muted">אין תנועות כספיות</p>';
  const canCancel = profile.role === 'admin';
  let bal = 0;
  const body = rows.map(r => {
    if (r.type === 'charge') bal += r.amount; else bal -= r.amount;
    const openCharge = r.type === 'charge' && ['pending', 'invoiced', 'partial', 'overdue'].includes(r.status);
    return `<tr>
      <td style="white-space:nowrap">${heDate(r.date)}</td>
      <td>${esc(r.desc)}${r.inv ? ` <span class="muted" dir="ltr" style="font-size:.78rem">#${esc(r.inv)}</span>` : ''}${r.type === 'charge' && r.status ? ' ' + pill('charge', r.status) : ''}${r.orphan ? ` <span class="pill red" title="המסמך ${esc(r.orphan)} מעולם לא נרשם בכרטסת — אין חוב או תשלום לזכות, והשורה יוצרת יתרת זכות כוזבת">⚠ זיכוי למסמך שלא נרשם</span>` : ''}${r.type === 'charge' && dupOf[r.id] ? ` <span class="pill red" title="למודעה הזו כבר הופקה חשבונית לאותו גיליון — כנראה חיוב כפול. אם כן, בטל אותו ב-✕">⚠ ייתכן כפול — כבר בחשבונית #${esc(dupOf[r.id])}</span>` : ''}</td>
      <td style="color:#b91c1c">${r.type === 'charge' ? money(r.amount) : ''}</td>
      <td style="color:#15803d">${r.type === 'pay' ? money(r.amount) : ''}</td>
      <td><b style="color:${bal > 0.001 ? '#b91c1c' : '#15803d'}">${money(bal)}</b></td>
      <td style="white-space:nowrap">${r.linkTo && ['admin', 'sales'].includes(profile.role) ? `<button class="btn btn-sm" title="המודעה כבר כלולה בחשבונית — החיוב הנפרד יבוטל והמודעה תסומן 'חויבה'" onclick="custAdChargeToDoc(${r.id}, ${r.cid}, '${esc(r.linkTo)}')">🔗 שייך לחשבונית ${esc(r.linkTo)}</button> ` : ''}${canCancel && openCharge ? `<button class="btn btn-sm btn-danger-ghost" title="ביטול חיוב (חוב כפול / נרשם בטעות)" onclick="custChargeCancel(${r.id}, ${r.cid})">✕</button>` : ''}${canCancel && r.orphan ? `<button class="btn btn-sm btn-danger-ghost" title="הסרת שורת הזיכוי מהכרטסת (מסמך הזיכוי ב-EZcount נשאר)" onclick="custOrphanCreditRemove(${r.id}, ${r.cid}, '${esc(r.orphan)}')">✕ הסר</button>` : ''}</td>
    </tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="data"><thead><tr><th>תאריך</th><th>תיאור</th><th>חיוב</th><th>תשלום</th><th>יתרה</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`;
}

/* שיוך חיוב מודעה פתוח לחשבונית שכבר הופקה עליה: החיוב הנפרד מבוטל (רק בלי
   תשלומים), והמודעה מסומנת "חויבה" — כך פרסום מאוחר שלה לא ייצור חיוב נוסף. */
/* שיוך דרך RPC ‏link_ad_charge_to_doc (מיגרציה 2026-12-21) — עובד גם לסוכן (ללקוחות שלו).
   מופע בלי המיגרציה: מנהל ממשיך בדרך הישנה (עדכון ישיר), סוכן מקבל הודעה. */
async function _custLinkChargeRpc(chargeId, docNum) {
  const { error } = await db.rpc('link_ad_charge_to_doc', { p_charge_id: chargeId, p_doc_number: String(docNum) });
  if (!error) return 'ok';
  if (/function .*link_ad_charge_to_doc|could not find the function/i.test(error.message || '')) return 'missing';
  throw error;
}
/* אוטומטי בפתיחת הכרטיס: חיוב מודעה פתוח, שאותו גיליון כבר הופקה עליו חשבונית ללקוח,
   הסכום תואם (מחיר / מחיר כולל מע"מ), ורק מודעה אחת של הלקוח מתאימה לחשבונית הזו.
   השרת בודק שוב (פתוח, בלי תשלומים, מסמך פעיל של הלקוח, הרשאה). מחזיר כמה שויכו. */
async function custAutoLinkDupCharges(charges, ads) {
  if (!['admin', 'sales'].includes(profile.role)) return 0;
  const live = (charges || []).filter(c => !['cancelled', 'lost'].includes(c.status));
  const dupOf = _custDupAdCharges(live, ads);
  const _vat = 1 + ((Number((cache.settings || {}).vat_rate) > 0 ? Number(cache.settings.vat_rate) : 18) / 100);
  const invAmt = {};
  live.forEach(c => { if (!c.ad_id && c.invoice_number && /מחשבונית/.test(c.notes || '') && Number(c.amount) > 0) invAmt[String(c.invoice_number)] = Number(c.amount); });
  const byInv = {};
  live.forEach(c => {
    const inv = dupOf[c.id];
    if (!inv || inv === '—' || !['pending', 'overdue'].includes(c.status)) return;
    const a = Number(c.amount) || 0, ia = invAmt[inv];
    if (!(a > 0) || !(ia > 0)) return;
    if (!(Math.abs(ia - a * _vat) < 0.05 || Math.abs(ia - a) < 0.01)) return;
    (byInv[inv] = byInv[inv] || []).push(c);
  });
  let n = 0;
  for (const inv in byInv) {
    if (byInv[inv].length !== 1) continue; // כמה מודעות מתאימות — לא מנחשים, נשאר כפתור ידני
    const c = byInv[inv][0];
    try {
      const r = await _custLinkChargeRpc(c.id, inv);
      if (r === 'missing') return n; // מופע בלי המיגרציה — אין שיוך אוטומטי
      n++;
      try { await addInteraction('ad', c.ad_id, 'שויך אוטומטית לחשבונית ' + inv + ' — החיוב הכפול בוטל'); } catch (e) { }
    } catch (e) { console.warn('auto link', c.id, e); }
  }
  return n;
}
async function custAdChargeToDoc(chargeId, custId, docNum) {
  if (!['admin', 'sales'].includes(profile.role)) return;
  const ch = await run(db.from('charges').select('id,ad_id,amount,description,status,notes').eq('id', chargeId).single());
  if (!ch || !['pending', 'overdue'].includes(ch.status)) { toast('החיוב כבר לא פתוח', true); return; }
  const pays = await run(db.from('payments').select('id').eq('charge_id', chargeId));
  if ((pays || []).length) { toast('לחיוב הזה נרשמו תשלומים — אי אפשר לשייך אותו לחשבונית. טפל דרך זיכוי.', true); return; }
  if (!confirm('המודעה "' + (ch.description || '') + '" (' + money(ch.amount) + ') כלולה בחשבונית ' + docNum + '?\n' +
    'החיוב הנפרד יבוטל, והמודעה תסומן "חויבה" — החוב יישאר רק על החשבונית.')) return;
  let via = 'missing';
  try { via = await _custLinkChargeRpc(chargeId, docNum); } catch (e) { toast('השיוך נכשל: ' + (e.message || e), true); return; }
  if (via === 'missing') {
    if (profile.role !== 'admin') { toast('שיוך חיוב לחשבונית — פעולת מנהל (חסרה מיגרציה במופע)', true); return; }
    await run(db.from('charges').update({
      status: 'cancelled', notes: ((ch.notes || '') + ' · הוחלף בחשבונית ' + docNum + ' (שיוך מהכרטסת)').trim(),
    }).eq('id', chargeId));
  }
  if (ch.ad_id) {
    try {
      const doc = ((await db.from('documents').select('*').eq('customer_id', custId).eq('doc_number', String(docNum)).eq('status', 'issued').limit(1)).data || [])[0];
      if (doc && typeof invLinkAdsToDoc === 'function') await invLinkAdsToDoc(doc, [ch.ad_id]);
      else await db.from('ads').update({ deal_stage: 'invoiced' }).eq('id', ch.ad_id).or('deal_stage.is.null,deal_stage.neq.paid');
    } catch (e) { console.error('link ad to doc', e); }
    try { await addInteraction('ad', ch.ad_id, 'שויך לחשבונית ' + docNum + ' — החיוב הנפרד בוטל'); } catch (e) { }
  }
  toast('✓ שויך לחשבונית ' + docNum + ' — החיוב הכפול הוסר');
  openCustomerCard(custId);
}

/* הסרת שורת זיכוי שלילית שנרשמה על מסמך שמעולם לא היה בכרטסת (מנהל). בודק
   שוב מול המסד; מסמך הזיכוי ב-EZcount לא משתנה — זה תיקון רישום בלבד. */
async function custOrphanCreditRemove(chargeId, custId, origNum) {
  if (profile.role !== 'admin') return;
  const ch = await run(db.from('charges').select('id,amount,description,status,notes').eq('id', chargeId).single());
  if (!ch || !(Number(ch.amount) < 0) || ['cancelled', 'lost'].includes(ch.status)) { toast('השורה כבר לא פעילה', true); return; }
  const anyC = ((await db.from('charges').select('id,notes').eq('customer_id', custId).ilike('notes', '%#doc:' + origNum + '%')).data || []).filter(r => _icHasDocTag(r.notes, origNum));
  const anyP = ((await db.from('payments').select('id,notes').eq('customer_id', custId).ilike('notes', '%#doc:' + origNum + '%')).data || []).filter(r => _icHasDocTag(r.notes, origNum));
  if (anyC.length || anyP.length) { toast('המסמך ' + origNum + ' כן רשום בכרטסת — הזיכוי תקין ולא הוסר', true); return; }
  const pays = await run(db.from('payments').select('id').eq('charge_id', chargeId));
  if ((pays || []).length) { toast('לשורה הזו רשומים תשלומים — לא ניתן להסיר', true); return; }
  if (!confirm('להסיר את שורת הזיכוי ' + money(ch.amount) + ' מהכרטסת?\nהמסמך ' + origNum + ' מעולם לא נרשם בכרטסת, כך שאין מה לזכות. חשבונית הזיכוי ב-EZcount נשארת.')) return;
  await run(db.from('charges').update({ status: 'cancelled', notes: ((ch.notes || '') + ' · הוסר — זיכוי למסמך שלא נרשם בכרטסת').trim() }).eq('id', chargeId));
  try { await addInteraction('customer', custId, '🧹 הוסרה שורת זיכוי ' + money(ch.amount) + ' (למסמך ' + origNum + ' שלא נרשם בכרטסת)'); } catch (e) { }
  toast('✓ שורת הזיכוי הוסרה');
  openCustomerCard(custId);
}

/* ביטול חיוב פתוח מהכרטסת (מנהל) — לחוב כפול או רישום שגוי. לא נוגע
   במסמכי EZcount (זיכוי מסמך — דרך מסך החשבוניות); רק בספר החוב. */
async function custChargeCancel(chargeId, custId) {
  if (profile.role !== 'admin') return;
  const ch = await run(db.from('charges').select('id,amount,description,status,notes').eq('id', chargeId).single());
  if (!ch || ['cancelled', 'lost', 'paid'].includes(ch.status)) { toast('החיוב כבר לא פתוח', true); return; }
  const pays = await run(db.from('payments').select('id,amount').eq('charge_id', chargeId));
  if ((pays || []).length) {
    toast('לחיוב הזה נרשמו תשלומים (' + money(pays.reduce((s, p) => s + Number(p.amount), 0)) + ') — אי אפשר לבטל אותו ישירות. טפל דרך זיכוי.', true);
    return;
  }
  if (!confirm('לבטל את החיוב "' + (ch.description || 'חיוב') + '" על ' + money(ch.amount) + '?\n' +
    'החוב יירד מהכרטסת ומכל מסכי הגבייה. המסמך ב-EZcount (אם קיים) לא מבוטל — זה תיקון רישום בלבד.')) return;
  await run(db.from('charges').update({
    status: 'cancelled',
    notes: ((ch.notes || '') + ' · בוטל ידנית מהכרטסת (חוב כפול/שגוי)').trim(),
  }).eq('id', chargeId));
  try { await addInteraction('customer', custId, '✕ בוטל חיוב מהכרטסת: ' + (ch.description || '') + ' — ' + money(ch.amount) + ' (חוב כפול/שגוי)'); } catch (e) { }
  toast('✓ החיוב בוטל');
  openCustomerCard(custId);
}

/* ============================================================
   סוכנויות פרסום (פיצ'ר #7) — ניהול + כרטיס הגדרות
   ------------------------------------------------------------
   ישות סוכנות: אחוז עמלה להחזר + על שם מי מונפקת החשבונית.
   חישוב העמלה הוא בדוח בלבד — שום תשלום לא מבוצע אוטומטית.
   ============================================================ */

const AGENCY_FIELDS = [
  { name: 'name', label: 'שם הסוכנות', required: true },
  { name: 'invoice_name', label: 'שם לחשבונית (ריק = שם הסוכנות)' },
  { name: 'business_id', label: 'ח.פ / עוסק', dir: 'ltr' },
  { name: 'contact_person', label: 'איש קשר' },
  { name: 'phone', label: 'טלפון', dir: 'ltr' },
  { name: 'email', label: 'מייל', dir: 'ltr' },
  { name: 'commission_pct', label: '% עמלה להחזר לסוכנות', type: 'number', default: 0 },
  { name: 'invoice_target', label: 'חשבונית כברירת מחדל על שם', type: 'select', default: 'customer',
    options: [{ v: 'customer', t: 'הלקוח' }, { v: 'agency', t: 'הסוכנות' }] },
  { name: 'notes', label: 'הערות', type: 'textarea', rows: 2 },
];

/* שדות טופס הלקוח — "סוכנות פרסום" מוצג רק כשמוגדרת לפחות סוכנות אחת (הגדרות → סוכנויות) */
function custFields() { return (cache.agencies || []).length ? CUSTOMER_FIELDS : CUSTOMER_FIELDS.filter(f => f.name !== 'agency_id'); }

/* "קבצים ומשימות" בכרטיס הלקוח — מתג בהגדרות (settings.customer_files_tasks_enabled).
   ברירת מחדל: פעיל; '0' = הלשונית וּוידג'ט המשימות בדף הבית מוסתרים (הנתונים נשמרים). */
function custFilesTasksOn() { return String((cache.settings || {}).customer_files_tasks_enabled ?? '1') !== '0'; }
async function custFilesTasksToggle(on) {
  await run(db.from('settings').upsert({ key: 'customer_files_tasks_enabled', value: on ? '1' : '0' }, { onConflict: 'key' }));
  cache.settings.customer_files_tasks_enabled = on ? '1' : '0';
  toast(on ? 'קבצים ומשימות מוצגים בכרטיס הלקוח' : 'קבצים ומשימות הוסתרו');
}
function filesTasksCard() {
  if (profile.role !== 'admin') return '';
  return `<div class="card card-pad">
<b>📎 קבצים ומשימות בכרטיס הלקוח</b>
<p class="muted" style="font-size:.82rem">לשונית בכרטיס הלקוח למסמכים (חוזה, רישיון, לוגו) ולמשימות עם תאריך יעד, וּוידג'ט "משימות לביצוע" בדף הבית. כיבוי מסתיר אותם בלבד — קבצים ומשימות שכבר נשמרו לא נמחקים.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" id="setFilesTasks" ${custFilesTasksOn() ? 'checked' : ''} onchange="custFilesTasksToggle(this.checked)" style="width:18px;height:18px">
הצג קבצים ומשימות</label>
</div>`;
}

function agenciesCard() {
  const list = cache.agencies || [];
  const rows = list.map(a => {
    const n = (cache.customers || []).filter(c => c.agency_id === a.id).length;
    return `<tr>
      <td><b>${esc(a.name)}</b></td><td>${Number(a.commission_pct) || 0}%</td>
      <td>${a.invoice_target === 'agency' ? 'הסוכנות' : 'הלקוח'}</td><td>${n}</td>
      <td><button class="btn btn-sm btn-ghost" onclick="agencyEdit(${a.id})">✎</button></td>
    </tr>`;
  }).join('');
  return `
<div class="card card-pad">
<b>סוכנויות פרסום 🏢</b>
<p class="muted" style="font-size:.82rem">סוכנות = אחוז עמלה להחזר + על שם מי מונפקת החשבונית. משייכים לקוח לסוכנות בטופס הלקוח. חישוב העמלות — בדוח "עמלות סוכנויות" (תצוגה בלבד, בלי תשלום אוטומטי).</p>
${list.length ? `<div class="table-wrap" style="margin-top:8px"><table class="data">
<thead><tr><th>סוכנות</th><th>עמלה</th><th>חשבונית ע"ש</th><th>לקוחות</th><th></th></tr></thead>
<tbody>${rows}</tbody></table></div>` : '<p class="muted" style="font-size:.82rem">אין סוכנויות עדיין.</p>'}
<div style="display:flex;gap:8px;margin-top:10px">
<button class="btn btn-sm" onclick="agencyAdd()">＋ סוכנות חדשה</button>
</div>
</div>`;
}

function agencyAdd() {
  openForm('סוכנות חדשה', AGENCY_FIELDS, {}, async (rec) => {
    rec.commission_pct = Math.min(100, Math.max(0, Number(rec.commission_pct) || 0));
    const { error } = await db.from('agencies').insert(rec);
    if (error) { toast(/relation|exist/i.test(error.message) ? 'טבלת הסוכנויות חסרה — יש להריץ את מיגרציית agencies' : 'שגיאה: ' + error.message, true); return; }
    await refreshCache();
    toast('הסוכנות נוספה');
    openPage('settings');
  });
}

function agencyEdit(id) {
  const a = (cache.agencies || []).find(x => x.id === id); if (!a) return;
  openForm('עריכת סוכנות — ' + a.name, AGENCY_FIELDS, a, async (rec) => {
    rec.commission_pct = Math.min(100, Math.max(0, Number(rec.commission_pct) || 0));
    await run(db.from('agencies').update(rec).eq('id', id));
    await refreshCache();
    toast('נשמר');
    openPage('settings');
  });
}


/* ── החזר כספי ללקוח ────────────────────────────────────────────────
   כשללקוח יש יתרת זכות (למשל אחרי חשבונית זיכוי) והכסף הוחזר לו —
   נרשם כתשלום שלילי בכרטסת, כך שהיתרה חוזרת ל-0. אין מסמך ב-EZcount:
   מסמך המס הוא חשבונית הזיכוי. פונקציה טהורה לבדיקת הסכום. */
function _custRefundCheck(amount, credit) {
  const amt = Math.round(Number(amount) * 100) / 100;
  const max = Math.round(Number(credit) * 100) / 100;
  if (!(amt > 0)) return 'יש להזין סכום גדול מ-0';
  if (!(max > 0)) return 'ללקוח אין יתרת זכות';
  if (amt > max + 0.001) return 'הסכום גבוה מיתרת הזכות (' + money(max) + ')';
  return null;
}
function custRefundOpen(cid, credit) {
  if (profile.role !== 'admin') { toast('למנהל בלבד', true); return; }
  document.getElementById('viewBack').classList.remove('open');
  openForm('💸 החזר כספי ללקוח — יתרת זכות ' + money(credit), [
    { name: 'amount', label: 'סכום שהוחזר (₪)', type: 'number', required: true, default: credit },
    { name: 'method', label: 'אמצעי', type: 'select', required: true, default: 'transfer',
      options: Object.entries(PAY_METHODS).map(([v, t]) => ({ v, t })) },
    { name: 'paid_date', label: 'תאריך ההחזר', type: 'date', default: today(), required: true },
    { name: 'notes', label: 'הערה', required: true },
  ], {}, async (rec) => {
    const err = _custRefundCheck(rec.amount, credit);
    if (err) { toast(err, true); throw new Error(err); } // הטופס נשאר פתוח
    const amt = Math.round(Number(rec.amount) * 100) / 100;
    if (!confirm('לרשום החזר כספי של ' + money(amt) + ' ללקוח?\n(רישום בכרטסת בלבד — לא מופק מסמך ב-EZcount)')) throw new Error('cancelled');
    // משייכים לשורת הזיכוי האחרונה של הלקוח אם יש (לתצוגה), אחרת בלי שיוך
    let chargeId = null;
    try {
      const { data } = await db.from('charges').select('id').eq('customer_id', cid).lt('amount', 0)
        .not('status', 'in', '(cancelled,lost)').order('id', { ascending: false }).limit(1);
      chargeId = (data && data[0]) ? data[0].id : null;
    } catch (e) { }
    await run(db.from('payments').insert({
      charge_id: chargeId, customer_id: cid, amount: -amt, method: rec.method, paid_date: rec.paid_date,
      notes: 'החזר כספי ללקוח' + (rec.notes ? ' — ' + rec.notes : ''), created_by: profile.id,
    }), 'רישום ההחזר');
    try { await addInteraction('customer', cid, '💸 החזר כספי ' + money(amt) + (rec.notes ? ' — ' + rec.notes : '')); } catch (e) { }
    toast('✓ נרשם החזר כספי של ' + money(amt));
    openCustomerCard(cid);
  });
}
