-- מתג חיוג לכל סוכן: false = Voicenter (ברירת מחדל), true = טכנוליין.
-- מאפשר להעביר סוכן אחד בכל פעם, בלי לשנות את ההגדרה הכללית dial_provider.
alter table public.agents add column if not exists dial_technoline boolean not null default false;
