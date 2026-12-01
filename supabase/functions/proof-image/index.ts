// ============================================================
// proof-image — תמונת העיצוב בדף האישור של הלקוח (approve/)
// ------------------------------------------------------------
// הלקוח לא מחובר למערכת, ולמשתמש אנונימי אין גישה לדלי ad-files.
// הפונקציה מקבלת את טוקן הפרוף מהקישור האישי ({t}) ומחזירה קישור
// חתום קצר-מועד (שעה) לקובץ העיצוב האחרון של אותה מודעה —
// רק כשהמודעה עדיין ממתינה לאישור (status='proof'). בלי הטוקן הנכון
// אין תשובה. verify_jwt=false (הלקוח שולח רק את מפתח ה-anon).
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const token = String(body?.t || '');
    if (!UUID.test(token)) return json({ ok: false, error: 'bad-token' }, 400);
    const svc = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
    const { data: ad } = await svc.from('ads').select('id,status').eq('proof_token', token).limit(1).maybeSingle();
    if (!ad || ad.status !== 'proof') return json({ ok: false, error: 'not-pending' }, 404);
    const { data: f } = await svc.from('ad_files').select('storage_path,file_name').eq('ad_id', ad.id).eq('kind', 'design')
      .order('created_at', { ascending: false }).limit(1);
    if (!f?.length) return json({ ok: false, error: 'no-design' }, 404);
    const path = f[0].storage_path;
    const { data: s, error } = await svc.storage.from('ad-files').createSignedUrl(path, 3600);
    if (error || !s?.signedUrl) return json({ ok: false, error: 'sign-failed' }, 500);
    const ext = (String(f[0].file_name || path).split('.').pop() || '').toLowerCase();
    const kind = ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext) ? 'image' : ext === 'pdf' ? 'pdf' : 'file';
    return json({ ok: true, url: s.signedUrl, kind });
  } catch (e) {
    return json({ ok: false, error: String(e?.message || e) }, 500);
  }
});
