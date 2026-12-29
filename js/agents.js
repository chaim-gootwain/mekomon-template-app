/* ============================================================
agents.js — מודול סוכנים (מנהל בלבד)
------------------------------------------------------------
- סוכן פנימי (מקושר למשתמש) או חיצוני (רשומה בלבד)
- פרופיל עמלה: % לקוח חדש, % מתחדש, יעד חודשי, בונוס
============================================================ */

'use strict';

let _agents = [];
let _agentsShowInactive = false; // סוכנים לא פעילים מוסתרים כברירת מחדל

Pages.agents = {
render: async (el) => {
_agents = await run(db.from('agents').select('*').order('name'));
el.innerHTML = `
<div class="page-head">
<h2>סוכנים ועמלות</h2>
<div class="actions">
${_agents.some(a => a.active === false) ? `<button class="btn btn-ghost btn-sm" onclick="agentsToggleInactive()">${_agentsShowInactive ? 'הסתר לא פעילים' : 'הצג לא פעילים (' + _agents.filter(a => a.active === false).length + ')'}</button>` : ''}
<button class="btn" onclick="agentAdd()">+ סוכן חדש</button>
</div>
</div>
<p class="muted" style="margin-bottom:12px;font-size:.85rem">
פיצול העמלה (חיוב/גבייה) מוגדר במסך ההגדרות — כרגע:
${cache.settings.commission_split_billing || 50}% בחיוב,
${100 - Number(cache.settings.commission_split_billing || 50)}% בגבייה.
תקופת "לקוח חדש": ${cache.settings.new_customer_months || 3} חודשים.
</p>
<div class="card" id="agentsTable"></div>`;
renderTable(document.getElementById('agentsTable'), _agentsShowInactive ? _agents : _agents.filter(a => a.active !== false), [
{ h: 'שם', f: r => `<b>${esc(r.name)}</b>` + (r.profile_id ? '' : ' <span class="pill">חיצוני</span>') + (r.active !== false ? '' : ' <span class="pill red">לא פעיל</span>') },
{ h: 'טלפון', f: r => `<span dir="ltr">${esc(r.phone)}</span>` },
{ h: 'יעד חודשי', f: r => money(r.monthly_target) || '—' },
{ h: 'בונוס', f: r => r.bonus_type === 'none' ? '—' : (r.bonus_type === 'fixed' ? money(r.bonus_value) : r.bonus_value + '%') },
{ h: 'חיוג', f: r => `<button class="btn btn-sm ${r.dial_technoline ? '' : 'btn-ghost'}" title="לחיצה מעבירה בין Voicenter לטכנוליין" onclick="event.stopPropagation();agentDialToggle(${Number(r.id)})">${r.dial_technoline ? 'טכנוליין' : 'Voicenter'}</button>` },
], { onRow: r => agentEdit(r.id), empty: 'אין סוכנים עדיין — הוסף את הראשון' });
}
};

/* מתג חיוג לסוכן: Voicenter ↔ טכנוליין (רק אם יש לו שלוחת טכנוליין) */
async function agentDialToggle(id) {
const a = _agents.find(x => x.id === id);
if (!a) return;
const on = !a.dial_technoline;
if (on && !String(a.technoline_ext || '').trim()) { toast('קודם צריך להזין לסוכן שלוחה (טכנוליין) בעריכת הסוכן', true); return; }
await run(db.from('agents').update({ dial_technoline: on }).eq('id', id));
await refreshCache();
toast(on ? a.name + ' מחייג/ת עכשיו דרך טכנוליין' : a.name + ' חזר/ה לחייג דרך Voicenter');
openPage('agents');
}

function agentsToggleInactive() { _agentsShowInactive = !_agentsShowInactive; openPage('agents'); }

const AGENT_FIELDS = () => [
{ name: 'name', label: 'שם הסוכן', required: true },
{ name: 'profile_id', label: 'משתמש מערכת (ריק = סוכן חיצוני)', type: 'select',
options: cache.profiles.filter(p => ['admin', 'sales'].includes(p.role)).map(p => ({ v: p.id, t: p.full_name })) },
{ name: 'phone', label: 'טלפון', dir: 'ltr' },
{ name: 'voicenter_ext', label: 'שלוחה (Voicenter)', dir: 'ltr' },
{ name: 'technoline_ext', label: 'שלוחה (טכנוליין)', dir: 'ltr' },
{ name: 'email', label: 'אימייל', dir: 'ltr' },
{ name: 'payment_details', label: 'פרטי תשלום (לסוכן חיצוני)' },
{ name: 'monthly_target', label: 'יעד מכירות חודשי (₪)', type: 'number' },
{ name: 'bonus_type', label: 'סוג בונוס בעמידה ביעד', type: 'select', required: true, default: 'none',
options: [{ v: 'none', t: 'ללא בונוס' }, { v: 'fixed', t: 'סכום קבוע' }, { v: 'percent', t: 'אחוז תוספת על העמלה' }] },
{ name: 'bonus_value', label: 'ערך הבונוס (₪ או %)', type: 'number' },
{ name: 'active', label: 'פעיל', type: 'checkbox', default: true },
{ name: 'notes', label: 'הערות', type: 'textarea' },
];

function agentAdd() {
openForm('סוכן חדש', AGENT_FIELDS(), {}, async (rec) => {
// העמלה לפי מדרגות הסכם העבודה; עמלה אישית (אחוז מלקוח חדש/מתחדש) — במוקד המכירות → הסכם עבודה
await run(db.from('agents').insert({ ...rec, pct_new: 0, pct_renew: 0 }));
await refreshCache();
toast('הסוכן נוסף');
openPage('agents');
});
}

function agentEdit(id) {
const a = _agents.find(x => x.id === id);
openForm('עריכת סוכן — ' + a.name, AGENT_FIELDS(), a, async (rec) => {
await run(db.from('agents').update(rec).eq('id', id));
if (rec.name && a.profile_id && rec.name !== a.name) { try { await db.from('profiles').update({ full_name: rec.name }).eq('id', a.profile_id); } catch (e) { } }
await refreshCache();
toast('נשמר');
openPage('agents');
});
}
