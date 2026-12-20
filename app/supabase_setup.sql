-- รันครั้งเดียวใน Supabase > SQL Editor
create table if not exists public.potholes_v2 (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  user_email     text,
  photo_url      text,
  lat            double precision not null,
  lng            double precision not null,
  sev            text not null check (sev in ('low','mid','high')),
  status         text not null default 'รอตรวจสอบ',
  note           text default '',
  size_cm        numeric,
  width_cm       numeric,
  depth          text check (depth in ('shallow','medium','deep')),
  danger         int,
  danger_label   text,
  needs_repair   boolean not null default false,
  bump           boolean not null default false,
  auto           boolean not null default false,
  clear_passes   int not null default 0,
  detected_count int not null default 1,
  last_seen      timestamptz default now(),
  last_vote      timestamptz,
  repaired_at    timestamptz
);
create index if not exists potholes_v2_geo on public.potholes_v2 (lat, lng);
create index if not exists potholes_v2_created on public.potholes_v2 (created_at desc);

alter table public.potholes_v2 enable row level security;
-- ทุกคนดูแผนที่ได้ / เฉพาะผู้ที่ล็อกอินเพิ่มและอัปเดตสถานะได้ / ไม่เปิดสิทธิ์ลบ
drop policy if exists "read all" on public.potholes_v2;
create policy "read all"   on public.potholes_v2 for select to anon, authenticated using (true);
drop policy if exists "insert members" on public.potholes_v2;
create policy "insert members" on public.potholes_v2 for insert to authenticated with check (true);
drop policy if exists "update members" on public.potholes_v2;
create policy "update members" on public.potholes_v2 for update to authenticated using (true) with check (true);

-- ที่เก็บรูป
insert into storage.buckets (id, name, public) values ('pothole-photos', 'pothole-photos', true) on conflict (id) do nothing;
drop policy if exists "photos read" on storage.objects;
create policy "photos read"   on storage.objects for select to anon, authenticated using (bucket_id = 'pothole-photos');
drop policy if exists "photos upload" on storage.objects;
create policy "photos upload" on storage.objects for insert to authenticated with check (bucket_id = 'pothole-photos');
