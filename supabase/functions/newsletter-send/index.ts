// ============================================================
// newsletter-send — שליחת הגיליון השבועי למנויי המייל דרך Amazon SES
// ------------------------------------------------------------
// נפרד מ-send-issue (ג'ימייל, ללקוחות). כאן: רשימת קוראים
// (newsletter_subscribers), מייל HTML עם כפתור לקריאת הגיליון,
// והסרה בלחיצה אחת (List-Unsubscribe + List-Unsubscribe-Post, RFC 8058).
//
// רק מנהל מחובר. פעולות (body.action):
//   status {issue_id}          — כמה מנויים פעילים, כמה נשלחו/נכשלו לגיליון,
//                                ומה חסר בהגדרות. לא שולח.
//   test   {to, issue_id?}     — מייל דוגמה אחד לכתובת הזאת בלבד.
//   summary {issue_id, regenerate?}
//                              — "מה בגיליון": התקציר שנשמר לגיליון, ואם אין
//                                (או regenerate) — מכין אותו מה-PDF (Claude) ושומר.
//   save_summary {issue_id, text}
//                              — שמירת תקציר שהמנהל ערך. טקסט ריק = בלי תקציר.
//   send   {issue_id, retry_failed?}
//                              — שולח את המנה הבאה (עד ~50 שניות לקריאה)
//                                ומחזיר כמה נשארו. הממשק קורא שוב עד 0.
//
// הגנות:
//   • אין שליחה כפולה: שורה ייחודית לכל (גיליון × מנוי) ב-newsletter_sends,
//     ותפיסה אטומית של כל שורה (pending → sending) לפני השליחה.
//   • שורה שנתקעה ב-sending (קריסה באמצע) מסומנת failed ולא נשלחת שוב
//     מעצמה — רק בלחיצה מפורשת על "שליחה חוזרת לכושלים".
//   • מנוי שהוסר בינתיים מדולג.
//   • לא שולח בשבת (שישי 14:00 עד מוצאי שבת 21:00, שעון ישראל).
//   • המתג newsletter_enabled חייב להיות '1' (חוץ ממייל בדיקה).
//
// סודות (Supabase → Edge Functions → Secrets):
//   AWS_SES_ACCESS_KEY_ID, AWS_SES_SECRET_ACCESS_KEY  — משתמש IAM עם ses:SendRawEmail בלבד
//   AWS_SES_REGION      — ברירת מחדל eu-central-1
//   AWS_SES_MAX_RATE    — מיילים לשנייה, ברירת מחדל 8 (מגבלת SES בדרך כלל 14)
//   AWS_SES_CONFIGURATION_SET — רשות
//   ANTHROPIC_API_KEY   — לתקציר האוטומטי (משותף עם שאר פונקציות ה-AI)
//   NEWSLETTER_SUMMARY_MODEL — רשות, ברירת מחדל claude-sonnet-5-5
// התקציר נשמר ב-settings תחת newsletter_summary_<issue_id>. אם עוד אין תקציר
// בזמן שליחה/בדיקה — הוא מוכן אוטומטית; כישלון בהכנה לא עוצר את השליחה.
// הגדרות (settings): newsletter_enabled, newsletter_from_email,
//   newsletter_from_name, newsletter_reply_to, newsletter_subject,
//   newsletter_intro, app_base_url (נשמר אוטומטית בכניסת מנהל).
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { AwsClient } from "https://esm.sh/aws4fetch@1.0.20";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const PAPER = "@@PAPER_NAME@@";
// צבעי המייל: הפריסה מחליפה בפונקציות רק את שם העיתון והמייל, לכן הצבעים כאן קבועים
const COLOR_DARK = "#1f2a44";
const COLOR_BRAND = "#2f4fd8";
const TIME_BUDGET_MS = 50_000;
const CLAIM_BATCH = 60;

function israelNow() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "numeric", hour12: false }).formatToParts(new Date());
  const wd = (parts.find((p) => p.type === "weekday")?.value || "").toLowerCase().slice(0, 3);
  const hour = Number(parts.find((p) => p.type === "hour")?.value) % 24;
  return { day: ({ sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 } as Record<string, number>)[wd], hour };
}
function shabbatNow() {
  const { day, hour } = israelNow();
  return (day === 5 && hour >= 14) || (day === 6 && hour < 21);
}

// ---------- MIME ----------
const enc = new TextEncoder();
function b64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64str = (s: string) => b64(enc.encode(s));
const wrap76 = (s: string) => s.replace(/.{1,76}/g, (m) => m + "\r\n");
// כותרת עם עברית: RFC 2047, מחולקת לקטעים קצרים
function encWord(s: string) {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const out: string[] = [];
  let chunk = "";
  for (const ch of s) {
    if (enc.encode(chunk + ch).length > 42) { out.push(chunk); chunk = ""; }
    chunk += ch;
  }
  if (chunk) out.push(chunk);
  return out.map((c) => `=?UTF-8?B?${b64str(c)}?=`).join("\r\n ");
}
const cleanHeader = (s: string) => String(s || "").replace(/[\r\n]+/g, " ").trim();
const isEmail = (s: string) => /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(String(s || "").trim());
const escHtml = (s: string) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

function buildMime(o: {
  fromEmail: string; fromName: string; to: string; replyTo?: string; subject: string;
  text: string; html: string; unsubUrl?: string; unsubMailto?: string;
}) {
  const boundary = "nl_" + crypto.randomUUID().replace(/-/g, "");
  const h: string[] = [];
  h.push(`From: ${encWord(cleanHeader(o.fromName))} <${o.fromEmail}>`);
  h.push(`To: <${o.to}>`);
  if (o.replyTo) h.push(`Reply-To: <${o.replyTo}>`);
  h.push(`Subject: ${encWord(cleanHeader(o.subject))}`);
  h.push(`Date: ${new Date().toUTCString().replace("GMT", "+0000")}`);
  h.push("MIME-Version: 1.0");
  if (o.unsubUrl) {
    const parts = [`<${o.unsubUrl}>`];
    if (o.unsubMailto) parts.push(`<mailto:${o.unsubMailto}?subject=unsubscribe>`);
    h.push(`List-Unsubscribe: ${parts.join(", ")}`);
    h.push("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }
  h.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
  const body =
    `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64str(o.text))}` +
    `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64str(o.html))}` +
    `--${boundary}--\r\n`;
  return h.join("\r\n") + "\r\n\r\n" + body;
}

async function snsKey(serviceKey: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(serviceKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode("newsletter-sns")));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function heDate(d: string | null) {
  if (!d) return "";
  try { return new Date(d + "T12:00:00Z").toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "long", year: "numeric" }); }
  catch (_e) { return ""; }
}

function fill(tmpl: string, vars: Record<string, string>) {
  let s = String(tmpl || "");
  s = s.replace(/\[מספר\]/g, vars.num).replace(/\[תאריך\]/g, vars.date);
  s = s.replace(/\[שם\]/g, vars.name || "");
  return s.replace(/[ \t]+([,.!?])/g, "$1").replace(/[ \t]{2,}/g, " ");
}

// ---------- תקציר "מה בגיליון" ----------
const SUMMARY_MODEL = Deno.env.get("NEWSLETTER_SUMMARY_MODEL") || "claude-sonnet-5-5";
const SUMMARY_MAX_PDF = 22 * 1024 * 1024; // מעל זה הבקשה ל-API גדולה מדי
const summaryKey = (issueId: number) => `newsletter_summary_${issueId}`;
function summaryLines(t: string) {
  return String(t || "").split(/\r?\n/).map((l) => l.replace(/^\s*[-•*·]\s*/, "").trim()).filter(Boolean).slice(0, 6);
}
async function generateSummary(pdfBytes: Uint8Array): Promise<string> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
  if (!apiKey) throw new Error("no-ai-key");
  if (pdfBytes.length > SUMMARY_MAX_PDF) throw new Error("pdf-too-big");
  const system = `אתה עורך במקומון "${PAPER}". תקבל את ה-PDF של הגיליון השבועי.
כתוב תקציר קצר לראש המייל השבועי לקוראים: "מה בגיליון השבוע".
כללים:
- 2 עד 4 שורות, כל שורה פריט תוכן אחד מהגיליון: כתבה, ידיעה, אירוע ביישוב, טור או מדור.
- רק תוכן מערכתי וקהילתי. לא מודעות, לא מבצעים, לא שמות של עסקים מפרסמים, לא טלפונים, לא מחירים.
- רק מה שכתוב בגיליון. בלי להמציא ובלי להוסיף פרטים שאינם בו.
- עברית טבעית וחמה, משפט קצר לכל שורה (עד כ-15 מילים), בלי סימני קריאה מיותרים.
- בלי פתיחה ובלי סיום. בלי מספור.
החזר JSON בלבד, בלי גדרות קוד: {"lines": ["...", "..."]}`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({
      model: SUMMARY_MODEL,
      max_tokens: 600,
      system,
      messages: [{
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(pdfBytes) } },
          { type: "text", text: "הכן את התקציר לגיליון הזה." },
        ],
      }],
    }),
  });
  const t = await r.text();
  if (!r.ok) {
    if (/credit balance is too low/i.test(t)) throw new Error("ai-no-credit");
    throw new Error(`ai ${r.status}: ${t.slice(0, 200)}`);
  }
  let out = "";
  try { out = ((JSON.parse(t).content || []) as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text || "").join(""); }
  catch (_e) { throw new Error("ai-bad-response"); }
  const m = out.match(/\{[\s\S]*\}/);
  let lines: string[] = [];
  try { lines = (JSON.parse(m ? m[0] : out).lines || []).map((l: unknown) => String(l || "").trim()).filter(Boolean); }
  catch (_e) { lines = summaryLines(out); }
  lines = lines.slice(0, 4).map((l) => l.replace(/[\r\n]+/g, " ").slice(0, 160));
  if (!lines.length) throw new Error("ai-empty");
  return lines.join("\n");
}

function renderMail(o: { intro: string; num: string; date: string; viewUrl: string; unsubPage: string; signupUrl: string; fromName: string; summary?: string }) {
  const introHtml = escHtml(o.intro).replace(/\n/g, "<br>");
  const sumLines = summaryLines(o.summary || "");
  const sumHtml = sumLines.length
    ? `<div style="margin:18px 0 0;padding:14px 16px;background:#f5f7fc;border-radius:10px;border-right:4px solid ${COLOR_BRAND}">
<div style="font-weight:bold;margin-bottom:6px">בגיליון השבוע:</div>
<ul style="margin:0;padding:0 18px 0 0">${sumLines.map((l) => `<li style="margin:3px 0">${escHtml(l)}</li>`).join("")}</ul></div>`
    : "";
  const sumText = sumLines.length ? `\nבגיליון השבוע:\n${sumLines.map((l) => "• " + l).join("\n")}\n` : "";
  const html = `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f8;font-family:Arial,Helvetica,sans-serif;direction:rtl">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:${COLOR_DARK};color:#ffffff;text-align:center;padding:22px 16px;font-size:24px;font-weight:bold">${escHtml(o.fromName)}</td></tr>
<tr><td style="padding:24px 22px;text-align:right;font-size:16px;line-height:1.6;color:#1c2438">
<div style="font-size:14px;color:#64748b;margin-bottom:10px">גיליון ${escHtml(o.num)}${o.date ? " · " + escHtml(o.date) : ""}</div>
<div>${introHtml}</div>${sumHtml}
<div style="text-align:center;margin:26px 0 8px">
<a href="${escHtml(o.viewUrl)}" style="display:inline-block;background:${COLOR_BRAND};color:#ffffff;text-decoration:none;font-weight:bold;font-size:18px;padding:14px 34px;border-radius:10px">לקריאת הגיליון</a>
</div>${o.signupUrl ? `<div style="text-align:center;margin:18px 0 0;font-size:14px;color:#475569">קיבלתם את המייל מחבר?
<a href="${escHtml(o.signupUrl)}" style="color:${COLOR_BRAND};font-weight:bold">להרשמה לקבלת הגיליון כל שבוע</a></div>` : ""}</td></tr>
<tr><td style="padding:14px 22px 20px;text-align:center;font-size:12px;color:#94a3b8;border-top:1px solid #eef0f6">
קיבלתם את המייל כי נרשמתם לקבלת הגיליון של ${escHtml(o.fromName)}.<br>
<a href="${escHtml(o.unsubPage)}" style="color:#64748b">להסרה מהרשימה</a>
</td></tr></table></td></tr></table></body></html>`;
  const text = `${o.intro}\n${sumText}\nגיליון ${o.num}${o.date ? " · " + o.date : ""}\nלקריאת הגיליון: ${o.viewUrl}\n${o.signupUrl ? `\nקיבלתם את המייל מחבר? להרשמה לקבלת הגיליון כל שבוע: ${o.signupUrl}\n` : ""}\n--\nלהסרה מהרשימה: ${o.unsubPage}\n`;
  return { html, text };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const started = Date.now();
  try {
    const SB_URL = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // ---- רק מנהל פעיל ----
    const { data: u } = await admin.auth.getUser((req.headers.get("Authorization") || "").replace("Bearer ", ""));
    if (!u?.user?.id) return json({ ok: false, error: "unauthorized" }, 401);
    const { data: p } = await admin.from("profiles").select("role,active").eq("id", u.user.id).single();
    if (!(p?.role === "admin" && p?.active)) return json({ ok: false, error: "unauthorized" }, 401);

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "status");

    const { data: setRows } = await admin.from("settings").select("key,value").in("key", [
      "newsletter_enabled", "newsletter_from_email", "newsletter_from_name", "newsletter_reply_to",
      "newsletter_subject", "newsletter_intro", "app_base_url",
    ]);
    const st: Record<string, string> = {};
    (setRows || []).forEach((r: { key: string; value: string }) => (st[r.key] = r.value ?? ""));

    const keyId = Deno.env.get("AWS_SES_ACCESS_KEY_ID") || "";
    const secret = Deno.env.get("AWS_SES_SECRET_ACCESS_KEY") || "";
    const region = Deno.env.get("AWS_SES_REGION") || "eu-central-1";
    const maxRate = Math.max(1, Math.min(14, Number(Deno.env.get("AWS_SES_MAX_RATE") || 8)));
    const configSet = Deno.env.get("AWS_SES_CONFIGURATION_SET") || "";
    const fromEmail = String(st.newsletter_from_email || "").trim();
    const fromName = String(st.newsletter_from_name || "").trim() || PAPER;
    const replyTo = isEmail(st.newsletter_reply_to) ? String(st.newsletter_reply_to).trim() : "";
    const base = String(st.app_base_url || "").replace(/\/$/, "");

    const missing: string[] = [];
    if (!keyId || !secret) missing.push("aws-credentials");
    if (!isEmail(fromEmail)) missing.push("from-email");
    if (!/^https:\/\//.test(base)) missing.push("app-base-url");

    // ---- הגיליון ----
    async function loadIssue(id: unknown) {
      if (id) {
        const { data } = await admin.from("issues").select("id,issue_number,publish_date,pdf_path").eq("id", id).single();
        return data;
      }
      // הגיליון האחרון שיש לו PDF (גיליונות עתידיים פתוחים בלי PDF לא נבחרים)
      const { data } = await admin.from("issues").select("id,issue_number,publish_date,pdf_path")
        .order("issue_number", { ascending: false }).limit(200);
      return (data || []).find((i: { pdf_path: string | null }) => !!i.pdf_path) || null;
    }

    // ---- תקציר "מה בגיליון" ----
    async function readSummary(issueId: number): Promise<{ exists: boolean; text: string }> {
      const { data } = await admin.from("settings").select("value").eq("key", summaryKey(issueId)).limit(1);
      if (!data || !data.length) return { exists: false, text: "" };
      return { exists: true, text: String(data[0].value ?? "") };
    }
    async function makeSummary(issue: { id: number; pdf_path: string | null }): Promise<string> {
      if (!issue.pdf_path) throw new Error("issue-has-no-pdf");
      const { data: file, error } = await admin.storage.from("issues-archive").download(issue.pdf_path);
      if (error || !file) throw new Error("pdf-download-failed");
      const text = await generateSummary(new Uint8Array(await file.arrayBuffer()));
      await admin.from("settings").upsert({ key: summaryKey(issue.id), value: text });
      return text;
    }
    // לשליחה/בדיקה: התקציר השמור, ואם אין — מכינים עכשיו. כישלון = מייל בלי תקציר.
    async function summaryForSend(issue: { id: number; pdf_path: string | null }): Promise<string> {
      const s = await readSummary(issue.id);
      if (s.exists) return s.text;
      try { return await makeSummary(issue); } catch (e) { console.error("summary failed", String(e)); return ""; }
    }

    const aws = keyId && secret ? new AwsClient({ accessKeyId: keyId, secretAccessKey: secret, region, service: "ses" }) : null;
    async function sesSend(to: string, raw: string) {
      const payload: Record<string, unknown> = {
        FromEmailAddress: fromEmail,
        Destination: { ToAddresses: [to] },
        Content: { Raw: { Data: b64str(raw) } },
      };
      if (configSet) payload.ConfigurationSetName = configSet;
      const r = await aws!.fetch(`https://email.${region}.amazonaws.com/v2/email/outbound-emails`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const t = await r.text();
      if (!r.ok) throw new Error(`SES ${r.status}: ${t.slice(0, 300)}`);
      try { return (JSON.parse(t).MessageId as string) || ""; } catch (_e) { return ""; }
    }

    function mailFor(issue: { id: number; issue_number: number; publish_date: string | null }, sub: { name?: string | null; unsub_token: string }, to: string, viewOverride?: string, summary?: string) {
      const num = String(issue.issue_number ?? issue.id);
      const date = heDate(issue.publish_date);
      const vars = { num, date, name: String(sub.name || "").trim() };
      const subject = fill(st.newsletter_subject || `${PAPER} — גיליון [מספר]`, vars);
      const intro = fill(st.newsletter_intro || `שלום [שם],\nגיליון [מספר] של ${PAPER} כבר כאן. קריאה נעימה!`, vars);
      const fn = `${SB_URL}/functions/v1/newsletter-public`;
      const viewUrl = viewOverride || `${fn}?a=view&i=${issue.id}&t=${sub.unsub_token}`;
      const unsubUrl = `${fn}?a=unsub&t=${sub.unsub_token}`;
      const unsubPage = `${base}/portal/unsubscribe.html?t=${sub.unsub_token}`;
      const signupUrl = /^https:\/\//.test(base) ? `${base}/portal/subscribe.html` : "";
      const { html, text } = renderMail({ intro, num, date, viewUrl, unsubPage, signupUrl, fromName, summary });
      return buildMime({ fromEmail, fromName, to, replyTo, subject, text, html, unsubUrl, unsubMailto: replyTo || fromEmail });
    }

    async function counts(issueId: number) {
      const out: Record<string, number> = { pending: 0, sending: 0, sent: 0, failed: 0, clicked: 0 };
      for (const s of ["pending", "sending", "sent", "failed"]) {
        const { count } = await admin.from("newsletter_sends").select("id", { count: "exact", head: true }).eq("issue_id", issueId).eq("status", s);
        out[s] = count || 0;
      }
      const { count: c } = await admin.from("newsletter_sends").select("id", { count: "exact", head: true }).eq("issue_id", issueId).not("clicked_at", "is", null);
      out.clicked = c || 0;
      return out;
    }
    async function activeCount() {
      const { count } = await admin.from("newsletter_subscribers").select("id", { count: "exact", head: true }).eq("status", "active");
      return count || 0;
    }

    // ================= status =================
    if (action === "status") {
      const issue = await loadIssue(body?.issue_id);
      const res: Record<string, unknown> = {
        ok: true, enabled: st.newsletter_enabled === "1", missing, region,
        active: await activeCount(), shabbat: shabbatNow(),
        // כתובת להתראות מאמזון על מיילים שחזרו ותלונות (מוגדרת פעם אחת ב-SNS)
        sns_url: `${SB_URL}/functions/v1/newsletter-public?a=sns&k=${await snsKey(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!)}`,
        signup_url: /^https:\/\//.test(base) ? `${base}/portal/subscribe.html` : "",
      };
      {
        const { count } = await admin.from("newsletter_subscribers").select("id", { count: "exact", head: true }).eq("status", "pending");
        res.pending_signups = count || 0;
      }
      if (issue) {
        res.issue = { id: issue.id, number: issue.issue_number, has_pdf: !!issue.pdf_path };
        res.summary = await readSummary(issue.id);
        res.counts = await counts(issue.id);
        // מנויים פעילים שעדיין לא קיבלו את הגיליון הזה
        const { data: sentIds } = await admin.from("newsletter_sends").select("subscriber_id").eq("issue_id", issue.id);
        const have = new Set((sentIds || []).map((r: { subscriber_id: number }) => r.subscriber_id));
        const { data: act } = await admin.from("newsletter_subscribers").select("id").eq("status", "active").limit(20000);
        res.not_yet = (act || []).filter((r: { id: number }) => !have.has(r.id)).length;
      }
      return json(res);
    }

    // ================= summary =================
    if (action === "summary") {
      const issue = await loadIssue(body?.issue_id);
      if (!issue) return json({ ok: false, error: "issue-not-found" }, 404);
      if (!body?.regenerate) {
        const s = await readSummary(issue.id);
        if (s.exists) return json({ ok: true, text: s.text, generated: false });
      }
      try {
        return json({ ok: true, text: await makeSummary(issue), generated: true });
      } catch (e) {
        const m = String((e as Error).message || e);
        return json({ ok: false, error: ["no-ai-key", "pdf-too-big", "ai-no-credit", "issue-has-no-pdf"].includes(m) ? m : "summary-failed", detail: m.slice(0, 200) }, 500);
      }
    }
    if (action === "save_summary") {
      if (!body?.issue_id) return json({ ok: false, error: "issue-required" }, 400);
      const text = summaryLines(String(body?.text ?? "")).map((l) => l.slice(0, 200)).join("\n");
      await admin.from("settings").upsert({ key: summaryKey(Number(body.issue_id)), value: text });
      return json({ ok: true, text });
    }

    // ================= test =================
    if (action === "test") {
      const to = String(body?.to || "").trim();
      if (!isEmail(to)) return json({ ok: false, error: "bad-test-address" }, 400);
      if (missing.length) return json({ ok: false, error: "missing-config", missing }, 400);
      const issue = await loadIssue(body?.issue_id);
      if (!issue || !issue.pdf_path) return json({ ok: false, error: "issue-has-no-pdf" }, 400);
      // טוקן אפס: קישור ההסרה במייל הבדיקה לא מוריד אף מנוי אמיתי
      // והקישור לגיליון חתום ישירות לשבוע (לא דרך יומן השליחה)
      const { data: sg } = await admin.storage.from("issues-archive").createSignedUrl(issue.pdf_path, 60 * 60 * 24 * 7);
      if (!sg?.signedUrl) return json({ ok: false, error: "sign-failed" }, 500);
      const summary = await summaryForSend(issue);
      const raw = mailFor(issue, { name: "", unsub_token: "00000000-0000-0000-0000-000000000000" }, to, sg.signedUrl, summary);
      try {
        const mid = await sesSend(to, raw);
        return json({ ok: true, test: true, to, message_id: mid });
      } catch (e) {
        return json({ ok: false, error: String(e) }, 500);
      }
    }

    // ================= send =================
    if (action === "send") {
      if (st.newsletter_enabled !== "1") return json({ ok: false, error: "disabled" }, 400);
      if (missing.length) return json({ ok: false, error: "missing-config", missing }, 400);
      if (shabbatNow()) return json({ ok: false, error: "shabbat" }, 400);
      if (!body?.issue_id) return json({ ok: false, error: "issue-required" }, 400);
      const issue = await loadIssue(body.issue_id);
      if (!issue) return json({ ok: false, error: "issue-not-found" }, 404);
      if (!issue.pdf_path) return json({ ok: false, error: "issue-has-no-pdf" }, 400);

      // 1. שורה pending לכל מנוי פעיל שעוד אין לו שורה לגיליון הזה
      const { data: act } = await admin.from("newsletter_subscribers").select("id,email").eq("status", "active").limit(20000);
      const rows = (act || []).map((s: { id: number; email: string }) => ({ issue_id: issue.id, subscriber_id: s.id, email: s.email, status: "pending" }));
      for (let i = 0; i < rows.length; i += 500) {
        await admin.from("newsletter_sends").upsert(rows.slice(i, i + 500), { onConflict: "issue_id,subscriber_id", ignoreDuplicates: true });
      }
      // 2. שורות שנתקעו ב-sending יותר מ-10 דקות: failed (לא נשלחות שוב מעצמן)
      await admin.from("newsletter_sends").update({ status: "failed", error: "interrupted — לא ידוע אם נשלח" })
        .eq("issue_id", issue.id).eq("status", "sending").lt("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
      // 3. שליחה חוזרת לכושלים — רק בבקשה מפורשת
      if (body?.retry_failed) {
        await admin.from("newsletter_sends").update({ status: "pending", error: null }).eq("issue_id", issue.id).eq("status", "failed");
      }

      // 4. התקציר: אותו נוסח לכל המנויים. אם עוד אין — מכינים פעם אחת;
      //    אם ההכנה נכשלה, נשמר תקציר ריק כדי שכולם יקבלו אותו מייל.
      let summary = "";
      {
        const s0 = await readSummary(issue.id);
        if (s0.exists) summary = s0.text;
        else {
          try { summary = await makeSummary(issue); }
          catch (e) {
            console.error("summary failed", String(e));
            await admin.from("settings").upsert({ key: summaryKey(issue.id), value: "" });
          }
        }
      }

      let sent = 0, failed = 0, skipped = 0;
      const minGap = 1000 / maxRate;
      outer: while (Date.now() - started < TIME_BUDGET_MS) {
        const { data: batch } = await admin.from("newsletter_sends").select("id,subscriber_id,email")
          .eq("issue_id", issue.id).eq("status", "pending").order("id").limit(CLAIM_BATCH);
        if (!batch || !batch.length) break;
        const subIds = batch.map((r: { subscriber_id: number }) => r.subscriber_id);
        const { data: subs } = await admin.from("newsletter_subscribers").select("id,name,email,status,unsub_token").in("id", subIds);
        const subMap = new Map((subs || []).map((s: { id: number }) => [s.id, s]));
        for (const row of batch as { id: number; subscriber_id: number; email: string }[]) {
          if (Date.now() - started >= TIME_BUDGET_MS) break outer;
          // תפיסה אטומית: רק מי שהצליח להעביר pending → sending שולח
          const { data: claimed } = await admin.from("newsletter_sends")
            .update({ status: "sending", created_at: new Date().toISOString() }) // created_at = זמן התפיסה (לזיהוי תקיעה)
            .eq("id", row.id).eq("status", "pending").select("id");
          if (!claimed || !claimed.length) continue;
          const sub = subMap.get(row.subscriber_id) as { name?: string; email: string; status: string; unsub_token: string } | undefined;
          if (!sub || sub.status !== "active" || !isEmail(sub.email)) {
            await admin.from("newsletter_sends").update({ status: "failed", error: "המנוי הוסר או שאין מייל תקין" }).eq("id", row.id);
            skipped++;
            continue;
          }
          const t0 = Date.now();
          try {
            const mid = await sesSend(sub.email, mailFor(issue, sub, sub.email, undefined, summary));
            await admin.from("newsletter_sends").update({ status: "sent", sent_at: new Date().toISOString(), message_id: mid, error: null }).eq("id", row.id);
            sent++;
          } catch (e) {
            await admin.from("newsletter_sends").update({ status: "failed", error: String(e).slice(0, 500) }).eq("id", row.id);
            failed++;
          }
          const wait = minGap - (Date.now() - t0);
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        }
      }
      const c = await counts(issue.id);
      return json({ ok: true, issue: issue.issue_number, sent, failed, skipped, remaining: c.pending, counts: c });
    }

    return json({ ok: false, error: "unknown-action" }, 400);
  } catch (e) {
    return json({ ok: false, error: String(e) }, 500);
  }
});
