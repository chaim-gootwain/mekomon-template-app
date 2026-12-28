/* ============================================================
issues.js — גיליונות, פלטפלן, צ'קליסט סגירה וארכיון
------------------------------------------------------------
- רשימת גיליונות + כפתור יצירת גיליונות קדימה
- פלטפלן: מפת עמודים, גרירת מודעות/כתבות לעמוד
- בדיקות לפני סגירה + צ'קליסט
- ארכיון: העלאת PDF של גיליון שיצא
============================================================ */

'use strict';

let _issues = [];
let _fpIssue = null; // הגיליון הפתוח בפלטפלן
let _fpAds = [], _fpArticles = [];
let _fpFileKinds = {}; // ad_id → 'design' | 'source' — מודעה בלי קובץ לא במפה
let _fpWarnings = [], _fpChecklistIncomplete = 0;
let _fpChecklist = [], _fpSelChip = null;
const _AD_FULL_PRICE = 500; // בסיס לאומדן שווי שטח (מחיר עמוד שלם)

/* חלק-השטח שמודעה תופסת בעמוד: לפי המחירון (area_fraction) או לפי שם הגודל */
function _plFraction(pl) {
if (pl && pl.area_fraction != null && !isNaN(pl.area_fraction)) return Number(pl.area_fraction);
const n = (pl && pl.name) || '';
if (/שמינית/.test(n)) return 0.125;
if (/רבע\s+עמוד/.test(n)) return 0.25;
if (/חצי\s+עמוד/.test(n)) return 0.5;
return 1;
}
function _adFraction(a) {
// מפת הגדלים של השיבוץ האוטומטי (אם הוגדר לפריט) גוברת — כך מד המילוי תואם למנוע
if (a && a.price_item_id && typeof alMappedFraction === 'function') { const mf = alMappedFraction(a.price_item_id); if (mf != null) return mf; }
if (!a || !a.price_item_id) return 0.25;
return _plFraction((cache.priceList || []).find(p => p.id === a.price_item_id));
}
function _pageFill(p) { return _fpAds.filter(a => a.page_number === p).reduce((s, a) => s + _adFraction(a), 0); }

/* תווית מודעה לתצוגה: תמיד מזהה את הלקוח (לפי customer_id); שם המודעה = תוספת אופציונלית */
function _adLabel(a) {
if (a && a.is_system) return '🏛 ' + (((a.title || '').trim()) || 'תוכן מערכת');
const cn = (typeof nameOf === 'function') ? (nameOf('customers', a.customer_id) || '') : '';
const t = (a.title || '').trim();
if (cn && t && t !== cn) return cn + ' · ' + t;
return cn || t || 'מודעה';
}

/* באנר מוכנוּת + ספירה לדדליין המודעות */
/* קטגוריה נפתחת בסרגל הפלטפלן — בסגנון כרטיס הלקוח; לא מוצגת אם אין בה פעולות */
function _fpToolbarMenu(id, label, btns, badge) {
const html = btns.filter(Boolean).join('');
return html ? `<div class="cc-mwrap">
<button class="fp-cat" onclick="ccMenu(event,'${id}')">${label}${badge ? ` <span class="fp-badge">${badge}</span>` : ''}<span class="fp-caret">▾</span></button>
<div id="${id}" class="cc-menu hidden">${html}</div>
</div>` : '';
}

function _fpDeadlineBanner() {
const dl = _fpIssue.ads_deadline; if (!dl) return '';
const ms = new Date(dl).getTime() - Date.now();
const past = ms < 0;
const abs = Math.abs(ms), hrs = Math.round(abs / 36e5);
const when = hrs < 48 ? hrs + ' שעות' : Math.round(hrs / 24) + ' ימים';
const head = past ? ('❗ עבר דדליין המודעות (לפני ' + when + ')') : ('⏳ דדליין מודעות בעוד ' + when);
const blk = [];
if (_fpWarnings.length) blk.push(_fpWarnings.length + ' אזהרות פתוחות');
if (_fpChecklistIncomplete) blk.push(_fpChecklistIncomplete + " פריטי צ'קליסט חסרים");
const ok = !past && !blk.length;
const bg = ok ? '#f0fdf4' : past ? '#fef2f2' : '#fffbeb';
const bd = ok ? '#bbf7d0' : past ? '#fecaca' : '#fde68a';
const col = ok ? '#15803d' : past ? '#991b1b' : '#92400e';
return '<div style="margin-bottom:14px;padding:10px 14px;border-radius:10px;background:' + bg + ';border:1px solid ' + bd + ';color:' + col + ';font-size:.9rem"><b>' + head + '</b>' + (blk.length ? ' — ' + blk.join(' · ') : (ok ? " · הכל מוכן לסגירה ✓" : '')) + '</div>';
}

/* שיבוץ אוטומטי לפי מיקומי הגיליון הקודם (אותו לקוח + אותו גודל) */
async function fpPlaceLikePrev() {
if (!['admin', 'editor'].includes(profile.role)) return;
if (_alBusyGuard()) return;
const prev = (cache.issues || []).filter(i => i.issue_number < _fpIssue.issue_number).sort((a, b) => b.issue_number - a.issue_number)[0];
if (!prev) { toast('אין גיליון קודם במטמון', true); return; }
const prevAds = await run(db.from('ads').select('customer_id,price_item_id,page_number').eq('issue_id', prev.id).not('page_number', 'is', null));
if (!prevAds.length) { toast('בגיליון ' + prev.issue_number + ' אין מודעות משובצות', true); return; }
const key = a => a.customer_id + '|' + a.price_item_id;
const prevMap = {}; prevAds.forEach(a => { if (prevMap[key(a)] == null) prevMap[key(a)] = a.page_number; });
const targets = _fpAds.filter(a => !a.page_number && ['approved', 'placed'].includes(a.status) && prevMap[key(a)] != null && prevMap[key(a)] <= _fpIssue.pages_count);
if (!targets.length) { toast('לא נמצאו מודעות עם התאמה לגיליון הקודם', true); return; }
if (!confirm('לשבץ ' + targets.length + ' מודעות לאותם עמודים כמו בגיליון ' + prev.issue_number + '?')) return;
for (const a of targets) { a.page_number = prevMap[key(a)]; a.status = 'placed'; }
_fpPaint();
for (const a of targets) await run(db.from('ads').update({ page_number: a.page_number, status: 'placed' }).eq('id', a.id));
toast('✓ שובצו ' + targets.length + ' מודעות כמו בגיליון ' + prev.issue_number);
}

Pages.issues = {
render: async (el) => {
_issues = await run(db.from('issues').select('*').order('issue_number', { ascending: false }));
const _t = today();
// סגירה אוטומטית: גיליון פתוח שעבר 23:59 של תאריך דדליין המודעות → נסגר
const _nowMs = Date.now();
const _toClose = _issues.filter(i => {
if (!i.ads_deadline || ['closed', 'published'].includes(i.status)) return false;
const d = new Date(i.ads_deadline); if (isNaN(d)) return false;
const closeAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59).getTime();
return _nowMs > closeAt;
});
if (_toClose.length) { try { await run(db.from('issues').update({ status: 'closed' }).in('id', _toClose.map(i => i.id))); _toClose.forEach(i => i.status = 'closed'); } catch (e) { } }
const _pub = _issues.filter(i => (i.publish_date || '') < _t && i.status === 'closed');
if (_pub.length) { try { await run(db.from('issues').update({ status: 'published' }).in('id', _pub.map(i => i.id))); _pub.forEach(i => i.status = 'published'); } catch (e) { } }
const _canFin = ['admin', 'sales'].includes(profile.role);
let _revByIssue = {}, _costByIssue = {};
if (_canFin) {
try {
const [_adsF, _expF] = await Promise.all([
runAll((f, t) => db.from('ads').select('issue_id,price,discount,status').order('id').range(f, t)),
runAll((f, t) => db.from('expenses').select('notes').ilike('notes', '%#issue:%').order('id').range(f, t)),
]);
(_adsF || []).forEach(a => {
if (!a.issue_id || ['cancelled', 'rejected'].includes(a.status)) return;
_revByIssue[a.issue_id] = (_revByIssue[a.issue_id] || 0) + Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0));
});
(_expF || []).forEach(e => {
const mi = String(e.notes || '').match(/#issue:(\d+);/); const mn = String(e.notes || '').match(/#net:([0-9.]+)/);
if (mi) _costByIssue[mi[1]] = (_costByIssue[mi[1]] || 0) + (mn ? Number(mn[1]) : 0);
});
} catch (e) {}
}
const canEdit = ['admin', 'editor'].includes(profile.role);
el.innerHTML = `
<div class="page-head">
<h2>גיליונות</h2>
<div class="actions">
${canEdit ? `<button class="btn btn-ghost" onclick="issuesGenerate()">⚡ יצירת גיליונות קדימה</button>` : ''}
${canEdit ? `<button class="btn btn-ghost" onclick="recAdsManage()">🔁 מודעות קבועות</button>` : ''}
${['admin', 'sales'].includes(profile.role) ? `<button class="btn btn-ghost" onclick="contractAdsGenerate()">📄 יצירת מודעות מחוזים</button>` : ''}
${['admin', 'sales'].includes(profile.role) ? `<button class="btn btn-ghost" onclick="icoApplyAll()">💸 עלויות לכל הגיליונות</button>` : ''}
${['admin', 'sales'].includes(profile.role) ? `<button class="btn btn-ghost" onclick="pdfImportOpen(294)">📥 ייבוא 294 מ-PDF</button>` : ''}
</div>
</div>
${typeof hebHolidayBanner === 'function' ? hebHolidayBanner(_issues) : ''}
${typeof issueRemindersBanner === 'function' ? issueRemindersBanner() : ''}
<div id="recAdsBanner"></div>
<div class="card" id="issuesTable"></div>
<div id="issuesTrends"></div>`;
renderTable(document.getElementById('issuesTable'), _issues, [
{ h: 'גיליון', f: r => `<b>גיליון ${r.issue_number}</b>${typeof issueTypeBadge === 'function' ? issueTypeBadge(r.issue_type) : ''}` },
{ h: 'חלוקה (מוצ"ש)', f: r => (typeof hebIssueDateCell === 'function' ? hebIssueDateCell(r.publish_date) : heDate(r.publish_date)) },
{ h: 'דפוס', f: r => heDate(r.print_date) },
{ h: 'דדליין מודעות', f: r => heDateTime(r.ads_deadline) + (typeof hebDeadlineWarn === 'function' ? hebDeadlineWarn(r.ads_deadline) : '') },
{ h: 'עמודים', f: r => r.pages_count },
{ h: 'סטטוס', f: r => pill('issue', r.status) + (((r.publish_date || '') < _t && !['closed', 'published'].includes(r.status)) ? ' <span title="עבר תאריך החלוקה והגיליון לא נסגר" style="color:#b91c1c">⚠ דורש טיפול</span>' : '') },
...(_canFin ? [{ h: 'רווח', f: r => { if (!_canFin) return ''; const _rv = _revByIssue[r.id] || 0, _ct = _costByIssue[r.id] || 0; if (!_rv && !_ct) return '<span class="muted">—</span>'; const _p = _rv - _ct; return `<b style="color:${_p >= 0 ? 'var(--ok)' : 'var(--danger)'}" title="הכנסות ${money(_rv)} − עלויות ${money(_ct)} (נטו)">${money(_p)}</b>`; } }] : []),
{ h: '', f: r => `${profile.role !== 'graphics' ? `<button class="btn btn-sm btn-ghost" onclick="event.stopPropagation();openIssueEntry(${r.id})">＋ הזנה</button> ` : ''}<button class="btn btn-sm btn-ghost" onclick="event.stopPropagation();openFlatplan(${r.id})">פלטפלן</button>${['admin','sales'].includes(profile.role) ? ` <button class="btn btn-sm btn-ghost" onclick="event.stopPropagation();openIssueCosts(${r.id})">💸 עלויות</button>` : ''}${['admin','sales'].includes(profile.role) && typeof invoicesOn === 'function' && invoicesOn() ? ` <button class="btn btn-sm btn-ghost" onclick="event.stopPropagation();issueBillingOpen(${r.id})">🧾 חיוב</button>` : ''}` },
], { onRow: r => openFlatplan(r.id), empty: 'אין גיליונות — לחץ "יצירת גיליונות קדימה"' });
_issuesTrends();
recAdsAfterRender();
}
};

async function issuesGenerate() {
const weeks = Number(prompt('כמה שבועות קדימה ליצור?', '4'));
if (!weeks || weeks < 1) return;
const _before = new Set((_issues || []).map(i => i.id));
const n = await run(db.rpc('generate_issues', { p_weeks: weeks }));
try {
const _dpc = Number((cache.settings || {}).default_pages_count) || 40;
const { data: _all } = await db.from('issues').select('id');
const _newIds = (_all || []).map(i => i.id).filter(id => !_before.has(id));
if (_newIds.length) await db.from('issues').update({ pages_count: _dpc }).in('id', _newIds);
} catch (e) { }
await refreshCache();
toast(`נוצרו ${n} גיליונות`);
openPage('issues');
}

async function contractAdsGenerate() {
const open = _issues.filter(i => !['published', 'closed'].includes(i.status));
if (!open.length) { toast('אין גיליון פתוח', true); return; }
const _up = _issues.filter(i => !['published', 'closed'].includes(i.status) && (i.publish_date || '') >= today()).sort((a, b) => String(a.publish_date || '').localeCompare(String(b.publish_date || '')));
const target = _up[0] || open[open.length - 1];
if (!confirm(`ליצור מודעות מהחוזים הפעילים לגיליון ${target.issue_number}?`)) return;
const n = await run(db.rpc('generate_contract_ads', { p_issue_id: target.id }));
toast(`נוצרו ${n} מודעות מחוזים`);
}

/* ==================== פלטפלן ==================== */

async function openFlatplan(issueId) {
_fpIssue = _issues.find(i => i.id === issueId) || (cache.issues || []).find(i => i.id === issueId);
// שורת ה-cache מחזיקה עמודות חלקיות בלבד (בלי pages_count) — פלטפלן שנפתח
// לפני שמסך הגיליונות נטען צייר אפס עמודים; משלימים את הרשומה מהמסד
if (!_fpIssue || _fpIssue.pages_count == null) {
  try { const full = await run(db.from('issues').select('*').eq('id', issueId).single()); if (full) _fpIssue = full; } catch (e) { }
}
if (!_fpIssue) { toast('הגיליון לא נמצא', true); return; }
const el = document.getElementById('content');
el.innerHTML = '<div class="empty">טוען פלטפלן...</div>';
[_fpAds, _fpArticles] = await Promise.all([
run(db.from('ads').select('*').eq('issue_id', issueId).not('status', 'in', '("cancelled","rejected")')),
run(db.from('articles').select('*').eq('issue_id', issueId).not('status', 'in', '("idea")')),
]);
_fpHealPlaced();
_fpFileKinds = typeof adFileKindsFor === 'function' ? await adFileKindsFor(_fpAds.map(a => a.id)) : {};
_fpChecklist = await run(db.from('issue_checklist').select('*, checklist_template(label)').eq('issue_id', issueId).order('template_id'));
_fpSelChip = null;
_alPreview = null; // הצעת שיבוץ שלא אושרה לא שורדת טעינה מחדש (לא נכתב דבר)
_fpPaint();
}

/* מודעה שחזרה מגרפיקה/פרוף ל"מאושרת" כשהיא עדיין יושבת בעמוד (למשל מודעת חוזה
   שנשלחה לתיקונים) — מחזירים אותה ל"משובצת", אחרת הפרסום המרוכז של הגיליון
   (publish_issue_ads, רק placed) ידלג עליה ולא ייווצר לה חיוב */
function _fpHealPlaced() {
  if (typeof profile === 'undefined' || !['admin', 'sales'].includes(profile.role)) return;
  const fix = (_fpAds || []).filter(a => a.status === 'approved' && a.page_number);
  if (!fix.length) return;
  fix.forEach(a => { a.status = 'placed'; });
  db.from('ads').update({ status: 'placed' }).in('id', fix.map(a => a.id)).eq('status', 'approved').then(() => { }, () => { });
}

/* עמודים מיוחדים (פרימיום) — שער / אחורי / כפולה אמצעית */
function _fpSpecialPages() {
const n = _fpIssue.pages_count, sp = {};
sp[1] = '⭐ שער';
if (n >= 2) sp[n] = '⭐ אחורי';
if (n >= 6) { const m = Math.floor(n / 2); sp[m] = '⭐ אמצע'; sp[m + 1] = '⭐ אמצע'; }
return sp;
}

/* ציור מלא מהנתונים המקומיים — בלי טעינה מחדש מהשרת (מהיר ושומר גלילה) */
function _fpPaint() {
const el = document.getElementById('content'); if (!el || !_fpIssue) return;
const canEdit = ['admin', 'editor'].includes(profile.role);
const canProduce = ['admin', 'editor', 'graphics'].includes(profile.role);
const soldAmount = _fpAds.reduce((s, a) => s + Number(a.price) - Number(a.discount), 0);
const placedAds = _fpAds.filter(a => a.page_number);
const unplacedAds = _fpAds.filter(a => !a.page_number && ['approved', 'placed'].includes(a.status));
const unplacedArticles = _fpArticles.filter(a => !a.page_number && ['ready', 'placed'].includes(a.status));
const inProcessAds = _fpAds.filter(a => !a.page_number && ['received', 'in_graphics', 'proof', 'committee'].includes(a.status));
const warnings = [];
if (unplacedAds.length) warnings.push(`${unplacedAds.length} מודעות מאושרות שטרם שובצו לעמוד`);
const noGraphics = _fpAds.filter(a => a.status === 'in_graphics').length;
if (noGraphics) warnings.push(`${noGraphics} מודעות עדיין בגרפיקה`);
const inCommittee = _fpAds.filter(a => a.status === 'committee').length;
if (inCommittee) warnings.push(`${inCommittee} מודעות ממתינות לוועדה`);
const noFile = _fpAds.filter(a => !_fpFileKinds[a.id]).length;
if (noFile) warnings.push(`${noFile} מודעות בלי קובץ (מסומנות ⚠)`);
const usedPages = new Set([..._fpAds, ..._fpArticles].filter(x => x.page_number).map(x => x.page_number));
const emptyPages = [];
for (let p = 1; p <= _fpIssue.pages_count; p++) if (!usedPages.has(p)) emptyPages.push(p);
if (emptyPages.length) warnings.push(`עמודים ללא שיבוץ: ${emptyPages.slice(0, 12).join(', ')}${emptyPages.length > 12 ? '...' : ''}`);
const overPages = [];
for (let p = 1; p <= _fpIssue.pages_count; p++) if (_pageFill(p) > 1.01) overPages.push(p);
if (overPages.length) warnings.push(`עמודים בחריגת שטח (מעל 100%): ${overPages.join(', ')}`);
let freeArea = 0;
for (let p = 1; p <= _fpIssue.pages_count; p++) { const f = _pageFill(p); if (f > 0.001 && f < 0.999) freeArea += (1 - f); }
const soldArea = placedAds.reduce((s, a) => s + _adFraction(a), 0);
let _fullPages = 0, _partialPages = 0;
for (let p = 1; p <= _fpIssue.pages_count; p++) { const _f = _pageFill(p); if (_f >= 0.99) _fullPages++; else if (_f > 0.001) _partialPages++; }
const _totalAdArea = _fpAds.reduce((s, a) => s + _adFraction(a), 0);
const artPages = new Set(_fpArticles.filter(a => a.page_number).map(a => a.page_number)).size;
const adPct = _fpIssue.pages_count ? Math.round(soldArea / _fpIssue.pages_count * 100) : 0;
_fpWarnings = warnings;
_fpChecklistIncomplete = _fpChecklist.filter(c => !c.done).length;

if (typeof _ccEnsureCss === 'function') _ccEnsureCss();
const _fpDealsN = _fpAds.filter(a => a.deal_stage === 'in_progress').length;
el.innerHTML = `
<div class="page-head">
<h2>פלטפלן — גיליון ${_fpIssue.issue_number} ${pill('issue', _fpIssue.status)}</h2>
<div class="actions cc-toolbar fp-toolbar">
${canEdit ? `<button class="cc-tbtn cc-primary" data-tip="הזנת מודעות" aria-label="הזנת מודעות" onclick="openIssueEntry(${_fpIssue.id})">${typeof _ccIco === 'function' ? _ccIco('plus') : '＋'}</button>
<span class="cc-tsep"></span>` : ''}
${_fpToolbarMenu('fpMenuEntry', 'מודעות ושיבוץ', [
  canEdit ? `<button class="btn" onclick="ccMenuClose();openIssueEntry(${_fpIssue.id})">＋ הזנת מודעות</button>` : '',
  canEdit && _fpDealsN ? `<button class="btn" onclick="ccMenuClose();dealReviewOpen(${_fpIssue.id})">🟡 עסקאות באמצע (${_fpDealsN})</button>` : '',
  canEdit ? `<button class="btn" onclick="ccMenuClose();fpPrevAdsList()">📋 מגיליון קודם</button>` : '',
  canEdit ? `<button class="btn" onclick="ccMenuClose();fpPlaceLikePrev()">↩ כמו קודם</button>` : '',
  canEdit && noFile ? `<button class="btn" onclick="ccMenuClose();fpCopyMissingFiles()">📎 קבצים מהפרסום האחרון (${noFile} חסרים)</button>` : '',
  canEdit ? (autoLayoutOn()
    ? `<button class="btn" onclick="ccMenuClose();fpAutoLayout()">🧩 שיבוץ אוטומטי (הצעה)</button>`
    : `<button class="btn" onclick="ccMenuClose();fpAutoArrange()">🧩 סידור אוטומטי</button>`) : ''
], canEdit && _fpDealsN ? _fpDealsN : 0)}
${_fpToolbarMenu('fpMenuPrint', 'הפקה ודפוס', [
  // canProduce: בדיקה לפני דפוס, עמודי כתבות, PDF לאישור והרכבה לדפוס — גם לגרפיקה
  `<button class="btn" onclick="ccMenuClose();fpPrint()">🖨 הדפסה</button>`,
  `<button class="btn" onclick="ccMenuClose();fpEmailToGraphics()">✉️ שלח לגרפיקאית</button>`,
  typeof fpDownloadAllAds === 'function' ? `<button class="btn" onclick="ccMenuClose();fpDownloadAllAds()">🔗 קישור לכל המודעות</button>` : '',
  canProduce ? `<button class="btn" onclick="ccMenuClose();openPreprintCheck(${_fpIssue.id})">✅ בדיקה לפני דפוס</button>` : '',
  canEdit ? `<button class="btn" onclick="ccMenuClose();openPrintVerify(${_fpIssue.id})">🔍 אמת מול מודפס</button>` : '',
  canProduce && typeof fpBuildPrintPdf === 'function' && typeof pibConfig === 'function' && pibConfig().master_path ? `<button class="btn" onclick="ccMenuClose();fpEditorialShow()">📰 עמודי כתבות (PDF אחד)</button><button class="btn" onclick="ccMenuClose();fpBuildPrintPdf(true)">📝 PDF לאישור (קובץ קל)</button><button class="btn" onclick="ccMenuClose();fpBuildPrintPdf()">📄 הרכבת PDF לדפוס</button>` : ''
])}
${_fpToolbarMenu('fpMenuMoney', 'כספים', [
  ['admin','sales'].includes(profile.role) ? `<button class="btn" onclick="ccMenuClose();openIssueCosts(${_fpIssue.id})">💸 עלויות הגיליון</button>` : '',
  profile.role === 'admin' ? `<button class="btn" onclick="ccMenuClose();fpPublishAll()">📣 פרסום כל המשובצות (יוצר חיובים)</button>` : ''
])}
${_fpToolbarMenu('fpMenuManage', 'ניהול', [
  canEdit ? `<button class="btn" onclick="ccMenuClose();issueStatusChange()">🔄 שינוי סטטוס</button>` : ''
])}
<button class="fp-cat" onclick="openPage('issues')">→ לרשימה</button>
</div>
</div>

${_fpDeadlineBanner()}
${_alPreviewBanner()}

<div class="stats">
${canSeePrices() ? stat(money(soldAmount) || '₪0', 'שטח פרסום שנמכר') : ''}
${stat(placedAds.length + '/' + _fpAds.length, 'מודעות משובצות')}
${stat(_totalAdArea.toFixed(1) + '/' + _fpIssue.pages_count + " עמ'", 'שווה-ערך עמודים מלאים · מכל ' + _fpAds.length + ' המודעות שהוזנו')}
${stat(_fullPages + ' מלאים · ' + _partialPages + ' חלקיים', 'עמודים משובצים בפועל')}
${stat(_fpIssue.pages_count - emptyPages.length + '/' + _fpIssue.pages_count, 'עמודים מאוישים')}
${stat(soldArea.toFixed(2) + " עמ'", 'שטח מודעות')}
${stat(freeArea > 0.01 ? freeArea.toFixed(2) + " עמ'" + (canSeePrices() ? " ≈ " + money(Math.round(freeArea * _AD_FULL_PRICE)) : '') : '—', 'מלאי פנוי')}
${stat('פרסום ' + adPct + "% · מערכת " + artPages + " עמ'", 'יחס פרסום/מערכת')}
</div>

${warnings.length ? `<div class="card card-pad" style="border-right:4px solid var(--warn);margin-bottom:16px">
<b style="color:var(--warn)">בדיקות לפני סגירה:</b>
<ul style="margin:6px 18px 0">${warnings.map(w => `<li style="font-size:.88rem">${w}</li>`).join('')}</ul>
</div>` : `<div class="card card-pad" style="border-right:4px solid var(--ok);margin-bottom:16px">
<b style="color:var(--ok)">✓ כל הבדיקות עברו — אפשר לסגור את הגיליון</b></div>`}

<div class="dash-grid" style="grid-template-columns:280px 1fr">
<div>
<div class="card card-pad">
<b>ממתינים לשיבוץ</b>
<p class="muted" style="font-size:.78rem;margin:4px 0 8px">${canEdit ? (_fpSelChip ? '👉 הקש/י על עמוד לשיבוץ · או גרור' : 'גרור פריט לעמוד — או הקש עליו ואז על עמוד') : 'תצוגה בלבד'}</p>
<div id="fpUnplaced">
${unplacedAds.map(a => fpChip(a, 'ad')).join('')}
${unplacedArticles.map(a => fpChip(a, 'article')).join('')}
${!unplacedAds.length && !unplacedArticles.length ? '<p class="muted" style="font-size:.85rem">הכל שובץ 👍</p>' : ''}
</div>
${inProcessAds.length ? `
<div style="margin-top:10px;border-top:1px dashed var(--line);padding-top:8px">
<b style="font-size:.85rem">⏳ בתהליך — טרם זמינות לשיבוץ (${inProcessAds.length})</b>
<p class="muted" style="font-size:.72rem;margin:2px 0 6px">יופיעו לשיבוץ אחרי אישור ועדה/גרפיקה · הקשה פותחת את הכרטיס</p>
${inProcessAds.map(a => fpPendingChip(a)).join('')}
</div>` : ''}
</div>
<div class="card card-pad">
<b>צ'קליסט סגירה</b>
<div style="margin-top:6px">
${_fpChecklist.map(c => `
<div class="checklist-item ${c.done ? 'done' : ''}">
<input type="checkbox" ${c.done ? 'checked' : ''} ${canEdit ? '' : 'disabled'}
onchange="checklistToggle(${c.id}, this.checked)">
<label>${esc(c.checklist_template?.label || '')}</label>
</div>`).join('')}
</div>
</div>
</div>
<div class="card card-pad">
<b>מפת העמודים</b>
<div class="flatplan" style="margin-top:10px" id="fpGrid">${fpGridHtml(canEdit)}</div>
</div>
</div>`;
}

/* סימון קובץ על פריט מודעה: 🎨/📎 יש קובץ · ⚠ אין — הקשה פותחת הוספה/החלפה של הקובץ */
function _fpFileMark(a) {
const k = _fpFileKinds[a.id];
const badge = typeof adFileBadge === 'function' ? adFileBadge(k, true) : (k ? '📎' : '⚠');
if (!['admin', 'editor', 'sales'].includes(profile.role)) return badge + ' ';
return `<span onclick="event.stopPropagation();fpCopyFileFor(${a.id})" style="cursor:pointer" title="${k ? 'הקש להחלפת הקובץ' : 'אין קובץ — הקש להוספה'}">${badge}</span> `;
}

function fpCopyFileFor(adId) {
adFileCopyOpen(adId, (ok, kind) => { if (ok) { _fpFileKinds[adId] = kind; _fpPaint(); } });
}

async function fpCopyMissingFiles() {
const n = await adFileCopyLatestBulk(_fpAds.filter(a => !_fpFileKinds[a.id]));
if (n) { _fpFileKinds = await adFileKindsFor(_fpAds.map(a => a.id)); _fpPaint(); }
}

/* פריט "בתהליך" — מודעה שטרם אושרה לשיבוץ (ועדה/גרפיקה/פרוף) — תצוגה בלבד, הקשה פותחת כרטיס */
function fpPendingChip(a) {
const base = _adLabel(a);
return `<div class="fp-item ad" style="margin-bottom:6px;opacity:.55;cursor:pointer" onclick="openAdCard(${a.id})"
title="${esc(base)} — ${esc((STATUS.ad[a.status] || [a.status])[0])}">${_fpFileMark(a)}${esc(base.length > 22 ? base.slice(0, 22) + '…' : base)} ${pill('ad', a.status)}</div>`;
}

/* פריט בעמודת ההמתנה — גרירה או הקשה לבחירה */
function fpChip(item, kind) {
const base = kind === 'ad' ? _adLabel(item) : '✍ ' + item.title;
const frac = kind === 'ad' ? ' · ' + Math.round(_adFraction(item) * 100) + '%' : '';
const pos = kind === 'ad' && item.requested_placement ? ' 📍' + esc(item.requested_placement) : '';
const stg = kind === 'ad' && item.deal_stage && typeof dealStageLabel === 'function' ? dealStageLabel(item.deal_stage) : '';
const sel = _fpSelChip && _fpSelChip.kind === kind && _fpSelChip.id === item.id;
const _chipEdit = ['admin', 'editor'].includes(profile.role);
const invBtn = (kind === 'ad' && _chipEdit) ? `<span onclick="event.stopPropagation();fpMarkInvoiced(${item.id})" style="cursor:pointer;font-weight:700;${['invoiced', 'paid'].includes(item.deal_stage) ? 'color:#9333ea' : 'opacity:.4'}" title="${['invoiced', 'paid'].includes(item.deal_stage) ? 'חשבונית הופקה — בטל סימון' : 'סמן: חשבונית הופקה'}">🧾</span> `
 + `<span onclick="event.stopPropagation();fpResizeAd(${item.id})" style="cursor:pointer" title="שינוי גודל">📐</span> ` : '';
return `<div class="fp-item ${kind}" draggable="true" style="margin-bottom:6px${sel ? ';outline:2px solid var(--brand);outline-offset:1px' : ''}"
ondragstart="event.dataTransfer.setData('text/plain','${kind}:${item.id}')"
onclick="fpSelectChip('${kind}',${item.id})"
title="${esc(base)}${frac}${pos}${stg ? ' · ' + stg : ''}">${invBtn}${kind === 'ad' ? _fpFileMark(item) : ''}${esc(base.length > 26 ? base.slice(0, 26) + '…' : base)}${frac}${stg ? ' <span style=\"font-size:.62rem\">' + stg.slice(0,2) + '</span>' : ''}</div>`;
}

/* רשת העמודים — מד מילוי, עמודים מיוחדים, גרירה בין עמודים, הקשה לשיבוץ */
function fpGridHtml(canEdit) {
const sp = _fpSpecialPages();
let html = '';
for (let p = 1; p <= _fpIssue.pages_count; p++) {
const ads = _fpAds.filter(a => a.page_number === p);
const arts = _fpArticles.filter(a => a.page_number === p);
const hasItems = ads.length || arts.length;
const fill = ads.reduce((s, a) => s + _adFraction(a), 0);
const pct = Math.round(fill * 100);
const over = fill > 1.01, fullp = fill >= 0.99 && !over;
const barCol = over ? '#dc2626' : fullp ? '#16a34a' : fill > 0 ? '#f59e0b' : '#e5e7eb';
const brd = over ? 'border-color:#dc2626;box-shadow:0 0 0 1px #dc2626 inset' : fullp ? 'border-color:#16a34a' : '';
const special = sp[p];
html += `<div class="fp-page ${hasItems ? 'full' : ''}" data-page="${p}" style="${brd}"
${canEdit ? `ondragover="event.preventDefault();this.classList.add('drag-over')"
ondragleave="this.classList.remove('drag-over')"
ondrop="fpDrop(event, ${p})" onclick="fpTapPage(${p})"` : ''}>
<div class="fp-num" style="display:flex;justify-content:space-between;align-items:center;gap:4px"><span>עמוד ${p}${special ? ` <span style="color:#b45309;font-size:.6rem">${special}</span>` : ''}${_alPreview ? ` <span style="color:#7c3aed;font-size:.6rem" title="קיבולת פרסום לשיבוץ האוטומטי (יחידות)">${_alPreview.used[p] || 0}/${_alPreview.caps[p] || 0}</span>` : ''}</span>${ads.length ? `<span style="font-size:.68rem;font-weight:700;color:${barCol}">${pct}%${over ? ' ⚠' : ''}</span>` : ''}</div>
${ads.length ? `<div style="height:3px;background:#eef2f7;border-radius:2px;overflow:hidden"><div style="height:3px;width:${Math.min(100, pct)}%;background:${barCol}"></div></div>` : ''}
<div class="fp-items">
${ads.map(a => `<div class="fp-item ad" style="${a._alProposed ? 'outline:2px dashed #7c3aed;outline-offset:1px' : ''}" draggable="${canEdit}" ondragstart="event.stopPropagation();event.dataTransfer.setData('text/plain','ad:${a.id}')" title="${esc(_adLabel(a))} — ${Math.round(_adFraction(a) * 100)}% מעמוד">${canEdit ? `<span onclick="event.stopPropagation();fpMarkInvoiced(${a.id})" style="cursor:pointer;font-weight:700;${['invoiced', 'paid'].includes(a.deal_stage) ? 'color:#9333ea' : 'opacity:.4'}" title="${['invoiced', 'paid'].includes(a.deal_stage) ? 'חשבונית הופקה — בטל סימון' : 'סמן: חשבונית הופקה'}">🧾</span> <span onclick="event.stopPropagation();fpEditAd(${a.id})" style="cursor:pointer;color:#2563eb;font-weight:700" title="עריכה">✎</span> <span onclick="event.stopPropagation();fpResizeAd(${a.id})" style="cursor:pointer" title="שינוי גודל">📐</span> <span onclick="event.stopPropagation();fpUnplace('ad',${a.id})" style="cursor:pointer;color:#b91c1c;font-weight:700" title="הסרה">✕</span> ` : ''}${a._alProposed ? '<span style="color:#7c3aed;font-size:.62rem;font-weight:700">מוצע</span> ' : ''}${_fpFileMark(a)}${esc(_adLabel(a).slice(0, 24))}</div>`).join('')}
${arts.map(a => `<div class="fp-item article" draggable="${canEdit}" ondragstart="event.stopPropagation();event.dataTransfer.setData('text/plain','article:${a.id}')" title="${esc(a.title)}">${canEdit ? `<span onclick="event.stopPropagation();fpUnplace('article',${a.id})" style="cursor:pointer;color:#b91c1c;font-weight:700">✕</span> ` : ''}✍ ${esc(a.title.slice(0, 22))}</div>`).join('')}
</div></div>`;
}
return html;
}

/* עריכת מודעה מתוך הפלטפלן — עדכון מקומי + ציור מחדש (בלי לצאת) */
function fpEditAd(id) {
if (!['admin', 'editor'].includes(profile.role)) return;
if (_alBusyGuard()) return;
const a = _fpAds.find(x => x.id === id); if (!a) return;
const stageOpts = (typeof DEAL_STAGES !== 'undefined') ? [{ v: '', t: '(ללא)' }].concat(Object.entries(DEAL_STAGES).map(([v, t]) => ({ v, t: t[0] }))) : [{ v: '', t: '(ללא)' }];
openForm('עריכת מודעה — ' + (nameOf('customers', a.customer_id) || ''), [
{ type: 'html', html: `<div style="grid-column:1/-1;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:8px 10px;font-size:.85rem">לקוח: <b>${esc(nameOf('customers', a.customer_id) || '—')}</b> · שינוי הכותרת כאן <b>לא</b> משנה את שם הלקוח</div>` },
{ name: 'title', label: 'כותרת המודעה (תווית לתצוגה — לא שם הלקוח)', required: true },
{ name: 'price_item_id', label: 'גודל', type: 'select', options: 'priceList' },
{ name: 'price', label: 'מחיר (₪)', type: 'number' },
{ name: 'discount', label: 'הנחה (₪)', type: 'number' },
{ name: 'page_number', label: 'עמוד', type: 'number' },
{ name: 'deal_stage', label: 'שלב עסקה', type: 'select', options: stageOpts },
{ name: 'requested_placement', label: 'מיקום מבוקש / הערה' },
{ name: 'layout_orient', label: 'כיוון בהרכבת PDF (ללא = אוטומטי לפי הקובץ; בלי קובץ: חצי עמוד לרוחב, רבע עמוד לאורך)', type: 'select', options: [{ v: 'v', t: '↕ מאונך' }, { v: 'h', t: '↔ מאוזן' }, { v: 'r', t: '⟳ מסובבת — רגלי המודעה החוצה (לפי העמוד)' }, { v: 'rr', t: '⟳ מסובבת — ראש המודעה ימינה' }, { v: 'rl', t: '⟲ מסובבת — ראש המודעה שמאלה' }] },
].concat(a.status !== 'published' && typeof adSendToGraphics === 'function' ? [
{ name: '_gfx_note', label: a.status === 'in_graphics' ? '🎨 הנחיה נוספת לגרפיקאית (ריק = בלי שינוי)' : '🎨 לשלוח לגרפיקה לעיצוב / תיקון — מה לעשות? (ריק = לא לשלוח)', type: 'textarea', rows: 2 },
] : []), a, async (rec) => {
const upd = {
title: (rec.title || '').trim() || a.title,
price_item_id: rec.price_item_id || a.price_item_id || null,
price: rec.price != null ? Number(rec.price) : (a.price || 0),
discount: rec.discount != null ? Number(rec.discount) : (a.discount || 0),
page_number: rec.page_number != null ? (Number(rec.page_number) || null) : a.page_number,
requested_placement: rec.requested_placement || null,
};
// שלב העסקה נשמר רק אם שונה בטופס: הפלטפלן מחזיק את המודעות בזיכרון, והפקה
// מ"חיוב הגיליון" מסמנת "חשבונית הופקה" במסד — כתיבה עיוורת של הערך הישן
// מחקה את הסימון, ובפרסום נפתח למודעה חיוב כפול.
if ((rec.deal_stage || null) !== (a.deal_stage || null)) upd.deal_stage = rec.deal_stage || null;
// שינוי הסטטוס (שובץ/אושר) נשמר גם במסד — לא רק בזיכרון, אחרת המודעה לא תחויב
if (upd.page_number && a.status === 'approved') upd.status = 'placed';
if (!upd.page_number && a.status === 'placed') upd.status = 'approved';
await run(db.from('ads').update(upd).eq('id', id));
Object.assign(a, upd);
// נכתבה הנחיה לגרפיקה — המודעה עוברת לתור הגרפיקה (העמוד נשמר)
const gfx = String(rec._gfx_note || '').trim();
if (gfx && typeof adSendToGraphics === 'function') await adSendToGraphics(id, gfx);
// הכיוון נשמר בנפרד: בלי העמודה (מיגרציה 2026-10-15_ads_layout_orient) שאר העריכה לא נכשלת
const orient = rec.layout_orient || null;
if (orient !== (a.layout_orient || null)) {
  const { error } = await db.from('ads').update({ layout_orient: orient }).eq('id', id);
  if (error) { toast('המודעה עודכנה, אבל הכיוון לא נשמר — צריך להריץ את מיגרציית layout_orient', true); _fpPaint(); return; }
  a.layout_orient = orient;
}
toast('✓ המודעה עודכנה');
_fpPaint();
});
}

/* ===== שינוי גודל מודעה מהפלטפלן (📐) =====
   בלי להוריד ולהכניס מחדש: הלקוח, הקובץ, העמוד והסטטוס נשארים; משתנה הגודל,
   והמחיר מתעדכן רק כשזה ברור. כלל הכסף:
   · מודעה רגילה שמחירה לפי המחירון → מחיר המחירון של הגודל החדש (כולל אחוז סוג הגיליון),
     וההנחה הקבועה של הלקוח מחושבת מחדש. מחיר שהוזן ידנית → שאלה.
   · מודעה שכבר חויבה (חיוב קיים / "חשבונית הופקה" / שולם) → הגודל משתנה, הכסף לא נוגעים.
   · מודעה מחבילה → העברה לחבילה בגודל החדש אם יש, הוצאה מהחבילה, או גודל בלבד — לבחירה.
   לא יוצר ולא משנה חיוב או מסמך. */
let _fpRz = null;

function _fpRzListPrice(item) {
  if (!item) return 0;
  let p = Number(item.price) || 0;
  const pct = (_fpIssue && typeof issueTypePct === 'function') ? issueTypePct(_fpIssue.issue_type) : 100;
  if (pct !== 100 && p > 0) p = Math.round(p * pct / 100);
  return p;
}
function _fpRzFixedDisc(custId, price) {
  return typeof custFixedDiscountAmount === 'function' ? custFixedDiscountAmount(custId, price) : 0;
}
function _fpRzClose() { document.getElementById('viewBack').classList.remove('open'); _fpRz = null; }

window.fpResizeAd = function (id) {
  if (!['admin', 'editor'].includes(profile.role)) return;
  if (_alBusyGuard()) return;
  const a = _fpAds.find(x => x.id === id); if (!a) return;
  const sizes = cache.priceList || [];
  if (!sizes.length) { toast('אין גדלים במחירון', true); return; }
  _fpRz = { id };
  const cur = sizes.find(p => p.id === a.price_item_id);
  const show = canSeePrices();
  const others = a.page_number ? _fpAds.filter(x => x.page_number === a.page_number && x.id !== a.id).reduce((s, x) => s + _adFraction(x), 0) : null;
  const btns = sizes.map(p => {
    const isCur = p.id === a.price_item_id;
    let fillTxt = '';
    if (others != null) {
      const f = Math.round((others + _adFraction({ ...a, price_item_id: p.id })) * 100);
      fillTxt = ` · עמוד ${a.page_number}: ${f}%${f > 101 ? ' ⚠' : ''}`;
    }
    return `<button class="btn ${isCur ? '' : 'btn-ghost'}" style="display:block;width:100%;text-align:start;margin-bottom:6px${isCur ? ';outline:2px solid var(--brand)' : ''}" ${isCur ? 'disabled' : `onclick="_fpRzPick(${p.id})"`}>
<b>${esc(p.name)}</b>${isCur ? ' <span class="pill">הגודל הנוכחי</span>' : ''}<span class="muted" style="font-size:.8rem">${show ? ' · ' + money(_fpRzListPrice(p)) : ''}${fillTxt}</span></button>`;
  }).join('');
  document.getElementById('viewModal').innerHTML = `
<h3>📐 שינוי גודל — ${esc(_adLabel(a))}</h3>
<p class="muted" style="font-size:.83rem">גודל נוכחי: <b>${esc(cur ? cur.name : '—')}</b>${show ? ' · מחיר במודעה ' + money(Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0))) : ''}. הלקוח, הקובץ, העמוד והסטטוס נשארים.</p>
<div id="fpRzBody">${btns}</div>
<div class="m-actions" style="margin-top:10px"><button class="btn btn-ghost" onclick="_fpRzClose()">ביטול</button></div>`;
  document.getElementById('viewBack').classList.add('open');
};

window._fpRzPick = async function (newId) {
  if (!_fpRz) return;
  const a = _fpAds.find(x => x.id === _fpRz.id); if (!a) { _fpRzClose(); return; }
  const sizes = cache.priceList || [];
  const oldItem = sizes.find(p => p.id === a.price_item_id), newItem = sizes.find(p => p.id === newId);
  if (!newItem) return;
  const body = document.getElementById('fpRzBody');
  if (body) body.innerHTML = '<p class="muted">בודק חיובים וחבילות…</p>';
  // האם כבר יש חיוב/חשבונית על המודעה
  let charges = [];
  try { charges = ((await db.from('charges').select('id,status,amount').eq('ad_id', a.id)).data || []).filter(c => !['cancelled', 'lost'].includes(c.status)); } catch (e) { }
  let ct = null;
  if (a.contract_id) { try { ct = ((await db.from('contracts').select('*').eq('id', a.contract_id).limit(1)).data || [])[0] || null; } catch (e) { } }
  const curPrice = Number(a.price) || 0, curDisc = Number(a.discount) || 0;
  const newList = _fpRzListPrice(newItem);
  const newDisc = _fpRzFixedDisc(a.customer_id, newList);
  // ההנחה: אם היא ההנחה הקבועה של הלקוח — מחושבת מחדש; אחרת נשארת (עד גובה המחיר)
  const discFor = (price) => (Math.abs(curDisc - _fpRzFixedDisc(a.customer_id, curPrice)) < 0.01) ? _fpRzFixedDisc(a.customer_id, price) : Math.min(curDisc, price);
  _fpRz.newId = newId;
  _fpRz.opts = {};
  const opts = [];
  const nm = (it) => esc(it ? it.name : '—');
  const show = canSeePrices();
  const sizeOnly = { key: 'size', label: `שנה גודל בלבד (המחיר נשאר${show ? ' ' + money(curPrice - curDisc) : ''})`, upd: { price_item_id: newId } };
  let intro = '';

  if (a.is_system) {
    // תוכן מערכת — בלי כסף
    return _fpRzApply(a, { price_item_id: newId }, `גודל: ${oldItem ? oldItem.name : '—'} → ${newItem.name}`);
  }
  const billed = charges.length > 0 || ['invoiced', 'paid'].includes(a.deal_stage);
  const prepaidPkg = ct && ct.prepaid;

  if (ct && ct.price_item_id === newId) {
    // חזרה לגודל של החבילה — הכסף לפי החבילה, לא נוגעים
    return _fpRzApply(a, { price_item_id: newId }, `גודל: ${oldItem ? oldItem.name : '—'} → ${newItem.name} (גודל החבילה)`);
  }
  if (ct) {
    // מודעה מחבילה בגודל אחר
    let alt = [];
    try { alt = (typeof packagesWithRemaining === 'function' ? await packagesWithRemaining(a.customer_id) : []).filter(p => p.ct.id !== ct.id && p.ct.price_item_id === newId); } catch (e) { }
    intro = `המודעה שייכת לחבילה <b>${nm(sizes.find(p => p.id === ct.price_item_id))} × ${ct.total_inserts || '?'}</b>${prepaidPkg ? ' שחויבה מראש' : ''}.${charges.length ? ' כבר יש עליה חיוב.' : ''}`;
    if (alt.length) {
      const t = alt[0].ct;
      const per = Number(t.total_inserts) ? Math.round(Number(t.total_price) / Number(t.total_inserts) * 100) / 100 : 0;
      const upd = { price_item_id: newId, contract_id: t.id };
      if (!charges.length && !t.prepaid && per > 0) { upd.price = per; upd.discount = 0; }
      if (!charges.length && prepaidPkg && !t.prepaid && a.deal_stage === 'invoiced') upd.deal_stage = null;
      opts.push({ key: 'move', label: `להעביר לחבילת ${nm(newItem)} (נותרו ${alt[0].left} מתוך ${alt[0].total})${show && upd.price != null ? ' · ' + money(upd.price) : ''}`, upd, pkgTo: t });
    }
    if (!charges.length) {
      const upd = { price_item_id: newId, contract_id: null, price: newList, discount: newDisc };
      if (prepaidPkg && a.deal_stage === 'invoiced') upd.deal_stage = null;
      opts.push({ key: 'out', label: `להוציא מהחבילה ולחייב לפי המחירון${show ? ' · ' + money(newList - newDisc) : ''} (יחידה חוזרת לחבילה)`, upd });
    }
    opts.push({ key: 'size', label: 'להשאיר בחבילה ולשנות גודל בלבד (בלי שינוי בכסף)', upd: { price_item_id: newId } });
  } else if (billed) {
    intro = `על המודעה כבר ${charges.length ? 'נוצר חיוב' : 'מסומן שהופקה חשבונית / שולם'}. הגודל ישתנה, אבל המחיר והחיוב לא ייגעו — הפרש (חיוב נוסף או זיכוי) נשאר בטיפולך.`;
    opts.push(sizeOnly);
  } else {
    const oldList = _fpRzListPrice(oldItem);
    const followsList = !!oldItem && Math.abs(curPrice - oldList) < 0.01;
    if (followsList || curPrice === 0 && !oldItem) {
      // מחיר לפי המחירון — עדכון אוטומטי, בלי שאלה
      return _fpRzApply(a, { price_item_id: newId, price: newList, discount: discFor(newList) },
        `גודל: ${oldItem ? oldItem.name : '—'} → ${newItem.name} · מחיר ₪${curPrice - curDisc} → ₪${newList - discFor(newList)}`);
    }
    intro = `המחיר במודעה${show ? ' (' + money(curPrice) + ')' : ''} שונה ממחיר המחירון של הגודל הקודם — כנראה הוזן ידנית.`;
    opts.push({ key: 'list', label: `לעדכן למחיר המחירון של ${nm(newItem)}${show ? ' · ' + money(newList - discFor(newList)) : ''}`, upd: { price_item_id: newId, price: newList, discount: discFor(newList) } });
    opts.push(sizeOnly);
  }
  opts.forEach(o => { _fpRz.opts[o.key] = o; });
  if (body) body.innerHTML = `
<p style="font-size:.88rem;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 10px">${intro}<br>גודל חדש: <b>${nm(newItem)}</b></p>
${opts.map(o => `<button class="btn ${o.key === opts[0].key ? '' : 'btn-ghost'}" style="display:block;width:100%;text-align:start;margin-bottom:6px" onclick="_fpRzChoose('${o.key}')">${o.label}</button>`).join('')}`;
};

window._fpRzChoose = async function (key) {
  if (!_fpRz || !_fpRz.opts || !_fpRz.opts[key]) return;
  const a = _fpAds.find(x => x.id === _fpRz.id); if (!a) { _fpRzClose(); return; }
  const o = _fpRz.opts[key];
  const sizes = cache.priceList || [];
  const oldItem = sizes.find(p => p.id === a.price_item_id), newItem = sizes.find(p => p.id === _fpRz.newId);
  let note = `גודל: ${oldItem ? oldItem.name : '—'} → ${newItem ? newItem.name : '—'}`;
  if (o.upd.price != null) note += ` · מחיר ₪${(Number(a.price) || 0) - (Number(a.discount) || 0)} → ₪${o.upd.price - (o.upd.discount || 0)}`;
  if (key === 'move') note += ' · הועברה לחבילה בגודל החדש';
  if (key === 'out') note += ' · הוצאה מהחבילה';
  await _fpRzApply(a, o.upd, note, o.pkgTo);
};

async function _fpRzApply(a, upd, note, pkgTo) {
  try {
    await run(db.from('ads').update(upd).eq('id', a.id));
  } catch (e) { return; }
  Object.assign(a, upd);
  if (pkgTo && pkgTo.prepaid && typeof pkgMarkPrepaidAds === 'function') {
    const n = await pkgMarkPrepaidAds(pkgTo.id, [a.id]);
    if (n) a.deal_stage = 'invoiced';
  }
  try { await addInteraction('ad', a.id, '📐 ' + note + ' (מהפלטפלן)'); } catch (e) { }
  _fpRzClose();
  let warn = '';
  if (a.page_number && _pageFill(a.page_number) > 1.01) warn = ` · ⚠ עמוד ${a.page_number} מעל 100%`;
  toast('✓ ' + note + warn, !!warn);
  _fpPaint();
}

/* רשימת מודעות מהגיליון הקודם — עם הוספה מהירה לגיליון הנוכחי (חזרת מפרסמים קבועים) */
window.fpPrevAdsList = async function () {
if (!['admin', 'editor', 'sales'].includes(profile.role)) return;
const curNum = _fpIssue.issue_number;
const prev = (cache.issues || []).filter(i => i.issue_number < curNum).sort((a, b) => b.issue_number - a.issue_number)[0];
if (!prev) { toast('אין גיליון קודם', true); return; }
toast('טוען מגיליון ' + prev.issue_number + '...');
const prevAds = await run(db.from('ads').select('*').eq('issue_id', prev.id).not('status', 'in', '("cancelled","rejected")').order('page_number', { ascending: true }));
if (!prevAds || !prevAds.length) { toast('אין מודעות בגיליון ' + prev.issue_number, true); return; }
const curCust = new Set((_fpAds || []).map(a => a.customer_id));
window._fpPrev = { prevNum: prev.issue_number, ads: prevAds };
const rows = prevAds.map(a => {
const already = a.customer_id && curCust.has(a.customer_id);
const nm = nameOf('customers', a.customer_id) || a.title || '—';
const sz = nameOf('priceList', a.price_item_id) || '';
const pr = Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0));
return `<tr id="fpp-row-${a.id}">
<td><b>${esc(nm)}</b>${a.title && a.title !== nm ? ' <span class="muted" style="font-size:.8rem">' + esc(a.title) + '</span>' : ''}</td>
<td>${esc(sz)}</td>
<td style="white-space:nowrap">${a.is_system ? '<span class="pill">מערכת</span>' : money(pr)}</td>
<td style="white-space:nowrap">${already ? '<span class="pill green">כבר בגיליון</span>' : `<button class="btn btn-sm" onclick="fpAddFromPrev(${a.id}, this)">➕ הוסף</button>`}</td>
</tr>`;
}).join('');
const newCount = prevAds.filter(a => !(a.customer_id && curCust.has(a.customer_id))).length;
document.getElementById('viewModal').innerHTML = `
<h3>📋 מודעות מגיליון ${prev.issue_number} → הוספה לגיליון ${curNum}</h3>
<p class="muted" style="font-size:.83rem">מפרסמים שהיו בגיליון הקודם. "הוסף" מעתיק את המודעה (לקוח, גודל, מחיר) לגיליון הנוכחי — ללא שיבוץ עמוד, לבחירת סטטוס בהמשך.</p>
<div style="margin:8px 0">${newCount ? `<button class="btn btn-sm" onclick="fpAddAllPrev(this)">➕ הוסף את כל ה-${newCount} החדשים</button>` : '<span class="muted">כל המפרסמים כבר בגיליון</span>'}</div>
<div class="table-wrap" style="max-height:60vh;overflow:auto"><table class="data">
<thead><tr><th>לקוח / מודעה</th><th>גודל</th><th>מחיר</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
<div class="m-actions" style="margin-top:12px"><button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open'); openFlatplan(${_fpIssue.id})">סגירה ורענון</button></div>`;
document.getElementById('viewBack').classList.add('open');
};

async function _fpCopyAd(src) {
const gfxNote = src.graphics_note || null;
const rec = {
title: src.title || nameOf('customers', src.customer_id) || 'מודעה',
customer_id: src.customer_id, issue_id: _fpIssue.id,
price_item_id: src.price_item_id || null, page_number: null,
// מודעת מערכת (is_system) ממשיכה לדלג ישר ל-approved; מודעה רגילה מנותבת
// לפי הנחיית העיצוב שהייתה למודעה המקורית — מלא=לגרפיקה, ריק=לוועדה
status: src.is_system ? 'approved' : (gfxNote ? 'in_graphics' : 'committee'),
graphics_note: src.is_system ? null : gfxNote,
source: 'manual', created_by: profile.id,
price: src.is_system ? 0 : (Number(src.price) || 0), discount: Number(src.discount) || 0,
is_system: !!src.is_system, deal_stage: null,
};
if (src.agent_id) rec.agent_id = src.agent_id;
const ins = await db.from('ads').insert(rec).select('id').single();
if (ins.error) throw new Error(ins.error.message);
return ins.data.id;
}
window.fpAddFromPrev = async function (prevAdId, btn) {
const src = (window._fpPrev && window._fpPrev.ads || []).find(a => a.id === prevAdId);
if (!src) { toast('לא נמצא', true); return; }
if (btn) { btn.disabled = true; btn.textContent = '...'; }
try {
await _fpCopyAd(src);
// מסמנים שהלקוח כבר נוסף בסשן הזה — אחרת "הוסף הכל" (שמסתמך על _fpAds
// שלא מתעדכן כאן) יעתיק אותו שוב וייווצרו שתי מודעות זהות
window._fpPrev.added = window._fpPrev.added || new Set();
if (src.customer_id) window._fpPrev.added.add(src.customer_id);
if (btn) { const td = btn.closest('td'); if (td) td.innerHTML = '<span class="pill green">✓ נוסף</span>'; }
toast('✓ נוסף: ' + (nameOf('customers', src.customer_id) || src.title));
} catch (e) { toast('שגיאה: ' + (e.message || e), true); if (btn) { btn.disabled = false; btn.textContent = '➕ הוסף'; } }
};
window.fpAddAllPrev = async function (btn) {
if (!window._fpPrev) return;
const _added = window._fpPrev.added || new Set();
const curCust = new Set((_fpAds || []).map(a => a.customer_id));
const toAdd = window._fpPrev.ads.filter(a => !(a.customer_id && (curCust.has(a.customer_id) || _added.has(a.customer_id))));
if (!toAdd.length) { toast('אין חדשים להוספה'); return; }
if (!confirm('להוסיף ' + toAdd.length + ' מודעות מגיליון ' + window._fpPrev.prevNum + ' לגיליון הנוכחי?')) return;
if (btn) { btn.disabled = true; btn.textContent = 'מוסיף...'; }
let ok = 0;
window._fpPrev.added = window._fpPrev.added || new Set();
for (const a of toAdd) { try { await _fpCopyAd(a); ok++; if (a.customer_id) window._fpPrev.added.add(a.customer_id); const td = document.querySelector('#fpp-row-' + a.id + ' td:last-child'); if (td) td.innerHTML = '<span class="pill green">✓ נוסף</span>'; } catch (e) { console.error('copy', e); } }
toast('✓ נוספו ' + ok + ' מודעות');
if (btn) { btn.textContent = '✓ נוספו ' + ok; }
};

/* סימון מהיר מתוך הגיליון: "חשבונית הופקה" (לחיצה שנייה מבטלת). לא נוגע ב"שולם". */
window.fpMarkInvoiced = async function (id) {
if (!['admin', 'editor'].includes(profile.role)) return;
const a = (typeof _fpAds !== 'undefined') ? _fpAds.find(x => x.id === id) : null; if (!a) return;
let next;
// המצב העדכני מהמסד (ההפקה אולי סימנה מאז שהפלטפלן נטען)
try { const { data: cur } = await db.from('ads').select('deal_stage').eq('id', id).single(); if (cur) a.deal_stage = cur.deal_stage; } catch (e) { }
if (a.deal_stage === 'paid') { toast('המודעה כבר מסומנת כשולם'); if (typeof _fpPaint === 'function') _fpPaint(); return; }
next = (a.deal_stage === 'invoiced') ? null : 'invoiced';
const up = await db.from('ads').update({ deal_stage: next }).eq('id', id);
if (up.error) { toast('שגיאה: ' + up.error.message, true); return; }
a.deal_stage = next;
try { await addInteraction('customer', a.customer_id, `שלב העסקה עודכן ל: ${next ? dealStageLabel(next) : '—'} (גיליון ${_fpIssue.issue_number})`); } catch (e) { }
toast(next ? '✓ סומן: חשבונית הופקה' : 'הסימון בוטל');
if (typeof _fpPaint === 'function') _fpPaint();
};

/* שיבוץ פריט לעמוד — משותף לגרירה ולהקשה. עדכון מקומי + שמירה ברקע */
async function _fpPlace(kind, id, page) {
if (!['admin', 'editor'].includes(profile.role)) return;
// בזמן הצעת שיבוץ אוטומטי: הזזת מודעה מההצעה היא מקומית בלבד (נכתבת רק ב"אשר שיבוץ")
if (_alPreview) { _alPreviewMove(kind, id, page); return; }
if (kind === 'ad') {
const a = _fpAds.find(x => x.id === id); if (!a) return;
if (a.page_number === page) { _fpSelChip = null; _fpPaint(); return; }
const cur = _pageFill(page);
const frac = _adFraction(a);
if (cur + frac > 1.01 && !confirm(`עמוד ${page} יתמלא ל-${Math.round((cur + frac) * 100)}% (מעל 100%). לשבץ בכל זאת?`)) return;
// מודעה שכבר פורסמה (וחויבה) נשארת published — placed מחזיר אותה
// למאגר הפרסום ויוצר חיוב שני על אותה מודעה
const patch = a.status === 'published' ? { page_number: page } : { page_number: page, status: 'placed' };
a.page_number = page; if (patch.status) a.status = patch.status;
_fpSelChip = null; _fpPaint();
run(db.from('ads').update(patch).eq('id', id))
.then(() => addInteraction('ad', id, `שובצה לעמוד ${page} בגיליון ${_fpIssue.issue_number}`))
.catch(() => openFlatplan(_fpIssue.id));
} else {
const a = _fpArticles.find(x => x.id === id); if (!a) return;
a.page_number = page; a.status = 'placed';
_fpSelChip = null; _fpPaint();
run(db.from('articles').update({ page_number: page, status: 'placed' }).eq('id', id)).catch(() => openFlatplan(_fpIssue.id));
}
toast(`שובץ לעמוד ${page}`);
}

async function fpDrop(ev, page) {
ev.preventDefault();
ev.currentTarget.classList.remove('drag-over');
const data = ev.dataTransfer.getData('text/plain'); if (!data) return;
const [kind, idStr] = data.split(':');
_fpPlace(kind, Number(idStr), page);
}

/* הקשה לבחירה (מגע) */
function fpSelectChip(kind, id) {
if (!['admin', 'editor'].includes(profile.role)) return;
if (_fpSelChip && _fpSelChip.kind === kind && _fpSelChip.id === id) _fpSelChip = null;
else _fpSelChip = { kind, id };
_fpPaint();
}
function fpTapPage(page) {
if (!_fpSelChip) return;
const s = _fpSelChip;
_fpPlace(s.kind, s.id, page);
}

/* הסרת פריט מעמוד — עדכון מקומי + שמירה ברקע */
function fpUnplace(kind, id) {
if (!['admin', 'editor'].includes(profile.role)) return;
if (_alPreview) { _alPreviewMove(kind, id, null); return; }
if (kind === 'ad') { const a = _fpAds.find(x => x.id === id); const patch = (a && a.status === 'published') ? { page_number: null } : { page_number: null, status: 'approved' }; if (a) { a.page_number = null; if (patch.status) a.status = patch.status; } run(db.from('ads').update(patch).eq('id', id)).catch(() => openFlatplan(_fpIssue.id)); }
else { const a = _fpArticles.find(x => x.id === id); if (a) { a.page_number = null; a.status = 'ready'; } run(db.from('articles').update({ page_number: null, status: 'ready' }).eq('id', id)).catch(() => openFlatplan(_fpIssue.id)); }
_fpPaint();
}

/* סידור אוטומטי — ממלא עמודים לפי מקום פנוי (הגדול קודם) */
async function fpAutoArrange() {
if (!['admin', 'editor'].includes(profile.role)) return;
if (_alBusyGuard()) return;
const unplaced = _fpAds.filter(a => !a.page_number && ['approved', 'placed'].includes(a.status)).sort((a, b) => _adFraction(b) - _adFraction(a));
if (!unplaced.length) { toast('אין מודעות ממתינות לשיבוץ', true); return; }
const plan = [];
for (const a of unplaced) {
const frac = _adFraction(a);
for (let p = 1; p <= _fpIssue.pages_count; p++) {
if (_pageFill(p) + frac <= 1.001) { a.page_number = p; a.status = 'placed'; plan.push({ id: a.id, page: p }); break; }
}
}
if (!plan.length) { toast('אין מקום פנוי בעמודים הקיימים', true); return; }
if (!confirm(`לשבץ אוטומטית ${plan.length} מודעות לפי מקום פנוי בעמודים?`)) {
plan.forEach(x => { const a = _fpAds.find(y => y.id === x.id); a.page_number = null; a.status = 'approved'; });
return;
}
_fpPaint();
for (const x of plan) await run(db.from('ads').update({ page_number: x.page, status: 'placed' }).eq('id', x.id));
toast(`✓ שובצו ${plan.length} מודעות`);
}

/* הדפסת/ייצוא הפלטפלן — עמוד נקי למעצב/דפוס */
/* פרסום מרוכז (אוטומציית המודעות, 01.09.2026): כל המשובצות בגיליון
מסומנות פורסמו בקריאה אחת ל-publish_issue_ads בשרת, שמריץ את route_ad
('publish') פר מודעה — יצירת החיובים זהה אחד-לאחד לכפתור הידני. */
async function fpPublishAll() {
if (profile.role !== 'admin') { toast('פרסום מרוכז — מנהל בלבד', true); return; }
if (_alBusyGuard()) return;
const placed = _fpAds.filter(a => a.status === 'placed');
if (!placed.length) { toast('אין מודעות משובצות שממתינות לפרסום'); return; }
const total = placed.reduce((s, a) => s + (Number(a.price) || 0) - (Number(a.discount) || 0), 0);
if (!confirm(`לסמן ${placed.length} מודעות כפורסמו?\nייווצרו חיובים בסך ${money(total)}.\nפעולה זו אינה ניתנת לביטול מרוכז.`)) return;
try {
const { data, error } = await db.rpc('publish_issue_ads', { p_issue_id: _fpIssue.id });
if (error) throw error;
const errs = (data && data.errors) || [];
toast(`פורסמו ${data?.published ?? 0} מודעות ✓` + (errs.length ? ` (${errs.length} נכשלו)` : ''), errs.length > 0);
if (errs.length) console.error('publish_issue_ads errors', errs);
} catch (e) { toast('שגיאה בפרסום המרוכז: ' + (e.message || e), true); }
openFlatplan(_fpIssue.id);
}

function fpPrint() {
let rows = '';
for (let p = 1; p <= _fpIssue.pages_count; p++) {
const ads = _fpAds.filter(a => a.page_number === p);
const arts = _fpArticles.filter(a => a.page_number === p);
const fill = Math.round(ads.reduce((s, a) => s + _adFraction(a), 0) * 100);
const items = [...ads.map(a => esc(a.title) + ' (' + Math.round(_adFraction(a) * 100) + '%)'), ...arts.map(a => '✍ ' + esc(a.title))].join(' · ') || '—';
rows += `<tr><td style="font-weight:700;white-space:nowrap">עמוד ${p}</td><td>${fill ? fill + '%' : ''}</td><td>${items}</td></tr>`;
}
const html = `<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>פלטפלן גיליון ${_fpIssue.issue_number}</title>
<style>body{font-family:Arial,Heebo,sans-serif;padding:22px;color:#111}h2{margin:0 0 4px}.sub{color:#555;font-size:13px;margin-bottom:10px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #cbd5e1;padding:6px 9px;font-size:13px;text-align:right;vertical-align:top}th{background:#f1f5f9}</style></head>
<body><h2>פלטפלן — גיליון ${_fpIssue.issue_number}</h2>
<div class="sub">חלוקה: ${heDate(_fpIssue.publish_date)} · ${_fpIssue.pages_count} עמודים${typeof issueTypeBadge === 'function' ? issueTypeBadge(_fpIssue.issue_type) : ''}</div>
<table><thead><tr><th style="width:70px">עמוד</th><th style="width:55px">מילוי</th><th>תוכן</th></tr></thead><tbody>${rows}</tbody></table>
<scr` + `ipt>window.onload=function(){setTimeout(function(){window.print()},250)}</scr` + `ipt></body></html>`;
const w = window.open('', '_blank');
if (!w) { toast('חלון ההדפסה נחסם — יש לאפשר חלונות קופצים', true); return; }
w.document.open(); w.document.write(html); w.document.close();
}

/* שליחת הפלטפלן ישירות לגרפיקאית במייל (דרך send-email).
כתובת הגרפיקאית נשמרת בהגדרות (graphics_email) — נשמרת בפעם הראשונה. */
let _fpPdfLibsPromise = null;
function _fpEnsurePdfLibs() {
if (window.jspdf && window.jspdf.jsPDF && window.html2canvas) return Promise.resolve();
if (_fpPdfLibsPromise) return _fpPdfLibsPromise;
const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(s); });
_fpPdfLibsPromise = Promise.all([
(window.jspdf && window.jspdf.jsPDF) ? Promise.resolve() : load('js/vendor/jspdf.umd.min.js'),
window.html2canvas ? Promise.resolve() : load('js/vendor/html2canvas.min.js?v=pro158')
]);
return _fpPdfLibsPromise;
}

async function fpEmailToGraphics() {
if (!_fpIssue) return;
const cur = (cache.settings || {}).graphics_email || '';
const entered = prompt('מייל הגרפיקאית (יישמר לפעם הבאה):', cur);
if (entered === null) return;
const to = entered.trim();
if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { toast('כתובת מייל לא תקינה', true); return; }
if (to !== cur) { try { await db.from('settings').upsert({ key: 'graphics_email', value: to }); if (cache.settings) cache.settings.graphics_email = to; } catch (e) { } }

const lines = ['עימוד — גיליון ' + _fpIssue.issue_number, 'חלוקה: ' + heDate(_fpIssue.publish_date) + ' · ' + _fpIssue.pages_count + ' עמודים', ''];
for (let p = 1; p <= _fpIssue.pages_count; p++) {
const ads = _fpAds.filter(a => a.page_number === p);
const arts = _fpArticles.filter(a => a.page_number === p);
const fill = Math.round(ads.reduce((s, a) => s + _adFraction(a), 0) * 100);
const items = [...ads.map(a => a.title + ' (' + Math.round(_adFraction(a) * 100) + '%)'), ...arts.map(a => '✍ ' + a.title)].join(' · ') || '—';
lines.push('עמוד ' + p + (fill ? ' [' + fill + '%]' : '') + ': ' + items);
}
const unplaced = _fpAds.filter(a => !a.page_number && ['approved', 'placed'].includes(a.status)).map(a => a.title).join(' · ');
if (unplaced) { lines.push(''); lines.push('ממתינים לשיבוץ: ' + unplaced); }
const body = lines.join('\n');

const tdS = 'border:1px solid #cbd5e1;padding:6px 9px;font-size:13px;text-align:right;vertical-align:top';
let rows = '';
for (let p = 1; p <= _fpIssue.pages_count; p++) {
const ads = _fpAds.filter(a => a.page_number === p);
const arts = _fpArticles.filter(a => a.page_number === p);
const fill = Math.round(ads.reduce((s, a) => s + _adFraction(a), 0) * 100);
const items = [...ads.map(a => esc(a.title) + ' (' + Math.round(_adFraction(a) * 100) + '%)'), ...arts.map(a => '✍ ' + esc(a.title))].join(' · ') || '—';
rows += `<tr><td style="${tdS};font-weight:700;white-space:nowrap">עמוד ${p}</td><td style="${tdS}">${fill ? fill + '%' : ''}</td><td style="${tdS}">${items}</td></tr>`;
}
const html = `<div style="font-family:Arial,Heebo,sans-serif;direction:rtl;text-align:right;color:#111">
<h2 style="margin:0 0 4px">עימוד — גיליון ${_fpIssue.issue_number}</h2>
<div style="color:#555;font-size:13px;margin-bottom:10px">חלוקה: ${heDate(_fpIssue.publish_date)} · ${_fpIssue.pages_count} עמודים</div>
<table style="width:100%;border-collapse:collapse">
<thead><tr><th style="${tdS};background:#f1f5f9;width:70px">עמוד</th><th style="${tdS};background:#f1f5f9;width:55px">מילוי</th><th style="${tdS};background:#f1f5f9">תוכן</th></tr></thead>
<tbody>${rows}</tbody></table>
${unplaced ? `<p style="font-size:13px;color:#b45309;margin-top:10px"><b>ממתינים לשיבוץ:</b> ${esc(unplaced)}</p>` : ''}
</div>`;

toast('מכין PDF ושולח לגרפיקאית...');
let attachments = [];
try {
await _fpEnsurePdfLibs();
const wrap = document.createElement('div');
wrap.style.cssText = 'position:fixed;left:-99999px;top:0;width:760px;background:#fff;padding:24px;box-sizing:border-box';
wrap.innerHTML = html;
document.body.appendChild(wrap);
let base64 = '';
try {
const canvas = await window.html2canvas(wrap, { scale: 2, backgroundColor: '#ffffff' });
const JsPDF = window.jspdf.jsPDF;
const pdf = new JsPDF('p', 'pt', 'a4');
const pw = pdf.internal.pageSize.getWidth();
const ph = pdf.internal.pageSize.getHeight();
const imgH = canvas.height * pw / canvas.width;
const imgData = canvas.toDataURL('image/jpeg', 0.92);
let heightLeft = imgH, position = 0;
pdf.addImage(imgData, 'JPEG', 0, position, pw, imgH);
heightLeft -= ph;
while (heightLeft > 0) { position -= ph; pdf.addPage(); pdf.addImage(imgData, 'JPEG', 0, position, pw, imgH); heightLeft -= ph; }
base64 = _commB64(new Uint8Array(pdf.output('arraybuffer')));
} finally { wrap.remove(); }
if (base64) attachments = [{ filename: 'עימוד-' + _fpIssue.issue_number + '.pdf', content: base64, contentType: 'application/pdf' }];
} catch (e) { toast('יצירת ה-PDF נכשלה — נשלח כטבלה בגוף המייל', true); }

try {
const payload = { to, subject: 'עימוד ' + _fpIssue.issue_number, body: attachments.length ? 'מצורף העימוד.' : body };
if (attachments.length) payload.attachments = attachments; else payload.html = html;
const { data, error } = await db.functions.invoke('send-email', { body: payload });
if (!error && data && data.ok) { toast('✅ העימוד נשלח ל' + to + (attachments.length ? ' (PDF מצורף)' : '')); return; }
let msg = ''; try { if (error && error.context && error.context.json) { const j = await error.context.json(); msg = j.detail || j.error || ''; } } catch (e) { }
if (!msg && data) msg = data.detail || data.error || '';
toast('השליחה נכשלה' + (msg ? ' (' + msg + ')' : ''), true);
} catch (e) { toast('שגיאה: ' + (e && e.message || e), true); }
}

function checklistToggle(id, done) {
const c = _fpChecklist.find(x => x.id === id); if (c) c.done = done;
_fpChecklistIncomplete = _fpChecklist.filter(x => !x.done).length;
run(db.from('issue_checklist').update({ done, done_by: done ? profile.id : null, done_at: done ? new Date().toISOString() : null }).eq('id', id));
toast(done ? 'סומן ✓' : 'בוטל הסימון');
}

function issueStatusChange() {
openForm('סטטוס גיליון ' + _fpIssue.issue_number, [
{ name: 'status', label: 'סטטוס', type: 'select', required: true,
options: Object.entries(STATUS.issue).map(([v, t]) => ({ v, t: t[0] })) },
{ name: 'issue_type', label: 'סוג גיליון', type: 'select', default: 'regular',
options: [{ v: 'regular', t: 'רגיל' }, { v: 'vacation', t: 'נופש' }, { v: 'extra', t: 'עלון נוסף' }] },
{ name: 'pages_count', label: 'מספר עמודים', type: 'number', required: true },
{ name: 'print_qty', label: 'כמות הדפסה', type: 'number' },
{ name: 'notes', label: 'הערות', type: 'textarea' },
], _fpIssue, async (rec) => {
if (['closed', 'published'].includes(rec.status) && (_fpWarnings.length || _fpChecklistIncomplete)) {
if (!confirm(`יש ${_fpWarnings.length} אזהרות פתוחות${_fpChecklistIncomplete ? " ו-" + _fpChecklistIncomplete + " פריטי צ'קליסט לא סומנו" : ''}.\nלסגור את הגיליון בכל זאת?`)) return;
}
await run(db.from('issues').update(rec).eq('id', _fpIssue.id));
_issues = await run(db.from('issues').select('*').order('issue_number', { ascending: false }));
toast('עודכן');
openFlatplan(_fpIssue.id);
});
}

/* מגמות — סיכום 8 גיליונות אחרונים (הכנסה ואחוז מילוי) */
async function _issuesTrends() {
const box = document.getElementById('issuesTrends'); if (!box) return;
const recent = (_issues || []).slice(0, 8);
if (!recent.length) return;
const ids = recent.map(i => i.id);
let ads;
try { ads = await run(db.from('ads').select('issue_id,page_number,price,discount,price_item_id,status').in('issue_id', ids).not('status', 'in', '("cancelled","rejected")')); }
catch (e) { return; }
const byIssue = {};
ads.forEach(a => { const o = byIssue[a.issue_id] = byIssue[a.issue_id] || { rev: 0, area: 0 }; o.rev += Number(a.price || 0) - Number(a.discount || 0); if (a.page_number) o.area += _adFraction(a); });
const rows = recent.map(i => {
const o = byIssue[i.id] || { rev: 0, area: 0 };
const fill = i.pages_count ? Math.round(o.area / i.pages_count * 100) : 0;
return `<tr><td><b>גיליון ${i.issue_number}</b></td><td>${heDate(i.publish_date)}</td>${canSeePrices() ? `<td>${money(o.rev)}</td>` : ''}<td>${o.area.toFixed(2)} עמ'</td><td>${fill}%</td></tr>`;
}).join('');
box.innerHTML = `<div class="card card-pad" style="margin-top:16px"><b>מגמות — 8 גיליונות אחרונים</b>
<div class="table-wrap" style="margin-top:8px"><table class="data"><thead><tr><th>גיליון</th><th>חלוקה</th>${canSeePrices() ? '<th>הכנסת מודעות</th>' : ''}<th>שטח מודעות</th><th>מילוי</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

/* ==================== ארכיון גיליונות ==================== */

Pages.archive = {
render: async (el) => {
const published = await run(db.from('issues').select('*').order('issue_number', { ascending: false }).limit(500));
const withPdf = published.filter(i => i.pdf_path);
const isAdmin = profile.role === 'admin';
el.innerHTML = `
<div class="page-head">
<h2>ארכיון גיליונות</h2>
${isAdmin ? `
<div class="actions">
<button class="btn btn-ghost" onclick="archiveOldIssue()">📚 העלאת גיליון ישן</button>
<select id="archIssue" style="width:auto">
${published.map(i => `<option value="${i.id}">גיליון ${i.issue_number}</option>`).join('')}
</select>
<input type="file" id="archFile" accept=".pdf" class="hidden" onchange="archiveUpload()">
<button class="btn" onclick="document.getElementById('archFile').click()">⬆ העלאת PDF</button>
</div>` : ''}
</div>
<p class="muted" style="margin-bottom:12px;font-size:.85rem">
לגיליון קיים: בחר גיליון ולחץ "העלאת PDF". לגיליונות היסטוריים שלפני המערכת: "העלאת גיליון ישן" —
נותנים מספר ותאריך, והגיליון נכנס לארכיון.</p>
${isAdmin ? (() => {
const on = String((cache.settings || {}).public_archive_enabled || '0') === '1';
const url = location.href.replace(/index\.html.*$/, '').replace(/\/$/, '') + '/portal/archive.html';
return `<div class="card card-pad" style="margin-bottom:14px;border-right:4px solid ${on ? 'var(--ok)' : 'var(--line)'}">
<b>🌍 ארכיון ציבורי</b>
<p class="muted" style="font-size:.82rem">דף פתוח לקהל עם גיליונות שפורסמו (רק כאלה שיש להם PDF). כבוי — הדף והקבצים חסומים לגמרי.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:6px;cursor:pointer">
<input type="checkbox" ${on ? 'checked' : ''} onchange="archivePublicToggle(this.checked)" style="width:18px;height:18px">
הארכיון הציבורי פעיל
</label>
${on ? `<div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
<input readonly value="${esc(url)}" dir="ltr" style="font-size:.78rem;flex:1;min-width:220px" onclick="this.select()">
<button class="btn btn-sm btn-ghost" onclick="navigator.clipboard.writeText('${esc(url)}').then(()=>toast('הקישור הועתק'))">העתקה</button>
<a class="btn btn-sm btn-ghost" href="${esc(url)}" target="_blank" rel="noopener">פתיחה</a>
</div>` : ''}
</div>`;
})() : ''}
<div class="card" id="archTable"></div>`;
const mailOn = String((cache.settings || {}).issue_mail_enabled || '0') === '1';
renderTable(document.getElementById('archTable'), withPdf, [
{ h: 'גיליון', f: r => `<b>גיליון ${r.issue_number}</b>` },
{ h: 'תאריך', f: r => heDate(r.publish_date) },
...(isAdmin && mailOn ? [{ h: 'דיוור', f: r => {
  const sent = r.emailed_at ? `<div class="muted" style="font-size:.76rem">נשלח ${heDateTime(r.emailed_at)}${r.email_log && Array.isArray(r.email_log.sent) ? ' · ' + r.email_log.sent.length + ' נמענים' : ''}${r.email_log && Array.isArray(r.email_log.failed) && r.email_log.failed.length ? ' · ⚠ ' + r.email_log.failed.length + ' נכשלו' : ''}</div>` : '';
  return sent + `<button class="btn btn-sm btn-ghost" onclick="issueMailSend(${r.id})">📧 ${r.emailed_at ? 'שליחה חוזרת' : 'שליחה לתפוצה'}</button>`;
} }] : []),
{ h: '', f: r => `<button class="btn btn-sm btn-ghost" onclick="archiveOpen('${esc(r.pdf_path)}')">📖 פתיחה</button>` },
], { empty: 'אין עדיין גיליונות בארכיון — העלה את ה-PDF הראשון' });
}
};

/* העלאת PDF לגיליון קיים */
async function archiveUpload() {
const file = document.getElementById('archFile').files[0];
const issueId = Number(document.getElementById('archIssue').value);
if (!file) return;
// מספר הגיליון חייב להגיע מהרשומה עצמה — cache.issues מחזיק רק 30 גיליונות
// אחרונים; נפילה ל-id יצרה שם קובץ שמתנגש עם issue_number של גיליון אחר
// ודורסת (upsert) את ה-PDF שלו בארכיון
let issue = cache.issues.find(i => i.id === issueId);
if (!issue) { try { issue = await run(db.from('issues').select('id,issue_number').eq('id', issueId).single()); } catch (e) { } }
if (!issue || !issue.issue_number) { toast('לא אותר מספר הגיליון — רענן ונסה שוב', true); return; }
const path = `issue_${issue.issue_number}.pdf`;
const { error } = await db.storage.from('issues-archive').upload(path, file, { upsert: true });
if (error) { toast('שגיאה: ' + error.message, true); return; }
await run(db.from('issues').update({ pdf_path: path }).eq('id', issueId));
toast('הגיליון נשמר בארכיון');
openPage('archive');
}

/* ---------- גיליון היסטורי: מספר + תאריך + PDF במסך אחד ---------- */
function archiveOldIssue() {
document.getElementById('viewModal').innerHTML = `
<h3>📚 העלאת גיליון ישן לארכיון</h3>
<div class="grid2">
<div class="field"><label>מספר הגיליון *</label><input id="oldNum" type="number" dir="ltr"></div>
<div class="field"><label>תאריך היציאה (בערך) *</label><input id="oldDate" type="date"></div>
</div>
<div class="field"><label>קובץ ה-PDF של הגיליון *</label><input id="oldPdf" type="file" accept=".pdf"></div>
<div class="m-actions">
<button class="btn" onclick="archiveOldSave()">שמירה בארכיון</button>
<button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">ביטול</button>
</div>`;
document.getElementById('viewBack').classList.add('open');
}

async function archiveOldSave() {
const num = Number(document.getElementById('oldNum').value);
const date = document.getElementById('oldDate').value;
const file = document.getElementById('oldPdf').files[0];
if (!num || !date || !file) { toast('נא למלא מספר, תאריך ולבחור קובץ', true); return; }

const dup = await run(db.from('issues').select('id').eq('issue_number', num));
if (dup.length) { toast('מספר גיליון ' + num + ' כבר קיים במערכת', true); return; }

// העלאת הקובץ קודם — אם נכשלת, לא נוצרת רשומה מיותמת
const path = `issue_${num}.pdf`;
const { error } = await db.storage.from('issues-archive').upload(path, file, { upsert: true });
if (error) { toast('שגיאה בהעלאה: ' + error.message, true); return; }

await run(db.from('issues').insert({
issue_number: num, publish_date: date, status: 'published',
pdf_path: path, notes: 'גיליון היסטורי — הועלה לארכיון',
}));
await refreshCache();
document.getElementById('viewBack').classList.remove('open');
toast('✓ גיליון ' + num + ' נשמר בארכיון');
openPage('archive');
}

/* ==================== דיוור הגליון לרשימת תפוצה ==================== */
/* נמענים: מפרסמי הגיליון + לקוחות שסומנו customers.mailing_list.
   השליחה עצמה בפונקציית send-issue (Edge) — כאן רק אישור, הפעלה ומעקב. */

async function issueMailSend(issueId) {
  toast('בודק נמענים...');
  const { data: dry, error: dryErr } = await db.functions.invoke('send-issue', { body: { issue_id: issueId, dry_run: true } });
  if (dryErr || !dry || !dry.ok) { toast('שגיאה: ' + ((dry && dry.error) || (dryErr && dryErr.message) || 'לא ידוע'), true); return; }
  if (!dry.recipients) { toast('אין נמענים עם כתובת מייל — סמן לקוחות "רשימת תפוצה" בטופס הלקוח', true); return; }
  let q = 'לשלוח את גיליון ' + dry.issue + ' במייל ל-' + dry.recipients + ' נמענים?';
  if (dry.already_sent) q = '⚠️ הגיליון כבר נשלח ב-' + heDateTime(dry.already_sent) + '.\nלשלוח שוב ל-' + dry.recipients + ' נמענים?';
  if (!confirm(q)) return;
  toast('שולח... שליחה לכל הרשימה יכולה לקחת כמה דקות');
  const { data, error } = await db.functions.invoke('send-issue', { body: { issue_id: issueId } });
  if (error || !data || !data.ok) { toast('שגיאה בשליחה: ' + ((data && data.error) || (error && error.message) || 'לא ידוע'), true); return; }
  toast('✓ הגיליון נשלח ל-' + data.sent + ' נמענים' + (data.failed ? ' · ⚠ ' + data.failed + ' נכשלו' : ''));
  openPage('archive');
}

async function issueMailToggle(on) {
  await run(db.from('settings').upsert({ key: 'issue_mail_enabled', value: on ? '1' : '0' }));
  cache.settings.issue_mail_enabled = on ? '1' : '0';
  toast(on ? 'דיוור הגליון הופעל — כפתור השליחה בעמוד הארכיון' : 'דיוור הגליון כובה');
}

async function issueMailTmplSave() {
  const s = (document.getElementById('imSubj') || {}).value || '';
  const b = (document.getElementById('imBody') || {}).value || '';
  await run(db.from('settings').upsert([
    { key: 'issue_mail_subject', value: s.trim() },
    { key: 'issue_mail_body', value: b.trim() },
  ]));
  cache.settings.issue_mail_subject = s.trim();
  cache.settings.issue_mail_body = b.trim();
  toast('נוסח הדיוור נשמר');
}

async function issueMailTest() {
  const to = prompt('לאיזו כתובת לשלוח מייל בדיקה?', (typeof profile !== 'undefined' && profile.email) || '');
  if (!to) return;
  toast('שולח מייל בדיקה...');
  const { data, error } = await db.functions.invoke('send-issue', { body: { test_to: to } });
  if (error || !data || !data.ok) { toast('הבדיקה נכשלה: ' + ((data && data.error) || (error && error.message) || 'לא ידוע'), true); return; }
  toast('✓ מייל הבדיקה נשלח ל-' + to);
}

/* כרטיס הגדרות "📧 דיוור הגליון" — מוזרק למסך ההגדרות */
(function () {
  const orig = Pages.settings && Pages.settings.render;
  if (orig && !orig._issueMailWrapped) {
    const wrapped = async function (el) {
      const r = await orig.apply(this, arguments);
      try {
        const st = cache.settings || {};
        const on = String(st.issue_mail_enabled || '0') === '1';
        const card = document.createElement('div');
        card.className = 'card card-pad';
        card.innerHTML = `
        <b>📧 דיוור הגליון</b>
        <p class="muted" style="font-size:.82rem">שליחת ה-PDF של הגיליון במייל בלחיצה אחת (מעמוד הארכיון).
        נמענים: מפרסמי אותו גיליון + כל לקוח שסומן "רשימת תפוצה" בטופס הלקוח.
        דורש את סודות ה-Gmail‏ (GMAIL_USER + GMAIL_APP_PASSWORD) ב-Supabase → Edge Functions → Secrets.</p>
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
          <input type="checkbox" ${on ? 'checked' : ''} onchange="issueMailToggle(this.checked)" style="width:18px;height:18px">
          דיוור הגליון פעיל
        </label>
        <div class="field" style="margin-top:10px"><label>נושא המייל ([מספר] = מספר הגיליון)</label>
          <input id="imSubj" value="${esc(st.issue_mail_subject || '')}" placeholder="@@PAPER_NAME@@ — גיליון [מספר]"></div>
        <div class="field"><label>גוף המייל ([שם הלקוח] = שם הנמען)</label>
          <textarea id="imBody" rows="3" placeholder="שלום [שם הלקוח],&#10;מצורף הגיליון החדש של @@PAPER_NAME@@. קריאה נעימה!">${esc(st.issue_mail_body || '')}</textarea></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm" onclick="issueMailTmplSave()">שמירת נוסח</button>
          <button class="btn btn-sm btn-ghost" onclick="issueMailTest()">✉ מייל בדיקה</button>
        </div>`;
        const anchor = el.querySelector('#activityLog');
        const anchorCard = anchor ? anchor.closest('.card') : null;
        if (anchorCard) el.insertBefore(card, anchorCard); else el.appendChild(card);
      } catch (e) { console.error('issue-mail settings card', e); }
      return r;
    };
    wrapped._issueMailWrapped = true;
    Pages.settings.render = wrapped;
  }
})();

async function archiveOpen(path) {
const { data, error } = await db.storage.from('issues-archive').createSignedUrl(path, 600);
if (error) { toast('שגיאה: ' + error.message, true); return; }
window.open(data.signedUrl, '_blank');
}

/* ============================================================
   לוח שנה עברי בתכנון גיליונות (פיצ'ר #18)
   ------------------------------------------------------------
   נשען על לוח השנה העברי המובנה בדפדפן (Intl, ca-hebrew) — בלי
   שום ספרייה חיצונית. מזהה חגים ומועדים לפי התאריך העברי, מסמן
   גיליונות סמוכים לחג ומתריע על דדליין שנופל על חג/ערב חג.
   ============================================================ */

const _HEB_HE = new Intl.DateTimeFormat('he-u-ca-hebrew', { day: 'numeric', month: 'long' });
const _HEB_EN = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long' });

function hebDateStr(d) {
  try { return _HEB_HE.format(d instanceof Date ? d : new Date(d + 'T12:00:00')); } catch (e) { return ''; }
}
function _hebParts(d) {
  try {
    const parts = _HEB_EN.formatToParts(d instanceof Date ? d : new Date(d + 'T12:00:00'));
    const get = t => (parts.find(p => p.type === t) || {}).value || '';
    return { day: Number(get('day')), month: get('month') };
  } catch (e) { return null; }
}

/* חגים ומועדים לפי תאריך עברי. 'Adar' תופס גם אדר ב' בשנה מעוברת. */
function hebHolidayOn(d) {
  const h = _hebParts(d); if (!h) return null;
  const m = h.month, day = h.day;
  const inM = (name, from, to) => m === name && day >= from && day <= (to || from);
  if (inM('Elul', 29)) return 'ערב ראש השנה';
  if (inM('Tishri', 1, 2)) return 'ראש השנה';
  if (inM('Tishri', 9)) return 'ערב יום כיפור';
  if (inM('Tishri', 10)) return 'יום כיפור';
  if (inM('Tishri', 14)) return 'ערב סוכות';
  if (inM('Tishri', 15, 21)) return day === 21 ? 'הושענא רבה' : 'סוכות';
  if (inM('Tishri', 22)) return 'שמחת תורה';
  if (inM('Kislev', 25, 30) || inM('Tevet', 1, 2)) return 'חנוכה';
  if (inM('Shevat', 15)) return 'ט"ו בשבט';
  if ((m === 'Adar' || m === 'Adar II') && day === 13) return 'תענית אסתר';
  if ((m === 'Adar' || m === 'Adar II') && day === 14) return 'פורים';
  if ((m === 'Adar' || m === 'Adar II') && day === 15) return 'שושן פורים';
  if (inM('Nisan', 14)) return 'ערב פסח';
  if (inM('Nisan', 15, 21)) return day === 21 ? 'שביעי של פסח' : 'פסח';
  if (inM('Iyar', 18)) return 'ל"ג בעומר';
  if (inM('Sivan', 5)) return 'ערב שבועות';
  if (inM('Sivan', 6)) return 'שבועות';
  if (inM('Av', 9)) return 'תשעה באב';
  if (inM('Av', 15)) return 'ט"ו באב';
  return null;
}

/* החג הקרוב בטווח ±days סביב תאריך (לסימון "גיליון סמוך לחג") */
function hebHolidayNear(dateStr, days) {
  if (!dateStr) return null;
  const base = new Date(dateStr + 'T12:00:00');
  if (isNaN(base)) return null;
  const span = days == null ? 3 : days;
  for (let off = 0; off <= span; off++) {
    for (const sign of (off === 0 ? [0] : [-1, 1])) {
      const d = new Date(base); d.setDate(d.getDate() + off * (sign || 1));
      const name = hebHolidayOn(d);
      if (name) return { name, offset: off * (sign || 1) };
    }
  }
  return null;
}

/* תא תאריך עם התאריך העברי + תגית חג */
function hebIssueDateCell(dateStr) {
  if (!dateStr) return '—';
  const hol = hebHolidayNear(dateStr, 3);
  return heDate(dateStr) +
    `<div style="font-size:.72rem;color:var(--muted,#6b7280)">${esc(hebDateStr(dateStr))}</div>` +
    (hol ? `<span class="pill gold" style="font-size:.68rem" title="${hol.offset === 0 ? 'ביום החלוקה' : Math.abs(hol.offset) + ' ימים ' + (hol.offset > 0 ? 'אחרי' : 'לפני')}">🕎 ${esc(hol.name)}</span>` : '');
}

/* אזהרת דדליין שנופל על חג/ערב חג — הצעה להקדים */
function hebDeadlineWarn(deadline) {
  if (!deadline) return '';
  const dOnly = String(deadline).slice(0, 10);
  const hol = hebHolidayOn(dOnly);
  if (!hol) return '';
  return ` <span style="color:#b45309;font-weight:700" title="הדדליין נופל על ${esc(hol)} — שקול להקדים">⚠ ${esc(hol)}</span>`;
}

/* באנר גיליונות-חג קרובים — לראש עמוד הגיליונות */
function hebHolidayBanner(issues) {
  try {
    const T = today();
    const soon = (issues || []).filter(i => (i.publish_date || '') >= T && !['closed', 'published'].includes(i.status))
      .map(i => ({ i, hol: hebHolidayNear(i.publish_date, 3) }))
      .filter(x => x.hol).slice(0, 4);
    if (!soon.length) return '';
    return `<div class="card card-pad" style="border-right:4px solid #b45309;margin-bottom:14px">
      <b style="color:#b45309">🕎 גיליונות חג קרובים:</b>
      <span style="font-size:.9rem"> ${soon.map(x => `גיליון ${x.i.issue_number} — ${esc(x.hol.name)}${hebHolidayOn(String(x.i.ads_deadline || '').slice(0, 10)) ? ' (הדדליין על החג! ⚠)' : ''}`).join(' · ')}</span>
      <span class="muted" style="font-size:.8rem"> — שקול להקדים דדליינים ולתגבר מכירות.</span>
    </div>`;
  } catch (e) { return ''; }
}

/* מתג הארכיון הציבורי (פיצ'ר #20) — נאכף גם ב-DB (RPC + מדיניות storage) */
async function archivePublicToggle(on) {
  await run(db.from('settings').upsert({ key: 'public_archive_enabled', value: on ? '1' : '0' }));
  cache.settings.public_archive_enabled = on ? '1' : '0';
  toast(on ? '🌍 הארכיון הציבורי הופעל' : 'הארכיון הציבורי כובה — הדף והקבצים חסומים');
  openPage('archive');
}

/* ============================================================
   סוגי גיליון מיוחדים (פיצ'ר #21)
   ------------------------------------------------------------
   רגיל / נופש / עלון נוסף. משפיע על: תצוגה בתכנון (תגית), סימון
   בשורת החיוב, והצעת המחיר ממחירון בהכנסת מודעה (מכפיל אחוז
   פר סוג, ברירת מחדל 100% = ללא שינוי). שום מחיר קיים לא משתנה.
   ============================================================ */

const ISSUE_TYPE_HE = { regular: 'רגיל', vacation: 'נופש', extra: 'עלון נוסף' };

function issueTypeBadge(t) {
  if (!t || t === 'regular') return '';
  return ` <span class="pill ${t === 'vacation' ? 'gold' : 'blue'}" style="font-size:.7rem">${ISSUE_TYPE_HE[t] || t}</span>`;
}

/* מכפיל התמחור של סוג הגיליון (אחוז; 100 = ללא שינוי) */
function issueTypePct(t) {
  if (!t || t === 'regular') return 100;
  const v = Number((cache.settings || {})['issue_type_pct_' + t]);
  return (Number.isFinite(v) && v > 0) ? v : 100;
}

/* כרטיס הגדרות — מכפילי המחיר לסוגי הגיליון (מנהל) */
function issueTypesCard() {
  const s = cache.settings || {};
  const val = k => { const v = Number(s[k]); return (Number.isFinite(v) && v > 0) ? v : 100; };
  return `
<div class="card card-pad">
<b>סוגי גיליון מיוחדים 🗞️</b>
<p class="muted" style="font-size:.82rem">סוג הגיליון נקבע בפלטפלן (כפתור הסטטוס). המכפיל משפיע רק על הצעת המחיר ממחירון בהכנסת מודעה חדשה לגיליון מהסוג — 100% = ללא שינוי. מחירים קיימים לא משתנים.</p>
<div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px">
<span class="field" style="margin:0">גיליון נופש — % מהמחירון:
<input id="setItpVac" type="number" min="1" value="${val('issue_type_pct_vacation')}" dir="ltr" style="width:80px"></span>
<span class="field" style="margin:0">עלון נוסף — % מהמחירון:
<input id="setItpExt" type="number" min="1" value="${val('issue_type_pct_extra')}" dir="ltr" style="width:80px"></span>
<button class="btn btn-sm" onclick="issueTypesSave()">שמירה</button>
</div>
</div>`;
}

async function issueTypesSave() {
  const vac = Number(document.getElementById('setItpVac')?.value);
  const ext = Number(document.getElementById('setItpExt')?.value);
  if (!(vac > 0) || !(ext > 0)) { toast('אחוז לא תקין', true); return; }
  await run(db.from('settings').upsert({ key: 'issue_type_pct_vacation', value: String(Math.round(vac)) }));
  await run(db.from('settings').upsert({ key: 'issue_type_pct_extra', value: String(Math.round(ext)) }));
  cache.settings.issue_type_pct_vacation = String(Math.round(vac));
  cache.settings.issue_type_pct_extra = String(Math.round(ext));
  toast('מכפילי סוגי הגיליון נשמרו');
}

/* ============================================================
   תזכורת "סגירת גיליון" למפרסמים קבועים (פיצ'ר #17)
   ------------------------------------------------------------
   כשהמתג settings.issue_reminders_enabled דלוק והדדליין של הגיליון
   הקרוב בתוך יומיים — באנר בעמוד הגיליונות שפותח סבב תזכורות:
   רשימת המפרסמים הקבועים עם הודעת וואטסאפ מוכנה ("מפרסמים השבוע?").
   שליחה בלחיצה פר לקוח (wa.me) — לא שליחה אוטומטית עיוורת. מי
   שנשלח מסומן ✓ (נשמר פר גיליון) ונרשם ביומן הלקוח.
   ============================================================ */

function _irOn() { return String((cache.settings || {}).issue_reminders_enabled || '0') === '1'; }
function _irSentKey(issueId) { return 'issue_rem_sent_' + issueId; }
function _irSent(issueId) { try { return JSON.parse((cache.settings || {})[_irSentKey(issueId)] || '[]'); } catch (e) { return []; } }

/* הגיליון הקרוב שדדליין המודעות שלו בתוך יומיים */
function _irUpcomingIssue() {
  const now = Date.now(), max = now + 2 * 86400000;
  return (_issues || []).filter(i => {
    if (!i.ads_deadline || ['closed', 'published'].includes(i.status)) return false;
    const t = new Date(i.ads_deadline).getTime();
    return !isNaN(t) && t > now && t <= max;
  }).sort((a, b) => String(a.ads_deadline).localeCompare(String(b.ads_deadline)))[0] || null;
}

function issueRemindersBanner() {
  if (!_irOn() || !['admin', 'sales'].includes(profile.role)) return '';
  const iss = _irUpcomingIssue();
  if (!iss) return '';
  const regs = (cache.customers || []).filter(c => c.regular_advertiser);
  if (!regs.length) return '';
  const sent = _irSent(iss.id).length;
  return `<div class="card card-pad" style="border-right:4px solid var(--brand,#333);margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
    <span>📣 <b>גיליון ${iss.issue_number} נסגר ${heDateTime(iss.ads_deadline)}</b> — ${regs.length} מפרסמים קבועים${sent ? ` · נשלחו ${sent}` : ''}</span>
    <button class="btn btn-sm" onclick="issueRemindersOpen(${iss.id})">💬 סבב תזכורות "מפרסמים השבוע?"</button>
  </div>`;
}

async function issueRemindersOpen(issueId) {
  const iss = (_issues || []).find(i => i.id === issueId) || (cache.issues || []).find(i => i.id === issueId);
  if (!iss) { toast('גיליון לא נמצא', true); return; }
  const regs = (cache.customers || []).filter(c => c.regular_advertiser)
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'he'));
  if (!regs.length) { toast('אין לקוחות המסומנים "מפרסם קבוע" — מסמנים בטופס הלקוח', true); return; }
  const sent = new Set(_irSent(issueId));
  const msgFor = c => `שלום ${c.name || ''}, כאן @@PAPER_NAME@@ 😊\n` +
    `גיליון ${iss.issue_number} נסגר ${heDateTime(iss.ads_deadline)} — מפרסמים השבוע?\n` +
    `נשמח לשריין לך מקום. לתיאום: @@PAPER_PHONE@@`;
  const rows = regs.map(c => {
    const raw = String(c.whatsapp || c.phone || '').replace(/\D/g, '');
    let intl = raw; if (intl.startsWith('0')) intl = '972' + intl.slice(1); else if (intl && !intl.startsWith('972')) intl = '972' + intl;
    const done = sent.has(c.id);
    return `<tr id="irRow${c.id}" style="${done ? 'opacity:.55' : ''}">
      <td><b>${esc(c.name)}</b></td>
      <td dir="ltr">${esc(c.phone || c.whatsapp || '—')}</td>
      <td>${done ? '<span class="pill green">נשלח ✓</span>' : (intl
        ? `<button class="btn btn-sm" onclick="issueReminderSend(${issueId}, ${c.id}, '${intl}')">💬 שלח תזכורת</button>`
        : '<span class="muted">אין טלפון</span>')}</td>
    </tr>`;
  }).join('');
  document.getElementById('viewModal').innerHTML = `
    <h3>📣 תזכורות סגירה — גיליון ${iss.issue_number}</h3>
    <p class="muted" style="font-size:.85rem">דדליין: ${heDateTime(iss.ads_deadline)} · כל לחיצה פותחת וואטסאפ עם ההודעה מוכנה — אתה רק שולח. נרשם ביומן הלקוח.</p>
    <div class="table-wrap" style="margin-top:8px"><table class="data">
      <thead><tr><th>מפרסם קבוע</th><th>טלפון</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="m-actions" style="margin-top:12px">
      <button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button>
    </div>`;
  document.getElementById('viewBack').classList.add('open');
  window._irCtx = { issueId, msgFor: Object.fromEntries(regs.map(c => [c.id, msgFor(c)])) };
}

async function issueReminderSend(issueId, customerId, intl) {
  const ctx = window._irCtx || {};
  const msg = (ctx.msgFor || {})[customerId] || '';
  window.open('https://wa.me/' + intl + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
  const key = _irSentKey(issueId);
  const arr = _irSent(issueId);
  if (!arr.includes(customerId)) arr.push(customerId);
  try {
    await db.from('settings').upsert({ key, value: JSON.stringify(arr) });
    cache.settings[key] = JSON.stringify(arr);
  } catch (e) { }
  try { await addInteraction('customer', customerId, '📣 נשלחה תזכורת סגירת גיליון (וואטסאפ)'); } catch (e) { }
  const row = document.getElementById('irRow' + customerId);
  if (row) { row.style.opacity = '.55'; row.lastElementChild.innerHTML = '<span class="pill green">נשלח ✓</span>'; }
}

/* כרטיס הגדרות — מתג התזכורות */
function issueRemindersCard() {
  const on = _irOn();
  return `
<div class="card card-pad">
<b>תזכורות סגירת גיליון 📣</b>
<p class="muted" style="font-size:.82rem">יומיים לפני דדליין המודעות מופיע בעמוד הגיליונות סבב תזכורות למפרסמים הקבועים — הודעת "מפרסמים השבוע?" מוכנה לשליחה בוואטסאפ, לחיצה פר לקוח. מסמנים "מפרסם קבוע" בטופס הלקוח.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" ${on ? 'checked' : ''} onchange="issueRemindersToggle(this.checked)" style="width:18px;height:18px">
תזכורות סגירה פעילות במופע הזה
</label>
</div>`;
}

async function issueRemindersToggle(on) {
  await run(db.from('settings').upsert({ key: 'issue_reminders_enabled', value: on ? '1' : '0' }));
  cache.settings.issue_reminders_enabled = on ? '1' : '0';
  toast(on ? 'תזכורות הסגירה הופעלו' : 'תזכורות הסגירה כובו');
}


/* ============================================================
   מייל תזכורת שבועי אוטומטי ללקוח (15.12.2026)
   ------------------------------------------------------------
   לקוח שסומן "תזכורת שבועית במייל" (טופס הלקוח) מקבל פעם בשבוע,
   ביום ובשעה שלו (או ברירת המחדל כאן — שלישי 20:00), מייל מתיבת
   העיתון שמבקש עדכון לגבי המודעות של השבוע. השליחה עצמה בשרת:
   Edge Function ‏weekly-reminders (cron פעם בשעה) ← send-email.
   הכרטיס כאן: מתג ראשי, ברירת מחדל ליום/שעה, עריכת הנוסח, רשימת
   המנויים ומייל בדיקה. נוסחי ברירת המחדל זהים לאלה שבפונקציה.
   ============================================================ */
const WR_DEFAULT_TIME = 'שלישי 20:00';
const WR_DEFAULT_SUBJECT = 'נשמח לעדכון לגבי המודעות של השבוע — @@PAPER_NAME@@';
const WR_DEFAULT_BODY = 'שלום {name},\n\nמקווים שהשבוע עובר עליך טוב.\nאנחנו כבר מתחילים לעבוד על {issue}, ונשמח לעדכון ממך לגבי המודעות של השבוע: יש מודעה חדשה, שינוי במודעה הקיימת, או שהשבוע מדלגים?\nסגירת המודעות: {deadline}\n\nאפשר פשוט להשיב למייל הזה, ואנחנו נדאג לכל השאר.\n\nתודה רבה ושבוע טוב,\n{sign}';
const WR_DEFAULT_SIGN = 'הצוות של @@PAPER_NAME@@';

function _wrOn() { return String((cache.settings || {}).weekly_reminder_enabled || '0') === '1'; }

function weeklyReminderCard() {
  const s = cache.settings || {};
  const me = (typeof session !== 'undefined' && session && session.user && session.user.email) || '';
  return `
<div class="card card-pad">
<b>📧 מייל תזכורת שבועי ללקוח</b>
<p class="muted" style="font-size:.82rem">לקוחות שסימנת בטופס הלקוח "תזכורת שבועית במייל" מקבלים פעם בשבוע, מתיבת העיתון, מייל שמבקש עדכון לגבי המודעות של השבוע. הם פשוט משיבים למייל. אפשר לקבוע ללקוח יום ושעה משלו בטופס שלו.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" ${_wrOn() ? 'checked' : ''} onchange="weeklyReminderToggle(this.checked)" style="width:18px;height:18px">
שליחה אוטומטית פעילה במופע הזה
</label>
<div class="grid2" style="margin-top:10px">
<div class="field"><label>יום ושעה כברירת מחדל (שעון ישראל)</label>
<input id="wrTime" value="${esc(s.weekly_reminder_time || WR_DEFAULT_TIME)}" placeholder="שלישי 20:00"></div>
<div class="field"><label>חתימה</label>
<input id="wrSign" value="${esc(s.weekly_reminder_sign || WR_DEFAULT_SIGN)}"></div>
</div>
<div class="field"><label>נושא</label>
<input id="wrSubject" value="${esc(s.weekly_reminder_subject || WR_DEFAULT_SUBJECT)}"></div>
<div class="field"><label>נוסח המייל</label>
<textarea id="wrBody" rows="10">${esc(s.weekly_reminder_body || WR_DEFAULT_BODY)}</textarea></div>
<p class="muted" style="font-size:.78rem">משתנים: {name} שם הלקוח או איש הקשר · {issue} הגיליון הקרוב · {deadline} סגירת המודעות · {sign} החתימה. שורה שהמשתנה בה ריק (למשל אין דדליין) יורדת מהמייל.</p>
<div class="m-actions" style="margin-top:8px;flex-wrap:wrap">
<button class="btn btn-sm" onclick="weeklyReminderSave()">שמירה</button>
<button class="btn btn-sm btn-ghost" onclick="weeklyReminderList(this)">👥 מי מקבל ומתי</button>
<input id="wrTestTo" dir="ltr" value="${esc(me)}" placeholder="כתובת לבדיקה" style="max-width:220px">
<button class="btn btn-sm btn-ghost" onclick="weeklyReminderTest(this)">✉️ שליחת מייל בדיקה</button>
</div>
<div id="wrList" style="margin-top:8px"></div>
<p class="muted" style="font-size:.78rem;margin-top:6px">דורש הרצת המיגרציות 2026-12-15_weekly_reminders.sql ו-2026-12-16_weekly_reminder_email.sql ותזמון הפונקציה weekly-reminders פעם בשעה (Supabase → Cron, כמו committee-digest). לא נשלח בשבת, ולא פעמיים לאותו לקוח באותו יום. כל מייל נרשם ביומן הלקוח.</p>
</div>`;
}

async function weeklyReminderToggle(on) {
  await run(db.from('settings').upsert({ key: 'weekly_reminder_enabled', value: on ? '1' : '0' }));
  cache.settings.weekly_reminder_enabled = on ? '1' : '0';
  toast(on ? 'התזכורת השבועית הופעלה' : 'התזכורת השבועית כובתה');
}

async function weeklyReminderSave() {
  const v = id => (document.getElementById(id)?.value || '').trim();
  const time = v('wrTime');
  if (time && !_wrParseSlot(time)) { toast('יום ושעה לא תקינים — למשל "שלישי 20:00"', true); return; }
  // ערך זהה לברירת המחדל נשמר ריק, כדי ששיפור עתידי בנוסח ברירת המחדל יגיע גם לכאן
  const keep = (val, def) => (val === def ? '' : val);
  const updates = [
    { key: 'weekly_reminder_time', value: time || WR_DEFAULT_TIME },
    { key: 'weekly_reminder_sign', value: keep(v('wrSign'), WR_DEFAULT_SIGN) },
    { key: 'weekly_reminder_subject', value: keep(v('wrSubject'), WR_DEFAULT_SUBJECT) },
    { key: 'weekly_reminder_body', value: keep((document.getElementById('wrBody')?.value || '').replace(/\r/g, '').trim(), WR_DEFAULT_BODY) },
  ];
  for (const u of updates) { await run(db.from('settings').upsert(u)); cache.settings[u.key] = u.value; }
  toast('נשמר');
}

/* "שלישי 20:00" / "יום שלישי 20:00" → {day, hour}; לא תקין → null (זהה לפונקציה) */
function _wrParseSlot(s) {
  const days = { 'ראשון': 0, 'שני': 1, 'שלישי': 2, 'רביעי': 3, 'חמישי': 4, 'שישי': 5, 'שבת': 6 };
  const m = String(s || '').trim().replace(/^יום\s+/, '').match(/^(\S+)\s+(\d{1,2})(?::(\d{2}))?$/);
  if (!m || !(m[1] in days)) return null;
  const hour = Number(m[2]);
  return hour <= 23 ? { day: days[m[1]], hour } : null;
}

async function weeklyReminderList(btn) {
  const box = document.getElementById('wrList');
  if (btn) btn.disabled = true;
  try {
    const { data, error } = await db.functions.invoke('weekly-reminders', { body: { dry: true } });
    if (error) throw error;
    if (!data?.ok) throw new Error(data?.error || 'שגיאה');
    const subs = data.subscribers || [];
    box.innerHTML = subs.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>לקוח</th><th>מייל</th><th>מתי</th><th>נשלח לאחרונה</th></tr></thead><tbody>
      ${subs.map(c => `<tr style="cursor:pointer" onclick="openCustomerCard(${c.id})"><td><b>${esc(c.name)}</b></td>
        <td dir="ltr">${c.email ? esc(c.email) : '<span style="color:#b91c1c">אין מייל</span>'}</td>
        <td>${esc(c.slot)}</td><td>${c.last_at ? heDateTime(c.last_at) : '—'}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="muted" style="font-size:.78rem">${data.enabled ? '' : '⚠️ המתג הראשי כבוי — שום מייל לא יוצא. '}הגיליון שייכנס למייל: ${esc(data.issue)}${data.deadline ? ' · סגירה ' + esc(data.deadline) : ''}</p>`
      : '<p class="muted">עוד לא סומן אף לקוח. מסמנים "תזכורת שבועית במייל" בטופס הלקוח.</p>';
  } catch (e) { box.innerHTML = `<p style="color:#b91c1c">לא הצלחתי לטעון: ${esc(e.message || e)}</p>`; }
  if (btn) btn.disabled = false;
}

async function weeklyReminderTest(btn) {
  const to = (document.getElementById('wrTestTo')?.value || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { toast('צריך כתובת מייל לבדיקה', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  try {
    await weeklyReminderSave();
    const { data, error } = await db.functions.invoke('weekly-reminders', { body: { test_to: to } });
    if (error) throw error;
    if (data?.ok) toast('מייל בדיקה נשלח ל-' + to);
    else toast('לא נשלח: ' + (data?.error || 'שגיאה'), true);
  } catch (e) { toast('שגיאה בשליחה: ' + (e.message || e), true); }
  if (btn) { btn.disabled = false; btn.textContent = '✉️ שליחת מייל בדיקה'; }
}


/* ============================================================
   מודעות מערכת קבועות (🔁)
   ------------------------------------------------------------
   רשימה בטבלת recurring_ads: מודעות מערכת (תורנויות, זמנים, טורים
   קבועים) שנכנסות אוטומטית לכל גיליון פתוח, פעם אחת לכל גיליון.
   - סטטית (static):   אותו קובץ בכל גיליון — נכנסת מאושרת (או
                        משובצת, אם הוגדר עמוד קבוע) עם הקובץ השמור.
   - מתעדכנת (updating): צריך קובץ חדש כל גיליון — נכנסת כ"ממתינה"
                        ומופיעה בבאנר תזכורת עם העלאה ישירה; העלאת
                        קובץ מאשרת אותה לשיבוץ.
   ההזרעה רצה בכניסה לעמוד הגיליונות (אידמפוטנטית — לפי ads.recurring_id),
   כך שגם גיליונות שנוצרו ב"יצירת גיליונות קדימה" מקבלים אותן מיד.
   ביטול מודעה שנוצרה בגיליון מסוים לא יוצר אותה מחדש.
   אין שום פעולה כספית — מחיר 0, is_system.
   ============================================================ */

let _recAds = null, _recAdsOk = true;

async function recAdsLoad(force) {
  if (_recAds && !force) return _recAds;
  const { data, error } = await db.from('recurring_ads').select('*').order('sort').order('id');
  if (error) { _recAds = []; _recAdsOk = false; }        // המיגרציה טרם רצה — הפיצ'ר רדום בשקט
  else { _recAds = data || []; _recAdsOk = true; }
  return _recAds;
}

/* הגיליונות ה"פתוחים" לצורך הזרעה: לא סגור/פורסם ותאריך החלוקה קדימה */
function _recOpenIssues() {
  const t = today();
  return (_issues || []).filter(i => !['closed', 'published'].includes(i.status) && (i.publish_date || '') >= t);
}

/* ==================== הזרעה אידמפוטנטית ==================== */

let _recSweepBusy = false; // מניעת מרוץ: שתי הזרעות מקבילות יוצרות מודעות כפולות
async function recAdsSweep() {
  if (!['admin', 'editor'].includes(profile.role)) return 0;
  if (_recSweepBusy) return 0;
  _recSweepBusy = true;
  try {
    return await _recAdsSweepInner();
  } finally { _recSweepBusy = false; }
}
async function _recAdsSweepInner() {
  const list = (await recAdsLoad(true)).filter(r => r.active);
  if (!list.length) return 0;
  const open = _recOpenIssues();
  if (!open.length) return 0;
  let existing = [];
  try {
    const r = await db.from('ads').select('id,issue_id,recurring_id')
      .in('issue_id', open.map(i => i.id)).not('recurring_id', 'is', null);
    existing = r.data || [];
  } catch (e) { return 0; }
  const have = new Set(existing.map(a => a.recurring_id + '|' + a.issue_id));
  let n = 0;
  for (const r of list) {
    for (const iss of open) {
      if (have.has(r.id + '|' + iss.id)) continue;
      const pg = (r.page_number && r.page_number <= iss.pages_count) ? r.page_number : null;
      const rec = {
        title: r.title, issue_id: iss.id, recurring_id: r.id,
        price_item_id: r.price_item_id || null, page_number: pg,
        status: r.mode === 'updating' ? 'received' : (pg ? 'placed' : 'approved'),
        is_system: true, price: 0, discount: 0,
        source: 'manual', created_by: profile.id,
      };
      if (r.notes) rec.notes = r.notes;
      try {
        let ins = await db.from('ads').insert(rec).select('id').single();
        if (ins.error) {                                  // נפילה בטוחה אם עמודה אופציונלית חסרה במופע
          const r2 = { ...rec }; delete r2.notes;
          ins = await db.from('ads').insert(r2).select('id').single();
          if (ins.error) throw ins.error;
        }
        if (r.mode === 'static' && r.storage_path) {
          try {
            await db.from('ad_files').insert({
              ad_id: ins.data.id, storage_path: r.storage_path,
              file_name: r.file_name || 'קובץ', kind: 'design', uploaded_by: profile.id,
            });
          } catch (e) { }
        }
        n++;
      } catch (e) { }
    }
  }
  return n;
}

/* רץ אחרי ציור עמוד הגיליונות: הזרעה + באנר תזכורת */
async function recAdsAfterRender() {
  try {
    const n = await recAdsSweep();
    if (n) toast('🔁 נוספו ' + n + ' מודעות קבועות לגיליונות הפתוחים');
    await recAdsBanner();
  } catch (e) { }
}

/* ==================== באנר "ממתינות לקובץ" ==================== */

async function recAdsBanner() {
  const box = document.getElementById('recAdsBanner');
  if (!box || !['admin', 'editor'].includes(profile.role) || !_recAdsOk) return;
  const list = (_recAds || []).filter(r => r.active && r.mode === 'updating');
  if (!list.length) { box.innerHTML = ''; return; }
  const up = _recOpenIssues().sort((a, b) => String(a.publish_date || '').localeCompare(String(b.publish_date || '')));
  const iss = up[0];
  if (!iss) { box.innerHTML = ''; return; }
  let ads = [];
  try {
    const r = await db.from('ads').select('id,recurring_id,status').eq('issue_id', iss.id).not('recurring_id', 'is', null);
    ads = r.data || [];
  } catch (e) { return; }
  const pend = ads.filter(a => a.status === 'received' && list.some(r => r.id === a.recurring_id));
  if (!pend.length) { box.innerHTML = ''; return; }
  const items = pend.map(a => {
    const r = list.find(x => x.id === a.recurring_id);
    return `<span style="display:inline-flex;align-items:center;gap:6px;background:#fff;border:1px solid #fcd34d;border-radius:8px;padding:4px 8px;margin:2px">
<b>${esc(r.title)}</b>
<input type="file" id="recUp${a.id}" class="hidden" accept="image/*,application/pdf" onchange="recAdQuickUpload(${a.id})">
<button class="btn btn-sm" onclick="document.getElementById('recUp${a.id}').click()">⬆ העלאת קובץ</button>
<button class="btn btn-sm btn-ghost" title="חומרים (כמה קבצים) לעיצוב/עימוד אצל הגרפיקאית" onclick="recAdToGraphics(${a.id}, ${r.id})">🎨 לגרפיקאית</button>
${typeof openAdCard === 'function' ? `<button class="btn btn-sm btn-ghost" onclick="openAdCard(${a.id})">כרטיס</button>` : ''}
</span>`;
  }).join(' ');
  box.innerHTML = `<div class="card card-pad" style="border-right:4px solid var(--warn);margin-bottom:14px">
<b>🔁 מודעות קבועות ממתינות לקובץ — גיליון ${iss.issue_number}</b>
<p class="muted" style="font-size:.78rem;margin:2px 0 6px">מודעות מתעדכנות צריכות קובץ חדש לכל גיליון. ⬆ קובץ מוכן — מאשר לשיבוץ · 🎨 חומרים לעיצוב — נשלחים לתור הגרפיקה.</p>
<div>${items}</div></div>`;
}

/* העלאה ישירה מהבאנר: קובץ ← ad_files ← אישור לשיבוץ */
window.recAdQuickUpload = async function (adId) {
  const input = document.getElementById('recUp' + adId);
  const file = input && input.files && input.files[0];
  if (!file) return;
  toast('מעלה קובץ...');
  const path = `staff/${adId}/${Date.now()}_${safeKey(file.name)}`;
  const { error } = await db.storage.from('ad-files').upload(path, file);
  if (error) { toast('שגיאה בהעלאה: ' + error.message, true); return; }
  await run(db.from('ad_files').insert({ ad_id: adId, storage_path: path, file_name: file.name, kind: 'design', uploaded_by: profile.id }));
  const rp = await db.rpc('route_ad', { p_ad_id: adId, p_action: 'approve', p_note: 'הועלה קובץ — מודעה קבועה מתעדכנת' });
  if (rp.error) { try { await db.from('ads').update({ status: 'approved' }).eq('id', adId); } catch (e) { } }
  toast('✓ הקובץ הועלה והמודעה אושרה לשיבוץ');
  openPage('issues');
};

/* שליחה לגרפיקאית מהבאנר: כמה קבצי חומרים (טקסט, תמונות...) + הנחיה →
   ad_files (source) → תור הגרפיקה. בסיום העיצוב הגרפיקאית מאשרת לשיבוץ
   (מודעה קבועה — בלי פרוף ללקוח, ר' gfxRecurringDone). */
window.recAdToGraphics = function (adId, recId) {
  const r = (_recAds || []).find(x => x.id === recId);
  const title = r ? r.title : '';
  document.getElementById('viewModal').innerHTML = `
<h3>🎨 לגרפיקאית${title ? ' — ' + esc(title) : ''}</h3>
<p class="muted" style="font-size:.83rem;margin-top:-6px">מעלים את כל החומרים של השבוע (אפשר כמה קבצים ביחד, כל סוג קובץ). המודעה עוברת לתור הגרפיקה, והמקום בעמוד נשמר.</p>
<label>קבצים</label>
<input type="file" id="recGfxFiles" multiple style="width:100%">
<label style="display:block;margin-top:8px">הנחיה לגרפיקאית</label>
<textarea id="recGfxNote" rows="2" style="width:100%" placeholder="למשל: לעמד כמו בשבוע שעבר, תמונה ראשית — הראשונה"></textarea>
<div class="m-actions">
<button class="btn" style="background:var(--ok)" id="recGfxSend" onclick="recAdToGraphicsSend(${adId})">✉️ שלח לגרפיקאית</button>
<button class="btn btn-ghost btn-sm" style="margin-right:auto" onclick="document.getElementById('viewBack').classList.remove('open')">ביטול</button>
</div>`;
  document.getElementById('viewBack').classList.add('open');
  window._recGfxTitle = title;
};

window.recAdToGraphicsSend = async function (adId) {
  const files = Array.from(document.getElementById('recGfxFiles').files || []);
  const title = window._recGfxTitle || '';
  const note = (document.getElementById('recGfxNote').value || '').trim() || ('עיצוב/עימוד' + (title ? ': ' + title : ''));
  if (!files.length && !confirm('לא נבחרו קבצים. לשלוח לגרפיקאית בכל זאת?')) return;
  const btn = document.getElementById('recGfxSend'); if (btn) btn.disabled = true;
  let ok = 0;
  for (const file of files) {
    toast(`מעלה ${ok + 1}/${files.length}...`);
    const path = `staff/${adId}/${Date.now()}_${safeKey(file.name)}`;
    const { error } = await db.storage.from('ad-files').upload(path, file);
    if (error) { toast('שגיאה בהעלאת ' + file.name + ': ' + error.message, true); continue; }
    await run(db.from('ad_files').insert({ ad_id: adId, storage_path: path, file_name: file.name, kind: 'source', uploaded_by: profile.id }));
    ok++;
  }
  if (files.length && !ok) { if (btn) btn.disabled = false; return; }
  const sent = await adSendToGraphics(adId, note);
  if (!sent) { if (btn) btn.disabled = false; return; }
  // הודעה בקבוצת הצוות — הגרפיקאית רואה אותה (לא חוסם אם נכשל)
  try {
    await db.from('team_messages').insert({ channel: 'group', sender_user: profile.id,
      body: `🎨 לעיצוב${title ? ': ' + title : ''} (${ok} קבצים)\n${note}\nבתור הגרפיקה` });
  } catch (e) { }
  document.getElementById('viewBack').classList.remove('open');
  toast(`✓ נשלח לגרפיקאית${ok ? ' עם ' + ok + ' קבצים' : ''}`);
  openPage('issues');
};

/* ==================== מסך הניהול ==================== */

async function recAdsManage() {
  if (!['admin', 'editor'].includes(profile.role)) return;
  const list = await recAdsLoad(true);
  if (!_recAdsOk) {
    document.getElementById('viewModal').innerHTML = `
<h3>🔁 מודעות קבועות</h3>
<p>הפיצ'ר עדיין לא הופעל במופע הזה — יש להריץ את המיגרציה
<code>2026-08-31_recurring_system_ads.sql</code> ב-SQL Editor של Supabase.</p>
<div class="m-actions"><button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button></div>`;
    document.getElementById('viewBack').classList.add('open');
    return;
  }
  const rows = list.map(r => `<tr style="${r.active ? '' : 'opacity:.5'}">
<td><b>${esc(r.title)}</b>${r.notes ? `<div class="muted" style="font-size:.78rem">${esc(r.notes)}</div>` : ''}</td>
<td>${r.mode === 'updating' ? '🔄 מתעדכנת' : '📌 סטטית'}</td>
<td>${esc(nameOf('priceList', r.price_item_id)) || '—'}</td>
<td>${r.page_number || '—'}</td>
<td>${r.storage_path && typeof adFileOpen === 'function'
      ? `<button class="btn btn-sm btn-ghost" onclick="adFileOpen('${esc(r.storage_path)}')">📎 ${esc((r.file_name || 'קובץ').length > 18 ? (r.file_name || 'קובץ').slice(0, 18) + '…' : (r.file_name || 'קובץ'))}</button>`
      : (r.mode === 'static' ? '<span style="color:var(--warn)">חסר קובץ</span>' : '<span class="muted">כל גיליון מחדש</span>')}</td>
<td style="white-space:nowrap">
<button class="btn btn-sm btn-ghost" onclick="recAdEdit(${r.id})">עריכה</button>
<button class="btn btn-sm btn-ghost" onclick="recAdToggle(${r.id}, ${r.active ? 'false' : 'true'})">${r.active ? 'השבתה' : 'הפעלה'}</button>
</td></tr>`).join('');
  document.getElementById('viewModal').innerHTML = `
<h3>🔁 מודעות קבועות</h3>
<p class="muted" style="font-size:.83rem">מודעות מערכת שנכנסות אוטומטית לכל גיליון פתוח (ללא חיוב).
<b>סטטית</b> — אותו קובץ בכל גיליון · <b>מתעדכנת</b> — קובץ חדש כל גיליון, עם תזכורת בעמוד הגיליונות.
ביטול מודעה בגיליון מסוים (בכרטיס המודעה) מסיר אותה רק מאותו גיליון.</p>
${list.length ? `<div class="table-wrap" style="max-height:55vh;overflow:auto"><table class="data">
<thead><tr><th>מודעה</th><th>סוג</th><th>גודל</th><th>עמוד</th><th>קובץ</th><th></th></tr></thead>
<tbody>${rows}</tbody></table></div>` : '<p class="muted">אין עדיין מודעות קבועות — הוסיפו את הראשונה 👇</p>'}
<div class="m-actions" style="margin-top:12px">
<button class="btn btn-sm" onclick="recAdAdd()">＋ מודעה קבועה</button>
<button class="btn btn-ghost btn-sm" style="margin-right:auto" onclick="document.getElementById('viewBack').classList.remove('open'); openPage('issues')">סגירה</button>
</div>`;
  document.getElementById('viewBack').classList.add('open');
}

function _recAdFields() {
  return [
    { name: 'title', label: 'שם המודעה (למשל: תורנויות בתי מרקחת / זמני השבת)', required: true },
    {
      name: 'mode', label: 'סוג', type: 'select', required: true, options: [
        { v: 'static', t: '📌 סטטית — אותו קובץ בכל גיליון' },
        { v: 'updating', t: '🔄 מתעדכנת — קובץ חדש כל גיליון + תזכורת' },
      ]
    },
    { name: 'price_item_id', label: 'גודל (מהמחירון — לחישוב שטח בפלטפלן)', type: 'select', options: 'priceList' },
    { name: 'page_number', label: 'עמוד קבוע (ריק = שיבוץ ידני בפלטפלן)', type: 'number' },
    { name: 'notes', label: 'הערות', type: 'textarea', rows: 2 },
    { type: 'html', html: '<label>קובץ המודעה (תמונה / PDF) — לסוג סטטית</label><input type="file" id="recAdFile" accept="image/*,application/pdf" style="width:100%">' },
  ];
}

/* העלאת הקובץ של רשומה קבועה ל-Storage ושמירת ההפניה */
async function _recAdSaveFile(recId) {
  const inp = document.getElementById('recAdFile');
  const file = inp && inp.files && inp.files[0];
  if (!file) return null;
  const path = `recurring/${recId}/${Date.now()}_${safeKey(file.name)}`;
  const { error } = await db.storage.from('ad-files').upload(path, file);
  if (error) { toast('הרשומה נשמרה, אך העלאת הקובץ נכשלה: ' + error.message, true); return null; }
  await run(db.from('recurring_ads').update({ storage_path: path, file_name: file.name }).eq('id', recId));
  return { storage_path: path, file_name: file.name };
}

/* החלפת קובץ ← עדכון גם במודעות שכבר נזרעו לגיליונות הפתוחים */
async function _recAdPropagateFile(recId, storage_path, file_name) {
  try {
    const openIds = _recOpenIssues().map(i => i.id);
    if (!openIds.length) return;
    const r = await db.from('ads').select('id').eq('recurring_id', recId).in('issue_id', openIds)
      .not('status', 'in', '("cancelled","rejected")');
    const adIds = (r.data || []).map(a => a.id);
    if (!adIds.length) return;
    await db.from('ad_files').update({ storage_path, file_name }).in('ad_id', adIds).eq('kind', 'design');
  } catch (e) { }
}

function recAdAdd() {
  document.getElementById('viewBack').classList.remove('open');
  openForm('מודעה קבועה חדשה', _recAdFields(), { mode: 'static' }, async (rec) => {
    if (rec.page_number != null) rec.page_number = Number(rec.page_number) || null;
    const ins = await run(db.from('recurring_ads').insert(rec).select('id').single());
    await _recAdSaveFile(ins.id);
    const n = await recAdsSweep();
    toast('✓ המודעה הקבועה נוספה' + (n ? ' ונזרעה ל-' + n + ' גיליונות' : ''));
    recAdsManage();
  });
}

function recAdEdit(id) {
  const r = (_recAds || []).find(x => x.id === id);
  if (!r) return;
  document.getElementById('viewBack').classList.remove('open');
  openForm('עריכת מודעה קבועה — ' + r.title, _recAdFields(), r, async (rec) => {
    if (rec.page_number != null) rec.page_number = Number(rec.page_number) || null;
    await run(db.from('recurring_ads').update(rec).eq('id', id));
    const f = await _recAdSaveFile(id);
    if (f && rec.mode === 'static') await _recAdPropagateFile(id, f.storage_path, f.file_name);
    toast('✓ נשמר' + (f ? ' — הקובץ עודכן גם בגיליונות הפתוחים' : ''));
    recAdsManage();
  });
}

window.recAdToggle = async function (id, on) {
  await run(db.from('recurring_ads').update({ active: on }).eq('id', id));
  if (!on && confirm('להסיר גם את המודעות שכבר נוצרו ממנה בגיליונות הפתוחים?\n(היסטוריה בגיליונות שיצאו לא נמחקת)')) {
    try {
      const openIds = _recOpenIssues().map(i => i.id);
      if (openIds.length) {
        await db.from('ads').update({ status: 'cancelled' }).eq('recurring_id', id).in('issue_id', openIds)
          .not('status', 'in', '("published","cancelled")');
      }
    } catch (e) { }
  }
  toast(on ? 'המודעה הקבועה הופעלה' : 'המודעה הקבועה הושבתה');
  recAdsManage();
};


/* ============================================================
   שיבוץ אוטומטי (הצעה + אישור עורך)
   ------------------------------------------------------------
   כפתור "🧩 שיבוץ אוטומטי (הצעה)" בפלטפלן של גיליון פתוח מחשב הצעת
   שיבוץ לכל המודעות המאושרות שטרם שובצו — ומציג אותה על מפת העמודים.
   שום דבר לא נכתב למסד עד "אשר שיבוץ"; "בטל" מחזיר את המצב הקודם.
   - שטח העמוד נמדד ביחידות: layout_units_per_page (ברירת מחדל 8 —
     עמוד=8, חצי=4, רבע=2, שמינית=1).
   - גודל כל פריט מחירון ביחידות: layout_size_map (JSON {price_item_id: units}).
     פריט בלי מיפוי — הערכה לפי area_fraction/שם הגודל, ואחרת יחידה אחת;
     מסומן ⚠ עד שמגדירים אותו בכרטיס ההגדרות.
   - קיבולת עמודים: כל עמוד = יחידות-לעמוד, פרט לעמוד 1 (שער) = 0.
     דריסה גלובלית: layout_page_capacity (טקסט "1:0, 5:4, אחרון:0"),
     ודריסה לגיליון: layout_page_capacity_issue_<id> (גוברת על הגלובלית).
   - מודעה משובצת/שפורסמה לא זזה; מודעה קבועה (recurring_ads) עם עמוד
     קבוע מוצמדת לעמוד שלה; השאר — first-fit-decreasing (הגדולה קודם,
     לעמוד הראשון שיש בו מקום). מה שלא נכנס — ברשימת "לא שובצו" עם סיבה.
   - מאחורי דגל: auto_layout_enabled ('0' כברירת מחדל). כשכבוי — נשאר
     כפתור "סידור אוטומטי" הישן.
   ============================================================ */

let _alPreview = null; // { candIds:Set, snap:{}, overflow:[], caps:{}, used:{}, unmapped:[] }

function autoLayoutOn() { return String((cache.settings || {}).auto_layout_enabled || '0') === '1'; }

function _alUnitsPerPage() {
  const n = parseInt((cache.settings || {}).layout_units_per_page, 10);
  return n > 0 ? n : 8;
}

function _alSizeMap() {
  try { const v = JSON.parse((cache.settings || {}).layout_size_map || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch (e) { return {}; }
}

/* חלק-עמוד לפי מפת הגדלים — null אם הפריט לא מופה (ואז _adFraction ממשיך כרגיל) */
function alMappedFraction(priceItemId) {
  const v = _alSizeMap()[priceItemId];
  if (v == null || v === '' || isNaN(v)) return null;
  return Math.max(0, Number(v)) / _alUnitsPerPage();
}

/* יחידות של פריט מחירון: { units, mapped } — mapped=false פירושו הערכה (לסימון ⚠) */
function alItemUnits(priceItemId, U, sizeMap, priceList) {
  const v = sizeMap[priceItemId];
  if (priceItemId && v != null && v !== '' && !isNaN(v)) return { units: Math.max(0, Math.round(Number(v))), mapped: true };
  if (!priceItemId) return { units: Math.max(1, Math.round(U / 4)), mapped: false };
  const pl = (priceList || []).find(p => p.id === priceItemId);
  let frac = null;
  if (pl && pl.area_fraction != null && !isNaN(pl.area_fraction)) frac = Number(pl.area_fraction);
  else {
    const n = (pl && pl.name) || '';
    if (/שמינית/.test(n)) frac = 0.125;
    else if (/רבע\s+עמוד/.test(n)) frac = 0.25;
    else if (/חצי\s+עמוד/.test(n)) frac = 0.5;
    else if (/עמוד\s+(שלם|מלא)/.test(n)) frac = 1;
  }
  return { units: frac != null ? Math.max(1, Math.round(frac * U)) : 1, mapped: false };
}

/* פענוח טקסט קיבולת: "1:0, 5:4, אחרון:0" → { '1':0, '5':4, last:0 } */
function alParseCapacity(txt) {
  const out = {};
  String(txt || '').split(/[,\n;]+/).forEach(part => {
    const m = part.trim().match(/^(\d+|last|אחרון)\s*[:=]\s*(\d+)$/i);
    if (m) out[/^\d+$/.test(m[1]) ? String(Number(m[1])) : 'last'] = Number(m[2]);
  });
  return out;
}

/* קיבולת פרסום לכל עמוד: ברירת מחדל U, עמוד 1 = 0; דריסה גלובלית ואז לגיליון */
function alPageCapacities(pages, U, globalOv, issueOv) {
  const caps = {};
  for (let p = 1; p <= pages; p++) caps[p] = p === 1 ? 0 : U;
  [globalOv || {}, issueOv || {}].forEach(ov => {
    Object.keys(ov).forEach(k => {
      const p = k === 'last' ? pages : Number(k);
      if (p >= 1 && p <= pages && !isNaN(ov[k])) caps[p] = Math.max(0, Math.min(U, Number(ov[k])));
    });
  });
  return caps;
}

/* מנוע השיבוץ — פונקציה טהורה (נבדקת ב-tests/auto-layout.test.mjs)
   in:  pages, pageUnits (U), caps {page: units},
        fixed      [{id, page, units}]  — משובצות כבר; לא זזות, רק תופסות מקום
        pinned     [{id, page, units}]  — לא משובצות אך עם עמוד קבוע (מודעה קבועה)
        candidates [{id, units}]        — לשיבוץ חופשי
   out: { placements:[{id,page}], overflow:[{id,units,reason}], used:{page:units} } */
function alLayoutEngine({ pages, pageUnits, caps, fixed, pinned, candidates }) {
  const used = {};
  for (let p = 1; p <= pages; p++) used[p] = 0;
  (fixed || []).forEach(f => { if (used[f.page] != null) used[f.page] += f.units; });
  const placements = [], overflow = [];
  // עמוד קבוע: ההחלטה העריכית גוברת על "עמוד ללא פרסום", אבל לא על גודל העמוד הפיזי
  (pinned || []).slice().sort((a, b) => a.id - b.id).forEach(a => {
    if (!(a.page >= 1 && a.page <= pages)) { overflow.push({ id: a.id, units: a.units, reason: `עמוד קבוע ${a.page} לא קיים בגיליון` }); return; }
    if (used[a.page] + a.units > pageUnits) { overflow.push({ id: a.id, units: a.units, reason: `עמוד קבוע ${a.page} מלא` }); return; }
    used[a.page] += a.units; placements.push({ id: a.id, page: a.page });
  });
  // first-fit-decreasing: הגדולה קודם; שוויון — לפי מזהה (דטרמיניסטי)
  (candidates || []).slice().sort((a, b) => (b.units - a.units) || (a.id - b.id)).forEach(a => {
    for (let p = 1; p <= pages; p++) {
      const cap = caps[p] || 0;
      if (cap > 0 && used[p] + a.units <= cap) { used[p] += a.units; placements.push({ id: a.id, page: p }); return; }
    }
    overflow.push({ id: a.id, units: a.units, reason: a.units > pageUnits ? `גדולה מעמוד (${a.units} יחידות)` : `אין עמוד עם ${a.units} יחידות פנויות` });
  });
  return { placements, overflow, used };
}

/* חסימת פעולות שכותבות למסד בזמן שהצעה פתוחה */
function _alBusyGuard() {
  if (!_alPreview) return false;
  toast('יש הצעת שיבוץ פתוחה — אשר/י או בטל/י אותה קודם', true);
  return true;
}

/* יצירת ההצעה — לא כותבת כלום למסד */
async function fpAutoLayout() {
  if (!['admin', 'editor'].includes(profile.role)) return;
  if (!autoLayoutOn()) { toast('השיבוץ האוטומטי כבוי בהגדרות', true); return; }
  if (!_fpIssue) return;
  if (['closed', 'published'].includes(_fpIssue.status)) { toast('הגיליון סגור — שיבוץ אוטומטי רק בגיליון פתוח', true); return; }
  if (_alBusyGuard()) return;
  const U = _alUnitsPerPage(), map = _alSizeMap(), pl = cache.priceList || [];
  const pages = Number(_fpIssue.pages_count) || 0;
  if (!pages) { toast('לגיליון לא הוגדר מספר עמודים', true); return; }
  const s = cache.settings || {};
  const caps = alPageCapacities(pages, U, alParseCapacity(s.layout_page_capacity), alParseCapacity(s['layout_page_capacity_issue_' + _fpIssue.id]));
  const unitsOf = a => alItemUnits(a.price_item_id, U, map, pl);

  const fixed = _fpAds.filter(a => a.page_number).map(a => ({ id: a.id, page: a.page_number, units: unitsOf(a).units }));
  const cands = _fpAds.filter(a => !a.page_number && ['approved', 'placed'].includes(a.status));
  if (!cands.length) { toast('אין מודעות מאושרות שממתינות לשיבוץ', true); return; }
  let recs = [];
  if (cands.some(a => a.recurring_id)) { try { recs = await recAdsLoad(); } catch (e) { } }
  const pinPage = a => { const r = a.recurring_id && recs.find(x => x.id === a.recurring_id); return r && r.page_number ? r.page_number : null; };
  const pinned = [], free = [];
  cands.forEach(a => { const pp = pinPage(a); (pp ? pinned : free).push({ id: a.id, page: pp, units: unitsOf(a).units }); });

  const res = alLayoutEngine({ pages, pageUnits: U, caps, fixed, pinned, candidates: free });

  const snap = {};
  cands.forEach(a => { snap[a.id] = { page_number: a.page_number, status: a.status }; });
  res.placements.forEach(x => { const a = _fpAds.find(y => y.id === x.id); if (a) { a.page_number = x.page; a._alProposed = true; } });
  const unmapped = [...new Set(_fpAds.filter(a => !unitsOf(a).mapped).map(a => a.price_item_id || 0))];
  _alPreview = { candIds: new Set(cands.map(a => a.id)), snap, overflow: res.overflow, caps, used: {}, unmapped };
  _alRecalcUsed();
  _fpSelChip = null;
  _fpPaint();
  toast(`הוצעו ${res.placements.length} שיבוצים${res.overflow.length ? ` · ${res.overflow.length} לא נכנסו` : ''} — שום דבר לא נשמר עד "אשר שיבוץ"`);
}

function _alRecalcUsed() {
  if (!_alPreview) return;
  const U = _alUnitsPerPage(), map = _alSizeMap(), pl = cache.priceList || [];
  const used = {};
  _fpAds.forEach(a => { if (a.page_number) used[a.page_number] = (used[a.page_number] || 0) + alItemUnits(a.price_item_id, U, map, pl).units; });
  _alPreview.used = used;
}

/* התאמה ידנית בזמן ההצעה — רק מודעות מההצעה, רק מקומית */
function _alPreviewMove(kind, id, page) {
  if (kind !== 'ad' || !_alPreview.candIds.has(id)) {
    toast('בזמן הצעת שיבוץ אפשר להזיז רק מודעות שממתינות לשיבוץ — אשר/י או בטל/י קודם', true);
    return;
  }
  const a = _fpAds.find(x => x.id === id); if (!a) return;
  if (page) {
    const U = _alUnitsPerPage();
    const units = alItemUnits(a.price_item_id, U, _alSizeMap(), cache.priceList || []).units;
    const cur = (_alPreview.used[page] || 0) - (a.page_number === page ? units : 0);
    if (cur + units > U && !confirm(`עמוד ${page} יחרוג מגודל העמוד (${cur + units}/${U} יחידות). לשבץ בכל זאת?`)) return;
  }
  a.page_number = page || null;
  a._alProposed = !!page;
  _alRecalcUsed();
  _fpSelChip = null;
  _fpPaint();
}

/* אישור — כותב page_number + status='placed' רק למודעות ההצעה שעדיין לא שובצו במסד */
async function fpAutoLayoutConfirm(btn) {
  if (!_alPreview || !['admin', 'editor'].includes(profile.role)) return;
  const todo = _fpAds.filter(a => _alPreview.candIds.has(a.id) && a.page_number);
  if (!todo.length) { toast('אין שיבוצים לאישור', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'שומר...'; }
  let ok = 0, skipped = 0, failed = 0;
  for (const a of todo) {
    try {
      // .is(page_number,null) — אם מישהו שיבץ בינתיים, לא דורסים
      const r = await db.from('ads').update({ page_number: a.page_number, status: 'placed' })
        .eq('id', a.id).is('page_number', null).in('status', ['approved', 'placed']).select('id');
      if (r.error) { failed++; console.error('auto-layout', r.error); continue; }
      if (!(r.data || []).length) { skipped++; continue; }
      ok++;
      try { addInteraction('ad', a.id, `שובצה לעמוד ${a.page_number} בגיליון ${_fpIssue.issue_number} (שיבוץ אוטומטי)`); } catch (e) { }
    } catch (e) { failed++; }
  }
  _alPreview = null;
  toast(`✓ שובצו ${ok} מודעות` + (skipped ? ` · ${skipped} כבר שובצו בינתיים` : '') + (failed ? ` · ${failed} נכשלו` : ''), failed > 0);
  openFlatplan(_fpIssue.id);
}

/* ביטול — מחזיר את המצב המקומי, בלי שום כתיבה */
function fpAutoLayoutCancel() {
  if (!_alPreview) return;
  _fpAds.forEach(a => {
    const o = _alPreview.snap[a.id];
    if (o) { a.page_number = o.page_number; a.status = o.status; }
    delete a._alProposed;
  });
  _alPreview = null;
  _fpPaint();
  toast('הצעת השיבוץ בוטלה — לא נשמר דבר');
}

/* דריסת קיבולת לגיליון הנוכחי (מנהל) */
async function fpAutoLayoutIssueCaps() {
  if (profile.role !== 'admin' || !_fpIssue) return;
  const key = 'layout_page_capacity_issue_' + _fpIssue.id;
  const cur = (cache.settings || {})[key] || '';
  const v = prompt('קיבולת עמודים לגיליון ' + _fpIssue.issue_number + ' (יחידות לעמוד, גובר על ההגדרה הכללית)\nלמשל: 1:0, אחרון:0, 12:4 — ריק = לפי ההגדרה הכללית', cur);
  if (v == null) return;
  await run(db.from('settings').upsert({ key, value: v.trim() }));
  cache.settings[key] = v.trim();
  toast('נשמר — מחשב הצעה מחדש');
  if (_alPreview) { fpAutoLayoutCancel(); fpAutoLayout(); }
}

/* באנר ההצעה בראש הפלטפלן */
function _alPreviewBanner() {
  if (!_alPreview) return '';
  const pv = _alPreview;
  const proposed = _fpAds.filter(a => a._alProposed && a.page_number).length;
  const byId = id => _fpAds.find(a => a.id === id);
  const stillOut = pv.overflow.filter(o => { const a = byId(o.id); return a && !a.page_number; });
  const pl = cache.priceList || [];
  const unm = pv.unmapped.map(id => id ? (nameOf('priceList', id) || ((pl.find(p => p.id === id) || {}).name) || ('#' + id)) : 'ללא גודל');
  return `<div class="card card-pad" style="border-right:4px solid #7c3aed;margin-bottom:14px;background:#faf5ff">
<b style="color:#6d28d9">🧩 הצעת שיבוץ אוטומטי — טרם נשמרה</b>
<p style="font-size:.86rem;margin:6px 0">${proposed} מודעות מוצעות (מסומנות <span style="outline:2px dashed #7c3aed;padding:0 4px">מוצע</span>). אפשר לגרור/להסיר לפני האישור. מספר סגול ליד כל עמוד = יחידות בשימוש / קיבולת פרסום.</p>
${stillOut.length ? `<div style="font-size:.84rem;color:#b91c1c;margin:4px 0"><b>לא נכנסו (${stillOut.length}):</b>
<ul style="margin:2px 18px 0">${stillOut.map(o => `<li>${esc(_adLabel(byId(o.id)))} — ${esc(o.reason)}</li>`).join('')}</ul></div>` : ''}
${unm.length ? `<div style="font-size:.8rem;color:#92400e;margin:4px 0">⚠ גדלים ללא מיפוי יחידות (הוערכו): ${unm.map(esc).join(', ')}${profile.role === 'admin' ? ' — להגדרה בהגדרות ← שיבוץ אוטומטי' : ''}</div>` : ''}
<div class="m-actions" style="margin-top:8px">
<button class="btn" onclick="fpAutoLayoutConfirm(this)">✓ אשר שיבוץ</button>
<button class="btn btn-ghost" onclick="fpAutoLayoutCancel()">בטל</button>
${profile.role === 'admin' ? `<button class="btn btn-ghost btn-sm" style="margin-right:auto" onclick="fpAutoLayoutIssueCaps()">⚙ קיבולת עמודים לגיליון זה</button>` : ''}
</div></div>`;
}

/* ==================== כרטיס הגדרות (מנהל) ==================== */
function autoLayoutCard() {
  if (profile.role !== 'admin') return '';
  const s = cache.settings || {}, U = _alUnitsPerPage(), map = _alSizeMap();
  const rows = (cache.priceList || []).map(p => {
    const g = alItemUnits(p.id, U, map, cache.priceList);
    return `<tr><td>${esc(p.name || '')}</td>
<td><input type="number" min="0" max="${U}" class="al-size" data-id="${p.id}" value="${g.mapped ? g.units : ''}" placeholder="${g.units}" dir="ltr" style="width:70px"></td>
<td>${g.mapped ? '<span class="muted">✓</span>' : '<span style="color:var(--warn)" title="לא הוגדר — משתמשים בהערכה">⚠ משוער</span>'}</td></tr>`;
  }).join('');
  return `<div class="card card-pad">
<b>🧩 שיבוץ אוטומטי</b>
<p class="muted" style="font-size:.82rem">כפתור בפלטפלן שמציע שיבוץ של המודעות המאושרות לעמודים (הגדולה קודם, לעמוד הראשון שיש בו מקום). ההצעה מוצגת על המפה ונשמרת רק אחרי "אשר שיבוץ". מודעות שכבר שובצו לא זזות.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" id="setAutoLayout" ${autoLayoutOn() ? 'checked' : ''} onchange="autoLayoutToggle(this.checked)" style="width:18px;height:18px">
שיבוץ אוטומטי פעיל
</label>
<div class="grid2" style="margin-top:10px">
<div class="field"><label>יחידות בעמוד (עמוד=8, חצי=4, רבע=2, שמינית=1)</label>
<input id="setAlUnits" type="number" min="1" value="${esc(s.layout_units_per_page || '8')}" dir="ltr"></div>
<div class="field"><label>קיבולת פרסום לעמודים (ברירת מחדל: כל עמוד מלא, עמוד 1 = 0)</label>
<input id="setAlCaps" value="${esc(s.layout_page_capacity || '')}" placeholder="1:0, אחרון:0, 12:4"></div>
</div>
<p class="muted" style="font-size:.78rem;margin:2px 0 8px">קיבולת: "עמוד:יחידות" מופרד בפסיקים. 0 = עמוד ללא פרסום (מערכת בלבד). "אחרון" = העמוד האחורי. אפשר לדרוס לגיליון מסוים מתוך הצעת השיבוץ בפלטפלן.</p>
${rows ? `<div class="table-wrap" style="max-height:45vh;overflow:auto"><table class="data">
<thead><tr><th>גודל (מחירון)</th><th>יחידות</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">אין פריטים במחירון</p>'}
<div class="m-actions" style="margin-top:8px"><button class="btn btn-sm" onclick="autoLayoutSave()">שמירה</button></div>
</div>`;
}

async function autoLayoutToggle(on) {
  await run(db.from('settings').upsert({ key: 'auto_layout_enabled', value: on ? '1' : '0' }));
  cache.settings.auto_layout_enabled = on ? '1' : '0';
  toast(on ? 'השיבוץ האוטומטי הופעל' : 'השיבוץ האוטומטי כובה');
}

async function autoLayoutSave() {
  if (profile.role !== 'admin') return;
  const units = parseInt(document.getElementById('setAlUnits')?.value, 10);
  if (!(units > 0)) { toast('יחידות בעמוד — מספר חיובי', true); return; }
  const capsTxt = (document.getElementById('setAlCaps')?.value || '').trim();
  const bad = capsTxt.split(/[,\n;]+/).map(x => x.trim()).filter(x => x && !/^(\d+|last|אחרון)\s*[:=]\s*\d+$/i.test(x));
  if (bad.length) { toast('קיבולת לא תקינה: ' + bad.join(', '), true); return; }
  const map = {};
  document.querySelectorAll('.al-size').forEach(inp => {
    const v = inp.value.trim();
    if (v !== '' && !isNaN(v)) map[inp.dataset.id] = Math.max(0, Math.round(Number(v)));
  });
  const updates = [
    { key: 'layout_units_per_page', value: String(units) },
    { key: 'layout_page_capacity', value: capsTxt },
    { key: 'layout_size_map', value: JSON.stringify(map) },
  ];
  for (const u of updates) { await run(db.from('settings').upsert(u)); cache.settings[u.key] = u.value; }
  toast('הגדרות השיבוץ נשמרו');
  openPage('settings');
}

/* חשיפת הלוגיקה הטהורה לבדיקות node (לא פעיל בדפדפן) */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { alLayoutEngine, alPageCapacities, alParseCapacity, alItemUnits };
}
