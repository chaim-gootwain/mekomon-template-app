/* ============================================================
invoice-charge.js — סנכרון חשבוניות → ספר החוב הפנימי (charges/payments)
------------------------------------------------------------
כשמפיקים מסמך ב-EZcount (invCall), מעדכנים אוטומטית את החוב:
  • חשבון עסקה / חשבונית מס  → נוצר חיוב פתוח (חוב), לתשלום לפי תנאי הלקוח.
  • חשבונית מס/קבלה / קבלה   → נרשם תשלום שסוגר את החוב הפתוח (הישן ביותר קודם);
                               אם אין חוב פתוח — נרשם כחיוב ששולם (מכירה ישירה, נטו 0).
מונע כפל: כל רשומה מתויגת ב-notes ב-"#doc:<אסמכתא>" ונבדקת לפני יצירה.
============================================================ */

'use strict';

const IC_ORDER_KINDS = ['proforma', 'tax_invoice'];      // יוצרים חוב
const IC_PAY_KINDS = ['invoice_receipt', 'receipt'];     // סוגרים חוב
const IC_CREDIT_KINDS = ['credit'];                      // מבטלים חוב (זיכוי)

function _icAddDays(dateStr, n) { const [y, m, d] = String(dateStr).split('-').map(Number); const dt = new Date(Date.UTC(y, m - 1, d)); dt.setUTCDate(dt.getUTCDate() + n); return dt.toISOString().slice(0, 10); }
function _icDue(terms) { const t = today(); if (terms === 'net30') return _icAddDays(t, 30); if (terms === 'net60') return _icAddDays(t, 60); return t; }
function _icPayMethod() { return (typeof PAY_METHODS !== 'undefined' && PAY_METHODS.transfer) ? 'transfer' : Object.keys(PAY_METHODS || { other: 1 })[0]; }

/* אסמכתא ייחודית למסמך (למניעת כפל) */
function _icRef(doc, body) { return String((doc && doc.doc_number) || (body && body.transaction_id) || '').trim(); }

/* התאמת תג מדויקת: "#doc:123" לא יתפוס "#doc:1234" (מספרי המסמכים רציפים,
   כך שהתנגשות קידומת מובטחת עם הזמן). ilike נשאר כסינון גס בשאילתה —
   ההכרעה הסופית כאן. */
function _icTagIn(notes, tag) {
  if (!notes || !tag) return false;
  const esc = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(esc + '(?![0-9A-Za-z])').test(String(notes));
}
function _icHasDocTag(notes, ref) { return _icTagIn(notes, '#doc:' + ref); }

/* שיעור המע"מ מההגדרות (אחוזים) — ברירת מחדל 18. מסמכי הזמנה נשמרים עם
   total=null, כך שהחישוב מהשורות הוא הנתיב הראשי (לא גיבוי); מע"מ מקובע 18%
   כאן היה מנפח את החוב בכרטסת לעומת המסמך במופע עם שיעור מע"מ אחר. */
function _icVatRate() { const v = Number((cache.settings || {}).vat_rate); return Number.isFinite(v) && v > 0 ? v : 18; }

/* סכום המסמך כולל מע"מ (מעדיפים את total מהמסמך; אחרת מחשבים מהשורות) */
function _icDocTotal(doc, body) {
  const t = Number(doc && doc.total);
  if (Number.isFinite(t) && t > 0) return t;
  const items = (body && body.items) || [];
  let sum = 0; items.forEach(it => sum += (Number(it.amount) || 1) * (Number(it.price) || 0));
  if (body && !body.vat_included) sum = sum * (1 + _icVatRate() / 100); // מע"מ לפי ההגדרות
  return Math.round(sum * 100) / 100;
}

/* תכנון פריסת תשלום על חובות פתוחים — פונקציה טהורה (נבדקת) */
function _icPlanSettlement(openCharges, total) {
  const allocs = []; let remaining = total;
  for (const ch of openCharges) {
    if (remaining <= 0) break;
    const bal = Number(ch.balance);
    if (bal <= 0) continue;
    const applied = Math.min(remaining, bal);
    allocs.push({ id: ch.id, applied, newStatus: (bal - applied) <= 0.001 ? 'paid' : 'partial' });
    remaining = Math.round((remaining - applied) * 100) / 100;
  }
  return { allocs, leftover: Math.round(remaining * 100) / 100 };
}

/* בדיקת כפל — האם כבר טופל מסמך זה */
async function _icAlreadyDone(cid, ref) {
  if (!ref) return false;
  try {
    const c = await db.from('charges').select('id,notes').eq('customer_id', cid).ilike('notes', '%#doc:' + ref + '%').limit(20);
    if ((c.data || []).some(r => _icHasDocTag(r.notes, ref))) return true;
    const p = await db.from('payments').select('id,notes').eq('customer_id', cid).ilike('notes', '%#doc:' + ref + '%').limit(20);
    if ((p.data || []).some(r => _icHasDocTag(r.notes, ref))) return true;
  } catch (e) { /* אם notes לא קיים בסכימה — לא חוסמים */ }
  return false;
}

/* חובות פתוחים של מסמך (לפי תג #doc) */
async function _icOpenChargesFor(cid, ref) {
  if (!ref) return [];
  try {
    const rows = (await db.from('charges').select('id,amount,notes,status').eq('customer_id', cid)
      .in('status', ['pending', 'invoiced', 'partial', 'overdue']).ilike('notes', '%#doc:' + ref + '%')).data || [];
    const open = rows.filter(r => _icHasDocTag(r.notes, ref));
    if (!open.length) return [];
    const paid = (await db.from('payments').select('charge_id,amount').in('charge_id', open.map(r => r.id))).data || [];
    return open.map(r => ({ ...r, paid: paid.filter(p => p.charge_id === r.id).reduce((s, p) => s + (Number(p.amount) || 0), 0) }));
  } catch (e) { return []; }
}
/* זיכוי חלקי — כמה להקטין מכל חוב פתוח, ומה נשאר לשורת זיכוי. פונקציה טהורה.
   חוב לא יורד מתחת למה שכבר שולם עליו; חוב שירד ל-0 מבוטל, וחוב שירד
   עד מה ששולם עליו מסומן "שולם". */
function _icPartialCreditPlan(total, openCharges) {
  let left = Math.round((Number(total) || 0) * 100) / 100;
  const updates = [];
  for (const ch of (openCharges || [])) {
    if (!(left > 0.001)) break;
    const amt = Number(ch.amount) || 0, paid = Number(ch.paid) || 0;
    const room = Math.round((amt - paid) * 100) / 100;
    if (!(room > 0.001)) continue;
    const cut = Math.min(room, left);
    const newAmt = Math.round((amt - cut) * 100) / 100;
    const status = newAmt < 0.005 ? 'cancelled' : (paid > 0.001 && newAmt - paid < 0.005 ? 'paid' : null);
    updates.push({ id: ch.id, amount: newAmt, status, notes: ch.notes });
    left = Math.round((left - cut) * 100) / 100;
  }
  return { updates, leftover: left };
}

/* הפונקציה הראשית — נקראת מ-invCall אחרי הפקה מוצלחת */
async function applyInvoiceToLedger(body, doc) {
  try {
    if (!body || !body.customer_id) return;
    const kind = body.doc_kind;
    if (![...IC_ORDER_KINDS, ...IC_PAY_KINDS, ...IC_CREDIT_KINDS].includes(kind)) return;
    const cid = body.customer_id;
    const _iDate = body.doc_date || today(); // תאריך המסמך → תאריך החיוב בספר החוב
    const _pDate = body.pay_date || body.doc_date || today(); // תאריך התשלום בספר החוב
    const total = _icDocTotal(doc, body);
    if (!(total > 0)) {
      // מסמך חיוב בלי סכום — לא מדלגים בשקט: הקורא מציג "שגיאה בסנכרון ספר החוב",
      // והמסמך מסומן בכרטיס הלקוח "⚠ לא נרשם בחוב"
      if (IC_ORDER_KINDS.includes(kind)) throw new Error('לא נמצא סכום למסמך ' + ((doc && doc.doc_number) || '') + ' — החוב לא נרשם');
      return;
    }
    // חשבון עסקה / חשבונית מס נשמרים ב-EZcount ללא total (רק מסמכי תשלום) — משלימים כדי שהסכום יופיע בכרטיס
    try { if (doc && doc.id && (doc.total == null) && !IC_CREDIT_KINDS.includes(kind)) { await db.from('documents').update({ total: total }).eq('id', doc.id); } } catch (e) { }
    const ref = _icRef(doc, body);
    if (await _icAlreadyDone(cid, ref)) return; // כבר טופל

    const cust = (typeof cache !== 'undefined' && (cache.customers || []).find(x => x.id === cid)) || {};
    const docNum = (doc && doc.doc_number) || '';
    const heKind = (typeof DOC_KIND_HE !== 'undefined' && DOC_KIND_HE[kind]) || kind;
    const tag = ref ? (' #doc:' + ref) : '';
    const baseDesc = heKind + (docNum ? ' ' + docNum : '') + (body.comment ? ' — ' + body.comment : '');

    if (IC_CREDIT_KINDS.includes(kind) && body.partial_credit) {
      // זיכוי חלקי: המסמך המקורי נשאר בתוקף. אם יש לו חוב פתוח — מקטינים אותו
      // בסכום הזיכוי; מה שנשאר (או כשהמסמך כבר שולם) נרשם כשורת זיכוי שלילית.
      const plan = _icPartialCreditPlan(total, await _icOpenChargesFor(cid, body.partial_ref));
      for (const u of plan.updates) {
        const { error: _ue } = await db.from('charges').update({
          amount: u.amount, ...(u.status ? { status: u.status } : {}),
          notes: (u.notes || '') + ' · הוקטן בזיכוי חלקי' + (docNum ? ' ' + docNum : '') + tag,
        }).eq('id', u.id);
        if (_ue) throw _ue;
      }
      if (plan.leftover > 0.001) {
        const { error: _ie } = await db.from('charges').insert({
          customer_id: cid, amount: -plan.leftover,
          description: 'זיכוי חלקי' + (docNum ? ' ' + docNum : '') + (body.partial_ref ? ' (למסמך ' + body.partial_ref + ')' : ''),
          issued_date: _iDate, due_date: today(), status: 'paid',
          invoice_number: docNum || null, agent_id: cust.agent_id || null, notes: 'זיכוי חלקי מחשבונית' + tag,
        });
        if (_ie) throw _ie;
      }
      return { credited: total, partial: true };
    }

    if (IC_CREDIT_KINDS.includes(kind)) {
      // זיכוי / ביטול. אם החיוב המקורי עדיין פתוח — מבטלים אותו ישירות, כך
      // שהחוב יורד מכל מסכי הגבייה (שסופרים רק סטטוסים פתוחים ומתעלמים
      // משורת קיזוז שלילית).
      let _origCharges = [];
      if (body.credit_ref) {
        try {
          const _cand = (await db.from('charges').select('id,notes').eq('customer_id', cid)
            .in('status', ['pending', 'invoiced', 'partial', 'overdue'])
            .ilike('notes', '%#doc:' + body.credit_ref + '%')).data || [];
          _origCharges = _cand.filter(r => _icHasDocTag(r.notes, body.credit_ref));
          for (const r of _origCharges) {
            const { error: _ce } = await db.from('charges').update({
              status: 'cancelled',
              notes: (r.notes || '') + ' · בוטל בזיכוי' + (docNum ? ' ' + docNum : '') + tag,
            }).eq('id', r.id);
            if (_ce) throw _ce;
          }
        } catch (e) { console.error('credit-cancel-orig', e); }
      }
      // שורת קיזוז שלילית נרשמת רק כשלא בוטל חוב פתוח (המקור כבר שולם, או
      // שלא סונכרן לספר) — אחרת הכרטסת תספור את ההפחתה פעמיים.
      let _creditChargeId = null;
      // המסמך המקורי מעולם לא נרשם בספר החוב (אין חיוב ואין תשלום עם התג שלו) —
      // אין מה לזכות; שורת זיכוי שלילית רק הייתה יוצרת יתרת זכות כוזבת ללקוח
      let _origEverInLedger = true;
      if (body.credit_ref && !_origCharges.length) {
        try {
          const _anyC = ((await db.from('charges').select('id,notes').eq('customer_id', cid).ilike('notes', '%#doc:' + body.credit_ref + '%')).data || []).filter(r => _icHasDocTag(r.notes, body.credit_ref));
          const _anyP = ((await db.from('payments').select('id,notes').eq('customer_id', cid).ilike('notes', '%#doc:' + body.credit_ref + '%')).data || []).filter(r => _icHasDocTag(r.notes, body.credit_ref));
          _origEverInLedger = !!(_anyC.length || _anyP.length);
        } catch (e) { }
      }
      if (!_origCharges.length && _origEverInLedger) {
        const _cc = await db.from('charges').insert({
          customer_id: cid, amount: -total, description: 'זיכוי/ביטול' + (docNum ? ' ' + docNum : '') + (body.credit_ref ? ' (למסמך ' + body.credit_ref + ')' : ''),
          issued_date: _iDate, due_date: today(), status: 'paid',
          invoice_number: docNum || null, agent_id: cust.agent_id || null, notes: 'זיכוי מחשבונית' + tag,
        }).select('id').single();
        _creditChargeId = _cc.data ? _cc.data.id : null;
      }
      // אם המסמך המקורי יצר תשלומים (מס-קבלה / קבלה, או חיוב ששולם חלקית) —
      // מבטלים גם אותם, לפי תג המסמך או שיוך לחיובים שבוטלו כעת
      if (body.credit_ref) {
        try {
          const _byTag = (await db.from('payments').select('id,amount,notes').eq('customer_id', cid).ilike('notes', '%#doc:' + body.credit_ref + '%')).data || [];
          const _origPays = _byTag.filter(r => _icHasDocTag(r.notes, body.credit_ref));
          if (_origCharges.length) {
            const _seen = new Set(_origPays.map(p => p.id));
            const _byCh = (await db.from('payments').select('id,amount,notes').in('charge_id', _origCharges.map(r => r.id))).data || [];
            _byCh.forEach(p => { if (!_seen.has(p.id) && Number(p.amount) > 0) _origPays.push(p); });
          }
          const _paidSum = _origPays.reduce((s, p) => s + Number(p.amount || 0), 0);
          if (_paidSum > 0.001) {
            await db.from('payments').insert({
              charge_id: _creditChargeId, customer_id: cid, amount: -Math.round(_paidSum * 100) / 100,
              method: _icPayMethod(), paid_date: _pDate,
              notes: 'ביטול תשלום — זיכוי' + (docNum ? ' ' + docNum : '') + ' (למסמך ' + body.credit_ref + ')' + tag,
              created_by: (typeof profile !== 'undefined' ? profile.id : null),
            });
          }
        } catch (e) { console.error('credit-payment-reverse', e); }
      }
      return { credited: total };
    }

    if (IC_ORDER_KINDS.includes(kind)) {
      // חוב פתוח חדש — כישלון כאן חייב להיראות (אחרת החשבונית "הופקה" בלי חוב ובלי סימן)
      const { error: _oe } = await db.from('charges').insert({
        customer_id: cid, amount: total, description: baseDesc,
        issued_date: _iDate, due_date: _icDue(cust.payment_terms), status: 'invoiced',
        invoice_number: docNum || null, agent_id: cust.agent_id || null, notes: 'סונכרן מחשבונית' + tag,
      });
      if (_oe) throw _oe;
      // חיובי "מודעה: …" פתוחים של המודעות שבמסמך (נוצרו בפרסום, לפני ההפקה) —
      // החשבונית מחליפה אותם; בלי זה המודעה נספרת פעמיים בחוב. רק חיוב בלי תשלומים.
      const _adIds = (body.ad_ids || []).map(Number).filter(n => n > 0);
      // חשבונית על חבילה שלמה (contract_ref): החשבונית כוללת את כל הפרסומים —
      // גם חיובי המודעות שכבר פורסמו במסגרת החבילה נכנסים אליה (במקום להישאר חוב נפרד)
      if (body.contract_ref) {
        try {
          const _cAds = (await db.from('ads').select('id').eq('contract_id', Number(body.contract_ref))).data || [];
          _cAds.forEach(a => { if (!_adIds.includes(a.id)) _adIds.push(a.id); });
        } catch (e) { console.error('contract-ads', e); }
      }
      if (_adIds.length) {
        try {
          // גם 'overdue': חיוב מודעה שעבר מועדו (billing.js מסמן) — אחרת נשאר כפול (לרנר נחמה, 22.11.2026)
          const _adCh = (await db.from('charges').select('id,notes').eq('customer_id', cid).in('ad_id', _adIds).in('status', ['pending', 'overdue'])).data || [];
          for (const r of _adCh) {
            const _p = (await db.from('payments').select('id').eq('charge_id', r.id).limit(1)).data || [];
            if (_p.length) continue;
            const { error: _ace } = await db.from('charges').update({
              status: 'cancelled', notes: ((r.notes || '') + ' · הוחלף ב' + heKind + (docNum ? ' ' + docNum : '')).trim(),
            }).eq('id', r.id);
            if (_ace) throw _ace;
          }
        } catch (e) { console.error('ad-charge-replace', e); }
      }
      return { created: 'charge', amount: total };
    }

    // מסמך תשלום — סוגר חובות פתוחים
    const openRows = (await db.from('charges').select('id,amount').eq('customer_id', cid)
      .in('status', ['pending', 'invoiced', 'partial', 'overdue']).order('issued_date', { ascending: true })).data || [];
    const withBal = [];
    for (const ch of openRows) {
      const pays = (await db.from('payments').select('amount').eq('charge_id', ch.id)).data || [];
      const bal = Number(ch.amount) - pays.reduce((s, p) => s + Number(p.amount), 0);
      if (bal > 0.001) withBal.push({ id: ch.id, balance: bal });
    }
    // שיוך מכוון (target_charge_ids, מסוכן המקומון): החיובים שסומנו נסגרים
    // ראשונים; יתרה שנותרה נפרסת כרגיל מהישן לחדש. המיון יציב — הסדר
    // הפנימי (לפי issued_date) נשמר בתוך כל קבוצה.
    const targetIds = Array.isArray(body.target_charge_ids) ? body.target_charge_ids.map(Number).filter(n => n > 0) : [];
    if (targetIds.length) withBal.sort((a, b) => (targetIds.includes(a.id) ? 0 : 1) - (targetIds.includes(b.id) ? 0 : 1));
    const plan = _icPlanSettlement(withBal, total);
    for (const a of plan.allocs) {
      const { error: _pe } = await db.from('payments').insert({ charge_id: a.id, customer_id: cid, amount: a.applied, method: _icPayMethod(), paid_date: _pDate, notes: 'תשלום מחשבונית' + tag, created_by: (typeof profile !== 'undefined' ? profile.id : null) });
      if (_pe) throw _pe;
      const { error: _ue } = await db.from('charges').update({ status: a.newStatus }).eq('id', a.id);
      if (_ue) throw _ue;
    }
    if (plan.leftover > 0.001) {
      // אין חוב פתוח מתאים — מכירה ישירה ששולמה (נטו 0)
      const ins = await db.from('charges').insert({
        customer_id: cid, amount: plan.leftover, description: baseDesc,
        issued_date: _iDate, due_date: today(), status: 'paid',
        invoice_number: docNum || null, agent_id: cust.agent_id || null, notes: 'מכירה ישירה מחשבונית' + tag,
      }).select('id').single();
      if (ins.data) await db.from('payments').insert({ charge_id: ins.data.id, customer_id: cid, amount: plan.leftover, method: _icPayMethod(), paid_date: _pDate, notes: 'תשלום מחשבונית' + tag, created_by: (typeof profile !== 'undefined' ? profile.id : null) });
    }
    return { settled: total, leftover: plan.leftover };
  } catch (e) { console.error('invoice-charge', e); throw e; } // הקוראים מציגים "שגיאה בסנכרון ספר החוב"
}
