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
// פונקציות Supabase לא מגישות HTML, ולכן הדף עצמו יושב באתר.
// טוקן אפס (מייל בדיקה) לא מוריד אף אחד ולא פותח גיליון (במייל הבדיקה הקישור חתום ישירות).
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO = "00000000-0000-0000-0000-000000000000";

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

    if (!UUID.test(t)) return json({ ok: false, error: "bad-token" }, 400);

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
