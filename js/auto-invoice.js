/* ============================================================
auto-invoice.js — הפקת חשבוניות אוטומטית ללקוח
------------------------------------------------------------
- ברירת המחדל (settings.auto_invoice_default, '1' או לא מוגדר = פעיל):
  כל לקוח מקבל הפקה אוטומטית, ובכרטיס הלקוח (מנהל בלבד) אפשר לכבות לו —
  settings.auto_invoice_off_customers. כשברירת המחדל כבויה ('0') — חוזרים
  למצב הישן: רק לקוחות שהודלקו ידנית (settings.auto_invoice_customers).
- לקוח בלי מייל: המסמך מופק בכל זאת, ונשאר פריט פתוח "המייל לא יצא".
- הטריגר: "סיום ושמירה" באשף "אמת מול מודפס" של גיליון. לפני שמופק משהו
  נפתח חלון בחירה: כל לקוח שיש לו מה לחייב, מסומן מראש לפי ההגדרה שלו
  (ברירת מחדל / כיבוי ללקוח). המנהל מסמן מי יקבל חשבונית ולוחץ "הפק".
  "לא להפיק עכשיו" או סגירת החלון — לא מופק כלום.
  · לקוח רגיל — חשבונית על המודעות של הגיליון שעוד לא חויבו, מיד.
  · לקוח בחיוב חודשי — חשבונית חודשית אחת, רק כשהגיליון שאומת הוא
    האחרון של החודש (לפי תאריך ההורדה לדפוס).
- סוג המסמך לפי הכרטיס (חשבון עסקה / חשבונית מס), תאריך המסמך = תאריך
  ההורדה לדפוס (בחודשי: סוף החודש, כמו בחיוב החודשי הידני), כולל קישור
  לתשלום באשראי על סכום החשבונית.
- מניעת כפילות: אותו transaction_id של "חיוב הגיליון"/"חיוב חודשי" הידני,
  ורק מודעות שעוד לא סומנו "חשבונית הופקה"/"שולם". אימות חוזר של אותו
  גיליון לא מפיק שוב.
- בסוף: סיכום למנהל בחלון הסיום של האימות + תיעוד בכרטיס כל לקוח.
- חשבונית מס קבלה אחרי תשלום (aiReceiptAfterPayment): כש"רישום תשלום"
  בגבייה (או "סומן שולם" בסבב השבועי) סוגר במלואו חיוב שנוצר מחשבון עסקה —
  מופקת מס-קבלה מקושרת לחשבון העסקה (parent), על סכום התשלומים ובאמצעי
  התשלום שנרשם. התשלום כבר רשום בספר החוב, אז ההפקה לא רושמת אותו שוב.
  צ׳ק / כמה אמצעי תשלום / עסקה בלי מזהה קישור — לא מופק, נשאר פריט פתוח.
- מה שלא הסתדר (דולג / נכשל / המייל לא יצא) נשמר כפריט פתוח עד שמטופל
  (settings.auto_invoice_pending) — מוצג בכרטיס הלקוח, ובמופע עם שרת תזמון
  נשלח עליו מייל יומי למנהל.
============================================================ */

'use strict';

const AI_KEY = 'auto_invoice_customers';          // מצב ישן: רשימת לקוחות שהודלקו
const AI_OFF_KEY = 'auto_invoice_off_customers';  // ברירת מחדל פעילה: לקוחות שכובו
const AI_DEFAULT_KEY = 'auto_invoice_default';
function _aiIdList(key) { try { const a = JSON.parse((cache.settings || {})[key] || '[]'); return Array.isArray(a) ? a.map(Number) : []; } catch (e) { return []; } }
function aiDefaultOn() { return String((cache.settings || {})[AI_DEFAULT_KEY] ?? '1') !== '0'; }
function aiAutoList() { return _aiIdList(AI_KEY); }
function aiOffList() { return _aiIdList(AI_OFF_KEY); }
function aiAnyAuto() { return aiDefaultOn() || aiAutoList().length > 0; }
function isAutoInvoiceCustomer(id) { id = Number(id); return aiDefaultOn() ? !aiOffList().includes(id) : aiAutoList().includes(id); }
function _aiEmailOk(em) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(em || '').trim()); }
function _aiNet(a) { return Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0)); }
// מודעה ששויכה לחוזה (ads.contract_id) — החיוב שלה עובר דרך החוזה, לא בחשבונית לגיליון
function _aiOpen(a) { return _aiNet(a) > 0 && !['invoiced', 'paid'].includes(a.deal_stage) && !a.contract_id; }

async function toggleAutoInvoice(id) {
  id = Number(id);
  if (typeof profile === 'undefined' || profile.role !== 'admin') { toast('רק מנהל יכול לשנות הגדרה זו', true); return; }
  const wasOn = isAutoInvoiceCustomer(id);
  // ברירת מחדל פעילה → מנהלים את רשימת הכיבויים; אחרת את רשימת ההדלקות (מצב ישן)
  const key = aiDefaultOn() ? AI_OFF_KEY : AI_KEY;
  const arr = _aiIdList(key); const i = arr.indexOf(id);
  if (i < 0) arr.push(id); else arr.splice(i, 1);
  const v = JSON.stringify(arr);
  try {
    await run(db.from('settings').upsert({ key, value: v }, { onConflict: 'key' }));
    if (cache.settings) cache.settings[key] = v;
    const nowOn = isAutoInvoiceCustomer(id);
    toast(nowOn ? '⚡ הפקת חשבוניות אוטומטית הופעלה' : 'הפקת חשבוניות אוטומטית כובתה ללקוח');
    if (nowOn !== wasOn) { try { await addInteraction('customer', id, nowOn ? '⚡ הופעלה הפקת חשבוניות אוטומטית' : 'כובתה הפקת חשבוניות אוטומטית'); } catch (e) { } }
  } catch (e) { toast('שמירה נכשלה: ' + (e && e.message || e), true); }
  if (typeof openCustomerCard === 'function') openCustomerCard(id);
}

/* שליחת המסמך במייל ללקוח — רק כשהשליחה האוטומטית של EZcount כבויה
   (כשהיא דולקת EZcount כבר שלח את המסמך בעצמו) */
async function _aiEmailDoc(cust, doc, kind, payUrl) {
  if (String((cache.settings || {}).ezcount_autosend || '') === '1') return { ok: true, via: 'ezcount' };
  const label = ((typeof DOC_KIND_HE !== 'undefined' && DOC_KIND_HE[kind]) || 'מסמך') + (doc.doc_number ? ' ' + doc.doc_number : '');
  try {
    const { data, error } = await db.functions.invoke('send-email', { body: {
      to: String(cust.email).trim(), customer_id: cust.id, attach_document_id: doc.id,
      subject: label + ' — @@PAPER_NAME@@',
      body: 'שלום ' + (cust.name || '') + ',\nמצורף ' + label + '.\n' + (payUrl ? 'לתשלום מאובטח באשראי: ' + payUrl + '\n' : '') + 'תודה רבה, @@PAPER_NAME@@ · @@PAPER_PHONE@@',
    } });
    if (error || !data || !data.ok) {
      let m = '';
      try { if (error && error.context && typeof error.context.json === 'function') { const j = await error.context.json(); m = j.detail || j.error || ''; } } catch (e) { }
      return { ok: false, err: m || (data && (data.detail || data.error)) || 'שליחת המייל נכשלה' };
    }
    return { ok: true, via: 'mail' };
  } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
}

async function _aiCustomers(ids) {
  const out = {};
  (cache.customers || []).forEach(c => { if (ids.includes(c.id)) out[c.id] = c; });
  try {
    const { data } = await db.from('customers').select('id,name,email,order_doc_type').in('id', ids);
    (data || []).forEach(c => { out[c.id] = Object.assign({}, out[c.id] || {}, c); });
  } catch (e) { }
  return out;
}

/* מודעות שכבר יש להן חיוב "מודעה" ששולם (כולו או חלקו) לפני שהופקה חשבונית —
   לא מחייבים אותן שוב בחשבונית אוטומטית (היו נרשמות כחוב כפול); נשארות לטיפול ידני */
async function _aiPaidAdIds(adIds) {
  const out = new Set();
  if (!adIds.length) return out;
  try {
    const { data } = await db.from('charges').select('ad_id,status').in('ad_id', adIds).in('status', ['paid', 'partial']);
    (data || []).forEach(r => { if (r.ad_id) out.add(Number(r.ad_id)); });
  } catch (e) { }
  return out;
}

/* לקוחות שהחיוב שלהם עובר דרך חוזה פעיל / הוראת קבע / חיוב אשראי חודשי —
   לא מפיקים להם חשבון עסקה אוטומטי על גיליון בודד (גם אם המודעה לא שויכה
   לחוזה). חבילה שכל הפרסומים שלה נוצלו לא עוצרת. מחזיר { cid: סיבה }. */
async function _aiContractHold(ids) {
  const out = {};
  if (!ids.length) return out;
  let cts = [];
  try { cts = (await db.from('contracts').select('*').in('customer_id', ids).eq('active', true)).data || []; } catch (e) { }
  if (cts.length) {
    const used = {};
    try {
      const rows = (await db.from('ads').select('contract_id,status').in('contract_id', cts.map(c => c.id)).not('status', 'in', '("cancelled","rejected")')).data || [];
      rows.forEach(r => { used[r.contract_id] = (used[r.contract_id] || 0) + 1; });
    } catch (e) { }
    for (const ct of cts) {
      const total = Number(ct.total_inserts) || 0;
      const u = (used[ct.id] || 0) + (Number(ct.used_offset) || 0);
      if (!ct.is_standing_order && total > 0 && u >= total) continue;
      const cid = Number(ct.customer_id);
      if (!out[cid]) out[cid] = ct.is_standing_order ? 'ללקוח הוראת קבע פעילה' : 'ללקוח חוזה פעיל' + (total ? ' (' + u + ' מתוך ' + total + ')' : '');
    }
  }
  try {
    const rc = (await db.from('recurring_card_charges').select('customer_id').in('customer_id', ids).eq('active', true)).data || [];
    rc.forEach(r => { const cid = Number(r.customer_id); if (!out[cid]) out[cid] = 'ללקוח חיוב אשראי חודשי פעיל'; });
  } catch (e) { }
  return out;
}
function _aiHoldRow(cid, name, why, what) {
  return { cid, name, st: 'hold', what, why: why + ' — החיוב דרך החוזה, לא הופק חשבון לגיליון. מודעה מחוץ לחוזה — להפיק ידנית' };
}

/* ---------- לקוחות לפי גיליון ---------- */
async function _aiRunIssue(issue, custs, res, opt) {
  opt = opt || {};
  const ids = Object.keys(custs).map(Number).filter(cid => !(typeof isMonthlyCustomer === 'function' && isMonthlyCustomer(cid)));
  if (!ids.length) return;
  const ads = await run(db.from('ads').select('*').eq('issue_id', issue.id).in('customer_id', ids).not('status', 'in', '("cancelled","rejected")'));
  const byCust = {};
  (ads || []).forEach(a => { (byCust[a.customer_id] = byCust[a.customer_id] || []).push(a); });
  const done = new Set();
  try {
    const docs = await run(db.from('documents').select('customer_id,status,transaction_id').ilike('transaction_id', 'emu-iss' + issue.id + '-cust%'));
    (docs || []).forEach(d => { if (!['failed', 'cancelled'].includes(d.status)) done.add(Number(d.customer_id)); });
  } catch (e) { }
  const docDate = (issue.print_date || issue.publish_date || today()).slice(0, 10);
  const paidAds = await _aiPaidAdIds((ads || []).filter(_aiOpen).map(a => a.id));
  const hold = await _aiContractHold(Object.keys(byCust).map(Number));
  for (const cid of Object.keys(byCust).map(Number)) {
    const cust = custs[cid] || { id: cid };
    const name = cust.name || nameOf('customers', cid);
    const open0 = byCust[cid].filter(_aiOpen);
    if (hold[cid]) { if (open0.length) res.push(_aiHoldRow(cid, name, hold[cid], 'גיליון ' + issue.issue_number)); continue; }
    const open = open0.filter(a => !paidAds.has(a.id));
    const meta = { k: 'iss' + issue.id + '-c' + cid, what: 'גיליון ' + issue.issue_number, ad_ids: open0.map(a => a.id) };
    if (!open.length) {
      if (open0.length) res.push({ ...meta, cid, name, st: 'skip', why: 'המודעות כבר שולמו לפני שהופקה חשבונית — להפיק ידנית' });
      continue; // אין מה לחייב (חינם / כבר חויב / חוזה ששולם מראש)
    }
    if (done.has(cid)) { res.push({ ...meta, cid, name, st: 'skip', why: 'כבר הופקה חשבונית לגיליון — מודעות פתוחות נשארו לטיפול ידני' }); continue; }
    if (opt.pick && !opt.pick.has(meta.k)) continue;
    const items = _ibItems(open, issue);
    if (!items.length) continue;
    const docKind = _ibDocKind(cid);
    const total = items.reduce((s, it) => s + it.amount * it.price, 0);
    if (opt.dry) { res.push({ ...meta, cid, name, total, docKind, email: cust.email || '', st: 'plan' }); continue; }
    const data = await invCall({
      customer_id: cid, doc_kind: docKind, items, vat_included: false, doc_date: docDate,
      transaction_id: 'emu-iss' + issue.id + '-cust' + cid + '-' + docKind,
      comment: 'גיליון ' + issue.issue_number, ad_ids: open.map(a => a.id), pay_link: 'amount',
    }, { stay: true, noAskEmail: true });
    await _aiAfterDoc(cust, name, data, docKind, total, 'גיליון ' + issue.issue_number, res, null, meta);
  }
}

async function _aiAfterDoc(cust, name, data, docKind, total, what, res, mail, meta) {
  meta = meta || {};
  if (!(data && data.ok && data.document)) {
    res.push({ ...meta, cid: cust.id, name, total, st: 'fail', why: (data && (data.error || data.status)) || 'ההפקה נכשלה' });
    return false;
  }
  const doc = data.document;
  const sent = mail || (_aiEmailOk(cust.email) ? await _aiEmailDoc(cust, doc, docKind, data.pay_url || null) : { ok: false, err: 'אין מייל בכרטיס' });
  res.push({ ...meta, doc_id: doc.id, cid: cust.id, name, st: sent.ok ? 'ok' : 'nomail', num: doc.doc_number || '', total, why: sent.ok ? '' : sent.err });
  try { await addInteraction('customer', cust.id, '⚡ חשבונית אוטומטית (' + what + ') ' + (doc.doc_number || '') + ' — ' + money(total) + (sent.ok ? ' · נשלחה ל-' + cust.email : ' · ⚠ המייל לא נשלח: ' + sent.err)); } catch (e) { }
  return true;
}

/* ---------- לקוחות בחיוב חודשי — רק אחרי אימות הגיליון האחרון של החודש ---------- */
async function _aiMonthEnd(issue) {
  const eff = x => ((x.print_date || x.publish_date) || '').slice(0, 10);
  const d = eff(issue); if (!d) return null;
  const ym = d.slice(0, 7);
  const all = await run(db.from('issues').select('id,issue_number,publish_date,print_date'));
  const monthIss = (all || []).filter(x => eff(x).slice(0, 7) === ym);
  if (!monthIss.every(x => eff(x) <= d)) return null;
  // גיליון השבוע הבא כבר בחודש הבא? (אחרת ייתכן שעוד לא נפתח גיליון מאוחר יותר באותו חודש)
  const nx = new Date(d + 'T12:00:00'); nx.setDate(nx.getDate() + 7);
  if (nx.toISOString().slice(0, 7) === ym) return null;
  const issMap = {}; monthIss.forEach(i => issMap[i.id] = i);
  return { ym, issMap };
}

async function _aiRunMonthly(issue, custs, res, opt) {
  opt = opt || {};
  if (typeof mbList !== 'function') return null;
  const ids = Object.keys(custs).map(Number).filter(cid => isMonthlyCustomer(cid));
  if (!ids.length) return null;
  const me = await _aiMonthEnd(issue);
  if (!me) return null;
  const { ym, issMap } = me;
  const ads = await run(db.from('ads').select('*').in('issue_id', Object.keys(issMap).map(Number)).in('customer_id', ids).not('status', 'in', '("cancelled","rejected")'));
  const doneSet = await _mbDoneSet(ym);
  const paidAds = await _aiPaidAdIds((ads || []).filter(_aiOpen).map(a => a.id));
  const hold = await _aiContractHold(ids);
  const docDate = _mbDocDate(ym);
  for (const cid of ids) {
    const cust = custs[cid] || { id: cid };
    const name = cust.name || nameOf('customers', cid);
    const cAds = (ads || []).filter(a => a.customer_id === cid);
    if (!cAds.length) continue;
    if (hold[cid]) { if (cAds.some(_aiOpen)) res.push(_aiHoldRow(cid, name, hold[cid], 'חודשי ' + ym)); continue; }
    const isCenter = typeof ecIsCenter === 'function' && ecIsCenter(cid);
    const groups = isCenter ? ecCatKeys(cid) : ['regular'];
    for (const gk of groups) {
      const catHe = isCenter ? ecCatLabel(cid, gk) : '';
      const sfx = isCenter ? _ecSfx(cid, gk, true) : '';
      const gName = name + (isCenter ? ' · ' + catHe : '');
      const open = cAds.filter(a => (!isCenter || ecCatOfAd(a) === gk) && _aiOpen(a) && !paidAds.has(a.id));
      if (!open.length) continue;
      const meta = { k: 'm' + ym + '-c' + cid + (isCenter ? '-' + gk : ''), what: 'חודשי ' + ym, ad_ids: open.map(a => a.id) };
      if (_mbIsDone(doneSet, ym, cid, isCenter ? gk : '')) { res.push({ ...meta, cid, name: gName, st: 'skip', why: 'כבר הופקה חשבונית חודשית — מודעות שנוספו אחריה לטיפול ידני (השלמה)' }); continue; }
      if (opt.pick && !opt.pick.has(meta.k)) continue;
      const toEmail = isCenter ? ecEmailOf(cid, gk) : '';
      const hasMail = _aiEmailOk(toEmail || cust.email);
      const lines = isPagesOnlyCustomer(cid) ? ipoMonthlyLines(open, issMap) : open.map(a => _mbLine(a, issMap)).filter(it => it.price > 0);
      if (!lines.length) continue;
      const items = isPagesOnlyCustomer(cid) ? lines : [{ details: 'חיוב חודשי — ' + ym + (sfx ? ' — ' + sfx : ''), amount: 1, price: 0 }, ...lines];
      const docKind = _ibDocKind(cid);
      const total = lines.reduce((s, it) => s + it.amount * it.price, 0);
      if (opt.dry) { res.push({ ...meta, cid, name: gName, total, docKind, email: toEmail || cust.email || '', st: 'plan' }); continue; }
      const data = await invCall({
        customer_id: cid, doc_kind: docKind, items, vat_included: false, doc_date: docDate,
        transaction_id: _mbTxn(ym, cid, docKind, isCenter ? gk : ''),
        comment: 'חיוב חודשי ' + ym + (sfx ? ' (' + sfx + ')' : ''), ad_ids: open.map(a => a.id), pay_link: 'amount',
      }, { stay: true, noAskEmail: true });
      // מייל אחד ללקוח: גזירי החודש + החשבונית מצורפת (כמו בחיוב החודשי הידני)
      let mail = null;
      if (data && data.ok && data.document && hasMail && typeof adProofSendMonth === 'function') {
        try {
          const doc = data.document;
          const o = { note: 'חשבונית' + (doc.doc_number ? " מס' " + doc.doc_number : '') + (data.pay_url ? ' · לתשלום מאובטח באשראי: ' + data.pay_url : '') };
          // EZcount כבר שולח את המסמך כשהשליחה האוטומטית שלו דולקת — אז לא מצרפים אותו שוב
          if (String((cache.settings || {}).ezcount_autosend || '') !== '1') o.invoice = { doc_number: doc.doc_number, doc_uuid: doc.doc_uuid };
          if (isCenter) Object.assign(o, { to_email: toEmail || cust.email, ad_ids: open.map(a => a.id), category_he: catHe });
          const r = await adProofSendMonth(cid, [...new Set(cAds.map(a => a.issue_id))], ym, o);
          mail = (r && r.emailed) ? { ok: true } : { ok: false, err: (r && r.emailError) || 'המייל לא אושר' };
        } catch (e) { mail = { ok: false, err: String(e && e.message || e) }; }
      }
      await _aiAfterDoc(Object.assign({}, cust, { email: toEmail || cust.email }), gName, data, docKind, total, 'חודשי ' + ym, res, mail, meta);
    }
  }
  return ym;
}

/* ---------- פריטים פתוחים (דולג / נכשל / המייל לא יצא) ----------
   נשמרים ב-settings.auto_invoice_pending עד שמטופלים. במופע עם שרת תזמון
   (עמנואל) — מייל יומי למנהל עם הרשימה; פריט שכל המודעות שלו כבר חויבו /
   בוטלו נסגר לבד. "המייל לא יצא" נסגר ידנית בכרטיס הלקוח (✓ טופל). */
const AI_PENDING_KEY = 'auto_invoice_pending';
async function aiPendingLoad() {
  try {
    const { data } = await db.from('settings').select('value').eq('key', AI_PENDING_KEY).maybeSingle();
    const v = data ? data.value : (cache.settings || {})[AI_PENDING_KEY];
    const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}
async function aiPendingStore(arr) {
  const v = JSON.stringify(arr);
  await run(db.from('settings').upsert({ key: AI_PENDING_KEY, value: v }, { onConflict: 'key' }));
  if (cache.settings) cache.settings[AI_PENDING_KEY] = v;
}
async function _aiSavePending(res) {
  const withKey = res.filter(r => r.k);
  if (!withKey.length) return;
  const cur = await aiPendingLoad();
  const byK = {}; cur.forEach(p => { if (p && p.k) byK[p.k] = p; });
  withKey.forEach(r => {
    if (r.st === 'ok') { delete byK[r.k]; return; }
    const prev = byK[r.k];
    byK[r.k] = { k: r.k, cid: r.cid, name: r.name, what: r.what, st: r.st, why: r.why || '', ad_ids: r.ad_ids || [], doc_id: r.doc_id || null, num: r.num || '', total: r.total || 0, since: (prev && prev.since) || today() };
  });
  await aiPendingStore(Object.values(byK));
}
function aiPendingFor(cid) {
  try { return JSON.parse((cache.settings || {})[AI_PENDING_KEY] || '[]').filter(p => p && Number(p.cid) === Number(cid)); } catch (e) { return []; }
}
async function aiPendingDone(k, cid) {
  if (typeof profile === 'undefined' || profile.role !== 'admin') return;
  const arr = (await aiPendingLoad()).filter(p => p.k !== k);
  try { await aiPendingStore(arr); toast('✓ סומן כטופל — לא תקבל עליו תזכורת'); } catch (e) { toast('שמירה נכשלה', true); }
  if (cid && typeof openCustomerCard === 'function') openCustomerCard(cid);
}

/* ---------- חשבונית מס קבלה אחרי רישום תשלום ----------
   נקראת אחרי "רישום תשלום" בגבייה (billing.js) ואחרי "סומן שולם" בסבב
   השבועי (weekly-review.js), עם החיובים שהתשלום נגע בהם. מפיקה רק כשהחיוב
   נסגר במלואו ונוצר מחשבון עסקה שעוד לא נסגר. מחזירה את רשימת התוצאות. */
function _aiDocUuid(d) { return (d && ((d.raw && (d.raw.doc_uuid || (d.raw.data && d.raw.data.doc_uuid))) || d.doc_uuid)) || null; }
function _aiChargeRef(ch) {
  const m = String((ch && ch.notes) || '').match(/#doc:([0-9A-Za-z\-]+)/);
  return String((m && m[1]) || (ch && ch.invoice_number) || '').trim();
}
const AI_PAY_METHODS = ['cash', 'transfer', 'credit', 'bit', 'paybox'];
async function aiReceiptAfterPayment(chargeIds) {
  const res = [];
  if (typeof profile === 'undefined' || profile.role !== 'admin') return res;
  if (typeof invoicesOn === 'function' && !invoicesOn()) return res;
  if (!aiAnyAuto() || typeof invCall !== 'function') return res;
  for (const chId of [...new Set((chargeIds || []).map(Number).filter(Boolean))]) {
    try {
      const { data: ch } = await db.from('charges').select('*').eq('id', chId).maybeSingle();
      if (!ch || ch.status !== 'paid') continue;          // תשלום חלקי — מחכים לסגירה מלאה
      const cid = Number(ch.customer_id);
      if (!isAutoInvoiceCustomer(cid)) continue;
      const ref = _aiChargeRef(ch);
      if (!ref) continue;                                   // חיוב שלא נוצר ממסמך — אין לאיזה עסקה לקשר
      const { data: docs } = await db.from('documents').select('*').eq('customer_id', cid).eq('doc_kind', 'proforma');
      const src = (docs || []).find(d => String(d.doc_number || '').trim() === ref && !['cancelled', 'failed'].includes(d.status));
      if (!src || src.settled_at) continue;                // לא חשבון עסקה / כבר נסגר במס-קבלה
      const cust = (await _aiCustomers([cid]))[cid] || { id: cid };
      const name = cust.name || nameOf('customers', cid);
      const meta = { k: 'pay-' + ref + '-c' + cid, what: 'מס-קבלה לעסקה ' + ref, ad_ids: [] };
      const uuid = _aiDocUuid(src);
      if (!uuid) { res.push({ ...meta, cid, name, st: 'skip', why: 'חשבון העסקה לא ניתן לקישור — להפיק מס-קבלה ידנית מכרטיס הלקוח' }); continue; }
      const { data: pays } = await db.from('payments').select('*').eq('charge_id', chId);
      const good = (pays || []).filter(p => Number(p.amount) > 0 && !p.bounced);
      const methods = [...new Set(good.map(p => p.method || 'transfer'))];
      const sum = Math.round(good.reduce((s2, p) => s2 + Number(p.amount), 0) * 100) / 100;
      if (!(sum > 0)) continue;
      if (methods.length !== 1) { res.push({ ...meta, cid, name, total: sum, st: 'skip', why: 'שולם בכמה אמצעי תשלום — להפיק מס-קבלה ידנית' }); continue; }
      if (methods[0] === 'check') { res.push({ ...meta, cid, name, total: sum, st: 'skip', why: 'שולם בצ׳ק — להפיק מס-קבלה ידנית עם פרטי הצ׳ק' }); continue; }
      if (!AI_PAY_METHODS.includes(methods[0])) { res.push({ ...meta, cid, name, total: sum, st: 'skip', why: 'אמצעי תשלום לא מוכר — להפיק מס-קבלה ידנית' }); continue; }
      const payDate = good.map(p => String(p.paid_date || '').slice(0, 10)).filter(Boolean).sort().pop() || today();
      const body = {
        customer_id: cid, doc_kind: 'invoice_receipt',
        items: [{ details: 'תשלום עבור חשבון עסקה ' + ref, amount: 1, price: sum }],
        vat_included: true, doc_date: today(), pay_date: payDate,
        payment: { method: methods[0], sum, date: (typeof _ezDate === 'function' ? _ezDate(payDate) : payDate) },
        parent: uuid, transaction_id: 'emu-pay-' + ref + '-cust' + cid,
      };
      // התשלום כבר רשום בספר החוב — ההפקה לא רושמת אותו שוב (noLedger)
      const data = await invCall(body, { stay: true, noLedger: true, noAskEmail: true });
      const ok = await _aiAfterDoc(cust, name, data, 'invoice_receipt', sum, 'עסקה ' + ref, res, null, meta);
      if (ok && data.document) {
        const num = data.document.doc_number ? String(data.document.doc_number) : '';
        try { await db.from('documents').update({ settled_at: new Date().toISOString(), settled_by_doc: num || null }).eq('id', src.id); } catch (e) { }
        // תג המסמך על התשלומים — כדי שסנכרון/התאמת חשבוניות לא ירשמו את התשלום פעם שנייה
        if (num) for (const p of good) { try { await db.from('payments').update({ notes: ((p.notes || '') + ' #doc:' + num).trim() }).eq('id', p.id); } catch (e) { } }
      }
    } catch (e) { console.error('auto-receipt', e); res.push({ k: 'pay-ch' + chId, cid: 0, name: '—', what: 'מס-קבלה', st: 'fail', why: String(e && e.message || e) }); }
  }
  try { await _aiSavePending(res.filter(r => r.cid)); } catch (e) { console.error('auto-receipt pending', e); }
  const made = res.filter(r => r.st === 'ok' || r.st === 'nomail');
  if (made.length) toast('⚡ הופקה חשבונית מס קבלה ' + made.map(r => r.num).filter(Boolean).join(', '));
  const bad = res.filter(r => r.st === 'skip' || r.st === 'fail');
  if (bad.length) toast('⚠ מס-קבלה לא הופקה אוטומטית: ' + bad.map(r => r.why).join(' · '), true);
  return res;
}

/* כרטיס בהגדרות (admin.js) — ברירת המחדל לכל הלקוחות */
function autoInvoiceSettingsCard() {
  if (typeof invoicesOn === 'function' && !invoicesOn()) return '';
  const on = aiDefaultOn();
  const off = aiOffList().length;
  return `<div class="card card-pad">
<b>הפקת חשבוניות אוטומטית</b>
<p class="muted" style="font-size:.82rem">חשבון עסקה (או חשבונית מס, לפי כרטיס הלקוח) מופק אוטומטית כשמסיימים "אמת מול מודפס" של גיליון; חשבונית מס קבלה מופקת אוטומטית כש"רישום תשלום" סוגר חוב של חשבון עסקה. מודעות שכבר הופקה עליהן חשבונית ידנית לא מחויבות שוב. לקוח עם חוזה פעיל, הוראת קבע או חיוב אשראי חודשי לא מקבל חשבון לגיליון בודד — החיוב שלו דרך החוזה. כיבוי ללקוח מסוים — בכרטיס הלקוח.</p>
<label style="display:flex;gap:8px;align-items:center;margin-top:8px;cursor:pointer">
<input type="checkbox" id="setAiDefault" ${on ? 'checked' : ''} onchange="autoInvoiceDefaultSave(this.checked)" style="width:18px;height:18px">
פעיל לכל לקוח כברירת מחדל${on && off ? ' <span class="muted">(' + off + ' לקוחות כובו בכרטיס)</span>' : ''}
</label>
</div>`;
}
async function autoInvoiceDefaultSave(on) {
  if (typeof profile === 'undefined' || profile.role !== 'admin') { toast('רק מנהל יכול לשנות הגדרה זו', true); return; }
  await run(db.from('settings').upsert({ key: AI_DEFAULT_KEY, value: on ? '1' : '0' }, { onConflict: 'key' }));
  if (cache.settings) cache.settings[AI_DEFAULT_KEY] = on ? '1' : '0';
  toast(on ? 'הפקה אוטומטית פעילה לכל לקוח' : 'הפקה אוטומטית רק ללקוחות שהודלקו בכרטיס');
}

/* הלקוחות שבודקים לגיליון שאומת: במצב ברירת מחדל — כל מי שיש לו מודעות
   בגיליון (ובסוף חודש גם בגיליונות החודש, לחיוב החודשי), חוץ ממי שכובה;
   במצב הישן — רשימת ההדלקות */
/* all=true — כל לקוח עם מודעות בגיליון (לחלון הבחירה), גם מי שלא מוגדר אוטומטי */
async function _aiCandidateIds(issue, all) {
  if (!all && !aiDefaultOn()) return aiAutoList();
  const issIds = [issue.id];
  try { const me = await _aiMonthEnd(issue); if (me) Object.keys(me.issMap).forEach(k => issIds.push(Number(k))); } catch (e) { }
  const rows = await run(db.from('ads').select('customer_id').in('issue_id', [...new Set(issIds)]).not('status', 'in', '("cancelled","rejected")'));
  return [...new Set((rows || []).map(r => Number(r.customer_id)).filter(Boolean))].filter(all ? () => true : isAutoInvoiceCustomer);
}

async function _aiGate(issue) {
  if (typeof profile === 'undefined' || profile.role !== 'admin') return false;
  if (typeof invoicesOn === 'function' && !invoicesOn()) return false;
  return !!(issue && aiAnyAuto());
}

/* איסוף/הרצה. opt.dry — רק תוכנית (st:'plan'), בלי הפקה. opt.pick — Set של מפתחות
   (meta.k) שנבחרו בחלון: מופקים רק הם, מכל לקוח עם מודעות (גם מי שלא אוטומטי). */
async function _aiCollect(issue, opt) {
  const res = [];
  let ym = null;
  try {
    const ids = await _aiCandidateIds(issue, !!(opt.dry || opt.pick));
    if (!ids.length) return { res, ym, none: true };
    if (!opt.dry) toast('⚡ מפיק חשבוניות אוטומטיות...');
    const custs = await _aiCustomers(ids);
    await _aiRunIssue(issue, custs, res, opt);
    ym = await _aiRunMonthly(issue, custs, res, opt);
  } catch (e) { res.push({ cid: 0, name: '—', st: 'fail', why: String(e && e.message || e) }); }
  return { res, ym };
}

/* תוכנית לחלון הבחירה — מה היה מופק לכל לקוח, בלי להפיק */
async function autoInvoicePlan(issue) {
  if (!(await _aiGate(issue))) return null;
  return _aiCollect(issue, { dry: true });
}

/* הרצה לגיליון שאומת — מחזיר HTML של סיכום (או '' אם אין לקוחות אוטומטיים).
   opt.pick — רק הלקוחות שנבחרו בחלון. בלי opt — כל הלקוחות האוטומטיים. */
async function autoInvoiceAfterVerify(issue, opt) {
  opt = opt || {};
  if (!(await _aiGate(issue))) return '';
  const { res, ym, none } = await _aiCollect(issue, opt);
  if (none) return '';
  // בבחירה מהחלון נאספים גם לקוחות שלא מוגדרים אוטומטית — את מה שדולג להם לא שומרים כפריט פתוח
  if (opt.pick) for (let i = res.length - 1; i >= 0; i--) { const r = res[i]; if (!['ok', 'nomail', 'fail'].includes(r.st) && r.cid && !isAutoInvoiceCustomer(r.cid)) res.splice(i, 1); }
  try { await _aiSavePending(res); } catch (e) { console.error('auto-invoice pending', e); }
  if (!res.length) return `<div style="margin-top:12px;padding:10px;border-radius:10px;background:#f8fafc;border:1px solid var(--line,#e5e7eb);font-size:.88rem">⚡ חשבוניות אוטומטיות: אין חשבוניות חדשות להפקה בגיליון זה${ym ? ' (כולל חיוב חודשי ' + ym + ')' : ''}.</div>`;
  const ico = { ok: '✅', nomail: '⚠️', skip: '⏭️', fail: '❌', hold: '📄' };
  const okN = res.filter(r => r.st === 'ok').length;
  const sum = res.filter(r => r.st === 'ok' || r.st === 'nomail').reduce((s, r) => s + (r.total || 0), 0);
  const rows = res.map(r => `<tr><td>${ico[r.st]} <a href="#" onclick="event.preventDefault();openCustomerCard(${r.cid})">${esc(r.name)}</a></td>
    <td>${r.num ? esc(String(r.num)) : ''}</td><td>${r.total ? money(r.total) : ''}</td>
    <td style="font-size:.82rem">${r.st === 'ok' ? 'הופק ונשלח' : r.st === 'nomail' ? 'הופק · ' + esc(r.why || 'המייל לא יצא') : esc(r.why || '')}</td></tr>`).join('');
  const madeN = res.filter(r => r.st === 'ok' || r.st === 'nomail').length;
  return `<div style="margin-top:14px">
    <h4 style="margin:0 0 6px">⚡ חשבוניות אוטומטיות — ${madeN} הופקו, ${okN} נשלחו · ${money(sum)} לפני מע"מ${ym ? ' · כולל חיוב חודשי ' + ym : ''}</h4>
    <div class="table-wrap"><table class="data"><thead><tr><th>לקוח</th><th>מסמך</th><th>סכום</th><th>מצב</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

/* ---------- חלון בחירה אחרי "אמת מול מודפס" ---------- */
let _aiPick = null;
function _aiPickBoxHtml(issue, rows, ym) {
  const plan = rows.filter(r => r.st === 'plan');
  const info = rows.filter(r => r.st !== 'plan');
  const kindHe = k => (typeof DOC_KIND_HE !== 'undefined' && DOC_KIND_HE[k]) || (k === 'tax_invoice' ? 'חשבונית מס' : 'חשבון עסקה');
  if (!plan.length) {
    const why = info.length ? '<div style="margin-top:6px;font-size:.84rem">' + info.map(r => '⏭️ ' + esc(r.name) + ' — ' + esc(r.why || '')).join('<br>') + '</div>' : '';
    return `<div id="aiPickBox" style="margin-top:12px;padding:10px;border-radius:10px;background:#f8fafc;border:1px solid var(--line,#e5e7eb);font-size:.88rem">⚡ חשבוניות אוטומטיות: אין חשבוניות חדשות להפקה בגיליון ${esc(String(issue.issue_number))}${ym ? ' (כולל חיוב חודשי ' + esc(ym) + ')' : ''}.${why}</div>`;
  }
  const trs = plan.map(r => {
    const on = isAutoInvoiceCustomer(r.cid);
    const noMail = !_aiEmailOk(r.email);
    return `<tr><td><input type="checkbox" data-k="${esc(r.k)}" ${on ? 'checked' : ''} onchange="aiPickCount()"></td>
      <td>${esc(r.name)}${on ? '' : ' <span class="pill">לא מוגדר אוטומטי</span>'}</td><td>${esc(r.what || '')}</td><td>${esc(kindHe(r.docKind))}</td>
      <td>${money(r.total || 0)}</td><td style="font-size:.82rem">${noMail ? '⚠ אין מייל — יופק ולא יישלח' : ''}</td></tr>`;
  }).join('');
  const inf = info.length ? `<div style="margin-top:8px;font-size:.84rem"><b>לא יופק:</b><br>${info.map(r => (r.st === 'hold' ? '📄 ' : '⏭️ ') + esc(r.name) + ' — ' + esc(r.why || '')).join('<br>')}</div>` : '';
  return `<div id="aiPickBox" style="margin-top:14px;padding:10px;border-radius:10px;border:1px solid var(--line,#e5e7eb);background:#fbfdff">
    <h4 style="margin:0 0 4px">⚡ חשבוניות אוטומטיות — גיליון ${esc(String(issue.issue_number))}: למי להפיק?</h4>
    <div class="muted" style="font-size:.84rem;margin-bottom:6px">מסומנים מראש הלקוחות שמוגדרים להפקה אוטומטית. סמן או בטל, ולחץ "הפק". שום דבר לא מופק עד שתלחץ.
      <a href="#" onclick="event.preventDefault();aiPickAll(true)">סמן הכל</a> · <a href="#" onclick="event.preventDefault();aiPickAll(false)">נקה הכל</a></div>
    <div class="table-wrap"><table class="data"><thead><tr><th></th><th>לקוח</th><th>על מה</th><th>מסמך</th><th>סכום לפני מע"מ</th><th></th></tr></thead><tbody>${trs}</tbody></table></div>
    ${inf}
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      <button id="aiPickGo" class="btn" onclick="aiPickGo()">⚡ הפק</button>
      <button id="aiPickSkip" class="btn btn-ghost" onclick="aiPickSkip()">לא להפיק עכשיו</button>
    </div></div>`;
}
function _aiPickBoxes() { const b = document.getElementById('aiPickBox'); return b ? [...b.querySelectorAll('input[data-k]')] : []; }
function aiPickCount() {
  const n = _aiPickBoxes().filter(x => x.checked).length;
  const b = document.getElementById('aiPickGo');
  if (b) { b.textContent = '⚡ הפק ל-' + n + ' לקוחות'; b.disabled = !n; }
}
function aiPickAll(on) { _aiPickBoxes().forEach(x => { x.checked = !!on; }); aiPickCount(); }
async function aiPickGo() {
  if (!_aiPick) return;
  const keys = _aiPickBoxes().filter(x => x.checked).map(x => x.getAttribute('data-k'));
  if (!keys.length) { toast('לא נבחר אף לקוח', true); return; }
  ['aiPickGo', 'aiPickSkip'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = true; });
  const issue = _aiPick.issue; _aiPick = null;
  let html = '';
  try { html = await autoInvoiceAfterVerify(issue, { pick: new Set(keys) }); }
  catch (e) { console.error('auto-invoice', e); toast('שגיאה בחשבוניות האוטומטיות: ' + (e && e.message || e), true); }
  const box = document.getElementById('aiPickBox');
  if (box) box.outerHTML = html || '<div style="margin-top:12px;font-size:.88rem">⚡ לא הופקו חשבוניות.</div>';
}
function aiPickSkip() {
  _aiPick = null;
  const box = document.getElementById('aiPickBox');
  if (box) box.outerHTML = '<div style="margin-top:12px;padding:10px;border-radius:10px;background:#f8fafc;border:1px solid var(--line,#e5e7eb);font-size:.88rem">⚡ לא הופקו חשבוניות לגיליון. אפשר להפיק מ"חיוב הגיליון", או לסיים שוב את האימות כדי לפתוח את החלון מחדש.</div>';
}
async function aiShowPicker(issue) {
  const p = await autoInvoicePlan(issue);
  if (!p || p.none) return false;
  _aiPick = { issue };
  const html = _aiPickBoxHtml(issue, p.res, p.ym);
  const m = document.getElementById('viewModal');
  const act = m && m.querySelector('.m-actions');
  if (act) act.insertAdjacentHTML('beforebegin', html); else if (m) m.insertAdjacentHTML('beforeend', html);
  const back = document.getElementById('viewBack'); if (back) back.classList.add('open');
  aiPickCount();
  return true;
}

/* עטיפת _pvFinish ("סיום ושמירה" באימות מול מודפס) — חלון בחירה, ורק אחריו הפקה */
(function () {
  const orig = window._pvFinish;
  if (typeof orig === 'function' && !orig._aiWrapped) {
    const wrapped = async function () {
      const issue = (typeof _pvState !== 'undefined' && _pvState) ? _pvState.issue : null;
      const r = await orig.apply(this, arguments);
      if (issue && aiAnyAuto()) {
        try { await aiShowPicker(issue); }
        catch (e) { console.error('auto-invoice', e); toast('שגיאה בחשבוניות האוטומטיות: ' + (e && e.message || e), true); }
      }
      return r;
    };
    wrapped._aiWrapped = true;
    window._pvFinish = wrapped;
  }
})();

/* עטיפת openCustomerCard — מתג "שליחת חשבוניות אוטומטית" (מנהל בלבד) */
(function () {
  const orig = window.openCustomerCard;
  if (typeof orig === 'function' && !orig._aiWrapped) {
    const wrapped = async function (id) {
      const r = await orig.apply(this, arguments);
      try {
        if (typeof profile !== 'undefined' && profile.role === 'admin' && (typeof invoicesOn !== 'function' || invoicesOn())) {
          const modal = document.getElementById('viewModal');
          if (modal && !document.getElementById('aiToggle')) {
            const on = isAutoInvoiceCustomer(id);
            const c = (cache.customers || []).find(x => x.id === Number(id)) || {};
            const hasEm = _aiEmailOk(c.email);
            const monthly = typeof isMonthlyCustomer === 'function' && isMonthlyCustomer(id);
            const div = document.createElement('div');
            div.style.cssText = 'margin-top:12px;padding:10px;border:1px solid var(--line,#e5e7eb);border-radius:10px;background:#fbfdff;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap';
            const kindHe = c.order_doc_type === 'tax_invoice' ? 'חשבונית מס' : 'חשבון עסקה';
            const dflt = aiDefaultOn();
            div.innerHTML = `<span><b>הפקת חשבוניות אוטומטית:</b> ${on
              ? '<span class="pill green">פעיל' + (dflt ? ' (ברירת מחדל)' : '') + ' — ' + (monthly ? kindHe + ' חודשי אחרי אימות הגיליון האחרון בחודש' : kindHe + ' אחרי "אמת מול מודפס"') + (c.order_doc_type === 'tax_invoice' ? '' : ' · חשבונית מס קבלה אחרי רישום תשלום') + '</span>'
              : 'כבוי' + (dflt ? ' ללקוח זה' : '')}${on && !hasEm ? ' <span class="pill amber">⚠ אין מייל — יופק ולא יישלח</span>' : ''}</span>
              <button id="aiToggle" class="btn btn-sm ${on ? 'btn-ghost' : ''}" onclick="toggleAutoInvoice(${id})">${on ? 'כבה ללקוח זה' : '⚡ הפעל הפקה אוטומטית'}</button>`;
            const pend = aiPendingFor(id);
            if (pend.length) div.insertAdjacentHTML('beforeend', '<div style="flex-basis:100%;font-size:.84rem">' + pend.map(p =>
              `<div style="margin-top:6px;padding:6px 8px;border-radius:8px;background:#fff7ed;border:1px solid #fed7aa;display:flex;gap:8px;align-items:center;flex-wrap:wrap">⚠ <b>${esc(p.what || '')}</b> — ${esc(p.st === 'nomail' ? 'מסמך ' + (p.num || '') + ' הופק, המייל לא יצא' : (p.why || 'לא הופק'))}${p.st === 'nomail' && p.why ? ' (' + esc(p.why) + ')' : ''} <span class="muted">· מאז ${esc(p.since || '')}</span>
              <button class="btn btn-sm btn-ghost" style="margin-right:auto" onclick="aiPendingDone('${esc(p.k)}', ${id})">✓ טופל</button></div>`).join('') + '</div>');
            (document.getElementById('ccBilling') || modal).appendChild(div);
            if (typeof invFixedNote === 'function') {
              const fx = invFixedNote(id);
              const d2 = document.createElement('div');
              d2.style.cssText = div.style.cssText;
              d2.innerHTML = `<span><b>משפט קבוע בחשבונית:</b> ${fx ? '<span class="pill amber">' + esc(fx) + '</span>' : '<span class="muted">אין</span>'}</span>
                <button class="btn btn-sm btn-ghost" onclick="invFixedNoteEdit(${id})">${fx ? '✏️ עריכה' : '➕ הוספה'}</button>`;
              (document.getElementById('ccBilling') || modal).appendChild(d2);
            }
          }
        }
      } catch (e) { console.error('auto-invoice card', e); }
      return r;
    };
    wrapped._aiWrapped = true;
    window.openCustomerCard = wrapped;
  }
})();
