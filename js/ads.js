/* ============================================================
ads.js — זרימת המודעות המלאה
------------------------------------------------------------
שלושה דפים:
1. ads — כל המודעות + כפתורי ניתוב (מנהל/מכירות)
2. graphics — תור העבודה של הגרפיקאית
3. committee — מסך האישור של הוועדה
כל מעבר סטטוס עובר דרך route_ad בשרת — מתועד ונאכף לפי תפקיד
============================================================ */

'use strict';

let _ads = [];

/* טעינת מודעות + שם לקוח */
async function loadAds(filterStatus) {
let q = db.from('ads').select('*').order('created_at', { ascending: false }).limit(300);
if (filterStatus) q = q.in('status', filterStatus);
return await run(q);
}

/* ==================== 1. דף המודעות הראשי ==================== */

Pages.ads = {
render: async (el) => {
_ads = await loadAds();
_adFileKinds = await adFileKindsFor(_ads.map(a => a.id));
const canRoute = ['admin', 'sales'].includes(profile.role);
el.innerHTML = `
<div class="page-head">
<h2>מודעות</h2>
${canRoute ? `<button class="btn" onclick="adAdd()">+ מודעה ידנית</button>
<button class="btn btn-ghost" onclick="adAddByCustomer()">+ מודעה לפי לקוח</button>` : ''}
</div>
<div class="tabs" id="adTabs">
<button class="active" data-f="inbox" onclick="adsTab(this)">📥 חדשות לניתוב</button>
<button data-f="working" onclick="adsTab(this)">בתהליך</button>
<button data-f="ready" onclick="adsTab(this)">מוכנות לשיבוץ</button>
<button data-f="done" onclick="adsTab(this)">פורסמו</button>
<button data-f="all" onclick="adsTab(this)">הכל</button>
</div>
${String(cache.settings.ads_auto_route_enabled || '0') === '1' ? '<p class="muted" style="font-size:.8rem;margin:6px 2px">🤖 ניתוב אוטומטי פעיל — מודעות חדשות מנותבות מעצמן; כאן נשארות רק מודעות שדורשות החלטה (עצירת חוב, או שאין בהן קובץ וטקסט).</p>' : ''}
<div class="filter-bar">
<input id="adSearch" placeholder="חיפוש..." oninput="adsDraw()" style="min-width:200px">
<select id="adIssueFilter" onchange="adsDraw()">
<option value="">כל הגיליונות</option>
${cache.issues.map(i => `<option value="${i.id}" ${String(i.id) === String(nextIssueId()) ? 'selected' : ''}>גיליון ${i.issue_number}</option>`).join('')}
</select>
</div>
<div class="card" id="adsTable"></div>`;
adsDraw();
}
};

let _adsFilter = 'inbox';
let _adFileKinds = {};
function adsTab(btn) {
_adsFilter = btn.dataset.f;
document.querySelectorAll('#adTabs button').forEach(b => b.classList.toggle('active', b === btn));
adsDraw();
}

function adsDraw() {
const term = (document.getElementById('adSearch')?.value || '').trim();
const issue = document.getElementById('adIssueFilter')?.value || '';
const groups = {
inbox: ['received'], working: ['in_graphics', 'proof', 'committee'],
ready: ['approved', 'placed'], done: ['published'],
all: null,
};
const statuses = groups[_adsFilter];
const rows = _ads.filter(a =>
(!statuses || statuses.includes(a.status)) &&
(!issue || a.issue_id === Number(issue)) &&
(!term || [a.title, a.notes, a.content_text].some(v => (v || '').includes(term))));

renderTable(document.getElementById('adsTable'), rows, [
{ h: 'מודעה', f: r => `<b>${esc(r.title)}</b>${r.source === 'portal' ? ' <span class="pill gold">מהפורטל</span>' : ''}${r.source === 'contract' ? ' <span class="pill blue">חוזה</span>' : ''}` },
{ h: 'לקוח', f: r => esc(nameOf('customers', r.customer_id)) },
{ h: 'גודל', f: r => esc(nameOf('priceList', r.price_item_id)) },
{ h: 'גיליון', f: r => esc(nameOf('issues', r.issue_id, 'issue')) || '<span class="muted">טרם</span>' },
{ h: 'מחיר', f: r => money(r.price - r.discount) },
{ h: 'קובץ', f: r => adFileBadge(_adFileKinds[r.id]) },
{ h: 'סטטוס', f: r => pill('ad', r.status) + (r.debt_hold && r.status === 'received' ? ' <span class="pill red" title="נעצרה לאישור — ללקוח יתרה פתוחה">🔒 חוב</span>' : '') },
{ h: 'התקבלה', f: r => heDateTime(r.created_at) },
], { onRow: r => openAdCard(r.id), empty: _adsFilter === 'inbox' ? 'אין מודעות חדשות לניתוב 👍' : 'אין מודעות' });
}

/* --- הוספה ידנית --- */
// תיאור המודעה = שם הלקוח כברירת מחדל; מתעדכן בהחלפת לקוח כל עוד לא נערך ידנית
/* שדה "סוג לחשבונית" בטופס המודעה — רק ללקוח שהחשבונית החודשית שלו מפוצלת לפי סוגי מודעות */
function _adCatHtml(cid, sizeId, cur) { return (cid && typeof ecCatFieldHtml === 'function') ? ecCatFieldHtml(cid, sizeId, 'adCat', cur) : ''; }
function _adCatRefresh(cid) {
const box = document.getElementById('adCatBox'); if (!box) return;
const sz = Number((document.getElementById('f_price_item_id') || {}).value) || null;
box.innerHTML = _adCatHtml(cid, sz);
}
function _adPickCustomer(id) { _adTitleFromCustomer(id); _adCatRefresh(id); }

function _adTitleFromCustomer(id) {
const t = document.getElementById('f_title'); if (!t) return;
if (t.value.trim() && t.value !== t.dataset.auto && !(cache.customers || []).some(c => c.name === t.value)) return;
t.value = nameOf('customers', id) || '';
t.dataset.auto = t.value;
}
function adAdd(prefill, opts) {
prefill = { ...(prefill || {}) };
opts = opts || {};
if (prefill.customer_id && !prefill.title) prefill.title = nameOf('customers', prefill.customer_id) || '';
openForm('מודעה חדשה', [
{ name: 'customer_id', label: 'לקוח', type: 'customer', required: true, onpick: _adPickCustomer },
{ name: 'issue_id', label: '📰 גיליון יעד — לבדוק!', type: 'select', options: 'issues', default: nextIssueId(), required: true, placeholder: '— בחר גיליון —' },
{ name: 'title', label: 'תיאור המודעה', required: true },
{ name: 'price_item_id', label: 'גודל (מהמחירון)', type: 'select', options: 'priceList' },
{ type: 'html', html: '<div id="adCatBox">' + _adCatHtml(prefill.customer_id, prefill.price_item_id) + '</div>' },
{ name: 'requested_placement', label: 'מיקום מבוקש' },
{ name: 'price', label: 'מחיר (₪, ריק = לפי המחירון)', type: 'number' },
{ name: 'discount', label: 'הנחה (₪)', type: 'number', default: 0 },
{ name: 'commission_pct', label: '% עמלה מיוחד (ריק = לפי הסוכן)', type: 'number' },
{ name: 'content_text', label: 'תוכן המודעה (טקסט שהלקוח שלח)', type: 'textarea' },
{ name: 'graphics_note', label: 'הנחיה לעיצוב (לגרפיקאית)', type: 'textarea', rows: 2 },
{ type: 'html', html: '<label>קבצים מהלקוח (תמונה / PDF / Word — אפשר כמה ביחד)</label><input type="file" id="adNewFile" multiple accept="' + AD_FILE_ACCEPT + '" style="width:100%">' },
{ name: 'notes', label: 'הערות פנימיות', type: 'textarea', rows: 2 },
], prefill || {}, async (rec) => {
// גיליון שהיה מסומן מראש ולא שונה — אישור לפני שמירה (29.12.2026: מודעה ל-322 נשמרה ב-319)
const _isel = document.getElementById('f_issue_id');
const _issNo = nameOf('issues', rec.issue_id, 'issue') || '';
// מהזנת מודעות לגיליון (opts.onSaved + גיליון מוגדר) הגיליון נבחר במכוון — בלי שאלה
if (_isel && !_isel.dataset.touched && !(opts.onSaved && prefill.issue_id) && !confirm(`המודעה תישמר ל${_issNo || 'גיליון שנבחר'}. נכון?\n\nאם לא — לחץ "ביטול" ובחר גיליון אחר.`)) {
  _isel.focus(); throw new Error('issue-confirm-cancel');
}
const cust = cache.customers.find(c => c.id === rec.customer_id);
if (cust) rec.agent_id = cust.agent_id;
if (typeof checkDebtGate === 'function') { const _okDebt = await checkDebtGate(rec.customer_id, 'הכנסת מודעה חדשה'); if (!_okDebt) throw new Error('debt-gate-cancel'); }
if (typeof checkCustomerStatusGate === 'function') { const _okS = await checkCustomerStatusGate(rec.customer_id, 'הכנסת מודעה'); if (!_okS) throw new Error('status-gate-cancel'); }
if (rec.price == null && rec.price_item_id) {
const item = cache.priceList.find(p => p.id === rec.price_item_id);
rec.price = item ? Number(item.price) : 0;
// סוג גיליון מיוחד (#21): הצעת המחיר ממחירון מוכפלת באחוז הסוג — גלוי למשתמש
if (rec.issue_id && typeof issueTypePct === 'function') {
const _iss = (cache.issues || []).find(i => i.id === rec.issue_id);
const _pct = _iss ? issueTypePct(_iss.issue_type) : 100;
if (_pct !== 100 && rec.price > 0) {
rec.price = Math.round(rec.price * _pct / 100);
toast(`מחיר לפי גיליון ${(typeof ISSUE_TYPE_HE !== 'undefined' && ISSUE_TYPE_HE[_iss.issue_type]) || 'מיוחד'} — ${_pct}% מהמחירון`);
}
}
}
rec.price = rec.price || 0;
if ((!rec.discount || Number(rec.discount) === 0) && typeof custFixedDiscountAmount === 'function') rec.discount = custFixedDiscountAmount(rec.customer_id, rec.price);
rec.discount = rec.discount || 0;
rec.created_by = profile.id;
// ניקוי שדות ריקים כדי לא לדרוס עם מחרוזת ריקה
if (!rec.content_text) delete rec.content_text;
if (!rec.graphics_note) delete rec.graphics_note;
let data;
try { data = await db.from('ads').insert(rec).select().single().then(r => { if (r.error) throw r.error; return r.data; }); }
catch (e) { const r2 = { ...rec }; delete r2.content_text; delete r2.graphics_note; data = await run(db.from('ads').insert(r2).select().single()); }
if (typeof ecSaveCatFromField === 'function') await ecSaveCatFromField('adCat', data.id, rec.customer_id, rec.price_item_id);
// העלאת הקבצים מהלקוח אם צורפו (אפשר כמה ביחד — תמונה / PDF / Word)
try {
const _f = document.getElementById('adNewFile');
const _files = _f && _f.files ? [..._f.files] : [];
if (_files.length) {
const _r = await _adUploadFiles(data.id, _files, 'source');
if (_r.failed.length) toast('המודעה נשמרה, אך העלאת ' + _r.failed.join(', ') + ' נכשלה', true);
}
} catch (e) { }
await addInteraction('ad', data.id, 'המודעה נוצרה ידנית');
// חבילות (#6): אם ללקוח חבילה פעילה עם יתרה — הצעת שיוך שמורידה מהמונה
if (!data.contract_id && typeof packageLinkAd === 'function') { try { await packageLinkAd(data.id, rec.customer_id); } catch (e) { } }
toast('✓ המודעה נשמרה ל' + (_issNo || 'גיליון'));
// opts.onSaved — המסך שקרא לטופס מטפל בהמשך (למשל הזנת מודעות לגיליון נשארת פתוחה)
if (typeof opts.onSaved === 'function') opts.onSaved(data); else openPage('ads');
});
const _isel = document.getElementById('f_issue_id');
if (_isel) {
  _isel.style.cssText += ';border:2px solid #f59e0b;background:#fffbeb;font-weight:700';
  _isel.addEventListener('change', () => { _isel.dataset.touched = '1'; });
}
}

/* --- כרטיס מודעה: תצוגה + כפתורי ניתוב לפי תפקיד וסטטוס --- */
async function openAdCard(id) {
const a = _ads.find(x => x.id === id) || await run(db.from('ads').select('*').eq('id', id).single());
const [files, notes] = await Promise.all([
run(db.from('ad_files').select('*').eq('ad_id', id).order('created_at', { ascending: false })),
loadTimeline('ad', id),
]);
// הכרטיס רואה את הקבצים העדכניים — מעדכנים גם את הסימון ברשימת המודעות
const _fk = (files.find(f => f.kind === 'design') || files.find(f => f.kind === 'source') || {}).kind;
if (_fk) _adFileKinds[id] = _fk; else delete _adFileKinds[id];
if (document.getElementById('adsTable')) adsDraw();
if (typeof _fpFileKinds !== 'undefined' && document.getElementById('fpGrid') && (_fpAds || []).some(x => x.id === id)) {
if (_fk) _fpFileKinds[id] = _fk; else delete _fpFileKinds[id];
_fpPaint();
}
const canRoute = ['admin', 'sales'].includes(profile.role);

/* כפתורי הניתוב הרלוונטיים לסטטוס הנוכחי */
let routeButtons = '';
let debtHoldBlock = '';
if (canRoute && a.status === 'received' && a.debt_hold) {
debtHoldBlock = `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:10px 12px;margin:10px 0;font-size:.88rem">
🔒 <b>נעצרה על ידי האוטומציה</b> — ללקוח יתרה פתוחה. אשר כדי שתמשיך במסלול האוטומטי, או דחה.
<div class="m-actions" style="margin-top:8px">
<button class="btn btn-sm" style="background:var(--ok)" onclick="adDebtRelease(${id})">✓ אשר והמשך</button>
<button class="btn btn-sm btn-danger-ghost" onclick="adRoute(${id},'reject',true)">✗ דחייה</button>
</div></div>`;
}
if (canRoute) {
if (a.status === 'received') routeButtons = `
<button class="btn btn-sm" onclick="adRoute(${id},'to_graphics',true)">🎨 לגרפיקה</button>
<button class="btn btn-sm btn-gold" onclick="adRoute(${id},'to_committee')">🕮 לוועדה</button>
<button class="btn btn-sm" style="background:var(--ok)" onclick="adRoute(${id},'approve')">✓ אישור לשיבוץ</button>
<button class="btn btn-sm btn-danger-ghost" onclick="adRoute(${id},'reject',true)">✗ דחייה</button>`;
else if (a.status === 'approved') routeButtons = `
<button class="btn btn-sm" onclick="adAssignIssue(${id})">📌 שיבוץ לגיליון</button>
<button class="btn btn-sm btn-ghost" onclick="adRoute(${id},'to_committee')">בכל זאת לוועדה</button>
<button class="btn btn-sm btn-ghost" onclick="adSendToGraphicsCard(${id})">🎨 לעיצוב / תיקונים</button>`;
else if (a.status === 'placed') routeButtons = (profile.role === 'admin'
? `<button class="btn btn-sm" style="background:var(--ok)" onclick="adRoute(${id},'publish')">📣 סימון פורסמה (יוצר חיוב)</button>` : '')
+ `<button class="btn btn-sm btn-ghost" onclick="adSendToGraphicsCard(${id})">🎨 לעיצוב / תיקונים</button>`;
// מנהל: דילוג על פרוף/ועדה — מודעה חוזרת או שהלקוח כבר אישר
if (profile.role === 'admin' && ['in_graphics', 'proof', 'committee'].includes(a.status))
routeButtons += `<button class="btn btn-sm" style="background:var(--ok)" onclick="adApproveSkipProof(${id})">✓ אישור לשיבוץ (בלי פרוף)</button>`;
// כבר בגרפיקה / פרוף / ועדה — הוספת תיקון לגרפיקאית (בפרוף/ועדה: חוזרת לגרפיקה)
if (['in_graphics', 'proof', 'committee'].includes(a.status))
routeButtons += `<button class="btn btn-sm btn-ghost" onclick="adSendToGraphicsCard(${id})">✏️ ${a.status === 'in_graphics' ? 'הוספת הנחיה לגרפיקאית' : 'תיקון — חזרה לגרפיקה'}</button>`;
if (!['published', 'cancelled', 'rejected'].includes(a.status))
routeButtons += `<button class="btn btn-sm btn-danger-ghost" onclick="adRoute(${id},'cancel',true)">ביטול</button>`;
}

const filesHtml = files.length
? files.map(f => `<li style="display:flex;justify-content:space-between;padding:5px 0">
<span>${f.kind === 'source' ? '📎 מקור מהלקוח' : '🎨 עיצוב'} — ${esc(f.file_name) || 'קובץ'}</span>
<span style="display:flex;gap:6px">
<button class="btn btn-sm btn-ghost" onclick="adFileOpen('${esc(f.storage_path)}')">צפייה</button>
${canRoute || (profile.role === 'graphics' && f.kind === 'design') ? `<button class="btn btn-sm btn-ghost" onclick="adFileReplacePick(${id},${f.id})">החלפה</button>
<button class="btn btn-sm btn-danger-ghost" onclick="adFileRemove(${id},${f.id})">🗑 הסרה</button>` : ''}
</span></li>`).join('')
: '<li class="muted">אין קבצים</li>';

document.getElementById('viewModal').innerHTML = `
<h3>${esc(a.title)} ${pill('ad', a.status)}</h3>
${debtHoldBlock}
<div class="grid3" style="font-size:.9rem">
<div><label>לקוח</label><b>${esc(nameOf('customers', a.customer_id)) || '—'}</b></div>
<div><label>סוכן</label><b>${esc(nameOf('agents', a.agent_id)) || '—'}</b></div>
<div><label>גודל</label><b>${esc(nameOf('priceList', a.price_item_id)) || '—'}</b></div>
<div><label>גיליון</label><b>${esc(nameOf('issues', a.issue_id, 'issue')) || 'טרם שובץ'}</b></div>
<div><label>עמוד</label><b>${a.page_number || '—'}</b></div>
${canSeePrices() ? `<div><label>מחיר</label><b>${money(a.price)}${a.discount > 0 ? ' (הנחה ' + money(a.discount) + ')' : ''}</b></div>` : ''}
</div>
${adDesignFeeBlock(a)}
${a.content_text ? `<div class="field" style="margin-top:8px"><label>תוכן שהלקוח שלח</label>
<div style="background:var(--bg);border-radius:8px;padding:10px;font-size:.88rem;white-space:pre-wrap">${esc(a.content_text)}</div></div>` : ''}
${a.graphics_note ? `<p style="font-size:.85rem"><b>הנחיה לגרפיקה:</b> ${esc(a.graphics_note)}</p>` : ''}
${a.committee_note ? `<p style="font-size:.85rem"><b>הערת ועדה:</b> ${esc(a.committee_note)}</p>` : ''}
${a.reject_reason && ['rejected', 'cancelled'].includes(a.status) ? `<p style="color:var(--danger);font-size:.85rem"><b>סיבה:</b> ${esc(a.reject_reason)}</p>` : ''}
${typeof proofCardBlock === 'function' ? proofCardBlock(a) : ''}

<b style="font-size:.9rem">קבצים</b>
<ul style="list-style:none;margin:6px 0 12px">${filesHtml}</ul>
${['admin', 'sales', 'graphics'].includes(profile.role) ? `
<input type="file" id="adFileInput" class="hidden" multiple accept="${AD_FILE_ACCEPT}" onchange="adFileUpload(${id})">
<input type="file" id="adFileReplaceInput" class="hidden" onchange="adFileReplace(${id})">
<button class="btn btn-sm btn-ghost" onclick="document.getElementById('adFileInput').click()">⬆ העלאת קובץ</button>
${a.customer_id ? `<button class="btn btn-sm btn-ghost" onclick="adFileCopyOpen(${id})">📋 קובץ מפרסום קודם</button>` : ''}` : ''}

<div class="m-actions" style="flex-wrap:wrap">
${profile.role === 'graphics' && a.status === 'in_graphics' && typeof proofReady === 'function' ? (a.recurring_id
  ? `<button class="btn btn-sm" style="background:var(--ok)" onclick="gfxRecurringDone(${id})">✓ מוכן לשיבוץ</button>`
  : `<button class="btn btn-sm" style="background:var(--ok)" title="העלי קודם את קובץ העיצוב" onclick="proofReady(${id})">✓ פרוף מוכן</button>`) : ''}
${routeButtons}
${canRoute ? `<button class="btn btn-sm btn-ghost" onclick="adEdit(${id})">עריכה</button>` : ''}
<button class="btn btn-sm btn-ghost" style="margin-right:auto"
onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button>
</div>
<hr style="border:none;border-top:1px solid var(--line);margin:16px 0 10px">
<b>ציר זמן</b><div style="margin-top:8px">${timelineHtml(notes)}</div>`;
document.getElementById('viewBack').classList.add('open');
}

/* --- ניתוב: קריאה אחת לשרת, שמתעדת ואוכפת --- */
async function adRoute(id, action, askNote = false) {
let note = '';
if (askNote) {
const labels = { to_graphics: 'הנחיה לגרפיקאית:', reject: 'סיבת הדחייה:', cancel: 'סיבת הביטול:' };
const _r = prompt(labels[action] || 'הערה:');
if (_r === null) return; // ביטול הפרומפט (Escape/Cancel) — לא מבצעים את הפעולה כלל
note = _r || '';
if (['reject', 'cancel'].includes(action) && !note) return; // דחייה/ביטול מחייבים סיבה
}
try {
await run(db.rpc('route_ad', { p_ad_id: id, p_action: action, p_note: note }));
toast('בוצע');
document.getElementById('viewBack').classList.remove('open');
openPage(currentPage);
} catch (e) { /* toast כבר הוצג */ }
}

/* מנהל: מעבר ישיר ל"מאושרת" מגרפיקה / פרוף / ועדה, בלי סבב פרוף ואישורים.
   קודם דרך route_ad (מתועד בשרת); אם השרת לא מתיר את המעבר מהסטטוס הזה —
   עדכון ישיר (כמו מעברי הפרוף ב-graphics-proof.js) + רישום בהיסטוריית המודעה. */
async function adApproveSkipProof(id) {
  if (profile.role !== 'admin') return;
  if (!confirm('לאשר את המודעה לשיבוץ בלי פרוף ובלי ועדה?\nהמודעה תעבור ל"מאושרת" ותופיע לשיבוץ בגיליון.')) return;
  const note = 'אושרה לשיבוץ ידנית ע"י מנהל (בלי פרוף/ועדה)';
  const { error } = await db.rpc('route_ad', { p_ad_id: id, p_action: 'approve', p_note: note });
  if (error) {
    await run(db.from('ads').update({ status: 'approved', revision_note: null }).eq('id', id));
    try { await addInteraction('ad', id, '✓ ' + note); } catch (e) { }
  }
  toast('✓ המודעה אושרה לשיבוץ');
  document.getElementById('viewBack')?.classList.remove('open');
  openPage(currentPage);
}

/* מודעה מאושרת/משובצת (למשל מודעת חוזה שהלקוח מחליף) → חזרה לתור הגרפיקה לעיצוב/תיקונים.
   הגיליון והעמוד בפלטפלן נשמרים; ההנחיה נשמרת כ"תיקון" (revision_note) ומוצגת בתור.
   אחרי עיצוב → פרוף → אישור, המודעה חוזרת למקומה (ר' _fpHealPlaced ב-issues.js). */
async function adSendToGraphics(id, note) {
  if (!['admin', 'sales', 'editor'].includes(profile.role)) return false;
  if (note == null) {
    const r = prompt('מה לעצב / לתקן? (הנחיה לגרפיקאית)');
    if (r === null) return false;
    note = r;
  }
  note = String(note || '').trim();
  if (!note) { toast('נא לכתוב הנחיה לגרפיקאית', true); return false; }
  try {
    await run(db.from('ads').update({ status: 'in_graphics', revision_note: note, proof_mgmt_at: null, proof_mgmt_by: null, proof_cust_at: null }).eq('id', id));
  } catch (e) { return false; }
  try { await addInteraction('ad', id, '🎨 נשלחה לגרפיקה לעיצוב/תיקונים: ' + note); } catch (e) { }
  // פלטפלן פתוח — עדכון העותק המקומי כדי שהסטטוס יוצג מיד
  try { if (typeof _fpAds !== 'undefined' && Array.isArray(_fpAds)) { const x = _fpAds.find(y => y.id === id); if (x) { x.status = 'in_graphics'; x.revision_note = note; if (typeof _fpPaint === 'function' && document.getElementById('fpGrid')) _fpPaint(); } } } catch (e) { }
  toast('🎨 נשלחה לתור הגרפיקה — המקום בעמוד נשמר');
  return true;
}
async function adSendToGraphicsCard(id) {
  if (!(await adSendToGraphics(id))) return;
  document.getElementById('viewBack').classList.remove('open');
  if (document.getElementById('fpGrid') && typeof _fpPaint === 'function') return;
  openPage(currentPage);
}

/* שיבוץ לגיליון: בחירת גיליון ואז סטטוס placed */
function adAssignIssue(id) {
document.getElementById('viewBack').classList.remove('open');
openForm('שיבוץ לגיליון', [
{ name: 'issue_id', label: 'גיליון', type: 'select', options: 'issues', required: true },
{ name: 'page_number', label: 'עמוד (אפשר גם דרך הפלטפלן)', type: 'number' },
], {}, async (rec) => {
await run(db.from('ads').update(rec).eq('id', id));
await run(db.rpc('route_ad', { p_ad_id: id, p_action: 'place', p_note: 'שובץ לגיליון' }));
toast('שובץ');
openPage('ads');
});
}

// onDone (אופציונלי): מה לעשות אחרי שמירה — לחזרה למסך שממנו נקראה העריכה
// (כרטיס לקוח / חיוב הגיליון) במקום קפיצה לדף המודעות. השינוי משתקף בכל
// המקומות כי כולם קוראים מחדש את המודעה מהמסד (price/discount/title/לקוח/גיליון).
async function adEdit(id, onDone) {
// אם המטמון המקומי ריק (הכרטיס נפתח שלא מדף המודעות) — נטען מהמסד,
// אחרת הטופס ייפתח ריק ושמירה תרוקן את המודעה
let a = _ads.find(x => x.id === id);
if (!a) a = (await run(db.from('ads').select('*').eq('id', id).limit(1)))[0];
if (!a) { toast('המודעה לא נמצאה', true); return; }
document.getElementById('viewBack').classList.remove('open');
openForm('עריכת מודעה', [
{ name: 'title', label: 'תיאור', required: true },
{ name: 'customer_id', label: 'לקוח', type: 'customer', onpick: _adCatRefresh },
{ name: 'price_item_id', label: 'גודל', type: 'select', options: 'priceList' },
{ type: 'html', html: '<div id="adCatBox">' + _adCatHtml(a.customer_id, a.price_item_id, (typeof ecCatOfAd === 'function') ? ecCatOfAd(a) : '') + '</div>' },
{ name: 'issue_id', label: 'גיליון', type: 'select', options: 'issues' },
{ name: 'requested_placement', label: 'מיקום מבוקש' },
{ name: 'price', label: 'מחיר (₪)', type: 'number' },
{ name: 'discount', label: 'הנחה (₪)', type: 'number' },
{ name: 'commission_pct', label: '% עמלה מיוחד', type: 'number' },
{ name: 'notes', label: 'הערות', type: 'textarea' },
], a, async (rec) => {
// העברת מודעה מחויבת ללקוח אחר — סימון "חשבונית הופקה/שולם" שייך ללקוח הקודם,
// ובלי בדיקה הוא נגרר בשקט ומסתיר את המודעה מחיוב הלקוח החדש
if (rec.customer_id && Number(rec.customer_id) !== Number(a.customer_id) && ['invoiced', 'paid'].includes(a.deal_stage)) {
  let docTxt = '';
  try {
    const { data: docs } = await db.from('documents').select('doc_number').eq('customer_id', a.customer_id)
      .neq('status', 'cancelled').contains('ad_links', { ads: [{ id: a.id }] });
    const nums = (docs || []).map(d => d.doc_number).filter(Boolean);
    if (nums.length) docTxt = '\nהמודעה כלולה במסמך ' + nums.join(', ') + ' של הלקוח הקודם — ייתכן שצריך לבטל/לזכות אותו.';
  } catch (e) { }
  const stHe = a.deal_stage === 'paid' ? 'שולם' : 'חשבונית הופקה';
  const reset = confirm('המודעה מסומנת "' + stHe + '" אצל ' + (nameOf('customers', a.customer_id) || 'הלקוח הקודם') + '.' + docTxt +
    '\n\nלהעביר ל' + (nameOf('customers', rec.customer_id) || 'הלקוח החדש') + ' כ"סוכם" (לא מחויבת)?\n\nאישור = כן (מומלץ) · ביטול = להשאיר "' + stHe + '"');
  if (reset) rec.deal_stage = 'agreed';
}
await run(db.from('ads').update(rec).eq('id', id));
if (typeof ecSaveCatFromField === 'function') await ecSaveCatFromField('adCat', id, rec.customer_id || a.customer_id, rec.price_item_id || a.price_item_id);
if (rec.customer_id && Number(rec.customer_id) !== Number(a.customer_id) && typeof addInteraction === 'function') {
  try { await addInteraction('customer', Number(rec.customer_id), '↪️ הועברה מודעה מ' + (nameOf('customers', a.customer_id) || 'לקוח אחר') + (rec.deal_stage === 'agreed' && ['invoiced', 'paid'].includes(a.deal_stage) ? ' (סימון החיוב אופס ל"סוכם")' : '')); } catch (e) { }
}
try { await refreshCache(); } catch (e) { }
toast('נשמר');
if (typeof onDone === 'function') { try { await onDone(); } catch (e) { openPage('ads'); } }
else { openPage('ads'); }
});
}

/* --- חיוב עיצוב (אופציונלי, ידני): כפתור בכל מודעה — "🎨 עיצוב ₪50 + מע"מ" ---
   לא אוטומטי — לא כל תיקון קל מחייב. לחיצה + אישור:
   1. ads.design_fee_net = התעריף (graphics_fee_net, נטו) בזמן הסימון;
   2. חיוב פתוח ללקוח באותו סכום (נטו, כמו חיובי המודעות), מסומן #design:<id>.
   החיוב בכוונה בלי ad_id: טריגר הפרסום (on_ad_published) מדלג על מודעה שכבר
   יש לה חיוב עם ad_id — חיוב העיצוב היה מונע את חיוב המודעה עצמה.
   הסרה: מבטלת את חיוב העיצוב אם עוד פתוח (pending); אם כבר הופקה חשבונית —
   מתריעה ולא נוגעת בחיוב (זיכוי ידני).
   בלי העמודה (מיגרציה 2026-10-05_profitability_payroll שטרם הורצה) — הכפתור לא מוצג. */
function adDesignFeeRate() { const v = Number((cache.settings || {}).graphics_fee_net); return (cache.settings || {}).graphics_fee_net != null && isFinite(v) && v >= 0 ? v : 50; }
function adDesignMark(id) { return '#design:' + id + ';'; }
function adDesignFeeBlock(a) {
  if (!a || !('design_fee_net' in a) || !['admin', 'sales'].includes(profile.role)) return '';
  const vat = Number((cache.settings || {}).vat_rate) > 0 ? Number(cache.settings.vat_rate) : 18;
  const on = Number(a.design_fee_net) > 0;
  const amt = on ? Number(a.design_fee_net) : adDesignFeeRate();
  return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0;font-size:.88rem">
${on ? `<span class="pill green">🎨 עיצוב — חויב ${money(amt)} + מע"מ ${vat}%</span>
<button class="btn btn-sm btn-ghost" onclick="adDesignFeeToggle(${a.id}, false)">ביטול חיוב העיצוב</button>`
    : `<button class="btn btn-sm btn-ghost" onclick="adDesignFeeToggle(${a.id}, true)">🎨 עיצוב ${money(amt)} + מע"מ</button>
<span class="muted" style="font-size:.76rem">ידני — רק אם המודעה עוצבה אצלנו (תיקון קל לא מחויב)</span>`}
</div>`;
}
async function adDesignFeeToggle(id, on) {
  const a = (_ads || []).find(x => x.id === id) || (await run(db.from('ads').select('*').eq('id', id).limit(1)))[0];
  if (!a) return;
  const cust = nameOf('customers', a.customer_id) || 'הלקוח';
  const existing = (await run(db.from('charges').select('id,status,amount').eq('customer_id', a.customer_id).ilike('description', '%' + adDesignMark(id) + '%'), 'בדיקת חיוב עיצוב'))
    .filter(c => c.status !== 'cancelled');
  if (on) {
    const val = adDesignFeeRate();
    if (!confirm(`לחייב את ${cust} על עיצוב המודעה?\n\n${money(val)} + מע"מ — ייווצר חיוב פתוח ללקוח.`)) return;
    await run(db.from('ads').update({ design_fee_net: val }).eq('id', id), 'סימון עיצוב');
    if (!existing.length) {
      await run(db.from('charges').insert({
        customer_id: a.customer_id, agent_id: a.agent_id || null, amount: val,
        description: 'עיצוב מודעה: ' + (a.title || '') + ' ' + adDesignMark(id),
        issued_date: today(), due_date: today(), status: 'pending',
        notes: 'חיוב עיצוב — סומן ידנית בכרטיס המודעה',
      }), 'יצירת חיוב עיצוב');
    }
    if (a) a.design_fee_net = val;
    await addInteraction('ad', id, `🎨 חיוב עיצוב ${money(val)} + מע"מ`);
    toast('✓ חויב עיצוב — ' + money(val) + ' + מע"מ');
  } else {
    const open = existing.filter(c => c.status === 'pending');
    const billed = existing.filter(c => c.status !== 'pending');
    if (!confirm(`לבטל את חיוב העיצוב של המודעה?` + (billed.length ? `\n\n⚠️ כבר הופקה חשבונית על חיוב העיצוב — החיוב לא יבוטל אוטומטית, צריך זיכוי ידני.` : ''))) return;
    await run(db.from('ads').update({ design_fee_net: null }).eq('id', id), 'ביטול סימון עיצוב');
    for (const c of open) await run(db.from('charges').update({ status: 'cancelled' }).eq('id', c.id), 'ביטול חיוב עיצוב');
    if (a) a.design_fee_net = null;
    await addInteraction('ad', id, '🎨 בוטל חיוב העיצוב' + (billed.length ? ' (החשבונית דורשת זיכוי ידני)' : ''));
    toast(billed.length ? 'הסימון בוטל — שים לב: נדרש זיכוי ידני לחשבונית' : 'חיוב העיצוב בוטל');
  }
  openAdCard(id);
}

/* --- קבצים: העלאה ל-Storage וצפייה בקישור חתום --- */
/* סוגי הקבצים שאפשר לבחור בהעלאה למודעה: תמונות, PDF ו-Word (כתבה מהלקוח) */
const AD_FILE_ACCEPT = 'image/*,application/pdf,.pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/* העלאת כמה קבצים למודעה — כל קובץ ל-Storage ושורה ב-ad_files. מחזיר מה הצליח ומה נכשל */
async function _adUploadFiles(adId, files, kind) {
  const ok = [], failed = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const path = `staff/${adId}/${Date.now()}_${i}_${safeKey(file.name)}`;
    const { error } = await db.storage.from('ad-files').upload(path, file);
    if (error) { failed.push(file.name); continue; }
    const { error: insErr } = await db.from('ad_files').insert({ ad_id: adId, storage_path: path, file_name: file.name, kind, uploaded_by: profile.id });
    if (insErr) { await db.storage.from('ad-files').remove([path]); failed.push(file.name); continue; }
    ok.push(file.name);
  }
  if (ok.length) await addInteraction('ad', adId, (ok.length > 1 ? 'הועלו קבצים: ' : 'הועלה קובץ: ') + ok.join(', '));
  if (ok.length && kind === 'design' && typeof gfxActivityMail === 'function')
    gfxActivityMail(ok.length > 1 ? 'הועלו קבצי עיצוב' : 'הועלה קובץ עיצוב', { adId, lines: ['קבצים: ' + ok.join(', ')] });
  return { ok, failed };
}

async function adFileUpload(adId) {
const input = document.getElementById('adFileInput');
const files = input && input.files ? [...input.files] : [];
if (!files.length) return;
const kind = profile.role === 'graphics' ? 'design' : 'source';
const r = await _adUploadFiles(adId, files, kind);
input.value = '';
if (r.failed.length) toast('ההעלאה נכשלה: ' + r.failed.join(', '), true);
if (r.ok.length) toast(r.ok.length > 1 ? `${r.ok.length} קבצים הועלו` : 'הקובץ הועלה');
openAdCard(adId);
}

/* מחיקת שורת קובץ, ומחיקת האובייקט ב-Storage רק אם אף שורה אחרת לא מצביעה עליו
   (מודעות מתעדכנות יכולות לחלוק את אותו קובץ עיצוב) */
async function _adFileDelete(f) {
const { data, error } = await db.from('ad_files').delete().eq('id', f.id).select('id');
if (error) throw error;
// RLS שחוסם מחיקה לא מחזיר שגיאה — רק אפס שורות
if (!data || !data.length) throw new Error('אין הרשאה למחוק את הקובץ (ייתכן שהמיגרציה 2026-10-14_ad_files_delete לא הורצה)');
const others = await run(db.from('ad_files').select('id').eq('storage_path', f.storage_path).limit(1));
if (!others.length) await db.storage.from('ad-files').remove([f.storage_path]);
}

async function adFileRemove(adId, fileId) {
const f = await run(db.from('ad_files').select('*').eq('id', fileId).single());
if (!f) return;
if (!confirm(`להסיר את הקובץ "${f.file_name || 'קובץ'}"?`)) return;
try { await _adFileDelete(f); }
catch (e) { toast('שגיאה בהסרה: ' + (e.message || e), true); return; }
await addInteraction('ad', adId, `הוסר קובץ: ${f.file_name || 'קובץ'}`);
if (f.kind === 'design' && typeof gfxActivityMail === 'function') gfxActivityMail('הוסר קובץ עיצוב', { adId, lines: ['הקובץ שהוסר: ' + (f.file_name || 'קובץ')] });
toast('הקובץ הוסר');
openAdCard(adId);
}

let _adReplaceFileId = null;
function adFileReplacePick(adId, fileId) {
_adReplaceFileId = fileId;
const input = document.getElementById('adFileReplaceInput');
input.value = '';
input.click();
}

/* החלפה: מעלה את הקובץ החדש באותו סוג (מקור/עיצוב), ורק אחרי שהצליח — מסיר את הישן */
async function adFileReplace(adId) {
const file = document.getElementById('adFileReplaceInput').files[0];
if (!file || !_adReplaceFileId) return;
const old = await run(db.from('ad_files').select('*').eq('id', _adReplaceFileId).single());
_adReplaceFileId = null;
if (!old) return;
const path = `staff/${adId}/${Date.now()}_${safeKey(file.name)}`;
const { error } = await db.storage.from('ad-files').upload(path, file);
if (error) { toast('שגיאה בהעלאה: ' + error.message, true); return; }
const { error: insErr } = await db.from('ad_files').insert({ ad_id: adId, storage_path: path, file_name: file.name, kind: old.kind, uploaded_by: profile.id });
if (insErr) { await db.storage.from('ad-files').remove([path]); toast('שגיאה בשמירת הקובץ: ' + insErr.message, true); return; }
try { await _adFileDelete(old); }
catch (e) { toast('הקובץ החדש נשמר, אבל הישן לא הוסר: ' + (e.message || e), true); }
await addInteraction('ad', adId, `הוחלף קובץ: ${old.file_name || 'קובץ'} ← ${file.name}`);
if (old.kind === 'design' && typeof gfxActivityMail === 'function') gfxActivityMail('הוחלף קובץ עיצוב', { adId, lines: ['הקובץ הקודם: ' + (old.file_name || 'קובץ'), 'הקובץ החדש: ' + file.name] });
toast('הקובץ הוחלף');
openAdCard(adId);
}

async function adFileOpen(path) {
const { data, error } = await db.storage.from('ad-files').createSignedUrl(path, 300);
if (error) { toast('שגיאה בפתיחה: ' + error.message, true); return; }
window.open(data.signedUrl, '_blank');
}

/* --- סימון "יש קובץ / אין קובץ" ברשימות --- */
// מפה ad_id → 'design' | 'source' (עיצוב גובר על מקור); מודעה בלי קובץ לא מופיעה במפה
async function adFileKindsFor(ids) {
const map = {};
for (let i = 0; i < ids.length; i += 200) {
const { data } = await db.from('ad_files').select('ad_id,kind').in('ad_id', ids.slice(i, i + 200)).in('kind', ['design', 'source']);
(data || []).forEach(f => { if (map[f.ad_id] !== 'design') map[f.ad_id] = f.kind; });
}
return map;
}

function adFileBadge(kind, short) {
if (kind === 'design') return '<span title="יש קובץ עיצוב">🎨</span>';
if (kind === 'source') return '<span title="יש קובץ מהלקוח">📎</span>';
return `<span title="אין קובץ" style="color:var(--danger);font-weight:700">⚠${short ? '' : ' אין קובץ'}</span>`;
}

/* --- העתקת קובץ מפרסום קודם של אותו לקוח ---
   ההעתקה יוצרת שורת ad_files חדשה שמצביעה על אותו אובייקט ב-Storage (בלי
   שכפול הקובץ). הסרה מאחת המודעות לא מוחקת את הקובץ כל עוד מודעה אחרת משתמשת בו. */

// כל הקבצים של מודעות קודמות של הלקוחות, מהפרסום האחרון לראשון: [{ad, issue, file}]
async function _adPrevFiles(customerIds, excludeAdIds) {
const ads = [];
for (let i = 0; i < customerIds.length; i += 100) {
const { data } = await db.from('ads').select('id,customer_id,issue_id,title,created_at')
.in('customer_id', customerIds.slice(i, i + 100)).not('status', 'in', '("cancelled","rejected")')
.order('created_at', { ascending: false }).limit(1000);
ads.push(...(data || []).filter(a => !excludeAdIds.includes(a.id)));
}
if (!ads.length) return [];
const files = [];
const adIds = ads.map(a => a.id);
for (let i = 0; i < adIds.length; i += 200) {
const { data } = await db.from('ad_files').select('ad_id,storage_path,file_name,kind,created_at')
.in('ad_id', adIds.slice(i, i + 200)).in('kind', ['design', 'source']).order('created_at', { ascending: false });
files.push(...(data || []));
}
const issueIds = [...new Set(ads.map(a => a.issue_id).filter(Boolean))];
const issues = {};
(cache.issues || []).forEach(i => { issues[i.id] = i; });
const missing = issueIds.filter(id => !issues[id]);
for (let i = 0; i < missing.length; i += 200) {
const { data } = await db.from('issues').select('id,issue_number,publish_date').in('id', missing.slice(i, i + 200));
(data || []).forEach(x => { issues[x.id] = x; });
}
const out = [];
ads.forEach(a => {
const mine = files.filter(f => f.ad_id === a.id);
const f = mine.find(x => x.kind === 'design') || mine[0]; // הקבצים כבר ממוינים מהחדש לישן
if (f) out.push({ ad: a, issue: issues[a.issue_id] || null, file: f });
});
const when = c => String((c.issue && c.issue.publish_date) || c.ad.created_at || '');
return out.sort((x, y) => when(y).localeCompare(when(x)));
}

function _adPrevLabel(c) {
const iss = c.issue ? `גיליון ${c.issue.issue_number}${c.issue.publish_date ? ' (' + heDate(c.issue.publish_date) + ')' : ''}` : 'ללא גיליון';
return `${iss} · ${c.ad.title || 'מודעה'} · ${c.file.kind === 'design' ? '🎨' : '📎'} ${c.file.file_name || 'קובץ'}`;
}

async function _adCopyFile(adId, c) {
await run(db.from('ad_files').insert({ ad_id: adId, storage_path: c.file.storage_path, file_name: c.file.file_name, kind: c.file.kind, uploaded_by: profile.id }));
await addInteraction('ad', adId, `הועתק קובץ מ${c.issue ? 'גיליון ' + c.issue.issue_number : 'מודעה קודמת'}: ${c.file.file_name || 'קובץ'}`);
}

let _adCopyState = null;
// onDone — מה לעשות אחרי העתקה/ביטול (ברירת מחדל: חזרה לכרטיס המודעה)
async function adFileCopyOpen(adId, onDone) {
const a = await run(db.from('ads').select('id,customer_id,title,status').eq('id', adId).single());
if (!a) return;
const [list, cur] = await Promise.all([
a.customer_id ? _adPrevFiles([a.customer_id], [adId]) : [],
run(db.from('ad_files').select('*').eq('ad_id', adId).in('kind', ['design', 'source']).order('created_at', { ascending: false })),
]);
_adCopyState = { adId, list, cur: cur || [], status: a.status, onDone: onDone || (() => openAdCard(adId)) };
const has = _adCopyState.cur.length > 0;
const close = `<button class="btn btn-sm btn-ghost" style="margin-right:auto" onclick="adFileCopyClose()">ביטול</button>`;
const upload = `<input type="file" id="adCopyUpload" class="hidden" onchange="adFileCopyUpload()">
<button class="btn btn-sm${list.length ? ' btn-ghost' : ''}" onclick="document.getElementById('adCopyUpload').click()">⬆ ${has ? 'החלפה בקובץ חדש' : 'העלאת קובץ חדש'}</button>`;
const who = a.customer_id ? esc(nameOf('customers', a.customer_id)) : 'למודעה';
// קיים קובץ — מציגים אותו, וכברירת מחדל הקובץ החדש מחליף אותו
const curHtml = has ? `<div class="field"><label>הקובץ הנוכחי</label>
${_adCopyState.cur.map(f => `<div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0">
<span>${f.kind === 'source' ? '📎 מקור מהלקוח' : '🎨 עיצוב'} — ${esc(f.file_name) || 'קובץ'}</span>
<button class="btn btn-sm btn-ghost" onclick="adFileOpen('${esc(f.storage_path)}')">צפייה</button></div>`).join('')}
<label style="display:flex;gap:6px;align-items:center;font-weight:normal;margin-top:4px">
<input type="checkbox" id="adCopyReplace" checked> להסיר את הקובץ הנוכחי אחרי ההוספה (החלפה)</label></div>` : '';
const title = has ? '🔄 החלפת קובץ המודעה' : '📎 הוספת קובץ למודעה';
// מודעה מאושרת/משובצת (למשל חוזה): אפשר לשלוח אותה לגרפיקה יחד עם הקובץ החדש
const gfxHtml = (['approved', 'placed'].includes(a.status) && ['admin', 'sales'].includes(profile.role)) ? `<div class="field" style="border:1px dashed var(--line,#d1d5db);border-radius:10px;padding:8px 10px">
<label style="display:flex;gap:8px;align-items:center;justify-content:flex-start;font-weight:600;cursor:pointer">
<input type="checkbox" id="adCopyToGfx" style="width:18px;height:18px;flex:0 0 auto;margin:0" onchange="document.getElementById('adCopyGfxBox').style.display=this.checked?'':'none'"> 🎨 לשלוח לגרפיקה לעיצוב / תיקונים</label>
<div id="adCopyGfxBox" style="display:none;margin-top:6px">
<input id="adCopyGfxNote" style="width:100%" placeholder="מה לעצב / לתקן? (למשל: לעצב מחדש, לעדכן מחיר)">
<p class="muted" style="font-size:.78rem;margin:4px 0 6px">אפשר להעתיק/להעלות קובץ (ייצא לגרפיקה יחד איתו), או לשלוח בלי קובץ חדש:</p>
<button class="btn btn-sm" onclick="adFileCopyGfxOnly()">🎨 שלח לגרפיקה בלי קובץ חדש</button></div></div>` : '';
document.getElementById('viewModal').innerHTML = list.length ? `
<h3>${title}</h3>
<p class="muted" style="font-size:.85rem">${who} — ${list.length} פרסומים קודמים עם קובץ. אפשר להעתיק מאחד מהם או להעלות קובץ חדש.</p>
${curHtml}
${gfxHtml}
<div class="field"><label>מאיזה גיליון?</label>
<select id="adCopyPick" style="width:100%">
${list.map((c, i) => `<option value="${i}">${i === 0 ? '⭐ הפרסום האחרון — ' : ''}${esc(_adPrevLabel(c))}</option>`).join('')}
</select></div>
<div class="m-actions" style="flex-wrap:wrap">
<button class="btn btn-sm" onclick="adFileCopyGo(0)">⭐ מהפרסום האחרון</button>
<button class="btn btn-sm btn-ghost" onclick="adFileCopyGo(Number(document.getElementById('adCopyPick').value))">העתקה מהגיליון שנבחר</button>
<button class="btn btn-sm btn-ghost" onclick="adFileOpen(_adCopyState.list[Number(document.getElementById('adCopyPick').value)].file.storage_path)">צפייה</button>
${upload}
${close}
</div>` : `
<h3>${title}</h3>
<p>${a.customer_id ? `ללקוח ${who} אין מודעות קודמות עם קובץ.` : 'למודעה אין לקוח, ולכן אין פרסומים קודמים להעתקה.'} אפשר להעלות קובץ חדש.</p>
${curHtml}
${gfxHtml}
<div class="m-actions">${upload}${close}</div>`;
document.getElementById('viewBack').classList.add('open');
}

/* אחרי הוספה: אם סומן "להסיר את הקובץ הנוכחי" — מסירים את הקבצים הקודמים. מחזיר הודעת אזהרה או '' */
async function _adCopyDropOld(s) {
const box = document.getElementById('adCopyReplace');
if (!s.cur.length || !box || !box.checked) return '';
let failed = 0;
for (const f of s.cur) { try { await _adFileDelete(f); } catch (e) { failed++; } }
if (failed < s.cur.length) await addInteraction('ad', s.adId, `הוחלף קובץ: ${s.cur.map(f => f.file_name || 'קובץ').join(', ')}`);
return failed ? ' — הקובץ הקודם לא הוסר (אין הרשאה), הקובץ החדש ישמש לדפוס' : '';
}

/* העלאת קובץ חדש מתוך החלון — כמו "⬆ העלאת קובץ" בכרטיס; בהחלפה נשמר הסוג של הקובץ הקודם */
async function adFileCopyUpload() {
const s = _adCopyState;
const file = document.getElementById('adCopyUpload').files[0];
if (!s || !file) return;
const path = `staff/${s.adId}/${Date.now()}_${safeKey(file.name)}`;
const { error } = await db.storage.from('ad-files').upload(path, file);
if (error) { toast('שגיאה בהעלאה: ' + error.message, true); return; }
const replacing = s.cur.length && document.getElementById('adCopyReplace')?.checked;
const kind = replacing ? s.cur[0].kind : (profile.role === 'graphics' ? 'design' : 'source');
await run(db.from('ad_files').insert({ ad_id: s.adId, storage_path: path, file_name: file.name, kind, uploaded_by: profile.id }));
await addInteraction('ad', s.adId, `הועלה קובץ: ${file.name}`);
const warn = await _adCopyDropOld(s);
if (kind === 'design' && typeof gfxActivityMail === 'function') gfxActivityMail(replacing ? 'הוחלף קובץ עיצוב' : 'הועלה קובץ עיצוב', { adId: s.adId, lines: ['שם הקובץ: ' + file.name] });
toast((replacing ? 'הקובץ הוחלף' : 'הקובץ הועלה') + warn, !!warn);
await _adCopyMaybeGfx(s);
_adCopyState = null;
document.getElementById('viewBack').classList.remove('open');
const left = replacing && !warn ? [] : s.cur;
s.onDone(true, left.some(f => f.kind === 'design') ? 'design' : kind);
}

/* סומן "לשלוח לגרפיקה" בחלון הקובץ — אחרי שהקובץ נשמר */
async function _adCopyMaybeGfx(s) {
const box = document.getElementById('adCopyToGfx');
if (!box || !box.checked) return;
const n = (document.getElementById('adCopyGfxNote') || {}).value;
await adSendToGraphics(s.adId, String(n || '').trim() || 'עיצוב / תיקון לפי הקובץ החדש');
}

/* שליחה לגרפיקה מחלון הקובץ בלי להוסיף/להחליף קובץ */
async function adFileCopyGfxOnly() {
const s = _adCopyState; if (!s) return;
const n = String((document.getElementById('adCopyGfxNote') || {}).value || '').trim();
if (!n) { toast('כתוב מה לעצב / לתקן', true); document.getElementById('adCopyGfxNote')?.focus(); return; }
if (!(await adSendToGraphics(s.adId, n))) return;
_adCopyState = null;
document.getElementById('viewBack').classList.remove('open');
s.onDone(false);
}

function adFileCopyClose() {
const s = _adCopyState; _adCopyState = null;
document.getElementById('viewBack').classList.remove('open');
if (s) s.onDone(false);
}

async function adFileCopyGo(i) {
const s = _adCopyState;
if (!s || !s.list[i]) return;
const replacing = s.cur.length && document.getElementById('adCopyReplace')?.checked;
await _adCopyFile(s.adId, s.list[i]);
const warn = await _adCopyDropOld(s);
toast((replacing ? 'הקובץ הוחלף' : 'הקובץ הועתק') + warn, !!warn);
await _adCopyMaybeGfx(s);
_adCopyState = null;
document.getElementById('viewBack').classList.remove('open');
// אם לא הוחלף ונשאר עיצוב — הסימון נשאר עיצוב
const left = replacing && !warn ? [] : s.cur;
s.onDone(true, left.some(f => f.kind === 'design') ? 'design' : s.list[i].file.kind);
}

// העתקה מרוכזת: לכל מודעה בלי קובץ — הקובץ מהפרסום האחרון של אותו לקוח. מחזיר כמה הועתקו
async function adFileCopyLatestBulk(ads) {
const todo = ads.filter(a => a.customer_id && !a.is_system);
if (!todo.length) { toast('אין מודעות לקוח בלי קובץ'); return 0; }
const prev = await _adPrevFiles([...new Set(todo.map(a => a.customer_id))], todo.map(a => a.id));
const plan = todo.map(a => ({ a, c: prev.find(p => p.ad.customer_id === a.customer_id && p.ad.issue_id !== a.issue_id) })).filter(x => x.c);
if (!plan.length) { toast('לא נמצאו קבצים בפרסומים קודמים של הלקוחות האלה', true); return 0; }
const miss = todo.length - plan.length;
if (!confirm(`נמצא קובץ מהפרסום האחרון ל-${plan.length} מתוך ${todo.length} מודעות בלי קובץ.${miss ? `\n(ל-${miss} לא נמצא קובץ קודם.)` : ''}\n\nלהעתיק?`)) return 0;
let n = 0;
for (const x of plan) { try { await _adCopyFile(x.a.id, x.c); n++; } catch (e) { } }
toast(`הועתקו ${n} קבצים`);
return n;
}

/* ==================== 2. תור הגרפיקה ==================== */

Pages.graphics = {
render: async (el) => { await gfxQueueRender(el); }
};

async function gfxDone(id) {
if (!confirm('לסמן שהעיצוב מוכן? המודעה תחזור למנהל להמשך טיפול.\n(ודא שהעלית את הקובץ המעוצב בכרטיס המודעה)')) return;
await run(db.rpc('route_ad', { p_ad_id: id, p_action: 'graphics_done', p_note: 'העיצוב הושלם' }));
toast('נשלח חזרה לניתוב');
openPage('graphics');
}

/* ==================== 3. מסך הוועדה ==================== */

Pages.committee = {
render: async (el) => {
// הוועדה רואה רק מודעות בסטטוס committee — RLS אוכף זאת גם בשרת
const queue = await loadAds(['committee']);
_ads = queue;
el.innerHTML = `
<div class="page-head"><h2>מודעות לאישור הוועדה <span class="muted">(${queue.length})</span></h2></div>
${queue.length ? '' : '<div class="card"><div class="empty">אין מודעות הממתינות לאישור 👍</div></div>'}
<div id="committeeCards"></div>`;
const wrap = document.getElementById('committeeCards');
for (const a of queue) {
const files = await run(db.from('ad_files').select('*').eq('ad_id', a.id).order('created_at', { ascending: false }).limit(3));
const div = document.createElement('div');
div.className = 'card card-pad';
div.style.marginBottom = '14px';
div.innerHTML = `
<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">
<b>${esc(a.title)}</b><span class="muted">${esc(nameOf('customers', a.customer_id))}</span>
</div>
${a.content_text ? `<div style="background:var(--bg);border-radius:8px;padding:10px;margin-top:8px;font-size:.88rem;white-space:pre-wrap">${esc(a.content_text)}</div>` : ''}
<div style="margin-top:8px">
${files.map(f => `<button class="btn btn-sm btn-ghost" onclick="adFileOpen('${esc(f.storage_path)}')">📎 ${esc(f.file_name) || 'קובץ'}</button>`).join(' ')}
</div>
<div class="m-actions">
<button class="btn btn-sm" style="background:var(--ok)" onclick="committeeDecide(${a.id}, true)">✓ אישור</button>
<button class="btn btn-sm btn-danger-ghost" onclick="committeeDecide(${a.id}, false)">✗ דחייה</button>
</div>`;
wrap.appendChild(div);
}
}
};

async function committeeDecide(id, approve) {
// אישור — בלי חלון (חיים: סיבה מעניינת רק בפסילה); דחייה — סיבה חובה
let note = '';
if (!approve) {
  const _r = prompt('סיבת הדחייה (חובה):');
  if (_r === null) return; // ביטול הפרומפט — לא דוחים בטעות
  note = _r.trim();
  if (!note) { toast('בדחייה חובה לכתוב סיבה', true); return; }
}
await run(db.rpc('route_ad', { p_ad_id: id, p_action: approve ? 'committee_approve' : 'committee_reject', p_note: note }));
toast(approve ? 'אושר' : 'נדחה');
openPage('committee');
}


/* ============================================================
   מודעה לפי לקוח (פיצ'ר #12) — מסלול שמתחיל מבחירת לקוח
   ------------------------------------------------------------
   חלון קטן עם בורר הלקוחות המשותף (כולל "הוסף לקוח חדש"), הצגת
   הקשר מהיר (יתרה פתוחה + פרסומים אחרונים), והמשך לטופס המודעה
   המלא כשהלקוח כבר משויך.
   ============================================================ */

function adAddByCustomer() {
  document.getElementById('abcOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'abcOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(17,20,40,.5);display:flex;align-items:flex-start;justify-content:center;z-index:99996;padding:60px 16px;direction:rtl';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:16px;padding:20px;max-width:460px;width:96%">
    <h3 style="margin:0 0 4px">➕ מודעה לפי לקוח</h3>
    <p class="muted" style="font-size:.83rem;margin:0 0 10px">הקלד שם או טלפון — אפשר גם להוסיף לקוח חדש מכאן.</p>
    ${custPickerHtml({ base: 'abcCust', onpick: adAddByCustomerPicked })}
    <div id="abcInfo" style="margin-top:10px"></div>
    <div style="display:flex;gap:8px;margin-top:14px">
      <button id="abcGo" class="btn" disabled onclick="adAddByCustomerGo()">המשך לטופס המודעה ←</button>
      <button class="btn btn-ghost" onclick="document.getElementById('abcOv').remove()">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
  setTimeout(() => document.getElementById('abcCust__q')?.focus(), 60);
}

async function adAddByCustomerPicked(customerId) {
  const go = document.getElementById('abcGo'); if (go) go.disabled = !customerId;
  const box = document.getElementById('abcInfo'); if (!box || !customerId) return;
  box.innerHTML = '<span class="muted" style="font-size:.8rem">טוען פרטים...</span>';
  try {
    const c = (cache.customers || []).find(x => x.id === Number(customerId)) || {};
    let balTxt = '';
    if (typeof customerOpenBalance === 'function') {
      const bal = await customerOpenBalance(Number(customerId));
      balTxt = bal.total > 0 ? `<span style="color:var(--danger)">יתרה פתוחה: <b>${money(bal.total)}</b></span>` : '<span style="color:var(--ok)">אין חוב פתוח ✓</span>';
    }
    const { data: recent } = await db.from('ads').select('id,title,issue_id,status')
      .eq('customer_id', Number(customerId)).order('created_at', { ascending: false }).limit(3);
    let pkgTxt = '';
    if (typeof packagesWithRemaining === 'function') {
      const pkgs = await packagesWithRemaining(Number(customerId));
      if (pkgs.length) pkgTxt = `<div style="margin-top:6px;color:#0369a1">📦 ${pkgs.map(p => `${esc(nameOf('priceList', p.ct.price_item_id) || 'חבילה')}: נותרו <b>${p.left}</b> מתוך ${p.total}`).join(' · ')}</div>`;
    }
    box.innerHTML = `<div style="border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:10px;font-size:.85rem;background:#fbfdff">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
        <span>סוכן: <b>${esc(nameOf('agents', c.agent_id) || '—')}</b></span>${balTxt}
      </div>
      ${pkgTxt}
      ${(recent || []).length ? `<div class="muted" style="margin-top:6px">פרסומים אחרונים: ${(recent || []).map(a => esc(a.title || 'מודעה')).join(' · ')}</div>` : '<div class="muted" style="margin-top:6px">אין פרסומים קודמים</div>'}
    </div>`;
  } catch (e) { box.innerHTML = ''; }
}

function adAddByCustomerGo() {
  const cid = Number(document.getElementById('abcCust')?.value);
  if (!cid) { toast('בחר לקוח קודם', true); return; }
  document.getElementById('abcOv')?.remove();
  adAdd({ customer_id: cid });
}


/* ============================================================
   אוטומציית זרימת המודעות (01.09.2026)
   ------------------------------------------------------------
   - שחרור עצירת חוב: מנקה debt_hold וקורא ל-ads_auto_route_one
     כדי שהמודעה תמשיך במסלול (קובץ→שיבוץ, טקסט→גרפיקה).
   - כרטיס הגדרות: מתגי הניתוב האוטומטי ודיוור הוועדה.
   ============================================================ */

async function adDebtRelease(id) {
  await run(db.from('ads').update({ debt_hold: false, debt_ok: true }).eq('id', id));
  await addInteraction('ad', id, 'עצירת החוב שוחררה — המודעה ממשיכה במסלול');
  let routed = '';
  try { routed = (await db.rpc('ads_auto_route_one', { p_ad_id: id })).data || ''; } catch (e) { }
  toast(routed === 'approved' ? 'שוחררה — מוכנה לשיבוץ' :
        routed === 'in_graphics' ? 'שוחררה — נשלחה לגרפיקה' : 'עצירת החוב שוחררה');
  document.getElementById('viewBack').classList.remove('open');
  openPage('ads');
}

/* --- כרטיס ההגדרות (מוצג בעמוד ההגדרות של המנהל) --- */
function adsAutoCard() {
  const s = cache.settings;
  return `<div class="card card-pad">
<b>🤖 אוטומציית מודעות</b>
<p class="muted" style="font-size:.82rem">מודעה עם קובץ מעוצב עוברת ישר לשיבוץ; מודעת טקסט — ישר לגרפיקה. לקוח עם חוב פתוח נעצר לאישורך. הוועדה מקבלת מייל מרוכז בזמנים קבועים במקום להיות תחנה בזרימה.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" id="setAdsAuto" ${String(s.ads_auto_route_enabled || '0') === '1' ? 'checked' : ''} onchange="adsAutoToggle(this.checked)" style="width:18px;height:18px">
ניתוב אוטומטי פעיל
</label>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" id="setCommDigest" ${String(s.committee_digest_enabled || '0') === '1' ? 'checked' : ''} onchange="committeeDigestToggle(this.checked)" style="width:18px;height:18px">
דיוור מרוכז לוועדה (מבטל את תחנת הוועדה בזרימה)
</label>
<div class="grid2" style="margin-top:10px">
<div class="field"><label>מיילים של הוועדה (מופרד בפסיקים)</label>
<input id="setCommEmails" value="${esc(s.committee_emails || '')}" dir="ltr" placeholder="a@b.com, c@d.com"></div>
<div class="field"><label>זמני הדיוור (יום ושעה, מופרד בפסיקים)</label>
<input id="setCommTimes" value="${esc(s.committee_digest_times || 'רביעי 20:00, חמישי 13:00, חמישי 19:00')}"></div>
</div>
<div class="m-actions" style="margin-top:8px">
<button class="btn btn-sm" onclick="committeeDigestSave()">שמירה</button>
<button class="btn btn-sm btn-ghost" onclick="committeeDigestTest(this)">📧 שליחת דיוור עכשיו (בדיקה)</button>
</div>
<p class="muted" style="font-size:.78rem;margin-top:6px">דורש הרצת המיגרציה ותזמון הפונקציה committee-digest פעם בשעה (Supabase → Cron). המייל נשלח מכתובת העיתון — תשובות הוועדה מגיעות לתיבה שלה.</p>
</div>`;
}

async function adsAutoToggle(on) {
  await run(db.from('settings').upsert({ key: 'ads_auto_route_enabled', value: on ? '1' : '0' }));
  cache.settings.ads_auto_route_enabled = on ? '1' : '0';
  toast(on ? 'ניתוב אוטומטי הופעל' : 'ניתוב אוטומטי כובה');
}

async function committeeDigestToggle(on) {
  await run(db.from('settings').upsert({ key: 'committee_digest_enabled', value: on ? '1' : '0' }));
  cache.settings.committee_digest_enabled = on ? '1' : '0';
  toast(on ? 'דיוור הוועדה הופעל' : 'דיוור הוועדה כובה');
}

async function committeeDigestSave() {
  const updates = [
    { key: 'committee_emails', value: (document.getElementById('setCommEmails')?.value || '').trim() },
    { key: 'committee_digest_times', value: (document.getElementById('setCommTimes')?.value || '').trim() },
  ];
  for (const u of updates) { await run(db.from('settings').upsert(u)); cache.settings[u.key] = u.value; }
  toast('נשמר');
}

async function committeeDigestTest(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  try {
    const { data, error } = await db.functions.invoke('committee-digest', { body: { force: true } });
    if (error) throw error;
    if (data?.ok) toast(`נשלח ✓ (${data.ads} מודעות ל-${data.sent} נמענים)`);
    else toast('לא נשלח: ' + (data?.error || data?.skipped || 'שגיאה'), true);
  } catch (e) { toast('שגיאה בשליחה: ' + (e.message || e), true); }
  if (btn) { btn.disabled = false; btn.textContent = '📧 שליחת דיוור עכשיו (בדיקה)'; }
}
