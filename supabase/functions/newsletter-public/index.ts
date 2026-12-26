// ============================================================
// newsletter-public — הקישורים הציבוריים שבמייל הגיליון (verify_jwt=false)
// ------------------------------------------------------------
//   POST ?a=unsub&t=<token>   הסרה בלחיצה אחת. משמש גם את כפתור
//                             "Unsubscribe" של ג'ימייל/אאוטלוק (RFC 8058,
//                             גוף List-Unsubscribe=One-Click) וגם את הדף
//                             portal/unsubscribe.html. מחזיר JSON.
//   POST ?a=resub&t=<token>   ביטול ההסרה (מהדף, אם לחצו בטעות).
//   GET  ?a=unsub&t=<token>   מפנה לדף ההסרה באתר (לא מסיר — סורקי מייל
//                             פותחים קישורים, ולכן הסרה רק ב-POST).
//   GET  ?a=view&i=<issue>&t=<token>
//                             מפנה (302) לקישור חתום ל-PDF של הגיליון,
//                             ורושם קליק ראשון ביומן השליחה.
//   POST ?a=subscribe         הרשמה עצמית מהדף portal/subscribe.html
//                             (גוף JSON: email, name, website=מלכודת בוטים).
//                             נרשם כ-pending ונשלח מייל אישור (double opt-in).
//                             תמיד עונה אותו דבר, כדי לא לחשוף מי כבר ברשימה.
//   POST ?a=confirm&t=<token> אישור ההרשמה מהקישור שבמייל האישור → active.
//   POST ?a=sns&k=<key>       התראות מאמזון (SNS) על מיילים שחזרו (Bounce
//                             קבוע → bounced) ועל תלונות ספאם (→ unsubscribed).
//                             המפתח נגזר מה-service role, ומוצג למנהל בדף
//                             "מנויי הגיליון". אישור המינוי של SNS נפתח רק
//                             מכתובת sns.<region>.amazonaws.com.
// פונקציות Supabase לא מגישות HTML, ולכן הדף עצמו יושב באתר.
// טוקן אפס (מייל בדיקה) לא מוריד אף אחד ולא פותח גיליון (במייל הבדיקה הקישור חתום ישירות).
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { AwsClient } from "https://esm.sh/aws4fetch@1.0.20";

const PAPER = "@@PAPER_NAME@@";
const COLOR_DARK = "#1f2a44";
const COLOR_BRAND = "#2f4fd8";
const SIGNUPS_PER_HOUR = 40; // תקרה כללית למיילי אישור, נגד הצפה

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO = "00000000-0000-0000-0000-000000000000";

const enc = new TextEncoder();
function b64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64str = (s: string) => b64(enc.encode(s));
const wrap76 = (s: string) => s.replace(/.{1,76}/g, (m) => m + "\r\n");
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
const isEmail = (s: string) => /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[a-z]{2,}$/i.test(String(s || "").trim()) && String(s).length <= 200;
const escHtml = (s: string) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
// ilike בלי תווים כלליים: % ו-_ נפוצים בכתובות
const likeExact = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameStr(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function confirmMail(o: { fromEmail: string; fromName: string; to: string; replyTo: string; link: string }) {
  const html = `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f8;font-family:Arial,Helvetica,sans-serif;direction:rtl">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:${COLOR_DARK};color:#ffffff;text-align:center;padding:20px 16px;font-size:22px;font-weight:bold">${escHtml(o.fromName)}</td></tr>
<tr><td style="padding:24px 22px;text-align:right;font-size:16px;line-height:1.6;color:#1c2438">
שלום,<br>ביקשתם לקבל את הגיליון של ${escHtml(o.fromName)} למייל. כדי להשלים את ההרשמה, לחצו על הכפתור:
<div style="text-align:center;margin:24px 0 10px">
<a href="${escHtml(o.link)}" style="display:inline-block;background:${COLOR_BRAND};color:#ffffff;text-decoration:none;font-weight:bold;font-size:17px;padding:13px 30px;border-radius:10px">אישור ההרשמה</a>
</div>
<div style="font-size:13px;color:#64748b">אם לא נרשמתם, אפשר להתעלם מהמייל הזה. בלי אישור לא נשלח אליכם כלום.</div>
</td></tr></table></td></tr></table></body></html>`;
  const text = `שלום,\nביקשתם לקבל את הגיליון של ${o.fromName} למייל. לאישור ההרשמה:\n${o.link}\n\nאם לא נרשמתם, אפשר להתעלם מהמייל הזה.\n`;
  const boundary = "nc_" + crypto.randomUUID().replace(/-/g, "");
  const h = [
    `From: ${encWord(cleanHeader(o.fromName))} <${o.fromEmail}>`,
    `To: <${o.to}>`,
    ...(o.replyTo ? [`Reply-To: <${o.replyTo}>`] : []),
    `Subject: ${encWord(cleanHeader("אישור הרשמה לגיליון של " + o.fromName))}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const body =
    `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64str(text))}` +
    `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64str(html))}` +
    `--${boundary}--\r\n`;
  return h.join("\r\n") + "\r\n\r\n" + body;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = new URL(req.url);
    const a = url.searchParams.get("a") || "";
    const t = (url.searchParams.get("t") || "").trim();
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    async function baseUrl() {
      const { data } = await admin.from("settings").select("value").eq("key", "app_base_url").maybeSingle();
      const b = String(data?.value || "").replace(/\/$/, "");
      return /^https:\/\//.test(b) ? b : "";
    }

    // ---------- התראות מאמזון (SNS): מיילים שחזרו ותלונות ----------
    if (a === "sns" && req.method === "POST") {
      const want = (await hmacHex(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, "newsletter-sns")).slice(0, 32);
      if (!sameStr(String(url.searchParams.get("k") || ""), want)) return json({ ok: false, error: "bad-key" }, 403);
      const msg = JSON.parse(await req.text() || "{}");
      if (msg.Type === "SubscriptionConfirmation") {
        let u: URL | null = null;
        try { u = new URL(String(msg.SubscribeURL || "")); } catch (_e) { u = null; }
        if (!u || u.protocol !== "https:" || !/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)) return json({ ok: false, error: "bad-subscribe-url" }, 400);
        const r = await fetch(u.toString());
        return json({ ok: r.ok });
      }
      if (msg.Type !== "Notification") return json({ ok: true, ignored: true });
      let m: Record<string, any> = {};
      try { m = JSON.parse(String(msg.Message || "{}")); } catch (_e) { return json({ ok: true, ignored: true }); }
      const kind = String(m.notificationType || m.eventType || "");
      let emails: string[] = [];
      let patch: Record<string, unknown> | null = null;
      if (kind === "Bounce" && m.bounce?.bounceType === "Permanent") {
        emails = (m.bounce.bouncedRecipients || []).map((r: { emailAddress?: string }) => String(r.emailAddress || ""));
        patch = { status: "bounced" };
      } else if (kind === "Complaint") {
        emails = (m.complaint?.complainedRecipients || []).map((r: { emailAddress?: string }) => String(r.emailAddress || ""));
        patch = { status: "unsubscribed", unsubscribed_at: new Date().toISOString() };
      }
      let changed = 0;
      for (const e of emails.map((x) => x.replace(/^.*<|>.*$/g, "").trim()).filter(isEmail)) {
        const { data } = await admin.from("newsletter_subscribers").update(patch!).ilike("email", likeExact(e)).in("status", ["active", "pending"]).select("id");
        changed += (data || []).length;
      }
      return json({ ok: true, kind, changed });
    }

    // ---------- הרשמה עצמית ----------
    if (a === "subscribe" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const email = String(b?.email || "").trim();
      const name = String(b?.name || "").trim().slice(0, 80);
      if (b?.website) return json({ ok: true }); // מלכודת בוטים: שדה מוסתר שאדם לא ממלא
      if (!isEmail(email)) return json({ ok: false, error: "bad-email" }, 400);
      const { data: setRows } = await admin.from("settings").select("key,value").in("key", ["newsletter_from_email", "newsletter_from_name", "newsletter_reply_to"]);
      const st: Record<string, string> = {};
      (setRows || []).forEach((r: { key: string; value: string }) => (st[r.key] = r.value ?? ""));
      const fromEmail = String(st.newsletter_from_email || "").trim();
      const keyId = Deno.env.get("AWS_SES_ACCESS_KEY_ID") || "";
      const secret = Deno.env.get("AWS_SES_SECRET_ACCESS_KEY") || "";
      const site = await baseUrl();
      if (!isEmail(fromEmail) || !keyId || !secret || !site) return json({ ok: false, error: "not-ready" }, 503);
      const hourAgo = new Date(Date.now() - 3600_000).toISOString();
      const { count: recent } = await admin.from("newsletter_subscribers").select("id", { count: "exact", head: true })
        .eq("status", "pending").gte("created_at", hourAgo);
      if ((recent || 0) >= SIGNUPS_PER_HOUR) return json({ ok: false, error: "busy" }, 429);

      const { data: ex } = await admin.from("newsletter_subscribers").select("id,status,unsub_token,created_at,name").ilike("email", likeExact(email)).maybeSingle();
      let token = "";
      if (!ex) {
        const { data: ins, error } = await admin.from("newsletter_subscribers")
          .insert({ email, name: name || null, status: "pending", source: "signup" }).select("unsub_token").single();
        if (error) return json({ ok: true }); // מרוץ על אותה כתובת — כאילו נשלח
        token = ins.unsub_token;
      } else if (ex.status === "active" || ex.status === "bounced") {
        return json({ ok: true }); // כבר ברשימה, או כתובת שחוזרת — בלי מייל נוסף
      } else {
        // pending: מייל אישור חוזר רק אחרי שעה. unsubscribed: הרשמה מחדש עם אישור.
        if (ex.status === "pending" && ex.created_at > hourAgo) return json({ ok: true });
        await admin.from("newsletter_subscribers").update({ status: "pending", created_at: new Date().toISOString(), name: name || ex.name || null }).eq("id", ex.id);
        token = ex.unsub_token;
      }
      const region = Deno.env.get("AWS_SES_REGION") || "eu-central-1";
      const aws = new AwsClient({ accessKeyId: keyId, secretAccessKey: secret, region, service: "ses" });
      const raw = confirmMail({
        fromEmail, fromName: String(st.newsletter_from_name || "").trim() || PAPER, to: email,
        replyTo: isEmail(st.newsletter_reply_to) ? String(st.newsletter_reply_to).trim() : "",
        link: `${site}/portal/subscribe.html?c=${token}`,
      });
      const r = await aws.fetch(`https://email.${region}.amazonaws.com/v2/email/outbound-emails`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ FromEmailAddress: fromEmail, Destination: { ToAddresses: [email] }, Content: { Raw: { Data: b64str(raw) } } }),
      });
      if (!r.ok) {
        console.error("confirm mail failed", r.status, (await r.text()).slice(0, 300));
        return json({ ok: false, error: "send-failed" }, 502);
      }
      return json({ ok: true });
    }

    if (!UUID.test(t)) return json({ ok: false, error: "bad-token" }, 400);

    // ---------- אישור הרשמה ----------
    if (a === "confirm" && req.method === "POST") {
      if (t === ZERO) return json({ ok: false, error: "not-found" }, 404);
      const { data: sub } = await admin.from("newsletter_subscribers").select("id,status").eq("unsub_token", t).maybeSingle();
      if (!sub) return json({ ok: false, error: "not-found" }, 404);
      if (sub.status === "pending") {
        await admin.from("newsletter_subscribers").update({ status: "active", unsubscribed_at: null, created_at: new Date().toISOString() }).eq("id", sub.id);
        return json({ ok: true, status: "active" });
      }
      return json({ ok: true, status: sub.status });
    }

    // ---------- הסרה / ביטול הסרה ----------
    if (a === "unsub" || a === "resub") {
      if (req.method === "GET") {
        const b = await baseUrl();
        if (!b) return json({ ok: false, error: "no-site" }, 400);
        return Response.redirect(`${b}/portal/unsubscribe.html?t=${t}`, 302);
      }
      if (t === ZERO) return json({ ok: true, test: true });
      const { data: sub } = await admin.from("newsletter_subscribers").select("id,status").eq("unsub_token", t).maybeSingle();
      if (!sub) return json({ ok: false, error: "not-found" }, 404);
      if (a === "unsub") {
        if (sub.status !== "unsubscribed") {
          await admin.from("newsletter_subscribers").update({ status: "unsubscribed", unsubscribed_at: new Date().toISOString() }).eq("id", sub.id);
        }
        return json({ ok: true, status: "unsubscribed" });
      }
      // resub: רק מי שהסיר את עצמו (לא מי שסומן bounced)
      if (sub.status === "unsubscribed") {
        await admin.from("newsletter_subscribers").update({ status: "active", unsubscribed_at: null }).eq("id", sub.id);
      }
      return json({ ok: true, status: sub.status === "bounced" ? "bounced" : "active" });
    }

    // ---------- קריאת הגיליון ----------
    if (a === "view" && req.method === "GET") {
      const issueId = Number(url.searchParams.get("i") || 0);
      if (!issueId) return json({ ok: false, error: "bad-issue" }, 400);
      if (t === ZERO) return json({ ok: false, error: "not-found" }, 404);
      const { data: sub } = await admin.from("newsletter_subscribers").select("id").eq("unsub_token", t).maybeSingle();
      if (!sub) return json({ ok: false, error: "not-found" }, 404);
      const subId: number = sub.id;
      const { data: issue } = await admin.from("issues").select("id,pdf_path").eq("id", issueId).maybeSingle();
      if (!issue?.pdf_path) return json({ ok: false, error: "no-pdf" }, 404);
      // מנוי אמיתי: רק גיליון שבאמת נשלח אליו
      {
        const { data: row } = await admin.from("newsletter_sends").select("id,clicked_at").eq("issue_id", issueId).eq("subscriber_id", subId).maybeSingle();
        if (!row) return json({ ok: false, error: "not-sent" }, 404);
        if (!row.clicked_at) await admin.from("newsletter_sends").update({ clicked_at: new Date().toISOString() }).eq("id", row.id);
      }
      const { data: s } = await admin.storage.from("issues-archive").createSignedUrl(issue.pdf_path, 60 * 60 * 6);
      if (!s?.signedUrl) return json({ ok: false, error: "sign-failed" }, 500);
      return Response.redirect(s.signedUrl, 302);
    }

    return json({ ok: false, error: "unknown-action" }, 400);
  } catch (e) {
    return json({ ok: false, error: String(e) }, 500);
  }
});
