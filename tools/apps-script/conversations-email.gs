/* ============================================================
   conversations-email.gs — מיילים של לקוחות בשיחות של מערכת המקומונים
   ------------------------------------------------------------
   פרויקט Apps Script עצמאי בתיבת המייל המשותפת של אנשי המכירות
   (למשל emshelisales@gmail.com) — נפתח מתוך החשבון הזה ב-script.google.com.
   Apps Script קורא ושולח רק מהחשבון שהוא רץ בו, ולכן הוא נפרד מהסקריפט של בני
   (שרץ בתיבה הראשית). לא נוגע בבני ולא יוצר טיוטות או תוויות.

   1. convEmailIngest — כל 10 דקות: שולח למערכת את המיילים החדשים
      (נכנסים ויוצאים). המערכת שומרת רק מיילים של כתובות שרשומות
      בכרטיס לקוח/ליד, וזורקת את כל השאר.
   2. doPost — אפליקציית אינטרנט: המערכת מבקשת לשלוח מייל ללקוח,
      והוא יוצא מהתיבה הזו עצמה, כתשובה באותו שרשור (או נושא חדש).

   הגדרה חד-פעמית (Script Properties — הערכים לא נכתבים בקוד):
     CONV_INGEST_URL   = https://<project>.supabase.co/functions/v1/email-ingest
     CONV_TOKEN        = אותו ערך כמו הסוד EMAIL_INGEST_TOKEN ב-Supabase
   ואז: להריץ פעם אחת installConvEmailTrigger, ולפרוס כ-Web app
   (Execute as: Me, Who has access: Anyone). את כתובת ה-Web app שומרים
   ב-Supabase כסוד EMAIL_SEND_URL.
   ============================================================ */

var CONV_MAX_PER_RUN = 60;

function convProps_() { return PropertiesService.getScriptProperties(); }

// קבצים מצורפים (כולל תמונות בגוף המייל): עד 6 קבצים, עד 8MB לקובץ — נשלחים כ-base64
function convAttachments_(m) {
  var out = [];
  try {
    var atts = m.getAttachments({ includeInlineImages: true, includeAttachments: true });
    for (var k = 0; k < atts.length && out.length < 6; k++) {
      var a = atts[k];
      if (a.getSize() > 8 * 1024 * 1024) { out.push({ name: a.getName(), mime: a.getContentType(), size: a.getSize(), too_big: true }); continue; }
      out.push({ name: a.getName(), mime: a.getContentType(), b64: Utilities.base64Encode(a.getBytes()) });
    }
  } catch (e) { Logger.log('attachments ' + e); }
  return out;
}

function convEmailIngest() {
  var p = convProps_();
  var url = p.getProperty('CONV_INGEST_URL'), token = p.getProperty('CONV_TOKEN');
  if (!url || !token) { Logger.log('חסרים CONV_INGEST_URL / CONV_TOKEN'); return; }
  var mailbox = Session.getEffectiveUser().getEmail();
  var since = Number(p.getProperty('CONV_LAST_TS') || 0) || (Date.now() - 24 * 3600 * 1000);
  var afterSec = Math.floor(since / 1000) - 60;
  var threads = GmailApp.search('after:' + afterSec + ' -in:spam -in:trash -in:drafts', 0, 50);
  var out = [], maxTs = since;
  for (var i = 0; i < threads.length && out.length < CONV_MAX_PER_RUN; i++) {
    var msgs = threads[i].getMessages();
    for (var j = 0; j < msgs.length && out.length < CONV_MAX_PER_RUN; j++) {
      var m = msgs[j];
      if (m.isDraft()) continue;
      var ts = m.getDate().getTime();
      if (ts <= since) continue;
      if (ts > maxTs) maxTs = ts;
      out.push({
        id: m.getId(),
        rfc_id: m.getHeader('Message-ID') || '',
        thread_id: threads[i].getId(),
        from: m.getFrom(),
        to: [m.getTo(), m.getCc()].filter(String).join(','),
        subject: m.getSubject(),
        date: m.getDate().toISOString(),
        text: (m.getPlainBody() || '').slice(0, 12000),
        attachments: convAttachments_(m)
      });
    }
  }
  // שליחה במנות של עד ~9MB (קבצים מצורפים מגדילים את הבקשה). מנה שנכשלה — עוצרים בלי לקדם
  // את CONV_LAST_TS, וההרצה הבאה תשלח שוב (המערכת מתעלמת ממייל שכבר נקלט).
  var batch = [], size = 0;
  var flush = function () {
    if (!batch.length) return true;
    var res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-ingest-token': token },
      payload: JSON.stringify({ mailbox: mailbox, messages: batch })
    });
    if (res.getResponseCode() !== 200) { Logger.log('ingest ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300)); return false; }
    Logger.log(res.getContentText().slice(0, 300));
    batch = []; size = 0;
    return true;
  };
  for (var q = 0; q < out.length; q++) {
    var sz = JSON.stringify(out[q]).length;
    if (batch.length && size + sz > 9 * 1024 * 1024) { if (!flush()) return; }
    batch.push(out[q]); size += sz;
  }
  if (!flush()) return;
  p.setProperty('CONV_LAST_TS', String(maxTs));
}

// שליחה מהתיבה: המערכת (conv-email-send) קוראת לכאן עם הטוקן
function doPost(e) {
  var reply = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var token = convProps_().getProperty('CONV_TOKEN');
    if (!token || body.token !== token) return reply({ ok: false, error: 'unauthorized' });
    var to = String(body.to || '').trim(), text = String(body.text || ''), subject = String(body.subject || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || !text) return reply({ ok: false, error: 'bad input' });
    var sent = null;
    if (body.reply_to_message_id) {
      var orig = GmailApp.getMessageById(String(body.reply_to_message_id));
      // רק אם המייל המקורי באמת מהלקוח הזה — לא עונים לשרשור של מישהו אחר
      if (orig && String(orig.getFrom()).toLowerCase().indexOf(to.toLowerCase()) !== -1) {
        sent = orig.createDraftReply(text).send();
      }
    }
    if (!sent) sent = GmailApp.createDraft(to, subject, text).send();
    return reply({ ok: true, message_id: sent.getId(), thread_id: sent.getThread().getId() });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  }
}

function installConvEmailTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'convEmailIngest') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('convEmailIngest').timeBased().everyMinutes(10).create();
  convProps_().setProperty('CONV_LAST_TS', String(Date.now() - 24 * 3600 * 1000));
}
