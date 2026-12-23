-- חיוג דרך טכנוליין: שלוחת טכנוליין לכל סוכן (לצד שלוחת Voicenter).
-- בחירת ספק החיוג נשמרת ב-settings: key = 'dial_provider', value = 'voicenter' | 'technoline'
-- (בלי שורה = voicenter, כמו היום).
alter table public.agents add column if not exists technoline_ext text;
