// extract-advertisers — זיהוי מפרסמים בעמוד של עיתון/מגזין/עלון (Claude Vision)
// הדפדפן (js/prospects.js) ממיר כל עמוד PDF לתמונה ושולח עמוד אחד בכל קריאה —
// כך אין מגבלת עמודים ואין חשש מ-timeout. הפונקציה רק מזהה ומחזירה JSON;
// לא כותבת לטבלאות. מנהל וסוכנים. הסוד ANTHROPIC_API_KEY משותף עם parse-entry.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

const API_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
// Haiku (18.11.2026, חיסכון בקרדיט): הסריקה שולחת עמוד-עמוד, וקובץ של 160+ עמודים
// על Sonnet יקר. PROSPECT_MODEL גובר (למשל claude-sonnet-5-5 אם האיכות לא מספיקה).
// בכוונה בלי נפילה ל-INVOICE_PARSE_MODEL — שלא תחזיר את הסריקה למודל היקר בשקט.
const MODEL = Deno.env.get('PROSPECT_MODEL') || 'claude-haiku-5-5';
const MAX_IMAGE_B64 = 7_000_000; // ~5MB תמונה

const SIZES = ['full', 'half', 'third', 'quarter', 'eighth', 'strip', 'small', 'classified'];
const KINDS = ['business', 'editorial', 'own_house', 'public_notice', 'personal', 'other'];
const FITS = ['local', 'serves_area', 'online_national', 'far'];

function buildSystem(paperName: string, region: string, contentRules: string, excludeFields: string[] = []) {
  return `אתה עוזר מכירות של המקומון "${paperName}". האזור שהעיתון משרת: ${region}.
תקבל תמונה של עמוד אחד מעיתון, מגזין או עלון. תפקידך לזהות כל מודעה בעמוד ולחלץ את פרטי המפרסם,
כדי שנוכל להציע לו לפרסם אצלנו. החזר JSON בלבד — בלי טקסט נוסף ובלי גדרות קוד.

מבנה הפלט (בדיוק):
{
  "ads": [
    {
      "business_name": "string",
      "phone": "string | null",
      "phone2": "string | null",
      "email": "string | null",
      "website": "string | null",
      "field": "תחום העסק בעברית, 1-3 מילים",
      "location": "יישוב/כתובת העסק אם מופיע | null",
      "service_area": "אזור השירות אם מצוין (למשל 'כל השומרון', 'משלוחים לכל הארץ') | null",
      "is_online": boolean,
      "size": "${SIZES.join(' | ')}",
      "bbox": [x0, y0, x1, y1],
      "kind": "${KINDS.join(' | ')}",
      "region_fit": "${FITS.join(' | ')}",
      "content_ok": boolean,
      "content_reason": "string | null",
      "summary": "מה המודעה מציעה, עד 12 מילים"
    }
  ]
}

הנחיות:
- מודעה = כל השטח הפרסומי של מפרסם אחד. פריט אחד לכל מפרסם בעמוד — לא לכל מוצר.
  מודעה של חנות/עסק בנויה לעיתים מכמה קוביות, מבצעים, מוצרים ומחירים (למשל "מכנסיים 65 ש\"ח", "חולצות 100 ש\"ח") ולוגו/טלפון במקום אחר באותה מסגרת — כל אלה מודעה אחת של אותו עסק: החזר פריט אחד שה-bbox שלו מקיף את כל השטח, והפרטים (טלפון, כתובת) נלקחים מכל חלקי המודעה.
  לעולם אל תחזיר מוצר, מבצע או כותרת כפריט נפרד. פריט נפרד רק כשמדובר בעסק אחר (שם אחר / טלפון אחר).
- business_name = שם העסק או המותג (מהלוגו / החתימה / פרטי הקשר), לא שם של מוצר או מבצע. אם לא מופיע שם עסק — השתמש בשם החנות כפי שהוא מופיע; אם אין שום זהות לעסק — אל תחזיר את הפריט.
- מודעות לוח קטנות (מודעה מילולית קצרה) — כל אחת פריט נפרד.
- bbox: מיקום המודעה בעמוד כשברים בין 0 ל-1 ביחס לרוחב ולגובה התמונה (x0,y0 = פינה שמאלית-עליונה, x1,y1 = ימנית-תחתונה). היה מדויק — לפי זה חותכים את צילום המודעה. כלול את כל המודעה עם שוליים קטנים.
- size: לפי החלק היחסי מהעמוד — full=עמוד שלם, half=חצי, third=שליש, quarter=רבע, eighth=שמינית, strip=רצועה/סטריפ, small=קטנה ממש, classified=מודעת לוח מילולית.
- kind: business=מודעה של עסק/נותן שירות/מוסד שמוכר משהו (זה מה שאנחנו מחפשים) · editorial=כתבה/תוכן מערכתי · own_house=מודעה של העיתון עצמו (מנויים, "פרסמו אצלנו") · public_notice=הודעה רשמית של מועצה/רשות, מכרז, הודעת אבל/מזל טוב · personal=מודעה פרטית של אדם (דירה להשכרה, מכירת חפץ יד שנייה) · other.
- טלפונים: העתק בדיוק כפי שמופיעים (ספרות ומקפים). אם יש כמה — הראשי ב-phone והשני ב-phone2. אל תמציא מספר.
- is_online=true כשהעסק מוכר/משרת אונליין או בכל הארץ (אתר, משלוחים ארציים, שירות מקוון).
- region_fit: local=העסק נמצא באזור שלנו · serves_area=נמצא מחוץ לאזור אבל מגיע/משרת אותו (או אזור רחב שכולל אותו) · online_national=עסק אונליין/ארצי שרלוונטי לכל אחד · far=עסק מקומי של אזור אחר שלא מגיע אלינו.
  כשאין מידע על מיקום: online_national רק אם יש אתר, משלוחים ארציים או רשת סניפים; נותן שירות מקומי (אינסטלציה, חשמלאי, הובלות, שיפוצים, צבע, ניקיון, גן/מעון, שיעורים פרטיים, נהיגה, קוסמטיקה, השכרת ציוד לאירועים וכד') — far, כי הוא משרת את היישוב שבו העיתון המקורי מופץ; אחרת serves_area.
- content_ok: האם המודעה מתאימה לאופי העיתון שלנו. ${contentRules}
  content_ok=false רק כשהמודעה ברורה שאינה מתאימה, ואז content_reason קצר.${excludeFields.length ? `
- תחומים שהעורך סימן כלא רלוונטיים: ${excludeFields.join(' · ')}.
  עסק שהתחום שלו אחד מאלה או קרוב אליו מאוד → content_ok=false, content_reason="תחום שסומן לא רלוונטי".` : ''}
- שדה שאינו מופיע → null. אל תנחש פרטי קשר.
- אם אין בעמוד אף מודעה → {"ads": []}.`;
}

function extractJson(text: unknown) {
  let t = String(text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s === -1 || e <= s) return null;
  try { return JSON.parse(t.slice(s, e + 1)); } catch (_) { return salvageAds(t); }
}

/* תשובה שנקטעה באמצע (עמוד צפוף שחרג ממגבלת האורך) — מצילים את כל המודעות
   שהושלמו במלואן, במקום לזרוק את כל העמוד */
function salvageAds(t: string) {
  const k = t.indexOf('"ads"'); if (k === -1) return null;
  const a = t.indexOf('[', k); if (a === -1) return null;
  const ads: unknown[] = [];
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = a + 1; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') { depth--; if (depth === 0 && start !== -1) { try { ads.push(JSON.parse(t.slice(start, i + 1))); } catch (_) { } start = -1; } }
    else if (ch === ']' && depth === 0) break;
  }
  return ads.length ? { ads, truncated: true } : null;
}
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
const clamp01 = (n: unknown) => Math.max(0, Math.min(1, Number(n) || 0));

function normalizeAd(a: any) {
  if (!a || typeof a !== 'object') return null;
  const name = str(a.business_name);
  if (!name) return null;
  let bbox = Array.isArray(a.bbox) && a.bbox.length === 4 ? a.bbox.map(clamp01) : null;
  if (bbox) {
    const [x0, y0, x1, y1] = bbox;
    bbox = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    if (bbox[2] - bbox[0] < 0.01 || bbox[3] - bbox[1] < 0.01) bbox = null;
  }
  return {
    business_name: name,
    phone: str(a.phone), phone2: str(a.phone2), email: str(a.email), website: str(a.website),
    field: str(a.field), location: str(a.location), service_area: str(a.service_area),
    is_online: a.is_online === true,
    size: SIZES.includes(a.size) ? a.size : 'small',
    bbox,
    kind: KINDS.includes(a.kind) ? a.kind : 'other',
    region_fit: FITS.includes(a.region_fit) ? a.region_fit : 'serves_area',
    content_ok: a.content_ok !== false,
    content_reason: str(a.content_reason),
    summary: str(a.summary)
  };
}

/* רשת ביטחון: אם המודל בכל זאת פיצל מפרסם אחד לכמה פריטים באותו עמוד —
   מאחדים פריטים עם אותו טלפון או אותו שם (bbox מאוחד, הגודל הגדול, פרטים משלימים) */
const SIZE_RANK: Record<string, number> = { full: 7, half: 6, third: 5, quarter: 4, eighth: 3, strip: 3, small: 2, classified: 1 };
function nameKey(n: string) { return n.toLowerCase().replace(/['"׳״`.,\-–_()!?:]/g, ' ').replace(/\s+/g, ' ').trim(); }
function mergeSameAdvertiser(ads: any[]) {
  const out: any[] = [];
  for (const a of ads) {
    const ph = [a.phone, a.phone2].map((p: string | null) => String(p || '').replace(/\D/g, '').slice(-9)).filter((k: string) => k.length >= 7);
    const nk = nameKey(a.business_name);
    const hit = out.find((b) => b._nk === nk || ph.some((k: string) => b._ph.includes(k)));
    if (!hit) { out.push({ ...a, _nk: nk, _ph: ph }); continue; }
    for (const f of ['phone', 'phone2', 'email', 'website', 'field', 'location', 'service_area', 'summary']) if (!hit[f] && a[f]) hit[f] = a[f];
    if ((SIZE_RANK[a.size] || 0) > (SIZE_RANK[hit.size] || 0)) hit.size = a.size;
    if (a.bbox && hit.bbox) hit.bbox = [Math.min(hit.bbox[0], a.bbox[0]), Math.min(hit.bbox[1], a.bbox[1]), Math.max(hit.bbox[2], a.bbox[2]), Math.max(hit.bbox[3], a.bbox[3])];
    else if (a.bbox) hit.bbox = a.bbox;
    hit.is_online = hit.is_online || a.is_online;
    hit.content_ok = hit.content_ok && a.content_ok;
    hit._ph = [...new Set([...hit._ph, ...ph])];
  }
  return out.map(({ _nk, _ph, ...a }) => a);
}

/* שגיאת Anthropic → הודעה ברורה בעברית (במקום ה-JSON הטכני באנגלית) */
function aiErrHe(status: number, text: string): string | null {
  const t = String(text || '');
  if (/credit balance is too low/i.test(t)) return 'נגמר הקרדיט של שירות ה-AI (Anthropic) — צריך לטעון קרדיט בחשבון: console.anthropic.com ← Settings ← Billing';
  if (status === 401 || /invalid x-api-key|authentication_error/i.test(t)) return 'מפתח ה-AI ‏(ANTHROPIC_API_KEY) לא תקין או בוטל — צריך לעדכן אותו ב-Supabase';
  if (status === 429) return 'מגבלת קצב של שירות ה-AI (429) — נסה שוב בעוד דקה';
  if (status === 529 || /overloaded/i.test(t)) return 'שירות ה-AI עמוס כרגע (529) — נסה שוב בעוד כמה דקות';
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE);
    const body: any = await req.json().catch(() => ({}));

    // הרשאה: מנהל או סוכן פעיל
    const caller = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
    const { data: { user } } = await caller.auth.getUser();
    if (!user) return json({ error: 'לא מזוהה' }, 401);
    const { data: prof } = await svc.from('profiles').select('role,active').eq('id', user.id).single();
    if (!prof || !prof.active || (prof.role !== 'admin' && prof.role !== 'sales')) return json({ error: 'אין הרשאה' }, 403);

    if (!API_KEY) return json({ error: 'ANTHROPIC_API_KEY לא הוגדר ב-Supabase' }, 500);
    if (body.probe) return json({ probe: true, ok: true });

    const image = String(body.image_b64 || '');
    const mediaType = body.media_type === 'image/png' ? 'image/png' : 'image/jpeg';
    if (!image) return json({ error: 'לא התקבלה תמונת עמוד' }, 400);
    if (image.length > MAX_IMAGE_B64) return json({ error: 'תמונת העמוד גדולה מדי' }, 413);

    const paperName = str(body.paper_name) || '@@PAPER_NAME@@';
    const region = str(body.region) || paperName;
    // תחומים שהעורך פוסל (נלמד מ"לא רלוונטי" + רשימה ידנית) — עד 80 פריטים קצרים
    const excludeFields = (Array.isArray(body.exclude_fields) ? body.exclude_fields : [])
      .map((x) => (str(x) || '').slice(0, 40)).filter(Boolean).slice(0, 80);
    const contentRules = str(body.content_rules) ||
      'העיתון קהילתי-משפחתי ושמרני: מודעה שאינה צנועה, או שתוכנה לא הולם קהל משפחתי ושמרני — content_ok=false.';

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 16000,
        // חילוץ פשוט — מאמץ נמוך (פחות טוקני חשיבה)
        output_config: { effort: 'low' },
        // ההוראות זהות בכל עמודי הקובץ → נשמרות במטמון: מחיר מלא פעם אחת,
        // ובשאר העמודים (בתוך 5 דקות) קריאה מהמטמון בעלות זעירה
        system: [{ type: 'text', text: buildSystem(paperName, region, contentRules, excludeFields), cache_control: { type: 'ephemeral' } }],
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: image } },
            { type: 'text', text: 'זהה את כל המודעות בעמוד הזה והחזר JSON בלבד.' }
          ]
        }]
      })
    });
    const rText = await r.text();
    if (!r.ok) return json({ error: aiErrHe(r.status, rText) || 'שגיאת זיהוי (' + r.status + ')', detail: rText.slice(0, 300) }, 502);
    let resp: any; try { resp = JSON.parse(rText); } catch (_) { resp = {}; }
    if (resp.stop_reason === 'refusal') return json({ error: 'שירות ה-AI סירב לעבד את העמוד הזה' }, 422);
    const content = (resp.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
    const raw = extractJson(content);
    if (!raw || !Array.isArray(raw.ads)) return json({ error: 'הזיהוי לא החזיר JSON תקין' }, 422);
    const ads = mergeSameAdvertiser(raw.ads.map(normalizeAd).filter(Boolean));
    return json({ ok: true, ads, truncated: !!raw.truncated || resp.stop_reason === 'max_tokens', usage: resp.usage || null });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
