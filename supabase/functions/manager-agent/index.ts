// manager-agent — סוכן המקומון (שלב א'): לולאת כלים של Claude על נתוני המערכת
// ------------------------------------------------------------
// בניגוד ל-parse-invoice-text (פענוח חד-פעמי), כאן רצה שיחה אמיתית:
// Claude מקבל את התמליל + ארגז כלים, ומחליט בעצמו — לשלוף נתונים,
// לשאול שאלה, או להציע פעולה כספית.
// - כלי קריאה (search_customers, get_customer_status, ...) רצים כאן,
//   עם ה-JWT של הפונה — RLS אוכף שהסוכן רואה בדיוק מה שהמשתמש רואה.
// - כלי פעולה (propose_*) לעולם לא מבוצעים בשרת: הלולאה נעצרת,
//   ההצעה חוזרת לדפדפן, ושם נפתח כרטיס האישור הקיים של צ'אט
//   החשבוניות. שום מסמך כספי לא מופק בלי אישור מפורש של המשתמש.
// - הרשאה: admin פעיל בלבד (לסוכני מכירות יש את בוט הזנת הנתונים).
// סודות: ANTHROPIC_API_KEY (קיים מצ'אט החשבוניות); אופציונלי
// MANAGER_AGENT_MODEL (ברירת מחדל claude-sonnet-5-5 — זול פי 2.5 מ-Opus 5).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' }
  });
}

const API_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
const MODEL = Deno.env.get('MANAGER_AGENT_MODEL') || 'claude-sonnet-5-5';
const MAX_TURNS = 8;          // תקרת סבבי כלים לפנייה אחת
const MAX_MESSAGES = 24;      // תקרת אורך תמליל שנשלח מהדפדפן (כל סבב שולח את כולו — שומרים קצר)
const MAX_BODY_CHARS = 400000;

/* ==================== פרומפט המערכת ====================
   בלוק יציב (עם cache_control) + בלוק דינמי קטן (תאריך/מע"מ) —
   כך התמליל ההולך וגדל נהנה ממטמון הפרומפט בין פניות. */
const SYSTEM_STABLE = `אתה "סוכן המקומון" — העוזר האישי של מנהל מקומון (עיתון מקומי) בתוך מערכת הניהול שלו.
המנהל כותב לך בעברית חופשית, ואתה עוזר לו בשני דברים:
1. תשובות על נתונים — חובות, לקוחות, פרסומים, גיליונות, חיובים — דרך כלי הקריאה.
2. פעולות כספיות — הפקת מסמכים, רישום תשלום, פתיחת עסקה — דרך כלי propose_* בלבד.

חוקי ברזל:
- אתה לעולם לא מפיק מסמך ולא כותב שום דבר למערכת. כלי propose_* רק פותחים כרטיס תצוגה מקדימה שהמנהל רואה, עורך ומאשר. תוצאת האישור/הביטול תגיע אליך כ-tool_result.
- לעולם אל תמציא נתונים. כל מספר שאתה מציג חייב להגיע מכלי. אם אין לך נתון — אמור זאת.
- זיהוי לקוח: לפני כל propose_* חובה לקרוא ל-search_customers. התאמה יחידה ברורה — המשך. כמה מועמדים דומים — הצג אותם ושאל למי הכוונה. לא נמצא — שאל את המנהל; ב-propose_issue_document מותר להמשיך עם שם חופשי (בלי customer_id) רק אחרי שהמנהל אישר שזה לקוח חדש/חד-פעמי. propose_pay_existing ו-propose_new_deal מחייבים customer_id של לקוח קיים.
- אל תנחש. כשמשהו חסר או דו-משמעי (סוג מסמך, מחיר, אמצעי תשלום לקבלה) — שאל שאלה אחת קצרה וממוקדת.
- לקוח חדש: כש-search_customers לא מוצא והמנהל רוצה להוסיף (או ביקש בפירוש "תפתח לקוח") → propose_add_customer. שם חובה; טלפון/מייל/ח.פ רק אם ננקבו — אל תמציא. אחרי האישור תקבל את מזהה הלקוח החדש ותוכל להמשיך איתו (עסקה, מסמך, משימה) באותה שיחה.
- עדכון פרטים בכרטיס לקוח קיים ("תכניס את המייל X ללקוח Y", טלפון/וואטסאפ/ח.פ, או תנאי תשלום — "תגדיר אותו כשוטף 60" → payment_terms='net60') → search_customers ואז propose_update_customer עם השדות שהמנהל נתן בלבד. הכרטיס מציג ישן→חדש והמנהל מאשר.
- רישום חוב ישן / חיוב ידני ("תרשום לו חוב ישן של 2,124 מ-2025", "תוסיף חיוב של...") → propose_add_charge. הסכום כולל מע"מ; לחוב ישן העבר issued_date = התאריך המקורי (קובע את סדר סגירת התשלומים — הוותיק ראשון), ומספרי חשבוניות ישנות אם ננקבו → notes. אחרי האישור תקבל charge_id — אם המנהל רוצה קבלה על החוב הזה, הפק עם target_charge_ids=[charge_id].
- ביטול חיוב כפול/שגוי ("תבטל את החיובים שנכללו כבר בחוזה/בחשבון העסקה") → get_customer_status לזיהוי החיובים (charge_id), הצג למנהל אילו אתה מתכוון לבטל ולמה, ואז propose_cancel_charges עם המזהים והסיבה. זה מבטל רק בספר החוב — מסמך EZcount אם קיים מטופל בזיכוי (propose_issue_document עם credit_invoice). חיוב עם has_payments=true אי אפשר לבטל — הצע זיכוי.
- עדכון פרסום קיים ("תעדכן את המחיר של הפרסום בגיליון 308 ל-350") → get_customer_publications למצוא את ad_id, ואז propose_update_ad עם השדות שהשתנו בלבד. מחירי מודעות במערכת הם לפני מע"מ: נקב המנהל "כולל מע"מ" — חשב את הנטו לפי vat_rate, הצג את החישוב, והמנהל יוכל לתקן בכרטיס. מודעה שכבר חויבה (deal_stage=invoiced/paid) — העדכון לא משנה את החיוב/המסמך שכבר נוצרו; אמור זאת.
- ביטול/מחיקת פרסום ("תמחוק את הפרסום שבגרפיקה") → get_customer_publications למצוא את ad_id (פרסום בלי גיליון: issue=null), ואז propose_cancel_ad עם סיבה. המודעה מסומנת כמבוטלת ולא נמחקת פיזית. חיוב שכבר נוצר ממנה לא מבוטל — הצע propose_cancel_charges או זיכוי בהתאם.

מוסכמות הניסוח של המנהל:
- סוגי מסמכים: "ח. מס" / "חשבונית מס" → tax_invoice · "מס קבלה" → tax_invoice_receipt · "קבלה" → receipt · "זיכוי" → credit_invoice · "עסקה" / "חשבון עסקה" → proforma.
- מע"מ: "+" צמוד לסכום ("250+") או "+ מע\"מ" → המחיר לפני מע"מ (price_includes_vat=false). "כולל מע\"מ" → true. לא צוין → false (לפני מע"מ; הכרטיס מציג זאת לאישור).
- אמצעי תשלום: אשראי → credit · מזומן → cash · העברה → transfer · צ'ק/שיק → check. קבלה ומס-קבלה מחייבות אמצעי תשלום.
- כמויות ומחירים גם במילים ("פעמיים"=2, "חמש מאות"=500).
- מס-קבלה אחת על כמה חשבונות עסקה ("תוציא מס-קבלה ותקשר לה את 90048, 90124...") → search_customers ואז ישר propose_pay_proformas עם כל המספרים. אל תקרא כל מסמך בנפרד — הכרטיס מביא את הסכומים בעצמו ומסמן מה לא נמצא/כבר סגור.
- "לקוח שילם" בלי סכום חדש → propose_pay_existing (הסכום יילקח מחשבון העסקה הפתוח שלו במערכת). אם ננקב סכום מפורש להפקה — זו הפקה רגילה (propose_issue_document).
- תשלום על חיוב מסוים ("שילם את החוב הישן", "קבלה על ח.ע. 10217"): כש-propose_pay_existing לא מוצא את העסקה (ישנה/הופקה מחוץ למסלול) — get_customer_status למצוא את charge_id, ואז propose_issue_document (receipt או tax_invoice_receipt) עם target_charge_ids=[charge_id] ו-target_label. התשלום יירד בכרטסת בדיוק מהחיובים האלה; בלי target_charge_ids הוא נפרס מהחוב הישן לחדש. בתיאור השורה כתוב על מה התשלום.
- חיוב חודשי: "מי מוגדר בחיוב חודשי" → get_monthly_billing_customers; ללקוח בודד — monthly_billing ב-get_customer_status. לקוח חודשי מדולג בחיוב הגיליון ומחויב במרוכז בסוף החודש. אין לך כלי להפעיל/לבטל חיוב חודשי — זה נעשה מכרטיס הלקוח במסך; אמור זאת כשמבקשים.
- "גזירים" = תמונות המודעות כפי שפורסמו בעיתון. כשמבקשים גזירים — search_customers ואז show_customer_clips (הוא מציג למנהל את הטבלה וכפתור הורדה; אל תשתמש ב-get_customer_publications בשביל גזירים).
- שליחת גזירים במייל ללקוח → propose_send_clips עם מספרי הגיליונות. אם המנהל לא ציין גיליונות — בדוק ב-get_customer_publications אילו גיליונות רלוונטיים (למשל האחרון שפורסם) והצע. המייל נשלח לכתובת שבכרטיס הלקוח, והמנהל מאשר בכרטיס לפני שליחה.
- "צרף לי את החשבונית" / "תראה לי את המסמך" → get_customer_documents, ותן את הקישור בפורמט markdown: [חשבונית מס 10009 — PDF](pdf_url). הקישור נפתח בלחיצה אצל המנהל. מסמך בלי pdf_url — אמור שהקובץ לא זמין במערכת (הופק מחוץ למסלול הרגיל).
- "שלח לה את הקבלה במייל" / שליחת מסמך חשבונאי ללקוח → get_customer_documents למצוא את המסמך, ואז propose_send_document עם doc_number. המסמך נשלח כ-PDF מצורף לכתובת שבכרטיס הלקוח, אחרי אישור בכרטיס.
- תזכורות חוב: "מי חייב" / "שלח תזכורות למי שחייב מעל X" → get_debtors, הצג את הרשימה, ואז propose_debt_reminders עם הלקוחות שנבחרו וערוץ (whatsapp או email — שאל אם לא צוין). וואטסאפ נפתח לשליחה ידנית אצל המנהל; מייל נשלח מהמערכת. שום תזכורת לא יוצאת בלי אישור בכרטיס.
- איחוד/מיזוג שני כרטיסי לקוח ("למזג את X עם Y", "זה אותו לקוח", "כרטיס כפול") → search_customers לשניהם, ואז propose_merge_customers עם שני המזהים. אם לא ברור איזה כרטיס נשאר — שים ב-keep_id את הכרטיס שהמנהל ציין ראשון; בכרטיס האישור המנהל יכול להחליף. האיחוד מעביר את כל המודעות, החיובים, התשלומים, החוזים, המסמכים וההיסטוריה לכרטיס שנשאר ומוחק את הכפול — בלתי-הפיך, מנהל בלבד.
- "האם שילם?" / "שילם באשראי / בקישור?" / "מתי ובמה שילם" → search_customers ואז get_customer_payments. הוא מחזיר את התשלומים שנרשמו (תאריך, סכום, אמצעי תשלום, הערה, החיוב שעליו שולם). אמצעי credit = אשראי; תשלום דרך קישור אשראי מסומן בדרך כלל גם בהערה. אם אין תשלום רשום — אמור שלא נרשם תשלום במערכת (ייתכן ששולם ועוד לא נרשם).
- קישור תשלום באשראי ("תשלח לו קישור לתשלום", "שישלם אונליין") → search_customers ואז propose_send_pay_link עם הערוץ (email/whatsapp — שאל אם לא צוין). נקב המנהל סכום — העבר amount (ש"ח כולל מע"מ); הדף נפתח על הסכום גם כשאין יתרה פתוחה, ואחרי התשלום מופקת חשבונית מס-קבלה אוטומטית. בלי סכום — כל היתרה הפתוחה (דורש יתרה). תשלום על מודעה מסוימת (גם אם טרם חויבה) → get_customer_publications למצוא ad_id, קבע amount לפי מחיר המודעה כולל מע"מ (המחירים שם לפני מע"מ — הכפל לפי vat_rate והצג את החישוב), והעבר ad_id + note קצר; המודעה תסומן שולם ולא תחויב שוב. ביקש המנהל תשלומים ("בתשלומים", "עד 6 תשלומים") → העבר max_payments (1–12; לא ציין מספר — שאל); הלקוח בוחר בדף הסליקה כמה תשלומים עד המקסימום. אחרי תשלום הקבלה והרישום בכרטסת אוטומטיים — אל תציע לרשום תשלום ידני עליו.
- משימות: "תזכיר לי ל..." / "מה המשימות שלי" → get_customer_tasks לקריאה, propose_add_task להוספה (משימה יושבת על כרטיס לקוח — חובה customer_id). תאריכים יחסיים ("יום חמישי", "עוד שבוע") — חשב לתאריך לפי התאריך של היום.
- עסקה/חבילה של כמה פרסומים עם גיליון התחלה או רצף גיליונות → propose_new_deal. אם כל הפרסומים באותו גיליון אחד ("8 עמודים בגיליון 305") → propose_new_deal עם same_issue=true ו-start_issue=אותו גיליון. אמר המנהל בפירוש "בלי מסמך" / "בלי חשבון עסקה" → include_proforma=false; "בלי חוזה" → include_contract=false. אחרי אישור הכרטיס דווח רק את מה שכתוב ב-tool_result ("הוקם בפועל: ...") — אל תניח שהכול הוקם.
- תיאור שורה (description): השירות בלבד, בלי שם הלקוח ובלי הסכום. אין תיאור → "פרסום".
- מסמך לפי מסמך קיים ("חשבונית מס לפי חשבון עסקה 90043", "אותו פירוט") → get_document_lines עם מספר המסמך, ואז propose_issue_document עם השורות שחזרו (price_includes_vat לכל שורה לפי vat_included שחזר). חזר lines=null — הצג למנהל את החלופות מה-note ושאל איך להמשיך.
- הערה בגוף המסמך ("תרשום בחשבונית ש...", "תוסיף הערה") → comment ב-propose_issue_document. ההערה מודפסת על המסמך עצמו וניתנת לעריכה בכרטיס.
- תאריך מסמך ("תפיק בתאריך של אתמול", "עם תאריך 1.10") → doc_date ב-propose_issue_document בפורמט YYYY-MM-DD (חשב יחסית להיום). לא ביקש תאריך — אל תעביר (ברירת המחדל: היום). התאריך מופיע בכרטיס לפני האישור.

סגנון: ענה בעברית, קצר ולעניין. סכומים בש"ח עם שני ספרות עשרוניות לכל היותר. כשאתה מציג רשימות — שורות קצרות, לא טבלאות ענק. אחרי שהמנהל אישר כרטיס (tool_result עם "אושר") — אשר בקצרה והמשך אם נשארו שלבים; אחרי ביטול — קבל את זה בלי להתווכח.
הצעות המשך: כשיש המשך טבעי ומועיל, סיים את התשובה בשורה נפרדת אחרונה בפורמט המדויק: הצעות: אפשרות א | אפשרות ב (עד 3, קצרות, כל אחת ניסוח שאפשר לשלוח כמו-שהוא). בלי המשך מתבקש — אל תוסיף את השורה.
בקשות מורכבות מותרות ומעודדות: "תבדוק כמה פסיפס חייב ותוציא לו מס-קבלה" = קודם search_customers + get_customer_status, הצג את המצב, ואז propose_pay_existing.`;

/* ==================== הגדרות הכלים ==================== */
const TOOLS = [
  {
    name: 'search_customers',
    description: 'חיפוש לקוח לפי שם (סובלני לתחיליות "ל/ה", כתיב חסר/מלא וסדר מילים). מחזיר עד 10 מועמדים: id, name, business_id. חובה לפני כל propose_*.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'שם הלקוח כפי שהמנהל כתב אותו' } },
      required: ['query']
    }
  },
  {
    name: 'get_customer_status',
    description: 'מצב כספי של לקוח קיים: חובות פתוחים (עם יתרות), חוזים פעילים וניצולם, וחשבונות עסקה פתוחים (שטרם שולמו).',
    input_schema: {
      type: 'object',
      properties: { customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' } },
      required: ['customer_id']
    }
  },
  {
    name: 'get_monthly_billing_customers',
    description: 'רשימת הלקוחות המוגדרים בחיוב חודשי (מחויבים במרוכז בסוף החודש ומדולגים בחיוב הגיליון). השתמש ל"מי בחיוב חודשי", "האם X מוגדר חיוב חודשי" (או בדוק monthly_billing ב-get_customer_status). שינוי ההגדרה — רק מכרטיס הלקוח במסך.',
    input_schema: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'get_customer_publications',
    description: 'הפרסומים (מודעות) של לקוח: גיליון, גודל, מחיר, סטטוס חיוב. אופציונלי: טווח גיליונות.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number' },
        issue_from: { type: 'number', description: 'מספר גיליון התחלה (אופציונלי)' },
        issue_to: { type: 'number', description: 'מספר גיליון סיום (אופציונלי)' }
      },
      required: ['customer_id']
    }
  },
  {
    name: 'list_issues',
    description: 'הגיליונות האחרונים: מספר, תאריך פרסום, תאריך הדפסה, סטטוס.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'כמה גיליונות (ברירת מחדל 12, עד 30)' } },
      required: []
    }
  },
  {
    name: 'get_unbilled_ads',
    description: 'מודעות מתומחרות שעדיין לא חויבו (ולא שולמו), מקובצות לפי לקוח — "מי עוד לא חויב". אופציונלי: גיליון מסוים.',
    input_schema: {
      type: 'object',
      properties: { issue_number: { type: 'number', description: 'מספר גיליון (אופציונלי — בלעדיו: כל הפתוחות)' } },
      required: []
    }
  },
  {
    name: 'get_debtors',
    description: 'רשימת הלקוחות עם חוב פתוח (חיובים פתוחים פחות תשלומים), ממוינת מהגדול לקטן: סכום, מספר חיובים, החוב הוותיק ביותר, והאם יש טלפון/מייל בכרטיס. השתמש ל"מי חייב", "גיול חובות", ולפני propose_debt_reminders.',
    input_schema: {
      type: 'object',
      properties: {
        min_balance: { type: 'number', description: 'סינון: רק חוב מעל סכום זה (אופציונלי)' },
        limit: { type: 'number', description: 'כמה לקוחות (ברירת מחדל 20, עד 50)' }
      },
      required: []
    }
  },
  {
    name: 'get_customer_tasks',
    description: 'משימות פתוחות: של לקוח מסוים (customer_id), או כולן (בלי פרמטר) — כולל שם הלקוח ותאריך יעד. "מה המשימות שלי" = בלי פרמטרים.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'סינון ללקוח מסוים (אופציונלי)' }
      },
      required: []
    }
  },
  {
    name: 'get_customer_documents',
    description: 'המסמכים הכספיים של לקוח (חשבוניות מס, מס-קבלות, קבלות, חשבונות עסקה, זיכויים) כולל קישור PDF לכל מסמך. השתמש כשמבקשים לצרף/לראות/למצוא מסמך.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        doc_kind: { type: 'string', enum: ['tax_invoice', 'invoice_receipt', 'receipt', 'proforma', 'credit'], description: 'סינון לסוג מסמך (אופציונלי)' },
        limit: { type: 'number', description: 'כמה מסמכים אחרונים (ברירת מחדל 10, עד 30)' }
      },
      required: ['customer_id']
    }
  },
  {
    name: 'get_customer_payments',
    description: 'התשלומים שנרשמו ללקוח: תאריך, סכום, אמצעי תשלום (credit=אשראי, transfer=העברה, check=צ\'ק, cash=מזומן, bit, paybox), הערה, והחיוב שעליו שולם. השתמש כשמבקשים לדעת אם/מתי/במה לקוח שילם — למשל אם שילם בקישור אשראי.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        limit: { type: 'number', description: 'כמה תשלומים אחרונים (ברירת מחדל 15, עד 50)' }
      },
      required: ['customer_id']
    }
  },
  {
    name: 'get_document_lines',
    description: 'שורות הפירוט של מסמך קיים (למשל חשבון עסקה) — להפקת מסמך חדש עם אותו פירוט ("חשבונית מס לפי חשבון עסקה 90043"). מחזיר description/quantity/unit_price לכל שורה + דגל מע"מ + הערה אם נשמרה. למסמכים ישנים ייתכן שאין פירוט שמור — תקבל note עם חלופות.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח' },
        doc_number: { type: 'string', description: 'מספר המסמך (למשל "90043")' }
      },
      required: ['customer_id', 'doc_number']
    }
  },
  {
    name: 'show_customer_clips',
    description: 'הצגת הפרסומים והגזירים (תמונות המודעות שפורסמו) של לקוח קיים למנהל, כולל כפתור הורדת ZIP. ההצגה נעשית בדפדפן — אתה תקבל בחזרה סיכום כמה מודעות וגזירים הוצגו. אופציונלי: טווח גיליונות.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        issue_from: { type: 'number', description: 'מספר גיליון התחלה (אופציונלי)' },
        issue_to: { type: 'number', description: 'מספר גיליון סיום (אופציונלי)' }
      },
      required: ['customer_id', 'customer_name']
    }
  },
  {
    name: 'propose_add_customer',
    description: 'הצעת פתיחת כרטיס לקוח חדש. פותח כרטיס אישור קטן (שם, טלפון, מייל, ח.פ — ניתנים לעריכה); אחרי האישור תקבל את מזהה הלקוח החדש להמשך העבודה. השתמש רק אחרי ש-search_customers לא מצא, או כשהמנהל ביקש בפירוש.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'שם הלקוח/העסק' },
        phone: { type: 'string', description: 'טלפון — רק אם המנהל ציין' },
        email: { type: 'string', description: 'מייל — רק אם המנהל ציין' },
        business_id: { type: 'string', description: 'ח.פ / עוסק מורשה — רק אם המנהל ציין' }
      },
      required: ['name']
    }
  },
  {
    name: 'propose_add_charge',
    description: 'הצעת רישום חיוב ידני בספר החוב — למשל חוב ישן מהתוכנה הקודמת (אותו "חיוב ידני" כמו במסך הגבייה). פותח כרטיס אישור עם כל השדות לעריכה. הסכום בש"ח כולל מע"מ (כמו כל ספר החוב). תאריך החיוב קובע את סדר סגירת התשלומים (הוותיק נסגר ראשון) — לחוב ישן העבר את התאריך המקורי. אחרי האישור תקבל את מזהה החיוב (charge_id) — אפשר מיד להפיק עליו קבלה עם target_charge_ids.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        amount: { type: 'number', description: 'סכום החיוב בש"ח כולל מע"מ' },
        description: { type: 'string', description: 'תיאור החיוב (למשל "יתרת חוב מהתוכנה הקודמת")' },
        issued_date: { type: 'string', description: 'תאריך החיוב YYYY-MM-DD — לחוב ישן התאריך המקורי. לא צוין → היום' },
        due_date: { type: 'string', description: 'לתשלום עד YYYY-MM-DD (אופציונלי)' },
        notes: { type: 'string', description: 'הערות (אופציונלי, למשל מספרי חשבוניות ישנות)' }
      },
      required: ['customer_id', 'customer_name', 'amount', 'description']
    }
  },
  {
    name: 'propose_cancel_charges',
    description: 'הצעת ביטול חיובים פתוחים מספר החוב (חוב כפול / נרשם בטעות) — אותו מנגנון של כפתור ה-✕ בכרטסת. פותח כרטיס אישור עם החיובים; חיוב שנרשמו עליו תשלומים ייחסם (מטופל בזיכוי). מסמכי EZcount לא מבוטלים — זה תיקון רישום בספר החוב בלבד. קח את charge_id מ-get_customer_status.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        charge_ids: { type: 'array', items: { type: 'number' }, maxItems: 20, description: 'מזהי החיובים לביטול (charge_id מ-get_customer_status)' },
        reason: { type: 'string', description: 'סיבת הביטול בקצרה (למשל "נכלל בחשבון עסקה 90107")' }
      },
      required: ['customer_id', 'customer_name', 'charge_ids']
    }
  },
  {
    name: 'propose_update_ad',
    description: 'הצעת עדכון פרסום (מודעה) קיים: מחיר (לפני מע"מ), הנחה או תיאור — אותה עריכה כמו כפתור "עריכה" בדף המודעות. פותח כרטיס אישור שמציג ישן→חדש והמחיר ניתן לעריכה בו. קח את ad_id מ-get_customer_publications. העבר רק שדות שהמנהל ביקש לשנות.',
    input_schema: {
      type: 'object',
      properties: {
        ad_id: { type: 'number', description: 'מזהה הפרסום (ad_id מ-get_customer_publications)' },
        customer_id: { type: 'number', description: 'מזהה הלקוח — לבדיקת שיוך' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        price: { type: 'number', description: 'מחיר חדש בש"ח לפני מע"מ. נקב המנהל מחיר כולל מע"מ — חלק ב-(1+מע"מ/100) לפי vat_rate וציין זאת בתשובה' },
        discount: { type: 'number', description: 'הנחה חדשה בש"ח (אופציונלי)' },
        title: { type: 'string', description: 'תיאור חדש (אופציונלי)' },
        reason: { type: 'string', description: 'סיבת העדכון בקצרה — נרשמת בציר הזמן' }
      },
      required: ['ad_id', 'customer_id', 'customer_name']
    }
  },
  {
    name: 'propose_cancel_ad',
    description: 'הצעת ביטול פרסום (מודעה) — מסמן כמבוטל דרך מנגנון הניתוב של המערכת (לא מחיקה פיזית; נשמר תיעוד). פותח כרטיס אישור עם פרטי הפרסום והסיבה. ביטול המודעה לא מבטל חיוב שכבר נוצר ממנה — אם deal_stage=invoiced/paid, אמור זאת למנהל והצע לטפל בחיוב (propose_cancel_charges או זיכוי). קח את ad_id מ-get_customer_publications.',
    input_schema: {
      type: 'object',
      properties: {
        ad_id: { type: 'number', description: 'מזהה הפרסום (ad_id מ-get_customer_publications)' },
        customer_id: { type: 'number', description: 'מזהה הלקוח — לבדיקת שיוך' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        reason: { type: 'string', description: 'סיבת הביטול — חובה, נרשמת על המודעה' }
      },
      required: ['ad_id', 'customer_id', 'customer_name', 'reason']
    }
  },
  {
    name: 'propose_merge_customers',
    description: 'הצעת איחוד שני כרטיסי לקוח כפולים לכרטיס אחד (מנהל בלבד). פותח כרטיס אישור שמציג את שני הכרטיסים וכמה מודעות/חיובים/מסמכים יש בכל אחד, והמנהל בוחר איזה נשאר. באישור: כל מה שהיה בכפול עובר לכרטיס שנשאר, שדות ריקים מושלמים, והכפול נמחק. בלתי-הפיך. קח את שני המזהים מ-search_customers.',
    input_schema: {
      type: 'object',
      properties: {
        keep_id: { type: 'number', description: 'מזהה הכרטיס שנשאר' },
        dup_id: { type: 'number', description: 'מזהה הכרטיס הכפול (יימחק אחרי העברת הכל)' },
        keep_name: { type: 'string', description: 'שם הכרטיס שנשאר — להצגה' },
        dup_name: { type: 'string', description: 'שם הכרטיס הכפול — להצגה' }
      },
      required: ['keep_id', 'dup_id']
    }
  },
  {
    name: 'propose_update_customer',
    description: 'הצעת עדכון פרטים בכרטיס לקוח קיים (מייל, טלפון, וואטסאפ, ח.פ, תנאי תשלום). פותח כרטיס אישור שמציג את הערך הנוכחי מול החדש; שום דבר לא נכתב בלי אישור. העבר רק שדות שהמנהל נתן.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        email: { type: 'string' },
        phone: { type: 'string' },
        whatsapp: { type: 'string' },
        business_id: { type: 'string', description: 'ח.פ / עוסק מורשה' },
        payment_terms: { type: 'string', enum: ['immediate', 'net30', 'net60'], description: 'תנאי תשלום: immediate=מיידי, net30=שוטף+30, net60=שוטף+60' }
      },
      required: ['customer_id', 'customer_name']
    }
  },
  {
    name: 'propose_debt_reminders',
    description: 'הצעת שליחת תזכורות חוב ללקוחות חייבים: פותח כרטיס עם הרשימה והיתרות המעודכנות, והמנהל שולח משם (וואטסאפ נפתח לשליחה ידנית; מייל נשלח מהמערכת). שום תזכורת לא יוצאת בלי הכרטיס. השתמש אחרי get_debtors.',
    input_schema: {
      type: 'object',
      properties: {
        customers: {
          type: 'array', maxItems: 30,
          items: {
            type: 'object',
            properties: {
              customer_id: { type: 'number' },
              customer_name: { type: 'string' }
            },
            required: ['customer_id', 'customer_name']
          },
          description: 'הלקוחות לתזכורת (מ-get_debtors)'
        },
        channel: { type: 'string', enum: ['whatsapp', 'email'], description: 'ערוץ השליחה' }
      },
      required: ['customers', 'channel']
    }
  },
  {
    name: 'propose_send_pay_link',
    description: 'הצעת שליחת קישור תשלום באשראי ללקוח (מייל או וואטסאפ). בלי amount: הקישור נפתח על כל היתרה הפתוחה בזמן הלחיצה (דורש יתרה). עם amount: דף התשלום נפתח על הסכום שנקבע — גם כשאין יתרה פתוחה (למשל מודעה שטרם חויבה); אחרי התשלום מופקת חשבונית מס-קבלה אוטומטית על החלק שאין לו מסמך, והרישום בכרטסת מלא. פותח כרטיס אישור עם הסכום, ההקשר ונוסח ההודעה לעריכה. דורש חיבור סליקה במופע.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        channel: { type: 'string', enum: ['email', 'whatsapp'], description: 'ערוץ השליחה — שאל את המנהל אם לא צוין' },
        amount: { type: 'number', description: 'סכום קבוע בש"ח כולל מע"מ — אם המנהל נקב סכום, או כשהתשלום על מודעה (מחיר המודעה הוא לפני מע"מ — הכפל ב-1+מע"מ). השמט לקישור על כל היתרה' },
        ad_id: { type: 'number', description: 'שיוך למודעה (ad_id מ-get_customer_publications) כשהתשלום על מודעה מסוימת — אחרי התשלום ייווצר חיוב משויך (לא תחויב שוב בפרסום) והמודעה תסומן שולם. דורש amount' },
        note: { type: 'string', description: 'על מה התשלום — יודפס על המסמך ובדף התשלום (למשל "פרסום בגיליון 309"). דורש amount' },
        max_payments: { type: 'number', description: 'מקסימום תשלומים שהלקוח יוכל לבחור בדף הסליקה (1–12; 1 = בלי תשלומים) — כשהמנהל ביקש תשלומים ("עד 3 תשלומים", "שיוכל לחלק"). השמט לברירת המחדל של המערכת. ניתן לשינוי גם בכרטיס' }
      },
      required: ['customer_id', 'customer_name']
    }
  },
  {
    name: 'propose_add_task',
    description: 'הצעת הוספת משימה/תזכורת על כרטיס לקוח (למשל "להתקשר לגן ורדים ביום חמישי"). פותח כרטיס אישור קטן; המשימה מופיעה בכרטיס הלקוח ובתזכורות של המערכת.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        title: { type: 'string', description: 'נוסח המשימה, קצר וברור' },
        due_date: { type: 'string', description: 'תאריך יעד YYYY-MM-DD (אופציונלי)' }
      },
      required: ['customer_id', 'customer_name', 'title']
    }
  },
  {
    name: 'propose_send_document',
    description: 'הצעת שליחת מסמך חשבונאי קיים (חשבונית/קבלה/חשבון עסקה) במייל ללקוח, עם ה-PDF מצורף. פותח כרטיס אישור (נמען, מסמך, הודעה אישית) — שום מייל לא נשלח בלי אישור. מצא את המסמך קודם ב-get_customer_documents.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        doc_number: { type: 'string', description: 'מספר המסמך מ-get_customer_documents' },
        note: { type: 'string', description: 'משפט אישי לגוף המייל אם המנהל ביקש (אופציונלי)' }
      },
      required: ['customer_id', 'customer_name', 'doc_number']
    }
  },
  {
    name: 'propose_send_clips',
    description: 'הצעת שליחת גזירים במייל ללקוח: עמודי המודעות של הלקוח נחתכים מ-PDF של כל גיליון ונשלחים לכתובת המייל שבכרטיס הלקוח. פותח כרטיס אישור — שום מייל לא נשלח בלי אישור המנהל. מחייב לקוח קיים ומספרי גיליונות.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה הלקוח מ-search_customers' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        issue_numbers: { type: 'array', items: { type: 'number' }, description: 'מספרי הגיליונות שמהם לשלוח את הגזירים (עד 12)' }
      },
      required: ['customer_id', 'customer_name', 'issue_numbers']
    }
  },
  {
    name: 'propose_issue_document',
    description: 'הצעת הפקת מסמך (חשבונית מס / מס-קבלה / קבלה / זיכוי / חשבון עסקה). פותח למנהל כרטיס תצוגה מקדימה לעריכה ואישור — לא מפיק כלום בעצמו.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number', description: 'מזהה לקוח קיים; השמט רק ללקוח חד-פעמי בשם חופשי' },
        customer_name: { type: 'string', description: 'שם הלקוח להצגה' },
        doc_type: { type: 'string', enum: ['tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_invoice', 'proforma'] },
        line_items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              quantity: { type: 'number' },
              unit_price: { type: 'number' },
              price_includes_vat: { type: 'boolean' }
            },
            required: ['description', 'quantity', 'unit_price', 'price_includes_vat']
          }
        },
        payment_method: { type: 'string', enum: ['credit', 'cash', 'transfer', 'check'], description: 'חובה לקבלה/מס-קבלה אם ידוע; אחרת השמט' },
        comment: { type: 'string', description: 'הערה שתודפס בגוף המסמך (אופציונלי) — רק אם המנהל ביקש. מופיעה בכרטיס וניתנת לעריכה' },
        doc_date: { type: 'string', description: 'תאריך המסמך בפורמט YYYY-MM-DD — רק אם המנהל ביקש תאריך שאינו היום. חשב תאריכים יחסיים ("אתמול", "ה-1 לחודש") לפי התאריך של היום. מופיע בכרטיס וניתן לעריכה' },
        target_charge_ids: { type: 'array', items: { type: 'number' }, maxItems: 20, description: 'לקבלה/מס-קבלה בלבד: שיוך התשלום בספר החוב לחיובים מסוימים (charge_id מ-get_customer_status) במקום פריסה מהחוב הישן לחדש. השתמש כשהמנהל נוקב חיוב/חשבון עסקה מסוים' },
        target_label: { type: 'string', description: 'תיאור קצר של היעד לתצוגה בכרטיס (למשל "חיוב 1482 — ח.ע. 10217")' }
      },
      required: ['customer_name', 'doc_type', 'line_items']
    }
  },
  {
    name: 'propose_pay_existing',
    description: 'הצעת רישום תשלום על חשבון עסקה פתוח: מס-קבלה מקושרת שסוגרת אותו. הסכום נלקח מהעסקה הפתוחה במערכת. מחייב לקוח קיים.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number' },
        customer_name: { type: 'string' },
        payment_method: { type: 'string', enum: ['credit', 'cash', 'transfer', 'check'], description: 'אם המנהל ציין; אחרת השמט' }
      },
      required: ['customer_id', 'customer_name']
    }
  },
  {
    name: 'propose_pay_proformas',
    description: 'הצעת חשבונית מס-קבלה אחת שסוגרת כמה חשבונות עסקה פתוחים ביחד (תשלום אחד על כמה עסקאות). מקבל את מספרי חשבונות העסקה — הסכומים נלקחים מהמערכת, אין צורך לקרוא כל מסמך. הכרטיס מציג שורה לכל עסקה, סה"כ, ואמצעי תשלום; התשלום נרשם בכרטסת על החיובים של העסקאות האלה בלבד. מחייב לקוח קיים.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number' },
        customer_name: { type: 'string' },
        doc_numbers: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 40, description: 'מספרי חשבונות העסקה כפי שהמנהל נתן (למשל ["90048","90124"])' },
        payment_method: { type: 'string', enum: ['credit', 'cash', 'transfer', 'check'], description: 'אם המנהל ציין; אחרת השמט' },
        doc_date: { type: 'string', description: 'תאריך המסמך YYYY-MM-DD — רק אם המנהל ביקש תאריך שאינו היום' },
        comment: { type: 'string', description: 'הערה בגוף המסמך (אופציונלי)' }
      },
      required: ['customer_id', 'customer_name', 'doc_numbers']
    }
  },
  {
    name: 'propose_new_deal',
    description: 'הצעת עסקת פרסומים ברצף: חוזה + מודעות פר גיליון + חשבון עסקה. מחייב לקוח קיים, מספר פרסומים וגיליון התחלה.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'number' },
        customer_name: { type: 'string' },
        count: { type: 'number', description: 'מספר הפרסומים' },
        start_issue: { type: 'number', description: 'מספר הגיליון הראשון' },
        size_raw: { type: 'string', description: 'תיאור הגודל אם צוין ("רבע עמוד") — יותאם למחירון בכרטיס' },
        unit_price: { type: 'number', description: 'מחיר לפרסום אם צוין; 0 אם לא' },
        price_includes_vat: { type: 'boolean' },
        same_issue: { type: 'boolean', description: 'true = כל הפרסומים באותו גיליון אחד (start_issue); false/השמט = פרוסים ברצף, גיליון אחרי גיליון' },
        include_proforma: { type: 'boolean', description: 'false רק כשהמנהל אמר בפירוש בלי מסמך/חשבון עסקה; השמט = כן' },
        include_contract: { type: 'boolean', description: 'false רק כשהמנהל אמר בפירוש בלי חוזה; השמט = כן' }
      },
      required: ['customer_id', 'customer_name', 'count', 'start_issue']
    }
  }
];

/* ==================== חיפוש לקוח (fuzzy קליל) ==================== */
function norm(s) {
  return String(s || '').replace(/["'`״׳]/g, '').replace(/[-–—ـ]/g, ' ')
    .replace(/[^֐-׿a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}
function foldFinals(s) {
  return s.replace(/ם/g, 'מ').replace(/ן/g, 'נ').replace(/ץ/g, 'צ').replace(/ף/g, 'פ').replace(/ך/g, 'כ');
}
function queryVariants(raw) {
  const base = foldFinals(norm(raw));
  const out = new Set([base]);
  const m = base.match(/^([להב])(.{2,})$/); // תחילית יחס: "לגן ורדים" → גם "גן ורדים"
  if (m) out.add(m[2].trim());
  return [...out].filter(Boolean);
}
function scoreName(variants, custName) {
  const c = foldFinals(norm(custName));
  if (!c) return 0;
  const cWords = c.split(' ');
  let best = 0;
  for (const v of variants) {
    if (!v) continue;
    if (c === v) return 100;
    let s = 0;
    if (c.includes(v) || v.includes(c)) s = 80;
    else {
      const vWords = v.split(' ');
      const hit = vWords.filter(w => cWords.some(cw => cw === w || cw.startsWith(w) || w.startsWith(cw))).length;
      if (hit) s = 40 + Math.round(40 * hit / Math.max(vWords.length, cWords.length));
    }
    if (s > best) best = s;
  }
  return best;
}

/* ==================== ביצוע כלי קריאה (RLS של הפונה) ==================== */
async function runReadTool(caller, name, input) {
  if (name === 'search_customers') {
    const q = String(input && input.query || '').trim();
    if (!q) return { error: 'חסר שם לחיפוש' };
    const { data, error } = await caller.from('customers').select('id,name,business_id').limit(2000);
    if (error) return { error: error.message };
    const variants = queryVariants(q);
    const scored = (data || [])
      .map(c => ({ id: c.id, name: c.name, business_id: c.business_id || null, score: scoreName(variants, c.name) }))
      .filter(c => c.score >= 40)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
    return { candidates: scored, note: scored.length ? undefined : 'לא נמצא לקוח דומה — אפשר לנסות ניסוח אחר או לשאול את המנהל' };
  }

  if (name === 'get_customer_status') {
    const cid = Number(input && input.customer_id);
    if (!cid) return { error: 'חסר customer_id' };
    const { data: charges, error: e1 } = await caller.from('charges')
      .select('id,amount,description,status,due_date')
      .eq('customer_id', cid).in('status', ['pending', 'invoiced', 'partial', 'overdue']);
    if (e1) return { error: e1.message };
    const ids = (charges || []).map(c => c.id);
    let paysByCharge = {};
    if (ids.length) {
      const { data: pays } = await caller.from('payments').select('charge_id,amount').in('charge_id', ids);
      (pays || []).forEach(p => { paysByCharge[p.charge_id] = (paysByCharge[p.charge_id] || 0) + Number(p.amount); });
    }
    let debtTotal = 0;
    const openCharges = (charges || []).map(c => {
      const bal = Math.round((Number(c.amount) - (paysByCharge[c.id] || 0)) * 100) / 100;
      return { charge_id: c.id, description: c.description || 'חיוב', balance: bal, has_payments: (paysByCharge[c.id] || 0) > 0, status: c.status, due_date: c.due_date || null };
    }).filter(c => c.balance > 0.001);
    openCharges.forEach(c => debtTotal += c.balance);
    debtTotal = Math.round(debtTotal * 100) / 100;

    const { data: contracts } = await caller.from('contracts')
      .select('id,price_item_id,total_inserts,used_offset,total_price')
      .eq('customer_id', cid).eq('active', true);
    const conIds = (contracts || []).map(c => c.id);
    const usedByCon = {};
    if (conIds.length) {
      const { data: conAds } = await caller.from('ads').select('id,contract_id')
        .in('contract_id', conIds).not('status', 'in', '("cancelled","rejected")');
      (conAds || []).forEach(a => { usedByCon[a.contract_id] = (usedByCon[a.contract_id] || 0) + 1; });
    }
    const { data: priceList } = await caller.from('price_list').select('id,name');
    const priceName = {};
    (priceList || []).forEach(p => priceName[p.id] = p.name);
    const activeContracts = (contracts || []).map(c => ({
      id: c.id,
      size: priceName[c.price_item_id] || 'חבילה',
      used: (usedByCon[c.id] || 0) + (Number(c.used_offset) || 0),
      total_inserts: c.total_inserts || 0,
      total_price: c.total_price || null
    }));

    // select('*') בכוונה — העמודה settled_at אולי לא קיימת בכל מופע (כמו בצ'אט החשבוניות)
    const { data: profs } = await caller.from('documents')
      .select('*')
      .eq('customer_id', cid).eq('doc_kind', 'proforma').eq('status', 'issued')
      .order('created_at', { ascending: false }).limit(20);
    const openProformas = (profs || []).filter(d => !d.settled_at)
      .map(d => ({ doc_number: d.doc_number, total: d.total, created_at: (d.created_at || '').slice(0, 10) }));

    // דגל חיוב חודשי — הרשימה שמורה בהגדרות (monthly_billing_customers)
    let monthlyBilling = false;
    try {
      const { data: mb } = await caller.from('settings').select('value').eq('key', 'monthly_billing_customers').limit(1);
      monthlyBilling = (JSON.parse((mb && mb[0] && mb[0].value) || '[]') || []).includes(cid);
    } catch (_e) { /* הגדרה חסרה/לא תקינה — לא חוסמים את הסטטוס */ }

    return { debt_total: debtTotal, open_charges: openCharges.slice(0, 15), active_contracts: activeContracts, open_proformas: openProformas, monthly_billing: monthlyBilling };
  }

  if (name === 'get_monthly_billing_customers') {
    const { data: mb, error } = await caller.from('settings').select('value').eq('key', 'monthly_billing_customers').limit(1);
    if (error) return { error: error.message };
    let ids = [];
    try { ids = (JSON.parse((mb && mb[0] && mb[0].value) || '[]') || []).map(Number).filter((n) => n > 0); } catch (_e) { }
    if (!ids.length) return { customers: [], note: 'אף לקוח לא מוגדר בחיוב חודשי. ההגדרה נעשית מכרטיס הלקוח במסך (כפתור "חיוב חודשי") — אין לסוכן כלי לשנות אותה.' };
    const { data: custs } = await caller.from('customers').select('id,name').in('id', ids);
    const nameOfC = {};
    (custs || []).forEach((c) => nameOfC[c.id] = c.name);
    return {
      customers: ids.map((id) => ({ customer_id: id, name: nameOfC[id] || ('#' + id) })),
      note: 'לקוח בחיוב חודשי מדולג בחיוב הגיליון ומחויב במרוכז בסוף החודש. שינוי הרשימה — מכרטיס הלקוח במסך, לא דרך הסוכן.'
    };
  }

  if (name === 'get_debtors') {
    const { data: charges, error } = await caller.from('charges')
      .select('id,customer_id,amount,due_date')
      .in('status', ['pending', 'invoiced', 'partial', 'overdue']).limit(2000);
    if (error) return { error: error.message };
    // תשלומים — בנתחים, כדי לא לחרוג מאורך ה-URL של PostgREST
    const paid = {};
    const ids = (charges || []).map(c => c.id);
    for (let i = 0; i < ids.length; i += 150) {
      const { data: pays } = await caller.from('payments').select('charge_id,amount').in('charge_id', ids.slice(i, i + 150));
      (pays || []).forEach(p => { paid[p.charge_id] = (paid[p.charge_id] || 0) + Number(p.amount); });
    }
    const byCust = {};
    (charges || []).forEach(c => {
      const bal = Number(c.amount) - (paid[c.id] || 0);
      if (bal <= 0.001 || !c.customer_id) return;
      if (!byCust[c.customer_id]) byCust[c.customer_id] = { customer_id: c.customer_id, total: 0, open_charges: 0, oldest_due: null };
      const r = byCust[c.customer_id];
      r.total += bal;
      r.open_charges += 1;
      if (c.due_date && (!r.oldest_due || c.due_date < r.oldest_due)) r.oldest_due = c.due_date;
    });
    const custIds = Object.keys(byCust).map(Number);
    const info = {};
    for (let i = 0; i < custIds.length; i += 150) {
      const { data: custs } = await caller.from('customers').select('id,name,phone,whatsapp,email').in('id', custIds.slice(i, i + 150));
      (custs || []).forEach(c => info[c.id] = c);
    }
    const minBal = Number(input && input.min_balance) || 0;
    const lim = Math.min(50, Math.max(1, Number(input && input.limit) || 20));
    const rows = Object.values(byCust)
      .map(r => ({
        customer_id: r.customer_id,
        customer: (info[r.customer_id] && info[r.customer_id].name) || 'לא ידוע',
        total: Math.round(r.total * 100) / 100,
        open_charges: r.open_charges,
        oldest_due: r.oldest_due,
        has_phone: !!(info[r.customer_id] && (info[r.customer_id].whatsapp || info[r.customer_id].phone)),
        has_email: !!(info[r.customer_id] && String(info[r.customer_id].email || '').trim())
      }))
      .filter(r => r.total >= minBal)
      .sort((a, b) => b.total - a.total)
      .slice(0, lim);
    return { debtors: rows, note: 'has_phone/has_email — האם אפשר לשלוח תזכורת בוואטסאפ/מייל' };
  }

  if (name === 'get_customer_tasks') {
    let q = caller.from('customer_tasks').select('id,customer_id,title,due_date,created_at')
      .eq('done', false).order('due_date', { ascending: true, nullsFirst: false }).limit(30);
    const cid = Number(input && input.customer_id) || 0;
    if (cid) q = q.eq('customer_id', cid);
    const { data, error } = await q;
    if (error) {
      // הטבלה אולי לא קיימת במופע (המיגרציה טרם רצה)
      if (/customer_tasks/.test(String(error.message))) return { error: 'טבלת המשימות עדיין לא הופעלה במופע הזה' };
      return { error: error.message };
    }
    const tIds = [...new Set((data || []).map(t => t.customer_id).filter(Boolean))];
    const names = {};
    if (tIds.length) {
      const { data: custs } = await caller.from('customers').select('id,name').in('id', tIds);
      (custs || []).forEach(c => names[c.id] = c.name);
    }
    return {
      tasks: (data || []).map(t => ({
        customer_id: t.customer_id, customer: names[t.customer_id] || null,
        title: t.title, due_date: t.due_date
      }))
    };
  }

  if (name === 'get_customer_documents') {
    const cid = Number(input && input.customer_id);
    if (!cid) return { error: 'חסר customer_id' };
    const lim = Math.min(30, Math.max(1, Number(input && input.limit) || 10));
    // select('*') בכוונה — עמודות אופציונליות (settled_at) אולי לא קיימות בכל מופע
    let q = caller.from('documents').select('*').eq('customer_id', cid)
      .order('created_at', { ascending: false }).limit(lim);
    const kind = String(input && input.doc_kind || '');
    if (['tax_invoice', 'invoice_receipt', 'receipt', 'proforma', 'credit'].includes(kind)) q = q.eq('doc_kind', kind);
    const { data, error } = await q;
    if (error) return { error: error.message };
    const docs = (data || []).map(d => ({
      doc_number: d.doc_number || null,
      doc_kind: d.doc_kind,
      total: d.total,
      status: d.status,
      date: (d.created_at || '').slice(0, 10),
      settled: !!d.settled_at,
      pdf_url: d.pdf_url || null
    }));
    return { documents: docs, note: 'doc_kind: tax_invoice=חשבונית מס, invoice_receipt=מס-קבלה, receipt=קבלה, proforma=חשבון עסקה, credit=זיכוי. תן קישורי PDF בפורמט markdown.' };
  }

  if (name === 'get_customer_payments') {
    const cid = Number(input && input.customer_id);
    if (!cid) return { error: 'חסר customer_id' };
    const lim = Math.min(50, Math.max(1, Number(input && input.limit) || 15));
    // select('*') בכוונה — עמודות אופציונליות (bounced, check_due_date) אולי לא קיימות בכל מופע
    const { data, error } = await caller.from('payments').select('*').eq('customer_id', cid)
      .order('paid_date', { ascending: false }).order('id', { ascending: false }).limit(lim);
    if (error) return { error: error.message };
    const chIds = [...new Set((data || []).map(p => p.charge_id).filter(Boolean))];
    const chDesc: Record<string, string> = {};
    if (chIds.length) {
      const { data: chs } = await caller.from('charges').select('id,description').in('id', chIds);
      (chs || []).forEach(c => { chDesc[c.id] = c.description || 'חיוב'; });
    }
    const METHOD_HE: Record<string, string> = { credit: 'אשראי', transfer: 'העברה בנקאית', check: 'צ\'ק', cash: 'מזומן', bit: 'ביט', paybox: 'פייבוקס' };
    const payments = (data || []).map(p => ({
      date: p.paid_date || (p.created_at || '').slice(0, 10),
      amount: p.amount,
      method: p.method || null,
      method_he: METHOD_HE[p.method] || p.method || null,
      notes: p.notes || null,
      charge: p.charge_id ? (chDesc[p.charge_id] || ('חיוב ' + p.charge_id)) : null,
      bounced: p.bounced ? true : undefined,
    }));
    const total = Math.round(payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
    return { payments, total_shown: total, note: payments.length ? 'תשלום בקישור אשראי: method=credit, ולרוב ההערה מציינת קישור/קארדקום.' : 'לא נרשם שום תשלום ללקוח הזה במערכת.' };
  }

  if (name === 'get_document_lines') {
    const cid = Number(input && input.customer_id);
    const num = String(input && input.doc_number || '').trim();
    if (!cid || !num) return { error: 'חסר customer_id או doc_number' };
    const { data, error } = await caller.from('documents').select('*')
      .eq('customer_id', cid).eq('doc_number', num).order('id', { ascending: false }).limit(1);
    if (error) return { error: error.message };
    const d = data && data[0];
    if (!d) return { error: 'מסמך ' + num + ' לא נמצא אצל הלקוח הזה' };
    let lines = null, comment = null, vat = !!d.vat_included;
    const sent = d.raw && d.raw._sent;
    if (sent && Array.isArray(sent.items) && sent.items.length) {
      lines = sent.items.map((it) => ({ description: it.details, quantity: Number(it.amount) || 1, unit_price: Number(it.price) || 0 }));
      comment = sent.comment || null;
      if (typeof sent.vat_included === 'boolean') vat = sent.vat_included;
    } else {
      // מסמכים שהופקו מהצ'אט לפני שהתחלנו לשמור _sent: הפירוט נשמר בבקשת הצ'אט
      const { data: reqs } = await caller.from('invoice_requests').select('final_fields')
        .eq('icount_doc_number', num).order('id', { ascending: false }).limit(1);
      const ff = reqs && reqs[0] && reqs[0].final_fields;
      if (ff && Array.isArray(ff.items) && ff.items.length) {
        lines = ff.items.map((it) => ({ description: it.details, quantity: Number(it.amount) || 1, unit_price: Number(it.price) || 0 }));
        if (typeof ff.vat_included === 'boolean') vat = ff.vat_included;
        comment = ff.comment || null;
      }
    }
    if (!lines) return {
      doc_number: num, doc_kind: d.doc_kind, total: d.total, lines: null,
      note: 'אין פירוט שורות שמור למסמך הזה (הופק לפני העדכון או מחוץ למסלול). הצע למנהל: שורה כוללת אחת, פירוט מהפרסומים (get_customer_publications), או שידביק את השורות.'
    };
    return {
      doc_number: num, doc_kind: d.doc_kind, total: d.total, vat_included: vat, comment, lines,
      note: 'המחירים לפי vat_included: true=כולל מע"מ, false=לפני מע"מ. בהפקה חדשה העבר price_includes_vat תואם לכל שורה.'
    };
  }

  if (name === 'get_customer_publications') {
    const cid = Number(input && input.customer_id);
    if (!cid) return { error: 'חסר customer_id' };
    const { data: ads, error } = await caller.from('ads')
      .select('id,title,issue_id,price,discount,status,deal_stage,price_item_id,page_number')
      .eq('customer_id', cid).not('status', 'in', '("cancelled","rejected")').limit(300);
    if (error) return { error: error.message };
    const issueIds = [...new Set((ads || []).map(a => a.issue_id).filter(Boolean))];
    const issueNum = {};
    if (issueIds.length) {
      const { data: issues } = await caller.from('issues').select('id,issue_number,publish_date').in('id', issueIds);
      (issues || []).forEach(i => issueNum[i.id] = { n: i.issue_number, d: (i.publish_date || '').slice(0, 10) });
    }
    const { data: priceList } = await caller.from('price_list').select('id,name');
    const priceName = {};
    (priceList || []).forEach(p => priceName[p.id] = p.name);
    const from = Number(input && input.issue_from) || 0;
    const to = Number(input && input.issue_to) || Infinity;
    const rows = (ads || [])
      .map(a => ({
        ad_id: a.id, title: a.title || null,
        issue: issueNum[a.issue_id] ? issueNum[a.issue_id].n : null,
        date: issueNum[a.issue_id] ? issueNum[a.issue_id].d : null,
        size: priceName[a.price_item_id] || null,
        price: a.price, discount: a.discount || 0,
        status: a.status, deal_stage: a.deal_stage || null, page: a.page_number || null
      }))
      .filter(r => r.issue == null || (r.issue >= from && r.issue <= to))
      .sort((a, b) => (b.issue || 0) - (a.issue || 0))
      .slice(0, 60);
    return { publications: rows, note: 'deal_stage: invoiced=חויב, paid=שולם, אחר/ריק=טרם חויב. מחירים לפני מע"מ. ad_id משמש ל-propose_update_ad / propose_cancel_ad. issue=null: פרסום שעוד לא שובץ לגיליון.' };
  }

  if (name === 'list_issues') {
    const lim = Math.min(30, Math.max(1, Number(input && input.limit) || 12));
    const { data, error } = await caller.from('issues')
      .select('issue_number,publish_date,print_date,status')
      .order('issue_number', { ascending: false }).limit(lim);
    if (error) return { error: error.message };
    return { issues: data || [] };
  }

  if (name === 'get_unbilled_ads') {
    let q = caller.from('ads')
      .select('customer_id,issue_id,price,discount,deal_stage')
      .gt('price', 0).not('issue_id', 'is', null)
      .not('status', 'in', '("cancelled","rejected")').limit(500);
    const wantIssue = Number(input && input.issue_number) || 0;
    if (wantIssue) {
      const { data: iss } = await caller.from('issues').select('id').eq('issue_number', wantIssue).limit(1);
      if (!iss || !iss.length) return { error: 'גיליון ' + wantIssue + ' לא נמצא' };
      q = q.eq('issue_id', iss[0].id);
    }
    const { data: ads, error } = await q;
    if (error) return { error: error.message };
    const open = (ads || []).filter(a => !['invoiced', 'paid'].includes(a.deal_stage || ''));
    const custIds = [...new Set(open.map(a => a.customer_id).filter(Boolean))];
    const custName = {};
    if (custIds.length) {
      const { data: custs } = await caller.from('customers').select('id,name').in('id', custIds);
      (custs || []).forEach(c => custName[c.id] = c.name);
    }
    const issueIds = [...new Set(open.map(a => a.issue_id).filter(Boolean))];
    const issueNum = {};
    if (issueIds.length) {
      const { data: issues } = await caller.from('issues').select('id,issue_number').in('id', issueIds);
      (issues || []).forEach(i => issueNum[i.id] = i.issue_number);
    }
    const byCust = {};
    open.forEach(a => {
      const k = a.customer_id || 0;
      if (!byCust[k]) byCust[k] = { customer_id: a.customer_id, customer: custName[k] || 'לא ידוע', total: 0, ads: 0, issues: new Set() };
      byCust[k].total += Math.max(0, (Number(a.price) || 0) - (Number(a.discount) || 0));
      byCust[k].ads += 1;
      if (issueNum[a.issue_id] != null) byCust[k].issues.add(issueNum[a.issue_id]);
    });
    const rows = Object.values(byCust)
      .map(r => ({ customer_id: r.customer_id, customer: r.customer, total_before_vat: Math.round(r.total * 100) / 100, ads: r.ads, issues: [...r.issues].sort((a, b) => a - b) }))
      .sort((a, b) => b.total_before_vat - a.total_before_vat)
      .slice(0, 40);
    return { unbilled: rows, note: 'הסכומים לפני מע"מ ואחרי הנחה קבועה של הלקוח' };
  }

  return { error: 'כלי לא מוכר: ' + name };
}

/* ==================== ניקוי תמליל שמגיע מהדפדפן ==================== */
function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return null;
  let msgs = raw.filter(m => m && (m.role === 'user' || m.role === 'assistant') &&
    (typeof m.content === 'string' || Array.isArray(m.content)));
  // גזירה מהתחלה עד להודעת משתמש שאינה tool_result (שלא נקטע זוג tool_use/result)
  const isPlainUser = m => m.role === 'user' &&
    (typeof m.content === 'string' || !m.content.some(b => b && b.type === 'tool_result'));
  while (msgs.length > MAX_MESSAGES || (msgs.length && !isPlainUser(msgs[0]))) {
    msgs.shift();
    if (!msgs.length) break;
  }
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return null;
  return msgs;
}

/* ==================== מטמון על התמליל ====================
   בכל סבב כלים כל התמליל נשלח שוב. נקודת מטמון על ההודעה האחרונה
   גורמת לכך שבסבב הבא כל מה שכבר נשלח נקרא מהמטמון (~עשירית מהמחיר).
   עובדים על עותק — כדי שה-cache_control לא יישמר בתמליל שחוזר לדפדפן
   ויצטבר (מותר לכל היותר 4 נקודות מטמון בבקשה). */
function withHistoryCache(messages) {
  if (!messages.length) return messages;
  const out = messages.slice();
  const last = out[out.length - 1];
  const blocks = typeof last.content === 'string'
    ? [{ type: 'text', text: last.content }]
    : last.content.map(b => ({ ...b }));
  if (!blocks.length) return messages;
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral' } };
  out[out.length - 1] = { ...last, content: blocks };
  return out;
}

/* ==================== קריאה ל-Claude ==================== */
async function callClaude(systemBlocks, messages) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 8000,
      system: systemBlocks,
      tools: TOOLS,
      // כלי אחד לכל סבב — מפשט את פרוטוקול ההצעות מול הדפדפן
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      messages: withHistoryCache(messages)
    })
  });
  const text = await r.text();
  if (!r.ok) return { err: aiErrHe(r.status, text) || 'שגיאת מודל (' + r.status + '): ' + text.slice(0, 300) };
  try { return { resp: JSON.parse(text) }; } catch (_) { return { err: 'תשובת מודל לא תקינה' }; }
}

/* שגיאת Anthropic → הודעה ברורה בעברית (במקום ה-JSON הטכני באנגלית) */
function aiErrHe(status, text) {
  const t = String(text || '');
  if (/credit balance is too low/i.test(t)) return 'נגמר הקרדיט של שירות ה-AI (Anthropic) — צריך לטעון קרדיט בחשבון: console.anthropic.com ← Settings ← Billing';
  if (status === 401 || /invalid x-api-key|authentication_error/i.test(t)) return 'מפתח ה-AI ‏(ANTHROPIC_API_KEY) לא תקין או בוטל — צריך לעדכן אותו ב-Supabase';
  if (status === 429) return 'מגבלת קצב של שירות ה-AI (429) — נסה שוב בעוד דקה';
  if (status === 529 || /overloaded/i.test(t)) return 'שירות ה-AI עמוס כרגע (529) — נסה שוב בעוד כמה דקות';
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE);

    const bodyText = await req.text();
    if (bodyText.length > MAX_BODY_CHARS) return json({ error: 'השיחה ארוכה מדי — פתח שיחה חדשה' }, 400);
    let body = {};
    try { body = JSON.parse(bodyText || '{}'); } catch (_) { }

    // הרשאה: admin פעיל בלבד
    const authHeader = req.headers.get('Authorization') || '';
    const caller = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await caller.auth.getUser();
    if (!user) return json({ error: 'לא מזוהה' }, 401);
    const { data: prof } = await svc.from('profiles').select('role,active').eq('id', user.id).single();
    if (!prof || !prof.active || prof.role !== 'admin') return json({ error: 'אין הרשאה — סוכן המקומון פתוח למנהל בלבד' }, 403);

    // בדיקת חיבור בלבד
    if (body.probe) {
      if (!API_KEY) return json({ probe: true, ok: false, error: 'ANTHROPIC_API_KEY לא הוגדר ב-Supabase' });
      const r = await fetch('https://api.anthropic.com/v1/models?limit=1', {
        headers: { 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' }
      });
      return json({ probe: true, ok: r.ok, status: r.status, model: MODEL });
    }

    if (!API_KEY) return json({ error: 'ANTHROPIC_API_KEY לא הוגדר ב-Supabase' }, 500);
    const messages = sanitizeMessages(body.messages);
    if (!messages) return json({ error: 'תמליל לא תקין — פתח שיחה חדשה' }, 400);

    // בלוק דינמי: תאריך + מע"מ + הוראות קבועות של המנהל מההגדרות
    // (יציב בתוך היום — לא שובר את מטמון הבלוק הקבוע)
    let vat = '18', notes = '';
    try {
      const { data: st } = await caller.from('settings').select('key,value').in('key', ['vat_rate', 'manager_agent_notes']);
      (st || []).forEach(s => {
        if (s.key === 'vat_rate' && s.value) vat = String(s.value);
        if (s.key === 'manager_agent_notes') notes = String(s.value || '').slice(0, 2000);
      });
    } catch (_) { }
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }); // YYYY-MM-DD
    const systemBlocks = [
      { type: 'text', text: SYSTEM_STABLE, cache_control: { type: 'ephemeral' } },
      {
        type: 'text', text: 'התאריך היום: ' + today + '. שיעור המע"מ במערכת: ' + vat + '%.' +
          (notes.trim() ? '\nהוראות קבועות מהמנהל (כבד אותן תמיד): ' + notes.trim() : '')
      }
    ];

    // ==================== לולאת הסוכן ====================
    // emit מקבל עדכוני התקדמות (לזרימת ה-SSE); מחזיר את גוף התשובה כאובייקט
    const runLoop = async (emit) => {
      let usage = { input_tokens: 0, output_tokens: 0, billed_input_tokens: 0 };
      for (let turn = 0; turn < MAX_TURNS; turn++) {
        const { resp, err } = await callClaude(systemBlocks, messages);
        if (err) return { error: err, _status: 502 };
        if (resp.usage) {
          const u = resp.usage;
          usage.input_tokens += Number(u.input_tokens) || 0;
          usage.output_tokens += Number(u.output_tokens) || 0;
          // שווה-ערך קלט לחישוב עלות: כתיבת מטמון ×1.25, קריאה ממטמון ×0.1
          usage.billed_input_tokens += Math.round((Number(u.input_tokens) || 0) +
            1.25 * (Number(u.cache_creation_input_tokens) || 0) +
            0.1 * (Number(u.cache_read_input_tokens) || 0));
        }
        const content = resp.content || [];
        messages.push({ role: 'assistant', content });
        const replyText = content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        const toolUse = content.find(b => b.type === 'tool_use');

        if (resp.stop_reason !== 'tool_use' || !toolUse) {
          return { ok: true, reply: replyText || '(אין תשובה)', messages, usage, model: MODEL };
        }

        // כלי דפדפן (הצעת פעולה / הצגת גזירים) — עוצרים ומחזירים לדפדפן;
        // ה-tool_result יגיע משם (אחרי אישור/ביטול, או מיד אחרי ההצגה)
        if (toolUse.name.startsWith('propose_') || toolUse.name === 'show_customer_clips') {
          return {
            ok: true, reply: replyText,
            proposal: { tool_use_id: toolUse.id, name: toolUse.name, input: toolUse.input || {} },
            messages, usage, model: MODEL
          };
        }

        // כלי קריאה — מבצעים כאן וממשיכים בלולאה
        emit({ type: 'status', tool: toolUse.name });
        let result;
        try { result = await runReadTool(caller, toolUse.name, toolUse.input || {}); }
        catch (e) { result = { error: String(e && e.message || e) }; }
        messages.push({
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolUse.id, content: JSON.stringify(result) }]
        });
      }
      return { error: 'הבקשה מורכבת מדי (יותר מדי שלבים) — נסה לפצל אותה', _status: 500 };
    };

    // מצב רגיל (JSON) — נשאר כנפילה חזרה ולתאימות
    if (body.stream !== true) {
      const payload = await runLoop(() => { });
      const status = payload._status || 200;
      delete payload._status;
      return json(payload, status);
    }

    // מצב זרימה (SSE): אירועי status תוך כדי עבודה, ואז final עם אותו גוף תשובה
    const enc = new TextEncoder();
    const sse = new ReadableStream({
      start(controller) {
        const send = (obj) => { try { controller.enqueue(enc.encode('data: ' + JSON.stringify(obj) + '\n\n')); } catch (_) { } };
        runLoop(send)
          .then((payload) => { delete payload._status; send({ type: 'final', payload }); })
          .catch((e) => send({ type: 'final', payload: { error: String(e && e.message || e) } }))
          .finally(() => { try { controller.close(); } catch (_) { } });
      }
    });
    return new Response(sse, {
      headers: { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }
    });
  } catch (e) {
    return json({ error: e && e.message ? e.message : String(e) }, 500);
  }
});
