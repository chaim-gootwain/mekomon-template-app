/* ============================================================
app.js — לב האפליקציה
------------------------------------------------------------
1. זרימת התחברות (הגדרה ← כניסה ← ממתין ← מערכת)
2. תפריט לפי תפקיד
3. ניתוב בין דפים: כל מודול רושם את הדפים שלו ב-Pages
4. דשבורד
5. שעון נוכחות בתפריט + חיפוש גלובלי
============================================================ */

'use strict';

/* ---------- רישום דפים ----------
כל מודול מוסיף: Pages['שם'] = { title, render: async (el) => {} }
להוספת דף חדש למערכת: קובץ js חדש + שורה ב-NAV + שורה ב-index.html */
const Pages = {};

/* התפריט: id, כותרת, אייקון, תפקידים מורשים, קבוצה */
const NAV = [
{ id: 'dash', title: 'ראשי', icon: '🏠', roles: ['admin', 'sales', 'editor', 'graphics'], group: '' },
{ id: 'leads', title: 'לידים', icon: '📞', roles: ['admin', 'sales'], group: 'מכירות' },
{ id: 'customers', title: 'לקוחות', icon: '🏪', roles: ['admin', 'sales', 'editor'], group: 'מכירות' },
{ id: 'contracts', title: 'חוזים', icon: '📄', roles: ['admin', 'sales'], group: 'מכירות' },
{ id: 'quotes', title: 'הצעות מחיר', icon: '📋', roles: ['admin', 'sales'], group: 'מכירות' },
{ id: 'whatsapp', title: 'שיחות', icon: '💬', roles: ['admin', 'sales'], group: 'מכירות' },
{ id: 'ads', title: 'מודעות', icon: '📣', roles: ['admin', 'sales', 'editor'], group: 'עיתון' },
{ id: 'graphics', title: 'תור גרפיקה', icon: '🎨', roles: ['admin', 'graphics'], group: 'עיתון' },
{ id: 'committee', title: 'ועדה', icon: '🕮', roles: ['admin', 'committee'], group: 'עיתון' },
{ id: 'issues', title: 'גיליונות ופלטפלן', icon: '🗞️', roles: ['admin', 'editor', 'graphics'], group: 'עיתון' },
{ id: 'articles', title: 'תוכן וכתבות', icon: '✍️', roles: ['admin', 'editor'], group: 'עיתון' },
// 'כתבות לעימוד' (article-layout.js) מוסתר — כתבות שבועיות נשלחות לגרפיקה מבאנר המודעות הקבועות בעמוד הגיליונות
{ id: 'archive', title: 'ארכיון', icon: '🗄️', roles: ['admin', 'sales', 'editor', 'graphics'], group: 'עיתון' },
{ id: 'finhub', title: 'מרכז כספים', icon: '💰', roles: ['admin'], group: 'כספים' },
{ id: 'billing', title: 'גבייה', icon: '💳', roles: ['admin', 'sales'], group: 'כספים' },
{ id: 'commissions',title: 'עמלות', icon: '🤝', roles: ['admin', 'sales'], group: 'כספים' },
{ id: 'cashflow', title: 'תזרים', icon: '📈', roles: ['admin'], group: 'כספים' },
{ id: 'reports', title: 'דו״חות', icon: '📊', roles: ['admin', 'sales', 'editor'], group: 'כספים' },
{ id: 'attendance', title: 'נוכחות', icon: '⏱️', roles: ['admin', 'sales', 'editor', 'graphics', 'committee'], group: 'ניהול' },
{ id: 'agents', title: 'סוכנים', icon: '👤', roles: ['admin'], group: 'ניהול' },
{ id: 'agent-perf', title: 'ביצועי סוכנים', icon: '📈', roles: ['admin'], group: 'ניהול' },
{ id: 'users', title: 'משתמשים', icon: '👥', roles: ['admin'], group: 'ניהול' },
{ id: 'settings', title: 'הגדרות', icon: '⚙️', roles: ['admin'], group: 'ניהול' },
];

/* אייקוני קו לתפריט (במקום האימוג'י). פריט בלי אייקון כאן מציג את האימוג'י שלו */
const NAV_SVG = {
dash: 'M3 11l9-8 9 8M5 10v10h14V10',
leads: 'M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2',
customers: 'M16 19v-1a4 4 0 00-4-4H6a4 4 0 00-4 4v1M9 10a3 3 0 100-6 3 3 0 000 6M22 19v-1a4 4 0 00-3-3.9M16 4.1a3 3 0 010 5.8',
contracts: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6',
quotes: 'M9 4h6v3H9zM7 5H5v16h14V5h-2M9 12h6M9 16h4',
whatsapp: 'M21 12a8 8 0 01-11.8 7L4 20l1.1-4.7A8 8 0 1121 12z',
ads: 'M3 10v4h4l6 4V6L7 10zM17 9a4 4 0 010 6',
graphics: 'M12 21a9 9 0 110-18c5 0 9 3.6 9 8a4 4 0 01-4 4h-2a2 2 0 00-1 3.7A1.5 1.5 0 0112 21zM7.5 11h.01M10 7h.01M15 7h.01',
committee: 'M12 3l9 4-9 4-9-4zM5 9v6c0 2 3 4 7 4s7-2 7-4V9',
issues: 'M4 5h13v14H6a2 2 0 01-2-2zM17 8h3v9a2 2 0 01-2 2M7 9h7M7 13h7M7 16h4',
articles: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
finhub: 'M3 6h18v12H3zM12 15a3 3 0 100-6 3 3 0 000 6M6 9h.01M18 15h.01',
billing: 'M3 6h18v12H3zM3 10h18M7 15h3',
commissions: 'M7 11l3-3 4 4 7-7M14 5h7v7',
cashflow: 'M3 17l6-6 4 4 8-8M3 21h18',
reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
attendance: 'M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z',
agents: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8',
'agent-perf': 'M3 20h18M6 16l4-6 4 3 5-8',
users: 'M16 19v-1a4 4 0 00-4-4H6a4 4 0 00-4 4v1M9 10a3 3 0 100-6 3 3 0 000 6M22 19v-1a4 4 0 00-3-3.9M16 4.1a3 3 0 010 5.8',
settings: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4'
};
function navIconHtml(n) {
const d = NAV_SVG[n.id];
if (!d) return n.icon;
return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
}

let currentPage = 'dash';

/* ---------- 1. אתחול וזרימת התחברות ---------- */
async function boot() {
if (!initSupabase()) { show('setupScreen'); return; }
const { data } = await db.auth.getSession();
session = data.session;
if (!session) { show('authScreen'); return; }
await afterLogin();
}

async function afterLogin() {
const { data, error } = await db.from('profiles').select('*').eq('id', session.user.id).single();
if (error || !data) {
show('authScreen');
document.getElementById('authErr').textContent = 'שגיאה בטעינת פרופיל — ודא שקובצי ה-SQL הורצו';
return;
}
profile = data;
if (profile.role === 'pending' || !profile.active) { showPendingScreen(); return; }
if (profile.role === 'committee') { // לוועדה ממשק ממוקד משלה
buildShell(); show('app'); await refreshCache(); await updateClockButton(); openPage('committee'); return;
}
_roleGuardsInstall();
_settingsTilesInstall();
_saveAppBaseUrl();
buildShell();
show('app');
await refreshCache();
await updateClockButton();
openPage('dash');
try { if (typeof agentBarInit === 'function') agentBarInit(); } catch (e) { }
try { if (typeof dailyLessonMaybeShow === 'function') dailyLessonMaybeShow(); } catch (e) { } // שיעור הבוקר לסוכני מכירות (daily-lesson.js)
try { if (typeof waDeepLink === 'function') waDeepLink(); } catch (e) { } // קישור ישיר לשיחת וואטסאפ מהמייל
// התראות ופעמון ההודעות נדחים — כל אחד יורה שאילתה משלו, ואם הם רצים יחד עם
// טעינת המטמון והדשבורד הם מעמיסים על רגע הכניסה. דחייה קצרה נותנת לדשבורד
// להיטען קודם, ומורידה את "סופת השאילתות" הראשונית מול המסד.
setTimeout(() => {
  try { if (typeof notifInit === 'function') notifInit(); } catch (e) { }
  try { if (typeof alertsInit === 'function') alertsInit(); } catch (e) { }
}, 2500);
setTimeout(async () => {
  try { if (designIntroCheck()) return; } catch (e) { }
  try { if (typeof pdfImportCheckPending === 'function' && await pdfImportCheckPending()) return; } catch (e) { }
  try { if (typeof invApprovalsCheckPending === 'function' && await invApprovalsCheckPending()) return; } catch (e) { }
  try { if (typeof invReconcileCheckPending === 'function' && await invReconcileCheckPending()) return; } catch (e) { }
  try { if (typeof pipCheckPending === 'function' && await pipCheckPending()) return; } catch (e) { }
  try { if (typeof subMaybeReminder === 'function' && await subMaybeReminder()) return; } catch (e) { }
  try { if (typeof pvCheckPending === 'function' && await pvCheckPending()) return; } catch (e) { }
  try { if (typeof weeklyReviewCheckPending === 'function' && await weeklyReviewCheckPending()) return; } catch (e) { }
  try { if (typeof agentBriefCheckPending === 'function' && await agentBriefCheckPending()) return; } catch (e) { }
  try { if (typeof adStatusCheckPending === 'function') await adStatusCheckPending(); } catch (e) { }
  try { if (typeof weeklySummaryAutoCheck === 'function') await weeklySummaryAutoCheck(); } catch (e) { }
  try { if (typeof standingOrdersAutoCheck === 'function') await standingOrdersAutoCheck(); } catch (e) { }
  try { if (typeof cardRecurringAutoCheck === 'function') await cardRecurringAutoCheck(); } catch (e) { }
  try { if (typeof icoCostsAutoCheck === 'function') await icoCostsAutoCheck(); } catch (e) { }
}, 1200);
}

/* חלון "עיצוב חדש": קופץ פעם אחת לכל משתמש (בכל דפדפן) אחרי עדכון העיצוב.
   מחזיר true אם הוצג, כדי שחלונות אחרים בכניסה יחכו לכניסה הבאה. */
const DESIGN_INTRO_KEY = 'mk_design_intro_v1_';
function designIntroCheck() {
  if (!profile || !profile.id) return false;
  const key = DESIGN_INTRO_KEY + profile.id;
  try { if (localStorage.getItem(key)) return false; } catch (e) { return false; }
  if (document.getElementById('designIntro')) return true;
  const _vb = document.getElementById('viewBack');
  if (_vb && _vb.classList.contains('open')) return false; // חלון אחר פתוח — לא דורסים
  const canFix = typeof fxAllowed === 'function' && fxAllowed();
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const ov = document.createElement('div');
  ov.id = 'designIntro'; ov.className = 'di-overlay';
  ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-labelledby', 'diTitle');
  ov.innerHTML = `<div class="di-card">
<div class="di-spark" aria-hidden="true">✨</div>
<h3 id="diTitle">המערכת קיבלה עיצוב חדש</h3>
<p>המסכים נקיים ונעימים יותר, עם תנועה עדינה ומראה רענן. הכפתורים והמסכים נשארו באותם מקומות, כך שאפשר להמשיך לעבוד בדיוק כמו קודם.</p>
<p class="di-row"><span class="di-ico" aria-hidden="true">🌗</span><span><b>חדש:</b> אפשר לבחור בין מצב מואר למצב מוחשך, במתג שבתחתית התפריט. כל אחד בוחר מה נוח לו, והבחירה נשמרת.</span></p>
${canFix ? '<p class="di-row"><span class="di-ico" aria-hidden="true">🛠</span><span>נתקלתם במשהו שלא עובד או לא נראה טוב? נשמח שתשלחו לנו בכפתור התיקונים 🛠 שבפינת המסך. כל הערה עוזרת לנו לתקן מהר.</span></p>' : ''}
<div class="di-actions">
<button class="btn" id="diOk">מעולה, מתחילים</button>
<button class="btn btn-ghost" id="diTry">${isDark ? 'לנסות את המצב המואר' : 'לנסות את המצב המוחשך'}</button>
</div>
</div>`;
  const done = () => {
    try { localStorage.setItem(key, String(Date.now())); } catch (e) { }
    ov.classList.add('di-out');
    setTimeout(() => ov.remove(), 260);
  };
  document.body.appendChild(ov);
  ov.querySelector('#diOk').onclick = done;
  ov.querySelector('#diTry').onclick = () => {
    if (typeof toggleTheme === 'function') toggleTheme();
    const dk = document.documentElement.getAttribute('data-theme') === 'dark';
    ov.querySelector('#diTry').textContent = dk ? 'לחזור למצב המואר' : 'לנסות את המצב המוחשך';
  };
  ov.addEventListener('click', e => { if (e.target === ov) done(); });
  document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape' && document.getElementById('designIntro')) { done(); document.removeEventListener('keydown', esc); } });
  setTimeout(() => { const b = ov.querySelector('#diOk'); if (b) b.focus(); }, 50);
  return true;
}

/* חסימות לפי תפקיד שחייבות לעטוף את כל המודולים — רצה אחרי שכל הקבצים נטענו.
   גרפיקאית: אין גישה לכרטיס לקוח (גם מקישורים בפלטפלן / התראות). */
function _roleGuardsInstall() {
  const orig = window.openCustomerCard;
  if (typeof orig === 'function' && !orig._roleGuarded) {
    const guarded = function () {
      if (profile && profile.role === 'graphics') { toast('אין לך הרשאה לכרטיס לקוח', true); return; }
      return orig.apply(this, arguments);
    };
    guarded._roleGuarded = true;
    window.openCustomerCard = guarded;
  }
}

/* דף ההגדרות כקוביות (settingsTilesApply ב-admin.js) — העטיפה החיצונית ביותר,
   כדי שגם כרטיסים שמודולים אחרים מזריקים יהפכו לקוביות */
function _settingsTilesInstall() {
  const orig = Pages.settings && Pages.settings.render;
  if (typeof orig !== 'function' || orig._tiles || typeof settingsTilesApply !== 'function') return;
  const wrapped = async function (el) {
    const r = await orig.apply(this, arguments);
    try { settingsTilesApply(el); } catch (e) { console.error('settings tiles', e); }
    return r;
  };
  wrapped._tiles = true;
  Pages.settings.render = wrapped;
}

/* כתובת האתר נשמרת בהגדרות (מנהל בלבד) — פונקציות השרת (תזכורות פרוף) בונות ממנה
   את קישור האישור ללקוח, כי בשרת אין location */
function _saveAppBaseUrl() {
  try {
    if (!profile || profile.role !== 'admin' || !/^https:/.test(location.protocol)) return;
    const base = location.href.replace(/[?#].*$/, '').replace(/index\.html$/, '').replace(/\/$/, '');
    setTimeout(async () => {
      try {
        const cur = (cache.settings || {}).app_base_url;
        if (cur !== base) { await db.from('settings').upsert({ key: 'app_base_url', value: base }); cache.settings.app_base_url = base; }
      } catch (e) { }
    }, 4000);
  } catch (e) { }
}

function show(id) {
['setupScreen', 'authScreen', 'pendingScreen', 'app'].forEach(s =>
document.getElementById(s).classList.toggle('hidden', s !== id));
}

let signupMode = false;
function toggleAuthMode() {
signupMode = !signupMode;
document.getElementById('nameField').classList.toggle('hidden', !signupMode);
document.getElementById('authBtn').textContent = signupMode ? 'הרשמה' : 'כניסה';
document.getElementById('authToggle').innerHTML = signupMode
? 'כבר יש לך חשבון? <a onclick="toggleAuthMode()">כניסה</a>'
: 'אין לך חשבון? <a onclick="toggleAuthMode()">הרשמה</a>';
document.getElementById('authErr').textContent = '';
}

async function doAuth() {
const email = document.getElementById('authEmail').value.trim();
const pass = document.getElementById('authPass').value;
const errEl = document.getElementById('authErr');
errEl.textContent = '';
if (!email || pass.length < 8) { errEl.textContent = 'נא להזין אימייל וסיסמה (8 תווים לפחות)'; return; }
const errMap = {
'Invalid login credentials': 'אימייל או סיסמה שגויים',
'User already registered': 'האימייל הזה כבר רשום במערכת — לחץ/י "כניסה", או הירשם/י עם אימייל אחר',
'Email not confirmed': 'יש לאמת את האימייל לפני הכניסה',
};
if (signupMode) {
const name = document.getElementById('authName').value.trim();
if (!name) { errEl.textContent = 'נא למלא שם מלא'; return; }
const { data: su, error } = await db.auth.signUp({ email, password: pass, options: { data: { full_name: name } } });
if (error && error.message === 'User already registered') { showEmailTaken(errEl); return; }
if (error) { errEl.textContent = errMap[error.message] || error.message; return; }
/* כשאימות מייל פעיל, Supabase לא מחזיר שגיאה על מייל קיים — רק משתמש בלי identities */
if (su && su.user && Array.isArray(su.user.identities) && su.user.identities.length === 0) {
showEmailTaken(errEl); return;
}
} else {
const { error } = await db.auth.signInWithPassword({ email, password: pass });
if (error) { errEl.textContent = errMap[error.message] || error.message; return; }
}
const { data } = await db.auth.getSession();
session = data.session;
if (session) await afterLogin();
else errEl.textContent = 'נשלח מייל אימות — אשר אותו והתחבר';
}

/* מסך חסימה: נרשם חדש שממתין לתפקיד, או משתמש קיים שהושבת — הודעה שונה לכל מצב */
function showPendingScreen() {
const disabled = profile.role !== 'pending' && !profile.active;
document.getElementById('pendingTitle').textContent = disabled ? 'החשבון מושבת' : 'ממתין לאישור';
document.getElementById('pendingMsg').innerHTML = disabled
? 'החשבון הזה הושבת על ידי מנהל המערכת.<br>אם זה לא החשבון שלך — התנתק/י והירשם/י עם האימייל האישי שלך.'
: 'החשבון נוצר בהצלחה.<br>מנהל המערכת צריך לאשר אותך ולהקצות תפקיד לפני הכניסה.';
document.getElementById('pendingWho').textContent = 'מחובר/ת כ: ' + ((session && session.user && session.user.email) || '');
show('pendingScreen');
}

/* מייל שכבר רשום בהרשמה — הודעה עם קיצור דרך לכניסה ולשכחתי סיסמה (המייל כבר בשדה) */
function showEmailTaken(errEl) {
errEl.innerHTML = 'האימייל הזה כבר רשום במערכת.<br>'
+ '<a onclick="toggleAuthMode()" style="cursor:pointer;text-decoration:underline">לכניסה</a> · '
+ '<a onclick="forgotPw()" style="cursor:pointer;text-decoration:underline">שכחתי סיסמה</a>'
+ '<br><span class="muted" style="font-size:.8rem">אם זה לא המייל שלך — הירשם/י עם האימייל האישי שלך.</span>';
}

async function logout() { await db.auth.signOut(); location.reload(); }

/* שכחתי סיסמה — שולח מייל עם קישור לדף קביעת הסיסמה */
async function forgotPw() {
const email = document.getElementById('authEmail').value.trim();
const errEl = document.getElementById('authErr');
if (!email) { errEl.textContent = 'מלא את האימייל שלך בשדה למעלה ולחץ שוב על "שכחתי סיסמה"'; return; }
errEl.textContent = 'שולח...';
const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/set-password.html' });
if (error) {
errEl.textContent = /only request this after/i.test(error.message)
? 'נשלח מייל ממש לא מזמן — המתן דקה ונסה שוב'
: error.message;
return;
}
errEl.textContent = 'נשלח מייל עם קישור לקביעת סיסמה חדשה — בדוק את תיבת הדואר (גם בספאם)';
}

/* ---------- 2. בניית המסך הראשי ---------- */
function buildShell() {
document.querySelectorAll('.paper-name-slot').forEach(el =>
el.textContent = cache.settings.paper_name || '@@PAPER_NAME@@');
// תפריט צד לפי תפקיד
const nav = document.getElementById('sideNav');
// כל קבוצה היא תפריט נפתח; מצב פתוח/סגור נשמר בדפדפן
let openGroups = navOpenGroups();
if (window.matchMedia('(max-width: 820px)').matches) openGroups = openGroups.slice(-1);
let html = '', lastGroup = null;
NAV.filter(n => n.roles.includes(profile.role)).forEach(n => {
if ((n.group || '') !== (lastGroup || '')) {
if (lastGroup) html += '</div></div>';
if (n.group) html += `<div class="nav-sec${openGroups.includes(n.group) ? ' open' : ''}" data-group="${n.group}">
<button type="button" class="nav-group" onclick="toggleNavGroup(this.parentElement)">${n.group}<span class="nav-caret">▾</span></button><div class="nav-items">`;
lastGroup = n.group;
}
html += `<button id="nav-${n.id}" onclick="openPage('${n.id}')">
<span class="nav-ico">${navIconHtml(n)}</span> ${n.title} <span class="badge hidden" id="badge-${n.id}"></span>
</button>`;
});
if (lastGroup) html += '</div></div>';
nav.innerHTML = html;
document.getElementById('userName').textContent = profile.full_name || session.user.email;
document.getElementById('userRole').textContent = ROLE_NAMES[profile.role];
}

function navOpenGroups() {
try { return JSON.parse(localStorage.getItem('navOpenGroups') || '[]'); } catch (e) { return []; }
}
function toggleNavGroup(sec, open) {
const isOpen = sec.classList.toggle('open', open);
// בנייד רק קבוצה אחת פתוחה בכל פעם
if (isOpen && window.matchMedia('(max-width: 820px)').matches)
document.querySelectorAll('#sideNav .nav-sec.open').forEach(o => { if (o !== sec) o.classList.remove('open'); });
const list = [...document.querySelectorAll('#sideNav .nav-sec.open')].map(o => o.dataset.group);
try { localStorage.setItem('navOpenGroups', JSON.stringify(list)); } catch (e) { }
}

/* ---------- 3. ניתוב ---------- */
async function openPage(id) {
const page = Pages[id];
if (!page) { toast('הדף עדיין לא קיים: ' + id, true); return; }
// גרפיקאית: אין גישה לדף הלקוחות — גם בקישור ישיר / קריאה מקוד (התראות, פלטפלן)
if (id === 'customers' && profile && profile.role === 'graphics') { toast('אין לך הרשאה לדף זה', true); return; }
currentPage = id;
document.querySelectorAll('.sidebar nav button').forEach(b => b.classList.toggle('active', b.id === 'nav-' + id));
const activeSec = document.getElementById('nav-' + id)?.closest('.nav-sec');
if (activeSec && !activeSec.classList.contains('open')) toggleNavGroup(activeSec, true);
const navItem = NAV.find(n => n.id === id);
document.getElementById('pageTitle').textContent = navItem ? navItem.title : page.title || '';
const el = document.getElementById('content');
el.innerHTML = '<div class="empty">טוען...</div>';
try { await page.render(el); }
catch (e) { console.error('שגיאה בדף', id, e); el.innerHTML = `<div class="empty">שגיאה בטעינת הדף — פרטים בקונסולה (F12)</div>`; }
}

/* ---------- 4. דשבורד לפי תפקיד ---------- */
Pages.dash = {
render: async (el) => {
const role = profile.role;
const q = {};
const jobs = [];
const myAgent = cache.agents.find(a => a.profile_id === profile.id);

// הנתונים נטענים לפי מה שהתפקיד רשאי לראות — RLS שומר גם אם ננסה יותר
if (['admin', 'sales'].includes(role)) {
jobs.push(db.from('leads').select('id,name,status,follow_up,agent_id').not('status', 'in', '("won","lost")').then(r => q.leads = r.data || []));
jobs.push(db.from('charges').select('id,amount,status,due_date,customer_id,agent_id').in('status', ['pending', 'invoiced', 'partial', 'overdue']).then(r => q.charges = r.data || []));
jobs.push(db.from('ads').select('id,title,status,customer_id').eq('status', 'received').then(r => q.newAds = r.data || []));
}
if (['admin', 'editor'].includes(role))
jobs.push(db.from('articles').select('id,title,status,deadline').not('status', 'in', '("published")').then(r => q.articles = r.data || []));
jobs.push(db.from('issues').select('*').gte('publish_date', today()).order('publish_date').limit(1).then(r => q.nextIssue = (r.data || [])[0]));
// גרפיקה: התור שלה + מה שממתין לאישור (לוח העבודה שלה בדף הראשי)
if (role === 'graphics') {
jobs.push(db.from('ads').select('id,title,status,issue_id,revision_note,proof_mgmt_at,proof_cust_at,queue_order,created_at').in('status', ['in_graphics', 'proof']).then(r => q.gfx = r.data || []));
jobs.push(db.from('issues').select('id,issue_number,ads_deadline').not('status', 'in', '("closed","published")').then(r => q.gfxIss = r.data || []));
}
if (role === 'admin')
jobs.push(db.from('attendance').select('id,profile_id').is('clock_out', null).then(r => q.present = r.data || []));
await Promise.all(jobs);

// חוב אמיתי בקוביית הדשבורד: מפחיתים תשלומים שנרשמו על חיובים פתוחים
if (q.charges && q.charges.length) {
try {
const pays = await runAllIn((f, t) => db.from('payments').select('charge_id,amount').order('id').range(f, t), 'charge_id', q.charges.map(c => c.id));
const paid = {}; pays.forEach(p => { paid[p.charge_id] = (paid[p.charge_id] || 0) + Number(p.amount || 0); });
q.charges.forEach(c => { c._balance = Math.max(0, Number(c.amount || 0) - (paid[c.id] || 0)); });
} catch (e) { console.error('open debt payments', e); }
}

/* --- קוביות מספרים --- */
let stats = '';
if (q.leads) {
const mine = role === 'sales' && myAgent ? q.leads.filter(l => l.agent_id === myAgent.id) : q.leads;
const due = mine.filter(l => l.follow_up && l.follow_up <= today()).length;
stats += stat(mine.length, 'לידים פתוחים' + (due ? ` · <b style="color:var(--danger)">${due} למעקב היום</b>` : ''), due ? 'red' : '');
}
if (q.newAds) stats += stat(q.newAds.length, 'מודעות חדשות ממתינות לניתוב', q.newAds.length ? 'gold' : '');
if (q.charges) {
const open = q.charges.reduce((s, c) => s + (c._balance != null ? c._balance : Number(c.amount)), 0);
stats += stat(money(open), 'חוב פתוח (' + q.charges.length + ' חיובים)');
}
if (q.articles) stats += stat(q.articles.length, 'כתבות בעבודה');
if (q.present) stats += stat(q.present.length, 'נוכחים כעת');
if (q.gfx) {
const im = {}; (q.gfxIss || []).forEach(i => im[i.id] = i);
const now = Date.now(), soon = now + 48 * 3600 * 1000;
const dl = a => { const i = im[a.issue_id]; const t = i && i.ads_deadline ? new Date(i.ads_deadline).getTime() : NaN; return isNaN(t) ? null : t; };
q.gfxQ = q.gfx.filter(a => a.status === 'in_graphics');
q.gfxP = q.gfx.filter(a => a.status === 'proof');
const urgent = q.gfxQ.filter(a => { const t = dl(a); return t != null && t <= soon; }).length;
const rev = q.gfxQ.filter(a => a.revision_note).length;
stats += stat(q.gfxQ.length, 'מודעות בתור שלך' + (urgent ? ` · <b style="color:var(--danger)">${urgent} דחופות</b>` : ''), urgent ? 'red' : (q.gfxQ.length ? 'gold' : ''));
stats += stat(rev, 'חזרו לתיקון', rev ? 'gold' : '');
stats += stat(q.gfxP.length, 'ממתינות לאישור לקוח/הנהלה');
q.gfxQ.sort((a, b) => ((a.queue_order == null ? 1e9 : a.queue_order) - (b.queue_order == null ? 1e9 : b.queue_order)) || String(a.created_at).localeCompare(String(b.created_at)));
q.gfxDl = dl; q.gfxNow = now;
}

/* --- הגיליון הקרוב --- */
let issueBox = '';
if (q.nextIssue) {
const i = q.nextIssue;
issueBox = `<div class="card card-pad">
<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
<div><b style="font-size:1.05rem">גיליון ${i.issue_number}</b>
<span class="muted"> · חלוקה ${heDate(i.publish_date)} · דדליין מודעות ${heDateTime(i.ads_deadline)}</span></div>
${pill('issue', i.status)}
</div></div>`;
}

/* --- רשימות עבודה --- */
let lists = '<div class="dash-grid">';
if (q.leads) {
const followups = q.leads.filter(l => l.follow_up && l.follow_up <= today()).slice(0, 8);
lists += dashList('לידים למעקב היום', followups.map(l =>
`<li onclick="openPage('leads')" style="cursor:pointer"><span>${esc(l.name)}</span>${pill('lead', l.status)}</li>`), 'אין לידים למעקב 👍');
}
if (q.newAds) {
lists += dashList('מודעות שהתקבלו — לניתוב', q.newAds.slice(0, 8).map(a =>
`<li onclick="openPage('ads')" style="cursor:pointer"><span>${esc(a.title)}</span><span class="muted">${esc(nameOf('customers', a.customer_id))}</span></li>`), 'אין מודעות ממתינות');
}
if (q.articles) {
const late = q.articles.filter(a => a.deadline && a.deadline < today());
lists += dashList('כתבות באיחור', late.slice(0, 8).map(a =>
`<li onclick="openPage('articles')" style="cursor:pointer"><span>${esc(a.title)}</span><span style="color:var(--danger)">${heDate(a.deadline)}</span></li>`), 'אין איחורים 👍');
}
if (q.gfxQ) {
lists += dashList('הבאות בתור', q.gfxQ.slice(0, 8).map(a => {
const t = q.gfxDl(a), late = t != null && t < q.gfxNow;
return `<li onclick="openPage('graphics')" style="cursor:pointer"><span>${esc(a.title)}${a.revision_note ? ' <span class="pill amber">בתיקון</span>' : ''}</span><span class="muted" style="${late ? 'color:var(--danger);font-weight:700' : ''}">${t != null ? heDateTime(new Date(t).toISOString()) : ''}</span></li>`;
}), 'התור ריק 🎉');
lists += dashList('ממתינות לאישור', q.gfxP.slice(0, 8).map(a =>
`<li onclick="openPage('graphics')" style="cursor:pointer"><span>${esc(a.title)}</span><span class="muted">${!a.proof_cust_at && !a.proof_mgmt_at ? 'לקוח + הנהלה' : !a.proof_cust_at ? 'ממתין ללקוח' : 'ממתין להנהלה'}</span></li>`), 'אין ממתינות');
}
lists += '</div>';

el.innerHTML = `
<div class="page-head"><h2>שלום, ${esc(profile.full_name)} 👋</h2>
<span class="muted">${new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })}</span></div>
<div class="stats">${stats}</div>
${issueBox}
<div style="height:18px"></div>
${lists}`;
}
};

function stat(num, label, cls = '') { return `<div class="stat animate-fade-in ${cls}"><div class="num">${num}</div><div class="lbl">${label}</div></div>`; }
function dashList(title, items, emptyText) {
return `<div class="card card-pad animate-fade-in"><b>${title}</b><ul class="dash-list" style="margin-top:8px">
${items.length ? items.join('') : `<li class="muted">${emptyText}</li>`}</ul></div>`;
}

/* ---------- 5. שעון נוכחות בתפריט ---------- */
async function updateClockButton() {
const btn = document.getElementById('clockBtn');
if (!btn) return;
const { data } = await db.from('attendance').select('id').eq('profile_id', profile.id).is('clock_out', null).limit(1);
const isIn = data && data.length > 0;
btn.textContent = isIn ? '⏹ יציאה' : '▶ כניסה';
btn.classList.toggle('clocked', isIn);
btn.dataset.state = isIn ? 'in' : 'out';
}

async function toggleClock() {
const btn = document.getElementById('clockBtn');
try {
if (btn.dataset.state === 'in') { await run(db.rpc('clock_out')); toast('יציאה נרשמה. יום טוב!'); }
else { await run(db.rpc('clock_in')); toast('כניסה נרשמה. בהצלחה!'); }
await updateClockButton();
} catch (e) { /* הוצג toast */ }
}

/* ---------- 6. חיפוש גלובלי ---------- */
let _searchTimer = null;
let _searchSeq = 0;
function globalSearch(term) {
clearTimeout(_searchTimer);
const box = document.getElementById('searchResults');
if (!term || term.length < 2) { box.classList.add('hidden'); return; }
_searchTimer = setTimeout(async () => {
const seq = ++_searchSeq;
// פסיק/סוגריים שוברים את תחביר ה-or של PostgREST ("כהן, בני" החזיר שגיאה
// ו"לא נמצא"); מחליפים ברווח כדי שהחיפוש עדיין ימצא את השם
const like = `%${term.replace(/[,()"]/g, ' ').trim()}%`;
const [leads, customers, ads, articles] = await Promise.all([
['admin', 'sales'].includes(profile.role) ? db.from('leads').select('id,name,phone').or(`name.ilike.${like},phone.ilike.${like}`).limit(5) : { data: [] },
profile.role !== 'graphics' ? db.from('customers').select('id,name,phone').or(`name.ilike.${like},phone.ilike.${like}`).limit(5) : { data: [] },
db.from('ads').select('id,title').ilike('title', like).limit(5),
['admin', 'editor'].includes(profile.role) ? db.from('articles').select('id,title').ilike('title', like).limit(5) : { data: [] },
]);
if (seq !== _searchSeq) return; // תשובה איטית של חיפוש ישן לא דורסת את החדש
const items = [
...(leads.data || []).map(r => ({ kind: 'ליד', label: r.name + (r.phone ? ' · ' + r.phone : ''), page: 'leads', id: r.id })),
...(customers.data || []).map(r => ({ kind: 'לקוח', label: r.name, page: 'customers', id: r.id })),
...(ads.data || []).map(r => ({ kind: 'מודעה', label: r.title, page: 'ads' })),
...(articles.data || []).map(r => ({ kind: 'כתבה', label: r.title, page: 'articles' })),
];
box.innerHTML = items.length
? items.map(i => `<div class="sr-item" onclick="searchGo('${i.page}',${i.id || 'null'})">
<div class="sr-kind">${i.kind}</div>${esc(i.label)}</div>`).join('')
: '<div class="sr-item muted">לא נמצא</div>';
box.classList.remove('hidden');
}, 300);
}

function searchGo(page, id) {
document.getElementById('searchResults').classList.add('hidden');
document.getElementById('searchInput').value = '';
if (page === 'customers' && id) { openPage('customers').then(() => window.openCustomerCard && openCustomerCard(id)); }
else if (page === 'leads' && id) { openPage('leads').then(() => window.openLeadCard && openLeadCard(id)); }
else openPage(page);
}

document.addEventListener('click', ev => {
if (!ev.target.closest('.search-wrap')) {
const box = document.getElementById('searchResults');
if (box) box.classList.add('hidden');
}
});

/* התחלה */
window.addEventListener('DOMContentLoaded', boot);
