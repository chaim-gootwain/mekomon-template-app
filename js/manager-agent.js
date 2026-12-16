/* ============================================================
manager-agent.js — סוכן המקומון (שלב א'): צ'אט סוכן למנהל
------------------------------------------------------------
- שיחה רציפה מול Edge Function ‏manager-agent (לולאת כלים של Claude):
  שאילתות נתונים (חוב, פרסומים, מי לא חויב) + הצעות פעולה כספית.
- הצעת פעולה (proposal) לא מבוצעת בשרת: היא נפתחת כאן ככרטיס
  האישור הקיים של צ'אט החשבוניות (issue / pay_existing / new_deal) —
  אותם כרטיסים, אותן הגנות, שום מסמך בלי [אשר והפק].
- תוצאת האישור/הביטול חוזרת לסוכן כ-tool_result, כדי שידע להמשיך
  ("הופק, מספר 1234") — עטיפת המאשרים בלי לגעת בקוד הקיים.
- כל שיחה נשמרת ב-agent_chats (המשכיות וביקורת); ההפקות עצמן
  ממשיכות להירשם ב-invoice_requests כמו היום.
- מאחורי דגל: settings.manager_agent_enabled ('0' כברירת מחדל),
  למנהל (admin) בלבד. מוזרק לתפריט ולהגדרות בעטיפות — בלי לגעת
  בקוד הקיים. תלוי ב-invoice-chat.js (סגנונות, בועות, כרטיסים) —
  חייב להיטען אחריו ב-ORDER של build.sh.
============================================================ */

'use strict';

function mgrAgentOn() { return String((cache.settings || {}).manager_agent_enabled || '0') === '1'; }

/* ---------- לוגיקה טהורה (ניתנת לבדיקה ב-node) ---------- */
/* תוכן הודעת המשתמש: טקסט רגיל, או סגירת הצעה תלויה + טקסט */
function mgrBuildUserContent(pendingToolUseId, text) {
  if (!pendingToolUseId) return text;
  return [
    { type: 'tool_result', tool_use_id: pendingToolUseId, content: 'המשתמש עדיין לא אישר את הכרטיס והמשיך בשיחה.' },
    { type: 'text', text }
  ];
}
/* גזירת תמליל ארוך מההתחלה, בלי לקטוע זוג tool_use/tool_result:
   ההודעה הראשונה שנשארת חייבת להיות הודעת משתמש רגילה (לא tool_result) */
function mgrTrimMessages(msgs, maxLen) {
  const max = maxLen || 40;
  const list = (msgs || []).slice();
  const isPlainUser = m => m && m.role === 'user' &&
    (typeof m.content === 'string' || !(m.content || []).some(b => b && b.type === 'tool_result'));
  while (list.length > max || (list.length && !isPlainUser(list[0]))) {
    list.shift();
    if (!list.length) break;
  }
  return list;
}

/* ---------- מצב השיחה ---------- */
let _mgrState = null;
function mgrResetState() {
  _mgrState = { chatId: null, messages: [], busy: false, pending: null, lastUserText: '', title: null, usage: { input: 0, output: 0 }, model: null };
}

/* ---------- הדף ---------- */
Pages.mgragent = {
  title: 'סוכן המקומון',
  render: async (el) => {
    invChatEnsureStyles();
    mgrResetState();
    if (!mgrAgentOn()) {
      el.innerHTML = `<div class="empty">סוכן המקומון כבוי במופע הזה.<br>מנהל יכול להדליק אותו במסך הגדרות ← "סוכן המקומון".</div>`;
      return;
    }
    el.innerHTML = `
    <div class="ic-wrap" id="mgrWrap">
      <div class="card card-pad" style="padding:12px 16px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <b>🤖 סוכן המקומון</b>
          <span style="display:flex;gap:6px">
            <button class="btn btn-sm btn-ghost" onclick="mgrShowChats()">🕘 שיחות אחרונות</button>
            <button class="btn btn-sm btn-ghost" onclick="mgrNewChat()">🗨 שיחה חדשה</button>
          </span>
        </div>
        <div class="muted" style="font-size:.83rem;margin-top:2px">
          כתוב מה שאתה צריך — שאלה על נתונים או פעולה. למשל:
          <i>"כמה חוב יש לגן ורדים?"</i> · <i>"מי עוד לא חויב על גיליון 300?"</i> ·
          <i>"תן לי את הגזירים של פסיפס"</i> · <i>"שלח תזכורת לכל מי שחייב מעל 1,000 ₪"</i> ·
          <i>"תזכיר לי להתקשר לגן ורדים ביום חמישי"</i> · <i>"תבדוק מה פתוח לפסיפס ותוציא לו מס-קבלה"</i>.
          שום מסמך לא מופק בלי אישור שלך בכרטיס.
        </div>
      </div>
      <div class="ic-log" id="icLog"></div>
      <div class="ic-inputrow">
        <input id="icInput" placeholder="מה תרצה?" autocomplete="off"
          onkeydown="if(event.key==='Enter')mgrAgentSend()">
        <button class="btn" id="icSendBtn" onclick="mgrAgentSend()">שלח</button>
      </div>
    </div>`;
    icSay('שלום! אני סוכן המקומון. אפשר לשאול אותי על חובות, פרסומים וגיליונות, או לבקש להפיק מסמכים ולפתוח עסקאות — הכול במשפט חופשי.');
    document.getElementById('icInput').focus();
  },
};

function mgrNewChat() {
  const wasOn = mgrAgentOn();
  mgrResetState();
  const log = document.getElementById('icLog');
  if (log) log.innerHTML = '';
  if (wasOn) icSay('שיחה חדשה — במה אפשר לעזור?');
  document.getElementById('icInput')?.focus();
}

function mgrSetBusy(b) {
  const btn = document.getElementById('icSendBtn');
  if (btn) { btn.disabled = b; btn.textContent = b ? '...' : 'שלח'; }
  if (_mgrState) _mgrState.busy = b;
}

/* תשובת הסוכן: escape + שורות חדשות + הדגשות **טקסט** + קישורי markdown
   [טקסט](https://...) — כך הסוכן יכול לצרף קישור PDF של מסמך שנפתח בלחיצה.
   הקלט עובר esc קודם, כך שה-URL בתוך href לא יכול לשבור את המאפיין. */
function mgrFormatReply(text) {
  return esc(String(text || ''))
    .replace(/\[([^\]\n]{1,100})\]\((https?:[^\s)<]{1,600})\)/g,
      '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, '<br>');
}

/* פירוק שורת "הצעות: א | ב" מסוף התשובה — טקסט נקי + רשימת הצעות */
function mgrSplitSuggestions(text) {
  const t = String(text || '');
  const m = t.match(/(?:^|\n)הצעות:\s*(.+?)\s*$/);
  if (!m) return { text: t, suggestions: [] };
  return {
    text: t.slice(0, m.index).trim(),
    suggestions: m[1].split('|').map(s => s.trim()).filter(Boolean).slice(0, 3),
  };
}
/* בועת תשובה של הסוכן + כפתורי המשך מהיר אם הציע */
function mgrSayReply(text) {
  const { text: clean, suggestions } = mgrSplitSuggestions(text);
  const el = icSay(mgrFormatReply(clean || text));
  if (suggestions.length && el) {
    const d = document.createElement('div');
    d.className = 'ic-choices';
    suggestions.forEach(s => {
      const b = document.createElement('button');
      b.className = 'btn btn-sm btn-ghost';
      b.textContent = s;
      b.onclick = () => { const inp = document.getElementById('icInput'); if (inp) inp.value = s; mgrAgentSend(); };
      d.appendChild(b);
    });
    el.appendChild(d);
  }
  return el;
}

/* ---------- שליחה ---------- */
async function mgrAgentSend() {
  const inp = document.getElementById('icInput');
  const text = (inp.value || '').trim();
  if (!text || (_mgrState && _mgrState.busy)) return;

  // כרטיס פתוח ששאל שם לקוח (זרימת צ'אט החשבוניות) — התשובה שייכת לכרטיס
  if (typeof _icState !== 'undefined' && _icState && _icState.pending === 'customer' && _icState.fields) {
    inp.value = '';
    icBubble(esc(text), 'ic-msg ic-user');
    mgrSetBusy(true);
    await invChatResolveCustomer(text);
    mgrSetBusy(false);
    return;
  }

  inp.value = '';
  icBubble(esc(text), 'ic-msg ic-user');
  const pendingId = _mgrState.pending && _mgrState.pending.tool_use_id;
  _mgrState.pending = null; // הכרטיס נשאר פתוח ועובד, אבל הסוכן ממשיך בלי לחכות לו
  _mgrState.messages = mgrTrimMessages(_mgrState.messages, 40);
  _mgrState.messages.push({ role: 'user', content: mgrBuildUserContent(pendingId, text) });
  _mgrState.lastUserText = text;
  await mgrCallAgent();
}

/* ---------- קריאה לסוכן וטיפול בתשובה ----------
   מסלול ראשי: זרימת SSE — עדכוני "מה הסוכן עושה עכשיו" מופיעים חיים
   בבועת ההמתנה. נפילה חזרה: הקריאה הרגילה דרך invoke (למשל כשהפונקציה
   במופע עדיין ישנה או שהזרימה נחסמה בדרך). */
const MGR_TOOL_LABELS = {
  search_customers: '🔎 מחפש לקוח...',
  get_customer_status: '💰 בודק מצב כספי...',
  get_customer_publications: '🗞️ בודק פרסומים...',
  list_issues: '🗓️ בודק גיליונות...',
  get_unbilled_ads: '🧾 בודק מי טרם חויב...',
  get_debtors: '💰 שולף רשימת חייבים...',
  get_customer_tasks: '✅ בודק משימות...',
  get_customer_documents: '📄 מחפש מסמכים...',
  get_customer_payments: '💳 בודק תשלומים...',
  propose_merge_customers: '🔗 מכין איחוד כרטיסים...',
};
/* פרטי החיבור — אותה רזולוציה של initSupabase (api.js) */
function mgrConn() {
  if (BUILT_IN_URL.startsWith('https://')) return { url: BUILT_IN_URL, key: BUILT_IN_KEY };
  try {
    const cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '');
    if (cfg && cfg.url && cfg.key) return { url: cfg.url, key: cfg.key };
  } catch (e) { }
  return null;
}
async function mgrCallStream(statusEl) {
  const conn = mgrConn();
  if (!conn || typeof ReadableStream === 'undefined') return null;
  const { data: sess } = await db.auth.getSession();
  const token = sess && sess.session && sess.session.access_token;
  if (!token) return null;
  const resp = await fetch(conn.url + '/functions/v1/manager-agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': conn.key },
    body: JSON.stringify({ messages: _mgrState.messages, stream: true }),
  });
  const ctype = resp.headers.get('Content-Type') || '';
  if (!ctype.includes('text/event-stream')) {
    // פונקציה ישנה במופע / שגיאה — התשובה היא JSON רגיל
    const j = await resp.json().catch(() => null);
    return j || { error: 'שגיאת רשת (' + resp.status + ')' };
  }
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '', final = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const line = chunk.split('\n').find(l => l.startsWith('data: '));
      if (!line) continue;
      let ev = null;
      try { ev = JSON.parse(line.slice(6)); } catch (e) { continue; }
      if (ev.type === 'status' && statusEl) statusEl.innerHTML = esc(MGR_TOOL_LABELS[ev.tool] || 'עובד... ⏳');
      else if (ev.type === 'final') final = ev.payload;
    }
  }
  return final || { error: 'הזרימה נקטעה — נסה שוב' };
}
async function mgrCallAgent() {
  mgrSetBusy(true);
  const thinking = icSay('חושב... ⏳');
  let res = null;
  try { res = await mgrCallStream(thinking); } catch (e) { res = null; }
  if (!res) {
    const r = await invChatFn('manager-agent', { messages: _mgrState.messages });
    res = r.errMsg ? { error: r.errMsg || (r.data && r.data.error) } : r.data;
  }
  thinking && thinking.remove();
  mgrSetBusy(false);
  if (!res || res.error || !res.ok) {
    // ההודעה נשארת בתמליל — שליחה נוספת תנסה שוב עם אותו הקשר
    icSayErr('שגיאה: ' + esc((res && res.error) || 'תשובה ריקה'));
    return;
  }
  const r = { data: res };
  _mgrState.messages = r.data.messages || _mgrState.messages;
  // צבירת שימוש לחישוב עלות (billed_input = קלט משוקלל מטמון, מהשרת)
  if (r.data.usage) {
    _mgrState.usage.input += Number(r.data.usage.billed_input_tokens || r.data.usage.input_tokens) || 0;
    _mgrState.usage.output += Number(r.data.usage.output_tokens) || 0;
  }
  if (r.data.model) _mgrState.model = r.data.model;
  if (r.data.reply) mgrSayReply(r.data.reply);
  if (r.data.proposal) {
    if (r.data.proposal.name === 'show_customer_clips') {
      // הצגה בדפדפן בלבד — אין מה לאשר; מציגים, מדווחים לסוכן וממשיכים
      await mgrShowClips(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_send_clips') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'send_clips' };
      await mgrProposeSendClips(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_add_customer') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'add_customer' };
      await mgrProposeAddCustomer(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_send_document') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'send_document' };
      await mgrProposeSendDocument(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_add_charge') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'add_charge' };
      await mgrProposeAddCharge(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_cancel_charges') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'cancel_charges' };
      await mgrProposeCancelCharges(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_update_ad') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'update_ad' };
      await mgrProposeUpdateAd(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_cancel_ad') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'cancel_ad' };
      await mgrProposeCancelAd(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_merge_customers') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'merge_customers' };
      await mgrProposeMergeCustomers(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_update_customer') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'update_customer' };
      await mgrProposeUpdateCustomer(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_send_pay_link') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'send_pay_link' };
      await mgrProposeSendPayLink(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_debt_reminders') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'debt_reminders' };
      await mgrProposeReminders(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_add_task') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'add_task' };
      await mgrProposeTask(r.data.proposal);
    } else if (r.data.proposal.name === 'propose_pay_proformas') {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'pay_proformas' };
      await mgrProposePayProformas(r.data.proposal);
    } else if (['propose_issue_document', 'propose_pay_existing', 'propose_new_deal'].includes(r.data.proposal.name)) {
      _mgrState.pending = { tool_use_id: r.data.proposal.tool_use_id, kind: 'invoice' };
      await mgrOpenProposal(r.data.proposal);
    } else {
      // השרת מציע כלי שהבאנדל בטאב הזה עוד לא מכיר — גרסה ישנה בדפדפן
      icSayErr('יש עדכון חדש למערכת שהטאב הזה עוד לא טעון איתו — <b>רענן את הדף (Ctrl+F5)</b> ובקש שוב.');
      _mgrState.pending = null;
      _mgrState.messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: r.data.proposal.tool_use_id, content: 'הדפדפן של המנהל מריץ גרסה ישנה שלא מכירה את הכלי ' + r.data.proposal.name + '. ביקשתי ממנו לרענן את הדף ולבקש שוב — אל תנסה שוב בשיחה הזו עד שיאשר שרענן.' }]
      });
      mgrSaveChat();
    }
  }
  mgrSaveChat();
  document.getElementById('icInput')?.focus();
}

/* ---------- הצגת גזירים (כלי דפדפן, קריאה בלבד) ----------
   נשען על העוזרים של דוח היסטוריית לקוח (reports.js, נטען לפנינו
   בבאנדל): custPubsFetch לשליפה ו-reportCustClipsZip להורדת ה-ZIP —
   אותו מנגנון כמו בבוט הזנת הנתונים. אחרי ההצגה נשלח לסוכן tool_result
   עם סיכום, כדי שיוכל להגיב ולהמשיך. */
let _mgrClipsSeq = 0;
const _mgrClips = {};
async function mgrShowClips(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const name = String(inp.customer_name || '');
  let summary;
  try {
    if (!cid) throw new Error('חסר מזהה לקוח');
    if (typeof custPubsFetch !== 'function') throw new Error('מודול הדוחות לא נטען — רענן את הדף');
    const wait = icSay('שולף את הגזירים של <b>' + esc(name) + '</b>... ⏳');
    const pubs = await custPubsFetch(cid, Number(inp.issue_from) || null, Number(inp.issue_to) || null);
    wait && wait.remove();
    const { ads, clipOf, proofOf, issNum } = pubs;
    if (!ads.length) {
      icSay('לא נמצאו מודעות ל<b>' + esc(name) + '</b>' + ((inp.issue_from || inp.issue_to) ? ' בטווח המבוקש' : '') + '.');
      summary = 'לא נמצאו מודעות ללקוח בטווח המבוקש.';
    } else {
      const qid = ++_mgrClipsSeq;
      _mgrClips[qid] = { clips: pubs.clips, name: name || ('לקוח_' + cid) };
      const published = ads.filter(a => a.status === 'published').length;
      const SHOW = 40;
      const rows = ads.slice(0, SHOW).map(a => `<tr>
        <td>${issNum[a.issue_id] != null ? 'גיליון ' + issNum[a.issue_id] : heDate(a.created_at)}</td>
        <td>${esc(a.title)}</td><td>${pill('ad', a.status)}</td>
        <td>${(proofOf && proofOf[a.id]) ? `<button class="btn btn-sm btn-ghost" onclick="adProofOpen(${a.issue_id}, ${a.customer_id})" title="העמוד מהגיליון">🗞️</button>`
          : clipOf[a.id] ? `<button class="btn btn-sm btn-ghost" onclick="adFileOpen('${escJs(clipOf[a.id].storage_path)}')" title="קובץ המודעה">📎</button>` : '—'}</td>
      </tr>`).join('');
      icSay('ל<b>' + esc(name) + '</b>: <b>' + ads.length + '</b> מודעות, מהן <b>' + published + '</b> פורסמו · <b>' + pubs.clips.length + '</b> גזירים זמינים.' +
        '<div class="table-wrap" style="margin-top:8px;max-height:280px;overflow:auto"><table class="data"><thead><tr><th>גיליון</th><th>מודעה</th><th>סטטוס</th><th>גזיר</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        (ads.length > SHOW ? '<div class="muted" style="font-size:.78rem">מוצגות ' + SHOW + ' מתוך ' + ads.length + ' — הרשימה המלאה בדוח היסטוריית לקוח.</div>' : '') +
        '<div class="ic-choices" style="margin-top:8px">' +
        (pubs.clips.length ? `<button class="btn btn-sm" onclick="mgrClipsZip(${qid}, this)">⬇ הורדת הגזירים (${pubs.clips.length}) — ZIP</button>` : '') +
        '<button class="btn btn-sm btn-ghost" onclick="openPage(\'reports\')">📊 לדוח המלא</button></div>');
      summary = 'הוצגו למנהל ' + ads.length + ' מודעות ו-' + pubs.clips.length + ' גזירים' +
        (pubs.clips.length ? ', כולל כפתור הורדת ZIP.' : '. אין גזירים זמינים להורדה.');
    }
  } catch (e) {
    const msg = String(e && e.message || e);
    icSayErr('שליפת הגזירים נכשלה: ' + esc(msg));
    summary = 'שגיאה בשליפת הגזירים: ' + msg.slice(0, 200);
  }
  _mgrState.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: p.tool_use_id, content: summary }] });
  await mgrCallAgent();
}
function mgrClipsZip(qid, btn) {
  const d = _mgrClips[qid];
  if (!d || typeof reportCustClipsZip !== 'function') { toast('הגזירים לא זמינים — בקש שוב', true); return; }
  reportCustClipsZip(btn, d.clips, d.name);
}

/* ---------- שליחת גזירים במייל (כרטיס אישור) ----------
   אותו מנגנון של "שלח גזיר" בחיוב הגיליון: Edge Function ‏send-clip
   חותכת את עמודי המודעות מ-PDF הגיליון ושולחת לכתובת שבכרטיס הלקוח,
   גיליון אחד בכל קריאה. שום מייל לא נשלח בלי [שלח במייל] בכרטיס. */
let _mgrSend = null; // הצעת השליחה הממתינה לאישור
async function mgrProposeSendClips(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const name = String(inp.customer_name || '');
  const nums = [...new Set((inp.issue_numbers || []).map(Number).filter(n => n > 0))].sort((a, b) => a - b).slice(0, 12);
  const fail = async (why) => {
    icSayErr(esc(why));
    _mgrState.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: p.tool_use_id, content: 'הכרטיס לא נפתח: ' + why }] });
    _mgrState.pending = null;
    await mgrCallAgent();
  };
  if (!cid || !nums.length) { await fail('חסר לקוח או מספרי גיליונות לשליחה.'); return; }
  let email = '';
  try {
    const { data } = await db.from('customers').select('email').eq('id', cid).single();
    email = String(data && data.email || '').trim();
  } catch (e) { }
  if (!email) { await fail('ללקוח ' + name + ' אין כתובת מייל בכרטיס — יש להשלים אותה בכרטיס הלקוח לפני שליחה.'); return; }
  // מיפוי מספרי גיליון לרשומות קיימות
  const byNum = {};
  (cache.issues || []).forEach(i => { byNum[Number(i.issue_number)] = i; });
  const issues = nums.filter(n => byNum[n]).map(n => ({ num: n, id: byNum[n].id }));
  const missing = nums.filter(n => !byNum[n]);
  if (!issues.length) { await fail('הגיליונות ' + nums.join(', ') + ' לא נמצאו במערכת.'); return; }
  _mgrSend = { toolUseId: p.tool_use_id, customerId: cid, name, email, issues };
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrSendCard';
  card.innerHTML = `
    <div class="hd">📧 שליחת גזירים במייל — לאישור לפני שליחה</div>
    ${missing.length ? `<div class="ic-warn">⚠ גיליונות ${missing.join(', ')} לא קיימים במערכת — ידולגו.</div>` : ''}
    <div class="grid2">
      <div class="field"><label>לקוח</label><input type="text" value="${esc(name)}" disabled></div>
      <div class="field"><label>אל (מכרטיס הלקוח)</label><input type="text" value="${esc(email)}" disabled dir="ltr"></div>
    </div>
    <div class="field"><label>גזירים מגיליונות</label>
      <input type="text" value="${issues.map(i => i.num).join(', ')} (${issues.length})" disabled dir="ltr"></div>
    <div class="muted" style="font-size:.78rem">כל גיליון נשלח כמייל נפרד עם עמודי המודעות של הלקוח מצורפים כ-PDF.</div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrSendBtn" onclick="mgrSendClipsApprove()">✅ שלח במייל</button>
      <button class="btn btn-ghost" onclick="mgrSendClipsCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrSendClipsApprove() {
  const s = _mgrSend;
  if (!s) return;
  const btn = document.getElementById('mgrSendBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  mgrSetBusy(true);
  const sent = [], failed = [];
  for (const iss of s.issues) {
    try {
      const { data, error } = await db.functions.invoke('send-clip', { body: { customer_id: s.customerId, issue_id: iss.id } });
      if (!error && data && data.ok) { sent.push(iss.num); continue; }
      let msg = '';
      try { if (error && error.context && typeof error.context.json === 'function') { const j = await error.context.json(); msg = j.detail || j.error || ''; } } catch (e) { }
      if (!msg && data) msg = data.detail || data.error || '';
      failed.push({ num: iss.num, msg: msg || 'שגיאה' });
    } catch (e) { failed.push({ num: iss.num, msg: String(e && e.message || e) }); }
  }
  mgrSetBusy(false);
  document.getElementById('mgrSendCard')?.remove();
  if (sent.length) icSayOk('✅ נשלחו הגזירים במייל ל<b>' + esc(s.name) + '</b> (' + esc(s.email) + ') — גיליונות <b>' + sent.join(', ') + '</b>.');
  if (failed.length) icSayErr('חלק מהשליחות נכשלו: ' + failed.map(f => 'גיליון ' + f.num + ' (' + esc(f.msg) + ')').join(' · '));
  const outcome = 'המשתמש אישר. ' +
    (sent.length ? 'נשלחו גזירים לגיליונות ' + sent.join(', ') + ' לכתובת ' + s.email + '. ' : '') +
    (failed.length ? 'נכשלו: ' + failed.map(f => 'גיליון ' + f.num + ' — ' + f.msg).join('; ') : '');
  const id = s.toolUseId;
  _mgrSend = null;
  // אם המנהל המשיך בשיחה בינתיים, ההצעה כבר נסגרה מול הסוכן — לא שולחים tool_result כפול
  const stillPending = _mgrState.pending && _mgrState.pending.tool_use_id === id;
  if (stillPending) {
    _mgrState.pending = null;
    _mgrState.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: outcome.trim() }] });
    await mgrCallAgent();
  } else {
    mgrSaveChat();
  }
}
async function mgrSendClipsCancel() {
  const s = _mgrSend;
  if (!s) return;
  document.getElementById('mgrSendCard')?.remove();
  icSay('השליחה בוטלה — לא נשלח מייל.');
  const id = s.toolUseId;
  _mgrSend = null;
  const stillPending = _mgrState.pending && _mgrState.pending.tool_use_id === id;
  if (stillPending) {
    _mgrState.pending = null;
    _mgrState.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'המשתמש ביטל — לא נשלח מייל.' }] });
    await mgrCallAgent();
  }
}

/* ---------- סגירת הצעה מול הסוכן (משותף לכרטיסים החדשים) ---------- */
async function mgrResolveProposal(toolUseId, outcome) {
  const stillPending = _mgrState && _mgrState.pending && _mgrState.pending.tool_use_id === toolUseId;
  if (!stillPending) { mgrSaveChat(); return; }
  _mgrState.pending = null;
  _mgrState.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: outcome }] });
  await mgrCallAgent();
}

/* ---------- קישור תשלום באשראי (כרטיס אישור ושליחה) ----------
   הקישור מגיע מנקודת הקצה pay-link של המופע (Netlify, באותו אתר):
   קישור קבוע פר לקוח שבלחיצה נפתח דף סליקה על היתרה הפתוחה באותו
   רגע; אחרי תשלום הקבלה והרישום בכרטסת אוטומטיים (ה-webhook של
   המופע). מופע בלי הפונקציה (404) — הכרטיס מסביר שאין סליקה מחוברת. */
let _mgrPayLink = null;
/* הנפקת קישור מנקודת הקצה של המופע. amount=0 → הקישור הקבוע (כל היתרה).
   extra: { note, ad_id } — הקשר לקישור סכום (מודפס על המסמך / משייך למודעה);
   max_payments — כמה תשלומים הלקוח יוכל לבחור בדף הסליקה (0 = ברירת המחדל של המופע). */
async function mgrPayLinkMint(cid, amount, extra) {
  const { data: sess } = await db.auth.getSession();
  const tok = sess && sess.session && sess.session.access_token;
  const res = await fetch('/.netlify/functions/pay-link', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + (tok || '') },
    body: JSON.stringify(Object.assign({ customer_id: cid }, amount > 0 ? { amount } : {},
      amount > 0 && extra && extra.note ? { note: extra.note } : {},
      amount > 0 && extra && Number(extra.ad_id) > 0 ? { ad_id: Number(extra.ad_id) } : {},
      extra && Number(extra.max_payments) > 0 ? { max_payments: Number(extra.max_payments) } : {}))
  });
  if (res.status === 404) return { err: 'במופע הזה אין חיבור סליקה באשראי — אין דרך ליצור קישור תשלום.' };
  const d = await res.json().catch(() => null);
  if (!d || !d.ok) return { err: 'יצירת הקישור נכשלה: ' + ((d && (d.detail || d.error)) || ('HTTP ' + res.status)) };
  return { link: d };
}
async function mgrProposeSendPayLink(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const reqAmount = Number(inp.amount) > 0 ? Math.round(Number(inp.amount) * 100) / 100 : 0;
  const reqMax = Math.min(12, Math.max(0, parseInt(inp.max_payments, 10) || 0));
  const reqExtra = { note: String(inp.note || '').trim().slice(0, 120), ad_id: Number(inp.ad_id) > 0 ? Number(inp.ad_id) : 0, max_payments: reqMax };
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!cid) { await fail('חסר מזהה לקוח.'); return; }
  mgrSetBusy(true);
  const wait = icSay('מכין קישור תשלום... ⏳');
  let link = null, cust = null, err = '';
  try {
    const { data: custs } = await db.from('customers').select('id,name,email,phone,whatsapp').eq('id', cid).limit(1);
    cust = custs && custs[0];
    const r = await mgrPayLinkMint(cid, reqAmount, reqExtra);
    if (r.err) err = r.err; else link = r.link;
  } catch (e) { err = 'יצירת הקישור נכשלה: ' + String(e && e.message || e).slice(0, 120); }
  wait && wait.remove();
  mgrSetBusy(false);
  if (!cust) { await fail('הלקוח לא נמצא.'); return; }
  if (err || !link) { await fail(err || 'יצירת הקישור נכשלה.'); return; }
  const hasEmail = !!String(cust.email || '').trim();
  const hasPhone = !!String(cust.whatsapp || cust.phone || '').trim();
  if (!hasEmail && !hasPhone) {
    icSay('נוצר קישור תשלום ל<b>' + esc(cust.name || '') + '</b>, אבל אין בכרטיס מייל או טלפון לשליחה. אפשר להעתיק ידנית:<br><input type="text" dir="ltr" value="' + esc(link.url) + '" readonly onclick="this.select()" style="width:100%">');
    await mgrResolveProposal(p.tool_use_id, 'הקישור נוצר אבל אין מייל/טלפון בכרטיס הלקוח — הוא הוצג למנהל להעתקה ידנית: ' + link.url);
    return;
  }
  let channel = inp.channel === 'whatsapp' ? 'whatsapp' : 'email';
  if (channel === 'email' && !hasEmail) channel = 'whatsapp';
  if (channel === 'whatsapp' && !hasPhone) channel = 'email';
  const fixed = Number(link.fixed_amount) > 0 ? Number(link.fixed_amount) : 0;
  const noteTxt = String(link.note || reqExtra.note || '').trim();
  const msg = 'שלום ' + (cust.name || '') + ',\n' +
    'לנוחיותך קישור לתשלום ' + (fixed ? 'של ' + money(fixed) + (noteTxt ? ' (' + noteTxt + ')' : '') : 'היתרה') + ' באשראי:\n' + link.url + '\n' +
    (fixed ? 'הקבלה נשלחת אוטומטית לאחר התשלום.\n' : 'הדף נפתח על היתרה הפתוחה נכון לרגע התשלום, והקבלה נשלחת אוטומטית.\n') +
    'תודה רבה, @@PAPER_NAME@@ · @@PAPER_PHONE@@';
  _mgrPayLink = { toolUseId: p.tool_use_id, cid, name: cust.name || inp.customer_name || '', cust, url: link.url, balance: Number(link.balance) || 0, fixed, note: noteTxt, adId: Number(link.ad_id) || reqExtra.ad_id || 0, maxPay: Number(link.max_payments) || 0 };
  // מופע שלא מכיר max_payments מחזיר קישור בלעדיו — הבחירה תישאר "ברירת מחדל" ולא תוצג כאילו נקלטה
  const payOpts = '<option value="0">ברירת המחדל של המערכת</option>' +
    Array.from({ length: 12 }, (_, i) => i + 1).map(n => `<option value="${n}" ${_mgrPayLink.maxPay === n ? 'selected' : ''}>${n === 1 ? 'תשלום אחד (בלי תשלומים)' : 'עד ' + n + ' תשלומים'}</option>`).join('');
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrPayLinkCard';
  card.innerHTML = `
    <div class="hd">💳 שליחת קישור תשלום באשראי — לאישור</div>
    <div class="ic-warn">${fixed
      ? 'דף התשלום ייפתח על הסכום שנקבע — גם אם אין יתרה פתוחה (עכשיו: <b>' + money(_mgrPayLink.balance) + '</b>). אחרי תשלום: חובות פתוחים נסגרים קודם, ועל השאר מופקת חשבונית מס-קבלה אוטומטית' + (_mgrPayLink.adId ? ', והמודעה מסומנת שולם' : '') + '.'
      : 'דף התשלום נפתח על כל היתרה הפתוחה בזמן הלחיצה (עכשיו: <b>' + money(_mgrPayLink.balance) + '</b>). אחרי תשלום — קבלה ורישום בכרטסת אוטומטיים.'}</div>
    <div class="grid2">
      <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrPayLink.name)}" disabled></div>
      <div class="field"><label>סכום בש"ח כולל מע"מ (ריק = כל היתרה)</label><input type="number" id="mgrPayLinkAmt" step="any" min="0" value="${fixed || ''}"></div>
    </div>
    ${fixed ? `<div class="field"><label>על מה התשלום (יודפס על המסמך)</label><input type="text" id="mgrPayLinkNote" value="${esc(noteTxt)}"></div>` : ''}
    <div class="field"><label>מקסימום תשלומים שהלקוח יוכל לבחור</label><select id="mgrPayLinkMax">${payOpts}</select></div>
    <div class="grid2">
      <div class="field"><label>ערוץ</label><select id="mgrPayLinkCh">
        <option value="email" ${channel === 'email' ? 'selected' : ''} ${hasEmail ? '' : 'disabled'}>מייל${hasEmail ? ' (' + esc(cust.email) + ')' : ' — אין בכרטיס'}</option>
        <option value="whatsapp" ${channel === 'whatsapp' ? 'selected' : ''} ${hasPhone ? '' : 'disabled'}>וואטסאפ${hasPhone ? '' : ' — אין טלפון בכרטיס'}</option>
      </select></div>
      <div class="field"><label>הקישור</label><input type="text" dir="ltr" value="${esc(link.url)}" readonly onclick="this.select()"></div>
    </div>
    <div class="field"><label>נוסח ההודעה</label><textarea id="mgrPayLinkMsg" rows="5">${esc(msg)}</textarea></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrPayLinkBtn" onclick="mgrPayLinkApprove()">💳 שלח את הקישור</button>
      <button class="btn btn-ghost" onclick="mgrPayLinkCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrPayLinkApprove() {
  const s = _mgrPayLink;
  if (!s) return;
  const ch = (document.getElementById('mgrPayLinkCh') || {}).value || 'email';
  let msg = String((document.getElementById('mgrPayLinkMsg') || {}).value || '').trim();
  if (!msg.includes(s.url)) { toast('נוסח ההודעה חייב לכלול את הקישור', true); return; }
  const btn = document.getElementById('mgrPayLinkBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  // הסכום או ההקשר שונו בכרטיס → מנפיקים קישור חדש ומחליפים בהודעה
  const amtRaw = (document.getElementById('mgrPayLinkAmt') || {}).value;
  const amt = amtRaw === '' || amtRaw == null || !isFinite(Number(amtRaw)) || Number(amtRaw) <= 0 ? 0 : Math.round(Number(amtRaw) * 100) / 100;
  const noteNow = String(((document.getElementById('mgrPayLinkNote') || {}).value ?? s.note) || '').trim().slice(0, 120);
  const maxNow = Number((document.getElementById('mgrPayLinkMax') || {}).value) || 0;
  if (amt !== (s.fixed || 0) || (amt > 0 && noteNow !== (s.note || '')) || maxNow !== (s.maxPay || 0)) {
    mgrSetBusy(true);
    const r = await mgrPayLinkMint(s.cid, amt, { note: noteNow, ad_id: s.adId, max_payments: maxNow }).catch(e => ({ err: String(e && e.message || e).slice(0, 120) }));
    mgrSetBusy(false);
    if (r.err || !r.link) {
      if (btn) { btn.disabled = false; btn.textContent = '💳 שלח את הקישור'; }
      toast('עדכון הקישור נכשל: ' + (r.err || ''), true);
      return;
    }
    msg = msg.split(s.url).join(r.link.url);
    s.url = r.link.url;
    s.fixed = amt;
    s.note = amt > 0 ? noteNow : '';
    s.maxPay = maxNow;
    s.balance = Number(r.link.balance) || s.balance;
    const urlBox = document.querySelector('#mgrPayLinkCard input[dir="ltr"]');
    if (urlBox) urlBox.value = s.url;
  }
  let outcome = '';
  try {
    if (ch === 'email') {
      const { data, error } = await db.functions.invoke('send-email', {
        body: { to: s.cust.email, subject: 'קישור לתשלום — @@PAPER_NAME@@', body: msg, customer_id: s.cid }
      });
      if (error || !data || !data.ok) {
        let m = '';
        try { if (error && error.context && typeof error.context.json === 'function') { const j = await error.context.json(); m = j.detail || j.error || ''; } } catch (e) { }
        throw new Error(m || (data && (data.detail || data.error)) || 'שליחת המייל נכשלה');
      }
      outcome = 'נשלח קישור התשלום במייל ל-' + (s.cust.email || '');
    } else {
      const raw = String(s.cust.whatsapp || s.cust.phone || '').replace(/\D/g, '');
      const intl = raw.startsWith('0') ? '972' + raw.slice(1) : raw;
      window.open('https://wa.me/' + intl + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
      outcome = 'נפתח וואטסאפ עם ההודעה והקישור — השליחה הסופית בלחיצת המנהל';
    }
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '💳 שלח את הקישור'; }
    toast('נכשל: ' + String(e && e.message || e), true);
    return;
  }
  document.getElementById('mgrPayLinkCard')?.remove();
  const amtTxt = (s.fixed ? 'על סכום ' + money(s.fixed) : 'על כל היתרה') + (s.note ? ' — ' + s.note : '');
  try { await addInteraction('customer', s.cid, '💳 נשלח קישור תשלום באשראי ' + amtTxt + ' (' + (ch === 'email' ? 'מייל' : 'וואטסאפ') + ') — יתרה ' + money(s.balance)); } catch (e) { }
  icSayOk('✅ קישור התשלום של <b>' + esc(s.name) + '</b> ' + (ch === 'email' ? 'נשלח במייל' : 'נפתח בוואטסאפ') + ' — ' + amtTxt + ' (יתרה כרגע: <b>' + money(s.balance) + '</b>). אחרי התשלום הקבלה והרישום בכרטסת אוטומטיים.');
  const id = s.toolUseId;
  _mgrPayLink = null;
  await mgrResolveProposal(id, 'אושר. ' + outcome + '. הקישור ' + amtTxt + '; היתרה הפתוחה בזמן השליחה: ' + money(s.balance) + '. אחרי תשלום הקבלה והרישום בכרטסת אוטומטיים — אל תציע רישום ידני.');
}
async function mgrPayLinkCancel() {
  const s = _mgrPayLink;
  if (!s) return;
  document.getElementById('mgrPayLinkCard')?.remove();
  icSay('בוטל — לא נשלח קישור.');
  const id = s.toolUseId;
  _mgrPayLink = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — לא נשלח קישור תשלום.');
}

/* ---------- תזכורות חוב (כרטיס אישור ושליחה) ----------
   וואטסאפ: אותו מנגנון של מסך הגבייה — debtReminderSend פותח wa.me
   לשליחה ידנית ורושם לוג. מייל: send-email מהמערכת + לוג ב-debt_reminders.
   שום תזכורת לא יוצאת בלי לחיצה בכרטיס. */
let _mgrRem = null;
async function mgrProposeReminders(p) {
  const inp = p.input || {};
  const channel = inp.channel === 'email' ? 'email' : 'whatsapp';
  const list = (inp.customers || []).filter(c => Number(c.customer_id) > 0).slice(0, 30);
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!list.length) { await fail('לא הועברו לקוחות לתזכורת.'); return; }
  if (channel === 'whatsapp' && typeof waRemindersOn === 'function' && !waRemindersOn()) {
    await fail('תזכורות הוואטסאפ כבויות במופע הזה — מדליקים במסך הגדרות, או שולחים במייל.');
    return;
  }
  mgrSetBusy(true);
  const wait = icSay('מחשב יתרות עדכניות ל-' + list.length + ' לקוחות... ⏳');
  const info = {};
  try {
    const { data: custs } = await db.from('customers').select('id,name,email,phone,whatsapp')
      .in('id', list.map(c => Number(c.customer_id)));
    (custs || []).forEach(c => info[c.id] = c);
  } catch (e) { }
  const rows = [];
  for (const c of list) {
    const cid = Number(c.customer_id);
    const cust = info[cid] || {};
    let bal = { total: 0, count: 0, oldestDue: null };
    try { bal = await customerOpenBalance(cid); } catch (e) { }
    let skip = '';
    if (!(bal.total > 0)) skip = 'אין חוב פתוח';
    else if (channel === 'email' && !String(cust.email || '').trim()) skip = 'אין מייל בכרטיס';
    else if (channel === 'whatsapp' && !String(cust.whatsapp || cust.phone || '').trim()) skip = 'אין טלפון בכרטיס';
    rows.push({
      cid, name: cust.name || c.customer_name || '', total: bal.total, count: bal.count,
      oldestDue: bal.oldestDue, email: String(cust.email || '').trim(), skip, sent: false
    });
  }
  wait && wait.remove();
  mgrSetBusy(false);
  _mgrRem = { toolUseId: p.tool_use_id, channel, rows };
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrRemCard';
  card.innerHTML = `
    <div class="hd">${channel === 'email' ? '📧' : '💬'} תזכורות חוב ב${channel === 'email' ? 'מייל' : 'וואטסאפ'} — לאישור לפני שליחה</div>
    ${channel === 'whatsapp' ? '<div class="ic-warn">וואטסאפ נפתח עם הודעה מוכנה לכל לקוח — הלחיצה על "שלח" בוואטסאפ היא שלך (בלי API, בלי סיכון חסימה).</div>' : ''}
    <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="data"><thead>
      <tr><th>לקוח</th><th>יתרה</th><th></th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr>
        <td>${esc(r.name)}</td>
        <td>${r.skip ? '<span class="muted">' + esc(r.skip) + '</span>' : money(r.total)}</td>
        <td id="mgrRemBtn${i}">${r.skip ? '—' : `<button class="btn btn-sm" onclick="mgrRemSend(${i}, this)">${channel === 'email' ? '✉ שלח' : '💬 שלח'}</button>`}</td>
      </tr>`).join('')}</tbody></table></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px;flex-wrap:wrap">
      ${channel === 'email' && rows.some(r => !r.skip) ? '<button class="btn" id="mgrRemAllBtn" onclick="mgrRemSendAll(this)">✉ שלח לכל הרשימה</button>' : ''}
      <button class="btn btn-ghost" onclick="mgrRemFinish()">סיים ועדכן את הסוכן</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function _mgrRemEmailSend(r) {
  const ageTxt = r.oldestDue ? ' (הוותיק שבהם מ-' + heDate(r.oldestDue) + ')' : '';
  const body = 'שלום ' + (r.name || '') + ',\n\n' +
    'תזכורת ידידותית: קיימת יתרת חוב פתוחה של ' + money(r.total) + ' על ' + r.count + ' חיובים' + ageTxt + '.\n' +
    'נשמח להסדרה בהקדם. לפירוט מלא או לתיאום תשלום: @@PAPER_PHONE@@.\n\nתודה רבה,\n@@PAPER_NAME@@';
  const { data, error } = await db.functions.invoke('send-email', {
    body: { to: r.email, subject: 'תזכורת יתרה פתוחה — @@PAPER_NAME@@', body, customer_id: r.cid }
  });
  if (error || !data || !data.ok) {
    let msg = '';
    try { if (error && error.context && typeof error.context.json === 'function') { const j = await error.context.json(); msg = j.detail || j.error || ''; } } catch (e) { }
    if (!msg && data) msg = data.detail || data.error || '';
    throw new Error(msg || 'שליחת המייל נכשלה');
  }
  try {
    await db.from('debt_reminders').insert({
      customer_id: r.cid, amount: Math.round(r.total * 100) / 100,
      channel: 'email', message: body, status: 'sent', created_by: profile.id
    });
  } catch (e) { }
  try { await addInteraction('customer', r.cid, '📧 נשלחה תזכורת חוב במייל (' + money(r.total) + ')'); } catch (e) { }
}
async function mgrRemSend(i, btn) {
  const s = _mgrRem;
  const r = s && s.rows[i];
  if (!r || r.skip || r.sent) return;
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    if (s.channel === 'email') await _mgrRemEmailSend(r);
    else await debtReminderSend(r.cid); // פותח wa.me + לוג — כמו במסך הגבייה
    r.sent = true;
    const cell = document.getElementById('mgrRemBtn' + i);
    if (cell) cell.innerHTML = s.channel === 'email' ? '✅ נשלח' : '✅ נפתח';
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = s.channel === 'email' ? '✉ שלח' : '💬 שלח'; }
    toast('נכשל: ' + String(e && e.message || e), true);
    r.err = String(e && e.message || e).slice(0, 120);
  }
}
async function mgrRemSendAll(btn) {
  const s = _mgrRem;
  if (!s || s.channel !== 'email') return;
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  for (let i = 0; i < s.rows.length; i++) {
    if (!s.rows[i].skip && !s.rows[i].sent) await mgrRemSend(i, document.querySelector('#mgrRemBtn' + i + ' button'));
  }
  if (btn) { btn.textContent = '✉ שלח לכל הרשימה'; btn.disabled = false; }
}
async function mgrRemFinish() {
  const s = _mgrRem;
  if (!s) return;
  document.getElementById('mgrRemCard')?.remove();
  const sent = s.rows.filter(r => r.sent), skipped = s.rows.filter(r => r.skip), failed = s.rows.filter(r => r.err && !r.sent);
  if (sent.length) icSayOk('✅ נשלחו תזכורות ' + (s.channel === 'email' ? 'במייל' : 'בוואטסאפ') + ' ל-<b>' + sent.length + '</b> לקוחות: ' + sent.map(r => esc(r.name)).join(', '));
  else icSay('לא נשלחו תזכורות.');
  const outcome = (sent.length ? 'נשלחו תזכורות ' + (s.channel === 'email' ? 'במייל' : 'בוואטסאפ (נפתחו לשליחה ידנית)') + ' ל: ' + sent.map(r => r.name + ' (' + money(r.total) + ')').join(', ') + '. ' : 'לא נשלחו תזכורות. ') +
    (skipped.length ? 'דולגו: ' + skipped.map(r => r.name + ' — ' + r.skip).join(', ') + '. ' : '') +
    (failed.length ? 'נכשלו: ' + failed.map(r => r.name + ' — ' + r.err).join(', ') : '');
  const id = s.toolUseId;
  _mgrRem = null;
  await mgrResolveProposal(id, outcome.trim());
}

/* ---------- פתיחת כרטיס לקוח חדש (כרטיס אישור) ---------- */
let _mgrNewCust = null;
async function mgrProposeAddCustomer(p) {
  const inp = p.input || {};
  const name = String(inp.name || '').trim();
  if (!name) {
    icSayErr('חסר שם לקוח.');
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: חסר שם לקוח.');
    return;
  }
  _mgrNewCust = { toolUseId: p.tool_use_id };
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrCustCard';
  card.innerHTML = `
    <div class="hd">➕ כרטיס לקוח חדש — לאישור</div>
    <div class="grid2">
      <div class="field"><label>שם *</label><input id="mgrCustName" type="text" value="${esc(name)}"></div>
      <div class="field"><label>טלפון</label><input id="mgrCustPhone" type="text" dir="ltr" value="${esc(String(inp.phone || ''))}"></div>
      <div class="field"><label>מייל</label><input id="mgrCustEmail" type="text" dir="ltr" value="${esc(String(inp.email || ''))}"></div>
      <div class="field"><label>ח.פ / עוסק</label><input id="mgrCustBiz" type="text" dir="ltr" value="${esc(String(inp.business_id || ''))}"></div>
    </div>
    <div class="muted" style="font-size:.78rem">את שאר הפרטים (סוכן, תגיות, אנשי קשר) אפשר להשלים בכרטיס הלקוח המלא.</div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrCustBtn" onclick="mgrAddCustomerApprove()">✅ פתח כרטיס</button>
      <button class="btn btn-ghost" onclick="mgrAddCustomerCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrAddCustomerApprove() {
  const s = _mgrNewCust;
  if (!s) return;
  const name = ((document.getElementById('mgrCustName') || {}).value || '').trim();
  if (!name) { toast('חסר שם לקוח', true); return; }
  const rec = { name };
  const phone = ((document.getElementById('mgrCustPhone') || {}).value || '').trim();
  const email = ((document.getElementById('mgrCustEmail') || {}).value || '').trim();
  const biz = ((document.getElementById('mgrCustBiz') || {}).value || '').trim();
  if (phone) rec.phone = phone;
  if (email) rec.email = email;
  if (biz) rec.business_id = biz;
  const btn = document.getElementById('mgrCustBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'פותח...'; }
  const { data, error } = await custInsert(rec);
  if (error || !data) {
    if (btn) { btn.disabled = false; btn.textContent = '✅ פתח כרטיס'; }
    toast('שגיאה בפתיחת הכרטיס: ' + (error && error.message || ''), true);
    return;
  }
  try { cache.customers && cache.customers.push({ id: data.id, name: data.name, phone: rec.phone || null }); } catch (e) { }
  try { await addInteraction('customer', data.id, '➕ כרטיס הלקוח נפתח מסוכן המקומון'); } catch (e) { }
  document.getElementById('mgrCustCard')?.remove();
  icSayOk('✅ נפתח כרטיס לקוח חדש: <b>' + esc(data.name) + '</b>' + (phone ? ' · ' + esc(phone) : ''));
  const id = s.toolUseId;
  _mgrNewCust = null;
  await mgrResolveProposal(id, 'נפתח כרטיס לקוח חדש: "' + data.name + '" (customer_id=' + data.id + ').' +
    (email ? ' מייל: ' + email + '.' : '') + ' אפשר להמשיך איתו.');
}
async function mgrAddCustomerCancel() {
  const s = _mgrNewCust;
  if (!s) return;
  document.getElementById('mgrCustCard')?.remove();
  icSay('בוטל — לא נפתח כרטיס.');
  const id = s.toolUseId;
  _mgrNewCust = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — לא נפתח כרטיס לקוח.');
}

/* ---------- שליחת מסמך חשבונאי במייל (כרטיס אישור) ----------
   ה-PDF מצורף למייל: send-email מוריד אותו בעצמו לפי מזהה המסמך
   (attach_document_id) — הדפדפן לא נוגע בקובץ. שום מייל בלי אישור. */
const MGR_DOC_HE = { tax_invoice: 'חשבונית מס', invoice_receipt: 'חשבונית מס קבלה', receipt: 'קבלה', proforma: 'חשבון עסקה', credit: 'חשבונית זיכוי' };
let _mgrSendDoc = null;
async function mgrProposeSendDocument(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const num = String(inp.doc_number || '').trim();
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!cid || !num) { await fail('חסר לקוח או מספר מסמך.'); return; }
  mgrSetBusy(true);
  // select('*') בכוונה — עמודות אופציונליות אולי לא קיימות בכל מופע
  const { data: docs } = await db.from('documents').select('*').eq('customer_id', cid).eq('doc_number', num).limit(2);
  const { data: cust } = await db.from('customers').select('id,name,email').eq('id', cid).single();
  mgrSetBusy(false);
  const doc = (docs || [])[0];
  const PAYABLE_KINDS = new Set(['proforma', 'tax_invoice']);
  let _payLinkUrl = '';
  if (doc && PAYABLE_KINDS.has(doc.doc_kind)) {
    try {
      const pr = await mgrPayLinkMint(cid, 0, {});
      if (pr && pr.link && pr.link.url) _payLinkUrl = pr.link.url;
    } catch (_e) {}
  }
  if (!doc) { await fail('מסמך ' + num + ' לא נמצא אצל הלקוח הזה.'); return; }
  if (!doc.pdf_url) { await fail('למסמך ' + num + ' אין קובץ PDF במערכת — אי אפשר לצרף.'); return; }
  const email = String(cust && cust.email || '').trim();
  if (!email) { await fail('ללקוח ' + (cust && cust.name || '') + ' אין כתובת מייל בכרטיס — השלם אותה קודם ("תכניס את המייל... ללקוח...").'); return; }
  const kindHe = MGR_DOC_HE[doc.doc_kind] || 'מסמך';
  const name = (cust && cust.name) || String(inp.customer_name || '');
  const defBody = 'שלום ' + name + ',\n\n' +
    'מצורף ' + kindHe + ' מספר ' + num + (doc.total ? ' על סך ' + money(Number(doc.total)) : '') + '.\n' +
    (String(inp.note || '').trim() ? String(inp.note).trim() + '\n' : '') +
    (_payLinkUrl ? '\nלתשלום מקוון: ' + _payLinkUrl + '\n' : '') +
    '\nתודה רבה,\n@@PAPER_NAME@@';
  _mgrSendDoc = { toolUseId: p.tool_use_id, cid, name, docId: doc.id, num, kindHe };
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrDocCard';
  card.innerHTML = `
    <div class="hd">📧 שליחת ${esc(kindHe)} במייל — לאישור לפני שליחה</div>
    <div class="grid2">
      <div class="field"><label>לקוח</label><input type="text" value="${esc(name)}" disabled></div>
      <div class="field"><label>אל (מכרטיס הלקוח)</label><input id="mgrDocTo" type="text" dir="ltr" value="${esc(email)}"></div>
    </div>
    <div class="field"><label>מסמך מצורף</label>
      <input type="text" value="${esc(kindHe)} ${esc(num)}${doc.total ? ' · ' + money(Number(doc.total)) : ''} (PDF)" disabled></div>
    <div class="field"><label>גוף המייל</label>
      <textarea id="mgrDocBody" rows="5" style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit">${esc(defBody)}</textarea></div>
    ${_payLinkUrl ? '<div style="font-size:.82rem;color:var(--success,#2a7a2a);margin-top:-4px;margin-bottom:4px">💳 קישור תשלום נוסף אוטומטית לגוף המייל — ניתן להסיר מהטקסט</div>' : ''}
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrDocBtn" onclick="mgrSendDocumentApprove()">✅ שלח במייל</button>
      <button class="btn btn-ghost" onclick="mgrSendDocumentCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrSendDocumentApprove() {
  const s = _mgrSendDoc;
  if (!s) return;
  const to = ((document.getElementById('mgrDocTo') || {}).value || '').trim();
  const body = ((document.getElementById('mgrDocBody') || {}).value || '').trim();
  if (!to) { toast('חסרה כתובת מייל', true); return; }
  const btn = document.getElementById('mgrDocBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  mgrSetBusy(true);
  const r = await invChatFn('send-email', {
    to, customer_id: s.cid,
    subject: s.kindHe + ' ' + s.num + ' — @@PAPER_NAME@@',
    body, attach_document_id: s.docId,
  });
  mgrSetBusy(false);
  if (r.errMsg || !r.data || !r.data.ok) {
    if (btn) { btn.disabled = false; btn.textContent = '✅ שלח במייל'; }
    toast('השליחה נכשלה: ' + (r.errMsg || (r.data && (r.data.detail || r.data.error)) || ''), true);
    return;
  }
  try { await addInteraction('customer', s.cid, '📧 נשלח ' + s.kindHe + ' ' + s.num + ' במייל ל-' + to + ' (מהסוכן)'); } catch (e) { }
  document.getElementById('mgrDocCard')?.remove();
  icSayOk('✅ ' + esc(s.kindHe) + ' <b dir="ltr">' + esc(s.num) + '</b> נשלח במייל ל<b>' + esc(s.name) + '</b> (' + esc(to) + ') עם ה-PDF מצורף.');
  const id = s.toolUseId;
  _mgrSendDoc = null;
  await mgrResolveProposal(id, 'המסמך ' + s.kindHe + ' ' + s.num + ' נשלח במייל ל-' + to + ' עם PDF מצורף.');
}
async function mgrSendDocumentCancel() {
  const s = _mgrSendDoc;
  if (!s) return;
  document.getElementById('mgrDocCard')?.remove();
  icSay('השליחה בוטלה — לא נשלח מייל.');
  const id = s.toolUseId;
  _mgrSendDoc = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — המסמך לא נשלח.');
}

/* ---------- ביטול חיובים כפולים/שגויים (כרטיס אישור) ----------
   אותם כללים של custChargeCancel (כפתור ה-✕ בכרטסת): רק חיוב פתוח,
   בלי תשלומים רשומים (אחרת — זיכוי), מסמכי EZcount לא נגעים; רק
   ספר החוב מתוקן, עם הערה וציר זמן. */
/* ---------- מס-קבלה אחת על כמה חשבונות עסקה (כרטיס אישור) ----------
   הסכומים מהמערכת (documents.total, ובהיעדרו — החיוב בכרטסת עם #doc:<מספר>).
   הקישור ב-EZcount: parent עם כל ה-UUID-ים מופרדים בפסיק. אם EZcount דוחה —
   לא מופק כלום, ואפשר לבטל בכרטיס את "קישור ב-EZcount" ולהפיק שוב (אותו
   transaction_id — אין כפילות). בכרטסת התשלום נסגר על החיובים של העסקאות
   האלה בלבד (target_charge_ids), והעסקאות מסומנות סגורות במערכת. */
let _mgrMp = null;
function _mgrMpHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
async function mgrProposePayProformas(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const want = [...new Set((inp.doc_numbers || []).map(x => String(x).replace(/\D/g, '')).filter(Boolean))].slice(0, 40);
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!cid) { await fail('חסר מזהה לקוח.'); return; }
  if (!want.length) { await fail('לא הועברו מספרי חשבונות עסקה.'); return; }
  mgrSetBusy(true);
  const wait = icSay('מאתר ' + want.length + ' חשבונות עסקה... ⏳');
  const res = await invChatFindOpenProformas(cid);
  let charges = [];
  try { charges = (await db.from('charges').select('id,amount,status,notes').eq('customer_id', cid).ilike('notes', '%#doc:%')).data || []; } catch (e) { }
  wait && wait.remove();
  mgrSetBusy(false);
  if (res.err) { await fail('שגיאה בשליפת המסמכים: ' + res.err); return; }
  const rows = want.map(num => {
    const d = (res.rows || []).find(x => String(x.doc_number || '').trim() === num);
    if (!d) return { num, block: 'לא נמצא פתוח (סגור / לא של הלקוח / לא קיים)' };
    const chs = charges.filter(c => typeof _icHasDocTag === 'function' && _icHasDocTag(c.notes, num) && !['paid', 'cancelled'].includes(c.status));
    const amount = Number(d.total) > 0 ? Number(d.total) : chs.reduce((s, c) => s + Number(c.amount || 0), 0);
    if (!(amount > 0)) return { num, block: 'אין סכום במערכת' };
    return { num, docId: d.id, uuid: _icProformaUuid(d), amount: Math.round(amount * 100) / 100, chargeIds: chs.map(c => c.id), on: true };
  });
  const ok = rows.filter(r => !r.block);
  if (!ok.length) { await fail('אף חשבון עסקה לא נמצא פתוח: ' + rows.map(r => r.num + ' — ' + r.block).join(' · ')); return; }
  const pm = ['credit', 'cash', 'transfer', 'check'].includes(inp.payment_method) ? inp.payment_method : '';
  _mgrMp = { toolUseId: p.tool_use_id, cid, name: String(inp.customer_name || ''), rows,
    f: { payment_method: pm }, date: /^\d{4}-\d{2}-\d{2}$/.test(String(inp.doc_date || '')) ? inp.doc_date : today(),
    comment: String(inp.comment || '').trim() };
  mgrMpRender();
}
function mgrMpTotal() { return Math.round(_mgrMp.rows.filter(r => !r.block && r.on).reduce((s, r) => s + r.amount, 0) * 100) / 100; }
function mgrMpRender() {
  const s = _mgrMp; if (!s) return;
  document.getElementById('mgrMpCard')?.remove();
  const f = s.f;
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrMpCard';
  card.innerHTML = `
    <div class="hd">🧾 חשבונית מס-קבלה על כמה חשבונות עסקה — לאישור</div>
    <div class="ic-warn">מסמך אחד, שורה לכל עסקה. הסכומים מהמערכת (כולל מע"מ). בכרטסת התשלום נסגר על העסקאות המסומנות בלבד.</div>
    <div class="field"><label>לקוח</label><input type="text" value="${esc(s.name)}" disabled></div>
    <div class="table-wrap" style="max-height:260px;overflow:auto"><table class="data"><thead>
      <tr><th></th><th>חשבון עסקה</th><th>סכום</th></tr></thead>
      <tbody>${s.rows.map((r, i) => `<tr>
        <td>${r.block ? '⛔' : `<input type="checkbox" ${r.on ? 'checked' : ''} onchange="_mgrMp.rows[${i}].on=this.checked;mgrMpRender()">`}</td>
        <td dir="ltr">${esc(r.num)}</td>
        <td>${r.block ? '<span class="muted">' + esc(r.block) + '</span>' : money(r.amount)}</td>
      </tr>`).join('')}</tbody></table></div>
    <div class="grid2" style="margin-top:8px">
      <div class="field"><label>אמצעי תשלום</label><select onchange="_mgrMp.f.payment_method=this.value;mgrMpRender()">
        <option value="">— בחר —</option>
        ${INV_PAY_METHODS.map(m => `<option value="${m.v}" ${m.v === f.payment_method ? 'selected' : ''}>${m.t}</option>`).join('')}
      </select></div>
      <div class="field"><label>תאריך המסמך</label><input type="date" value="${esc(s.date)}" onchange="_mgrMp.date=this.value"></div>
    </div>
    ${f.payment_method === 'check' ? `<div class="grid2">
      <div class="field"><label>שם הבנק</label><select onchange="_mgrMp.f.check_bank=this.value"><option value="">— בחר בנק —</option>${INV_BANKS.map(b => `<option ${b === f.check_bank ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></div>
      <div class="field"><label>מס' צ׳ק</label><input value="${esc(f.check_num || '')}" oninput="_mgrMp.f.check_num=this.value"></div>
      <div class="field"><label>סניף (אופציונלי)</label><input value="${esc(f.check_branch || '')}" oninput="_mgrMp.f.check_branch=this.value"></div>
      <div class="field"><label>חשבון (אופציונלי)</label><input value="${esc(f.check_account || '')}" oninput="_mgrMp.f.check_account=this.value"></div>
      <div class="field"><label>תאריך פירעון (אופציונלי)</label><input type="date" value="${esc(f.check_due || '')}" onchange="_mgrMp.f.check_due=this.value"></div>
    </div>` : ''}
    <div class="field"><label>הערה בגוף המסמך (אופציונלי)</label><input type="text" value="${esc(s.comment)}" onchange="_mgrMp.comment=this.value"></div>
    <label style="display:flex;gap:6px;align-items:center;font-size:.85rem;margin-top:6px"><input type="checkbox" id="mgrMpLink" ${s.noLink ? '' : 'checked'} onchange="_mgrMp.noLink=!this.checked"> קישור ב-EZcount לכל חשבונות העסקה (סוגר אותם גם שם)</label>
    <div class="ic-sum"><div class="row tot"><span>סה"כ המס-קבלה (${s.rows.filter(r => !r.block && r.on).length} עסקאות)</span><span>${money(mgrMpTotal())}</span></div></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrMpBtn" onclick="mgrPayProformasApprove()">✅ אשר והפק מס-קבלה</button>
      <button class="btn btn-ghost" onclick="mgrPayProformasCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrPayProformasApprove() {
  const s = _mgrMp; if (!s) return;
  const sel = s.rows.filter(r => !r.block && r.on);
  if (!sel.length) { toast('לא נבחרה אף עסקה', true); return; }
  if (!s.f.payment_method) { toast('בחר אמצעי תשלום', true); return; }
  const gross = mgrMpTotal();
  const dstr = /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : today();
  const payment = { method: s.f.payment_method, sum: gross, date: (typeof _ezDate === 'function' ? _ezDate(dstr) : dstr) };
  if (!invChatApplyCheck(s.f, payment)) return;
  const nums = sel.map(r => r.num).sort();
  const uuids = sel.map(r => r.uuid).filter(Boolean);
  const body = {
    customer_id: s.cid,
    doc_kind: 'invoice_receipt',
    items: sel.map(r => ({ details: 'תשלום עבור חשבון עסקה ' + r.num, amount: 1, price: r.amount })),
    vat_included: true,
    doc_date: dstr,
    pay_date: dstr,
    payment,
    transaction_id: ('emu-mp-c' + s.cid + '-n' + nums.length + '-' + _mgrMpHash(nums.join(','))).slice(0, 45),
    target_charge_ids: [...new Set(sel.flatMap(r => r.chargeIds))],
  };
  if (!s.noLink && uuids.length) body.parent = uuids.join(',');
  if (s.comment) body.comment = s.comment.slice(0, 300);
  const btn = document.getElementById('mgrMpBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מפיק...'; }
  mgrSetBusy(true);
  const r = await invChatFn('ezcount-doc', body);
  mgrSetBusy(false);
  const doc = r.data && r.data.document;
  if (r.data && r.data.status === 'pending_allocation') {
    if (btn) { btn.disabled = false; btn.textContent = '✅ אשר והפק מס-קבלה'; }
    icSayErr('ממתין למספר הקצאה מרשות המסים — בדוק ב-EZcount והשלם ידנית.');
    return;
  }
  if (r.errMsg || !r.data || !r.data.ok || !doc) {
    if (btn) { btn.disabled = false; btn.textContent = '✅ אשר והפק מס-קבלה'; }
    icSayErr('ההפקה נכשלה: ' + esc(r.errMsg || 'שגיאה') + '<div class="muted" style="font-size:.78rem;margin-top:4px">שום מסמך לא הופק.' +
      (body.parent ? ' אם השגיאה קשורה לקישור — בטל בכרטיס את "קישור ב-EZcount" ונסה שוב.' : '') + '</div>');
    return;
  }
  const settledAt = new Date().toISOString();
  for (const x of sel) {
    try { await db.from('documents').update({ settled_at: settledAt, settled_by_doc: doc.doc_number ? String(doc.doc_number) : null }).eq('id', x.docId); } catch (e) { }
  }
  if (typeof applyInvoiceToLedger === 'function') { try { await applyInvoiceToLedger(body, doc); } catch (e) { console.error('ledger', e); } }
  try { await addInteraction('customer', s.cid, '🧾 מס-קבלה ' + (doc.doc_number || '') + ' על ' + sel.length + ' חשבונות עסקה (' + nums.join(', ') + ') — ' + money(gross)); } catch (e) { }
  document.getElementById('mgrMpCard')?.remove();
  icSayOk('✅ הופקה <b>חשבונית מס-קבלה</b>' + (doc.doc_number ? ' <b dir="ltr">' + esc(String(doc.doc_number)) + '</b>' : '') +
    ' ל<b>' + esc(s.name) + '</b> על ' + sel.length + ' חשבונות עסקה · סה"כ <b>' + money(gross) + '</b>' +
    (doc.pdf_url ? `<div class="ic-choices"><a class="btn btn-sm" href="${esc(doc.pdf_url)}" target="_blank" rel="noopener">📄 פתח PDF</a></div>` : ''));
  const skipped = s.rows.filter(x => x.block);
  const id = s.toolUseId;
  _mgrMp = null;
  await mgrResolveProposal(id, 'אושר והופק בפועל: חשבונית מס-קבלה ' + (doc.doc_number || '') + ' על ' + money(gross) + ' — עסקאות ' + nums.join(', ') +
    (body.parent ? ' (קושרו ב-EZcount)' : ' (בלי קישור ב-EZcount)') + '.' +
    (skipped.length ? ' לא נכללו: ' + skipped.map(x => x.num + ' — ' + x.block).join(', ') + '.' : ''));
}
async function mgrPayProformasCancel() {
  const s = _mgrMp; if (!s) return;
  document.getElementById('mgrMpCard')?.remove();
  icSay('בוטל — לא הופק מסמך.');
  const id = s.toolUseId;
  _mgrMp = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — לא הופק מסמך.');
}

/* ---------- רישום חיוב ידני / חוב ישן (כרטיס אישור) ----------
   אותה כתיבה כמו "+ חיוב ידני" במסך הגבייה (insert ל-charges, RLS אוכף).
   תאריך החיוב קובע את סדר סגירת התשלומים — לחוב ישן מזינים את התאריך
   המקורי, כדי שקבלה עליו לא תיסגר בטעות על חיובים חדשים. */
let _mgrAddCh = null;
async function mgrProposeAddCharge(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const amount = Number(inp.amount) || 0;
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!cid) { await fail('חסר מזהה לקוח.'); return; }
  if (!(amount > 0)) { await fail('חסר סכום תקין לחיוב.'); return; }
  const cust = (cache.customers || []).find(x => x.id === cid);
  if (!cust) { await fail('הלקוח לא נמצא.'); return; }
  const dateOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
  _mgrAddCh = { toolUseId: p.tool_use_id, cid, name: cust.name || inp.customer_name || '', agentId: cust.agent_id || null };
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrAddChCard';
  card.innerHTML = `
    <div class="hd">➕ רישום חיוב בספר החוב — לאישור</div>
    <div class="ic-warn">רישום בכרטסת בלבד — לא מופק שום מסמך. תאריך החיוב קובע את סדר סגירת התשלומים (הוותיק נסגר ראשון) — לחוב ישן השאר את התאריך המקורי.</div>
    <div class="grid2">
      <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrAddCh.name)}" disabled></div>
      <div class="field"><label>סכום בש"ח (כולל מע"מ)</label><input type="number" id="mgrAddChAmt" step="any" min="0" value="${amount}"></div>
    </div>
    <div class="field"><label>תיאור</label><input type="text" id="mgrAddChDesc" value="${esc(String(inp.description || '').trim())}"></div>
    <div class="grid2">
      <div class="field"><label>תאריך החיוב (לחוב ישן — המקורי)</label><input type="date" id="mgrAddChDate" value="${dateOk(inp.issued_date) || today()}"></div>
      <div class="field"><label>לתשלום עד (אופציונלי)</label><input type="date" id="mgrAddChDue" value="${dateOk(inp.due_date)}"></div>
    </div>
    <div class="field"><label>הערות (אופציונלי)</label><input type="text" id="mgrAddChNotes" value="${esc(String(inp.notes || '').trim())}"></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrAddChBtn" onclick="mgrAddChargeApprove()">➕ רשום את החיוב</button>
      <button class="btn btn-ghost" onclick="mgrAddChargeCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrAddChargeApprove() {
  const s = _mgrAddCh;
  if (!s) return;
  const val = (id) => String((document.getElementById(id) || {}).value || '').trim();
  const amount = Number(val('mgrAddChAmt'));
  const description = val('mgrAddChDesc');
  if (!(amount > 0)) { toast('חסר סכום תקין', true); return; }
  if (!description) { toast('חסר תיאור', true); return; }
  const rec = {
    customer_id: s.cid, amount: Math.round(amount * 100) / 100, description,
    issued_date: /^\d{4}-\d{2}-\d{2}$/.test(val('mgrAddChDate')) ? val('mgrAddChDate') : today(),
    agent_id: s.agentId,
  };
  if (/^\d{4}-\d{2}-\d{2}$/.test(val('mgrAddChDue'))) rec.due_date = val('mgrAddChDue');
  if (val('mgrAddChNotes')) rec.notes = val('mgrAddChNotes');
  const btn = document.getElementById('mgrAddChBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'רושם...'; }
  mgrSetBusy(true);
  const { data: ins, error } = await db.from('charges').insert(rec).select('id').single();
  mgrSetBusy(false);
  document.getElementById('mgrAddChCard')?.remove();
  const id = s.toolUseId;
  if (error) {
    icSayErr('הרישום נכשל: ' + esc(error.message || ''));
    _mgrAddCh = null;
    await mgrResolveProposal(id, 'הרישום נכשל: ' + String(error.message || error).slice(0, 150));
    return;
  }
  try { await addInteraction('customer', s.cid, '➕ נרשם חיוב מהסוכן: ' + description + ' — ' + money(rec.amount) + ' (תאריך ' + rec.issued_date + ')'); } catch (e) { }
  icSayOk('✅ נרשם חיוב של <b>' + money(rec.amount) + '</b> ל<b>' + esc(s.name) + '</b> (תאריך ' + esc(rec.issued_date) + ') — מופיע בכרטסת ובמסכי הגבייה.');
  _mgrAddCh = null;
  await mgrResolveProposal(id, 'אושר ונרשם בפועל: חיוב #' + (ins && ins.id) + ' על ' + money(rec.amount) + ' (תאריך ' + rec.issued_date + '). charge_id=' + (ins && ins.id) + ' — אפשר להשתמש בו ב-target_charge_ids.');
}
async function mgrAddChargeCancel() {
  const s = _mgrAddCh;
  if (!s) return;
  document.getElementById('mgrAddChCard')?.remove();
  icSay('בוטל — לא נרשם חיוב.');
  const id = s.toolUseId;
  _mgrAddCh = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — לא נרשם חיוב.');
}

let _mgrCancel = null;
async function mgrProposeCancelCharges(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const ids = [...new Set((inp.charge_ids || []).map(Number).filter(n => n > 0))].slice(0, 20);
  const reason = String(inp.reason || '').trim();
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!cid || !ids.length) { await fail('חסר לקוח או מזהי חיובים.'); return; }
  mgrSetBusy(true);
  const { data: charges } = await db.from('charges')
    .select('id,customer_id,amount,description,status,notes').in('id', ids);
  const { data: pays } = await db.from('payments').select('charge_id,amount').in('charge_id', ids);
  mgrSetBusy(false);
  const paidBy = {};
  (pays || []).forEach(x => paidBy[x.charge_id] = (paidBy[x.charge_id] || 0) + Number(x.amount));
  const rows = ids.map(id => {
    const ch = (charges || []).find(c => c.id === id);
    let block = '';
    if (!ch) block = 'לא נמצא';
    else if (ch.customer_id !== cid) block = 'שייך ללקוח אחר';
    else if (['cancelled', 'lost', 'paid'].includes(ch.status)) block = 'כבר לא פתוח';
    else if (paidBy[id]) block = 'נרשמו תשלומים (' + money(paidBy[id]) + ') — דרך זיכוי';
    return { id, ch, block };
  });
  const eligible = rows.filter(r => !r.block);
  if (!eligible.length) { await fail('אף חיוב לא ניתן לביטול: ' + rows.map(r => '#' + r.id + ' — ' + r.block).join(' · ')); return; }
  _mgrCancel = { toolUseId: p.tool_use_id, cid, name: String(inp.customer_name || ''), rows, reason };
  const total = eligible.reduce((s, r) => s + Number(r.ch.amount), 0);
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrCancelCard';
  card.innerHTML = `
    <div class="hd">✕ ביטול חיובים מהכרטסת — לאישור</div>
    <div class="ic-warn">תיקון רישום בספר החוב בלבד — מסמכים ב-EZcount (אם קיימים) לא מבוטלים; לזיכוי מסמך יש חשבונית זיכוי.</div>
    <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrCancel.name)}" disabled></div>
    ${reason ? `<div class="field"><label>סיבה</label><input type="text" value="${esc(reason)}" disabled></div>` : ''}
    <div class="table-wrap" style="max-height:240px;overflow:auto"><table class="data"><thead>
      <tr><th>חיוב</th><th>סכום</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc((r.ch && r.ch.description) || '#' + r.id)}</td>
        <td>${r.ch ? money(r.ch.amount) : '—'}</td>
        <td>${r.block ? '<span class="muted">⛔ ' + esc(r.block) + '</span>' : '✓ יבוטל'}</td>
      </tr>`).join('')}</tbody></table></div>
    <div class="ic-sum"><div class="row tot"><span>סה"כ יבוטל (${eligible.length} חיובים)</span><span>${money(total)}</span></div></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrCancelBtn" onclick="mgrCancelChargesApprove()">✕ בטל את החיובים</button>
      <button class="btn btn-ghost" onclick="mgrCancelChargesCancel()">השאר כמו שזה</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrCancelChargesApprove() {
  const s = _mgrCancel;
  if (!s) return;
  const btn = document.getElementById('mgrCancelBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מבטל...'; }
  mgrSetBusy(true);
  const done = [], failed = [];
  const noteSuffix = ' · בוטל מסוכן המקומון' + (s.reason ? ' (' + s.reason + ')' : ' (חוב כפול/שגוי)');
  for (const r of s.rows) {
    if (r.block) continue;
    try {
      const { error } = await db.from('charges').update({
        status: 'cancelled',
        notes: ((r.ch.notes || '') + noteSuffix).trim(),
      }).eq('id', r.id);
      if (error) throw error;
      done.push(r);
      try { await addInteraction('customer', s.cid, '✕ בוטל חיוב מהסוכן: ' + (r.ch.description || '#' + r.id) + ' — ' + money(r.ch.amount) + (s.reason ? ' (' + s.reason + ')' : '')); } catch (e) { }
    } catch (e) { failed.push({ id: r.id, msg: String(e && e.message || e).slice(0, 100) }); }
  }
  mgrSetBusy(false);
  document.getElementById('mgrCancelCard')?.remove();
  const total = done.reduce((sum, r) => sum + Number(r.ch.amount), 0);
  if (done.length) icSayOk('✅ בוטלו <b>' + done.length + '</b> חיובים של <b>' + esc(s.name) + '</b> בסך <b>' + money(total) + '</b> — ירדו מהכרטסת וממסכי הגבייה.');
  if (failed.length) icSayErr('נכשלו: ' + failed.map(f => '#' + f.id + ' (' + esc(f.msg) + ')').join(' · '));
  const skipped = s.rows.filter(r => r.block);
  const outcome = (done.length ? 'בוטלו ' + done.length + ' חיובים בסך ' + money(total) + '. ' : 'לא בוטל דבר. ') +
    (skipped.length ? 'דולגו: ' + skipped.map(r => '#' + r.id + ' — ' + r.block).join(', ') + '. ' : '') +
    (failed.length ? 'נכשלו: ' + failed.map(f => '#' + f.id + ' — ' + f.msg).join(', ') : '');
  const id = s.toolUseId;
  _mgrCancel = null;
  await mgrResolveProposal(id, outcome.trim());
}
async function mgrCancelChargesCancel() {
  const s = _mgrCancel;
  if (!s) return;
  document.getElementById('mgrCancelCard')?.remove();
  icSay('בוטל — החיובים נשארו כמו שהם.');
  const id = s.toolUseId;
  _mgrCancel = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — שום חיוב לא שונה.');
}

/* ---------- עדכון פרסום (מודעה) קיים — כרטיס אישור ----------
   אותה כתיבה כמו טופס "עריכה" בדף המודעות (update ישיר על ads, RLS
   אוכף הרשאות). המחיר/הנחה/תיאור ניתנים לעריכה בכרטיס עצמו, כך
   שחישוב "כולל מע"מ"→נטו של הסוכן תמיד עובר את העין של המנהל. */
let _mgrAdUpd = null;
async function mgrProposeUpdateAd(p) {
  const inp = p.input || {};
  const adId = Number(inp.ad_id) || 0;
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!adId) { await fail('חסר מזהה פרסום (ad_id).'); return; }
  mgrSetBusy(true);
  const { data: ads } = await db.from('ads').select('*').eq('id', adId).limit(1);
  mgrSetBusy(false);
  const ad = ads && ads[0];
  if (!ad) { await fail('פרסום #' + adId + ' לא נמצא.'); return; }
  if (inp.customer_id && ad.customer_id && Number(inp.customer_id) !== Number(ad.customer_id)) { await fail('פרסום #' + adId + ' שייך ללקוח אחר — בדוק שוב ב-get_customer_publications.'); return; }
  if (['cancelled', 'rejected'].includes(ad.status)) { await fail('פרסום #' + adId + ' כבר מבוטל/נדחה — אין מה לעדכן.'); return; }
  const has = (k) => inp[k] !== undefined && inp[k] !== null && String(inp[k]) !== '';
  _mgrAdUpd = { toolUseId: p.tool_use_id, ad, name: String(inp.customer_name || nameOf('customers', ad.customer_id) || ''), reason: String(inp.reason || '').trim() };
  const billed = ['invoiced', 'paid'].includes(ad.deal_stage || '');
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrAdUpdCard';
  card.innerHTML = `
    <div class="hd">✏️ עדכון פרסום — לאישור</div>
    ${billed ? '<div class="ic-warn">הפרסום כבר חויב — העדכון משנה את המודעה בלבד, לא את החיוב או המסמך שכבר נוצרו.</div>' : ''}
    <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrAdUpd.name)}" disabled></div>
    <div class="field"><label>פרסום</label><input type="text" value="${esc(ad.title || '#' + ad.id)} · ${esc(nameOf('issues', ad.issue_id, 'issue') || 'ללא גיליון')}" disabled></div>
    ${_mgrAdUpd.reason ? `<div class="field"><label>סיבה</label><input type="text" value="${esc(_mgrAdUpd.reason)}" disabled></div>` : ''}
    <div class="field"><label>מחיר בש"ח לפני מע"מ (נוכחי: ${money(ad.price || 0)})</label><input type="number" id="mgrAdUpdPrice" step="any" value="${has('price') ? Number(inp.price) : (ad.price == null ? '' : ad.price)}"></div>
    <div class="field"><label>הנחה בש"ח (נוכחית: ${money(ad.discount || 0)})</label><input type="number" id="mgrAdUpdDiscount" step="any" value="${has('discount') ? Number(inp.discount) : (ad.discount == null ? '' : ad.discount)}"></div>
    <div class="field"><label>תיאור</label><input type="text" id="mgrAdUpdTitle" value="${esc(has('title') ? String(inp.title) : (ad.title || ''))}"></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrAdUpdBtn" onclick="mgrUpdateAdApprove()">✓ עדכן את הפרסום</button>
      <button class="btn btn-ghost" onclick="mgrUpdateAdCancel()">ביטול</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrUpdateAdApprove() {
  const s = _mgrAdUpd;
  if (!s) return;
  const num = (id) => { const v = document.getElementById(id)?.value; return v === '' || v == null || !isFinite(Number(v)) ? null : Number(v); };
  const price = num('mgrAdUpdPrice');
  const discount = num('mgrAdUpdDiscount');
  const title = (document.getElementById('mgrAdUpdTitle')?.value || '').trim();
  const rec = {}, changes = [];
  if (price != null && price !== Number(s.ad.price || 0)) { rec.price = price; changes.push('מחיר ' + money(s.ad.price || 0) + ' → ' + money(price)); }
  if (discount != null && discount !== Number(s.ad.discount || 0)) { rec.discount = discount; changes.push('הנחה ' + money(s.ad.discount || 0) + ' → ' + money(discount)); }
  if (title && title !== String(s.ad.title || '')) { rec.title = title; changes.push('תיאור "' + (s.ad.title || '—') + '" → "' + title + '"'); }
  if (!changes.length) {
    document.getElementById('mgrAdUpdCard')?.remove();
    icSay('אין שינוי — הערכים זהים לקיימים.');
    const id = s.toolUseId; _mgrAdUpd = null;
    await mgrResolveProposal(id, 'לא עודכן דבר — הערכים בכרטיס זהים לקיימים.');
    return;
  }
  const btn = document.getElementById('mgrAdUpdBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מעדכן...'; }
  mgrSetBusy(true);
  const { error } = await db.from('ads').update(rec).eq('id', s.ad.id);
  mgrSetBusy(false);
  document.getElementById('mgrAdUpdCard')?.remove();
  const id = s.toolUseId;
  if (error) {
    icSayErr('העדכון נכשל: ' + esc(error.message || ''));
    _mgrAdUpd = null;
    await mgrResolveProposal(id, 'העדכון נכשל: ' + String(error.message || error).slice(0, 150));
    return;
  }
  try { await addInteraction('ad', s.ad.id, '✏️ עודכן מסוכן המקומון: ' + changes.join(' · ') + (s.reason ? ' (' + s.reason + ')' : '')); } catch (e) { }
  try { await refreshCache(); } catch (e) { }
  icSayOk('✅ הפרסום של <b>' + esc(s.name) + '</b> עודכן: ' + esc(changes.join(' · ')));
  _mgrAdUpd = null;
  await mgrResolveProposal(id, 'אושר ועודכן בפועל: ' + changes.join(', ') + '.');
}
async function mgrUpdateAdCancel() {
  const s = _mgrAdUpd;
  if (!s) return;
  document.getElementById('mgrAdUpdCard')?.remove();
  icSay('בוטל — הפרסום נשאר כמו שהוא.');
  const id = s.toolUseId;
  _mgrAdUpd = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — הפרסום לא שונה.');
}

/* ---------- ביטול פרסום (מודעה) — כרטיס אישור ----------
   דרך route_ad('cancel') — אותו מנגנון של כפתור "ביטול" בדף המודעות:
   סטטוס cancelled + רישום הסיבה בציר הזמן, בלי מחיקה פיזית. ביטול
   המודעה לא נוגע בחיוב שכבר נוצר ממנה — הסוכן מתריע ומציע בנפרד. */
let _mgrAdCancel = null;
async function mgrProposeCancelAd(p) {
  const inp = p.input || {};
  const adId = Number(inp.ad_id) || 0;
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!adId) { await fail('חסר מזהה פרסום (ad_id).'); return; }
  mgrSetBusy(true);
  const { data: ads } = await db.from('ads').select('*').eq('id', adId).limit(1);
  mgrSetBusy(false);
  const ad = ads && ads[0];
  if (!ad) { await fail('פרסום #' + adId + ' לא נמצא.'); return; }
  if (inp.customer_id && ad.customer_id && Number(inp.customer_id) !== Number(ad.customer_id)) { await fail('פרסום #' + adId + ' שייך ללקוח אחר — בדוק שוב ב-get_customer_publications.'); return; }
  if (['cancelled', 'rejected'].includes(ad.status)) { await fail('פרסום #' + adId + ' כבר מבוטל/נדחה.'); return; }
  _mgrAdCancel = { toolUseId: p.tool_use_id, ad, name: String(inp.customer_name || nameOf('customers', ad.customer_id) || '') };
  const billed = ['invoiced', 'paid'].includes(ad.deal_stage || '');
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrAdCancelCard';
  card.innerHTML = `
    <div class="hd">✕ ביטול פרסום — לאישור</div>
    ${billed ? '<div class="ic-warn">הפרסום כבר חויב — הביטול לא מבטל את החיוב/המסמך; לטיפול בחיוב יש ביטול חיובים או זיכוי.</div>' : ''}
    <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrAdCancel.name)}" disabled></div>
    <div class="field"><label>פרסום</label><input type="text" value="${esc(ad.title || '#' + ad.id)} · ${esc(nameOf('issues', ad.issue_id, 'issue') || 'ללא גיליון')} · ${money(ad.price || 0)}" disabled></div>
    <div class="field"><label>סיבת הביטול (חובה)</label><input type="text" id="mgrAdCancelReason" value="${esc(String(inp.reason || '').trim())}"></div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrAdCancelBtn" onclick="mgrCancelAdApprove()">✕ בטל את הפרסום</button>
      <button class="btn btn-ghost" onclick="mgrCancelAdCancel()">השאר כמו שזה</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrCancelAdApprove() {
  const s = _mgrAdCancel;
  if (!s) return;
  const reason = (document.getElementById('mgrAdCancelReason')?.value || '').trim();
  if (!reason) { toast('ביטול מחייב סיבה', true); return; }
  const btn = document.getElementById('mgrAdCancelBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מבטל...'; }
  mgrSetBusy(true);
  let err = null;
  try {
    const { error } = await db.rpc('route_ad', { p_ad_id: s.ad.id, p_action: 'cancel', p_note: reason + ' · בוטל מסוכן המקומון' });
    if (error) err = error;
  } catch (e) { err = e; }
  mgrSetBusy(false);
  document.getElementById('mgrAdCancelCard')?.remove();
  const id = s.toolUseId;
  if (err) {
    icSayErr('הביטול נכשל: ' + esc(err.message || String(err)));
    _mgrAdCancel = null;
    await mgrResolveProposal(id, 'הביטול נכשל: ' + String(err.message || err).slice(0, 150));
    return;
  }
  try { await refreshCache(); } catch (e) { }
  icSayOk('✅ הפרסום של <b>' + esc(s.name) + '</b> בוטל (' + esc(reason) + ') — ירד מהשיבוץ ומהגרפיקה.');
  const billed = ['invoiced', 'paid'].includes(s.ad.deal_stage || '');
  _mgrAdCancel = null;
  await mgrResolveProposal(id, 'אושר ובוטל בפועל (סיבה: ' + reason + ').' + (billed ? ' שים לב: המודעה הייתה מחויבת — החיוב/המסמך לא בוטלו.' : ''));
}
/* ---------- איחוד שני כרטיסי לקוח (merge_customers, מנהל בלבד) ---------- */
let _mgrMerge = null;
async function mgrProposeMergeCustomers(p) {
  const inp = p.input || {};
  const a = Number(inp.keep_id) || 0, b = Number(inp.dup_id) || 0;
  const fail = async (why) => { icSayErr(esc(why)); await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why); };
  if (profile.role !== 'admin') { await fail('רק מנהל יכול לאחד לקוחות.'); return; }
  if (!a || !b || a === b) { await fail('צריך שני מזהי לקוח שונים (keep_id, dup_id).'); return; }
  mgrSetBusy(true);
  const info = async (id) => {
    const [c, ads, chs, docs] = await Promise.all([
      db.from('customers').select('id,name,phone,email,agent_id').eq('id', id).limit(1),
      db.from('ads').select('id', { count: 'exact', head: true }).eq('customer_id', id),
      db.from('charges').select('id', { count: 'exact', head: true }).eq('customer_id', id),
      db.from('documents').select('id', { count: 'exact', head: true }).eq('customer_id', id),
    ]);
    const row = c.data && c.data[0];
    return row ? { ...row, ads: ads.count || 0, charges: chs.count || 0, docs: docs.count || 0 } : null;
  };
  let A = null, B = null;
  try { [A, B] = await Promise.all([info(a), info(b)]); } catch (e) { }
  mgrSetBusy(false);
  if (!A) { await fail('לקוח #' + a + ' לא נמצא.'); return; }
  if (!B) { await fail('לקוח #' + b + ' לא נמצא.'); return; }
  _mgrMerge = { toolUseId: p.tool_use_id, A, B };
  const line = (c) => `${esc(c.name)} <span class="muted">#${c.id}${c.phone ? ' · ' + esc(c.phone) : ''}${c.agent_id ? ' · ' + esc(nameOf('agents', c.agent_id) || '') : ''}</span><br><span class="muted" style="font-size:.82rem">${c.ads} מודעות · ${c.charges} חיובים · ${c.docs} מסמכים</span>`;
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrMergeCard';
  card.innerHTML = `
    <div class="hd">🔗 איחוד כרטיסי לקוח — לאישור</div>
    <div class="ic-warn">כל המודעות, החיובים, התשלומים, החוזים, המסמכים וההיסטוריה של הכרטיס הכפול יעברו לכרטיס שנשאר, שדות ריקים יושלמו, והכפול יימחק. <b>פעולה בלתי-הפיכה.</b></div>
    <div style="margin:8px 0 4px;font-weight:700">איזה כרטיס נשאר?</div>
    <label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0"><input type="radio" name="mgrMergeKeep" value="${A.id}" checked><span>${line(A)}</span></label>
    <label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0"><input type="radio" name="mgrMergeKeep" value="${B.id}"><span>${line(B)}</span></label>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrMergeBtn" onclick="mgrMergeApprove()">🔗 אחד את הכרטיסים</button>
      <button class="btn btn-ghost" onclick="mgrMergeCancel()">לא לאחד</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrMergeApprove() {
  const s = _mgrMerge;
  if (!s) return;
  const keepId = Number(document.querySelector('input[name="mgrMergeKeep"]:checked')?.value) || s.A.id;
  const keep = keepId === s.A.id ? s.A : s.B, dup = keepId === s.A.id ? s.B : s.A;
  if (!confirm(`לאחד את "${dup.name}" לתוך "${keep.name}"?\n\n"${dup.name}" יימחק, וכל מה שהיה שלו יעבור אל "${keep.name}".\nפעולה בלתי-הפיכה.`)) return;
  const btn = document.getElementById('mgrMergeBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מאחד...'; }
  mgrSetBusy(true);
  let err = null;
  try { const { error } = await db.rpc('merge_customers', { p_keep: keep.id, p_dup: dup.id }); if (error) err = error; } catch (e) { err = e; }
  mgrSetBusy(false);
  document.getElementById('mgrMergeCard')?.remove();
  const id = s.toolUseId;
  _mgrMerge = null;
  if (err) {
    icSayErr('האיחוד נכשל: ' + esc(err.message || String(err)));
    await mgrResolveProposal(id, 'האיחוד נכשל: ' + String(err.message || err).slice(0, 150));
    return;
  }
  try { if (typeof _customers !== 'undefined') _customers = await custLoadAll(); } catch (e) { }
  try { await refreshCache(); } catch (e) { }
  icSayOk('✅ <b>' + esc(dup.name) + '</b> אוחד לתוך <b>' + esc(keep.name) + '</b>.');
  await mgrResolveProposal(id, 'אושר ובוצע: "' + dup.name + '" (#' + dup.id + ') אוחד לתוך "' + keep.name + '" (#' + keep.id + ') ונמחק.');
}
async function mgrMergeCancel() {
  const s = _mgrMerge;
  if (!s) return;
  document.getElementById('mgrMergeCard')?.remove();
  icSay('בוטל — הכרטיסים לא אוחדו.');
  const id = s.toolUseId;
  _mgrMerge = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — הכרטיסים לא אוחדו.');
}
async function mgrCancelAdCancel() {
  const s = _mgrAdCancel;
  if (!s) return;
  document.getElementById('mgrAdCancelCard')?.remove();
  icSay('בוטל — הפרסום נשאר כמו שהוא.');
  const id = s.toolUseId;
  _mgrAdCancel = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — הפרסום לא שונה.');
}

/* ---------- עדכון פרטים בכרטיס לקוח קיים (כרטיס אישור) ---------- */
const MGR_UPD_FIELDS = [
  { k: 'email', label: 'מייל' },
  { k: 'phone', label: 'טלפון' },
  { k: 'whatsapp', label: 'וואטסאפ' },
  { k: 'business_id', label: 'ח.פ / עוסק' },
  { k: 'payment_terms', label: 'תנאי תשלום', select: true }, // PAY_TERMS מ-api.js
];
/* ערך שדה לתצוגה — תנאי תשלום מוצגים בעברית */
function mgrUpdShow(k, v) {
  if (k === 'payment_terms') return (typeof PAY_TERMS !== 'undefined' && PAY_TERMS[v]) || v || '—';
  return String(v || '') || '—';
}
let _mgrUpd = null;
async function mgrProposeUpdateCustomer(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  const changes = MGR_UPD_FIELDS.filter(f => String(inp[f.k] || '').trim());
  const fail = async (why) => {
    icSayErr(esc(why));
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: ' + why);
  };
  if (!cid) { await fail('חסר מזהה לקוח.'); return; }
  if (!changes.length) { await fail('לא הועבר אף שדה לעדכון.'); return; }
  const { data: cur, error } = await db.from('customers').select('id,name,email,phone,whatsapp,business_id,payment_terms').eq('id', cid).single();
  if (error || !cur) { await fail('הלקוח לא נמצא.'); return; }
  _mgrUpd = { toolUseId: p.tool_use_id, cid, name: cur.name || inp.customer_name || '', fields: changes.map(f => f.k), current: cur };
  const rows = changes.map(f => `
    <div class="grid2">
      <div class="field"><label>${f.label} — נוכחי</label><input type="text" dir="ltr" value="${esc(mgrUpdShow(f.k, cur[f.k]))}" disabled></div>
      <div class="field"><label>${f.label} — חדש</label>${f.select
      ? `<select id="mgrUpd_${f.k}">${Object.keys(typeof PAY_TERMS !== 'undefined' ? PAY_TERMS : {}).map(v =>
        `<option value="${v}" ${v === String(inp[f.k]).trim() ? 'selected' : ''}>${esc(PAY_TERMS[v])}</option>`).join('')}</select>`
      : `<input id="mgrUpd_${f.k}" type="text" dir="ltr" value="${esc(String(inp[f.k]).trim())}">`}</div>
    </div>`).join('');
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrUpdCard';
  card.innerHTML = `
    <div class="hd">✏️ עדכון כרטיס לקוח — לאישור</div>
    <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrUpd.name)}" disabled></div>
    ${rows}
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrUpdBtn" onclick="mgrUpdateCustomerApprove()">✅ עדכן כרטיס</button>
      <button class="btn btn-ghost" onclick="mgrUpdateCustomerCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrUpdateCustomerApprove() {
  const s = _mgrUpd;
  if (!s) return;
  const rec = {}, desc = [];
  for (const k of s.fields) {
    const v = ((document.getElementById('mgrUpd_' + k) || {}).value || '').trim();
    if (v && v !== String(s.current[k] || '')) {
      rec[k] = v;
      desc.push((MGR_UPD_FIELDS.find(f => f.k === k) || {}).label + ': ' + mgrUpdShow(k, v));
    }
  }
  if (!Object.keys(rec).length) { toast('אין שינוי לעדכן', true); return; }
  const btn = document.getElementById('mgrUpdBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מעדכן...'; }
  const { error } = await db.from('customers').update(rec).eq('id', s.cid);
  if (error) {
    if (btn) { btn.disabled = false; btn.textContent = '✅ עדכן כרטיס'; }
    toast('שגיאה בעדכון: ' + error.message, true);
    return;
  }
  try {
    const c = (cache.customers || []).find(x => x.id === s.cid);
    if (c) Object.assign(c, rec);
  } catch (e) { }
  try { await addInteraction('customer', s.cid, '✏️ עודכן מהסוכן — ' + desc.join(' · ')); } catch (e) { }
  document.getElementById('mgrUpdCard')?.remove();
  icSayOk('✅ כרטיס <b>' + esc(s.name) + '</b> עודכן: ' + esc(desc.join(' · ')));
  const id = s.toolUseId;
  _mgrUpd = null;
  await mgrResolveProposal(id, 'הכרטיס עודכן: ' + desc.join(', ') + '.');
}
async function mgrUpdateCustomerCancel() {
  const s = _mgrUpd;
  if (!s) return;
  document.getElementById('mgrUpdCard')?.remove();
  icSay('בוטל — הכרטיס לא השתנה.');
  const id = s.toolUseId;
  _mgrUpd = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — הכרטיס לא עודכן.');
}

/* ---------- הוספת משימה על כרטיס לקוח (כרטיס אישור) ---------- */
let _mgrTask = null;
async function mgrProposeTask(p) {
  const inp = p.input || {};
  const cid = Number(inp.customer_id) || 0;
  if (!cid || !String(inp.title || '').trim()) {
    icSayErr('חסר לקוח או נוסח משימה.');
    await mgrResolveProposal(p.tool_use_id, 'הכרטיס לא נפתח: חסר לקוח או נוסח משימה.');
    return;
  }
  _mgrTask = { toolUseId: p.tool_use_id, cid, name: String(inp.customer_name || '') };
  const card = document.createElement('div');
  card.className = 'ic-card';
  card.id = 'mgrTaskCard';
  card.innerHTML = `
    <div class="hd">✅ משימה חדשה — לאישור</div>
    <div class="grid2">
      <div class="field"><label>לקוח</label><input type="text" value="${esc(_mgrTask.name)}" disabled></div>
      <div class="field"><label>תאריך יעד</label><input id="mgrTaskDue" type="date" value="${esc(String(inp.due_date || '').slice(0, 10))}"></div>
    </div>
    <div class="field"><label>המשימה</label><input id="mgrTaskTitle" type="text" value="${esc(String(inp.title || '').trim())}"></div>
    <div class="muted" style="font-size:.78rem">המשימה תופיע בכרטיס הלקוח ובתזכורות המערכת.</div>
    <div class="m-actions" style="justify-content:flex-start;margin-top:12px">
      <button class="btn" id="mgrTaskBtn" onclick="mgrTaskApprove()">✅ הוסף משימה</button>
      <button class="btn btn-ghost" onclick="mgrTaskCancel()">בטל</button>
    </div>`;
  document.getElementById('icLog').appendChild(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
async function mgrTaskApprove() {
  const t = _mgrTask;
  if (!t) return;
  const title = ((document.getElementById('mgrTaskTitle') || {}).value || '').trim();
  const due = (document.getElementById('mgrTaskDue') || {}).value || null;
  if (!title) { toast('נא להזין נוסח משימה', true); return; }
  const btn = document.getElementById('mgrTaskBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'מוסיף...'; }
  const { error } = await db.from('customer_tasks').insert({
    customer_id: t.cid, title, due_date: due, done: false, created_by: profile.id
  });
  if (error) {
    if (btn) { btn.disabled = false; btn.textContent = '✅ הוסף משימה'; }
    toast('שגיאה: ' + error.message, true);
    return;
  }
  try { await addInteraction('customer', t.cid, '✅ נוספה משימה מהסוכן: ' + title + (due ? ' (עד ' + heDate(due) + ')' : '')); } catch (e) { }
  document.getElementById('mgrTaskCard')?.remove();
  icSayOk('✅ נוספה משימה ל<b>' + esc(t.name) + '</b>: ' + esc(title) + (due ? ' · עד ' + heDate(due) : ''));
  const id = t.toolUseId;
  _mgrTask = null;
  await mgrResolveProposal(id, 'המשימה נוספה: "' + title + '"' + (due ? ' עד ' + due : '') + '.');
}
async function mgrTaskCancel() {
  const t = _mgrTask;
  if (!t) return;
  document.getElementById('mgrTaskCard')?.remove();
  icSay('המשימה בוטלה — לא נוסף דבר.');
  const id = t.toolUseId;
  _mgrTask = null;
  await mgrResolveProposal(id, 'המשתמש ביטל — המשימה לא נוספה.');
}

/* ---------- הצעת פעולה → כרטיס האישור הקיים של צ'אט החשבוניות ---------- */
async function mgrOpenProposal(p) {
  try {
    const ins = await run(db.from('invoice_requests')
      .insert({ raw_text: _mgrState.lastUserText || '(סוכן המקומון)', user_id: profile.id, status: 'draft' })
      .select('id').single(), 'שגיאה ברישום הבקשה');
    icResetState();
    _icState.reqId = ins.id;
    _icState.rawText = _mgrState.lastUserText || '';
    _icState.confidence = 'high';
    const inp = p.input || {};
    if (p.name === 'propose_issue_document') {
      _icState.mode = 'issue';
      _icState.fields = {
        doc_type: inp.doc_type || null,
        customer_id: inp.customer_id || null,
        customer_name: inp.customer_name || '',
        customer_source: inp.customer_id ? 'existing' : null,
        line_items: (inp.line_items && inp.line_items.length)
          ? inp.line_items.map(l => ({
            description: String(l.description || 'פרסום'),
            quantity: Number(l.quantity) || 1,
            unit_price: Number(l.unit_price) || 0,
            price_includes_vat: !!l.price_includes_vat
          }))
          : [{ description: 'פרסום', quantity: 1, unit_price: 0, price_includes_vat: false }],
        payment_method: inp.payment_method || null,
        comment: String(inp.comment || '').trim(), // הערה בגוף המסמך — ניתנת לעריכה בכרטיס
        // תאריך מסמך מהסוכן — רק בפורמט תקין; הכרטיס מציג וניתן לעריכה
        doc_date: /^\d{4}-\d{2}-\d{2}$/.test(String(inp.doc_date || '')) ? String(inp.doc_date) : null,
        // שיוך תשלום לחיובים מסוימים בספר החוב (קבלה/מס-קבלה בלבד)
        target_charge_ids: Array.isArray(inp.target_charge_ids) ? inp.target_charge_ids.map(Number).filter(n => n > 0).slice(0, 20) : [],
        target_label: String(inp.target_label || '').trim(),
      };
      invChatNext();
    } else if (p.name === 'propose_pay_existing') {
      _icState.mode = 'pay_existing';
      _icState.fields = {
        doc_type: 'tax_invoice_receipt',
        customer_id: inp.customer_id || null,
        customer_name: inp.customer_name || '',
        customer_source: 'existing',
        line_items: [],
        payment_method: inp.payment_method || null,
      };
      invChatStartPayExisting();
    } else if (p.name === 'propose_new_deal') {
      _icState.mode = 'new_deal';
      _icState.fields = {
        doc_type: null,
        customer_id: inp.customer_id || null,
        customer_name: inp.customer_name || '',
        customer_source: 'existing',
        line_items: [],
        payment_method: null,
      };
      _icState.deal = {
        count: Number(inp.count) || 0,
        start_issue: Number(inp.start_issue) || 0,
        size_raw: inp.size_raw || null,
        unit_price: Number(inp.unit_price) || 0,
        price_includes_vat: !!inp.price_includes_vat,
        same_issue: !!inp.same_issue,
        // "בלי מסמך" / "בלי חוזה" — מכבה מראש את הרכיב בכרטיס (אפשר להדליק חזרה ידנית)
        opts: {
          ...(inp.include_proforma === false ? { proforma: false } : {}),
          ...(inp.include_contract === false ? { contract: false } : {}),
        },
      };
      invChatStartNewDeal();
    } else {
      icSayErr('הצעה לא מוכרת: ' + esc(String(p.name || '')));
    }
  } catch (e) {
    icSayErr('שגיאה בפתיחת הכרטיס: ' + esc(String(e && e.message || e)));
  }
}

/* ---------- סגירת מעגל: תוצאת הכרטיס חוזרת לסוכן ----------
   עטיפת המאשרים/המבטל של צ'אט החשבוניות (בלי לגעת בקוד הקיים):
   כשהכרטיס נסגר בהצלחה או בוטל — שולחים לסוכן tool_result כדי
   שיאשר בקצרה וימשיך אם נשארו שלבים. כרטיס שנשאר פתוח (הפקה
   נכשלה) לא מדווח — המשתמש מתקן ומנסה שוב. */
function mgrOnPage() { return !!document.getElementById('mgrWrap'); }
async function mgrAfterCard(fnName, reqId) {
  if (!mgrOnPage() || !_mgrState || !_mgrState.pending) return;
  if (_mgrState.pending.kind && _mgrState.pending.kind !== 'invoice') return; // כרטיס אחר (שליחת גזירים) — יש לו מאשרים משלו
  if (reqId && document.getElementById('icCard-' + reqId)) return; // הכרטיס עוד פתוח
  let outcome;
  if (fnName === 'invChatCancel') {
    outcome = 'המשתמש ביטל את הכרטיס — לא בוצע דבר.';
  } else {
    outcome = 'המשתמש אישר והפעולה בוצעה.';
    try {
      const { data } = await db.from('invoice_requests')
        .select('status,icount_doc_number,error_message').eq('id', reqId).single();
      if (data && data.status === 'issued') {
        outcome = 'המשתמש אישר והמסמך הופק' + (data.icount_doc_number ? ' (מספר ' + data.icount_doc_number + ')' : '') + '.';
      } else if (data && data.status === 'error') {
        outcome = 'המשתמש אישר אבל ההפקה נכשלה: ' + String(data.error_message || 'שגיאה').slice(0, 200);
      }
    } catch (e) { }
    // עסקת פרסומים: סיכום האמת ממאשר הכרטיס — מה הוקם בפועל (חוזה/מודעות/מסמך)
    if (fnName === 'invChatNewDealApprove' && window._icLastNewDealSummary) {
      outcome = 'המשתמש אישר. הוקם בפועל: ' + window._icLastNewDealSummary + '. דווח למנהל בדיוק את זה — אל תניח מעבר לכך.';
      window._icLastNewDealSummary = null;
    }
  }
  const id = _mgrState.pending.tool_use_id;
  _mgrState.pending = null;
  _mgrState.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: outcome }] });
  await mgrCallAgent();
}
(function () {
  ['invChatApprove', 'invChatPayApprove', 'invChatNewDealApprove', 'invChatCancel'].forEach(name => {
    const orig = window[name];
    if (typeof orig !== 'function' || orig._mgrWrapped) return;
    const wrapped = async function () {
      const reqId = (typeof _icState !== 'undefined' && _icState) ? _icState.reqId : null;
      const r = await orig.apply(this, arguments);
      try { await mgrAfterCard(name, reqId); } catch (e) { console.error('mgr resolve', e); }
      return r;
    };
    wrapped._mgrWrapped = true;
    window[name] = wrapped;
  });
})();

/* ---------- שמירת השיחה (המשכיות וביקורת) ---------- */
let _mgrNoUsageCols = false; // המיגרציה 2026-09-22 טרם רצה במופע — שומרים בלי עמודות השימוש
async function mgrSaveChat() {
  try {
    if (!_mgrState || !_mgrState.messages.length) return;
    if (!_mgrState.title) _mgrState.title = (_mgrState.lastUserText || 'שיחה').slice(0, 80);
    const rec = { user_id: profile.id, title: _mgrState.title, messages: _mgrState.messages, updated_at: new Date().toISOString() };
    if (!_mgrNoUsageCols) {
      rec.input_tokens = Math.round(_mgrState.usage.input);
      rec.output_tokens = Math.round(_mgrState.usage.output);
      if (_mgrState.model) rec.model = _mgrState.model;
    }
    const write = (r) => _mgrState.chatId
      ? db.from('agent_chats').update(r).eq('id', _mgrState.chatId).select('id').single()
      : db.from('agent_chats').insert(r).select('id').single();
    let { data, error } = await write(rec);
    if (error && /input_tokens|output_tokens|model/.test(String(error.message))) {
      _mgrNoUsageCols = true;
      delete rec.input_tokens; delete rec.output_tokens; delete rec.model;
      ({ data, error } = await write(rec));
    }
    if (error) throw error;
    if (data && !_mgrState.chatId) _mgrState.chatId = data.id;
  } catch (e) { console.error('mgr save chat', e); }
}

/* ---------- שיחות אחרונות — המשך שיחה שמורה ---------- */
async function mgrShowChats() {
  try {
    const { data } = await db.from('agent_chats').select('id,title,updated_at')
      .order('updated_at', { ascending: false }).limit(10);
    if (!data || !data.length) { icSay('אין שיחות שמורות עדיין.'); return; }
    icSay('שיחות אחרונות — לחיצה ממשיכה מאיפה שהפסקת:' +
      '<div class="ic-choices">' +
      data.map(c => `<button class="btn btn-sm btn-ghost" onclick="mgrLoadChat(${c.id})">${esc(String(c.title || 'שיחה').slice(0, 40))} <span class="muted">· ${heDate(c.updated_at)}</span></button>`).join('') +
      '</div>');
  } catch (e) { icSayErr('שגיאה בטעינת השיחות'); }
}
async function mgrLoadChat(id) {
  try {
    // select('*') בכוונה — עמודות השימוש אולי עוד לא קיימות במופע
    const { data, error } = await db.from('agent_chats').select('*').eq('id', id).single();
    if (error || !data) throw error || new Error('לא נמצאה');
    mgrResetState();
    _mgrState.chatId = data.id;
    _mgrState.title = data.title || null;
    _mgrState.messages = Array.isArray(data.messages) ? data.messages : [];
    _mgrState.usage = { input: Number(data.input_tokens) || 0, output: Number(data.output_tokens) || 0 };
    _mgrState.model = data.model || null;
    const log = document.getElementById('icLog');
    if (log) log.innerHTML = '';
    icSay('⤴ ממשיכים את השיחה: <b>' + esc(String(data.title || '')) + '</b>');
    // שחזור התצוגה מהתמליל — טקסטים בלבד (כרטיסים ישנים לא משוחזרים)
    for (const m of _mgrState.messages) {
      if (m.role === 'user') {
        const t = typeof m.content === 'string' ? m.content
          : (m.content || []).filter(b => b && b.type === 'text').map(b => b.text).join('\n');
        if (t && t.trim()) { icBubble(esc(t), 'ic-msg ic-user'); _mgrState.lastUserText = t; }
      } else if (m.role === 'assistant') {
        const t = (m.content || []).filter(b => b && b.type === 'text').map(b => b.text).join('\n').trim();
        if (t) mgrSayReply(t);
      }
    }
    // הצעה שנשארה פתוחה בסוף השיחה — תיסגר אוטומטית עם ההודעה הבאה
    const last = _mgrState.messages[_mgrState.messages.length - 1];
    const tu = last && last.role === 'assistant' && (last.content || []).find(b => b && b.type === 'tool_use');
    if (tu) {
      _mgrState.pending = { tool_use_id: tu.id, kind: 'restored' };
      icSay('בשיחה הזו נשארה הצעה שלא אושרה — אם היא עדיין רלוונטית, פשוט בקש אותה שוב.');
    }
    document.getElementById('icInput')?.focus();
  } catch (e) { icSayErr('שגיאה בטעינת השיחה'); }
}

/* ---------- כניסה מכרטיס הלקוח: "שאל את הסוכן" (תפריט "עוד") ---------- */
function mgrAskAbout(customerId) {
  const c = (cache.customers || []).find(x => x.id === customerId);
  const name = (c && c.name) || '';
  try { if (typeof ccMenuClose === 'function') ccMenuClose(); } catch (e) { }
  document.getElementById('viewBack')?.classList.remove('open');
  openPage('mgragent');
  // הדף נטען אסינכרונית — ממלאים את השדה כשהוא מופיע
  let tries = 0;
  const fill = () => {
    const inp = document.getElementById('icInput');
    if (inp && document.getElementById('mgrWrap')) { inp.value = 'לגבי הלקוח "' + name + '": '; inp.focus(); }
    else if (++tries < 10) setTimeout(fill, 150);
  };
  setTimeout(fill, 150);
}
(function () {
  const orig = window.openCustomerCard;
  if (typeof orig === 'function' && !orig._mgrWrapped) {
    const wrapped = async function (id) {
      const r = await orig.apply(this, arguments);
      try {
        if (profile && profile.role === 'admin' && mgrAgentOn()) {
          const menu = document.getElementById('ccMoreMenu');
          if (menu && !document.getElementById('mgrAskBtn')) {
            const b = document.createElement('button');
            b.id = 'mgrAskBtn';
            b.className = 'btn';
            b.textContent = '🤖 שאל את הסוכן';
            b.onclick = () => mgrAskAbout(id);
            menu.appendChild(b);
          }
        }
      } catch (e) { }
      return r;
    };
    wrapped._mgrWrapped = true;
    window.openCustomerCard = wrapped;
  }
})();

/* ---------- הזרקה לתפריט (בלי לגעת ב-app.js) ---------- */
function mgrInjectNav() {
  const nav = document.getElementById('sideNav');
  if (!nav || !profile) return;
  const existing = document.getElementById('nav-mgragent');
  const allowed = profile.role === 'admin' && mgrAgentOn();
  if (!allowed) { existing?.remove(); return; }
  if (existing) return;
  const btn = document.createElement('button');
  btn.id = 'nav-mgragent';
  btn.innerHTML = '<span>🤖</span> סוכן המקומון';
  btn.onclick = () => openPage('mgragent');
  const anchor = document.getElementById('nav-invchat') || document.getElementById('nav-billing') || document.getElementById('nav-finhub');
  if (anchor && nav.contains(anchor)) anchor.after(btn);
  else nav.appendChild(btn);
}
(function () {
  const orig = window.refreshCache;
  if (typeof orig === 'function' && !orig._mgrWrapped) {
    const wrapped = async function () {
      const r = await orig.apply(this, arguments);
      try { mgrInjectNav(); } catch (e) { }
      return r;
    };
    wrapped._mgrWrapped = true;
    window.refreshCache = wrapped;
  }
})();

/* ---------- שימוש ועלות (מסך הגדרות) ----------
   תמחור לפי מיליון טוקנים (דולר), לפי המודל שנשמר על כל שיחה.
   input_tokens כבר משוקלל-מטמון בצד השרת, כך שהחישוב פשוט. */
const MGR_PRICES = [
  { re: /fable/i, inp: 10, out: 50 },
  { re: /opus/i, inp: 5, out: 25 },
  { re: /sonnet-4/i, inp: 3, out: 15 },
  { re: /sonnet/i, inp: 2, out: 10 },
  { re: /haiku/i, inp: 1, out: 5 },
];
function mgrPriceFor(model) {
  const hit = MGR_PRICES.find(p => p.re.test(String(model || '')));
  return hit || { inp: 5, out: 25 }; // ברירת מחדל: תמחור Opus
}
async function mgrUsageCalc() {
  const el = document.getElementById('mgrUsageOut');
  if (el) el.textContent = 'מחשב...';
  try {
    const monthStart = today().slice(0, 8) + '01';
    const { data, error } = await db.from('agent_chats')
      .select('input_tokens,output_tokens,model')
      .gte('updated_at', monthStart).limit(1000);
    if (error) throw error;
    let cost = 0, chats = 0;
    (data || []).forEach(r => {
      chats++;
      const p = mgrPriceFor(r.model);
      cost += (Number(r.input_tokens) || 0) / 1e6 * p.inp + (Number(r.output_tokens) || 0) / 1e6 * p.out;
    });
    if (el) el.innerHTML = 'החודש: <b>' + chats + '</b> שיחות · עלות משוערת <b>$' + (Math.round(cost * 100) / 100).toFixed(2) + '</b>' +
      '<span class="muted" style="font-size:.78rem"> (הערכה לפי מחירון ה-API; שיחות מלפני המיגרציה נספרות בלי עלות)</span>';
  } catch (e) {
    if (el) el.innerHTML = /input_tokens|column/.test(String(e && e.message))
      ? 'דורש את מיגרציית 2026-09-22_manager_agent_usage — הרץ אותה ב-SQL Editor'
      : 'שגיאה: ' + esc(String(e && e.message || e));
  }
}
async function mgrNotesSave() {
  const v = ((document.getElementById('mgrNotes') || {}).value || '').trim().slice(0, 2000);
  await run(db.from('settings').upsert({ key: 'manager_agent_notes', value: v }));
  cache.settings.manager_agent_notes = v;
  toast(v ? 'ההוראות הקבועות נשמרו — ייכנסו לתוקף מהפנייה הבאה' : 'ההוראות הקבועות נמחקו');
}

/* ---------- הסיכום השבועי (מסך הגדרות) ---------- */
async function mgrWeeklyToggle(on) {
  await run(db.from('settings').upsert({ key: 'weekly_summary_enabled', value: on ? '1' : '0' }));
  cache.settings.weekly_summary_enabled = on ? '1' : '0';
  toast(on ? 'הסיכום השבועי הופעל — ודא שהנמענים והקרון מוגדרים' : 'הסיכום השבועי כובה');
}
async function mgrWeeklySave() {
  const emails = ((document.getElementById('mgrWkEmails') || {}).value || '').trim();
  const time = ((document.getElementById('mgrWkTime') || {}).value || '').trim() || 'ראשון 08:00';
  await run(db.from('settings').upsert([
    { key: 'weekly_summary_emails', value: emails },
    { key: 'weekly_summary_time', value: time },
  ]));
  cache.settings.weekly_summary_emails = emails;
  cache.settings.weekly_summary_time = time;
  toast('הגדרות הסיכום השבועי נשמרו');
}
async function mgrWeeklyTest(btn) {
  const out = document.getElementById('mgrWkOut');
  if (btn) { btn.disabled = true; btn.textContent = 'שולח...'; }
  if (out) out.textContent = 'אוסף נתונים ושולח (יכול לקחת חצי דקה)...';
  // שומרים קודם את מה שבשדות — שהניסיון ישקף אותם
  try { await mgrWeeklySave(); } catch (e) { }
  const r = await invChatFn('weekly-summary', { force: true });
  if (btn) { btn.disabled = false; btn.textContent = '📨 שלח עכשיו לניסיון'; }
  if (out) out.innerHTML = (r.data && r.data.ok)
    ? '✅ נשלח ל-' + r.data.sent + ' נמענים' + (r.data.had_summary ? ' (כולל תקציר מנהלים)' : ' (בלי תקציר — בדוק ANTHROPIC_API_KEY)')
    : '❌ ' + esc((r.data && r.data.error) || r.errMsg || 'הפונקציה weekly-summary לא פרוסה עדיין');
}

/* ---------- כרטיס במסך ההגדרות (עטיפת Pages.settings) ---------- */
async function mgrToggleSave(on) {
  await run(db.from('settings').upsert({ key: 'manager_agent_enabled', value: on ? '1' : '0' }));
  cache.settings.manager_agent_enabled = on ? '1' : '0';
  mgrInjectNav();
  toast(on ? 'סוכן המקומון הופעל' : 'סוכן המקומון כובה');
}
async function mgrProbe() {
  const el = document.getElementById('mgrProbeOut');
  if (el) el.textContent = 'בודק...';
  const r = await invChatFn('manager-agent', { probe: true });
  const ok = r.data && r.data.ok;
  if (el) el.innerHTML = ok
    ? '✅ הסוכן מחובר (מודל: ' + esc(String(r.data.model || '')) + ')'
    : '❌ ' + esc((r.data && r.data.error) || r.errMsg || 'הפונקציה manager-agent לא פרוסה או שהסוד חסר');
}
(function () {
  const orig = Pages.settings && Pages.settings.render;
  if (orig && !orig._mgrWrapped) {
    const wrapped = async function (el) {
      const r = await orig.apply(this, arguments);
      try {
        const card = document.createElement('div');
        card.className = 'card card-pad';
        card.innerHTML = `
        <b>סוכן המקומון (AI)</b>
        <p class="muted" style="font-size:.82rem">צ'אט סוכן למנהל: שאלות על נתונים (חובות, פרסומים, גיליונות)
        ופעולות כספיות — עם אותם כרטיסי אישור של צ'אט החשבוניות, שום מסמך לא מופק בלי אישור.
        דורש: הרצת המיגרציה 2026-09-17_manager_agent, פריסת פונקציית manager-agent,
        וסוד ANTHROPIC_API_KEY (קיים אם צ'אט החשבוניות עובד). למנהל בלבד.</p>
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
          <input type="checkbox" ${mgrAgentOn() ? 'checked' : ''} onchange="mgrToggleSave(this.checked)" style="width:18px;height:18px">
          סוכן המקומון פעיל (מוסיף "🤖 סוכן המקומון" לתפריט)
        </label>
        <div class="field" style="margin-top:10px"><label>הוראות קבועות לסוכן (נטענות לכל שיחה)</label>
          <textarea id="mgrNotes" rows="3" placeholder='למשל: "תמיד תציע לשלוח גזיר אחרי הפקת חשבונית" · "אצלנו רבע עמוד נקרא גם רבע"'
            style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit">${esc((cache.settings || {}).manager_agent_notes || '')}</textarea>
          <button class="btn btn-sm" style="margin-top:6px" onclick="mgrNotesSave()">שמור הוראות</button></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          <button class="btn btn-sm btn-ghost" onclick="mgrProbe()">🔌 בדיקת חיבור הסוכן</button>
          <button class="btn btn-sm btn-ghost" onclick="mgrUsageCalc()">📊 שימוש ועלות החודש</button>
        </div>
        <div id="mgrProbeOut" class="muted" style="font-size:.83rem;margin-top:6px"></div>
        <div id="mgrUsageOut" class="muted" style="font-size:.83rem;margin-top:4px"></div>
        <div style="border-top:1px solid var(--line);margin-top:12px;padding-top:10px">
          <b>📬 הסיכום השבועי</b>
          <p class="muted" style="font-size:.82rem;margin:4px 0 8px">פעם בשבוע הסוכן שולח מייל: מה נסגר, מצב חובות וחייבים,
          לידים חדשים, מה תקוע בגרפיקה והגיליון הקרוב — עם תקציר מנהלים שהוא כותב בעצמו.
          דורש (חד-פעמי) משימת Cron שעתית ל-weekly-summary ב-Supabase, כמו של דיוור הוועדה.</p>
          <label style="display:flex;gap:8px;align-items:center;cursor:pointer">
            <input type="checkbox" ${String((cache.settings || {}).weekly_summary_enabled || '0') === '1' ? 'checked' : ''}
              onchange="mgrWeeklyToggle(this.checked)" style="width:18px;height:18px">
            הסיכום השבועי פעיל
          </label>
          <div class="grid2" style="margin-top:8px">
            <div class="field"><label>נמענים (מופרד בפסיקים)</label>
              <input id="mgrWkEmails" dir="ltr" placeholder="you@example.com" value="${esc((cache.settings || {}).weekly_summary_emails || '')}"></div>
            <div class="field"><label>מתי (יום + שעה, שעון ישראל)</label>
              <input id="mgrWkTime" placeholder="ראשון 08:00" value="${esc((cache.settings || {}).weekly_summary_time || 'ראשון 08:00')}"></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
            <button class="btn btn-sm" onclick="mgrWeeklySave()">שמור</button>
            <button class="btn btn-sm btn-ghost" onclick="mgrWeeklyTest(this)">📨 שלח עכשיו לניסיון</button>
          </div>
          <div id="mgrWkOut" class="muted" style="font-size:.83rem;margin-top:6px"></div>
        </div>`;
        const anchor = el.querySelector('#activityLog');
        const anchorCard = anchor ? anchor.closest('.card') : null;
        if (anchorCard) el.insertBefore(card, anchorCard); else el.appendChild(card);
      } catch (e) { console.error('mgr settings card', e); }
      return r;
    };
    wrapped._mgrWrapped = true;
    Pages.settings.render = wrapped;
  }
})();

/* חשיפת הלוגיקה הטהורה לבדיקות node (לא פעיל בדפדפן) */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { mgrBuildUserContent, mgrTrimMessages, mgrSplitSuggestions };
}
