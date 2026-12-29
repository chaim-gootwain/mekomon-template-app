function suggVal(v){
  if(v==null) return '';
  if(Array.isArray(v)) return v.map(suggVal).filter(function(x){return x;}).join(' · ');
  if(typeof v==='object'){
    var keys=['text','objection','title','name','point','description','desc','value','label','question','q','answer','a','item','content','reason'];
    for(var i=0;i<keys.length;i++){var k=keys[i]; if(typeof v[k]==='string'&&v[k].trim()) return v[k].trim();}
    var parts=Object.keys(v).map(function(k){return v[k];}).filter(function(x){return (typeof x==='string'||typeof x==='number')&&String(x).trim();});
    return parts.length?parts.map(String).join(' \u2013 '):'';
  }
  return String(v);
}

/* ============================================================
ai.js — תובנות AI (קליטת ניתוח שיחות מ-Voicenter / Analytic Center)
------------------------------------------------------------
- מוזרק לכרטיס הליד בלי לגעת בקוד הקיים (עטיפת openLeadCard)
- מאחורי דגל: settings.ai_insights_enabled ('0' כברירת מחדל)
- מציג: סיכום · סנטימנט · שדות הניתוח · תמלול (נפתח) · הצעות לאישור
============================================================ */

'use strict';

function aiInsightsOn() {
  return String((cache.settings || {}).ai_insights_enabled || '0') === '1';
}

function aiEnsureStyles() {
  if (document.getElementById('aiFxStyles')) return;
  const s = document.createElement('style');
  s.id = 'aiFxStyles';
  s.textContent = `
  .ai-panel{margin-top:16px;border:1px solid var(--line,#e5e7eb);border-radius:14px;padding:14px;
    background:linear-gradient(180deg,#fbfbff,#f3f4ff)}
  .ai-head{display:flex;align-items:center;gap:8px;font-weight:800;color:@@COLOR_BRAND@@;margin-bottom:10px;flex-wrap:wrap}
  .ai-badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.78rem;font-weight:700}
  .ai-pos{background:#e7f7ec;color:#1a7f37}.ai-neu{background:#eef0f5;color:#555}.ai-neg{background:#fdecec;color:#c0392b}
  .ai-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  @media(max-width:600px){.ai-grid{grid-template-columns:1fr}}
  .ai-cell{border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:8px 10px;background:#fff}
  .ai-cell .lbl{font-size:.72rem;color:#8890a6;font-weight:700;margin-bottom:2px}
  .ai-cell .val{font-size:.9rem;color:#1c2438;white-space:pre-line}
  .ai-sugg .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:#fff7e6;border:1px solid #ffe0a3;
    border-radius:10px;padding:8px 10px;margin-top:8px}
  .ai-sugg .row b{color:#8a5a00}
  .ai-done{color:#1a7f37;font-weight:700}
  .ai-transcript{margin-top:10px}
  .ai-transcript pre{white-space:pre-wrap;font-family:inherit;background:#fff;border:1px solid var(--line,#e5e7eb);
    border-radius:10px;padding:10px;max-height:40vh;overflow:auto;font-size:.85rem}
  `;
  document.head.appendChild(s);
}

async function loadLeadAnalysis(leadId) {
  try {
    const { data } = await db.from('call_analysis').select('*')
      .eq('lead_id', leadId).order('created_at', { ascending: false });
    return data || [];
  } catch (e) { return []; }
}

function aiSentimentBadge(s) {
  if (s === 'positive') return '<span class="ai-badge ai-pos">חיובי 🙂</span>';
  if (s === 'negative') return '<span class="ai-badge ai-neg">שלילי 🙁</span>';
  if (s === 'neutral') return '<span class="ai-badge ai-neu">ניטרלי 😐</span>';
  return '';
}

const AI_FIELDS = [
  ['deal_outcome', 'תוצאת השיחה'], ['sale_product', 'מוצר'], ['sales_size', 'גודל עסקה'],
  ['needs', 'צרכים'], ['objections', 'התנגדויות'], ['action_items', 'משימות המשך'],
  ['key_client_questions', 'שאלות מפתח'], ['sales_techniques', 'טכניקות מכירה'],
  ['missed_opportunities', 'הזדמנויות שהוחמצו'], ['trust_sentences', 'משפטי אמון'],
];
const AI_LABELS = Object.fromEntries(AI_FIELDS);

/* ערך "ריק" מהניתוח — לא מציגים תא (0, [], {}, "none", "No objections identified"...) */
function aiIsEmpty(s) {
  const t = String(s == null ? '' : s).trim().replace(/^["'\s]+|["'.\s]+$/g, '').toLowerCase();
  // שורות ישנות שנשמרו כטקסט "[object Object], [object Object]" — המידע אבד בקליטה
  if (/^(\[object object\][,\s]*)+$/.test(t)) return true;
  return !t || t === '0' || t === '[]' || t === '{}' || t === 'null' || t === 'none' || t === 'n/a'
    || t === '-' || /^no (specific )?(objections?|needs|questions|action items?)( \w+)*$/.test(t)
    || /^(no|none|not|nothing)\b.{0,40}\b(identified|mentioned|found|raised|discussed|expressed|detected)$/.test(t)
    || /^לא (זוהו|זוהה|נמצאו|נמצא|הועלו|הועלה|צוינו|צוין)(\s|$)/.test(t);
}

/* "התנגדות" שאומרת שאין התנגדויות — גם בתוך משפט ארוך/משובש */
function aiSaysNoObjection(t) {
  return /no (specific |clear )?objections?|without objections?|לא (זוהו|זוהתה|נמצאו|הועלו|עלו|היו) התנגדו|אין התנגדו|ללא התנגדו/i.test(String(t == null ? '' : t));
}
/* JSON שבור (זבל סוגריים, טקסט הוראות דלף): מחלצים רק ערכי תוכן מוכרים,
   ומדלגים על מפתחות טכניים (keywords, word/count, participants, influence...) */
const AI_SALVAGE_MAIN = ['client_question', 'question', 'key_question', 'need', 'client_need', 'client_objection', 'objection',
  'missed_opportunity', 'action_item', 'action', 'next_step', 'task', 'sales_technique', 'technique', 'trust_sentence', 'sale_product', 'product', 'deal_outcome'];
const AI_SALVAGE_DETAIL = ['sales_person_response', 'suggestion', 'response', 'description', 'details'];
function aiSalvage(t) {
  const re = /"([A-Za-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  const out = [];
  let m, last = -1;
  while ((m = re.exec(t)) !== null) {
    const k = m[1].toLowerCase();
    let v = m[2];
    try { v = JSON.parse('"' + v + '"'); } catch (e) { /* כמו שהוא */ }
    v = String(v).trim();
    if (AI_SALVAGE_MAIN.includes(k)) { if (aiIsEmpty(v)) last = -1; else { out.push(v); last = out.length - 1; } }
    else if (AI_SALVAGE_DETAIL.includes(k) && last >= 0 && !aiIsEmpty(v)) out[last] += ' – ' + v;
  }
  return out.length > 1 ? out.map(x => '• ' + x).join('\n') : (out[0] || '');
}
const AI_SCHEMA_TYPES = ['string', 'number', 'integer', 'array', 'object', 'boolean', 'null'];
const AI_MAIN_KEYS = ['client_objection', 'objection', 'need', 'client_need', 'action', 'action_item', 'task', 'question', 'client_question'];

/* ערך שדה ניתוח -> טקסט קריא. השדות מגיעים כ-jsonb (מערך/אובייקט/מחרוזת JSON),
   ו-String() עליהם הציג "[object Object]". מערך -> שורות עם •. */
function aiFmt(v) {
  if (v == null) return '';
  if (typeof v === 'string') {
    const t = v.trim();
    if (/^[\s:]*[\[{]/.test(t) || /"[A-Za-z_]+"\s*:\s*[\["{]/.test(t)) {
      try { return aiFmt(JSON.parse(t)); } catch (e) { return aiSalvage(t); } // JSON שבור מ-Voicenter
    }
    return aiIsEmpty(t) ? '' : t;
  }
  if (Array.isArray(v)) {
    const items = v.map(aiFmt).filter(x => x && !aiIsEmpty(x));
    return items.length > 1 ? items.map(x => '• ' + x).join('\n') : (items[0] || '');
  }
  if (typeof v === 'object') {
    // הגדרת סכמה ({type:"string",...}) — לא תוכן
    if (typeof v.type === 'string' && AI_SCHEMA_TYPES.includes(v.type)) return '';
    // פריט שהשדה העיקרי שלו ריק ("client_objection": "No objections identified") — ריק כולו
    const main = AI_MAIN_KEYS.find(k => typeof v[k] === 'string');
    if (main && !aiFmt(v[main])) return '';
    const t = suggVal(v); return aiIsEmpty(t) ? '' : t;
  }
  return aiIsEmpty(v) ? '' : String(v);
}

/* חלק מהניתוחים מגיעים כשדה טקסט אחד עם שורות "action_items: ..." של שדות אחרים.
   מפרקים לשדות הנכונים (בלי לדרוס שדה שכבר מלא) ומשאירים בשדה רק את מה ששייך לו. */
function aiNormalize(a) {
  const out = {};
  AI_FIELDS.forEach(([k]) => { out[k] = aiFmt(a[k]); });
  AI_FIELDS.forEach(([k]) => {
    const txt = out[k];
    if (!txt || !/^\s*[a-z_]+\s*:/m.test(txt)) return;
    const own = [];
    let cur = null;
    txt.split('\n').forEach(line => {
      const m = line.match(/^\s*([a-z_]+)\s*:\s*(.*)$/);
      if (m && AI_LABELS[m[1]]) { cur = m[1]; if (cur !== k) out['_x_' + cur] = (out['_x_' + cur] || []); }
      const body = m && AI_LABELS[m[1]] ? m[2] : line;
      if (!cur || cur === k) own.push(body);
      else out['_x_' + cur].push(body);
    });
    out[k] = aiFmt(own.join('\n').trim());
  });
  AI_FIELDS.forEach(([k]) => {
    const extra = out['_x_' + k];
    if (extra) { if (!out[k]) out[k] = aiFmt(extra.join('\n').trim()); delete out['_x_' + k]; }
  });
  return out;
}

function aiPanelHtml(list) {
  if (!list.length) return '';
  aiEnsureStyles();
  return list.map(a => {
    const f = aiNormalize(a);
    if (f.objections && aiSaysNoObjection(f.objections)) f.objections = '';
    const cells = AI_FIELDS
      .filter(([k]) => f[k])
      .map(([k, lbl]) => `<div class="ai-cell"><div class="lbl">${lbl}</div><div class="val">${esc(f[k])}</div></div>`)
      .join('');
    const summary = aiFmt(a.summary);
    const sugg = (a.suggestions || []).map((s, i) => {
      // הצעה ריקה ("No objections identified") — אין מה לאשר
      if (s.status !== 'approved' && s.status !== 'rejected'
        && (aiIsEmpty(suggVal(s.to)) || (s.field === 'objection' && aiSaysNoObjection(suggVal(s.to))))) return '';
      if (s.status === 'approved') return `<div class="row"><span class="ai-done">✓ ${esc(s.label)} → ${esc(suggVal(s.to))} (אושר)</span></div>`;
      if (s.status === 'rejected') return `<div class="row" style="opacity:.55"><span>✗ ${esc(s.label)} (נדחה)</span></div>`;
      return `<div class="row"><b>המערכת מציעה:</b> ${esc(s.label)} → <b>${esc(suggVal(s.to))}</b>
        <span style="margin-inline-start:auto;display:flex;gap:6px">
          <button class="btn btn-sm" onclick="aiApprove(${a.id},${i})">אשר</button>
          <button class="btn btn-sm btn-ghost" onclick="aiEdit(${a.id},${i})">ערוך</button>
          <button class="btn btn-sm btn-ghost" onclick="aiReject(${a.id},${i})">דחה</button>
        </span></div>`;
    }).join('');
    const tid = 'aitr_' + a.id;
    const when = a.call_time ? heDateTime(a.call_time) : heDateTime(a.created_at);
    return `<div class="ai-panel">
      <div class="ai-head">🧠 תובנות AI · שיחה ${when} ${aiSentimentBadge(a.sentiment)}</div>
      ${summary ? `<div class="ai-cell" style="margin-bottom:10px"><div class="lbl">סיכום</div><div class="val">${esc(summary)}</div></div>` : ''}
      ${cells ? `<div class="ai-grid">${cells}</div>` : ''}
      ${sugg ? `<div class="ai-sugg">${sugg}</div>` : ''}
      ${a.transcript ? `<div class="ai-transcript">
        <button class="btn btn-sm btn-ghost" onclick="document.getElementById('${tid}').classList.toggle('hidden')">הצג / הסתר תמלול</button>
        <div id="${tid}" class="hidden"><pre>${esc(a.transcript)}</pre></div></div>` : ''}
      ${typeof cfbHtml === 'function' ? cfbHtml(a, a._fb) : ''}
    </div>`;
  }).join('');
}

/* מיפוי שדה-הצעה -> עמודת ליד + המרה מתאימה.
   whitelist מחייב: field מגיע מ-JSON שהמודל הפיק (call_analysis.suggestions),
   וה-UI מציג רק label — בלי הגבלה, תמליל שיחה מוזרק יכול להפיק הצעה שדורסת
   כל עמודה בליד (phone/status/agent_id). מתירים רק את השדות ש-buildSuggestions
   באמת מייצר. */
const AI_ALLOWED_FIELDS = ['temperature', 'est_value', 'objection'];
function aiApplyToLead(leadId, field, value) {
  if (!AI_ALLOWED_FIELDS.includes(field)) return Promise.resolve({ data: null, error: null });
  value = suggVal(value); // ההצעה יכולה להגיע כאובייקט/מערך
  const upd = {};
  if (field === 'temperature') upd.temperature = value === 'חם' ? 'hot' : value === 'קר' ? 'cold' : 'warm';
  else if (field === 'est_value') upd.est_value = Number(String(value).replace(/\D/g, '')) || null;
  else if (field === 'objection') upd.objection = value;
  return db.from('leads').update(upd).eq('id', leadId);
}

async function _aiSetStatus(analysisId, idx, status, newVal) {
  const { data: row } = await db.from('call_analysis').select('suggestions,lead_id').eq('id', analysisId).single();
  const sug = (row.suggestions || []).slice();
  if (!sug[idx]) return;
  if (newVal != null) sug[idx].to = newVal;
  sug[idx].status = status;
  if (status === 'approved' && row.lead_id) {
    await aiApplyToLead(row.lead_id, sug[idx].field, sug[idx].to);
    await addInteraction('lead', row.lead_id, `הצעת AI אושרה: ${sug[idx].label} ← ${suggVal(sug[idx].to)}`);
    const l = (typeof _leads !== 'undefined') ? _leads.find(x => x.id === row.lead_id) : null;
    if (l) {
      if (sug[idx].field === 'temperature') l.temperature = sug[idx].to === 'חם' ? 'hot' : sug[idx].to === 'קר' ? 'cold' : 'warm';
      else if (sug[idx].field === 'objection') l.objection = suggVal(sug[idx].to);
      else if (sug[idx].field === 'est_value') l.est_value = Number(String(sug[idx].to).replace(/\D/g, '')) || null;
    }
  }
  await db.from('call_analysis').update({ suggestions: sug }).eq('id', analysisId);
}

/* עיבוד מחדש של ניתוחים שכבר נקלטו (Edge ‏call-analysis?action=reprocess, מנהל בלבד):
   פירוק מחדש מהנתונים המקוריים + תרגום לעברית. רץ באצוות עד הסוף. */
async function aiReprocess(btn) {
  if (!confirm('לעבד מחדש את כל ניתוחי השיחות הקיימים? (פירוק מחדש ותרגום לעברית — עשוי לקחת כמה דקות)')) return;
  if (btn) btn.disabled = true;
  let after = 0, total = 0;
  try {
    for (;;) {
      const { data, error } = await db.functions.invoke('call-analysis?action=reprocess', { body: { after, limit: 10 } });
      if (error || !data || !data.ok) throw error || new Error((data && data.error) || 'שגיאה');
      total += data.processed; after = data.next_after;
      toast(`עובדו ${total} ניתוחים...`);
      if (data.done) break;
    }
    toast(`✓ הסתיים — עובדו ${total} ניתוחים`);
  } catch (e) {
    console.error('ai reprocess', e);
    toast('העיבוד מחדש נכשל' + (total ? ` אחרי ${total} ניתוחים` : '') + ' — ייתכן שהפונקציה call-analysis עוד לא עודכנה', true);
  } finally { if (btn) btn.disabled = false; }
}

let _curAiLead = null;

async function aiApprove(id, idx) {
  try { await _aiSetStatus(id, idx, 'approved'); toast('אושר ✓'); if (_curAiLead) openLeadCard(_curAiLead); }
  catch (e) { toast('שגיאה באישור', true); }
}
async function aiReject(id, idx) {
  try { await _aiSetStatus(id, idx, 'rejected'); toast('נדחה'); if (_curAiLead) openLeadCard(_curAiLead); }
  catch (e) { toast('שגיאה', true); }
}
async function aiEdit(id, idx) {
  const v = prompt('ערך מעודכן לאישור:');
  if (v == null) return;
  try { await _aiSetStatus(id, idx, 'approved', v); toast('עודכן ואושר ✓'); if (_curAiLead) openLeadCard(_curAiLead); }
  catch (e) { toast('שגיאה', true); }
}

/* עטיפת openLeadCard — מזריק את פאנל תובנות ה-AI אחרי רינדור הכרטיס */
(function () {
  const orig = window.openLeadCard;
  if (typeof orig === 'function' && !orig._aiWrapped) {
    const wrapped = async function (id) {
      const r = await orig.apply(this, arguments);
      _curAiLead = id;
      try {
        if (aiInsightsOn()) {
          const list = await loadLeadAnalysis(id);
          // משוב הנציגה על כל שיחה (daily-lesson.js, כבוי כברירת מחדל)
          if (typeof cfbLoad === 'function') {
            const fbm = await cfbLoad(list.map(a => a.id));
            list.forEach(a => { a._fb = fbm[a.id]; });
          }
          const html = aiPanelHtml(list);
          if (html) {
            const modal = document.getElementById('viewModal');
            if (modal) { const div = document.createElement('div'); div.innerHTML = html; modal.appendChild(div); }
          }
        }
      } catch (e) { console.error('ai panel', e); }
      return r;
    };
    wrapped._aiWrapped = true;
    window.openLeadCard = wrapped;
  }
})();
