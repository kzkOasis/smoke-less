-- へらすログ：ログインとデータベース保存
--
-- 記録と設定は、ログインした本人だけが読み書きできる（行レベルセキュリティ）。
-- 家族は共有リンク（shares.id）だけで閲覧する。ログインは不要で、
-- 閲覧は get_shared() 関数を通してのみ行い、テーブルそのものは公開しない。

-- 設定（1ユーザー1行）
create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  price_per_pack integer not null default 600 check (price_per_pack between 1 and 9999),
  monthly_goal_packs integer check (monthly_goal_packs is null or monthly_goal_packs between 1 and 999),
  updated_at timestamptz not null default now()
);

-- 購入記録（1箱1行）。id は端末で発行する（オフラインで記録できるように）。
-- 削除は deleted_at を入れる（他の端末やオフライン中の端末に削除を伝えるため）。
create table public.purchases (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date date not null,
  price integer not null check (price between 1 and 999999),
  created_at timestamptz not null,
  deleted_at timestamptz,
  updated_at timestamptz not null default now()
);

create index purchases_user_id_idx on public.purchases (user_id);

-- 共有リンク（1ユーザー1件）。id はリンクに入る推測できない22文字。
create table public.shares (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{22}$'),
  user_id uuid not null unique default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 更新日時はサーバーの時計で入れる
create function public.touch_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger settings_touch before insert or update on public.settings
  for each row execute function public.touch_updated_at();
create trigger purchases_touch before insert or update on public.purchases
  for each row execute function public.touch_updated_at();

-- 行レベルセキュリティ：本人の行だけ
alter table public.settings enable row level security;
alter table public.purchases enable row level security;
alter table public.shares enable row level security;

create policy "own settings" on public.settings
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "own purchases" on public.purchases
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "read own share" on public.shares
  for select to authenticated
  using (user_id = (select auth.uid()));
create policy "create own share" on public.shares
  for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "delete own share" on public.shares
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- Data API に出す権限を明示する（ログインしていない人には何も見せない）
revoke all on public.settings, public.purchases, public.shares from anon, authenticated;
grant select, insert, update on public.settings to authenticated;
grant select, insert, update on public.purchases to authenticated;
grant select, insert, delete on public.shares to authenticated;

-- 家族の閲覧用。共有IDを知っている人だけが、その人の記録を読める。
create function public.get_shared(share_id text) returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'updatedAt', greatest(
      s.created_at,
      st.updated_at,
      (select max(p.updated_at) from public.purchases p where p.user_id = s.user_id)
    ),
    'settings', json_build_object(
      'pricePerPack', coalesce(st.price_per_pack, 600),
      'monthlyGoalPacks', st.monthly_goal_packs
    ),
    'purchases', coalesce(
      (
        select json_agg(
          json_build_object('id', p.id, 'date', p.date, 'price', p.price, 'createdAt', p.created_at)
          order by p.date, p.created_at
        )
        from public.purchases p
        where p.user_id = s.user_id and p.deleted_at is null
      ),
      '[]'::json
    )
  )
  from public.shares s
  left join public.settings st on st.user_id = s.user_id
  where s.id = share_id;
$$;

revoke all on function public.get_shared(text) from public;
grant execute on function public.get_shared(text) to anon, authenticated;
revoke all on function public.touch_updated_at() from public, anon, authenticated;
