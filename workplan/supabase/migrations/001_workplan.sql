-- Schéma appliqué au projet Supabase (mode partagé). Voir README.
create table public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  role text not null default 'pending' check (role in ('admin','editor','viewer','pending')),
  created_at timestamptz not null default now()
);
alter table public.members enable row level security;

create schema if not exists private;
grant usage on schema private to authenticated;
create or replace function private.app_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.members where user_id = auth.uid()
$$;
revoke all on function private.app_role() from public, anon;
grant execute on function private.app_role() to authenticated;

-- premier compte = admin ; les suivants attendent la validation d'un admin
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.members (user_id, email, role)
  values (new.id, coalesce(new.email, ''),
          case when exists (select 1 from public.members) then 'pending' else 'admin' end);
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create policy members_select on public.members for select to authenticated
  using (user_id = (select auth.uid()) or (select private.app_role()) = 'admin');
create policy members_update on public.members for update to authenticated
  using ((select private.app_role()) = 'admin') with check ((select private.app_role()) = 'admin');
create policy members_delete on public.members for delete to authenticated
  using ((select private.app_role()) = 'admin' and user_id <> (select auth.uid()));

-- une ligne par élément (plan, objectif, KR, tâche, indicateur, risque…)
create table public.records (
  collection text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  primary key (collection, id)
);
alter table public.records enable row level security;
alter table public.records replica identity full;

create policy records_select on public.records for select to authenticated
  using ((select private.app_role()) in ('admin','editor','viewer'));
create policy records_insert on public.records for insert to authenticated
  with check ((select private.app_role()) in ('admin','editor'));
create policy records_update on public.records for update to authenticated
  using ((select private.app_role()) in ('admin','editor'))
  with check ((select private.app_role()) in ('admin','editor'));
create policy records_delete on public.records for delete to authenticated
  using ((select private.app_role()) in ('admin','editor'));

create or replace function public.touch_record() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
create trigger records_touch before update on public.records
  for each row execute function public.touch_record();

alter publication supabase_realtime add table public.records;

-- les nouveaux projets Supabase n'exposent plus automatiquement les tables à l'API : droits explicites (RLS filtre ensuite)
grant select, update, delete on public.members to authenticated;
grant select, insert, update, delete on public.records to authenticated;

-- Comptes par département / pays : un éditeur avec des unités ne modifie que les éléments de ces unités
alter table public.members add column if not exists units text[] not null default '{}';
alter table public.members add column if not exists name text not null default '';

create or replace function private.my_units() returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(units, '{}') from public.members where user_id = auth.uid()
$$;
revoke all on function private.my_units() from public, anon;
grant execute on function private.my_units() to authenticated;

-- unité d'un élément ; null = élément commun (plan, objectif, KR, paramètres…)
create or replace function private.unit_of(coll text, d jsonb) returns text
language plpgsql stable security definer set search_path = '' as $$
declare act text; ind jsonb;
begin
  if coll = 'activities' then return d->>'unitId'; end if;
  if coll in ('activityUpdates', 'issues') then act := d->>'activityId';
  elsif coll = 'indicators' then
    if d->>'targetType' <> 'activity' then return null; end if;
    act := d->>'targetId';
  elsif coll = 'indicatorValues' then
    select r.data into ind from public.records r where r.collection = 'indicators' and r.id = d->>'indicatorId';
    if ind is null or ind->>'targetType' <> 'activity' then return null; end if;
    act := ind->>'targetId';
  else return null;
  end if;
  return (select r.data->>'unitId' from public.records r where r.collection = 'activities' and r.id = act);
end $$;
revoke all on function private.unit_of(text, jsonb) from public, anon;
grant execute on function private.unit_of(text, jsonb) to authenticated;

create or replace function private.can_write(coll text, d jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select case private.app_role()
    when 'admin' then true
    when 'editor' then cardinality(private.my_units()) = 0 or private.unit_of(coll, d) = any(private.my_units())
    else false end
$$;
revoke all on function private.can_write(text, jsonb) from public, anon;
grant execute on function private.can_write(text, jsonb) to authenticated;

drop policy records_insert on public.records;
drop policy records_update on public.records;
drop policy records_delete on public.records;
create policy records_insert on public.records for insert to authenticated
  with check (private.can_write(collection, data));
create policy records_update on public.records for update to authenticated
  using (private.can_write(collection, data)) with check (private.can_write(collection, data));
create policy records_delete on public.records for delete to authenticated
  using (private.can_write(collection, data));
