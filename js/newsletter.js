/* ============================================================
newsletter.js — תפוצת הגיליון לקוראים במייל (Amazon SES)
------------------------------------------------------------
דף "מנויי הגיליון" (מנהל בלבד, בקבוצת "עיתון"):
1. מצב החיבור ל-SES ומתג ראשי
2. שליחת גיליון למנויים: בחירת גיליון, מייל בדיקה, שליחה במנות עם התקדמות
3. נוסח המייל וכתובת השולח
4. רשימת המנויים: הוספה, ייבוא מהדבקה, הסרה/החזרה, ייצוא
נפרד מ"דיוור הגליון" הישן (send-issue, ג'ימייל ללקוחות) — לא נוגע בו.
השליחה עצמה בפונקציה newsletter-send, וההסרה בלחיצה ב-newsletter-public.
טבלאות: newsletter_subscribers, newsletter_sends (מיגרציה 2026-12-23).
============================================================ */
'use strict';

let _nlSubs = [];
let _nlIssues = [];
let _nlFilter = '';
let _nlBusy = false;

const NL_MISSING_TEXT = {
  'aws-credentials': 'מפתחות AWS (AWS_SES_ACCESS_KEY_ID ו-AWS_SES_SECRET_ACCESS_KEY) ב-Supabase ← Edge Functions ← Secrets',
  'from-email': 'כתובת שולח על הדומיין של העיתון (למטה, בנוסח המייל)',
  'app-base-url': 'כתובת האתר — נשמרת אוטומטית כשמנהל נכנס למערכת מהאתר',
};
const NL_ERR_TEXT = {
  disabled: 'השליחה כבויה — הדלק את המתג "שליחה למנויים פעילה"',
  shabbat: 'לא שולחים בשבת (שישי 14:00 עד מוצאי שבת 21:00)',
  'issue-has-no-pdf': 'לגיליון הזה עוד לא הועלה PDF בארכיון',
  'missing-config': 'חסרות הגדרות לשליחה — ראה את הכרטיס העליון',
  'bad-test-address': 'כתובת הבדיקה לא תקינה',
  'no-ai-key': 'חסר מפתח AI ‏(ANTHROPIC_API_KEY) ב-Supabase',
  'ai-no-credit': 'נגמר הקרדיט של שירות ה-AI (Anthropic)',
  'pdf-too-big': 'קובץ ה-PDF גדול מדי להכנת תקציר — אפשר לכתוב אותו ידנית',
  'summary-failed': 'הכנת התקציר נכשלה — אפשר לנסות שוב או לכתוב ידנית',
};
function _nlErr(data, error) {
  const code = (data && data.error) || (error && error.message) || 'לא ידוע';
  return NL_ERR_TEXT[code] || code;
}
async function _nlCall(body) {
  const { data, error } = await db.functions.invoke('newsletter-send', { body });
  // invoke מחזיר error גם על 400; התוכן עדיין בתשובה
  let d = data;
  if (!d && error && error.context && typeof error.context.json === 'function') { try { d = await error.context.json(); } catch (e) { } }
  return { data: d, error };
}

Pages.newsletter = {
  render: async (el) => {
    if (profile.role !== 'admin') { el.innerHTML = '<div class="empty">לדף הזה יש גישה למנהל בלבד</div>'; return; }
    let tableErr = null;
    try {
      _nlSubs = await runAll((f, t) => db.from('newsletter_subscribers').select('id,email,name,status,source,created_at,unsubscribed_at').order('id').range(f, t), 'טעינת מנויים');
    } catch (e) { tableErr = e; _nlSubs = []; }
    if (tableErr) {
      el.innerHTML = `<div class="card card-pad"><b>📨 מנויי הגיליון</b>
        <p class="muted" style="margin-top:6px">הטבלאות של התפוצה עוד לא קיימות במסד. צריך להריץ פעם אחת את המיגרציה
        <code dir="ltr">migrations/2026-12-23_newsletter_subscribers.sql</code> ב-SQL Editor של Supabase.</p></div>`;
      return;
    }
    // רק גיליונות שהועלה להם PDF (מסננים כאן ולא בשאילתה: גיליונות עתידיים פתוחים בלי PDF).
    // הראשון ברשימה, ברירת המחדל, הוא הגיליון האחרון שיש לו PDF, כלומר גיליון השבוע.
    _nlIssues = ((await run(db.from('issues').select('id,issue_number,publish_date,pdf_path').order('issue_number', { ascending: false }).limit(200))) || [])
      .filter(i => i.pdf_path).slice(0, 60);
    const st = cache.settings || {};
    const on = String(st.newsletter_enabled || '0') === '1';
    const active = _nlSubs.filter(s => s.status === 'active').length;
    el.innerHTML = `
<div class="page-head"><h2>📨 מנויי הגיליון</h2>
<div class="actions"><span class="muted">${active} מנויים פעילים מתוך ${_nlSubs.length}</span></div></div>

<div class="card card-pad" id="nlStatus" style="margin-bottom:14px"><b>חיבור לשליחה</b><div class="muted" style="margin-top:6px">בודק...</div></div>

<div class="card card-pad" style="margin-bottom:14px">
<b>שליחת הגיליון למנויים</b>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" ${on ? 'checked' : ''} onchange="nlToggle(this.checked)" style="width:18px;height:18px"> שליחה למנויים פעילה
</label>
<div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
<select id="nlIssue" style="width:auto" onchange="nlIssueStatus()">
${_nlIssues.map(i => `<option value="${i.id}">גיליון ${i.issue_number}${i.publish_date ? ' · ' + heDate(i.publish_date) : ''}</option>`).join('') || '<option value="">אין גיליון עם PDF בארכיון</option>'}
</select>
<button class="btn btn-sm btn-ghost" onclick="nlTest()">✉ מייל בדיקה</button>
<button class="btn btn-sm" id="nlSendBtn" onclick="nlSend(false)">📨 שליחה למנויים</button>
<button class="btn btn-sm btn-ghost hidden" id="nlRetryBtn" onclick="nlSend(true)">↻ שליחה חוזרת לכושלים</button>
</div>
<div id="nlIssueBox" class="muted" style="margin-top:8px;font-size:.85rem"></div>
<div class="field" style="margin-top:12px"><label>מה בגיליון — נכנס למייל מעל הכפתור, שורה לכל פריט (ריק = בלי תקציר)</label>
<textarea id="nlSummary" rows="4" oninput="_nlSumDirty=true" placeholder="המערכת מכינה את התקציר מה-PDF של הגיליון..."></textarea></div>
<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
<button class="btn btn-sm btn-ghost" onclick="nlSaveSummary()">שמירת התקציר</button>
<button class="btn btn-sm btn-ghost" id="nlSumRegen" onclick="nlRegenSummary(false)">↻ הכנה מחדש מה-PDF</button>
<span id="nlSumMsg" class="muted" style="font-size:.8rem"></span>
</div>
</div>

<div class="card card-pad" style="margin-bottom:14px">
<b>נוסח המייל</b>
<div class="grid2" style="margin-top:8px">
<div class="field"><label>כתובת השולח (על הדומיין של העיתון) *</label><input id="nlFrom" dir="ltr" value="${esc(st.newsletter_from_email || '')}" placeholder="gilayon@example.co.il"></div>
<div class="field"><label>שם השולח</label><input id="nlFromName" value="${esc(st.newsletter_from_name || '')}" placeholder="@@PAPER_NAME@@"></div>
<div class="field"><label>תשובות למייל יגיעו אל</label><input id="nlReply" dir="ltr" value="${esc(st.newsletter_reply_to || '')}" placeholder="@@PAPER_EMAIL@@"></div>
<div class="field"><label>נושא ([מספר], [תאריך])</label><input id="nlSubj" value="${esc(st.newsletter_subject || '')}" placeholder="@@PAPER_NAME@@ — גיליון [מספר]"></div>
</div>
<div class="field"><label>פתיחה ([שם] = שם המנוי אם יש, [מספר], [תאריך])</label>
<textarea id="nlIntro" rows="3" placeholder="שלום [שם],&#10;גיליון [מספר] של @@PAPER_NAME@@ כבר כאן. קריאה נעימה!">${esc(st.newsletter_intro || '')}</textarea></div>
<p class="muted" style="font-size:.8rem">במייל יש כפתור "לקריאת הגיליון" (קישור ל-PDF, בלי קובץ מצורף) וקישור להסרה בלחיצה אחת.</p>
<button class="btn btn-sm" onclick="nlSaveTmpl()">שמירת נוסח</button>
</div>

<div class="card card-pad" id="nlSignup" style="margin-bottom:14px"><b>הרשמה עצמית וכתובות שחוזרות</b><div class="muted" style="margin-top:6px">בודק...</div></div>

<div class="card card-pad" style="margin-bottom:14px">
<b>הוספת מנויים</b>
<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
<input id="nlAddEmail" dir="ltr" placeholder="מייל" style="flex:1;min-width:200px">
<input id="nlAddName" placeholder="שם (רשות)" style="flex:1;min-width:140px">
<button class="btn btn-sm" onclick="nlAddOne()">הוספה</button>
</div>
<details style="margin-top:10px"><summary style="cursor:pointer">ייבוא רשימה (הדבקה)</summary>
<p class="muted" style="font-size:.8rem;margin:6px 0">מדביקים כתובות מכל מקור: אחת בשורה, או שורות "מייל, שם" מאקסל. כתובות כפולות ומי שהסיר את עצמו בעבר — מדולגים.</p>
<textarea id="nlImport" rows="6" dir="ltr" placeholder="a@example.com, ישראל ישראלי&#10;b@example.com"></textarea>
<button class="btn btn-sm" style="margin-top:6px" onclick="nlImport()">ייבוא</button>
</details>
</div>

<div class="card">
<div style="display:flex;gap:8px;padding:12px;flex-wrap:wrap;align-items:center">
<input id="nlSearch" placeholder="חיפוש מייל או שם..." value="${esc(_nlFilter)}" oninput="_nlFilter=this.value;nlDrawTable()" style="flex:1;min-width:180px">
<button class="btn btn-sm btn-ghost" onclick="nlExport()">⬇ ייצוא</button>
</div>
<div id="nlTable"></div>
</div>`;
    nlDrawTable();
    nlIssueStatus();
  }
};

function nlDrawTable() {
  const box = document.getElementById('nlTable'); if (!box) return;
  const q = _nlFilter.trim().toLowerCase();
  const rows = _nlSubs.filter(s => !q || (s.email || '').toLowerCase().includes(q) || (s.name || '').toLowerCase().includes(q))
    .slice().reverse();
  const stLabel = { active: '<span style="color:var(--ok)">פעיל</span>', pending: '<span class="muted">ממתין לאישור במייל</span>', unsubscribed: '<span class="muted">הוסר</span>', bounced: '<span style="color:var(--err,#c00)">מייל חוזר</span>' };
  renderTable(box, rows.slice(0, 500), [
    { h: 'מייל', f: r => `<span dir="ltr">${esc(r.email)}</span>` },
    { h: 'שם', f: r => esc(r.name || '') },
    { h: 'מצב', f: r => (stLabel[r.status] || esc(r.status)) + (r.unsubscribed_at ? `<div class="muted" style="font-size:.74rem">${heDateTime(r.unsubscribed_at)}</div>` : '') },
    { h: 'נוסף', f: r => heDate(r.created_at) },
    { h: '', f: r => r.status === 'active'
        ? `<button class="btn btn-sm btn-ghost" onclick="nlSetStatus(${r.id},'unsubscribed')">הסרה</button>`
        : `<button class="btn btn-sm btn-ghost" onclick="nlSetStatus(${r.id},'active')">החזרה</button>` },
  ], { empty: q ? 'לא נמצאו מנויים' : 'אין עדיין מנויים — הוסיפו כתובת או ייבאו רשימה' });
  if (rows.length > 500) box.insertAdjacentHTML('beforeend', `<div class="muted" style="padding:8px 12px;font-size:.8rem">מוצגים 500 מתוך ${rows.length} — אפשר לחפש</div>`);
}

async function nlIssueStatus() {
  const sel = document.getElementById('nlIssue');
  const box = document.getElementById('nlIssueBox');
  const stBox = document.getElementById('nlStatus');
  const issueId = sel && Number(sel.value) || null;
  const { data, error } = await _nlCall({ action: 'status', issue_id: issueId });
  if (!data || !data.ok) {
    if (stBox) stBox.innerHTML = `<b>חיבור לשליחה</b><div style="margin-top:6px;color:var(--err,#c00)">לא הצלחתי לבדוק: ${esc(_nlErr(data, error))}.
      ייתכן שהפונקציה newsletter-send עוד לא נפרסה.</div>`;
    return;
  }
  if (stBox) {
    const miss = (data.missing || []);
    stBox.style.borderRight = '4px solid ' + (miss.length ? 'var(--warn,#e0a000)' : 'var(--ok)');
    stBox.innerHTML = `<b>חיבור לשליחה</b>` + (miss.length
      ? `<div style="margin-top:6px">כדי לשלוח חסר:</div><ul style="margin:4px 18px 0">${miss.map(m => `<li>${esc(NL_MISSING_TEXT[m] || m)}</li>`).join('')}</ul>`
      : `<div class="muted" style="margin-top:6px">מוכן לשליחה דרך Amazon SES (אזור ${esc(data.region)}). ${data.enabled ? '' : 'המתג כבוי.'}</div>`)
      + (data.shabbat ? `<div style="margin-top:6px">🕯️ עכשיו שבת — השליחה תיפתח במוצאי שבת 21:00.</div>` : '');
  }
  if (!box) return;
  if (!data.issue) { box.textContent = ''; return; }
  const c = data.counts || {};
  const parts = [`${data.active} מנויים פעילים`];
  if (c.sent) parts.push(`✓ נשלח ל-${c.sent}`);
  if (c.clicked) parts.push(`👁 ${c.clicked} פתחו את הגיליון`);
  if (c.failed) parts.push(`⚠ ${c.failed} נכשלו`);
  if (c.pending || c.sending) parts.push(`⏳ ${(c.pending || 0) + (c.sending || 0)} ממתינים`);
  if (c.sent && data.not_yet) parts.push(`${data.not_yet} מנויים חדשים עוד לא קיבלו`);
  box.textContent = parts.join(' · ');
  _nlShowSummary(data);
  nlDrawSignup(data);
  const retry = document.getElementById('nlRetryBtn');
  if (retry) retry.classList.toggle('hidden', !c.failed);
  const sendBtn = document.getElementById('nlSendBtn');
  if (sendBtn) sendBtn.textContent = c.sent ? '📨 השלמה למי שעוד לא קיבל' : '📨 שליחה למנויים';
}

async function nlToggle(on) {
  await run(db.from('settings').upsert({ key: 'newsletter_enabled', value: on ? '1' : '0' }));
  cache.settings.newsletter_enabled = on ? '1' : '0';
  toast(on ? 'השליחה למנויים הופעלה' : 'השליחה למנויים כובתה');
  nlIssueStatus();
}

async function nlSaveTmpl() {
  const v = id => ((document.getElementById(id) || {}).value || '').trim();
  const from = v('nlFrom'), reply = v('nlReply');
  const okMail = s => !s || /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(s);
  if (!okMail(from) || !okMail(reply)) { toast('כתובת מייל לא תקינה', true); return; }
  if (/@(gmail|googlemail|yahoo|hotmail|outlook|walla)\./i.test(from)) { toast('כתובת השולח צריכה להיות על הדומיין של העיתון, לא ג\'ימייל וכדומה', true); return; }
  const rows = [
    { key: 'newsletter_from_email', value: from },
    { key: 'newsletter_from_name', value: v('nlFromName') },
    { key: 'newsletter_reply_to', value: reply },
    { key: 'newsletter_subject', value: v('nlSubj') },
    { key: 'newsletter_intro', value: v('nlIntro') },
  ];
  await run(db.from('settings').upsert(rows));
  rows.forEach(r => cache.settings[r.key] = r.value);
  toast('הנוסח נשמר');
  nlIssueStatus();
}

// ---------- תקציר "מה בגיליון" ----------
let _nlSumIssue = null, _nlSumDirty = false, _nlSumBusy = false;
function _nlSumMsg(t) { const m = document.getElementById('nlSumMsg'); if (m) m.textContent = t || ''; }
function _nlShowSummary(data) {
  const ta = document.getElementById('nlSummary'); if (!ta || !data.issue) return;
  const changed = _nlSumIssue !== data.issue.id;
  if (!changed && _nlSumDirty) return; // לא דורסים עריכה שלא נשמרה
  _nlSumIssue = data.issue.id;
  const s = data.summary || {};
  if (s.exists) { ta.value = s.text || ''; _nlSumDirty = false; _nlSumMsg(s.text ? '' : 'אין תקציר לגיליון הזה'); return; }
  if (changed || !_nlSumBusy) { ta.value = ''; _nlSumDirty = false; }
  if (data.issue.has_pdf) nlRegenSummary(true);
}
async function nlRegenSummary(auto) {
  const issueId = _nlSumIssue; if (!issueId || _nlSumBusy) return;
  if (!auto && _nlSumDirty && !confirm('להחליף את מה שכתבת בתקציר חדש מה-PDF?')) return;
  _nlSumBusy = true; _nlSumMsg('⏳ מכין תקציר מה-PDF של הגיליון (עד דקה)...');
  const btn = document.getElementById('nlSumRegen'); if (btn) btn.disabled = true;
  try {
    const { data, error } = await _nlCall({ action: 'summary', issue_id: issueId, regenerate: !auto });
    if (_nlSumIssue !== issueId) return; // בינתיים נבחר גיליון אחר
    if (!data || !data.ok) { _nlSumMsg('⚠ ' + _nlErr(data, error)); return; }
    const ta = document.getElementById('nlSummary');
    if (ta && !(auto && _nlSumDirty)) { ta.value = data.text || ''; _nlSumDirty = false; }
    _nlSumMsg(data.generated ? '✓ התקציר הוכן אוטומטית — אפשר לערוך ולשמור' : '');
  } finally { _nlSumBusy = false; if (btn) btn.disabled = false; }
}
async function nlSaveSummary(silent) {
  const issueId = _nlSumIssue; const ta = document.getElementById('nlSummary');
  if (!issueId || !ta) return true;
  const { data, error } = await _nlCall({ action: 'save_summary', issue_id: issueId, text: ta.value });
  if (!data || !data.ok) { toast('שמירת התקציר נכשלה: ' + _nlErr(data, error), true); return false; }
  ta.value = data.text || ''; _nlSumDirty = false;
  if (!silent) toast('✓ התקציר נשמר');
  _nlSumMsg(data.text ? '' : 'אין תקציר לגיליון הזה');
  return true;
}
// לפני בדיקה/שליחה: עריכה שלא נשמרה נשמרת קודם, כדי שהמייל ייצא כפי שנראה בתיבה
async function _nlFlushSummary(issueId) {
  if (_nlSumDirty && _nlSumIssue === issueId) return await nlSaveSummary(true);
  return true;
}

async function nlTest() {
  const issueId = Number((document.getElementById('nlIssue') || {}).value) || null;
  if (!(await _nlFlushSummary(issueId))) return;
  const to = prompt('לאיזו כתובת לשלוח מייל בדיקה?', (profile && profile.email) || '');
  if (!to) return;
  toast('שולח מייל בדיקה...');
  const { data, error } = await _nlCall({ action: 'test', to: to.trim(), issue_id: issueId });
  if (!data || !data.ok) { toast('הבדיקה נכשלה: ' + _nlErr(data, error), true); return; }
  toast('✓ מייל הבדיקה נשלח ל-' + to);
}

async function nlSend(retryFailed) {
  if (_nlBusy) return;
  const sel = document.getElementById('nlIssue');
  const issueId = sel && Number(sel.value);
  if (!issueId) { toast('בחר גיליון', true); return; }
  if (!(await _nlFlushSummary(issueId))) return;
  const { data: s, error: sErr } = await _nlCall({ action: 'status', issue_id: issueId });
  if (!s || !s.ok) { toast('שגיאה: ' + _nlErr(s, sErr), true); return; }
  if ((s.missing || []).length) { toast(NL_ERR_TEXT['missing-config'], true); return; }
  const c = s.counts || {};
  const num = s.issue && s.issue.number;
  const n = retryFailed ? c.failed : (s.not_yet + (c.pending || 0));
  if (!n) { toast(retryFailed ? 'אין שליחות שנכשלו' : 'כל המנויים הפעילים כבר קיבלו את הגיליון הזה'); return; }
  const q = retryFailed
    ? `לנסות שוב לשלוח את גיליון ${num} ל-${n} כתובות שנכשלו?\n(חלק מהן אולי כבר קיבלו — אם השליחה נקטעה באמצע)`
    : (c.sent ? `גיליון ${num} כבר נשלח ל-${c.sent} מנויים.\nלשלוח ל-${n} שעוד לא קיבלו?` : `לשלוח את גיליון ${num} ל-${n} מנויים?`);
  if (!confirm(q)) return;
  _nlBusy = true;
  const box = document.getElementById('nlIssueBox');
  const btn = document.getElementById('nlSendBtn'); if (btn) btn.disabled = true;
  let sent = 0, failed = 0, first = true;
  try {
    for (let round = 0; round < 60; round++) {
      const { data, error } = await _nlCall({ action: 'send', issue_id: issueId, retry_failed: retryFailed && first });
      first = false;
      if (!data || !data.ok) { toast('השליחה נעצרה: ' + _nlErr(data, error), true); break; }
      sent += data.sent || 0; failed += data.failed || 0;
      if (box) box.textContent = `שולח... נשלחו ${sent}${failed ? ' · ⚠ ' + failed + ' נכשלו' : ''} · נשארו ${data.remaining}`;
      if (!data.remaining) { toast(`✓ גיליון ${num} נשלח ל-${sent} מנויים` + (failed ? ` · ⚠ ${failed} נכשלו` : '')); break; }
    }
  } finally {
    _nlBusy = false;
    if (btn) btn.disabled = false;
    nlIssueStatus();
  }
}

function _nlParse(text) {
  const out = [];
  const seen = new Set();
  String(text || '').split(/\r?\n/).forEach(line => {
    const m = line.match(/[^\s,;<>"'()]+@[^\s,;<>"'()]+\.[^\s,;<>"'()]+/);
    if (!m) return;
    const email = m[0].toLowerCase().replace(/\.$/, '');
    if (seen.has(email)) return;
    seen.add(email);
    const name = line.replace(m[0], '').replace(/[<>"]/g, '').replace(/^[\s,;\t]+|[\s,;\t]+$/g, '').trim();
    out.push({ email, name: name || null });
  });
  return out;
}

async function _nlInsert(list, source) {
  const existing = new Map(_nlSubs.map(s => [String(s.email).toLowerCase(), s]));
  const fresh = [], wasUnsub = [], dup = [];
  list.forEach(r => {
    const ex = existing.get(r.email);
    if (!ex) fresh.push({ email: r.email, name: r.name, source, status: 'active' });
    else if (ex.status !== 'active') wasUnsub.push(r.email);
    else dup.push(r.email);
  });
  for (let i = 0; i < fresh.length; i += 500) {
    await run(db.from('newsletter_subscribers').insert(fresh.slice(i, i + 500)), 'שמירת מנויים');
  }
  return { added: fresh.length, wasUnsub: wasUnsub.length, dup: dup.length };
}

async function nlAddOne() {
  const email = ((document.getElementById('nlAddEmail') || {}).value || '').trim().toLowerCase();
  const name = ((document.getElementById('nlAddName') || {}).value || '').trim();
  if (!/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(email)) { toast('כתובת מייל לא תקינה', true); return; }
  const r = await _nlInsert([{ email, name: name || null }], 'manual');
  if (r.wasUnsub) { toast('הכתובת הזאת הסירה את עצמה בעבר. אפשר להחזיר אותה מהטבלה אם ביקשה שוב', true); return; }
  if (r.dup) { toast('הכתובת כבר ברשימה'); return; }
  toast('✓ נוסף');
  openPage('newsletter');
}

async function nlImport() {
  const list = _nlParse((document.getElementById('nlImport') || {}).value);
  if (!list.length) { toast('לא נמצאו כתובות מייל בטקסט', true); return; }
  if (!confirm(`נמצאו ${list.length} כתובות. להוסיף אותן לרשימה?`)) return;
  const r = await _nlInsert(list, 'import');
  alert(`נוספו ${r.added} מנויים.` + (r.dup ? `\n${r.dup} כבר היו ברשימה.` : '') + (r.wasUnsub ? `\n${r.wasUnsub} הסירו את עצמם בעבר ולא הוחזרו.` : ''));
  openPage('newsletter');
}

async function nlSetStatus(id, status) {
  const s = _nlSubs.find(x => x.id === id);
  if (status === 'active' && s && s.status === 'unsubscribed' && !confirm('המנוי הסיר את עצמו. להחזיר אותו רק אם ביקש שוב לקבל את הגיליון. להחזיר?')) return;
  const patch = status === 'active' ? { status, unsubscribed_at: null } : { status, unsubscribed_at: new Date().toISOString() };
  await run(db.from('newsletter_subscribers').update(patch).eq('id', id));
  if (s) Object.assign(s, patch);
  nlDrawTable();
}

function nlExport() {
  exportCsv('מנויי-הגיליון', ['מייל', 'שם', 'מצב', 'נוסף', 'הוסר'],
    _nlSubs.map(s => [s.email, s.name || '', s.status, heDate(s.created_at), s.unsubscribed_at ? heDateTime(s.unsubscribed_at) : '']));
}

/* רישום בתפריט — אחרי "ארכיון", מנהל בלבד */
(function () {
  if (typeof NAV !== 'undefined' && !NAV.some(n => n.id === 'newsletter')) {
    const idx = NAV.findIndex(n => n.id === 'archive');
    const item = { id: 'newsletter', title: 'מנויי הגיליון', icon: '📨', roles: ['admin'], group: 'עיתון' };
    if (idx >= 0) NAV.splice(idx + 1, 0, item); else NAV.push(item);
  }
})();

// ---- הרשמה עצמית (דף ציבורי) + התראות מאמזון על מיילים שחזרו ----
function nlDrawSignup(data) {
  const box = document.getElementById('nlSignup'); if (!box || !data) return;
  const link = data.signup_url || '';
  box.innerHTML = `<b>הרשמה עצמית וכתובות שחוזרות</b>
  <p class="muted" style="font-size:.85rem;margin-top:6px">קוראים נרשמים בעצמם בדף ציבורי. כל הרשמה מקבלת מייל אישור, והגיליון מתחיל להגיע רק אחרי שלוחצים עליו.
  ${data.pending_signups ? `כרגע ${data.pending_signups} ממתינים לאישור.` : ''}</p>
  ${link ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
    <input readonly dir="ltr" value="${esc(link)}" style="flex:1;min-width:220px" onclick="this.select()">
    <button class="btn btn-sm btn-ghost" onclick="nlCopy('${esc(link)}')">העתקה</button>
    <a class="btn btn-sm btn-ghost" href="${esc(link)}" target="_blank" rel="noopener">פתיחה</a></div>
    <p class="muted" style="font-size:.8rem;margin-top:4px">אפשר לשים את הקישור באתר, בגיליון המודפס או בקוד QR.</p>`
    : '<p class="muted" style="font-size:.85rem">הקישור יופיע אחרי שכתובת המערכת תישמר (בכניסת מנהל).</p>'}
  ${data.sns_url ? `<details style="margin-top:10px"><summary style="cursor:pointer;font-size:.88rem">כתובת להתראות מאמזון (מוגדרת פעם אחת)</summary>
    <p class="muted" style="font-size:.8rem;margin:6px 0">ב-AWS: SNS → נושא חדש → מינוי מסוג HTTPS לכתובת הזאת, ואז ב-SES בזהות הדומיין → Notifications → Bounce ו-Complaint לאותו נושא.
    מייל שחוזר לצמיתות יסומן "מייל חוזר", ותלונת ספאם תסיר את המנוי. לא לשתף את הכתובת.</p>
    <input readonly dir="ltr" value="${esc(data.sns_url)}" style="width:100%;font-size:.75rem" onclick="this.select()"></details>` : ''}`;
}
function nlCopy(t) {
  try { navigator.clipboard.writeText(t); toast('הקישור הועתק'); } catch (e) { prompt('להעתקה:', t); }
}
