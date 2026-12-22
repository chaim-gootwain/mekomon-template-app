/* ============================================================
sales.js — חוזים והצעות מחיר
------------------------------------------------------------
חוזים: חבילות פרסום, מעקב ניצול, התראת פרסום אחרון
הצעות מחיר: בחירת פריטים מהמחירון ← PDF מעוצב (חלון הדפסה)
המחירים לא כוללים מע"מ (לפי המחירון) — ההצעה מציגה מע"מ בנפרד
============================================================ */

'use strict';

const VAT_PCT = 18; // מע"מ בישראל — לעדכון כאן אם ישתנה

/* ==================== חוזים ==================== */

let _contracts = [];

let _ctUsed = {};
let _ctUse = {}; // פירוק ניצול לכל חוזה (ctUsageBreakdown)
let _ctFilter = 'active';
let _ctView = (() => { try { return localStorage.getItem('contracts_view') || 'cards'; } catch (e) { return 'cards'; } })();

Pages.contracts = {
render: async (el) => {
// שיוך אוטומטי של מודעות לא משויכות לחבילות הפעילות (אותו לקוח, אותו גודל) — לפני חישוב הניצול
if (typeof pkgAutoLink === 'function') {
  try {
    const _act = (await db.from('contracts').select('customer_id').eq('active', true)).data || [];
    if (_act.length) await pkgAutoLink(_act.map(r => r.customer_id));
  } catch (e) { }
}
// runAll — מעל 1000 שורות חוזים/מודעות המונים נחתכו ומדדי ניצול שיקרו
_contracts = await runAll((f, t) => db.from('contracts').select('*').order('created_at', { ascending: false }).order('id').range(f, t));

// חישוב ניצול לכל החוזים: מה פורסם בפועל, מה שוריין לגיליון שעוד לא יצא,
// ופרסומים שנוצלו לפני הזנת החוזה (used_offset) — אותו חישוב כמו בכרטיס הלקוח
const ads = await runAll((f, t) => db.from('ads').select('contract_id,status,issue_id,page_number').not('contract_id', 'is', null).order('id').range(f, t));
const _iss = await runAll((f, t) => db.from('issues').select('id,status,publish_date').order('id').range(f, t));
const _issSt = {}, _issInfo = {};
_iss.forEach(i => { _issSt[i.id] = i.status; _issInfo[i.id] = i; });
// מודעות שפורסמו ולא שויכו לחוזה — לזיהוי פרסום מהחוזה שחויב בנפרד
let _unl = [];
try { _unl = await runAll((f, t) => db.from('ads').select('id,customer_id,issue_id,price,price_item_id,status,contract_id,deal_stage').is('contract_id', null).eq('status', 'published').order('id').range(f, t)); } catch (e) { }
_ctUsed = {}; _ctUse = {};
_contracts.forEach(c => {
const u = ctUsageBreakdown(c, ads, _issSt);
const _sus = c.active ? ctUnlinkedSuspects(c, _unl, _issInfo) : [];
u.suspects = _sus.length; u.billedSuspects = _sus.filter(a => ['invoiced', 'paid'].includes(a.deal_stage)).length;
_ctUse[c.id] = u; _ctUsed[c.id] = u.used;
});
_ctInjectCss();

// מדדים עליונים — על החוזים הפעילים
const act = _contracts.filter(c => c.active);
const left = c => Math.max(0, (Number(c.total_inserts) || 0) - (_ctUsed[c.id] || 0));
const kpiValue = act.reduce((s, c) => s + (Number(c.total_price) || 0), 0);
const kpiLeft = act.reduce((s, c) => s + left(c), 0);
const kpiEnding = act.filter(_ctEnding).length;
const kpi = (icon, label, val, sub, filter, tone) => `
  <button class="ct-kpi${tone ? ' ' + tone : ''}" ${filter ? `onclick="contractsFilter('${filter}')"` : 'disabled'}>
    <span class="ct-kpi-ic">${icon}</span>
    <span class="ct-kpi-tx"><span class="ct-kpi-v">${val}</span><span class="ct-kpi-l">${label}</span>${sub ? `<span class="ct-kpi-s">${sub}</span>` : ''}</span>
  </button>`;

el.innerHTML = `<div class="ct-page">
<div class="page-head ct-head">
  <div><h2>חוזים וחבילות</h2><div class="muted" style="font-size:.85rem">מעקב ניצול, חידושים והפקת חשבוניות</div></div>
  <button class="btn" onclick="contractAdd()">＋ חוזה חדש</button>
</div>
<div class="ct-kpis">
  ${kpi('📄', 'חוזים פעילים', act.length, _contracts.length - act.length ? (_contracts.length - act.length) + ' הסתיימו' : '', 'active')}
  ${kpi('💰', 'שווי החוזים הפעילים', money(kpiValue), 'לפני מע"מ', '')}
  ${kpi('🗞️', 'פרסומים שנותרו', kpiLeft, 'בכל החוזים הפעילים', '')}
  ${kpi('⏳', 'לקראת סיום', kpiEnding, kpiEnding ? 'הזדמנות לחידוש' : 'אין כרגע', 'ending', kpiEnding ? 'warn' : '')}
</div>
<div class="ct-bar">
  <input id="ctSearch" class="ct-search" placeholder="🔎 חיפוש לקוח / חבילה / סוכן..." oninput="contractsDraw()">
  <div class="ct-seg" id="ctSeg"></div>
  <div class="ct-seg ct-view">
    <button class="${_ctView === 'cards' ? 'on' : ''}" onclick="contractsView('cards')" title="כרטיסים">▦</button>
    <button class="${_ctView === 'table' ? 'on' : ''}" onclick="contractsView('table')" title="טבלה">☰</button>
  </div>
</div>
<div id="contractsTable"></div></div>`;
contractsDraw();
}
};

/* חוזה פעיל שנותר בו פרסום אחרון (או פחות) */
function _ctEnding(c) { return c.active && ((Number(c.total_inserts) || 0) - (_ctUsed[c.id] || 0)) <= 1; }

function contractsFilter(f) { _ctFilter = f; contractsDraw(); }
function contractsView(v) {
  _ctView = v;
  try { localStorage.setItem('contracts_view', v); } catch (e) { }
  document.querySelectorAll('.ct-view button').forEach((b, i) => b.classList.toggle('on', (i === 0) === (v === 'cards')));
  contractsDraw();
}

function contractsDraw() {
  const box = document.getElementById('contractsTable'); if (!box) return;
  const q = (document.getElementById('ctSearch')?.value || '').trim().toLowerCase();
  const segs = [['active', 'פעילים', c => c.active], ['ending', 'לקראת סיום', _ctEnding], ['done', 'הסתיימו', c => !c.active], ['all', 'הכל', () => true]];
  const seg = document.getElementById('ctSeg');
  if (seg) seg.innerHTML = segs.map(([k, t, fn]) => `<button class="${_ctFilter === k ? 'on' : ''}" onclick="contractsFilter('${k}')">${t} <span>${_contracts.filter(fn).length}</span></button>`).join('');
  const fn = (segs.find(x => x[0] === _ctFilter) || segs[3])[2];
  const rows = _contracts.filter(fn).filter(c => !q || [nameOf('customers', c.customer_id), nameOf('priceList', c.price_item_id), nameOf('agents', c.agent_id), c.notes]
    .some(v => String(v || '').toLowerCase().includes(q)));
  const canInv = typeof invoicesOn === 'function' && invoicesOn() && ['admin', 'sales'].includes(profile.role);
  const invBtn = r => canInv ? `<button class="btn btn-sm btn-ghost" onclick="event.stopPropagation(); contractInvoice(${r.id})" title="הפק חשבונית על החבילה">🧾 חשבונית</button>` : '';
  const status = r => r.active
    ? (_ctEnding(r) ? '<span class="pill red">אחרון!</span>' : r.skip_next ? '<span class="pill amber">מדלג שבוע</span>' : '<span class="pill green">פעיל</span>')
    : '<span class="pill">הסתיים</span>';
  const usage = r => {
    const b = _ctUse[r.id] || { total: Number(r.total_inserts) || 0, used: 0, published: 0, reserved: 0, stuck: 0, suspects: 0 };
    const total = b.total, used = b.used;
    return { ...b, total, used, left: Math.max(0, total - used), pct: total ? Math.min(100, Math.round(b.published / total * 100)) : 0 };
  };
  // שורת פירוט: שוריין לגיליון הבא / לא סומן "פורסמה" / מודעות לא משויכות
  const usageNote = u => [
    u.reserved ? `${u.reserved} שוריינו לגיליון שעוד לא יצא` : '',
    u.printedOnly ? `<span style="color:var(--warn)">⚠ ${u.printedOnly} הודפסו לפי אמת מול מודפס ולא סומנו "פורסמה"</span>` : '',
    u.notPrinted ? `<span style="color:var(--warn)">⚠ ${u.notPrinted} לא הודפסו בגיליון שיצא — עדיין נספרות, לבטל אם לא יפורסמו</span>` : '',
    u.suspects ? `<span style="color:var(--warn)">⚠ ${u.suspects} מודעות שפורסמו לא משויכות לחוזה</span>` : '',
  ].filter(Boolean).join(' · ');
  // מודעות שחויבו בנפרד ונראות חלק מהחוזה — נספרות רק אחרי אישור
  const canLink = ['admin', 'sales'].includes(profile.role) && typeof pkgLinkBilledOpen === 'function';
  const linkBtn = (r, u) => (canLink && r.active && u.billedSuspects && u.left) ? `<button class="btn btn-sm btn-ghost" style="font-size:.76rem;border:1px dashed #f59e0b;color:#92400e" onclick="event.stopPropagation(); pkgLinkBilledOpen(${r.id})" title="מודעות שפורסמו מתחילת החוזה וחויבו בנפרד — לאשר אם לספור אותן בחוזה">🔗 לספור בחוזה (${u.billedSuspects})</button>` : '';
  const perAd = r => money(Math.round((Number(r.total_price) || 0) / ((Number(r.total_inserts) || 1)) * 100) / 100);
  const empty = _contracts.length ? 'אין חוזים שמתאימים לסינון' : 'אין חוזים — צור חבילה ראשונה';

  if (_ctView === 'table') {
    box.className = 'card';
    renderTable(box, rows, [
      { h: 'לקוח', f: r => `<b>${esc(nameOf('customers', r.customer_id))}</b>` },
      { h: 'חבילה', f: r => esc(nameOf('priceList', r.price_item_id)) + ' × ' + r.total_inserts },
      { h: 'פורסמו', f: r => { const u = usage(r); const n = usageNote(u); return `<div style="min-width:110px">${u.published}/${u.total}<div class="progress" style="margin-top:4px"><div style="width:${u.pct}%"></div></div>${n ? `<div class="muted" style="font-size:.74rem;margin-top:3px">${n}</div>` : ''}${linkBtn(r, u)}</div>`; } },
      { h: 'מחיר כולל', f: r => money(r.total_price) },
      { h: 'למודעה', f: perAd },
      { h: 'סוכן', f: r => esc(nameOf('agents', r.agent_id)) },
      { h: 'מצב', f: status },
      { h: '', f: invBtn },
    ], { onRow: r => contractEdit(r.id), empty });
    return;
  }

  box.className = '';
  if (!rows.length) { box.innerHTML = `<div class="card"><div class="empty">${empty}</div></div>`; return; }
  box.innerHTML = `<div class="ct-grid">${rows.map(r => {
    const u = usage(r);
    const tone = !r.active ? 'done' : _ctEnding(r) ? 'ending' : '';
    return `<div class="ct-card ${tone}" onclick="contractEdit(${r.id})" role="button" tabindex="0" onkeydown="if(event.key==='Enter')contractEdit(${r.id})">
      <div class="ct-card-top">
        <div class="ct-name">${esc(nameOf('customers', r.customer_id))}</div>
        ${status(r)}
      </div>
      <div class="ct-pkg">${esc(nameOf('priceList', r.price_item_id) || 'חבילה')} · ${u.total} פרסומים</div>
      <div class="ct-use">
        <div class="ct-use-n"><b>${u.published}</b><span>מתוך ${u.total} פורסמו</span></div>
        <div class="ct-use-l">${r.active ? (u.left ? 'נותרו ' + u.left : 'נוצל במלואו') : ''}</div>
      </div>
      <div class="ct-prog"><div style="width:${u.pct}%"></div></div>
      ${usageNote(u) ? `<div class="muted" style="font-size:.76rem;margin-top:-4px">${usageNote(u)}</div>` : ''}
      ${linkBtn(r, u) ? `<div>${linkBtn(r, u)}</div>` : ''}
      <div class="ct-meta">
        <div><span>מחיר כולל</span><b>${money(r.total_price)}</b></div>
        <div><span>למודעה</span><b>${perAd(r)}</b></div>
        <div><span>סוכן</span><b>${esc(nameOf('agents', r.agent_id) || '—')}</b></div>
      </div>
      <div class="ct-foot">
        <span class="muted">${r.start_date ? 'מ-' + esc(heDate(r.start_date)) : ''}</span>
        ${invBtn(r)}
      </div>
    </div>`;
  }).join('')}</div>`;
}

function _ctInjectCss() {
  if (document.getElementById('ctCss')) return;
  const st = document.createElement('style');
  st.id = 'ctCss';
  st.textContent = `
.ct-page h2{font-weight:700;letter-spacing:-.01em}
.ct-head h2{margin:0}
.ct-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px}
.ct-kpi{display:flex;align-items:center;gap:12px;text-align:right;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;box-shadow:var(--shadow-sm,0 1px 4px rgba(0,0,0,.06));font:inherit;color:inherit;cursor:pointer;transition:transform .15s ease,box-shadow .15s ease}
.ct-kpi:disabled{cursor:default}
.ct-kpi:not(:disabled):hover{transform:translateY(-2px);box-shadow:var(--shadow-md,0 4px 16px rgba(0,0,0,.1))}
.ct-kpi-ic{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;font-size:1.25rem;background:var(--brand-light);flex-shrink:0}
.ct-kpi-tx{display:flex;flex-direction:column;min-width:0}
.ct-kpi-v{font-size:1.35rem;font-weight:800;color:var(--brand-dark);line-height:1.15}
.ct-kpi-l{font-size:.82rem;color:var(--ink);font-weight:600}
.ct-kpi-s{font-size:.74rem;color:var(--muted)}
.ct-kpi.warn{border-color:#fcd9b6;background:linear-gradient(0deg,#fff7ed,var(--card))}
.ct-kpi.warn .ct-kpi-ic{background:#ffedd5}
.ct-kpi.warn .ct-kpi-v{color:var(--warn)}
.ct-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px}
.ct-search{flex:1 1 220px;min-width:0;border:1px solid var(--line);border-radius:999px;padding:9px 16px;background:var(--card);font:inherit}
.ct-search:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-light)}
.ct-seg{display:inline-flex;background:var(--card);border:1px solid var(--line);border-radius:999px;padding:3px;gap:2px;flex-wrap:wrap}
.ct-seg button{border:0;background:transparent;font:inherit;font-size:.85rem;padding:6px 12px;border-radius:999px;cursor:pointer;color:var(--muted)}
.ct-seg button span{font-size:.75rem;opacity:.75;margin-right:3px}
.ct-seg button.on{background:var(--brand);color:#fff}
.ct-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px}
.ct-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;box-shadow:var(--shadow-sm,0 1px 4px rgba(0,0,0,.06));cursor:pointer;display:flex;flex-direction:column;gap:10px;position:relative;overflow:hidden;transition:transform .15s ease,box-shadow .15s ease,border-color .15s ease}
.ct-card::before{content:"";position:absolute;inset-inline-start:0;top:0;bottom:0;width:4px;background:var(--brand)}
.ct-card:hover,.ct-card:focus-visible{transform:translateY(-2px);box-shadow:var(--shadow-md,0 4px 16px rgba(0,0,0,.1));border-color:var(--brand);outline:none}
.ct-card.ending::before{background:var(--accent)}
.ct-card.ending{background:linear-gradient(180deg,#fff7f5,var(--card) 55%)}
.ct-card.done{opacity:.72}
.ct-card.done::before{background:var(--line)}
.ct-card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.ct-name{font-weight:800;font-size:1.05rem;color:var(--ink);line-height:1.3}
.ct-pkg{font-size:.85rem;color:var(--muted);margin-top:-6px}
.ct-use{display:flex;justify-content:space-between;align-items:baseline}
.ct-use-n b{font-size:1.6rem;color:var(--brand-dark);line-height:1}
.ct-use-n span{color:var(--muted);font-size:.85rem;margin-right:6px}
.ct-use-l{font-size:.82rem;font-weight:600;color:var(--ink)}
.ct-card.ending .ct-use-l{color:var(--accent)}
.ct-prog{height:8px;border-radius:99px;background:var(--brand-light);overflow:hidden}
.ct-prog>div{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--brand),var(--brand-dark))}
.ct-card.ending .ct-prog>div{background:var(--accent)}
.ct-meta{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;border-top:1px dashed var(--line);padding-top:10px}
.ct-meta div{display:flex;flex-direction:column;min-width:0}
.ct-meta span{font-size:.72rem;color:var(--muted)}
.ct-meta b{font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ct-foot{display:flex;justify-content:space-between;align-items:center;font-size:.8rem;min-height:28px}
@media (max-width:600px){.ct-kpis{grid-template-columns:1fr 1fr}.ct-kpi{padding:12px}.ct-kpi-ic{display:none}.ct-grid{grid-template-columns:1fr}}
`;
  document.head.appendChild(st);
}

const CONTRACT_FIELDS = [
{ name: 'customer_id', label: 'לקוח', type: 'customer', required: true },
{ name: 'agent_id', label: 'סוכן', type: 'select', options: 'agents' },
{ name: 'price_item_id', label: 'סוג מודעה (מהמחירון)', type: 'select', options: 'priceList', required: true },
{ name: 'total_inserts', label: 'מספר פרסומים בחבילה', type: 'number', required: true, default: 13 },
{ name: 'total_price', label: 'מחיר כולל לחבילה (₪, לפני מע"מ)', type: 'number', required: true },
{ name: 'commission_pct', label: '% עמלה מיוחד (ריק = לפי הסוכן)', type: 'number' },
{ name: 'start_date', label: 'תאריך התחלה', type: 'date', default: '' },
{ name: 'active', label: 'פעיל', type: 'checkbox', default: true },
{ name: 'skip_next', label: 'דלג על הגיליון הקרוב', type: 'checkbox' },
{ name: 'notes', label: 'הערות', type: 'textarea' },
];

function contractAdd() {
const f = CONTRACT_FIELDS.map(x => ({ ...x }));
f.find(x => x.name === 'start_date').default = today();
openForm('חוזה חדש', f, {}, async (rec) => {
// ברירת מחדל לסוכן: הסוכן הקבוע של הלקוח
if (!rec.agent_id) {
const cust = cache.customers.find(c => c.id === rec.customer_id);
if (cust) rec.agent_id = cust.agent_id;
}
await run(db.from('contracts').insert(rec));
// מודעות קיימות של הלקוח באותו גודל — נספרות מיד בחבילה החדשה
if (typeof pkgAutoLink === 'function') { const _n = await pkgAutoLink([rec.customer_id]); if (_n) toast(`🔗 ${_n} מודעות קיימות שויכו לחבילה`); }
await addInteraction('customer', rec.customer_id,
`נחתם חוזה: ${nameOf('priceList', rec.price_item_id)} × ${rec.total_inserts} תמורת ${money(rec.total_price)}`);
toast('החוזה נוצר — מודעות ייווצרו אוטומטית לכל גיליון');
openPage('contracts');
});
}

async function contractEdit(id) {
// כשהכרטיס נפתח שלא מדף החוזים המטמון עשוי להיות ריק — נטען מהמסד במקום לקרוס
let c = (_contracts || []).find(x => x.id === id);
if (!c) c = (await run(db.from('contracts').select('*').eq('id', id).limit(1)))[0];
if (!c) { toast('החוזה לא נמצא', true); return; }
openForm('עריכת חוזה — ' + nameOf('customers', c.customer_id), CONTRACT_FIELDS, c, async (rec) => {
await run(db.from('contracts').update(rec).eq('id', id));
toast('נשמר');
openPage('contracts');
});
}

/* הפקת חשבונית על חבילת החוזה — עסקה / מס / מס-קבלה (דרך EZcount + סנכרון לחוב) */
let _ciCust = null, _ciLines = null;
async function contractInvoice(contractId) {
  const ct = (_contracts || []).find(x => x.id === contractId) || (await run(db.from('contracts').select('*').eq('id', contractId).limit(1)))[0];
  if (!ct) { toast('חוזה לא נמצא', true); return; }
  const cust = (typeof _customers !== 'undefined' && (_customers || []).find(x => x.id === ct.customer_id))
    || (cache.customers || []).find(x => x.id === ct.customer_id)
    || await custLoad(ct.customer_id);
  if (!cust) { toast('לקוח לא נמצא', true); return; }
  _ciCust = cust;
  _ciLines = [{ details: 'חבילת פרסום — ' + (nameOf('priceList', ct.price_item_id) || '') + ' × ' + ct.total_inserts, amount: 1, price: Number(ct.total_price) || 0 }];
  document.getElementById('ciOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'ciOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  const close = "document.getElementById('ciOv').remove();";
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:14px;padding:18px;max-width:440px;width:92%;direction:rtl">
    <h3 style="margin:0 0 4px">🧾 הפקת חשבונית מהחוזה — ${esc(cust.name)}</h3>
    <p class="muted" style="font-size:.83rem;margin:0 0 14px">${esc(_ciLines[0].details)} · ${money(_ciLines[0].price)} (לפני מע"מ)</p>
    <div style="display:flex;flex-direction:column;gap:10px">
      <button class="btn" onclick="${close} invOpenModal(_ciCust, 'proforma', false, {lines:_ciLines, contractId:${ct.id}})">חשבון עסקה</button>
      <button class="btn" onclick="${close} invOpenModal(_ciCust, 'tax_invoice', false, {lines:_ciLines, contractId:${ct.id}})">חשבונית מס</button>
      <button class="btn" onclick="${close} invOpenModal(_ciCust, 'invoice_receipt', true, {lines:_ciLines, vatInc:false, contractId:${ct.id}})">חשבונית מס קבלה</button>
      ${typeof invIssueFromAds === 'function' ? `<button class="btn btn-ghost" style="border:1px dashed var(--line,#cbd5e1)" onclick="${close} contractInvoiceUnbilled(${ct.id})" title="חיוב רק המודעות של החוזה שעדיין לא הופקה להן חשבונית">🎯 רק מודעות שטרם חויבו</button>` : ''}
      <button class="btn btn-ghost" onclick="${close}">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
}

/* חיוב רק המודעות של החוזה שטרם הופקה להן חשבונית (deal_stage לא invoiced/paid) */
async function contractInvoiceUnbilled(contractId) {
  const ct = (_contracts || []).find(x => x.id === contractId) || (await run(db.from('contracts').select('*').eq('id', contractId).limit(1)))[0];
  if (!ct) { toast('חוזה לא נמצא', true); return; }
  const cust = (typeof _customers !== 'undefined' && (_customers || []).find(x => x.id === ct.customer_id))
    || (cache.customers || []).find(x => x.id === ct.customer_id)
    || await custLoad(ct.customer_id);
  const ads = (await run(db.from('ads').select('*').eq('contract_id', contractId).not('status', 'in', '("cancelled","rejected")'))) || [];
  const unbilled = ads.filter(a => !['invoiced', 'paid'].includes(a.deal_stage));
  if (!unbilled.length) { toast('כל מודעות החוזה כבר חויבו', true); return; }
  if (typeof invIssueFromAds === 'function') await invIssueFromAds(cust, unbilled, 'חוזה #' + ct.id + ' — ' + unbilled.length + ' מודעות שטרם חויבו');
  else toast('פונקציית ההפקה לא זמינה', true);
}

/* ==================== הצעות מחיר ==================== */

let _quotes = [];
let _quoteItems = []; // הפריטים בהצעה הנוכחית שנבנית

Pages.quotes = {
render: async (el) => {
_quotes = await run(db.from('quotes').select('*').order('created_at', { ascending: false }).limit(100));
el.innerHTML = `
<div class="page-head">
<h2>הצעות מחיר</h2>
<button class="btn" onclick="openQuoteForm({})">+ הצעה חדשה</button>
</div>
<div class="card" id="quotesTable"></div>`;
renderTable(document.getElementById('quotesTable'), _quotes, [
{ h: 'תאריך', f: r => heDate(r.created_at) },
{ h: 'נמען', f: r => `<b>${esc(r.recipient_name)}</b>` },
{ h: 'פריטים', f: r => (r.items || []).map(i => esc(i.name)).join(', ') },
{ h: 'הנחה', f: r => money(r.discount) || '—' },
{ h: 'סה"כ (לפני מע"מ)', f: r => money(r.total) },
{ h: 'חתימת לקוח', f: r => r.signed_at
? `<span class="pill green">✓ נחתם ${heDate(r.signed_at)}</span>`
: `<button class="btn btn-sm btn-ghost" onclick="event.stopPropagation();quoteShare(${r.id})">🖊 שלח לחתימה</button>` },
], { onRow: r => quotePrint(r), empty: 'אין הצעות מחיר' });
}
};

/* שיתוף קישור לחתימה דיגיטלית (וואטסאפ / מייל / העתקה) */
function quoteShare(id) {
const q = (_quotes || []).find(x => x.id === id);
if (!q) return;
if (!q.sign_token) { toast('הרץ קודם את מיגרציית החתימה במסד הנתונים', true); return; }
const base = location.href.replace(/index\.html.*$/, '').replace(/#.*$/, '').replace(/\/$/, '');
const url = base + '/sign/?t=' + q.sign_token;
const paper = (cache.settings && cache.settings.paper_name) || '@@PAPER_NAME@@';
const txt = 'שלום, מצורפת הצעת מחיר מ' + paper + ' לצפייה ולחתימה דיגיטלית: ' + url;
let wa = '';
if (q.recipient_phone) { let ph = String(q.recipient_phone).replace(/\D/g, ''); if (ph.startsWith('0')) ph = '972' + ph.slice(1); wa = `<a class="btn" style="background:#25d366;color:#fff;text-decoration:none" target="_blank" rel="noopener" href="https://wa.me/${ph}?text=${encodeURIComponent(txt)}">💬 וואטסאפ</a>`; }
let mail = '';
if (q.recipient_email) { mail = `<a class="btn btn-ghost" style="text-decoration:none" href="mailto:${esc(q.recipient_email)}?subject=${encodeURIComponent('הצעת מחיר לחתימה — ' + paper)}&body=${encodeURIComponent(txt)}">✉️ מייל</a>`; }
document.getElementById('qShareOv')?.remove();
const ov = document.createElement('div');
ov.id = 'qShareOv';
ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999';
ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:14px;padding:18px;max-width:420px;width:92%;direction:rtl">
<h3 style="margin:0 0 4px">🖊 שליחת הצעה לחתימה — ${esc(q.recipient_name)}</h3>
<p class="muted" style="font-size:.8rem;margin:0 0 12px">הלקוח יפתח את הקישור, יראה את ההצעה ויחתום דיגיטלית.</p>
<div style="display:flex;flex-direction:column;gap:10px">
${wa}${mail}
<button class="btn btn-ghost" onclick="navigator.clipboard.writeText('${url}').then(()=>toast('הקישור הועתק'))">🔗 העתק קישור</button>
<button class="btn btn-ghost" onclick="document.getElementById('qShareOv').remove()">סגירה</button>
</div></div>`;
document.body.appendChild(ov);
}

/* פתיחת טופס הצעה — נקרא גם מליד ומלקוח */
function openQuoteForm(ctx) {
_quoteItems = [];
const modal = document.getElementById('viewModal');
const _vIso = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
modal.innerHTML = `
<h3>הצעת מחיר חדשה</h3>
<div class="grid2">
<div class="field"><label>שם הנמען</label><input id="qName" value="${esc(ctx.recipient_name || '')}"></div>
<div class="field"><label>טלפון</label><input id="qPhone" dir="ltr" value="${esc(ctx.phone || '')}"></div>
</div>
<div class="grid2">
<div class="field"><label>אימייל</label><input id="qEmail" dir="ltr" value="${esc(ctx.email || '')}"></div>
<div class="field"><label>בתוקף עד</label><input id="qValid" type="date" value="${_vIso}"></div>
</div>
<b style="font-size:.9rem">בחירת פריטים מהמחירון:</b>
<div style="display:flex;gap:8px;margin:8px 0;flex-wrap:wrap">
<select id="qItem" style="flex:2;min-width:160px">
${cache.priceList.map(p => `<option value="${p.id}">${esc(p.name)} — ${money(p.price)}</option>`).join('')}
</select>
<input id="qQty" type="number" value="1" min="1" style="width:70px" dir="ltr" title="כמות">
<button class="btn btn-sm" onclick="quoteAddItem()">+ הוספה</button>
</div>
<b style="font-size:.9rem">שורה ידנית (מחיר חופשי):</b>
<div style="display:flex;gap:8px;margin:8px 0;flex-wrap:wrap">
<input id="qCustName" placeholder="תיאור" style="flex:2;min-width:140px">
<input id="qCustPrice" type="number" placeholder="מחיר" style="width:90px" dir="ltr">
<input id="qCustQty" type="number" value="1" min="1" style="width:60px" dir="ltr" title="כמות">
<button class="btn btn-sm" onclick="quoteAddCustom()">+ שורה</button>
</div>
<b style="font-size:.9rem">שורת מלל חופשי (ללא מחיר):</b>
<div style="display:flex;gap:8px;margin:8px 0;flex-wrap:wrap">
<input id="qTextLine" placeholder="טקסט חופשי / הערה / תנאי" style="flex:3;min-width:180px">
<button class="btn btn-sm btn-ghost" onclick="quoteAddText()">+ שורת טקסט</button>
</div>
<div id="qItems"></div>
<div style="display:flex;gap:8px;align-items:flex-end;margin-top:10px;flex-wrap:wrap">
<div class="field" style="max-width:130px;margin:0"><label>סוג הנחה</label>
<select id="qDiscType" onchange="quoteDrawItems()">
<option value="amount">₪ סכום</option>
<option value="pct">% אחוז</option>
</select></div>
<div class="field" style="max-width:140px;margin:0"><label>ערך ההנחה</label><input id="qDiscount" type="number" value="0" min="0" dir="ltr" oninput="quoteDrawItems()"></div>
<div id="qDiscHint" class="muted" style="font-size:.8rem;padding-bottom:9px"></div>
</div>
<div class="m-actions">
<button class="btn" onclick="quoteSave(${ctx.lead_id || null}, ${ctx.customer_id || null})">שמירה והפקת PDF</button>
<button class="btn btn-ghost" onclick="document.getElementById('viewBack').classList.remove('open')">ביטול</button>
</div>`;
quoteDrawItems();
document.getElementById('viewBack').classList.add('open');
}

function quoteAddItem() {
const sel = document.getElementById('qItem');
const qty = Math.max(1, Number(document.getElementById('qQty').value));
const item = cache.priceList.find(p => p.id === Number(sel.value));
_quoteItems.push({ name: item.name, price: Number(item.price), qty });
quoteDrawItems();
}

/* שורה ידנית עם מחיר חופשי (לא מהמחירון) */
function quoteAddCustom() {
const name = document.getElementById('qCustName').value.trim();
if (!name) { toast('נא למלא תיאור לשורה', true); return; }
const price = Number(document.getElementById('qCustPrice').value) || 0;
const qty = Math.max(1, Number(document.getElementById('qCustQty').value || 1));
_quoteItems.push({ name, price, qty });
document.getElementById('qCustName').value = '';
document.getElementById('qCustPrice').value = '';
document.getElementById('qCustQty').value = '1';
quoteDrawItems();
}

/* שורת מלל חופשי — טקסט בלבד, לא נספר בסכום */
function quoteAddText() {
const t = document.getElementById('qTextLine').value.trim();
if (!t) { toast('נא למלא טקסט', true); return; }
_quoteItems.push({ name: t, type: 'text' });
document.getElementById('qTextLine').value = '';
quoteDrawItems();
}

/* מחשב את ההנחה בשקלים מתוך הטופס — תומך בסכום קבוע או באחוז מהסכום שלפני מע"מ.
   מחזיר תמיד סכום ב-₪ (amount) + סוג ההנחה (type) והאחוז (pct) לצורך תיוג. */
function quoteCalcDiscount(sum) {
const type = document.getElementById('qDiscType')?.value || 'amount';
const raw = Number(document.getElementById('qDiscount')?.value || 0);
if (type === 'pct') {
const pct = Math.min(Math.max(raw, 0), 100);
return { amount: Math.min(sum, Math.round(sum * pct) / 100), pct, type: 'pct' };
}
return { amount: Math.max(0, Math.min(sum, raw)), pct: null, type: 'amount' };
}

function quoteDrawItems() {
const wrap = document.getElementById('qItems');
if (!wrap) return;
const sum = _quoteItems.reduce((s, i) => s + (i.type === 'text' ? 0 : i.price * i.qty), 0);
const disc = quoteCalcDiscount(sum);
const discount = disc.amount;
const hint = document.getElementById('qDiscHint');
if (hint) hint.textContent = disc.type === 'pct' && discount ? `= ${money(discount)} הנחה` : '';
const total = Math.max(0, sum - discount);
const vat = Math.round(total * VAT_PCT) / 100;
wrap.innerHTML = _quoteItems.length ? `
<table class="data"><thead><tr><th>פריט</th><th>מחיר</th><th>כמות</th><th>סה"כ</th><th></th></tr></thead><tbody>
${_quoteItems.map((i, idx) => i.type === 'text'
? `<tr><td colspan="4" style="font-style:italic;color:#475569">${esc(i.name)}</td>
<td><button class="btn-danger-ghost btn-sm" onclick="_quoteItems.splice(${idx},1);quoteDrawItems()">✕</button></td></tr>`
: `<tr>
<td>${esc(i.name)}</td><td>${money(i.price)}</td><td>${i.qty}</td><td>${money(i.price * i.qty)}</td>
<td><button class="btn-danger-ghost btn-sm" onclick="_quoteItems.splice(${idx},1);quoteDrawItems()">✕</button></td>
</tr>`).join('')}
${discount ? `<tr><td colspan="3">הנחה${disc.type === 'pct' ? ' (' + disc.pct + '%)' : ''}</td><td colspan="2">-${money(discount)}</td></tr>` : ''}
<tr><td colspan="3"><b>סה"כ לפני מע"מ${discount ? ' (אחרי הנחה)' : ''}</b></td><td colspan="2"><b>${money(total)}</b></td></tr>
<tr><td colspan="3">מע"מ ${VAT_PCT}%</td><td colspan="2">${money(vat)}</td></tr>
<tr><td colspan="3"><b>סה"כ כולל מע"מ</b></td><td colspan="2"><b style="color:var(--brand)">${money(total + vat)}</b></td></tr>
</tbody></table>` : '<p class="muted">עדיין לא נבחרו פריטים</p>';
}

async function quoteSave(leadId, customerId) {
const name = document.getElementById('qName').value.trim();
if (!name) { toast('נא למלא שם נמען', true); return; }
if (!_quoteItems.length) { toast('נא להוסיף לפחות פריט אחד', true); return; }
const _sum = _quoteItems.reduce((s, i) => s + (i.type === 'text' ? 0 : i.price * i.qty), 0);
const _disc = quoteCalcDiscount(_sum);
const discount = _disc.amount;
const total = Math.max(0, _sum - discount);
const validUntil = document.getElementById('qValid').value || null;
const phone = document.getElementById('qPhone').value.trim() || null;
const email = document.getElementById('qEmail').value.trim() || null;

const _base = { lead_id: leadId, customer_id: customerId, recipient_name: name, items: _quoteItems, discount, total, created_by: profile.id };
const _full = { ..._base, recipient_phone: phone, recipient_email: email, valid_until: validUntil, discount_pct: _disc.pct };
let q;
try { q = await db.from('quotes').insert(_full).select().single().then(r => { if (r.error) throw r.error; return r.data; }); }
catch (e) { q = await run(db.from('quotes').insert(_base).select().single()); }

if (leadId) await addInteraction('lead', leadId, `נשלחה הצעת מחיר על סך ${money(total)} (לפני מע"מ)`);
if (customerId) await addInteraction('customer', customerId, `נשלחה הצעת מחיר על סך ${money(total)} (לפני מע"מ)`);

document.getElementById('viewBack').classList.remove('open');
toast('ההצעה נשמרה');
quotePrint({ ...q, recipient_phone: phone, recipient_email: email, valid_until: validUntil });
}

/* הפקת ה-PDF: נפתח חלון הדפסה מעוצב — בוחרים "שמירה כ-PDF" */
function quotePrint(q) {
const items = q.items || [];
const sum = items.reduce((s, i) => s + (i.type === 'text' ? 0 : (Number(i.price) || 0) * (Number(i.qty) || 0)), 0);
const total = Math.max(0, sum - Number(q.discount || 0));
const vat = Math.round(total * VAT_PCT) / 100;
const _logo = new URL('img/logo.png', location.href).href;
const _paper = (cache.settings && cache.settings.paper_name) || '@@PAPER_NAME@@';
const _valid = q.valid_until ? heDate(q.valid_until) : (q.valid_text || '');
const _contact = [q.recipient_phone, q.recipient_email].filter(Boolean).map(esc).join(' · ');
printArea('הצעת מחיר', `
<div style="text-align:center;margin-bottom:10px"><img src="${_logo}" style="height:70px" alt="${esc(_paper)}"></div>
<p><b>מספר הצעה:</b> ${esc(String(q.id || '—'))}<br>
<b>לכבוד:</b> ${esc(q.recipient_name)}${_contact ? '<br><b>פרטי קשר:</b> ' + _contact : ''}<br>
<b>תאריך:</b> ${heDate(q.created_at || new Date().toISOString())}<br>
${_valid ? `<b>בתוקף עד:</b> ${esc(_valid)}` : ''}</p>
<table><thead><tr><th>פריט</th><th>מחיר ליחידה</th><th>כמות</th><th>סה"כ</th></tr></thead><tbody>
${items.map(i => i.type === 'text'
? `<tr><td colspan="4" style="font-style:italic">${esc(i.name)}</td></tr>`
: `<tr><td>${esc(i.name)}</td><td>${money(i.price)}</td><td>${i.qty}</td><td>${money(i.price * i.qty)}</td></tr>`).join('')}
${q.discount > 0 ? `<tr><td colspan="3">הנחה${q.discount_pct ? ' (' + q.discount_pct + '%)' : ''}</td><td>-${money(q.discount)}</td></tr>` : ''}
<tr><td colspan="3"><b>סה"כ לפני מע"מ</b></td><td><b>${money(total)}</b></td></tr>
<tr><td colspan="3">מע"מ ${VAT_PCT}%</td><td>${money(vat)}</td></tr>
<tr><td colspan="3"><b>סה"כ לתשלום</b></td><td><b>${money(total + vat)}</b></td></tr>
</tbody></table>
<div style="margin-top:28px;display:flex;justify-content:${q.signature_data ? 'space-between' : 'center'};align-items:flex-end;gap:20px">
<div style="text-align:center">
<img src="${_logo}" style="height:46px;opacity:.92" alt=""><br>
<b style="color:@@COLOR_BRAND@@">בכבוד רב, מערכת ${esc(_paper)}</b>
<div style="font-size:11px;color:#64748b">חתימה וחותמת</div>
</div>
${q.signature_data && /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(q.signature_data) ? `<div style="text-align:center">
<img src="${q.signature_data}" style="height:56px" alt=""><br>
<b>${esc(q.signer_name || q.recipient_name)}</b>
<div style="font-size:11px;color:#64748b">חתימת הלקוח · ${heDate(q.signed_at)}</div>
</div>` : ''}
</div>
<p style="margin-top:16px;font-size:12px;color:#64748b">
המחירים אינם כוללים עיצוב גרפי. ט.ל.ח.<br>
לאישור ההצעה: @@PAPER_PHONE@@ · @@PAPER_EMAIL@@</p>`);
}

