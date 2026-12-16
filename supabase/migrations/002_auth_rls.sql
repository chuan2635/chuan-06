-- 002_auth_rls.sql
-- 目的：studio_data 只允許「擁有者」登入後讀寫，匿名（anon）一律不能碰。
-- 已於 2026-12-16 在正式專案執行（登入方式：Email 登入連結）。
-- 使用前：把下面 <OWNER_UID> 換成擁有者的 auth.users.id（Supabase → Authentication → Users）。
-- 順序：先部署登入版前端並成功登入一次，再執行本檔，否則會把自己鎖在外面。

-- 1) 先看看有哪些表沒開 RLS（結果應為空，studio_data 以外的表請另行處理）
-- select schemaname, tablename from pg_tables
--  where schemaname = 'public' and rowsecurity = false;

-- 2) 開啟 RLS
alter table public.studio_data enable row level security;

-- 3) 移除所有既有 policy（避免舊的「允許 anon」規則還在）
do $$
declare p record;
begin
  for p in select policyname from pg_policies
            where schemaname = 'public' and tablename = 'studio_data'
  loop
    execute format('drop policy %I on public.studio_data', p.policyname);
  end loop;
end $$;

-- 4) 只允許擁有者
create policy owner_only on public.studio_data
  for all
  to authenticated
  using      (auth.uid() = '<OWNER_UID>'::uuid)
  with check (auth.uid() = '<OWNER_UID>'::uuid);

-- 5) 收回匿名權限
revoke all on public.studio_data from anon;

-- 2026-12-16 追加：加入第二個登入帳號（Google）。放行名單改為兩個 uid（Email 備援 + Google）。
-- drop policy if exists owner_only on public.studio_data;
-- create policy owner_only on public.studio_data for all to authenticated
--   using (auth.uid() in ('<OWNER_UID_EMAIL>'::uuid, '<OWNER_UID_GOOGLE>'::uuid))
--   with check (auth.uid() in ('<OWNER_UID_EMAIL>'::uuid, '<OWNER_UID_GOOGLE>'::uuid));
