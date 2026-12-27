/* ============================================================
   notifications.js — פעמון התראות יזומות
   ------------------------------------------------------------
   מרכז: דדליין מודעות מתקרב/עבר · חוב באיחור · ליד למעקב ·
   ליד שלא טופל X ימים (פיצ'ר #16 — ללא מעקב מתוזמן וללא נגיעה
   ביומן; הסף מ-settings.lead_stale_days, ברירת מחדל 7)
   כל התראת חוב מאפשרת שליחת תזכורת ללקוח כטיוטה (וואטסאפ/מייל)
   ============================================================ */

'use strict';

let _notifItems = [];

async function notifBuild() {
  const role = profile.role, T = today(), items = [];
  const canSales = ['admin', 'sales'].includes(role);
  const mine = (typeof myAgentId === 'function') ? myAgentId() : null;
  let myLeads = [], charges = [], issues = [], proofWait = [];
  const jobs = [];
  jobs.push(db.from('issues').select('id,issue_number,ads_deadline,status')
    .not('status', 'in', '("closed","published")').then(r => issues = r.data || []));
  if (canSales) {
    // מנהל רואה את כל הלידים; סוכן — רק את שלו. (ההשוואה === null אצל מנהל
    // בלי רשומת סוכן השאירה רק לידים ללא סוכן — והתראות על לידים משויכים נעלמו)
    jobs.push(db.from('leads').select('id,name,phone,status,follow_up,agent_id,created_at')
      .not('status', 'in', '("won","lost")').then(r => myLeads = (r.data || []).filter(l => (role === 'sales' && mine != null) ? l.agent_id === mine : true)));
    // פרוף שממתין ללקוח יותר מיום — לסוכן (המודעות שלו) ולמנהל (הכל)
    jobs.push(db.from('ads').select('id,title,customer_id,agent_id,proof_ready_at,created_at,proof_reminders_sent')
      .eq('status', 'proof').is('proof_cust_at', null)
      .then(r => { if (!r.error) proofWait = (r.data || []).filter(a => (role === 'sales' && mine != null) ? a.agent_id === mine : true); }));
    jobs.push(db.from('charges').select('id,customer_id,amount,status,due_date')
      .in('status', ['pending', 'invoiced', 'partial', 'overdue']).then(r => charges = r.data || []));
  }
  // גרפיקה: התור שלה (חדשות + חזרו לתיקון) — הפעמון מתריע על מה שעוד לא ראתה בתור
  let gfxAds = [], gfxOk = [];
  if (role === 'graphics') {
    jobs.push(db.from('ads').select('id,title,proof_round,revision_note,issue_id')
      .eq('status', 'in_graphics').then(r => gfxAds = r.data || []));
    // הלקוח אישר את הפרוף (3 ימים אחרונים) — התזכורת נשארת כל עוד המודעה
    // עוד לא שובצה בעמוד (פרוף / ועדה / מאושרת). לא נעלמת אחרי צפייה.
    const since = new Date(Date.now() - 3 * 86400000).toISOString();
    jobs.push(db.from('ads').select('id,title,status,proof_cust_at,proof_mgmt_at')
      .gte('proof_cust_at', since).in('status', ['proof', 'committee', 'approved'])
      .then(r => gfxOk = r.data || []));
  }
  // אישור מנהל לחשבוניות של סוכן: למנהל — ממתינות לאישור; לסוכן — בקשות שנדחו (7 ימים)
  let apprPending = [], apprRejected = [];
  if (role === 'admin') jobs.push(db.from('invoice_requests').select('id').eq('status', 'pending_approval').then(r => apprPending = r.data || []));
  if (role === 'sales') jobs.push(db.from('invoice_requests').select('id,raw_text,error_message,created_at').eq('status', 'rejected').eq('user_id', profile.id)
    .gte('created_at', new Date(Date.now() - 7 * 86400000).toISOString()).then(r => apprRejected = r.data || []));
  await Promise.all(jobs);
  // שיחות (וואטסאפ ומייל) שבהן הלקוח כתב ועוד לא ענו לו (whatsapp-cloud.js) — גם מונה בתפריט
  if (canSales && typeof waUnanswered === 'function') {
    try {
      const wa = await waUnanswered();
      wa.forEach(c => items.push({ type: 'wa', prio: 0, icon: '💬', text: 'מחכה לתשובה ' + (c.channel === 'email' ? 'במייל' : 'בוואטסאפ') + ' — ' + (c.name || c.email || 'מספר לא מזוהה'),
        sub: esc(String(c.last.content || '').slice(0, 80)), onclick: c.open || "openPage('whatsapp')" }));
      if (typeof waBadgeRefresh === 'function') waBadgeRefresh(wa);
    } catch (e) { }
  }
  if (apprPending.length) items.push({ type: 'invappr', prio: 0, icon: '📨', text: apprPending.length + ' מסמכים ממתינים לאישורך', sub: 'בקשות סוכנים — לחץ לאישור', onclick: 'invApprovalsOpen()' });
  apprRejected.forEach(r => items.push({ type: 'invrej', prio: 1, icon: '✕', text: 'נדחתה: ' + (r.raw_text || 'בקשת חשבונית'), sub: r.error_message || '' }));
  if (gfxAds.length && typeof gfxSeenKey === 'function') {
    const seen = new Set(gfxSeenLoad());
    gfxAds.filter(a => !seen.has(gfxSeenKey(a))).forEach(a => items.push(a.revision_note
      ? { type: 'gfx', prio: 0, icon: '✎', text: 'חזרה לתיקון — ' + (a.title || 'מודעה'), sub: a.revision_note, onclick: "openPage('graphics')" }
      : { type: 'gfx', prio: 0, icon: '🎨', text: 'מודעה חדשה בתור — ' + (a.title || 'מודעה'), sub: 'לחצי לפתיחת תור הגרפיקה', onclick: "openPage('graphics')" }));
  }
  gfxOk.forEach(a => items.push({ type: 'gfxok', prio: 1, icon: '👍', text: 'הלקוח אישר את הפרוף — ' + (a.title || 'מודעה'),
    sub: a.status === 'proof' ? 'ממתין לאישור הנהלה' : 'אושר סופית · ממתין לשיבוץ', onclick: "openPage('graphics')" }));
  proofWait.forEach(a => {
    const t = Date.parse(a.proof_ready_at || a.created_at) || 0;
    const hrs = Math.floor((Date.now() - t) / 3600000);
    if (!t || hrs < 24) return;
    const n = Number(a.proof_reminders_sent) || 0;
    items.push({ type: 'proofwait', prio: 1, icon: '⏳', text: 'פרוף ממתין לאישור הלקוח ' + (hrs >= 48 ? Math.floor(hrs / 24) + ' ימים' : 'יותר מיום') + ' — ' + (nameOf('customers', a.customer_id) || a.title || 'מודעה'),
      sub: (a.title || '') + (n ? ' · נשלחו ' + n + ' תזכורות במייל' : '') + ' · כדאי להתקשר', onclick: 'openAdCard(' + a.id + ')' });
  });
  const leads = myLeads.filter(l => l.follow_up && l.follow_up <= T);

  // לידים "רדומים": בלי מעקב מתוזמן, ובלי שום נגיעה (רישום ביומן) X ימים
  let staleLeads = [];
  const staleDays = (() => { const v = Number((cache.settings || {}).lead_stale_days); return Number.isFinite(v) && v > 0 ? v : 7; })();
  try {
    const cands = myLeads.filter(l => !l.follow_up);
    if (cands.length) {
      const cutoff = Date.now() - staleDays * 86400000;
      const lastTouch = {};
      try {
        const notes = await run(db.from('interactions').select('entity_id,created_at')
          .eq('entity_type', 'lead').in('entity_id', cands.map(l => l.id)));
        notes.forEach(n => {
          const t = Date.parse(n.created_at) || 0;
          if (!lastTouch[n.entity_id] || t > lastTouch[n.entity_id]) lastTouch[n.entity_id] = t;
        });
      } catch (e) { /* אין הרשאה/טבלה — ניפול על תאריך היצירה */ }
      staleLeads = cands.map(l => {
        const t = Math.max(Date.parse(l.created_at) || 0, lastTouch[l.id] || 0);
        return { l, days: Math.floor((Date.now() - t) / 86400000), t };
      }).filter(x => x.t && x.t < cutoff);
    }
  } catch (e) { }

  const now = Date.now(), soon = now + 48 * 3600 * 1000;
  issues.forEach(i => {
    if (!i.ads_deadline) return;
    const d = new Date(i.ads_deadline).getTime(); if (isNaN(d)) return;
    if (d >= now && d <= soon) items.push({ type: 'deadline', prio: 1, icon: '⏰', text: 'דדליין מודעות מתקרב — גיליון ' + i.issue_number, sub: heDateTime(i.ads_deadline), onclick: 'openFlatplan(' + i.id + ')' });
    else if (d < now) items.push({ type: 'deadline', prio: 0, icon: '❗', text: 'עבר דדליין מודעות — גיליון ' + i.issue_number, sub: heDateTime(i.ads_deadline), onclick: 'openFlatplan(' + i.id + ')' });
  });
  const byC = {};
  // מקזזים תשלומים חלקיים — אחרת התזכורת (וגם המייל ללקוח) נוקבת בסכום
  // המלא של חיוב ששולם ברובו
  const _overdue = charges.filter(c => c.due_date && c.due_date < T);
  const _payBy = {};
  try {
    if (_overdue.length) {
      // runAllIn: קריאה בודדת נחתכת ב-1000 שורות ו-.in ארוך שובר את ה-URL —
      // קיזוז חלקי חסר ניפח את סכום התזכורת (וגם את המייל שנשלח ללקוח)
      const pays = await runAllIn((f, t) => db.from('payments').select('charge_id,amount').order('id').range(f, t), 'charge_id', _overdue.map(c => c.id));
      (pays || []).forEach(p => { _payBy[p.charge_id] = (_payBy[p.charge_id] || 0) + Number(p.amount || 0); });
    }
  } catch (e) { }
  _overdue.forEach(c => {
    const bal = Number(c.amount || 0) - (_payBy[c.id] || 0);
    if (bal > 0.005) byC[c.customer_id] = (byC[c.customer_id] || 0) + bal;
  });
  Object.entries(byC).forEach(([cid, amt]) => { if (amt > 0) items.push({ type: 'debt', prio: 2, icon: '💰', text: 'חוב באיחור — ' + (nameOf('customers', Number(cid)) || 'לקוח'), sub: money(amt), cid: Number(cid), amt }); });
  leads.forEach(l => items.push({ type: 'lead', prio: 3, icon: '📞', text: 'מעקב ליד — ' + l.name, sub: l.follow_up ? heDate(l.follow_up) : '', onclick: "openPage('leads')" }));
  staleLeads.forEach(x => items.push({ type: 'lead', prio: 4, icon: '🕐', text: 'ליד ללא טיפול ' + x.days + ' ימים — ' + x.l.name, sub: 'קבע מעקב או עדכן סטטוס', onclick: "openPage('leads')" }));

  items.sort((a, b) => a.prio - b.prio);
  return items;
}

async function notifRefresh() {
  if (!document.getElementById('notifBell')) return;
  try { _notifItems = await notifBuild(); } catch (e) { _notifItems = []; }
  const b = document.getElementById('notifCount');
  if (b) { b.textContent = _notifItems.length; b.classList.toggle('hidden', !_notifItems.length); }
}

function _notifMailBtn(cid, amt) {
  const c = (cache.customers || []).find(x => x.id === cid);
  if (!c || !c.email) return '';
  if (typeof _commRender === 'function') {
    return '<button class="btn btn-sm btn-ghost" onclick="notifDebtEmail(' + cid + ',' + Number(amt || 0) + ')">✉️ מייל</button>';
  }
  // מופע בלי מודול התקשורת — נשארים עם mailto (תלוי בתוכנת מייל במחשב)
  const subj = encodeURIComponent('תזכורת יתרת חוב — @@PAPER_NAME@@');
  const body = encodeURIComponent('שלום,\nרצינו להזכיר בעדינות שקיימת יתרת חוב פתוחה של ' + money(amt) + '.\nנשמח להסדרה בהקדם. תודה רבה!\n@@PAPER_NAME@@');
  return '<a class="btn btn-sm btn-ghost" href="mailto:' + esc(encodeURIComponent(c.email)) + '?subject=' + subj + '&body=' + body + '">✉️ מייל</a>';
}

/* פותח את חלון "שליחת הודעה" של המערכת (send-email + תיעוד בציר הזמן)
   עם תבנית תזכורת תשלום והסכום שבאיחור — לא mailto */
function notifDebtEmail(cid, amt) {
  notifClose();
  _commBalance = Number(amt) || 0;
  _commRender(cid, 'email', 'payment');
}

function notifToggle() {
  const dd = document.getElementById('notifDrop'); if (!dd) return;
  if (!dd.classList.contains('hidden')) { dd.classList.add('hidden'); return; }
  const items = _notifItems || [];
  dd.innerHTML = `<div class="notif-head">התראות (${items.length})</div>` + (items.length ? items.map(it => {
    let actions = '';
    if (it.type === 'debt') actions = `<div class="notif-actions">${(typeof collReminderBtn === 'function' ? collReminderBtn(it.cid, it.amt) : '')}${_notifMailBtn(it.cid, it.amt)}<button class="btn btn-sm btn-ghost" onclick="notifClose();openCustomerCard(${it.cid})">כרטיס</button></div>`;
    const click = it.onclick ? `onclick="notifClose();${it.onclick}"` : '';
    return `<div class="notif-item">
      <div class="notif-row" ${click} style="${it.onclick ? 'cursor:pointer' : ''}">
        <span class="notif-ico">${it.icon}</span>
        <div><div class="notif-text">${esc(it.text)}</div><div class="notif-sub">${it.sub || ''}</div></div>
      </div>${actions}</div>`;
  }).join('') : '<div class="notif-empty">אין התראות פתוחות 👍</div>');
  dd.classList.remove('hidden');
}
function notifClose() { const dd = document.getElementById('notifDrop'); if (dd) dd.classList.add('hidden'); }

async function notifInit() {
  await notifRefresh();
  if (window._notifTimer) clearInterval(window._notifTimer);
  window._notifTimer = setInterval(notifRefresh, 5 * 60 * 1000);
  document.addEventListener('click', e => {
    const bell = document.getElementById('notifBell'), dd = document.getElementById('notifDrop');
    if (dd && !dd.classList.contains('hidden') && !dd.contains(e.target) && bell && !bell.contains(e.target)) dd.classList.add('hidden');
  });
}
