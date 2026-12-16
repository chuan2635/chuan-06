-- 003_audit_ai.sql
-- 目的：(1) studio_data 每次新增/修改/刪除都留舊值 (2) 放行 AI 專用帳號（可讀寫、不可刪列）
-- 使用前：
--   a. Supabase → Authentication → Users → Add user：建 AI 帳號（自設密碼，勾 Auto Confirm）
--   b. 把下面最後一段的 <AI_EMAIL> 換成那個 Email
-- 整段一次貼進 SQL Editor 執行；任何一步失敗會整個回復。

begin;

create table if not exists public.studio_log (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  row_id   text not null,
  op       text not null,
  uid      uuid,
  actor    text,
  old_data jsonb,
  new_data jsonb
);
create index if not exists studio_log_row on public.studio_log (row_id, at desc);

alter table public.studio_log enable row level security;
revoke all on public.studio_log from anon, authenticated;
grant select on public.studio_log to authenticated;
drop policy if exists log_read on public.studio_log;
-- 讀得到 studio_data 的人才讀得到紀錄（子查詢受 studio_data 的 RLS 限制）
create policy log_read on public.studio_log for select to authenticated
  using (exists (select 1 from public.studio_data));

create or replace function public.studio_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rid  text := coalesce(new.id, old.id);
  keep boolean;
begin
  if rid like 'test:%' then return null; end if;   -- 測試列不記
  keep := rid not like 'img:%';                    -- 圖片列只記事件，不存內容
  insert into public.studio_log (row_id, op, uid, actor, old_data, new_data)
  values (
    rid, tg_op, auth.uid(),
    case when tg_op = 'DELETE' then null else coalesce(new.data->>'_by', 'web') end,
    case when keep and tg_op <> 'INSERT' then old.data end,
    case when keep and tg_op <> 'DELETE' then new.data end
  );
  return null;
end $$;

drop trigger if exists studio_audit on public.studio_data;
create trigger studio_audit after insert or update or delete on public.studio_data
  for each row execute function public.studio_audit();

-- AI 帳號：加進既有放行名單（不必知道原本的 uid），並禁止它刪列
do $$
declare ai uuid; cur text;
begin
  select id into ai from auth.users where email = '<AI_EMAIL>';
  if ai is null then raise exception '找不到 AI 帳號，請先建立並確認 Email 填寫正確'; end if;
  select qual into cur from pg_policies
   where schemaname = 'public' and tablename = 'studio_data' and policyname = 'owner_only';
  if cur is null then raise exception '找不到 owner_only policy'; end if;
  if position(ai::text in cur) = 0 then
    execute format('alter policy owner_only on public.studio_data using ((%s) or auth.uid() = %L::uuid) with check ((%s) or auth.uid() = %L::uuid)', cur, ai, cur, ai);
  end if;
  drop policy if exists no_ai_delete on public.studio_data;
  execute format('create policy no_ai_delete on public.studio_data as restrictive for delete to authenticated using (auth.uid() <> %L::uuid)', ai);
end $$;

commit;
