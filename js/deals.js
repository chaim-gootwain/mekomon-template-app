/* ============================================================
   deals.js — עסקאות + לוח תשלומים (מתוך כרטיס הלקוח)
   ------------------------------------------------------------
   אשף: סוג עסקה · גודל+כמות (מחירון) · הנחה (% / סכום / מחיר כולל) ·
        תשלום מלא מראש או פריסה (לוח תשלומים אוטומטי).
   נשמר על החוזה: contracts.payment_plan (jsonb). רישום תשלום חלקי
   מעדכן את הלוח והיתרה. ללא סכימה כבדה — עמודה אחת נוספת בלבד.
   ============================================================ */

'use strict';

const DEAL_TYPES = [
  { v: 'contract', t: 'חוזה X פרסומים' },
  { v: 'bundle', t: 'חבילה במחיר כולל' },
  { v: 'subscription', t: 'מנוי מתחדש' },
];
let _dealState = null;

function _dealRound(n) { return Math.round(Number(n) || 0); }
function _dealPriceOf(itemId) { const p = (cache.priceList || []).find(x => x.id === Number(itemId)); return p ? Number(p.price) || 0 : 0; }

function dealNew(customerId) {
  const cust = (cache.customers || []).find(c => c.id === customerId);
  _dealState = { customerId, cust, listItems: cache.priceList || [] };
  const modal = document.getElementById('viewModal');
  const priceOpts = (cache.priceList || []).map(p => `<option value="${p.id}">${esc(p.name)} — ${money(p.price)}</option>`).join('');
  modal.innerHTML = `
    <h3>עסקה חדשה — ${esc(cust ? cust.name : '')}</h3>
    <div class="grid2">
      <div class="field"><label>סוג עסקה</label>
        <select id="dlType">${DEAL_TYPES.map(t => `<option value="${t.v}">${t.t}</option>`).join('')}</select></div>
      <div class="field"><label>גודל (מחירון)</label>
        <select id="dlItem" onchange="dealRecalc()"><option value="">— בחר —</option>${priceOpts}</select></div>
      <div class="field"><label>כמות פרסומים</label>
        <input type="number" id="dlQty" min="1" value="1" oninput="dealRecalc()"></div>
      <div class="field"><label>מחיר מחירון</label>
        <input id="dlList" readonly value="₪0" style="background:#f8fafc"></div>
      <div class="field"><label>סוג הנחה</label>
        <select id="dlDiscKind" onchange="dealRecalc()">
          <option value="none">ללא הנחה</option>
          <option value="pct">אחוז מהמחירון</option>
          <option value="amount">סכום קבוע</option>
          <option value="custom">מחיר כולל ידני</option>
        </select></div>
      <div class="field"><label>ערך ההנחה / מחיר</label>
        <input type="number" id="dlDiscVal" min="0" value="0" oninput="dealRecalc()"></div>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:10px 14px;margin:6px 0 14px">
      <b>סה"כ העסקה</b><b id="dlTotal" style="font-size:1.3rem;color:#0369a1">₪0</b>
    </div>

    <div class="grid2">
    <div class="field"><label>תשלום</label>
      <select id="dlPayMode" onchange="dealRecalc()">
        <option value="full">תשלום מלא מראש</option>
        <option value="plan">פריסה לתשלומים</option>
      </select></div>
    <div class="field"><label>מועד החיוב (חבילה)</label>
      <select id="dlBillMode">
        <option value="upfront">מראש — בתחילת החבילה</option>
        <option value="on_completion">בסיום — כשהחבילה נוצלה</option>
      </select></div>
    </div>
    <div id="dlPlanCfg" class="grid3 hidden">
      <div class="field"><label>מספר תשלומים</label><input type="number" id="dlN" min="2" value="3" oninput="dealRecalc()"></div>
      <div class="field"><label>תאריך ראשון</label><input type="date" id="dlFirst" value="${today()}" onchange="dealRecalc()"></div>
      <div class="field"><label>תדירות</label><select id="dlFreq" onchange="dealRecalc()"><option value="monthly">חודשי</option><option value="biweekly">כל שבועיים</option><option value="weekly">שבועי</option></select></div>
    </div>
    <div id="dlPlanPreview" style="margin-bottom:12px"></div>

    <div style="border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:10px;margin-bottom:12px;background:#fbfdff">
      <label style="display:flex;gap:8px;align-items:center;cursor:pointer;font-weight:700">
        <input type="checkbox" id="dlStanding" onchange="dealStandingToggle()" style="width:17px;height:17px">
        🔁 הוראת קבע חודשית
      </label>
      <div id="dlStandingCfg" class="hidden" style="margin-top:8px">
        <div class="field" style="margin:0;max-width:220px"><label style="font-size:.8rem">סכום חודשי (לפני מע"מ)</label>
        <input type="number" id="dlStandingAmt" min="1" dir="ltr"></div>
        <label style="display:${profile.role === 'admin' ? 'flex' : 'none'};gap:8px;align-items:center;cursor:pointer;margin-top:8px">
          <input type="checkbox" id="dlStandingCard" onchange="dealStandingCardHint()" style="width:16px;height:16px">
          💳 לחייב אוטומטית בכרטיס האשראי של הלקוח (כל חודש)
        </label>
        <p id="dlStandingHint" class="muted" style="font-size:.76rem;margin-top:4px">המערכת תיצור רשומת חיוב חודשית אוטומטית. הפקת מסמך וגבייה בפועל — ידניות כרגיל.</p>
      </div>
    </div>

    <div class="field"><label>תדירות / שיריון</label>
      <select id="dlCadence" onchange="dealCadenceToggle()">
        <option value="every">כל גיליון (רצף)</option>
        <option value="monthly">פעם בחודש</option>
        <option value="bimonthly">פעם בחודשיים</option>
        <option value="alt">מסורג — גיליון כן, גיליון לא</option>
        <option value="selected">גיליונות / תאריכים שמורים</option>
      </select></div>
    <div id="dlIssuesBox" class="hidden" style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:12px;background:#fbfdff;max-height:190px;overflow:auto">
      <label style="font-weight:700">בחר את הגיליונות ששוריינו</label>
      <div id="dlIssuesList" style="margin-top:6px">${(cache.issues||[]).filter(i=>['planning','in_progress','layout','closed'].includes(i.status) || (i.publish_date||'')>=today()).sort((a,b)=>a.issue_number-b.issue_number).map(i=>`<label style=\"display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer\"><input type=\"checkbox\" class=\"dlIssChk\" value=\"${i.publish_date||''}\" data-iss=\"${i.issue_number}\" style=\"width:16px;height:16px\"> גיליון ${i.issue_number}${i.publish_date?' — '+heDate(i.publish_date):''}</label>`).join('')}</div>
      <p class="muted" style="font-size:.74rem;margin-top:6px">המערכת תזכיר לך אוטומטית להכניס את המודעה בכל גיליון שסימנת.</p>
    </div>

    <div class="m-actions">
      <button class="btn" onclick="dealSave()">💾 שמירת עסקה</button>
      <button class="btn btn-ghost" style="margin-right:auto" onclick="openCustomerCard(${customerId})">ביטול</button>
    </div>`;
  document.getElementById('viewBack').classList.add('open');
  dealRecalc();
}

function _dealBuildPlan() {
  const total = _dealState.total || 0;
  const n = Math.max(1, parseInt(document.getElementById('dlN').value) || 1);
  const first = document.getElementById('dlFirst').value || today();
  const freq = document.getElementById('dlFreq').value || 'monthly';
  const base = Math.floor(total / n);
  const plan = [];
  const d0 = new Date(first);
  for (let i = 0; i < n; i++) {
    const d = new Date(d0);
    if (freq === 'monthly') d.setMonth(d.getMonth() + i);
    else if (freq === 'biweekly') d.setDate(d.getDate() + i * 14);
    else d.setDate(d.getDate() + i * 7);
    const amt = i === n - 1 ? total - base * (n - 1) : base;
    plan.push({ seq: i + 1, due: d.toISOString().slice(0, 10), amount: amt, paid: 0, status: 'open' });
  }
  return plan;
}

function dealRecalc() {
  if (!_dealState) return;
  const item = document.getElementById('dlItem').value;
  const qty = Math.max(0, parseInt(document.getElementById('dlQty').value) || 0);
  const list = _dealPriceOf(item) * qty;
  document.getElementById('dlList').value = money(list) || '₪0';
  const kind = document.getElementById('dlDiscKind').value;
  const val = Number(document.getElementById('dlDiscVal').value) || 0;
  let total = list;
  if (kind === 'pct') total = list * (1 - val / 100);
  else if (kind === 'amount') total = list - val;
  else if (kind === 'custom') total = val;
  total = Math.max(0, _dealRound(total));
  _dealState.total = total; _dealState.list = list; _dealState.kind = kind; _dealState.val = val;
  document.getElementById('dlTotal').textContent = money(total) || '₪0';

  const planMode = document.getElementById('dlPayMode').value === 'plan';
  document.getElementById('dlPlanCfg').classList.toggle('hidden', !planMode);
  const prev = document.getElementById('dlPlanPreview');
  if (planMode) {
    const plan = _dealBuildPlan(); _dealState.plan = plan;
    prev.innerHTML = `<table class="data"><thead><tr><th>#</th><th>תאריך</th><th>סכום</th></tr></thead><tbody>
      ${plan.map(p => `<tr><td>${p.seq}</td><td>${heDate(p.due)}</td><td>${money(p.amount)}</td></tr>`).join('')}</tbody></table>`;
  } else { _dealState.plan = [{ seq: 1, due: today(), amount: total, paid: 0, status: 'open' }]; prev.innerHTML = ''; }
}

function dealCadenceToggle() {
  const cad = document.getElementById('dlCadence').value;
  document.getElementById('dlIssuesBox').classList.toggle('hidden', cad !== 'selected');
}
function dealStandingToggle() {
  const on = document.getElementById('dlStanding')?.checked;
  document.getElementById('dlStandingCfg')?.classList.toggle('hidden', !on);
  const amt = document.getElementById('dlStandingAmt');
  // ברירת מחדל לסכום החודשי: תשלום אחד מהפריסה, או סה"כ העסקה
  if (on && amt && !amt.value && _dealState) {
    const p = (_dealState.plan || [])[0];
    amt.value = p ? Number(p.amount) : (_dealState.total || '');
  }
}
function dealStandingCardHint() {
  const on = document.getElementById('dlStandingCard')?.checked;
  const h = document.getElementById('dlStandingHint');
  if (h) h.textContent = on
    ? 'בכל חודש הכרטיס השמור של הלקוח יחויב בסכום + מע"מ, תופק חשבונית מס-קבלה והתשלום יירשם בכרטסת. אם אין ללקוח כרטיס שמור — אחרי השמירה תוכל לשלוח לו קישור.'
    : 'המערכת תיצור רשומת חיוב חודשית אוטומטית. הפקת מסמך וגבייה בפועל — ידניות כרגיל.';
}
function _dealCollectDates() {
  return [...document.querySelectorAll('.dlIssChk:checked')].map(c => c.value).filter(Boolean).sort();
}

async function dealSave() {
  if (!_dealState || !_dealState.total) { toast('השלם גודל ומחיר', true); return; }
  const item = document.getElementById('dlItem').value;
  const qty = Math.max(1, parseInt(document.getElementById('dlQty').value) || 1);
  const type = document.getElementById('dlType').value;
  const discDesc = _dealState.kind === 'pct' ? `הנחה ${_dealState.val}% מהמחירון`
    : _dealState.kind === 'amount' ? `הנחה ${money(_dealState.val)}`
    : _dealState.kind === 'custom' ? 'מחיר כולל מיוחד' : '';
  const cadence = document.getElementById('dlCadence') ? document.getElementById('dlCadence').value : 'every';
  const selDates = cadence === 'selected' ? _dealCollectDates() : [];
  if (cadence === 'selected' && !selDates.length) { toast('בחר לפחות גיליון אחד ששוריין', true); return; }
  const totalInserts = cadence === 'selected' ? selDates.length : qty;
  const standing = !!document.getElementById('dlStanding')?.checked;
  const standingAmt = Number(document.getElementById('dlStandingAmt')?.value) || 0;
  if (standing && !(standingAmt > 0)) { toast('הזן סכום חודשי להוראת הקבע', true); return; }
  const payload = {
    is_standing_order: standing,
    standing_order_amount: standing ? standingAmt : null,
    customer_id: _dealState.customerId,
    price_item_id: item ? Number(item) : null,
    total_inserts: totalInserts,
    cadence: cadence,
    selected_dates: selDates,
    total_price: _dealState.total,
    billing_mode: (document.getElementById('dlBillMode')?.value === 'on_completion') ? 'on_completion' : 'upfront',
    start_date: today(),
    active: true,
    agent_id: _dealState.cust ? _dealState.cust.agent_id : null,
    payment_plan: _dealState.plan,
    notes: [DEAL_TYPES.find(t => t.v === type).t, discDesc].filter(Boolean).join(' · '),
  };
  const standingCard = standing && !!document.getElementById('dlStandingCard')?.checked;
  let { data: saved, error } = await saveContractSafe(payload, standingCard);
  if (error) { toast('שגיאה: ' + error.message, true); return; }
  await addInteraction('customer', _dealState.customerId, `נוצרה עסקה: ${money(_dealState.total)} (${payload.notes})`);
  toast('העסקה נשמרה ✓');
  // הוראת קבע בחיוב אוטומטי באשראי → חיוב חודשי קבוע מקושר לחוזה
  if (standingCard && typeof crCreateForContract === 'function') {
    const ctId = saved && (Array.isArray(saved) ? saved[0] && saved[0].id : saved.id);
    const pkg = (typeof nameOf === 'function' && item) ? nameOf('priceList', Number(item)) : '';
    if (ctId && await crCreateForContract(ctId, _dealState.customerId, standingAmt, 'הוראת קבע חודשית' + (pkg ? ' — ' + pkg : ''))) {
      if (typeof crOpen === 'function') { crOpen(_dealState.customerId); return; }
    } else if (!ctId) toast('החוזה נשמר, אבל לא התקבל מזהה — הגדר את החיוב האוטומטי מכרטיס הלקוח', true);
  }
  openCustomerCard(_dealState.customerId);
}

/* שמירה בטוחה: אם עמודות חדשות עדיין לא קיימות ב-DB — נשמר בלי לשבור */
async function saveContractSafe(payload, wantId) {
  const ins = x => wantId ? db.from('contracts').insert(x).select('id') : db.from('contracts').insert(x);
  let res = await ins(payload);
  if (res.error && /standing_order/i.test(res.error.message || '')) {
    const { is_standing_order, standing_order_amount, ...rest } = payload;
    if (is_standing_order) { toast('עמודות הוראת הקבע חסרות — יש להריץ את המיגרציה standing_orders', true); }
    res = await ins(rest);
  }
  if (res.error && /payment_plan|cadence|selected_dates|column/i.test(res.error.message || '')) {
    const { payment_plan, cadence, selected_dates, is_standing_order, standing_order_amount, ...safe } = payload;
    // בלי האזהרה המשתמש רואה "נשמר ✓" בעוד לוח התשלומים והתאריכים
    // שבחר נזרקו בשקט
    if (payment_plan || (selected_dates && selected_dates.length)) {
      toast('העסקה נשמרה בלי לוח תשלומים/תאריכים — עמודות חסרות במסד, יש להריץ את המיגרציה המתאימה', true);
    }
    res = await ins(safe);
  }
  return res;
}

/* לוח התשלומים בכרטיס הלקוח */
function dealPlanHtml(ct) {
  const plan = Array.isArray(ct.payment_plan) ? ct.payment_plan : null;
  if (!plan || !plan.length) return '';
  const paid = plan.reduce((s, p) => s + (Number(p.paid) || 0), 0);
  const total = Number(ct.total_price) || plan.reduce((s, p) => s + Number(p.amount), 0);
  const bal = total - paid;
  const badge = p => {
    const st = Number(p.paid) >= Number(p.amount) ? ['שולם', 'green'] : Number(p.paid) > 0 ? ['חלקי', 'amber'] : ['פתוח', ''];
    return `<span class="pill ${st[1]}">${st[0]}</span>`;
  };
  return `<div style="margin-top:8px;padding:10px;border:1px solid var(--line);border-radius:10px;background:#fbfcff">
    <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:.85rem;margin-bottom:8px">
      <span>סה"כ: <b>${money(total)}</b></span><span>שולם: <b style="color:var(--ok)">${money(paid)}</b></span>
      <span>יתרה: <b style="color:${bal > 0 ? 'var(--danger)' : 'var(--ok)'}">${money(bal)}</b></span>
    </div>
    <table class="data"><thead><tr><th>#</th><th>תאריך</th><th>סכום</th><th>שולם</th><th>מצב</th><th></th></tr></thead><tbody>
    ${plan.map(p => `<tr><td>${p.seq}</td><td>${heDate(p.due)}</td><td>${money(p.amount)}</td>
      <td>${money(p.paid) || '—'}</td><td>${badge(p)}</td>
      <td>${Number(p.paid) < Number(p.amount) ? `<button class="btn btn-sm btn-ghost" onclick="dealPayMenu(${ct.id},${p.seq})">＋ תשלום</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>`;
}

/* רישום תשלום על תשלום #seq — אטומי דרך RPC (נעילת שורה במסד), עם נפילה
   חיננית לקריאה-שינוי-כתיבה אם המיגרציה עוד לא רצה במופע. מחזיר true בהצלחה. */
async function _dealApplyPayment(contractId, seq, amt) {
  try {
    const { error } = await db.rpc('record_contract_payment', { p_contract_id: contractId, p_seq: seq, p_amount: amt });
    if (!error) return true;
    // הפונקציה לא קיימת עדיין (המיגרציה לא רצה) — נופלים לנתיב הישן
    const _missing = error.code === 'PGRST202' || error.code === '42883' || /record_contract_payment|function.*does not exist|schema cache/i.test(error.message || '');
    if (!_missing) { toast('שגיאה: ' + error.message, true); return false; }
  } catch (e) { /* נופלים לנתיב הישן */ }
  // fallback (לא אטומי): קריאה טרייה ואז כתיבה של כל המערך
  const ct2 = await run(db.from('contracts').select('payment_plan').eq('id', contractId).single());
  const plan2 = Array.isArray(ct2.payment_plan) ? ct2.payment_plan : [];
  const row2 = plan2.find(p => p.seq === seq);
  if (!row2) { toast('שורה לא נמצאה', true); return false; }
  row2.paid = Number(row2.paid || 0) + amt;
  row2.status = row2.paid >= Number(row2.amount) ? 'paid' : 'partial';
  const { error } = await db.from('contracts').update({ payment_plan: plan2 }).eq('id', contractId);
  if (error) { toast('שגיאה: ' + error.message, true); return false; }
  return true;
}

async function dealPay(contractId, seq) {
  const ct = await run(db.from('contracts').select('*').eq('id', contractId).single());
  const plan = Array.isArray(ct.payment_plan) ? ct.payment_plan : [];
  const row = plan.find(p => p.seq === seq);
  if (!row) { toast('שורה לא נמצאה', true); return; }
  const remain = Number(row.amount) - Number(row.paid || 0);
  const raw = prompt(`סכום התשלום לתשלום #${seq} (יתרה ${money(remain)}):`, String(remain));
  if (raw === null) return;
  const amt = Number(raw);
  if (!isFinite(amt) || amt <= 0) { toast('סכום לא תקין', true); return; }
  // רישום אטומי (נגד דריסת עדכון מקביל אחרי prompt שנשאר פתוח דקות)
  if (!await _dealApplyPayment(contractId, seq, amt)) return;
  await addInteraction('customer', ct.customer_id, `תשלום ${money(amt)} לעסקה (תשלום #${seq})`);
  toast('✓ נרשם תשלום ' + money(amt));
  openCustomerCard(ct.customer_id);
}

/* תפריט תשלום מלוח-התשלומים: הפקת חשבונית מס קבלה (EZcount + חוב) או רישום פנימי בלבד */
function dealPayMenu(contractId, seq) {
  document.getElementById('dpOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'dpOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  const close = "document.getElementById('dpOv').remove();";
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:14px;padding:18px;max-width:430px;width:92%;direction:rtl">
    <h3 style="margin:0 0 4px">💰 תשלום עבור החוזה</h3>
    <p class="muted" style="font-size:.83rem;margin:0 0 14px">איך לרשום את התשלום?</p>
    <div style="display:flex;flex-direction:column;gap:10px">
      <button class="btn" onclick="${close} dealPayInvoice(${contractId}, ${seq})">🧾 הפק חשבונית מס קבלה</button>
      <button class="btn btn-ghost" onclick="${close} dealPay(${contractId}, ${seq})">✓ רשום תשלום בלבד (ללא חשבונית)</button>
      <button class="btn btn-ghost" onclick="${close}">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
}

/* הפקת חשבונית מס קבלה על תשלום מלוח-התשלומים + עדכון הלוח */
async function dealPayInvoice(contractId, seq) {
  const ct = await run(db.from('contracts').select('*').eq('id', contractId).single());
  const plan = Array.isArray(ct.payment_plan) ? ct.payment_plan : [];
  const row = plan.find(p => p.seq === seq);
  if (!row) { toast('שורה לא נמצאה', true); return; }
  const remain = Number(row.amount) - Number(row.paid || 0);
  const raw = prompt(`סכום התשלום לתשלום #${seq} (יתרה ${money(remain)}, לפני מע"מ):`, String(remain));
  if (raw === null) return;
  const amt = Number(raw);
  if (!isFinite(amt) || amt <= 0) { toast('סכום לא תקין', true); return; }
  // רישום אטומי (כמו ב-dealPay) נגד דריסת עדכון מקביל
  if (!await _dealApplyPayment(contractId, seq, amt)) return;
  try { await addInteraction('customer', ct.customer_id, `תשלום ${money(amt)} לחוזה (תשלום #${seq}) — הופקה חשבונית מס קבלה`); } catch (e) { }
  const cust = (typeof _customers !== 'undefined' && (_customers || []).find(x => x.id === ct.customer_id))
    || (cache.customers || []).find(x => x.id === ct.customer_id)
    || await custLoad(ct.customer_id);
  if (!cust) { toast('לקוח לא נמצא', true); return; }
  if (typeof invOpenModal === 'function') {
    await invOpenModal(cust, 'invoice_receipt', true, { lines: [{ details: 'תשלום עבור חבילת פרסום — ' + (nameOf('priceList', ct.price_item_id) || '') + ' (תשלום #' + seq + ')', amount: 1, price: amt }], vatInc: false });
  } else { toast('מודל החשבונית לא זמין', true); }
}

/* ============================================================
   הוראות קבע (פיצ'ר #2) — יצירת חיוב חודשי + התראת כשל תשלום
   ------------------------------------------------------------
   יוצר רשומות חיוב (charges) בלבד — שום הפקת מסמך, גבייה או
   חיוב כספי בפועל. חיוב הו"ק של החודש הקודם שלא שולם עד מועד
   הפירעון → אירוע payment_failed למנוע ההתראות (#23).
   ============================================================ */

function _soMark(contractId) { return '[הו"ק חוזה ' + contractId + ']'; }
function _soAutoOn() { return String((cache.settings || {}).standing_orders_auto || '0') === '1'; }
function _soPrevYm(ym) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

/* יצירת חיובי הוראות קבע לחודש (ברירת מחדל: החודש הנוכחי) */
async function standingOrdersRun(ym, silent) {
  ym = ym || thisMonth(); // חודש מקומי — UTC נתן את החודש הקודם בליל ה-1
  let contracts = [];
  try {
    contracts = await run(db.from('contracts').select('*').eq('is_standing_order', true).eq('active', true));
  } catch (e) {
    if (!silent) toast('עמודות הוראת הקבע חסרות — יש להריץ את המיגרציה standing_orders', true);
    return null;
  }
  const out = { created: 0, skipped: 0, alerts: 0, missing_amount: 0 };
  const [y, m] = ym.split('-').map(Number);
  const lastDay = String(new Date(y, m, 0).getDate()).padStart(2, '0');

  // חיובי הו"ק שכבר קיימים לחודש — מניעת כפילות
  let existing = [];
  try {
    existing = await run(db.from('charges').select('id,description')
      .gte('issued_date', ym + '-01').lte('issued_date', ym + '-' + lastDay)
      .ilike('description', '%[הו"ק חוזה %'));
  } catch (e) { }

  // חוזים שנגבים אוטומטית באשראי (card-recurring) — החיוב נרשם שם, לא כאן (אחרת חוב כפול)
  let cardCt = new Set();
  try { cardCt = new Set(((await db.from('recurring_card_charges').select('contract_id').not('contract_id', 'is', null)).data || []).map(r => r.contract_id)); } catch (e) { }
  for (const ct of contracts) {
    if (cardCt.has(ct.id)) { out.skipped++; continue; }
    if (existing.some(ch => (ch.description || '').includes(_soMark(ct.id)))) { out.skipped++; continue; }
    const amt = Number(ct.standing_order_amount) || 0;
    if (!(amt > 0)) { out.missing_amount++; continue; }
    const pkg = (typeof nameOf === 'function' ? nameOf('priceList', ct.price_item_id) : '') || 'חוזה';
    try {
      await run(db.from('charges').insert({
        customer_id: ct.customer_id,
        amount: amt,
        description: 'הוראת קבע חודשית — ' + pkg + ' — ' + ym + ' ' + _soMark(ct.id),
        issued_date: ym + '-01',
        due_date: ym + '-' + lastDay,
        status: 'pending',
        agent_id: ct.agent_id || null,
        notes: 'נוצר אוטומטית ממנוע הוראות הקבע — טרם הופק מסמך'
      }));
      out.created++;
    } catch (e) { console.error('standing-orders insert', e); }
  }

  // כשל תשלום: חיובי הו"ק של החודש הקודם שמועד הפירעון שלהם עבר ולא שולמו
  try {
    const prev = _soPrevYm(ym);
    const [py, pm] = prev.split('-').map(Number);
    const prevLast = String(new Date(py, pm, 0).getDate()).padStart(2, '0');
    const prevCharges = await run(db.from('charges').select('id,customer_id,amount,status,due_date,description')
      .gte('issued_date', prev + '-01').lte('issued_date', prev + '-' + prevLast)
      .ilike('description', '%[הו"ק חוזה %')
      .in('status', ['pending', 'invoiced', 'partial', 'overdue']));
    const dueList = (prevCharges || []).filter(c => c.due_date && c.due_date < today());
    if (dueList.length) {
      const paidBy = {};
      try {
        const pays = await run(db.from('payments').select('charge_id,amount').in('charge_id', dueList.map(c => c.id)));
        pays.forEach(p => paidBy[p.charge_id] = (paidBy[p.charge_id] || 0) + Number(p.amount || 0));
      } catch (e) { }
      for (const ch of dueList) {
        const bal = Number(ch.amount || 0) - (paidBy[ch.id] || 0);
        if (bal <= 0.005) continue;
        if (typeof alertsPublishEvent === 'function') {
          await alertsPublishEvent('payment_failed', {
            customer_id: ch.customer_id,
            customer_name: (typeof nameOf === 'function' ? nameOf('customers', ch.customer_id) : '') || ('לקוח #' + ch.customer_id),
            amount: Math.round(bal * 100) / 100,
            charge_id: ch.id
          }, 'standing_orders');
          out.alerts++;
        }
      }
    }
  } catch (e) { console.error('standing-orders failures', e); }

  try {
    await db.from('settings').upsert({ key: 'standing_orders_last', value: ym });
    cache.settings.standing_orders_last = ym;
  } catch (e) { }
  if (!silent) toast(`הוראות קבע ${ym}: נוצרו ${out.created} חיובים` +
    (out.skipped ? ` · ${out.skipped} כבר קיימים` : '') +
    (out.missing_amount ? ` · ${out.missing_amount} בלי סכום חודשי!` : '') +
    (out.alerts ? ` · ${out.alerts} דיווחי כשל תשלום` : ''));
  return out;
}

/* ריצה אוטומטית פעם בחודש בכניסת מנהל — רק כשהמתג דלוק */
async function standingOrdersAutoCheck() {
  try {
    if (typeof profile === 'undefined' || profile.role !== 'admin') return;
    if (!_soAutoOn()) return;
    const ym = thisMonth(); // חודש מקומי — UTC נתן את החודש הקודם בליל ה-1
    if ((cache.settings || {}).standing_orders_last === ym) return;
    const r = await standingOrdersRun(ym, true);
    if (r && (r.created || r.alerts)) toast(`🔁 הוראות קבע: נוצרו ${r.created} חיובים לחודש${r.alerts ? ' · ' + r.alerts + ' דיווחי כשל' : ''}`);
  } catch (e) { }
}

/* כרטיס ההגדרות */
function standingOrdersCard() {
  const s = cache.settings || {};
  return `
<div class="card card-pad">
<b>הוראות קבע לחוזים 🔁</b>
<p class="muted" style="font-size:.82rem">חוזה שסומן "הוראת קבע" מקבל רשומת חיוב חודשית אוטומטית (בגבייה). יצירת רשומה בלבד — הפקת מסמך וגבייה בפועל נשארות ידניות. חיוב שלא שולם עד מועד הפירעון מדווח למנוע ההתראות ככשל תשלום.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" id="setSoAuto" ${_soAutoOn() ? 'checked' : ''} onchange="standingOrdersToggleAuto(this.checked)" style="width:18px;height:18px">
יצירה אוטומטית פעם בחודש (בכניסה הראשונה של מנהל)
</label>
<p class="muted" style="font-size:.78rem;margin-top:4px">${s.standing_orders_last ? 'רץ לאחרונה: ' + esc(s.standing_orders_last) + '.' : 'טרם רץ.'}</p>
<div style="display:flex;gap:8px;margin-top:10px">
<button class="btn btn-sm" onclick="standingOrdersRun()">🔁 צור חיובי החודש עכשיו</button>
</div>
</div>`;
}

async function standingOrdersToggleAuto(on) {
  await run(db.from('settings').upsert({ key: 'standing_orders_auto', value: on ? '1' : '0' }));
  cache.settings.standing_orders_auto = on ? '1' : '0';
  toast(on ? 'יצירה אוטומטית הופעלה — תרוץ פעם בחודש' : 'יצירה אוטומטית כובתה (הכפתור הידני עדיין עובד)');
}

/* ============================================================
   מעקב חבילות (פיצ'ר #6) — שיוך מודעה לחבילה פעילה
   ------------------------------------------------------------
   החבילות הן החוזים הקיימים (total_inserts / ניצול לפי ads.contract_id).
   כאן: איתור חבילה פעילה עם יתרה, ושיוך מודעה ידנית אליה כדי
   שהמונה "X מתוך Y" ירד גם על מודעות שלא נוצרו אוטומטית.
   ============================================================ */

/* פירוק ניצול חוזה — מה פורסם בפועל מול מה ששוריין (בדיקת יתרות 22.12.2026).
   used        = כל מודעה משויכת שלא בוטלה + used_offset (פרסומים שנוצלו לפני הזנת החוזה,
                 כפי שסוכם עם הלקוח). זה המספר שחוסם יצירת מודעות מעבר לחבילה — לא משתנה.
   published   = מודעות בסטטוס "פורסמה" + מודעות שאומתו כמודפסות + used_offset.
   reserved    = מודעות משויכות בגיליון שעוד לא יצא.
   printedOnly = בגיליון שיצא, משובצת בעמוד ולא סומנה "פורסמה" — לפי אמת מול מודפס הודפסה.
   notPrinted  = בגיליון שיצא, בלי עמוד — לפי אמת מול מודפס לא הודפסה (אם הגיליון אומת),
                 או שלא שובצה. נספרת ב-used עד שמבטלים אותה.
   issues: { issue_id: {status, issue_number} } (או { issue_id: status }) */
function ctUsageBreakdown(ct, ads, issues) {
  const off = Number(ct.used_offset) || 0, total = Number(ct.total_inserts) || 0;
  let live = 0, pub = 0, res = 0, printedOnly = 0, notPrinted = 0;
  for (const a of ads || []) {
    if (Number(a.contract_id) !== Number(ct.id) || ['cancelled', 'rejected'].includes(a.status)) continue;
    live++;
    const iss = (issues || {})[a.issue_id];
    const st = iss && typeof iss === 'object' ? iss.status : iss;
    const out = ['published', 'closed'].includes(st);
    if (a.status === 'published') pub++;
    else if (out && Number(a.page_number) > 0) printedOnly++;
    else if (out) notPrinted++;
    else res++;
  }
  const used = live + off;
  return { total, used, published: pub + printedOnly + off, reserved: res, printedOnly, notPrinted, stuck: printedOnly + notPrinted, offset: off, left: Math.max(0, total - used) };
}

/* מודעות שפורסמו ללקוח מתחילת החוזה ולא שויכו לשום חוזה, באותו גודל או במחיר המודעה בחוזה —
   כנראה פרסום מהחוזה שחויב בנפרד, ולכן השיוך האוטומטי דילג עליו. לבדיקה ושיוך ידני. */
function ctUnlinkedSuspects(ct, unlinkedAds, issueInfo) {
  const per = Number(ct.total_inserts) ? Number(ct.total_price) / Number(ct.total_inserts) : 0;
  const from = String(ct.start_date || ct.created_at || '').slice(0, 10);
  return (unlinkedAds || []).filter(a => {
    if (a.contract_id || a.customer_id !== ct.customer_id || a.status !== 'published') return false;
    const iss = (issueInfo || {})[a.issue_id];
    if (!iss || String(iss.publish_date || '') < from) return false;
    return (ct.price_item_id && a.price_item_id === ct.price_item_id) || (per > 0 && Math.abs((Number(a.price) || 0) - per) < 1);
  });
}

/* חבילות פעילות עם יתרת ניצול ללקוח: [{ct, used, total, left}] */
async function packagesWithRemaining(customerId) {
  let contracts = [];
  try {
    contracts = await run(db.from('contracts').select('*').eq('customer_id', customerId).eq('active', true));
  } catch (e) { return []; }
  if (!contracts.length) return [];
  const out = [];
  for (const ct of contracts) {
    const total = Number(ct.total_inserts) || 0;
    if (!total) continue;
    let count = 0;
    try {
      const r = await db.from('ads').select('id', { count: 'exact', head: true })
        .eq('contract_id', ct.id).not('status', 'in', '("cancelled","rejected")');
      count = r.count || 0;
    } catch (e) { }
    const used = count + (Number(ct.used_offset) || 0);
    if (used < total) out.push({ ct, used, total, left: total - used });
  }
  return out;
}

/* ===== שיוך אוטומטי של מודעות לחבילות =====
   מודעה של הלקוח שלא שויכה לשום חבילה (למשל הוזנה לפני שהחבילה נפתחה) משויכת
   לבד לחבילה פעילה של אותו לקוח באותו גודל (price_item_id), עד שהחבילה מתמלאת —
   מהמודעה הוותיקה לחדשה, והחבילה הוותיקה קודם. מודעה שכבר חויבה בנפרד
   (deal_stage חויבה/שולמה) לא משויכת אוטומטית — כדי לא לחייב אותה פעמיים —
   וגם לא מודעה שנוצרה יותר מ-30 יום לפני פתיחת החבילה.
   נקרא בפתיחת כרטיס לקוח, בדף החוזים, ביצירת חבילה ובהזנת מודעה חדשה. */
function _pkgAutoPlan(contracts, usedMap, ads) {
  const out = [];
  const taken = new Set();
  const cts = [...contracts].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id - b.id);
  const pool = [...ads].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id - b.id);
  for (const ct of cts) {
    let left = (Number(ct.total_inserts) || 0) - (usedMap[ct.id] || 0) - (Number(ct.used_offset) || 0);
    if (left <= 0 || !ct.price_item_id) continue;
    for (const a of pool) {
      if (left <= 0) break;
      if (taken.has(a.id) || a.customer_id !== ct.customer_id || a.price_item_id !== ct.price_item_id) continue;
      // רק מודעות מהתקופה של החבילה (עד 30 יום לפני פתיחתה) — לא מודעות ישנות שנמכרו בנפרד
      const _from = Date.parse(String(ct.start_date || ct.created_at || '').slice(0, 10));
      if (Number.isFinite(_from) && Date.parse(String(a.created_at || '').slice(0, 10)) < _from - 30 * 86400000) continue;
      taken.add(a.id); out.push({ adId: a.id, contractId: ct.id }); left--;
    }
  }
  return out;
}
/* חבילה ששולמה/חויבה מראש: מודעה שמשויכת אליה מסומנת "חשבונית הופקה" —
   אחרת הפרסום, חיוב הגיליון וההפקה האוטומטית מחייבים אותה שוב בנפרד
   (טרקלין, 12.2026: חבילה של 20 שחויבה במלואה, ומודעות ממנה חויבו פר-גיליון). */
async function pkgMarkPrepaidAds(contractId, adIds) {
  try {
    const ids = (adIds || []).map(Number).filter(Boolean);
    if (!contractId || !ids.length) return 0;
    const ct = ((await db.from('contracts').select('prepaid').eq('id', contractId).limit(1)).data || [])[0];
    if (!ct || !ct.prepaid) return 0;
    const { data } = await db.from('ads').update({ deal_stage: 'invoiced' }).in('id', ids)
      .or('deal_stage.is.null,deal_stage.not.in.(invoiced,paid)').select('id');
    return (data || []).length;
  } catch (e) { console.error('pkg prepaid mark', e); return 0; }
}

async function pkgAutoLink(customerIds) {
  try {
    const ids = [...new Set((customerIds || []).map(Number).filter(n => n > 0))];
    if (!ids.length) return 0;
    const contracts = (await db.from('contracts').select('id,customer_id,price_item_id,total_inserts,used_offset,created_at,start_date').in('customer_id', ids).eq('active', true)).data || [];
    if (!contracts.length) return 0;
    const usedRows = (await db.from('ads').select('contract_id').in('contract_id', contracts.map(c => c.id)).not('status', 'in', '("cancelled","rejected")')).data || [];
    const usedMap = {}; usedRows.forEach(r => { usedMap[r.contract_id] = (usedMap[r.contract_id] || 0) + 1; });
    const custs = [...new Set(contracts.map(c => c.customer_id))];
    const ads = ((await db.from('ads').select('id,customer_id,price_item_id,created_at,deal_stage').in('customer_id', custs)
      .is('contract_id', null).not('status', 'in', '("cancelled","rejected")')).data || [])
      .filter(a => !['invoiced', 'paid'].includes(a.deal_stage));
    const plan = _pkgAutoPlan(contracts, usedMap, ads);
    if (!plan.length) return 0;
    const byCt = {}; plan.forEach(p => (byCt[p.contractId] = byCt[p.contractId] || []).push(p.adId));
    let n = 0;
    for (const [ctId, adIds] of Object.entries(byCt)) {
      const { data: upd, error } = await db.from('ads').update({ contract_id: Number(ctId) }).in('id', adIds).is('contract_id', null).select('id');
      if (error) { console.error('pkg auto-link', error); continue; }
      const done = (upd || []).map(r => r.id);
      n += done.length;
      if (done.length) {
        // החיוב שנוצר בפרסום — מסומן כשייך לחבילה (הסכום לא משתנה)
        try { await db.from('charges').update({ contract_id: Number(ctId) }).in('ad_id', done).is('contract_id', null); } catch (e) { }
        for (const id of done) { try { await addInteraction('ad', id, 'שויך אוטומטית לחבילה (אותו גודל)'); } catch (e) { } }
        await pkgMarkPrepaidAds(Number(ctId), done);
      }
    }
    return n;
  } catch (e) { console.error('pkg auto-link', e); return 0; }
}

/* שיוך מודעות קיימות לחבילה (מכרטיס הלקוח): מודעות שהוזנו לפני שהחבילה נוצרה,
   או שבחרו "בלי שיוך" — לא נספרות בניצול. בחירה בתיבות, עד מספר הפרסומים שנותרו.
   גם החיוב שנוצר למודעה בפרסום מקבל את מספר החבילה (contract_id) — בלי שינוי בסכום. */
async function pkgLinkExistingOpen(contractId) {
  const ct = (await run(db.from('contracts').select('*').eq('id', contractId).limit(1)))[0];
  if (!ct) { toast('החבילה לא נמצאה', true); return; }
  const pk = (await packagesWithRemaining(ct.customer_id)).find(p => p.ct.id === ct.id);
  const left = pk ? pk.left : 0;
  if (!left) { toast('החבילה כבר נוצלה במלואה', true); return; }
  // רק מודעות שעוד לא חויבו — מודעה שכבר הופקה לה חשבונית (למשל מלפני החבילה)
  // לא נכנסת לחבילה: היא כבר שולמה בנפרד, ושיוכה רק היה מוריד את יתרת החבילה
  const ads = (await run(db.from('ads').select('id,title,issue_id,status,price,discount,created_at,deal_stage')
    .eq('customer_id', ct.customer_id).is('contract_id', null).not('status', 'in', '("cancelled","rejected")')
    .order('created_at', { ascending: true }))).filter(a => !['invoiced', 'paid'].includes(a.deal_stage));
  if (!ads.length) { toast('אין מודעות לא משויכות שטרם חויבו'); return; }
  const iss = id => { const i = (cache.issues || []).find(x => x.id === id); return i ? 'גיליון ' + i.issue_number : ''; };
  const st = s => (typeof STATUS !== 'undefined' && STATUS.ad && STATUS.ad[s]) ? STATUS.ad[s][0] : s;
  document.getElementById('pkgLinkOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'pkgLinkOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:14px;padding:18px;max-width:480px;width:100%;direction:rtl;max-height:85vh;overflow:auto">
    <h3 style="margin:0 0 4px">🔗 שיוך מודעות לחבילה</h3>
    <p class="muted" style="font-size:.85rem;margin:0 0 10px">${esc(nameOf('priceList', ct.price_item_id) || 'חבילה')} × ${ct.total_inserts} · נותרו <b>${left}</b>. סמן/י את המודעות שפורסמו במסגרת החבילה:</p>
    <div style="display:flex;flex-direction:column;gap:6px">${ads.map(a => `<label style="display:flex;gap:8px;align-items:center;padding:8px 10px;border:1px solid var(--line,#e5e7eb);border-radius:9px;cursor:pointer">
      <input type="checkbox" class="pkgLinkCb" value="${a.id}" style="width:auto" onchange="_pkgLinkLimit(${left})">
      <span style="flex:1"><b>${esc(a.title || 'מודעה')}</b><span class="muted" style="font-size:.8rem"> · ${esc(iss(a.issue_id))} · ${esc(st(a.status))}</span></span>
      <span style="font-size:.85rem">${money(Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0)))}</span></label>`).join('')}</div>
    <div class="m-actions" style="margin-top:14px">
      <button class="btn" onclick="pkgLinkExistingSave(${ct.id}, ${ct.customer_id})">שייך לחבילה</button>
      <button class="btn btn-ghost" onclick="document.getElementById('pkgLinkOv').remove()">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
}
function _pkgLinkLimit(left) {
  const cbs = [...document.querySelectorAll('.pkgLinkCb')];
  const n = cbs.filter(c => c.checked).length;
  cbs.forEach(c => { if (!c.checked) c.disabled = n >= left; });
}
async function pkgLinkExistingSave(contractId, customerId) {
  const ids = [...document.querySelectorAll('.pkgLinkCb:checked')].map(c => Number(c.value));
  if (!ids.length) { toast('לא נבחרו מודעות', true); return; }
  await run(db.from('ads').update({ contract_id: contractId }).in('id', ids).is('contract_id', null));
  // החיוב שנוצר בפרסום (חיוב פר-מודעה) — מסומן כשייך לחבילה; הסכום לא משתנה
  try { await db.from('charges').update({ contract_id: contractId }).in('ad_id', ids).is('contract_id', null); } catch (e) { }
  for (const id of ids) { try { await addInteraction('ad', id, 'שויך לחבילה (מכרטיס הלקוח)'); } catch (e) { } }
  await pkgMarkPrepaidAds(contractId, ids);
  document.getElementById('pkgLinkOv')?.remove();
  toast(`✓ ${ids.length} מודעות שויכו לחבילה`);
  if (typeof openCustomerCard === 'function') openCustomerCard(customerId);
}

/* מודעות שפורסמו מתחילת החוזה, באותו גודל או במחיר המודעה בחוזה, שכבר חויבו בנפרד —
   השיוך האוטומטי מדלג עליהן (כדי לא לחייב פעמיים), ולכן הן לא נספרות בניצול.
   כאן הן מוצגות לאישור: רק מה שמסמנים ומאשרים משויך לחוזה ונספר בו.
   השיוך משנה רק את contract_id — לא את המחיר, לא את שלב החיוב ולא את החשבונית. */
async function _pkgBilledSuspects(ct) {
  const ads = (await run(db.from('ads').select('id,title,customer_id,issue_id,status,price,discount,price_item_id,contract_id,deal_stage')
    .eq('customer_id', ct.customer_id).is('contract_id', null).eq('status', 'published')))
    .filter(a => ['invoiced', 'paid'].includes(a.deal_stage));
  if (!ads.length) return [];
  const ids = [...new Set(ads.map(a => a.issue_id).filter(Boolean))];
  const info = {};
  if (ids.length) ((await db.from('issues').select('id,issue_number,publish_date,status').in('id', ids)).data || []).forEach(i => { info[i.id] = i; });
  return ctUnlinkedSuspects(ct, ads, info).map(a => ({ ...a, _iss: info[a.issue_id] }));
}
async function pkgLinkBilledOpen(contractId) {
  const ct = (await run(db.from('contracts').select('*').eq('id', contractId).limit(1)))[0];
  if (!ct) { toast('החוזה לא נמצא', true); return; }
  const used = ((await db.from('ads').select('id', { count: 'exact', head: true }).eq('contract_id', ct.id)
    .not('status', 'in', '("cancelled","rejected")')).count || 0) + (Number(ct.used_offset) || 0);
  const left = Math.max(0, (Number(ct.total_inserts) || 0) - used);
  if (!left) { toast('החוזה כבר נוצל במלואו', true); return; }
  const ads = await _pkgBilledSuspects(ct);
  if (!ads.length) { toast('אין מודעות שחויבו בנפרד שנראות חלק מהחוזה'); return; }
  document.getElementById('pkgLinkOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'pkgLinkOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px';
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  ov.innerHTML = `<div style="background:var(--card,#fff);border-radius:14px;padding:18px;max-width:480px;width:100%;direction:rtl;max-height:85vh;overflow:auto">
    <h3 style="margin:0 0 4px">🔗 לספור בחוזה מודעות שחויבו בנפרד</h3>
    <p class="muted" style="font-size:.85rem;margin:0 0 6px">${esc(nameOf('customers', ct.customer_id) || '')} · ${esc(nameOf('priceList', ct.price_item_id) || 'חוזה')} × ${ct.total_inserts} · נותרו <b>${left}</b>.</p>
    <p style="font-size:.82rem;margin:0 0 10px;background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:6px 9px">המודעות האלה פורסמו מתחילת החוזה וכבר חויבו בנפרד. סמן/י רק את אלה שהן חלק מהחוזה. השיוך סופר אותן בחוזה ולא משנה את החיוב או את החשבונית.</p>
    <div style="display:flex;flex-direction:column;gap:6px">${ads.map(a => `<label style="display:flex;gap:8px;align-items:center;padding:8px 10px;border:1px solid var(--line,#e5e7eb);border-radius:9px;cursor:pointer">
      <input type="checkbox" class="pkgLinkCb" value="${a.id}" style="width:auto" onchange="_pkgLinkLimit(${left})">
      <span style="flex:1"><b>${esc(a.title || 'מודעה')}</b><span class="muted" style="font-size:.8rem"> · ${a._iss ? 'גיליון ' + a._iss.issue_number : ''} · ${a.deal_stage === 'paid' ? 'שולמה' : 'חויבה'}</span></span>
      <span style="font-size:.85rem">${money(Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0)))}</span></label>`).join('')}</div>
    <div class="m-actions" style="margin-top:14px">
      <button class="btn" onclick="pkgLinkBilledSave(${ct.id}, ${ct.customer_id})">אשר וספור בחוזה</button>
      <button class="btn btn-ghost" onclick="document.getElementById('pkgLinkOv').remove()">ביטול</button>
    </div></div>`;
  document.body.appendChild(ov);
}
async function pkgLinkBilledSave(contractId, customerId) {
  const ids = [...document.querySelectorAll('.pkgLinkCb:checked')].map(c => Number(c.value));
  if (!ids.length) { toast('לא נבחרו מודעות', true); return; }
  // רק contract_id — שלב החיוב והסכום נשארים כמו שהם (המודעה כבר חויבה)
  await run(db.from('ads').update({ contract_id: contractId }).in('id', ids).is('contract_id', null));
  try { await db.from('charges').update({ contract_id: contractId }).in('ad_id', ids).is('contract_id', null); } catch (e) { }
  for (const id of ids) { try { await addInteraction('ad', id, 'נספרה בחוזה באישור (חויבה בנפרד — החיוב לא השתנה)'); } catch (e) { } }
  document.getElementById('pkgLinkOv')?.remove();
  toast(`✓ ${ids.length} מודעות נספרו בחוזה`);
  if (typeof currentPage !== 'undefined' && currentPage === 'contracts' && typeof openPage === 'function') { openPage('contracts'); return; }
  if (typeof openCustomerCard === 'function') openCustomerCard(customerId);
}

/* שיוך מודעה חדשה לחבילה פעילה (נקרא אחרי שמירת מודעה ידנית).
   חבילה אחת → שיוך אוטומטי; כמה → בחירה; אין → לא קורה כלום. */
async function packageLinkAd(adId, customerId) {
  try {
    const pkgs = await packagesWithRemaining(customerId);
    if (!pkgs.length) return;
    let chosen = pkgs[0];
    // חבילה אחת בדיוק באותו גודל כמו המודעה — שיוך אוטומטי, בלי שאלה
    let _sz = null;
    try { _sz = ((await db.from('ads').select('price_item_id').eq('id', adId).limit(1)).data || [])[0]?.price_item_id || null; } catch (e) { }
    const _same = _sz ? pkgs.filter(p => p.ct.price_item_id === _sz) : [];
    if (_same.length === 1) chosen = _same[0];
    else if (pkgs.length > 1) {
      const menu = pkgs.map((p, i) => `${i + 1}. ${nameOf('priceList', p.ct.price_item_id) || 'חבילה'} — נותרו ${p.left} מתוך ${p.total}`).join('\n');
      const raw = prompt(`ללקוח כמה חבילות פעילות — לאיזו לשייך את המודעה?\n${menu}\n\n(מספר, או ביטול לבלי שיוך)`, '1');
      if (raw === null) return;
      chosen = pkgs[Math.min(pkgs.length, Math.max(1, Number(raw) || 1)) - 1];
    } else {
      if (!confirm(`ללקוח חבילה פעילה: ${nameOf('priceList', chosen.ct.price_item_id) || 'חבילה'} — נותרו ${chosen.left} מתוך ${chosen.total}.\nלשייך את המודעה לחבילה? (המונה יירד)`)) return;
    }
    await run(db.from('ads').update({ contract_id: chosen.ct.id }).eq('id', adId));
    await pkgMarkPrepaidAds(chosen.ct.id, [adId]);
    await addInteraction('ad', adId, `שויך לחבילה (${nameOf('priceList', chosen.ct.price_item_id) || ''}) — נותרו ${chosen.left - 1} מתוך ${chosen.total}`);
    toast(`✓ שויך לחבילה — נותרו ${chosen.left - 1} מתוך ${chosen.total}` + (chosen.left - 1 === 0 ? ' · החבילה נוצלה! 🎉' : ''));
  } catch (e) { console.error('package link', e); }
}

/* ── חבילה שכבר חויבה, אבל לא סומנה "חויבה מראש" ─────────────────────
   קורה כשהחשבונית על החבילה הופקה לא מכפתור החבילה (חשבון עסקה מהצ'אט,
   חשבונית ידנית, או לפני שהחבילה נוצרה במערכת). אז המודעות שלה נולדות
   "לא חויבו" ומחויבות שוב. _pkgDocMatch מחפש מסמך בתוקף על סכום החבילה
   (לפני או כולל מע"מ) — כרטיס הלקוח מציג אותו ומציע לסמן את החבילה. */
function _pkgDocMatch(ct, docs, vatPct) {
  const net = Number(ct && ct.total_price) || 0;
  if (net <= 0) return null;
  const gross = Math.round(net * (1 + (Number(vatPct) > 0 ? Number(vatPct) : 18) / 100) * 100) / 100;
  const kinds = ['proforma', 'tax_invoice', 'invoice_receipt'];
  const near = (a, b) => Math.abs(a - b) <= 1;
  const hits = (docs || []).filter(d => d && d.status === 'issued' && kinds.includes(d.doc_kind))
    .filter(d => { const g = (typeof _invDocGross === 'function') ? _invDocGross(d) : Number(d.total) || 0; return g > 0 && (near(g, gross) || near(g, net)); });
  if (!hits.length) return null;
  // חשבונית מס / מס-קבלה עדיפות על חשבון עסקה (הן המסמך שמחייב בפועל)
  hits.sort((a, b) => (a.doc_kind === 'proforma') - (b.doc_kind === 'proforma'));
  return hits[0];
}

/* סימון ידני: "החבילה כבר חויבה". מסמן את החבילה ואת כל המודעות שלה —
   מעכשיו הן לא מחויבות בפרסום, בחיוב הגיליון או בהפקה האוטומטית.
   לא מבטל שום חיוב או מסמך קיים: רק מראה כמה חיובים פתוחים כבר יש על מודעות החבילה. */
async function pkgMarkPaidOpen(contractId, docNum) {
  const ct = ((await db.from('contracts').select('*').eq('id', contractId).limit(1)).data || [])[0];
  if (!ct) { toast('החבילה לא נמצאה', true); return; }
  if (ct.prepaid) { toast('החבילה כבר מסומנת כמחויבת'); return; }
  const ads = (await db.from('ads').select('id,deal_stage').eq('contract_id', contractId).not('status', 'in', '("cancelled","rejected")')).data || [];
  const toMark = ads.filter(a => !['invoiced', 'paid'].includes(a.deal_stage)).length;
  let openCh = 0;
  if (ads.length) {
    try {
      const ch = (await db.from('charges').select('id,status').in('ad_id', ads.map(a => a.id))).data || [];
      openCh = ch.filter(c => !['cancelled', 'lost', 'paid'].includes(c.status)).length;
    } catch (e) { }
  }
  const name = nameOf('priceList', ct.price_item_id) || 'החבילה';
  if (!confirm(`לסמן ש"${name} × ${ct.total_inserts}" כבר חויבה${docNum ? ' (מסמך ' + docNum + ')' : ''}?\n\n` +
    `• ${toMark} מודעות מהחבילה יסומנו "חשבונית הופקה".\n` +
    `• מודעות חדשות מהחבילה לא יחויבו בנפרד: לא בפרסום, לא בחיוב הגיליון ולא בהפקה האוטומטית.\n` +
    `• לא מופק ולא מבוטל שום מסמך או חיוב.` +
    (openCh ? `\n\n⚠ למודעות מהחבילה יש כבר ${openCh} חיובים פתוחים בנפרד. הם נשארים — כדאי לבדוק אותם בכרטסת.` : ''))) return;
  if (typeof markContractPrepaid !== 'function') { toast('פונקציית הסימון לא זמינה', true); return; }
  await markContractPrepaid(contractId);
  try { await addInteraction('customer', ct.customer_id, `החבילה "${name} × ${ct.total_inserts}" סומנה כמחויבת מראש${docNum ? ' (מסמך ' + docNum + ')' : ''}`); } catch (e) { }
  toast('✓ החבילה סומנה כמחויבת — המודעות שלה לא יחויבו שוב');
  if (typeof openCustomerCard === 'function') openCustomerCard(ct.customer_id);
}
