/* ============================================================
leads.js — מודול לידים
------------------------------------------------------------
- הוספת ליד בלחיצת כפתור (שם + טלפון מספיקים) — הזמן נרשם אוטומטית
- קנבן: גרירת ליד בין שלבי המשפך, כל גרירה מתועדת
- לידים ללא שיוך: מאגר משותף שסוכן יכול "לתפוס" לעצמו
- צפייה משותפת: כל סוכן רואה את כל הלידים (כולל של סוכנים אחרים) —
  אבל עורך/גורר רק את שלו; ליד של סוכן אחר נפתח לצפייה בלבד (נאכף גם ב-RLS)
- חסימת כפילות לפי טלפון: אם המספר כבר אצל סוכן אחר — הסוכן לא יכול להזין
- חיפוש לפי טלפון: הקלדת מספר בשורת החיפוש מקפיצה מיד אם יש ליד עם המספר
  (בכל הלידים — כולל של סוכנים אחרים, מאגר וסגורים; מתעלם ממקפים/רווחים/972),
  ואם אין ליד — בודק גם מול לקוחות (RPC ‏check_duplicate_phone)
- סימון כפילות מול לקוחות: ליד שהטלפון שלו קיים אצל לקוח מקבל תג "קיים כלקוח"
  (RPC ‏lead_customer_duplicates — עובד גם כשהסוכן לא רואה את הלקוח ישירות)
- מסע לקוח: פולו-אפ עם תזכורת, ורישום סטטוס מחדש אחרי כל פולו-אפ
- סגירת ליד ללקוח: הנפשת "כל הכבוד" עם גביע ומטבעות זהב
============================================================ */

'use strict';

const LEAD_STAGES = ['new', 'contacted', 'meeting', 'proposal']; // עמודות הקנבן
let _leads = [];
let _leadDups = {}; // lead_id -> { customer_id, customer_name } — כפילות מול לקוח קיים
let _leadsView = localStorage.getItem('leads_view') || 'kanban'; // kanban / table

/* ---------- עזרי תפקיד ---------- */
function isAdmin() { return profile.role === 'admin'; }
function isSales() { return profile.role === 'sales'; }
function myAgentId() {
  const a = cache.agents.find(x => x.profile_id === profile.id);
  return a ? a.id : null;
}
/* צפייה משותפת: סוכן יכול לפעול רק על ליד שלו; ליד של סוכן אחר — צפייה בלבד
   (ליד מהמאגר נתפס דרך "תפוס ליד", לא בעריכה ישירה) */
function leadEditable(l) { return isAdmin() || !isSales() || l.agent_id === myAgentId(); }
/* תג כפילות מול לקוח קיים */
function leadDupTag(l) {
  const d = _leadDups[l.id];
  return d ? `<span class="pill amber" title="הטלפון של הליד קיים אצל לקוח במערכת">👥 קיים כלקוח: ${esc(d.customer_name)}</span>` : '';
}

Pages.leads = {
  render: async (el) => {
    // צפייה משותפת: כולם רואים את כל הלידים; ההגבלה בשרת היא על כתיבה בלבד
    _leads = await runAll((f, t) => db.from('leads').select('*').order('created_at', { ascending: false }).order('id').range(f, t));

    // כפילות מול לקוחות (RPC עם security definer — רואה את כל הלקוחות).
    // אם המיגרציה עוד לא רצה במופע — ממשיכים בשקט בלי תגי כפילות.
    _leadDups = {};
    try {
      const { data } = await db.rpc('lead_customer_duplicates');
      (data || []).forEach(d => _leadDups[d.lead_id] = d);
    } catch (e) { /* הפונקציה עוד לא קיימת במופע הזה */ }

    const scopeBar = isAdmin()
      ? `<select id="leadAgentFilter" onchange="leadsDraw();leadPhoneHitDraw((document.getElementById('leadSearch')?.value||'').trim())">
           <option value="">כל הסוכנים</option>
           <option value="__none__">— ללא שיוך (מאגר) —</option>
           ${agentFilterOptions('', _leads.map(l => l.agent_id))}
         </select>`
      : `<select id="leadScope" onchange="leadsDraw();leadPhoneHitDraw((document.getElementById('leadSearch')?.value||'').trim())">
           <option value="mine">הלידים שלי</option>
           <option value="pool">מאגר ללא שיוך</option>
           <option value="mine_pool">שלי + מאגר</option>
           <option value="all">👁 כל הלידים (צפייה משותפת)</option>
         </select>`;

    el.innerHTML = `
      <div class="page-head">
        <h2>לידים</h2>
        <div class="actions">
          <input type="file" id="leadImportFile" class="hidden" accept=".xlsx,.xls,.csv" onchange="leadsImport()">
          <button class="btn btn-ghost btn-sm" onclick="document.getElementById('leadImportFile').click()">⬆ ייבוא מאקסל</button>
          ${isAdmin() ? `<button class="btn btn-ghost btn-sm" onclick="leadsCustCleanup()" title="לידים שהטלפון או השם שלהם כבר קיימים אצל לקוח או בליד אחר">🧹 לידים כפולים</button>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="leadsSwitchView()">
            ${_leadsView === 'kanban' ? '☰ תצוגת טבלה' : '▦ תצוגת קנבן'}</button>
          <button class="btn" onclick="leadQuickAdd()">+ ליד חדש</button>
        </div>
      </div>
      <div class="filter-bar">
        <input id="leadSearch" placeholder="חיפוש..." oninput="leadsDraw();leadPhoneHitDraw(this.value.trim())" style="min-width:200px">
        ${scopeBar}
        <select id="leadShowClosed" onchange="leadsDraw();leadPhoneHitDraw((document.getElementById('leadSearch')?.value||'').trim())">
          <option value="open">פתוחים בלבד</option>
          <option value="all">כולל סגורים</option>
        </select>
      </div>
      <div id="leadPhoneHit"></div>
      <div id="leadDelReqs"></div>
      <div id="leadsArea"></div>`;
    emuEnsureStyles(); // סגנונות הכרטיסים (תפיסה/מאגר/צפייה-בלבד) כבר ברינדור
    leadsDraw();
    if (isAdmin() && typeof leadRenderDelReqs === 'function') leadRenderDelReqs();
  }
};

function leadsSwitchView() {
  _leadsView = _leadsView === 'kanban' ? 'table' : 'kanban';
  localStorage.setItem('leads_view', _leadsView);
  openPage('leads');
}

/* סינון לפי חיפוש, היקף (סוכן/מאגר), ומצב פתוח/סגור */
function leadsFiltered() {
  const term = (document.getElementById('leadSearch')?.value || '').trim();
  const termDigits = leadSearchDigits(term);
  const showClosed = (document.getElementById('leadShowClosed')?.value || 'open') === 'all';

  let scopeMatch = () => true;
  if (isAdmin()) {
    const agent = document.getElementById('leadAgentFilter')?.value || '';
    if (agent === '__none__') scopeMatch = l => l.agent_id == null;
    else if (agent) scopeMatch = l => l.agent_id === Number(agent);
  } else {
    const scope = document.getElementById('leadScope')?.value || 'mine';
    const mine = myAgentId();
    if (scope === 'pool') scopeMatch = l => l.agent_id == null;
    else if (scope === 'mine') scopeMatch = l => l.agent_id === mine;
    else if (scope === 'all') scopeMatch = () => true; // צפייה משותפת — כולל של סוכנים אחרים
    else scopeMatch = l => l.agent_id === mine || l.agent_id == null; // mine_pool
  }

  return _leads.filter(l =>
    (isAdmin() || !l.pending_delete) &&
    (showClosed || !['won', 'lost'].includes(l.status)) &&
    scopeMatch(l) &&
    (!term || [l.name, l.phone, l.email, l.field, l.interest, l.notes].some(v => (v || '').includes(term)) ||
      (termDigits && normPhone(l.phone).includes(termDigits))));
}

/* ---------- חיפוש לפי טלפון: מקפיץ אם קיים ליד עם המספר ----------
   מחפש בכל הלידים (לא רק בהיקף/פתוחים שבסינון), כי המטרה לדעת אם המספר כבר במערכת */
function leadSearchDigits(term) {
  // נחשב "טלפון" רק אם יש לפחות 7 ספרות ואין אותיות
  if (!term || /[^\d\s\-+().]/.test(term)) return '';
  const d = normPhone(term);
  return d.length >= 7 ? d : '';
}
let _leadPhoneSeq = 0;
async function leadPhoneHitDraw(term) {
  const box = document.getElementById('leadPhoneHit');
  if (!box) return;
  const digits = leadSearchDigits(term);
  const agentName = id => (cache.agents.find(a => a.id === id) || {}).name;
  if (!digits) { box.innerHTML = leadNameHitHtml(term, agentName); return; }
  const hits = _leads.filter(l => (isAdmin() || !l.pending_delete) && normPhone(l.phone).includes(digits)).slice(0, 5);
  const banner = (cls, html) => `<div class="card" style="margin:8px 0;padding:10px 14px;border-inline-start:4px solid var(--${cls === 'found' ? 'danger' : 'brand'})">${html}</div>`;
  if (hits.length) {
    box.innerHTML = banner('found', `<b>📞 נמצא${hits.length > 1 ? 'ו ' + hits.length + ' לידים' : ' ליד'} עם המספר הזה:</b>` +
      hits.map(l => {
        const owner = l.agent_id ? (agentName(l.agent_id) || 'סוכן אחר') : 'מאגר ללא שיוך';
        return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
          <b>${esc(l.name)}</b> · <span dir="ltr">${esc(l.phone)}</span> · ${esc(owner)} · ${pill('lead', l.status)} ${leadDupTag(l)}
          <button class="btn btn-sm" onclick="openLeadCard(${l.id})">פתח</button></div>`;
      }).join(''));
    return;
  }
  // אין ליד — בדיקה מול לקוחות (רק למספר מלא, כדי לא להציף את השרת בכל הקשה)
  if (digits.length < 9) { box.innerHTML = banner('no', '🔍 אין ליד עם המספר הזה (עד כה)'); return; }
  const seq = ++_leadPhoneSeq;
  box.innerHTML = banner('no', '🔍 אין ליד עם המספר הזה · בודק מול לקוחות...');
  let dup = null;
  try {
    // שולחים גם כפי שהוקלד וגם מנורמל — לא ידוע באיזה פורמט הטלפון שמור אצל הלקוח
    const variants = [...new Set([term, digits])];
    const res = await Promise.all(variants.map(v => db.rpc('check_duplicate_phone', { p_phone: v })));
    dup = res.flatMap(r => r.data || []).find(d => d.kind !== 'lead') || null;
  } catch (e) { /* בלי בדיקת לקוחות */ }
  if (seq !== _leadPhoneSeq || document.getElementById('leadSearch')?.value.trim() !== term) return;
  box.innerHTML = dup
    ? banner('found', `👥 אין ליד עם המספר — אבל הוא קיים <b>כלקוח</b>: "${esc(dup.name)}"${dup.mine ? ' (אצלך)' : ''}`)
    : banner('no', '✅ המספר לא קיים במערכת — אין ליד ואין לקוח עם המספר הזה');
}

/* חיפוש לפי שם: אם יש לידים בשם הזה שלא מוצגים בתצוגה הנוכחית
   (של סוכן אחר, במאגר, או סגורים) — מראים איפה הם, כדי ש"כבר קיים" לא יישאר בלי תשובה */
function leadNameHitHtml(term, agentName) {
  const t = (term || '').trim();
  if (t.length < 2) return '';
  const shown = new Set(leadsFiltered().map(l => l.id));
  const hidden = _leads.filter(l => (isAdmin() || !l.pending_delete) && !shown.has(l.id) && (l.name || '').includes(t)).slice(0, 8);
  if (!hidden.length) return '';
  const mine = myAgentId();
  return `<div class="card" style="margin:8px 0;padding:10px 14px;border-inline-start:4px solid var(--brand)">
    <b>🔎 נמצא${hidden.length > 1 ? 'ו ' + hidden.length + ' לידים' : ' ליד'} בשם הזה שלא מוצג${hidden.length > 1 ? 'ים' : ''} כאן:</b>` +
    hidden.map(l => {
      const owner = l.agent_id ? (l.agent_id === mine ? 'אצלך' : 'אצל ' + (agentName(l.agent_id) || 'סוכן אחר')) : 'במאגר ללא שיוך';
      const closed = ['won', 'lost'].includes(l.status) ? ' · סגור' : '';
      return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
        <b>${esc(l.name)}</b>${l.phone ? ` · <span dir="ltr">${esc(l.phone)}</span>` : ''} · ${esc(owner)}${closed} · ${pill('lead', l.status)}
        <button class="btn btn-sm" onclick="openLeadCard(${l.id})">פתח</button></div>`;
    }).join('') + `</div>`;
}

function leadsDraw() {
  const area = document.getElementById('leadsArea');
  const rows = leadsFiltered();
  if (_leadsView === 'table') { leadsDrawTable(area, rows); return; }

  /* --- קנבן --- */
  const showClosed = (document.getElementById('leadShowClosed')?.value || 'open') === 'all';
  const cols = showClosed ? [...LEAD_STAGES, 'won', 'lost'] : LEAD_STAGES;
  area.innerHTML = `<div class="kanban">` + cols.map(stage => {
    const items = rows.filter(l => l.status === stage);
    return `<div class="kanban-col" data-stage="${stage}"
        ondragover="event.preventDefault();this.classList.add('drag-over')"
        ondragleave="this.classList.remove('drag-over')"
        ondrop="leadDrop(event, '${stage}')">
        <h4>${STATUS.lead[stage][0]} <span class="muted">${items.length}</span></h4>
        <div class="cards">` +
      items.map(l => {
        const overdue = l.follow_up && l.follow_up <= today() && !['won', 'lost'].includes(l.status);
        const unassigned = l.agent_id == null;
        const canDrag = leadEditable(l); // ליד של סוכן אחר — לא נגרר (צפייה בלבד)
        return `<div class="kanban-card ${overdue ? 'overdue' : ''} ${unassigned ? 'pool' : ''} ${canDrag ? '' : 'shared-view'}" draggable="${canDrag}"
            ondragstart="event.dataTransfer.setData('text/plain','${l.id}')"
            onclick="openLeadCard(${l.id})">
            <div class="kc-name">${l.temperature ? tempDot(l.temperature) : ''}${esc(l.name)}</div>
            <div class="kc-meta">
              ${l.phone ? `<span dir="ltr">${esc(l.phone)}</span> · ` : ''}${esc(nameOf('agents', l.agent_id)) || '<b style="color:var(--danger,@@COLOR_GRAD@@)">ללא שיוך</b>'}
              ${l.follow_up ? `<br>מעקב: <b ${overdue ? 'style="color:var(--danger)"' : ''}>${heDate(l.follow_up)}${l.follow_up_time ? ' ' + l.follow_up_time.slice(0, 5) : ''}</b>` : ''}
            </div>
            ${leadDupTag(l) ? `<div style="margin-top:6px">${leadDupTag(l)}</div>` : ''}
            ${unassigned && isSales() ? `<button class="btn btn-sm claim-btn" onclick="event.stopPropagation();leadClaim(${l.id})">🎯 תפוס ליד</button>` : ''}
          </div>`;
      }).join('') + `</div></div>`;
  }).join('') + `</div>`;
}

function leadsDrawTable(area, rows) {
  renderTable(area, rows, [
    { h: 'שם', f: r => esc(r.name) + (leadDupTag(r) ? ' ' + leadDupTag(r) : '') },
    { h: 'טלפון', f: r => `<span dir="ltr">${esc(r.phone)}</span>` },
    { h: 'מקור', f: r => esc(r.source) },
    { h: 'סוכן', f: r => esc(nameOf('agents', r.agent_id)) || '<span class="pill amber">ללא שיוך</span>' },
    { h: 'מעקב הבא', f: r => r.follow_up && r.follow_up <= today() && !['won', 'lost'].includes(r.status) ? `<span class="pill red">${heDate(r.follow_up)}</span>` : heDate(r.follow_up) },
    { h: 'נוצר', f: r => heDateTime(r.created_at) },
    { h: 'סטטוס', f: r => pill('lead', r.status) },
    { h: '', f: r => (r.agent_id == null && isSales()) ? `<button class="btn btn-sm claim-btn" onclick="event.stopPropagation();leadClaim(${r.id})">🎯 תפוס</button>` : '' },
  ], { onRow: r => openLeadCard(r.id), empty: 'אין לידים' });
}

/* --- תפיסת ליד מהמאגר (אטומי בשרת — מונע שני סוכנים על אותו ליד) --- */
async function leadClaim(id) {
  try {
    // ליד במאגר שהשם שלו כבר קיים אצל סוכן אחר ("בוטיק ברמה", 24.12.2026) — לא נתפס פעמיים
    const _l = _leads.find(x => x.id === id);
    if (_l && _l.name) { await leadIsCustomerGuard(_l.name); await crossAgentGuard({ name: _l.name }, 'ליד', id); }
    await run(db.rpc('claim_lead', { p_lead_id: id }));
    await addInteraction('lead', id, 'הליד נתפס על ידי הסוכן');
    const l = _leads.find(x => x.id === id);
    if (l) l.agent_id = myAgentId();
    toast('🎯 הליד נתפס — הוא שלך עכשיו');
    document.getElementById('viewBack')?.classList.remove('open');
    openPage('leads');
  } catch (e) { /* השגיאה כבר הוצגה ב-run (למשל: כבר נתפס) */ }
}

/* --- גרירה בקנבן: עדכון סטטוס + תיעוד אוטומטי --- */
async function leadDrop(ev, stage) {
  ev.preventDefault();
  ev.currentTarget.classList.remove('drag-over');
  const id = Number(ev.dataTransfer.getData('text/plain'));
  const lead = _leads.find(l => l.id === id);
  if (!lead || lead.status === stage) return;
  if (!leadEditable(lead)) { toast(lead.agent_id == null ? 'ליד מהמאגר — קודם "תפוס ליד"' : 'ליד של סוכן אחר — צפייה בלבד', true); return; }
  if (stage === 'lost') { leadMarkLost(id); return; } // אבוד — דורש סיבה
  if (stage === 'won') { leadConvert(id); return; }   // נסגר — המרה ללקוח + חגיגה
  const from = STATUS.lead[lead.status][0], to = STATUS.lead[stage][0];
  await run(db.from('leads').update({ status: stage }).eq('id', id));
  await addInteraction('lead', id, `סטטוס שונה: ${from} ← ${to}`);
  lead.status = stage;
  leadsDraw();
}

/* --- הוספה מהירה: שם + טלפון, השאר אופציונלי --- */
function LEAD_FIELDS() {
  return [
    { type: 'section', label: 'זיהוי' },
    { name: 'name', label: 'שם', required: true, type: 'text-suggestions', getSuggestions: leadSimilarNames },
    { name: 'contact_person', label: 'איש קשר' },
    { name: 'contact_role', label: 'תפקיד איש הקשר' },
    { name: 'phone', label: 'טלפון', dir: 'ltr' },
    { name: 'whatsapp', label: 'וואטסאפ / טלפון נוסף', dir: 'ltr' },
    { name: 'email', label: 'אימייל', dir: 'ltr' },
    { name: 'city', label: 'יישוב' },
    { name: 'field', label: 'תחום העסק' },
    { name: 'source', label: 'מקור', type: 'select', options: LEAD_SOURCES.map(s => ({ v: s, t: s })) },
    { name: 'source_detail', label: 'פרטי מקור (מי הפנה / איזו פנייה)' },
    { type: 'section', label: 'הצורך' },
    { name: 'interest', label: 'מה מעניין אותו' },
    { name: 'ad_size_id', label: 'גודל מודעה מבוקש', type: 'select', options: 'priceList' },
    { name: 'deal_type', label: 'סוג עסקה', type: 'select', options: [{ v: 'oneoff', t: 'חד-פעמי' }, { v: 'recurring', t: 'חוזה מתמשך' }] },
    { name: 'target_issue_id', label: 'גיליון יעד', type: 'select', options: 'issues' },
    { name: 'est_value', label: 'פוטנציאל כספי משוער (₪)', type: 'number' },
    { name: 'competitor', label: 'מפרסם היום אצל' },
    { type: 'section', label: 'מעקב' },
    { name: 'agent_id', label: 'סוכן מטפל (ריק = מאגר ללא שיוך)', type: 'select', options: 'agents' },
    { name: 'temperature', label: 'דרגת חום', type: 'select', options: [{ v: 'hot', t: '🔥 חם' }, { v: 'warm', t: 'פושר' }, { v: 'cold', t: 'קר' }] },
    { name: 'follow_up', label: 'תאריך מעקב הבא', type: 'date' },
    { name: 'follow_up_time', label: 'שעת מעקב (לתזכורת)', type: 'time' },
    { name: 'followup_method', label: 'אמצעי המעקב הבא', type: 'select', options: [{ v: 'call', t: 'טלפון' }, { v: 'whatsapp', t: 'וואטסאפ' }, { v: 'meeting', t: 'פגישה' }] },
    { type: 'section', label: 'סגירה והערות' },
    { name: 'objection', label: 'חסם / התנגדות עיקרית' },
    { name: 'reopen_date', label: 'תאריך לחזור אליו', type: 'date' },
    { name: 'notes', label: 'הערות', type: 'textarea' },
  ];
}

function tempDot(t) {
  const c = t === 'hot' ? '@@COLOR_GRAD@@' : t === 'warm' ? '#d35400' : '@@COLOR_BRAND@@';
  const lbl = t === 'hot' ? 'חם' : t === 'warm' ? 'פושר' : 'קר';
  return `<span title="${lbl}" style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${c};margin-left:6px;vertical-align:middle"></span>`;
}

/* --- זיהוי שם דומה: מילים משמעותיות משותפות ("רהיטי קחטן" ↔ "קחטן") --- */
const NAME_STOPWORDS = new Set(['בעמ', 'חברת', 'חברה', 'קבוצת', 'ושות', 'של', 'את', 'בית', 'חנות', 'רשת', 'משרד', 'מרכז', 'סטודיו', 'שיווק', 'הפקות', 'שירותי', 'ltd', 'inc']);
function leadNameWords(name) {
  return String(name || '').toLowerCase()
    .replace(/["'״׳`.,\-–()/\\]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 3 && !NAME_STOPWORDS.has(w));
}
/* לקוחות שמילה בשמם משותפת — מכל הסוכנים (RPC ‏customers_matching_words עוקף
   את ה-RLS ומחזיר רק שם+סוכן). אם המיגרציה עוד לא רצה במופע — רק הלקוחות הגלויים */
async function customersMatchingWords(words) {
  if (!words.length) return [];
  const agentName = id => (cache.agents.find(a => a.id === id) || {}).name;
  try {
    const { data, error } = await db.rpc('customers_matching_words', { p_words: words });
    if (error) throw error;
    return (data || []).map(r => ({ name: r.customer_name, agent: r.agent_name }));
  } catch (e) {
    const set = new Set(words);
    return (cache.customers || []).filter(c => leadNameWords(c.name).some(w => set.has(w)))
      .map(c => ({ name: c.name, agent: agentName(c.agent_id) }));
  }
}
/* בונה פונקציית חיפוש לרשימת שמות (קריאה אחת לשרת גם בייבוא של מאות שורות):
   name -> שורות התראה על לידים/לקוחות עם מילה משותפת בשם */
/* "שם דומה או חלקי" (8.12.2026, ליד "ורפא ירפא" מול "רפא ירפא" עבר בלי התראה):
   מילה משותפת אחת מספיקה (שם חלקי), ו-ו' החיבור בתחילת מילה לא משנה ("ורפא" = "רפא");
   במילים של 4+ אותיות גם אות אחת שונה/חסרה/עודפת נחשבת דומה. */
function _nameWordNorm(w) { return (w.length > 3 && w[0] === 'ו') ? w.slice(1) : w; }
function _nameWordNear(a, b) {
  a = _nameWordNorm(a); b = _nameWordNorm(b);
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  // מרחק עריכה ≤ 1
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}
/* common: מילים נפוצות (מופיעות בשמות רבים — "קורס", "סטודיו"...) לא נחשבות לבד
   (23.12.2026: "שרי רוזנטל קורס איפור" התריע על כל ליד עם "קורס"). */
function _nameSimilar(a, b, common) {
  const ok = w => !common || !common.has(_nameWordNorm(w));
  const x = leadNameWords(a).filter(ok), y = leadNameWords(b).filter(ok);
  return x.some(w => y.some(v => _nameWordNear(w, v)));
}
/* מילים שמופיעות ב-4 שמות שונים ומעלה ברשימה — נפוצות מכדי להעיד על אותו עסק */
function _nameCommonWords(names) {
  const cnt = {};
  (names || []).forEach(n => new Set(leadNameWords(n).map(_nameWordNorm)).forEach(w => { cnt[w] = (cnt[w] || 0) + 1; }));
  return new Set(Object.keys(cnt).filter(w => cnt[w] >= 4));
}
async function similarNamesFinder(names, leads) {
  const baseWords = [...new Set(names.flatMap(leadNameWords))];
  const allWords = [...new Set(baseWords.flatMap(w => [w, _nameWordNorm(w), 'ו' + _nameWordNorm(w)]))];
  const customers = await customersMatchingWords(allWords);
  const agentName = id => (cache.agents.find(a => a.id === id) || {}).name;
  // בלי רשימה מועברת — מהמסד: כל הלידים (גם סגורים, גם של סוכנים אחרים) עם מילה דומה
  let pool = leads || null;
  if (!pool) {
    pool = (_leads || []).slice();
    try {
      const ws = [...new Set(baseWords.map(_nameWordNorm))].filter(w => !/[,()%*]/.test(w)).slice(0, 8);
      if (ws.length) {
        const { data } = await db.from('leads').select('id,name,phone,agent_id,status').or(ws.map(w => 'name.ilike.%' + w + '%').join(',')).limit(300);
        const seen = new Set(pool.map(l => l.id));
        (data || []).forEach(l => { if (!seen.has(l.id)) pool.push(l); });
      }
    } catch (e) { }
  }
  const common = _nameCommonWords([...(pool || []).map(l => l.name), ...customers.map(c => c.name), ...(_leads || []).map(l => l.name)]);
  return name => {
    if (!leadNameWords(name).length) return [];
    const hit = n => _nameSimilar(n, name, common);
    const out = [];
    // לידים — צפייה משותפת, כולל של סוכנים אחרים, של המאגר וסגורים
    (pool || []).filter(l => hit(l.name)).slice(0, 5).forEach(l => {
      const owner = l.agent_id ? (agentName(l.agent_id) || 'סוכן אחר') : 'מאגר ללא שיוך';
      out.push(`• ליד "${l.name}"${l.phone ? ' · ' + l.phone : ''} · ${owner} · ${STATUS.lead[l.status]?.[0] || l.status}`);
    });
    customers.filter(c => hit(c.name)).slice(0, 5).forEach(c => {
      out.push(`• לקוח "${c.name}"${c.agent ? ' · ' + c.agent : ''}`);
    });
    return out;
  };
}
/* שם זהה (אותן מילים, בלי בע"מ/חברת וכו') ללקוח או לליד של סוכן אחר.
   מחזיר { kind, name, agent } של ההתאמה הראשונה, או null. */
function _sameNameWords(a, b) {
  const x = leadNameWords(a), y = new Set(leadNameWords(b));
  return x.length > 0 && x.length === y.size && x.every(w => y.has(w));
}
/* "אותו עסק" לפי שם: זהה, או שאחד השמות מוכל כולו בשני — "דרך צדיקים" ב"דרך צדיקים
   נסיעות לאומן" (התגלה 19.11.2026: ליד עבר כי השם לא היה זהה בדיוק). הכלה רק כשהשם
   הקצר הוא לפחות 2 מילים משמעותיות, כדי שלקוח בשם של מילה אחת לא יחסום כל ליד עם המילה. */
function _nameStrongMatch(a, b) {
  if (_sameNameWords(a, b)) return true;
  const x = [...new Set(leadNameWords(a))], y = [...new Set(leadNameWords(b))];
  const [small, big] = x.length <= y.length ? [x, new Set(y)] : [y, new Set(x)];
  return small.length >= 2 && small.every(w => big.has(w));
}
/* לידים/לקוחות עם טלפון "קרוב" (RPC ‏phone_near_matches). בלי המיגרציה — רשימה ריקה */
async function leadPhoneNear(phone) {
  try {
    const { data, error } = await db.rpc('phone_near_matches', { p_phone: phone });
    return error ? [] : (data || []);
  } catch (e) { return []; }
}
/* לקוח באותו שם (זהה או מוכל) — של כל סוכן (כולל שלי). מחזיר { name, agent } או null */
async function customerSameName(name) {
  const words = leadNameWords(name);
  if (!words.length) return null;
  const c = (await customersMatchingWords(words)).find(x => _nameStrongMatch(x.name, name));
  return c ? { name: c.name, agent: c.agent || '' } : null;
}
/* מפתח שם להשוואה מהירה ברשימות גדולות — סט המילים, ממוין */
function leadNameKey(n) { return leadNameWords(n).sort().join(' '); }
async function otherAgentSameName(name, excludeLeadId) {
  const words = leadNameWords(name);
  if (!words.length) return null;
  const me = myAgentId();
  const myName = me ? (cache.agents.find(a => a.id === me) || {}).name : null;
  const custs = await customersMatchingWords(words);
  const c = custs.find(x => _nameStrongMatch(x.name, name) && (!myName || x.agent !== myName));
  if (c) return { kind: 'לקוח', name: c.name, agent: c.agent || 'ללא סוכן' };
  try {
    // מועמדים לפי כל המילים (לא רק הארוכה — "הקשר שלנו" לא נמצא כשחיפשו רק "בטלפון")
    const ws = [...new Set(words)].slice(0, 8).filter(w => !/[,()%*]/.test(w));
    const { data } = await db.from('leads').select('id,name,agent_id,status').or(ws.map(w => 'name.ilike.%' + w + '%').join(',')).limit(300);
    const l = (data || []).find(x => x.id !== excludeLeadId && !['won', 'lost'].includes(x.status) && x.agent_id !== me && _nameStrongMatch(x.name, name));
    if (l) return { kind: 'ליד', name: l.name, agent: l.agent_id ? ((cache.agents.find(a => a.id === l.agent_id) || {}).name || 'סוכן אחר') : 'מאגר ללא שיוך' };
  } catch (e) { /* בלי לידים — רק בדיקת לקוחות */ }
  return null;
}
/* "כבר לקוח במערכת" (שם זהה/מוכל, של כל סוכן — גם שלי): סוכן — חסימה; מנהל — אישור.
   משותף לליד חדש, עריכת שם ותפיסה מהמאגר. */
async function leadIsCustomerGuard(name) {
  const c = await customerSameName(name);
  if (!c) return;
  if (isSales()) { showOops(`"${esc(c.name)}" כבר לקוח במערכת${c.agent ? ' (אצל ' + esc(c.agent) + ')' : ''}.<br><b>לא פותחים עליו ליד.</b>`); throw new Error('lead-is-customer'); }
  if (!confirm(`"${c.name}" כבר לקוח במערכת${c.agent ? ' (אצל ' + c.agent + ')' : ''}.\nלהמשיך בכל זאת?`)) throw new Error('lead-is-customer-cancel');
}
/* שער כפילות מול סוכן אחר (שם זהה / טלפון): סוכן — חסימה; מנהל — אישור.
   זורק שגיאה כשנחסם (הטופס נשאר פתוח). */
async function crossAgentGuard(rec, what, excludeLeadId) {
  if (rec.phone) {
    const dups = await run(db.rpc('check_duplicate_phone', { p_phone: rec.phone }));
    const d = (dups || []).find(x => !x.mine && !x.unassigned);
    if (d) {
      const kind = d.kind === 'lead' ? 'ליד' : 'לקוח';
      if (isSales()) { showOops(`אופססס! 🤚<br>הטלפון כבר נמצא אצל סוכן אחר (${kind} "${esc(d.name)}").<br><b>לא ניתן להזין את ה${what}.</b>`); throw new Error('duplicate-other'); }
      if (!confirm(`שים לב: הטלפון כבר קיים אצל ${kind} "${d.name}" של סוכן אחר.\nלהמשיך בכל זאת?`)) throw new Error('duplicate-other-cancel');
    }
  }
  const n = await otherAgentSameName(rec.name, excludeLeadId);
  if (n) {
    if (isSales()) { showOops(`אופססס! 🤚<br>${n.kind} בשם "${esc(n.name)}" כבר קיים אצל ${esc(n.agent)}.<br><b>לא ניתן להזין את ה${what}.</b> אם זה עסק אחר — פנה למנהל.`); throw new Error('duplicate-name-other'); }
    if (!confirm(`שים לב: ${n.kind} בשם "${n.name}" כבר קיים אצל ${n.agent}.\nלהמשיך בכל זאת?`)) throw new Error('duplicate-name-cancel');
  }
  return true;
}
/* בדיקות כפילות משותפות לכל דרך שבה נוצר ליד ("ליד חדש", "מפרסמים פוטנציאליים → ליד"):
   טלפון קרוב (התראה), שם זהה/מוכל אצל לקוח (חסימה לסוכן), שם זהה/מוכל אצל לקוח/ליד של
   סוכן אחר (חסימה לסוכן). זורק שגיאה כשנחסם או בוטל. (התגלה 24.11.2026: ליד ממפרסמים
   פוטנציאליים עקף את כל הבדיקות האלה ונוצר אצל סוכנת שנייה.) */
async function leadDupGuards(rec) {
  /* טלפון "קרוב" (אותו מספר חוץ מהספרות האחרונות — קו אחר של אותו עסק) — התראה עם הפרטים */
  if (rec.phone) {
    const near = await leadPhoneNear(rec.phone);
    if (near.length && !confirm(
      `שים לב: יש במערכת טלפון כמעט זהה (${rec.phone}) — ייתכן שזה אותו עסק בקו אחר:\n` +
      near.map(n => `• ${n.kind === 'lead' ? 'ליד' : 'לקוח'} "${n.name}"${n.phone ? ' · ' + n.phone : ''} · ${n.agent_name || (n.kind === 'lead' ? 'מאגר ללא שיוך' : 'ללא סוכן')}`).join('\n') +
      '\n\nלהוסיף את הליד בכל זאת?')) throw new Error('near-phone-cancel');
  }
  /* כבר לקוח (שם זהה, של כל סוכן) — לא פותחים עליו ליד */
  const _asCust = await customerSameName(rec.name);
  if (_asCust) {
    if (isSales()) { showOops(`"${esc(_asCust.name)}" כבר לקוח במערכת${_asCust.agent ? ' (אצל ' + esc(_asCust.agent) + ')' : ''}.<br><b>לא פותחים עליו ליד.</b>`); throw new Error('lead-is-customer'); }
    if (!confirm(`"${_asCust.name}" כבר לקוח במערכת${_asCust.agent ? ' (אצל ' + _asCust.agent + ')' : ''}.\nלפתוח עליו ליד בכל זאת?`)) throw new Error('lead-is-customer-cancel');
  }
  /* שם זהה ללקוח/ליד של סוכן אחר — חסימה לסוכן (גם בטלפון אחר / בלי טלפון) */
  await crossAgentGuard({ name: rec.name }, 'ליד');
  /* שם דומה או חלקי (טלפון שונה) — התראה בלבד, ההחלטה אצל מי שמזין */
  const similar = await leadSimilarNames(rec.name);
  if (similar.length && !confirm(
    `שים לב: יש במערכת שם דומה:\n${similar.join('\n')}\n\nייתכן שזה אותו עסק עם טלפון אחר.\nלהוסיף את הליד בכל זאת?`)) {
    throw new Error('similar-name-cancel');
  }
}

async function leadSimilarNames(name) { return (await similarNamesFinder([name]))(name); }

function leadQuickAdd() {
  const myAgent = cache.agents.find(a => a.profile_id === profile.id);
  openForm('ליד חדש — הזמן נרשם אוטומטית', LEAD_FIELDS(), { agent_id: myAgent?.id }, async (rec) => {
    /* זיהוי כפילות לפי טלפון לפני השמירה */
    if (rec.phone) {
      const dups = await run(db.rpc('check_duplicate_phone', { p_phone: rec.phone }));
      if (dups.length) {
        const d = dups[0];
        const kind = d.kind === 'lead' ? 'ליד' : 'לקוח';

        // 1) כבר קיים אצלי
        if (d.mine) {
          const ex = _leads.find(x => x.phone === rec.phone && !['won', 'lost'].includes(x.status));
          if (d.kind === 'lead' && ex) {
            if (confirm(`המספר כבר קיים אצלך — ${kind} בשם "${d.name}".\nלפתוח את הכרטיס הקיים?`)) {
              closeForm(); openLeadCard(ex.id);
            }
            throw new Error('duplicate-mine');
          }
          showOops(`המספר כבר קיים אצלך אצל ${kind} "${esc(d.name)}".`);
          throw new Error('duplicate-mine');
        }

        // 2) קיים במאגר ללא שיוך — אפשר לתפוס אותו
        if (d.unassigned) {
          // השוואה מנורמלת (058-324... מול 058324...) — השוואה מדויקת לא מצאה, והסוכנת נתקעה
          const _nd = normPhone(rec.phone);
          let ex = _leads.find(x => x.agent_id == null && normPhone(x.phone) === _nd);
          if (!ex) {
            try {
              const { data: _pl } = await db.from('leads').select('id,name,phone,agent_id').is('agent_id', null).eq('name', d.name).limit(10);
              ex = (_pl || []).find(x => normPhone(x.phone) === _nd) || (_pl || [])[0] || null;
            } catch (e) { }
          }
          if (ex) {
            if (confirm(`הליד כבר קיים במאגר ללא שיוך בשם "${d.name}".\nלפתוח אותו כדי לתפוס?`)) {
              closeForm(); openLeadCard(ex.id);
            }
            throw new Error('duplicate-pool');
          }
          showOops(`הליד כבר קיים במאגר ללא שיוך בשם "${esc(d.name)}". חפש אותו בתצוגת "מאגר ללא שיוך" ותפוס אותו.`);
          throw new Error('duplicate-pool');
        }

        // 3) קיים אצל סוכן אחר — חסימה לסוכן, אישור למנהל
        if (!isAdmin()) {
          showOops(`אופססס! 🤚<br>המספר כבר נמצא אצל סוכן אחר (${kind} "${esc(d.name)}").<br><b>לא ניתן להזין את הליד.</b>`);
          throw new Error('duplicate-other');
        }
        if (!confirm(`שים לב: הטלפון כבר קיים אצל ${kind} "${d.name}" של סוכן אחר.\nלהוסיף בכל זאת?`)) {
          throw new Error('duplicate-other-cancel');
        }
      }
    }
    await leadDupGuards(rec); // כולל התראת "שם דומה או חלקי"
    rec.created_by = profile.id;
    const data = await run(db.from('leads').insert(rec).select().single());
    await addInteraction('lead', data.id, 'הליד נוצר');
    toast('הליד נוסף — ' + heDateTime(data.created_at));
    openPage('leads');
  });
  // התראה בזמן אמת לטלפון כפול - מחכה שה-DOM יהיה מוכן
  setTimeout(() => {
    const phoneEl = document.getElementById('f_phone');
    if (!phoneEl) return;
    const warnDiv = document.createElement('div');
    warnDiv.id = 'phone_dup_warn';
    phoneEl.parentNode.appendChild(warnDiv);
    phoneEl.addEventListener('input', () => {
      clearTimeout(phoneEl._warnTimer);
      phoneEl._warnTimer = setTimeout(async () => {
        const phone = phoneEl.value.trim();
        if (phone.replace(/\D/g, '').length < 7) { warnDiv.innerHTML = ''; return; }
        const dups = await db.rpc('check_duplicate_phone', { p_phone: phone }).then(r => r.data || []).catch(() => []);
        if (!dups.length) { warnDiv.innerHTML = ''; return; }
        const d = dups[0];
        const kind = d.kind === 'lead' ? 'ליד' : 'לקוח';
        const who = d.mine ? 'אצלך' : (d.unassigned ? 'במאגר ללא שיוך' : 'אצל סוכן אחר');
        warnDiv.innerHTML = `<div style="margin-top:4px;padding:8px;background:#fff7ed;border-radius:4px;border-inline-start:3px solid #d35400;font-size:0.85rem">⚠️ הטלפון כבר קיים: ${kind} "<b>${esc(d.name)}</b>" ${who}</div>`;
      }, 300);
    });
  }, 0);
}

/* --- כרטיס ליד מלא: פרטים + ציר זמן + פעולות --- */
async function openLeadCard(id) {
  const l = _leads.find(x => x.id === id);
  if (!l) return;
  const notes = await loadTimeline('lead', id);
  const closed = ['won', 'lost'].includes(l.status);
  const unassigned = l.agent_id == null;
  const overdue = l.follow_up && l.follow_up <= today() && !closed;
  /* צפייה משותפת: ליד משויך לסוכן אחר — רואים הכל, בלי כפתורי פעולה */
  const viewOnly = !leadEditable(l) && !unassigned;
  const dup = _leadDups[id];
  const modal = document.getElementById('viewModal');
  modal.innerHTML = `
    <h3>${esc(l.name)} ${pill('lead', l.status)}
      ${viewOnly ? '<span class="pill amber">👁 צפייה בלבד — ליד של סוכן אחר</span>' : ''}</h3>
    <div class="grid2" style="font-size:.9rem">
      <div><label>טלפון</label><b dir="ltr">${esc(l.phone) || '—'}</b>
        ${leadEditable(l) && !unassigned ? `<button class="btn btn-sm btn-ghost" title="עדכון מספר הטלפון" onclick="leadPhoneEdit(${id})">✏️</button>` : ''}</div>
      <div><label>אימייל</label><b dir="ltr">${esc(l.email) || '—'}</b></div>
      <div><label>מקור</label><b>${esc(l.source) || '—'}</b></div>
      <div><label>סוכן</label><b>${esc(nameOf('agents', l.agent_id)) || '<span class="pill amber">ללא שיוך</span>'}</b></div>
      <div><label>תחום</label><b>${esc(l.field) || '—'}</b></div>
      <div><label>מתעניין ב</label><b>${esc(l.interest) || '—'}</b></div>
      <div><label>מעקב הבא</label><b ${overdue ? 'style="color:var(--danger)"' : ''}>${heDate(l.follow_up) || '—'}${l.follow_up_time ? ' ' + l.follow_up_time.slice(0, 5) : ''}${overdue ? ' ⏰' : ''}</b></div>
      <div><label>נוצר</label><b>${heDateTime(l.created_at)}</b></div>
      ${dup ? `<div style="grid-column:1/-1"><label>כפילות מול לקוח</label>
        <span class="pill amber">👥 הטלפון קיים אצל הלקוח "${esc(dup.customer_name)}"</span>
        ${(isAdmin() || cache.customers.some(c => c.id === dup.customer_id)) && window.openCustomerCard
          ? `<button class="btn btn-sm btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open');openPage('customers').then(()=>openCustomerCard(${dup.customer_id}))">פתח את כרטיס הלקוח</button>` : ''}
      </div>` : ''}
      ${l.lost_reason ? `<div><label>סיבת אובדן</label><b>${esc(l.lost_reason)}</b></div>` : ''}
      ${l.notes ? `<div style="grid-column:1/-1"><label>הערות</label>${esc(l.notes)}</div>` : ''}
      ${l.pending_delete && isAdmin() ? `<div style="grid-column:1/-1;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:8px;font-size:.85rem;color:#991b1b">🗑 <b>בקשת מחיקה</b> מאת ${esc(nameOf('agents', l.delete_requested_by)) || 'סוכן'} — ${esc(l.delete_reason || '')}</div>` : ''}
    </div>
    <div class="m-actions" style="flex-wrap:wrap">
      ${closed || viewOnly ? '' : `
      ${unassigned && isSales() ? `<button class="btn btn-sm claim-btn" onclick="leadClaim(${id})">🎯 תפוס ליד</button>` : ''}
      ${phoneBtn(l.phone, 'lead', id)}
      ${leadEditable(l) ? `
      <button class="btn btn-sm" onclick="leadFollowup(${id})">📅 פולו-אפ / עדכון סטטוס</button>
      <button class="btn btn-sm btn-ghost" onclick="leadAddNote(${id})">+ הערה לציר הזמן</button>
      <button class="btn btn-sm btn-ghost" onclick="leadEdit(${id})">עריכת פרטים</button>
      <button class="btn btn-sm btn-gold" onclick="leadConvert(${id})">➜ המרה ללקוח</button>
      <button class="btn btn-sm btn-ghost" onclick="leadQuotePlaceholder(${id})">הצעת מחיר</button>
      <button class="btn btn-sm btn-danger-ghost" onclick="leadMarkLost(${id})">סימון כאבוד</button>` : ''}`}
      ${l.pending_delete && isAdmin() ? `<button class="btn btn-sm" style="background:#16a34a;color:#fff" onclick="leadApproveDelete(${id})">✅ אשר מחיקה</button> <button class="btn btn-sm btn-ghost" onclick="leadRejectDelete(${id})">↩ דחה (העבר אליי)</button>` : ''}
      ${!l.pending_delete && (isAdmin() || (isSales() && l.agent_id === myAgentId())) ? `<button class="btn btn-sm btn-danger-ghost" onclick="leadDelete(${id})">🗑 מחיקה</button>` : ''}
      <button class="btn btn-sm btn-ghost" style="margin-right:auto"
        onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button>
    </div>
    <div id="leadAdImg_${id}"></div>
    <hr style="border:none;border-top:1px solid var(--line);margin:18px 0 12px">
    <b>מסע הלקוח — ציר זמן</b><div style="margin-top:10px">${timelineHtml(notes)}</div>`;
  document.getElementById('viewBack').classList.add('open');
  leadAdImageLoad(id);
}

/* צילום המודעה מהעיתון — לליד שנוצר מסריקת PDF ("מפרסמים פוטנציאליים").
   הצילום מועתק בהעברה ל-ad-files/leads/<id>.jpg; אין קובץ — לא מוצג כלום. */
async function leadAdImageLoad(id) {
  const box = document.getElementById('leadAdImg_' + id);
  if (!box) return;
  try {
    const { data, error } = await db.storage.from('ad-files').createSignedUrl('leads/' + id + '.jpg', 3600);
    if (error || !data || !data.signedUrl) return;
    const el = document.getElementById('leadAdImg_' + id); if (!el) return;
    el.innerHTML = `<hr style="border:none;border-top:1px solid var(--line);margin:18px 0 12px">
      <b>📰 המודעה מהעיתון</b>
      <div style="margin-top:8px"><a href="${esc(data.signedUrl)}" target="_blank" rel="noopener">
        <img src="${esc(data.signedUrl)}" alt="המודעה מהעיתון" style="max-width:100%;max-height:320px;border:1px solid var(--line);border-radius:10px;background:#fff" onerror="this.closest('div').parentElement.innerHTML=''"></a></div>`;
  } catch (e) { /* בלי צילום */ }
}

function leadAddNote(id) {
  const content = prompt('מה לתעד? (שיחה, פגישה, סיכום...)');
  if (!content) return;
  addInteraction('lead', id, content).then(() => { toast('נרשם'); openLeadCard(id); });
}

/* --- פולו-אפ: רישום מה קרה + סטטוס מחדש + מועד המעקב הבא --- */
function leadFollowup(id) {
  const l = _leads.find(x => x.id === id);
  if (!l) return;
  document.getElementById('viewBack').classList.remove('open');
  openForm('פולו-אפ — מה קורה עם הלקוח?', [
    { name: 'outcome', label: 'סיכום השיחה / מה קרה בפולו-אפ', type: 'textarea', required: true, rows: 3 },
    { name: 'phone', label: 'טלפון (לעדכון אם התקבל מספר אחר)', dir: 'ltr' },
    { name: 'status', label: 'סטטוס הליד עכשיו', type: 'select', required: true,
      options: Object.entries(STATUS.lead).map(([v, t]) => ({ v, t: t[0] })) },
    { name: 'follow_up', label: 'תאריך הפולו-אפ הבא (אם צריך עוד מעקב)', type: 'date' },
    { name: 'follow_up_time', label: 'שעת הפולו-אפ הבא (לתזכורת)', type: 'time' },
  ], { status: l.status, follow_up: l.follow_up, follow_up_time: l.follow_up_time, phone: l.phone }, async (rec) => {
    // מספר חדש — בדיקת כפילות + עדכון (אם נחסם, הטופס נשאר פתוח)
    const newPhone = (rec.phone || '').trim();
    delete rec.phone;
    if (newPhone && newPhone !== (l.phone || '')) {
      if (!(await leadPhoneSave(id, newPhone))) throw new Error('phone-blocked');
    }
    const nextTxt = rec.follow_up ? ` · מעקב הבא: ${heDate(rec.follow_up)}` : '';
    await addInteraction('lead', id, `📅 פולו-אפ: ${rec.outcome} · סטטוס: ${STATUS.lead[rec.status][0]}${nextTxt}`);

    // נסגר → המרה ללקוח + חגיגה
    if (rec.status === 'won') {
      await run(db.from('leads').update({ follow_up: rec.follow_up, follow_up_time: rec.follow_up_time }).eq('id', id));
      const l2 = _leads.find(x => x.id === id); if (l2) l2.follow_up = rec.follow_up;
      closeForm();
      leadConvert(id, true);
      return;
    }
    // אבוד → סיבה = סיכום הפולו-אפ
    if (rec.status === 'lost') {
      await run(db.from('leads').update({ status: 'lost', lost_reason: rec.outcome, follow_up: null }).eq('id', id));
      toast('סומן כאבוד');
      openPage('leads');
      return;
    }
    // המשך טיפול — סטטוס + מועד מעקב הבא
    fuClear(id);
    await run(db.from('leads').update({ status: rec.status, follow_up: rec.follow_up, follow_up_time: rec.follow_up_time }).eq('id', id));
    toast('הפולו-אפ נרשם ✓');
    openPage('leads');
  });
}

/* --- עדכון טלפון של ליד: בדיקת כפילות, שמירת הישן כטלפון נוסף, תיעוד בציר הזמן --- */
async function leadPhoneSave(id, newPhone) {
  const l = _leads.find(x => x.id === id);
  if (!l) return false;
  const oldPhone = l.phone || '';
  const dups = (await run(db.rpc('check_duplicate_phone', { p_phone: newPhone })))
    .filter(d => !(d.kind === 'lead' && d.name === l.name)); // הליד עצמו
  if (dups.length) {
    const d = dups[0];
    const kind = d.kind === 'lead' ? 'ליד' : 'לקוח';
    if (!d.mine && !d.unassigned && !isAdmin()) {
      showOops(`אופססס! 🤚<br>המספר ${esc(newPhone)} כבר נמצא אצל סוכן אחר (${kind} "${esc(d.name)}").<br><b>לא ניתן לעדכן.</b>`);
      return false;
    }
    if (!confirm(`שים לב: המספר ${newPhone} כבר קיים אצל ${kind} "${d.name}".\nלעדכן בכל זאת?`)) return false;
  }
  const upd = { phone: newPhone };
  if (oldPhone && !l.whatsapp && confirm(`לשמור את המספר הקודם (${oldPhone}) כטלפון נוסף?`)) upd.whatsapp = oldPhone;
  await run(db.from('leads').update(upd).eq('id', id));
  Object.assign(l, upd);
  await addInteraction('lead', id, `📞 הטלפון עודכן: ${oldPhone || '—'} ← ${newPhone}`);
  return true;
}

async function leadPhoneEdit(id) {
  const l = _leads.find(x => x.id === id);
  if (!l) return;
  const v = prompt('מספר טלפון חדש:', l.phone || '');
  if (v == null) return;
  const newPhone = v.trim();
  if (!newPhone || newPhone === (l.phone || '')) return;
  if (await leadPhoneSave(id, newPhone)) { toast('הטלפון עודכן ✓'); openLeadCard(id); }
}

function leadEdit(id) {
  const l = _leads.find(x => x.id === id);
  document.getElementById('viewBack').classList.remove('open');
  openForm('עריכת ליד — ' + l.name, LEAD_FIELDS(), l, async (rec) => {
    // שם שהשתנה — אותה בדיקת "כבר קיים אצל סוכן אחר" כמו בליד חדש
    if ((rec.name || '').trim() && (rec.name || '').trim() !== (l.name || '').trim()) { await leadIsCustomerGuard(rec.name); await crossAgentGuard({ name: rec.name }, 'ליד', id); }
    // טלפון שהשתנה — דרך leadPhoneSave (בדיקת כפילות + תיעוד)
    const newPhone = (rec.phone || '').trim();
    if (newPhone && newPhone !== (l.phone || '')) {
      if (!(await leadPhoneSave(id, newPhone))) throw new Error('phone-blocked');
      if (!rec.whatsapp && l.whatsapp) rec.whatsapp = l.whatsapp; // המספר הקודם שנשמר כטלפון נוסף
    }
    delete rec.phone;
    if (!newPhone && l.phone) rec.phone = null; // מחיקת המספר — בלי בדיקה
    await run(db.from('leads').update(rec).eq('id', id));
    fuClear(id);
    await addInteraction('lead', id, 'הפרטים עודכנו');
    toast('נשמר');
    openPage('leads');
  });
}

async function leadConvert(id, skipConfirm = false) {
  const l = _leads.find(x => x.id === id);
  if (!l) return;
  if (!skipConfirm && !confirm(`להפוך את "${l.name}" ללקוח?\nכל ההיסטוריה תעבור לכרטיס הלקוח.`)) { leadsDraw(); return; }
  try {
    const customerId = await run(db.rpc('convert_lead', { p_lead_id: id }));
    // משלימים רק שדות שחסרים אצל הלקוח — ההמרה יכולה להצביע על לקוח קיים
    // ("קיים כלקוח"), וכתיבה עיוורת דרסה שם-חשבונית/עיר/וואטסאפ אמיתיים ב-null
    try {
      const { data: cur } = await db.from('customers').select('invoice_name,whatsapp,city,contact_role').eq('id', customerId).single();
      const upd = {};
      if (!(cur && cur.invoice_name) && l.name) upd.invoice_name = l.name;
      if (!(cur && cur.whatsapp) && l.whatsapp) upd.whatsapp = l.whatsapp;
      if (!(cur && cur.city) && l.city) upd.city = l.city;
      if (!(cur && cur.contact_role) && l.contact_role) upd.contact_role = l.contact_role;
      if (Object.keys(upd).length) {
        const r = await db.from('customers').update(upd).eq('id', customerId);
        if (r.error) console.error('leadConvert update', r.error);
      }
    } catch (e) { console.error(e); }
    document.getElementById('viewBack')?.classList.remove('open');
    await celebrate();   // 🏆 כל הכבוד — גביע ומטבעות זהב
    await refreshCache();
    openPage('customers').then(() => { if (typeof leadDealForm === 'function') leadDealForm(customerId); else if (window.openCustomerCard) openCustomerCard(customerId); });
  } catch (e) { leadsDraw(); }
}

async function leadMarkLost(id) {
  const reason = prompt('סיבת האובדן (חובה):');
  if (!reason) { leadsDraw(); return; }
  await run(db.from('leads').update({ status: 'lost', lost_reason: reason }).eq('id', id));
  await addInteraction('lead', id, 'סומן כאבוד: ' + reason);
  document.getElementById('viewBack').classList.remove('open');
  toast('סומן כאבוד');
  openPage('leads');
}

/* --- מחיקת ליד: מנהל מוחק ישירות; סוכן שולח בקשת מחיקה לאישור המנהל --- */
async function leadDelete(id) {
  if (isSales()) { return leadRequestDelete(id); }
  const l = _leads.find(x => x.id === id);
  if (!confirm(`למחוק לצמיתות את הליד "${l ? l.name : ''}"?\nכל ציר הזמן שלו יימחק. הפעולה בלתי-הפיכה.`)) return;
  try {
    await run(db.rpc('delete_lead', { p_lead_id: id }));
    document.getElementById('viewBack')?.classList.remove('open');
    toast('🗑 הליד נמחק');
    openPage('leads');
  } catch (e) { /* run shows the error */ }
}

/* ---------- ניקוי: לידים שכבר לקוחות (מנהל) ----------
   ליד שהטלפון/וואטסאפ שלו זהה ללקוח (9 ספרות אחרונות) או ששמו זהה לשם לקוח
   (אותן מילים, בלי בע"מ וכו'). לידים שהומרו ("נסגר ✓") לא נכללים — הם
   ההיסטוריה של ההמרה. מוצגת רשימה לאישור; המחיקה דרך delete_lead (כמו מחיקה רגילה). */
let _lcc = [];
async function leadsCustCleanup() {
  if (!isAdmin()) return;
  toast('בודק לידים מול לקוחות...');
  const [leads, custs] = await Promise.all([
    runAll((f, t) => db.from('leads').select('id,name,phone,whatsapp,agent_id,status').neq('status', 'won').order('id').range(f, t)),
    runAll((f, t) => db.from('customers').select('id,name,phone,whatsapp').order('id').range(f, t)),
  ]);
  const ph = p => String(p || '').replace(/\D/g, '').slice(-9);
  const byPh = {}, byName = {}, byWord = {};
  custs.forEach(c => {
    [c.phone, c.whatsapp].map(ph).filter(k => k.length === 9).forEach(k => { if (!byPh[k]) byPh[k] = c; });
    const nk = leadNameKey(c.name); if (nk && !byName[nk]) byName[nk] = c;
    new Set(leadNameWords(c.name)).forEach(w => { (byWord[w] = byWord[w] || []).push(c); });
  });
  _lcc = [];
  // לידים כפולים (בין סוכנים או אצל אותו סוכן): הליד החדש מול הישן — מוצע למחוק את החדש
  const open = leads.filter(l => l.status !== 'lost').sort((a, b) => a.id - b.id);
  const lPh = {}, lWord = {}, lead2 = [];
  open.forEach(l => {
    const ks = [l.phone, l.whatsapp].map(ph).filter(x => x.length === 9);
    let other = null, why = '';
    const kHit = ks.find(x => lPh[x]); if (kHit) { other = lPh[kHit]; why = 'טלפון'; }
    if (!other) for (const w of new Set(leadNameWords(l.name))) { const h = (lWord[w] || []).find(o => _nameStrongMatch(o.name, l.name)); if (h) { other = h; why = 'שם'; break; } }
    if (other) lead2.push({ l, o: other, why, kind: 'lead' });
    ks.forEach(x => { if (!lPh[x]) lPh[x] = l; });
    new Set(leadNameWords(l.name)).forEach(w => { (lWord[w] = lWord[w] || []).push(l); });
  });
  leads.forEach(l => {
    const k = [l.phone, l.whatsapp].map(ph).find(x => x.length === 9 && byPh[x]);
    // שם מוכל (≥2 מילים) — מועמדים לפי מילה משותפת, ואז בדיקת הכלה
    const cont = () => { for (const w of new Set(leadNameWords(l.name))) { const hit = (byWord[w] || []).find(c => _nameStrongMatch(c.name, l.name)); if (hit) return hit; } return null; };
    const c = k ? byPh[k] : (byName[leadNameKey(l.name)] || cont());
    if (c) _lcc.push({ l, c, why: k ? 'טלפון' : 'שם', kind: 'cust' });
  });
  const custIds = new Set(_lcc.map(x => x.l.id));
  lead2.filter(x => !custIds.has(x.l.id)).forEach(x => _lcc.push(x));
  const whyPill = w => w === 'טלפון' ? '<span class="pill green">טלפון</span>' : '<span class="pill amber">שם</span>';
  // טלפון — מסומן מראש; שם — לא (לעבור לפני מחיקה)
  const rowHtml = (x, i) => `<tr><td><input type="checkbox" class="lccChk" data-i="${i}" ${x.why === 'טלפון' ? 'checked' : ''}></td>
      <td><b>${esc(x.l.name)}</b>${x.l.phone ? ` <span dir="ltr" class="muted">${esc(x.l.phone)}</span>` : ''}</td>
      <td>${esc(nameOf('agents', x.l.agent_id)) || '<span class="muted">מאגר</span>'}</td>
      <td>${pill('lead', x.l.status)}</td>
      <td>${x.kind === 'cust'
        ? esc(x.c.name) + (x.c.phone ? ` <span dir="ltr" class="muted">${esc(x.c.phone)}</span>` : '')
        : esc(x.o.name) + (x.o.phone ? ` <span dir="ltr" class="muted">${esc(x.o.phone)}</span>` : '') + ' · ' + (esc(nameOf('agents', x.o.agent_id)) || 'מאגר')}</td>
      <td>${whyPill(x.why)}</td></tr>`;
  const table = (kind, title, col) => {
    const rows = _lcc.map((x, i) => [x, i]).filter(([x]) => x.kind === kind);
    if (!rows.length) return '';
    return `<h4 style="margin:14px 0 6px">${title} (${rows.length})</h4>
    <div class="table-wrap" style="max-height:40vh;overflow:auto"><table class="data"><thead><tr><th></th><th>ליד (למחיקה)</th><th>סוכן</th><th>סטטוס</th><th>${col}</th><th>לפי</th></tr></thead><tbody>
    ${rows.map(([x, i]) => rowHtml(x, i)).join('')}</tbody></table></div>`;
  };
  const modal = document.getElementById('viewModal');
  modal.innerHTML = `<h3>🧹 לידים כפולים (${_lcc.length})</h3>
    ${_lcc.length ? `<p class="muted" style="font-size:.85rem">התאמה לפי <b>טלפון</b> — מסומנת מראש; לפי <b>שם</b> (זהה או מוכל) — לא מסומנת, כדאי לעבור (ייתכן עסק אחר). בכפילות ליד-ליד מוצע למחוק את הליד <b>החדש</b> ולהשאיר את הוותיק. לידים שהומרו ללקוח לא מופיעים. המחיקה סופית, כולל ציר הזמן.</p>
    ${table('cust', 'לידים שכבר קיימים כלקוח', 'לקוח קיים')}
    ${table('lead', 'ליד שכבר קיים כליד אחר', 'הליד הוותיק (נשאר)')}` : '<p class="muted">אין לידים כפולים 👍</p>'}
    <div class="m-actions" style="margin-top:12px">
      ${_lcc.length ? `<button class="btn btn-danger" id="lccRun" onclick="leadsCustCleanupRun()">🗑 מחיקת המסומנים</button>` : ''}
      <button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">סגירה</button>
    </div>`;
  document.getElementById('viewBack').classList.add('open');
}
async function leadsCustCleanupRun() {
  const picked = [...document.querySelectorAll('.lccChk')].filter(x => x.checked).map(x => _lcc[Number(x.dataset.i)]);
  if (!picked.length) { toast('לא סומן אף ליד', true); return; }
  if (!confirm(`למחוק לצמיתות ${picked.length} לידים כפולים?\nציר הזמן שלהם יימחק. הפעולה בלתי-הפיכה.`)) return;
  const btn = document.getElementById('lccRun'); if (btn) btn.disabled = true;
  let ok = 0, fail = 0;
  for (const x of picked) {
    const { error } = await db.rpc('delete_lead', { p_lead_id: x.l.id });
    if (error) { fail++; console.error('lcc delete', x.l.id, error); } else ok++;
    if (btn) btn.textContent = `נמחקו ${ok} מתוך ${picked.length}...`;
  }
  document.getElementById('viewBack').classList.remove('open');
  toast(`🗑 נמחקו ${ok} לידים${fail ? ` · ${fail} נכשלו (ראה קונסול)` : ''}`, !!fail);
  openPage('leads');
}

/* ---------- ייבוא לידים מאקסל ----------
   עמודות: שם (חובה) · טלפון · אימייל · מקור · תחום · מתעניין · הערות · סוכן
   כפילות לפי טלפון (מול לידים ולקוחות) — מדולגת */
async function leadsImport() {
  const input = document.getElementById('leadImportFile');
  const file = input.files[0];
  if (!file) return;
  input.value = '';
  let rows;
  try { rows = await readSpreadsheet(file); }
  catch (e) { toast('לא הצלחתי לקרוא את הקובץ: ' + e.message, true); return; }
  if (!rows.length) { toast('הקובץ ריק או שאין שורת כותרות', true); return; }

  const [exLeads, exCustomers] = await Promise.all([
    runAll((f, t) => db.from('leads').select('phone,name').order('id').range(f, t)),
    runAll((f, t) => db.from('customers').select('phone,name').order('id').range(f, t)),
  ]);
  const custNames = new Set(exCustomers.map(c => leadNameKey(c.name)).filter(Boolean)); // כבר לקוח — לא ליד
  const leadNames = new Set(exLeads.map(l => leadNameKey(l.name)).filter(Boolean)); // כבר ליד (של כל סוכן / מאגר) — לא שוב
  // נרמול טלפון (9 ספרות אחרונות) — 050-1234567 ו-0501234567 הם אותו מספר
  const _phKey = p => String(p || '').replace(/\D/g, '').slice(-9);
  const knownPhones = new Set([...exLeads, ...exCustomers].map(x => _phKey(x.phone)).filter(k => k.length >= 7));
  const myAgent = cache.agents.find(a => a.profile_id === profile.id);

  const toInsert = [], skipped = [];
  for (const row of rows) {
    const name = pickField(row, ['שם העסק', 'שם הליד', 'שם']);
    if (!name) { skipped.push('(בלי שם)'); continue; }
    const phone = pickField(row, ['טלפון', 'נייד', 'פלאפון', 'סלולרי', 'phone']);
    const phKey = _phKey(phone);
    if (phKey.length >= 7 && knownPhones.has(phKey)) { skipped.push(name); continue; }
    if (custNames.has(leadNameKey(name)) || leadNames.has(leadNameKey(name))) { skipped.push(name); continue; }
    leadNames.add(leadNameKey(name)); // כפילות בתוך הקובץ
    toInsert.push({
      name, phone,
      email: pickField(row, ['אימייל', 'מייל', 'email']),
      source: pickField(row, ['מקור']),
      field: pickField(row, ['תחום', 'ענף']),
      interest: pickField(row, ['מתעניין', 'התעניינות', 'מה מעניין']),
      notes: pickField(row, ['הערות', 'הערה']),
      agent_id: matchAgent(row, myAgent ? myAgent.id : null), // עמודת "סוכן" בקובץ (ריק = מאגר)
      created_by: profile.id,
    });
    if (phKey.length >= 7) knownPhones.add(phKey);
  }

  if (!toInsert.length) { toast('אין שורות חדשות לייבוא', true); return; }
  // שם דומה לליד/לקוח קיים — התראה בלבד, ההחלטה אצל המייבא
  const findSimilar = await similarNamesFinder(toInsert.map(r => r.name));
  const similar = toInsert.map(r => ({ name: r.name, hits: findSimilar(r.name) })).filter(x => x.hits.length);
  const simTxt = similar.length
    ? `\n\n⚠ ל-${similar.length} מהם יש שם דומה במערכת (ייתכן שזה אותו עסק עם טלפון אחר):\n` +
      similar.slice(0, 8).map(x => `"${x.name}" ← ${x.hits[0].replace(/^• /, '')}`).join('\n') +
      (similar.length > 8 ? `\n... ועוד ${similar.length - 8}` : '')
    : '';
  if (!confirm(`נמצאו ${toInsert.length} לידים חדשים לייבוא` +
    (skipped.length ? `\n(${skipped.length} דולגו — טלפון/שם קיים או בלי שם)` : '') + simTxt + '\n\nלהמשיך?')) return;

  for (let i = 0; i < toInsert.length; i += 50)
    await run(db.from('leads').insert(toInsert.slice(i, i + 50)));

  toast(`✓ יובאו ${toInsert.length} לידים` + (skipped.length ? ` · דולגו ${skipped.length}` : ''));
  openPage('leads');
}

/* הצעת מחיר מליד — הפונקציה המלאה נמצאת ב-sales.js */
function leadQuotePlaceholder(id) {
  const l = _leads.find(x => x.id === id);
  document.getElementById('viewBack').classList.remove('open');
  if (window.openQuoteForm) openQuoteForm({ lead_id: id, recipient_name: l.name });
  else toast('מודול הצעות המחיר בטעינה', true);
}

/* ============================================================
   תוספות UI עצמאיות (לא דורשות שינוי ב-index.html / app.js):
   1. showOops   — חלון "אופססס" לחסימת כפילות
   2. celebrate  — הנפשת "כל הכבוד" עם גביע ומטבעות זהב
   3. תזכורת פולו-אפ בכניסה + באדג' על "לידים"
   ============================================================ */

function emuEnsureStyles() {
  if (document.getElementById('emuFxStyles')) return;
  const s = document.createElement('style');
  s.id = 'emuFxStyles';
  s.textContent = `
  /* כפתור תפיסת ליד */
  .claim-btn{margin-top:8px;background:@@COLOR_BRAND@@;color:#fff;border:none}
  .kanban-card.pool{border-inline-start:4px solid @@COLOR_GRAD@@}
  /* צפייה משותפת: ליד של סוכן אחר — מעומעם קלות ולא נגרר */
  .kanban-card.shared-view:not(.pool){opacity:.75;cursor:default}
  /* שכבת-על משותפת */
  .emu-overlay{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;
    background:rgba(17,20,40,.55);backdrop-filter:blur(2px);animation:emuFade .25s ease}
  @keyframes emuFade{from{opacity:0}to{opacity:1}}
  /* אופססס */
  .emu-oops{background:#fff;border-radius:18px;max-width:380px;width:88%;padding:26px 22px;text-align:center;
    box-shadow:0 20px 60px rgba(0,0,0,.3);animation:emuPop .3s cubic-bezier(.2,1.4,.4,1)}
  .emu-oops .ic{font-size:52px;line-height:1}
  .emu-oops p{margin:12px 0 18px;font-size:1.05rem;color:#1c2438}
  @keyframes emuPop{from{transform:scale(.7);opacity:0}to{transform:scale(1);opacity:1}}
  /* חגיגה */
  .emu-celebrate{position:fixed;inset:0;z-index:9999;overflow:hidden;
    background:radial-gradient(circle at 50% 40%, rgba(43,57,144,.55), rgba(17,20,40,.85));animation:emuFade .3s ease}
  .emu-cel-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}
  .emu-trophy{position:relative;width:200px;height:230px;animation:emuTrophy .8s cubic-bezier(.2,1.5,.4,1)}
  @keyframes emuTrophy{0%{transform:scale(.3) rotate(-12deg);opacity:0}60%{transform:scale(1.12) rotate(4deg)}100%{transform:scale(1) rotate(0);opacity:1}}
  .emu-trophy .logo{position:absolute;top:52px;left:50%;transform:translateX(-50%);width:112px;height:auto;
    filter:drop-shadow(0 1px 1px rgba(0,0,0,.25))}
  .emu-bravo{font-family:Arial,'Segoe UI',sans-serif;font-weight:900;font-size:clamp(38px,9vw,72px);
    background:linear-gradient(180deg,#fff3b0,#ffcf3f 45%,#d99a1c);-webkit-background-clip:text;background-clip:text;color:transparent;
    text-shadow:0 2px 10px rgba(0,0,0,.25);animation:emuBravo .6s .25s both}
  @keyframes emuBravo{from{transform:translateY(18px) scale(.8);opacity:0}to{transform:none;opacity:1}}
  .emu-sub{color:#fff;font-size:1.05rem;opacity:.9;animation:emuBravo .6s .4s both}
  .emu-coin{position:absolute;top:-8vh;width:34px;height:34px;border-radius:50%;
    background:radial-gradient(circle at 34% 30%, #fff6c2, #ffcf3f 45%, #c9860f);
    box-shadow:0 0 6px rgba(255,196,0,.7), inset 0 -3px 4px rgba(150,90,0,.6);
    display:flex;align-items:center;justify-content:center;font-weight:900;color:#a9700a;font-size:18px;
    animation:emuCoinFall linear forwards}
  @keyframes emuCoinFall{0%{transform:translateY(0) rotate(0);opacity:1}
    85%{opacity:1}100%{transform:translateY(112vh) rotate(720deg);opacity:.9}}
  `;
  document.head.appendChild(s);
}

/* חלון "אופססס" לחסימת כפילות */
function showOops(html) {
  emuEnsureStyles();
  const ov = document.createElement('div');
  ov.className = 'emu-overlay';
  ov.innerHTML = `<div class="emu-oops">
      <div class="ic">🤚</div>
      <p>${html}</p>
      <button class="btn">הבנתי</button>
    </div>`;
  const close = () => ov.remove();
  ov.querySelector('button').addEventListener('click', close);
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  document.body.appendChild(ov);
}

/* הנפשת "כל הכבוד" — גביע זהב עם הלוגו + מטבעות נופלות */
function celebrate() {
  emuEnsureStyles();
  return new Promise(resolve => {
    const ov = document.createElement('div');
    ov.className = 'emu-celebrate';

    // מטבעות
    let coins = '';
    const N = 34;
    for (let i = 0; i < N; i++) {
      const left = Math.random() * 100;
      const dur = 2.4 + Math.random() * 2.2;
      const delay = Math.random() * 1.6;
      const size = 22 + Math.random() * 20;
      coins += `<div class="emu-coin" style="left:${left}vw;width:${size}px;height:${size}px;
        animation-duration:${dur}s;animation-delay:${delay}s;font-size:${size * 0.5}px">₪</div>`;
    }

    // גביע זהב (SVG) עם הלוגו על הגביע
    const trophy = `
      <div class="emu-trophy">
        <svg viewBox="0 0 200 230" width="200" height="230" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#fff3b0"/><stop offset=".45" stop-color="#ffcf3f"/><stop offset="1" stop-color="#c9860f"/>
            </linearGradient>
          </defs>
          <!-- ידיות -->
          <path d="M40 44 C4 44 4 104 52 108" fill="none" stroke="url(#gold)" stroke-width="12" stroke-linecap="round"/>
          <path d="M160 44 C196 44 196 104 148 108" fill="none" stroke="url(#gold)" stroke-width="12" stroke-linecap="round"/>
          <!-- גביע -->
          <path d="M38 30 H162 V70 C162 118 132 150 100 150 C68 150 38 118 38 70 Z" fill="url(#gold)" stroke="#b9790a" stroke-width="2"/>
          <!-- רגל ובסיס -->
          <rect x="92" y="150" width="16" height="30" fill="url(#gold)"/>
          <rect x="66" y="180" width="68" height="14" rx="4" fill="url(#gold)"/>
          <rect x="56" y="194" width="88" height="16" rx="4" fill="url(#gold)" stroke="#b9790a" stroke-width="1.5"/>
        </svg>
        <img class="logo" src="img/logo.png" alt="@@PAPER_NAME@@"
             onerror="this.onerror=null;this.src='img/logo.svg'">
      </div>`;

    ov.innerHTML = `${coins}
      <div class="emu-cel-center">
        ${trophy}
        <div class="emu-bravo">כל הכבוד!</div>
        <div class="emu-sub">ליד חדש נסגר והפך ללקוח 🎉</div>
      </div>`;

    let done = false;
    const finish = () => { if (done) return; done = true; ov.remove(); resolve(); };
    ov.addEventListener('click', finish);
    document.body.appendChild(ov);
    setTimeout(finish, 5200);
  });
}

/* ---------- תזכורת פולו-אפ בכניסה + באדג' על "לידים" ---------- */
async function maybeFollowupReminder() {
  if (!['admin', 'sales'].includes(profile.role)) return;
  try {
    const { data } = await db.from('leads')
      .select('id,name,follow_up,agent_id,status,phone')
      .not('status', 'in', '("won","lost")')
      .not('follow_up', 'is', null)
      .lte('follow_up', today())
      .order('follow_up');
    let rows = data || [];
    // התזכורת אישית: קופצת רק אצל הסוכן שהליד משויך אליו — לא אצל שאר הסוכנים וגם לא אצל המנהל
    const mine = myAgentId();
    rows = mine == null ? [] : rows.filter(l => l.agent_id === mine);

    // באדג' על פריט "לידים" בתפריט
    const badge = document.getElementById('badge-leads');
    if (badge) {
      if (rows.length) { badge.textContent = rows.length; badge.classList.remove('hidden'); }
      else badge.classList.add('hidden');
    }
    if (rows.length) showFollowupPopup(rows);
  } catch (e) { console.error('follow-up reminder', e); }
}

function showFollowupPopup(rows) {
  emuEnsureStyles();
  const ov = document.createElement('div');
  ov.className = 'emu-overlay';
  const list = rows.slice(0, 12).map(l =>
    `<li style="display:flex;justify-content:space-between;gap:10px;padding:8px 4px;border-bottom:1px solid #eee;cursor:pointer"
         data-id="${l.id}">
       <span><b>${esc(l.name)}</b>${l.phone ? ` · <span dir="ltr">${esc(l.phone)}</span>` : ''}</span>
       <span style="color:@@COLOR_GRAD@@;white-space:nowrap">${heDate(l.follow_up)}</span>
     </li>`).join('');
  ov.innerHTML = `<div class="emu-oops" style="max-width:440px;text-align:right">
      <div style="text-align:center" class="ic">⏰</div>
      <p style="text-align:center;margin:8px 0 6px"><b>תזכורת פולו-אפ</b><br>
        <span style="font-size:.9rem;color:#555">${rows.length} לידים למעקב היום או באיחור</span></p>
      <ul style="list-style:none;margin:6px 0 16px;padding:0;max-height:46vh;overflow:auto">${list}</ul>
      <div style="display:flex;gap:8px;justify-content:center">
        <button class="btn" id="emuGoLeads">פתח לידים</button>
        <button class="btn btn-ghost" id="emuLater">אחר כך</button>
      </div>
    </div>`;
  const close = () => ov.remove();
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  ov.querySelector('#emuLater').addEventListener('click', close);
  ov.querySelector('#emuGoLeads').addEventListener('click', () => { close(); openPage('leads'); });
  ov.querySelectorAll('li[data-id]').forEach(li =>
    li.addEventListener('click', () => { const id = Number(li.dataset.id); close(); openPage('leads').then(() => openLeadCard(id)); }));
  document.body.appendChild(ov);
}

/* ---------- תזכורת פולו-אפ מתוזמנת — קופצת בשעה שנקבעה, כל עוד הסוכן מחובר ---------- */
let _fuTimer = null;
let _fuSnooze = {}; // id -> חותמת זמן שאחריה מותר להתריע שוב (דחיינות)
function _fuKey() { return 'fu_notified_' + today(); }
function _fuSet() { try { return new Set(JSON.parse(localStorage.getItem(_fuKey()) || '[]')); } catch (e) { return new Set(); } }
function fuMark(id) { const s = _fuSet(); s.add(id); localStorage.setItem(_fuKey(), JSON.stringify([...s])); }
function fuUnmark(id) { const s = _fuSet(); s.delete(id); localStorage.setItem(_fuKey(), JSON.stringify([...s])); }
function fuClear(id) { fuUnmark(id); delete _fuSnooze[id]; } // בעריכת מעקב — מאפשר התרעה מחדש על השעה החדשה

function startFollowupScheduler() {
  if (_fuTimer) return;                       // כבר פועל
  checkTimedFollowups();                       // בדיקה מיידית בכניסה
  // בדיקה כל 3 דקות (היה 45 שניות). כל בדיקה יורה שאילתה למסד, ולסירוגין
  // כל 45 שניות זה עומס רקע מתמשך על מכונת ה-DB הקטנה שגוזל מהמעבד. תזכורת
  // מעקב שמופיעה עד 3 דקות אחרי השעה עדיין בזמן — הרווח בביצועים שווה זאת.
  _fuTimer = setInterval(checkTimedFollowups, 180000);
}

async function checkTimedFollowups() {
  if (!['admin', 'sales'].includes(profile.role)) return;
  const mine = myAgentId();
  if (mine == null) return;                    // בלי סוכן משויך — אין למי להתריע
  try {
    const { data } = await db.from('leads')
      .select('id,name,phone,follow_up,follow_up_time,agent_id,status')
      .eq('agent_id', mine)
      .not('status', 'in', '("won","lost")')
      .not('follow_up', 'is', null)
      .not('follow_up_time', 'is', null)
      .lte('follow_up', today());
    const now = new Date();
    const notified = _fuSet();
    for (const l of (data || [])) {
      if (notified.has(l.id)) continue;
      if (_fuSnooze[l.id] && now.getTime() < _fuSnooze[l.id]) continue;
      const t = (l.follow_up_time.length <= 5 ? l.follow_up_time + ':00' : l.follow_up_time);
      const due = new Date(l.follow_up + 'T' + t);
      if (due <= now) { fuMark(l.id); popFollowupNow(l); }
    }
  } catch (e) { console.error('timed follow-up', e); }
}

function popFollowupNow(l) {
  emuEnsureStyles();
  const ov = document.createElement('div');
  ov.className = 'emu-overlay';
  const _t = new Date(Date.now() + 86400000);
  const tomStr = _t.getFullYear() + '-' + String(_t.getMonth() + 1).padStart(2, '0') + '-' + String(_t.getDate()).padStart(2, '0');
  ov.innerHTML = `<div class="emu-oops" style="max-width:440px">
      <div class="ic">⏰</div>
      <p style="margin:10px 0 6px"><b>הגיע הזמן לחזור ל${esc(l.name)}</b><br>
        ${l.phone ? `<span dir="ltr">${esc(l.phone)}</span> · ` : ''}מעקב ל-${heDate(l.follow_up)} ${esc((l.follow_up_time || '').slice(0, 5))}</p>
      <div id="fuMain" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px">
        <button class="btn btn-sm" id="fuDone">✓ בוצע</button>
        <button class="btn btn-sm btn-ghost" id="fuRemind">⏰ הזכר לי בעוד</button>
        ${l.phone ? `<a class="btn btn-sm btn-ghost" href="tel:${esc(l.phone)}">📞 חייג</a>` : ''}
      </div>
      <div id="fuSnoozeOpts" class="hidden">
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px">
          <button class="btn btn-sm btn-ghost" data-h="1">שעה</button>
          <button class="btn btn-sm btn-ghost" data-h="2">שעתיים</button>
          <button class="btn btn-sm btn-ghost" data-h="3">3 שעות</button>
          <button class="btn btn-sm btn-ghost" data-h="4">4 שעות</button>
          <button class="btn btn-sm btn-ghost" id="fuOtherDay">📅 יום אחר</button>
        </div>
        <div id="fuDayPick" class="hidden" style="display:flex;gap:6px;justify-content:center;align-items:center;margin-top:10px">
          <input type="date" id="fuDayInput" value="${tomStr}" style="padding:6px 8px;border:1px solid var(--line,#e5e7eb);border-radius:8px">
          <button class="btn btn-sm" id="fuDayGo">אישור</button>
        </div>
        <div style="text-align:center;margin-top:8px"><a id="fuBack" style="cursor:pointer;color:#8890a6">↩ חזרה</a></div>
      </div>
    </div>`;
  const close = () => ov.remove();
  // אין סגירה בלחיצה בחוץ ואין כפתור סגירה — חייבים 'בוצע' או 'הזכר לי בעוד'
  ov.querySelector('#fuDone').addEventListener('click', async () => { await fuMarkDone(l.id); close(); });
  ov.querySelector('#fuRemind').addEventListener('click', () => {
    ov.querySelector('#fuMain').classList.add('hidden');
    ov.querySelector('#fuSnoozeOpts').classList.remove('hidden');
  });
  ov.querySelector('#fuBack').addEventListener('click', () => {
    ov.querySelector('#fuSnoozeOpts').classList.add('hidden');
    ov.querySelector('#fuDayPick').classList.add('hidden');
    ov.querySelector('#fuMain').classList.remove('hidden');
  });
  ov.querySelectorAll('#fuSnoozeOpts button[data-h]').forEach(b =>
    b.addEventListener('click', async () => { await fuSnoozeHours(l.id, Number(b.dataset.h)); close(); }));
  ov.querySelector('#fuOtherDay').addEventListener('click', () => ov.querySelector('#fuDayPick').classList.remove('hidden'));
  ov.querySelector('#fuDayGo').addEventListener('click', async () => {
    const v = ov.querySelector('#fuDayInput').value;
    if (!v) { toast('בחר תאריך', true); return; }
    await fuSnoozeDate(l.id, v); close();
  });
  document.body.appendChild(ov);
}

/* בוצע — מסיר את תזכורת המעקב הנוכחית */
async function fuMarkDone(id) {
  try {
    await run(db.from('leads').update({ follow_up: null, follow_up_time: null }).eq('id', id));
    const l = (typeof _leads !== 'undefined') ? _leads.find(x => x.id === id) : null;
    if (l) { l.follow_up = null; l.follow_up_time = null; }
    fuClear(id);
    try { await addInteraction('lead', id, 'תזכורת פולו-אפ — סומן כבוצע'); } catch (e) {}
    toast('סומן כבוצע ✓');
    if (typeof maybeFollowupReminder === 'function') maybeFollowupReminder();
  } catch (e) { toast('שגיאה', true); }
}
function _fuPad(n) { return String(n).padStart(2, '0'); }
async function fuSnoozeHours(id, hours) {
  const t = new Date(Date.now() + hours * 3600000);
  const date = `${t.getFullYear()}-${_fuPad(t.getMonth() + 1)}-${_fuPad(t.getDate())}`;
  const time = `${_fuPad(t.getHours())}:${_fuPad(t.getMinutes())}`;
  const label = hours === 1 ? 'שעה' : hours === 2 ? 'שעתיים' : hours + ' שעות';
  await _fuApplySnooze(id, date, time, 'אזכיר בעוד ' + label);
}
async function fuSnoozeDate(id, date) {
  const l = (typeof _leads !== 'undefined') ? _leads.find(x => x.id === id) : null;
  const time = (l && l.follow_up_time) ? l.follow_up_time.slice(0, 5) : '09:00';
  await _fuApplySnooze(id, date, time, 'המעקב נדחה ל-' + heDate(date));
}
async function _fuApplySnooze(id, date, time, msg) {
  try {
    await run(db.from('leads').update({ follow_up: date, follow_up_time: time }).eq('id', id));
    const l = (typeof _leads !== 'undefined') ? _leads.find(x => x.id === id) : null;
    if (l) { l.follow_up = date; l.follow_up_time = time; }
    fuClear(id);
    toast(msg);
    if (typeof maybeFollowupReminder === 'function') maybeFollowupReminder();
  } catch (e) { toast('שגיאה', true); }
}

/* ---------- זיהוי שיחה נכנסת (Voicenter Screen-Pop) ---------- */
async function handleIncomingCall() {
  const raw = new URLSearchParams(location.search).get('call');
  if (!raw) return;
  history.replaceState(null, '', location.pathname);
  const digits = normPhone(raw).slice(-9);
  if (!digits) return;
  try {
    const [ld, cu] = await Promise.all([
      db.from('leads').select('id,name,phone').ilike('phone', '%' + digits + '%').limit(5),
      db.from('customers').select('id,name,phone').ilike('phone', '%' + digits + '%').limit(5),
    ]);
    const leads = ld.data || [], custs = cu.data || [];
    if (custs.length && !leads.length) { openPage('customers').then(() => window.openCustomerCard && openCustomerCard(custs[0].id)); return; }
    if (leads.length && !custs.length) { openPage('leads').then(() => openLeadCard(leads[0].id)); return; }
    if (leads.length && custs.length) { showCallChooser(raw, leads[0], custs[0]); return; }
    openPage('leads').then(() => { leadQuickAdd(); setTimeout(() => { const el = document.getElementById('f_phone'); if (el) el.value = raw; }, 60); });
  } catch (e) { console.error('incoming call', e); }
}

function showCallChooser(phone, lead, cust) {
  emuEnsureStyles();
  const ov = document.createElement('div');
  ov.className = 'emu-overlay';
  ov.innerHTML = `<div class="emu-oops" style="max-width:400px">
      <div class="ic">📞</div>
      <p style="margin:10px 0 6px"><b>שיחה מ-${esc(phone)}</b><br>המספר קיים גם כליד וגם כלקוח — מה לפתוח?</p>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px">
        <button class="btn btn-sm" id="ccCust">לקוח: ${esc(cust.name)}</button>
        <button class="btn btn-sm btn-ghost" id="ccLead">ליד: ${esc(lead.name)}</button>
        <button class="btn btn-sm btn-ghost" id="ccClose">סגור</button>
      </div>
    </div>`;
  const close = () => ov.remove();
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  ov.querySelector('#ccClose').addEventListener('click', close);
  ov.querySelector('#ccCust').addEventListener('click', () => { close(); openPage('customers').then(() => window.openCustomerCard && openCustomerCard(cust.id)); });
  ov.querySelector('#ccLead').addEventListener('click', () => { close(); openPage('leads').then(() => openLeadCard(lead.id)); });
  document.body.appendChild(ov);
}

/* עטיפת afterLogin (מוגדר ב-app.js) כדי להפעיל את התזכורת אחרי הכניסה —
   בלי לגעת ב-app.js או ב-index.html */
(function () {
  const orig = window.afterLogin;
  if (typeof orig === 'function' && !orig._emuWrapped) {
    const wrapped = async function () {
      const r = await orig.apply(this, arguments);
      try { await maybeFollowupReminder(); startFollowupScheduler(); handleIncomingCall(); } catch (e) { console.error(e); }
      return r;
    };
    wrapped._emuWrapped = true;
    window.afterLogin = wrapped;
  }
})();
