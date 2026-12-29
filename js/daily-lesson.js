/* ============================================================
daily-lesson.js — "השיעור של היום" לסוכני המכירות + משוב אחרי שיחה
------------------------------------------------------------
שיעור הבוקר: בכניסה הראשונה של היום, סוכן מכירות (role = sales) רואה
חלון עם שיעור אחד מטבלת daily_lessons, לפי הסדר (seq). כל יום עבודה
(ראשון עד שישי) מתקדמים בשיעור אחד, ואחרי האחרון חוזרים לראשון. בשבת
לא מוצג כלום. החלון מופיע פעם אחת ביום לכל משתמש (localStorage).
openDailyLesson() פותח אותו שוב (למשל לבדיקה מהקונסול).
  הפעלה: settings daily_lesson_enabled = '1'
  יום ההתחלה (השיעור הראשון): settings daily_lesson_start = 'YYYY-MM-DD'
  (בלי — מתחילים מהיום שבו הטבלה נקראה לראשונה במחשב הזה).

משוב אחרי שיחה: בפאנל תובנות ה-AI של כל שיחה (ai.js) מופיע טופס קצר
של 3 שאלות שהנציגה ממלאת על עצמה, ונשמר בטבלת call_feedback.
  הפעלה: settings call_feedback_enabled = '1'

שתי הטבלאות במיגרציה 2026-12-30_daily_lessons_call_feedback.sql.
כבויים כברירת מחדל בכל מופע.
============================================================ */

'use strict';

function dailyLessonOn() {
  return String((cache.settings || {}).daily_lesson_enabled || '0') === '1';
}
function callFeedbackOn() {
  return String((cache.settings || {}).call_feedback_enabled || '0') === '1';
}

/* מספר ימי העבודה (ראשון–שישי) מיום ההתחלה ועד היום, לא כולל היום עצמו */
function _dlWorkdaysSince(startIso) {
  const start = new Date(startIso + 'T12:00:00');
  const now = new Date(today() + 'T12:00:00');
  if (isNaN(start) || now <= start) return 0;
  let n = 0;
  for (let d = new Date(start); d < now; d.setDate(d.getDate() + 1)) if (d.getDay() !== 6) n++;
  return n;
}

let _dlLessons = null;
async function _dlLoad() {
  if (_dlLessons) return _dlLessons;
  const { data, error } = await db.from('daily_lessons').select('id,seq,title,body').eq('active', true).order('seq');
  if (error) { console.error('daily_lessons', error); return []; }
  _dlLessons = data || [];
  return _dlLessons;
}

function _dlStart() {
  const s = String((cache.settings || {}).daily_lesson_start || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let local = '';
  try { local = localStorage.getItem('dlStart') || ''; } catch (e) { }
  if (!local) { local = today(); try { localStorage.setItem('dlStart', local); } catch (e) { } }
  return local;
}

async function dailyLessonToday() {
  const list = await _dlLoad();
  if (!list.length) return null;
  return list[_dlWorkdaysSince(_dlStart()) % list.length];
}

/* טקסט פשוט → HTML: שורה שמתחילה ב-"- " היא נקודה, **מודגש**, שורה ריקה = הפסקה */
function _dlFormat(body) {
  const lines = String(body || '').split('\n');
  let html = '', inList = false;
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  lines.forEach(raw => {
    const l = raw.trim();
    const m = l.match(/^(-|\d+\.)\s+(.*)$/);
    if (m) {
      if (!inList) { html += '<ul style="margin:6px 0;padding-inline-start:20px">'; inList = true; }
      html += `<li style="margin:4px 0">${inline(m[2])}</li>`;
      return;
    }
    if (inList) { html += '</ul>'; inList = false; }
    if (l) html += `<p style="margin:8px 0">${inline(l)}</p>`;
  });
  if (inList) html += '</ul>';
  return html;
}

async function openDailyLesson() {
  const ls = await dailyLessonToday();
  if (!ls) { toast('עוד אין שיעורים במערכת', true); return; }
  const m = document.getElementById('viewModal'), b = document.getElementById('viewBack');
  if (!m || !b) return;
  m.innerHTML = `<h2 style="margin-top:0">📚 השיעור של היום · ${esc(ls.title || '')}</h2>
    <div style="font-size:.97rem;line-height:1.6">${_dlFormat(ls.body)}</div>
    <div style="margin-top:14px;text-align:left">
      <button class="btn" onclick="document.getElementById('viewBack').classList.remove('open')">קראתי, יום מוצלח</button>
    </div>`;
  b.classList.add('open');
}

/* נקרא אחרי הכניסה: פעם ביום לכל משתמש, רק לסוכן מכירות, לא בשבת */
async function dailyLessonMaybeShow() {
  try {
    if (!dailyLessonOn() || !profile || profile.role !== 'sales') return;
    if (new Date().getDay() === 6) return;
    const key = 'dlSeen_' + profile.id + '_' + today();
    let seen = false;
    try { seen = localStorage.getItem(key) === '1'; } catch (e) { }
    if (seen) return;
    const ls = await dailyLessonToday();
    if (!ls) return;
    try { localStorage.setItem(key, '1'); } catch (e) { }
    openDailyLesson();
  } catch (e) { console.error('daily lesson', e); }
}

/* ---------- משוב הנציגה אחרי שיחה (מוצג בתוך פאנל ה-AI) ---------- */
async function cfbLoad(ids) {
  if (!callFeedbackOn() || !ids.length) return {};
  const { data, error } = await db.from('call_feedback').select('*').in('call_analysis_id', ids).order('created_at');
  if (error) { console.error('call_feedback', error); return {}; }
  const out = {};
  (data || []).forEach(r => { out[r.call_analysis_id] = r; });
  return out;
}

function cfbHtml(a, fb) {
  if (!callFeedbackOn()) return '';
  const box = 'margin-top:10px;background:#f4f8ff;border:1px solid #cfdcf5;border-radius:10px;padding:10px';
  if (fb) {
    return `<div style="${box}"><div class="lbl" style="font-weight:700;margin-bottom:4px">המשוב שלי על השיחה</div>
      <div>איך הרגשתי: <b>${esc(String(fb.feeling))}/10</b> · הבנתי את A ואת B: <b>${esc(fb.understood_ab || '')}</b></div>
      ${fb.one_thing ? `<div>דבר אחד לשיחה הבאה: ${esc(fb.one_thing)}</div>` : ''}</div>`;
  }
  const id = Number(a.id);
  const opts = Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  return `<div id="cfb_${id}" style="${box}">
    <div class="lbl" style="font-weight:700;margin-bottom:6px">המשוב שלי על השיחה</div>
    <label style="display:block;margin:4px 0">1. מאחד עד עשר, איך הרגשתי בשיחה?
      <select id="cfbF_${id}"><option value="">בחירה</option>${opts}</select></label>
    <label style="display:block;margin:4px 0">2. האם הבנתי איפה הלקוח נמצא היום (A) ולאן הוא רוצה להגיע (B)?
      <select id="cfbU_${id}"><option value="">בחירה</option><option>כן</option><option>חלקית</option><option>לא</option></select></label>
    <label style="display:block;margin:4px 0">3. מהו דבר אחד שאעשה טוב יותר בשיחה הבאה?
      <input id="cfbO_${id}" type="text" style="width:100%" maxlength="300"></label>
    <button class="btn btn-sm" style="margin-top:6px" onclick="cfbSave(${id})">שמירת המשוב</button>
  </div>`;
}

async function cfbSave(id) {
  const f = Number((document.getElementById('cfbF_' + id) || {}).value || 0);
  const u = (document.getElementById('cfbU_' + id) || {}).value || '';
  const o = String((document.getElementById('cfbO_' + id) || {}).value || '').trim();
  if (!f || !u || !o) { toast('צריך לענות על שלוש השאלות', true); return; }
  const { data, error } = await db.from('call_feedback')
    .insert({ call_analysis_id: id, feeling: f, understood_ab: u, one_thing: o }).select().single();
  if (error) { console.error('call_feedback save', error); toast('המשוב לא נשמר: ' + error.message, true); return; }
  const el = document.getElementById('cfb_' + id);
  if (el) el.outerHTML = cfbHtml({ id }, data);
  toast('המשוב נשמר, תודה');
}
