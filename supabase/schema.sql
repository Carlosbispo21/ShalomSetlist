-- Execute uma vez no SQL Editor do seu projeto Supabase.
create extension if not exists pgcrypto;

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Banda Shalom' check (char_length(name) between 1 and 80),
  owner_id uuid not null references auth.users(id) on delete cascade unique,
  join_code text not null unique default upper(encode(gen_random_bytes(6), 'hex')),
  created_at timestamptz not null default now()
);
create table if not exists public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  room_id uuid not null references public.rooms(id) on delete cascade,
  joined_at timestamptz not null default now()
);
create table if not exists public.scores (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  group_name text not null check (group_name in ('Crianças','Adolescentes','Jovens','Varões','Irmãs','Grupo de louvor')),
  day text not null check (day in ('saturday','sunday')),
  week date not null,
  bpm integer not null check (bpm between 30 and 240),
  pages integer not null check (pages > 0),
  position integer not null default 0,
  filename text not null,
  storage_path text not null unique,
  created_at timestamptz not null default now(),
  check (storage_path = room_id::text || '/' || week::text || '/' || id::text || '.pdf')
);
create index if not exists scores_room_week on public.scores(room_id, week);
create index if not exists members_room on public.members(room_id);
alter table public.rooms enable row level security;
alter table public.members enable row level security;
alter table public.scores enable row level security;
revoke all on public.rooms, public.members, public.scores from anon;
grant select on public.rooms, public.members, public.scores to authenticated;
grant insert, delete on public.scores to authenticated;
grant all on public.rooms, public.members, public.scores to service_role;

create or replace function public.shalom_week() returns date language sql stable
set search_path = '' as $$ select date_trunc('week', timezone('America/Sao_Paulo', now()))::date $$;

create policy "members read own membership" on public.members for select to authenticated using (user_id = auth.uid());
create policy "members read their room" on public.rooms for select to authenticated using (
  owner_id = auth.uid() or exists (select 1 from public.members m where m.room_id = rooms.id and m.user_id = auth.uid())
);
create policy "members read current scores" on public.scores for select to authenticated using (
  week = public.shalom_week() and exists (select 1 from public.members m where m.room_id = scores.room_id and m.user_id = auth.uid())
);
create policy "director inserts scores" on public.scores for insert to authenticated with check (
  week = public.shalom_week() and exists (select 1 from public.rooms r where r.id = scores.room_id and r.owner_id = auth.uid())
);
create policy "director deletes scores" on public.scores for delete to authenticated using (
  exists (select 1 from public.rooms r where r.id = scores.room_id and r.owner_id = auth.uid())
);

create or replace function public.create_shalom_room(room_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise exception 'Entre com e-mail e senha para criar a banda';
  end if;
  insert into public.rooms(name, owner_id) values (left(trim(room_name),80), auth.uid())
    on conflict (owner_id) do update set name = excluded.name returning id into result;
  insert into public.members(user_id,room_id) values (auth.uid(),result)
    on conflict (user_id) do update set room_id = excluded.room_id;
  return result;
end $$;
create or replace function public.join_shalom_room(room_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if auth.uid() is null then raise exception 'Autenticação necessária'; end if;
  select id into result from public.rooms where join_code = upper(trim(room_code));
  if result is null then raise exception 'Código inválido'; end if;
  insert into public.members(user_id, room_id) values (auth.uid(), result)
    on conflict (user_id) do update set room_id = excluded.room_id;
  return result;
end $$;
revoke all on function public.create_shalom_room(text) from public, anon;
revoke all on function public.join_shalom_room(text) from public, anon;
grant execute on function public.create_shalom_room(text) to authenticated;
grant execute on function public.join_shalom_room(text) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('scores','scores',false,20971520,array['application/pdf']) on conflict (id) do nothing;

create policy "members download current PDFs" on storage.objects for select to authenticated using (
  bucket_id = 'scores' and (storage.foldername(name))[2] = public.shalom_week()::text
  and exists (select 1 from public.members m where m.user_id = auth.uid() and m.room_id::text = (storage.foldername(name))[1])
);
create policy "director uploads PDFs" on storage.objects for insert to authenticated with check (
  bucket_id = 'scores' and (storage.foldername(name))[2] = public.shalom_week()::text
  and exists (select 1 from public.rooms r where r.owner_id = auth.uid() and r.id::text = (storage.foldername(storage.objects.name))[1])
);
create policy "director removes PDFs" on storage.objects for delete to authenticated using (
  bucket_id = 'scores' and exists (select 1 from public.rooms r where r.owner_id = auth.uid() and r.id::text = (storage.foldername(storage.objects.name))[1])
);

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='scores') then
    alter publication supabase_realtime add table public.scores;
  end if;
end $$;


-- Atualização incluída: múltiplos responsáveis
-- Execute uma vez no SQL Editor para atualizar uma instalação existente.
-- Também é seguro executar novamente. Não remove bandas, PDFs ou contas.
begin;
alter table public.members add column if not exists role text not null default 'musician';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'members_role_check' and conrelid = 'public.members'::regclass) then
    alter table public.members add constraint members_role_check check (role in ('director','musician'));
  end if;
end $$;
update public.members m set role = 'director' from public.rooms r where r.id = m.room_id and r.owner_id = m.user_id;

create or replace function public.is_shalom_director(target_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
    and exists (select 1 from public.members m where m.user_id = auth.uid() and m.room_id = target_room and m.role = 'director')
$$;
revoke all on function public.is_shalom_director(uuid) from public, anon;
grant execute on function public.is_shalom_director(uuid) to authenticated;

drop policy if exists "director inserts scores" on public.scores;
create policy "director inserts scores" on public.scores for insert to authenticated with check (
  week = public.shalom_week() and public.is_shalom_director(room_id)
);
drop policy if exists "director deletes scores" on public.scores;
create policy "director deletes scores" on public.scores for delete to authenticated using (public.is_shalom_director(room_id));
drop policy if exists "director uploads PDFs" on storage.objects;
create policy "director uploads PDFs" on storage.objects for insert to authenticated with check (
  bucket_id = 'scores' and (storage.foldername(storage.objects.name))[2] = public.shalom_week()::text
  and exists (select 1 from public.rooms r where r.id::text = (storage.foldername(storage.objects.name))[1] and public.is_shalom_director(r.id))
);
drop policy if exists "director removes PDFs" on storage.objects;
create policy "director removes PDFs" on storage.objects for delete to authenticated using (
  bucket_id = 'scores' and exists (select 1 from public.rooms r where r.id::text = (storage.foldername(storage.objects.name))[1] and public.is_shalom_director(r.id))
);

create or replace function public.create_shalom_room(room_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then raise exception 'Entre com e-mail e senha para criar a banda'; end if;
  select room_id into result from public.members where user_id = auth.uid();
  if result is not null then raise exception 'Esta conta já pertence a uma banda'; end if;
  insert into public.rooms(name, owner_id) values (left(trim(room_name),80), auth.uid())
    on conflict (owner_id) do update set name = excluded.name returning id into result;
  insert into public.members(user_id,room_id,role) values (auth.uid(),result,'director');
  return result;
end $$;
create or replace function public.join_shalom_room(room_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if auth.uid() is null then raise exception 'Autenticação necessária'; end if;
  select id into result from public.rooms where join_code = upper(trim(room_code));
  if result is null then raise exception 'Código inválido'; end if;
  if exists (select 1 from public.rooms where owner_id = auth.uid() and id <> result) then
    raise exception 'O criador de uma banda não pode entrar em outra banda';
  end if;
  -- Reentrar na mesma banda preserva o papel. Mudar de banda exige nova aprovação.
  insert into public.members(user_id,room_id,role) values (auth.uid(),result,'musician')
    on conflict (user_id) do update set
      role = case when public.members.room_id = excluded.room_id then public.members.role else 'musician' end,
      room_id = excluded.room_id;
  return result;
end $$;

create or replace function public.list_shalom_directors()
returns table(user_id uuid, email text, is_owner boolean)
language plpgsql security definer set search_path = '' as $$
declare current_room uuid;
begin
  select room_id into current_room from public.members where public.members.user_id = auth.uid();
  if not public.is_shalom_director(current_room) then raise exception 'Acesso restrito aos responsáveis'; end if;
  return query select m.user_id, u.email::text, (r.owner_id = m.user_id)
    from public.members m join auth.users u on u.id = m.user_id join public.rooms r on r.id = m.room_id
    where m.room_id = current_room and m.role = 'director' order by (r.owner_id = m.user_id) desc, u.email;
end $$;
create or replace function public.grant_shalom_director(target_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare current_room uuid; target_user uuid;
begin
  select room_id into current_room from public.members where user_id = auth.uid();
  if not public.is_shalom_director(current_room) then raise exception 'Acesso restrito aos responsáveis'; end if;
  select u.id into target_user from auth.users u join public.members m on m.user_id = u.id
    where lower(u.email) = lower(trim(target_email)) and m.room_id = current_room and not coalesce(u.is_anonymous,false);
  if target_user is null then raise exception 'Esta conta precisa entrar nesta banda com e-mail e código antes de receber permissão'; end if;
  update public.members set role = 'director' where user_id = target_user and room_id = current_room;
end $$;
create or replace function public.remove_shalom_director(target_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare current_room uuid;
begin
  select room_id into current_room from public.members where user_id = auth.uid();
  if not public.is_shalom_director(current_room) then raise exception 'Acesso restrito aos responsáveis'; end if;
  if target_user = auth.uid() then raise exception 'Não é possível remover a própria permissão'; end if;
  if exists (select 1 from public.rooms where id = current_room and owner_id = target_user) then raise exception 'Não é possível remover o criador da banda'; end if;
  update public.members set role = 'musician' where user_id = target_user and room_id = current_room;
  if not found then raise exception 'Conta não encontrada nesta banda'; end if;
end $$;
revoke all on function public.create_shalom_room(text), public.join_shalom_room(text), public.list_shalom_directors(), public.grant_shalom_director(text), public.remove_shalom_director(uuid) from public, anon;
grant execute on function public.create_shalom_room(text), public.join_shalom_room(text), public.list_shalom_directors(), public.grant_shalom_director(text), public.remove_shalom_director(uuid) to authenticated;
commit;


-- Correção incluída: permissões de escrita de PDFs
-- Corrige a regra que confundia o nome da banda com o caminho do PDF.
-- Preserva contas, bandas, repertório e arquivos existentes.
begin;
create or replace function public.shalom_can_write_pdf(pdf_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
    and exists (
      select 1 from public.members m
      where m.user_id = auth.uid() and m.role = 'director'
        and m.room_id::text = (storage.foldername(pdf_path))[1]
    )
$$;
revoke all on function public.shalom_can_write_pdf(text) from public, anon;
grant execute on function public.shalom_can_write_pdf(text) to authenticated;

drop policy if exists "director uploads PDFs" on storage.objects;
create policy "director uploads PDFs" on storage.objects for insert to authenticated with check (
  bucket_id = 'scores'
  and (storage.foldername(name))[2] = public.shalom_week()::text
  and public.shalom_can_write_pdf(name)
);
drop policy if exists "director removes PDFs" on storage.objects;
create policy "director removes PDFs" on storage.objects for delete to authenticated using (
  bucket_id = 'scores' and public.shalom_can_write_pdf(name)
);
commit;


-- Atualização incluída: festividades permanentes
-- Execute em uma nova consulta do SQL Editor. Preserva os hinos existentes.
-- Festividades não têm semana e usam uma pasta permanente, protegendo também
-- contra a função de limpeza antiga, que remove apenas datas anteriores.
begin;
alter table public.scores add column if not exists scope text not null default 'weekly';
alter table public.scores alter column week drop not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='public.scores'::regclass and conname='scores_scope_check') then
    alter table public.scores add constraint scores_scope_check check (scope in ('weekly','festivity'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.scores'::regclass and conname='scores_retention_check') then
    alter table public.scores add constraint scores_retention_check check (
      (scope='weekly' and week is not null) or (scope='festivity' and week is null)
    );
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.scores'::regclass and conname='scores_collection_path_check') then
    alter table public.scores add constraint scores_collection_path_check check (
      storage_path = room_id::text || '/' || (case when scope='festivity' then 'festivity' else week::text end) || '/' || id::text || '.pdf'
    );
  end if;
end $$;
create index if not exists scores_room_scope_group on public.scores(room_id,scope,group_name);

drop policy if exists "members read current scores" on public.scores;
create policy "members read current scores" on public.scores for select to authenticated using (
  (scope='festivity' or week=public.shalom_week())
  and exists (select 1 from public.members m where m.room_id=scores.room_id and m.user_id=auth.uid())
);
drop policy if exists "director inserts scores" on public.scores;
create policy "director inserts scores" on public.scores for insert to authenticated with check (
  ((scope='festivity' and week is null) or (scope='weekly' and week=public.shalom_week()))
  and public.is_shalom_director(room_id)
);
-- A regra de exclusão continua restrita aos responsáveis da banda.
drop policy if exists "director deletes scores" on public.scores;
create policy "director deletes scores" on public.scores for delete to authenticated using (public.is_shalom_director(room_id));

drop policy if exists "members download current PDFs" on storage.objects;
create policy "members download current PDFs" on storage.objects for select to authenticated using (
  bucket_id='scores'
  and (storage.foldername(storage.objects.name))[2] in ('festivity',public.shalom_week()::text)
  and exists (select 1 from public.members m where m.user_id=auth.uid() and m.room_id::text=(storage.foldername(storage.objects.name))[1])
);
drop policy if exists "director uploads PDFs" on storage.objects;
create policy "director uploads PDFs" on storage.objects for insert to authenticated with check (
  bucket_id='scores'
  and (storage.foldername(storage.objects.name))[2] in ('festivity',public.shalom_week()::text)
  and public.shalom_can_write_pdf(storage.objects.name)
);
commit;

-- Simplificação do acesso de responsáveis
-- Facilita a liberação de responsáveis. Preserva contas, bandas e PDFs.
begin;
create or replace function public.list_shalom_members()
returns table(user_id uuid, email text, role text, is_owner boolean, is_anonymous boolean)
language plpgsql security definer set search_path = '' as $$
declare current_room uuid;
begin
  select m.room_id into current_room from public.members m where m.user_id=auth.uid();
  if not public.is_shalom_director(current_room) then raise exception 'Somente responsáveis podem gerenciar os acessos'; end if;
  return query select m.user_id, coalesce(u.email,'')::text, m.role::text, r.owner_id=m.user_id, coalesce(u.is_anonymous,false)
    from public.members m join auth.users u on u.id=m.user_id join public.rooms r on r.id=m.room_id
    where m.room_id=current_room order by (r.owner_id=m.user_id) desc, m.role, u.email;
end $$;
create or replace function public.grant_shalom_director(target_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare current_room uuid; target_user uuid; target_room uuid;
begin
  select m.room_id into current_room from public.members m where m.user_id=auth.uid();
  if not public.is_shalom_director(current_room) then raise exception 'Somente responsáveis podem liberar o envio de partituras'; end if;
  select u.id into target_user from auth.users u where lower(u.email)=lower(trim(target_email)) and not coalesce(u.is_anonymous,false);
  if target_user is null then raise exception 'Conta não encontrada. A pessoa precisa criar uma conta com este e-mail primeiro'; end if;
  select m.room_id into target_room from public.members m where m.user_id=target_user;
  if target_room is not null and target_room<>current_room then raise exception 'Esta conta está em outra banda. Peça que ela entre nesta banda pelo código'; end if;
  if exists(select 1 from public.rooms r where r.owner_id=target_user and r.id<>current_room) then raise exception 'Esta conta criou outra banda. Use uma conta que pertença a esta banda'; end if;
  insert into public.members(user_id,room_id,role) values(target_user,current_room,'director')
    on conflict(user_id) do update set role='director';
end $$;
revoke all on function public.list_shalom_members(), public.grant_shalom_director(text) from public, anon;
grant execute on function public.list_shalom_members(), public.grant_shalom_director(text) to authenticated;
commit;


-- Envio aberto aos membros da banda
-- Envio aberto a todos os membros, inclusive quem entrou só pelo código.
-- Preserva bandas, contas, PDFs e a restrição de exclusão existente.
begin;
create or replace function public.is_shalom_member(target_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.members m where m.user_id=auth.uid() and m.room_id=target_room
  )
$$;
revoke all on function public.is_shalom_member(uuid) from public, anon;
grant execute on function public.is_shalom_member(uuid) to authenticated;

drop policy if exists "director inserts scores" on public.scores;
drop policy if exists "members insert scores" on public.scores;
create policy "members insert scores" on public.scores for insert to authenticated with check (
  ((scope='festivity' and week is null) or (scope='weekly' and week=public.shalom_week()))
  and public.is_shalom_member(room_id)
);

drop policy if exists "director uploads PDFs" on storage.objects;
drop policy if exists "members upload PDFs" on storage.objects;
create policy "members upload PDFs" on storage.objects for insert to authenticated with check (
  bucket_id='scores'
  and (storage.foldername(name))[2] in ('festivity',public.shalom_week()::text)
  and exists (select 1 from public.members m
    where m.user_id=auth.uid() and m.room_id::text=(storage.foldername(storage.objects.name))[1])
);

-- Um envio incompleto pode remover somente seu próprio arquivo órfão.
-- PDFs já publicados continuam protegidos contra exclusão por outros membros.
drop policy if exists "members clean incomplete uploads" on storage.objects;
create policy "members clean incomplete uploads" on storage.objects for delete to authenticated using (
  bucket_id='scores' and owner_id=auth.uid()::text
  and exists (select 1 from public.members m
    where m.user_id=auth.uid() and m.room_id::text=(storage.foldername(storage.objects.name))[1])
  and not exists (select 1 from public.scores s where s.storage_path=storage.objects.name)
);
commit;


-- Acesso pelo código da banda (0.4), incluído para projetos novos.
begin;

alter table public.rooms alter column owner_id drop not null;
alter table public.rooms add column if not exists revision bigint not null default 0;
alter table public.scores add column if not exists deleted_at timestamptz;
alter table public.scores add column if not exists deleted_by text;
alter table public.scores add column if not exists added_by text;
create index if not exists scores_room_deleted on public.scores(room_id, deleted_at);

create table if not exists public.devices (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  platform text not null default 'web' check (char_length(platform) <= 20),
  pdfs_ready integer not null default 0,
  pdfs_total integer not null default 0,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
create index if not exists devices_room on public.devices(room_id);
alter table public.devices enable row level security;
revoke all on public.devices from anon, authenticated;

-- Tentativas com código inválido, para conter adivinhação de códigos.
create table if not exists public.band_attempts (
  source text not null,
  at timestamptz not null default now()
);
create index if not exists band_attempts_source_at on public.band_attempts(source, at);
alter table public.band_attempts enable row level security;
revoke all on public.band_attempts from anon, authenticated;

-- Funções internas ------------------------------------------------------------

create or replace function public.shalom_code(raw text) returns text
language sql immutable set search_path = '' as $$
  select upper(regexp_replace(coalesce(raw, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

create or replace function public.shalom_room_for_code(raw text) returns uuid
language sql stable security definer set search_path = '' as $$
  select r.id from public.rooms r
  where char_length(public.shalom_code(raw)) = 12 and r.join_code = public.shalom_code(raw)
$$;

-- Códigos novos: 12 caracteres sem 0/O e 1/I, cerca de 60 bits aleatórios.
create or replace function public.shalom_new_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea; result text; i integer;
begin
  loop
    -- Os 6 primeiros bytes de um UUID v4 são totalmente aleatórios.
    bytes := decode(left(replace(gen_random_uuid()::text, '-', ''), 12) || left(replace(gen_random_uuid()::text, '-', ''), 12), 'hex');
    result := '';
    for i in 0..11 loop
      result := result || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.rooms where join_code = result);
  end loop;
  return result;
end $$;

create or replace function public.shalom_resolve(code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare headers json; origin text; target uuid;
begin
  begin
    headers := nullif(current_setting('request.headers', true), '')::json;
  exception when others then headers := null;
  end;
  origin := left(coalesce(headers->>'cf-connecting-ip', nullif(trim(split_part(headers->>'x-forwarded-for', ',', 1)), ''), 'global'), 64);
  if (select count(*) from public.band_attempts a where a.source = origin and a.at > now() - interval '10 minutes') >= 40 then
    raise exception 'too_many_attempts';
  end if;
  target := public.shalom_room_for_code(code);
  if target is null then
    insert into public.band_attempts(source) values (origin);
    delete from public.band_attempts where at < now() - interval '1 day';
  end if;
  return target;
end $$;

create or replace function public.shalom_band_json(target uuid) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('id', r.id, 'name', r.name, 'code', r.join_code) from public.rooms r where r.id = target
$$;

create or replace function public.shalom_scores_json(target uuid) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
    'id', s.id, 'title', s.title, 'group_name', s.group_name, 'day', s.day, 'week', s.week, 'scope', s.scope,
    'bpm', s.bpm, 'pages', s.pages, 'position', s.position, 'filename', s.filename, 'room_id', s.room_id,
    'storage_path', s.storage_path, 'added_by', s.added_by
  ) order by s.position, s.created_at), '[]'::json)
  from public.scores s
  where s.room_id = target and s.deleted_at is null and (s.scope = 'festivity' or s.week = public.shalom_week())
$$;

create or replace function public.shalom_touch_device(target uuid, device uuid, device_name text, device_platform text, ready integer default null, total integer default null) returns void
language sql security definer set search_path = '' as $$
  insert into public.devices(id, room_id, name, platform, pdfs_ready, pdfs_total)
  select device, target, coalesce(nullif(left(trim(device_name), 60), ''), 'Aparelho'), left(coalesce(nullif(device_platform, ''), 'web'), 20),
    greatest(coalesce(ready, 0), 0), greatest(coalesce(total, 0), 0)
  where device is not null
  on conflict (id) do update set
    joined_at = case when public.devices.room_id = excluded.room_id then public.devices.joined_at else now() end,
    room_id = excluded.room_id, name = excluded.name, platform = excluded.platform,
    pdfs_ready = coalesce(ready, public.devices.pdfs_ready), pdfs_total = coalesce(total, public.devices.pdfs_total),
    last_seen = now()
$$;

create or replace function public.shalom_bump_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.rooms set revision = revision + 1
  where id = case when tg_op = 'DELETE' then old.room_id else new.room_id end;
  return null;
end $$;
drop trigger if exists scores_bump_revision on public.scores;
create trigger scores_bump_revision after insert or update or delete on public.scores
  for each row execute function public.shalom_bump_revision();

-- Funções usadas pelas regras do Storage. Recebem a pasta, não o código, para
-- não servirem de atalho para descobrir códigos.
create or replace function public.shalom_band_folder(folder text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare headers json;
begin
  begin
    headers := nullif(current_setting('request.headers', true), '')::json;
  exception when others then return false;
  end;
  return folder is not null and folder = public.shalom_room_for_code(headers->>'x-shalom-band')::text;
end $$;

create or replace function public.shalom_pdf_removable(path text, created timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  -- Envio incompleto recente, sem hino cadastrado, ou hino na lixeira há mais de 7 dias.
  select (created > now() - interval '1 day' and not exists (select 1 from public.scores s where s.storage_path = path))
    or exists (select 1 from public.scores s where s.storage_path = path and s.deleted_at < now() - interval '7 days')
$$;

-- API pública da banda ----------------------------------------------------------

create or replace function public.band_create(band_name text, device uuid, device_name text, device_platform text default 'web') returns json
language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if (select count(*) from public.rooms where created_at > now() - interval '1 hour') >= 20 then
    return json_build_object('error', 'too_many_attempts');
  end if;
  insert into public.rooms(name, join_code)
    values (coalesce(nullif(left(trim(band_name), 80), ''), 'Banda Shalom'), public.shalom_new_code())
    returning id into result;
  perform public.shalom_touch_device(result, device, device_name, device_platform);
  return json_build_object('band', public.shalom_band_json(result));
end $$;

create or replace function public.band_join(code text, device uuid, device_name text, device_platform text default 'web') returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  perform public.shalom_touch_device(target, device, device_name, device_platform);
  return json_build_object('band', public.shalom_band_json(target));
end $$;

create or replace function public.band_check(code text) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  return json_build_object('band', public.shalom_band_json(target));
end $$;

create or replace function public.band_sync(code text, device uuid, device_name text, device_platform text default 'web', ready integer default null, total integer default null, known text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid; current_version text;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  perform public.shalom_touch_device(target, device, device_name, device_platform, ready, total);
  select r.revision::text || '@' || public.shalom_week()::text into current_version from public.rooms r where r.id = target;
  return json_build_object(
    'band', public.shalom_band_json(target),
    'version', current_version,
    'scores', case when known is distinct from current_version then public.shalom_scores_json(target) else null end,
    'trash', (select count(*) from public.scores s where s.room_id = target and s.deleted_at is not null
      and (s.scope = 'festivity' or s.week = public.shalom_week())),
    'expired', (select coalesce(json_agg(json_build_object('id', s.id, 'path', s.storage_path)), '[]'::json)
      from public.scores s where s.room_id = target and s.deleted_at < now() - interval '7 days')
  );
end $$;

create or replace function public.band_add_score(code text, device_name text, score json) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid; sid uuid; collection text; score_week date; path text; existing record;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  begin
    sid := (score->>'id')::uuid;
    collection := coalesce(score->>'scope', 'weekly');
    if collection not in ('weekly', 'festivity') then return json_build_object('error', 'invalid_score'); end if;
    score_week := case when collection = 'weekly' then (score->>'week')::date else null end;
    if collection = 'weekly' and score_week is distinct from public.shalom_week() then
      return json_build_object('error', 'wrong_week');
    end if;
    path := target::text || '/' || case when collection = 'festivity' then 'festivity' else score_week::text end || '/' || sid::text || '.pdf';
    select s.room_id, s.storage_path into existing from public.scores s where s.id = sid;
    if found then
      -- Repetir o cadastro após uma resposta perdida não duplica o hino.
      if existing.room_id = target and existing.storage_path = path then return json_build_object('ok', true, 'path', path); end if;
      return json_build_object('error', 'invalid_score');
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'scores' and o.name = path) then
      return json_build_object('error', 'missing_file');
    end if;
    insert into public.scores(id, room_id, title, group_name, day, week, scope, bpm, pages, position, filename, storage_path, added_by)
    values (sid, target, left(trim(score->>'title'), 120), score->>'group_name', score->>'day', score_week, collection,
      (score->>'bpm')::integer, (score->>'pages')::integer, coalesce((score->>'position')::integer, 0),
      left(coalesce(nullif(score->>'filename', ''), 'partitura.pdf'), 200), path, nullif(left(trim(device_name), 60), ''));
  exception when others then
    return json_build_object('error', 'invalid_score');
  end;
  return json_build_object('ok', true, 'path', path);
end $$;

create or replace function public.band_delete_score(code text, device_name text, score_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  update public.scores set deleted_at = now(), deleted_by = nullif(left(trim(device_name), 60), '')
    where id = score_id and room_id = target and deleted_at is null;
  return json_build_object('ok', true);
end $$;

create or replace function public.band_restore_score(code text, score_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  update public.scores set deleted_at = null, deleted_by = null
    where id = score_id and room_id = target and deleted_at > now() - interval '7 days'
      and (scope = 'festivity' or week = public.shalom_week());
  if not found then return json_build_object('error', 'not_found'); end if;
  return json_build_object('ok', true);
end $$;

create or replace function public.band_trash(code text) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  return json_build_object('now', now(), 'items', (select coalesce(json_agg(json_build_object(
      'id', s.id, 'title', s.title, 'group_name', s.group_name, 'day', s.day, 'scope', s.scope,
      'deleted_at', s.deleted_at, 'deleted_by', s.deleted_by
    ) order by s.deleted_at desc), '[]'::json)
    from public.scores s where s.room_id = target and s.deleted_at > now() - interval '7 days'
      and (s.scope = 'festivity' or s.week = public.shalom_week())));
end $$;

create or replace function public.band_purge(code text, ids uuid[]) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid; removed integer;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  delete from public.scores s where s.room_id = target and s.id = any(ids) and s.deleted_at < now() - interval '7 days'
    and not exists (select 1 from storage.objects o where o.bucket_id = 'scores' and o.name = s.storage_path);
  get diagnostics removed = row_count;
  return json_build_object('removed', removed);
end $$;

create or replace function public.band_devices(code text) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  return json_build_object('now', now(), 'devices', (select coalesce(json_agg(json_build_object(
      'id', d.id, 'name', d.name, 'platform', d.platform, 'pdfs_ready', d.pdfs_ready, 'pdfs_total', d.pdfs_total, 'last_seen', d.last_seen
    ) order by d.last_seen desc), '[]'::json)
    from public.devices d where d.room_id = target));
end $$;

create or replace function public.band_rename(code text, band_name text) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  if nullif(trim(band_name), '') is null then return json_build_object('error', 'invalid_name'); end if;
  update public.rooms set name = left(trim(band_name), 80) where id = target;
  return json_build_object('band', public.shalom_band_json(target));
end $$;

create or replace function public.band_rotate_code(code text) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  update public.rooms set join_code = public.shalom_new_code() where id = target;
  return json_build_object('band', public.shalom_band_json(target));
end $$;

create or replace function public.band_leave(code text, device uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  target := public.shalom_resolve(code);
  if target is null then return json_build_object('error', 'invalid_code'); end if;
  delete from public.devices where id = device and room_id = target;
  return json_build_object('ok', true);
end $$;

revoke all on function
  public.shalom_code(text), public.shalom_room_for_code(text), public.shalom_new_code(), public.shalom_resolve(text),
  public.shalom_band_json(uuid), public.shalom_scores_json(uuid), public.shalom_touch_device(uuid, uuid, text, text, integer, integer),
  public.shalom_band_folder(text), public.shalom_pdf_removable(text, timestamptz),
  public.band_create(text, uuid, text, text), public.band_join(text, uuid, text, text), public.band_check(text),
  public.band_sync(text, uuid, text, text, integer, integer, text), public.band_add_score(text, text, json),
  public.band_delete_score(text, text, uuid), public.band_restore_score(text, uuid), public.band_trash(text),
  public.band_purge(text, uuid[]), public.band_devices(text), public.band_rename(text, text),
  public.band_rotate_code(text), public.band_leave(text, uuid)
from public, anon, authenticated;
grant execute on function
  public.shalom_band_folder(text), public.shalom_pdf_removable(text, timestamptz),
  public.band_create(text, uuid, text, text), public.band_join(text, uuid, text, text), public.band_check(text),
  public.band_sync(text, uuid, text, text, integer, integer, text), public.band_add_score(text, text, json),
  public.band_delete_score(text, text, uuid), public.band_restore_score(text, uuid), public.band_trash(text),
  public.band_purge(text, uuid[]), public.band_devices(text), public.band_rename(text, text),
  public.band_rotate_code(text), public.band_leave(text, uuid)
to anon, authenticated;
grant execute on function public.shalom_week() to anon, authenticated;

-- APKs anteriores: hinos na lixeira deixam de aparecer para eles também.
drop policy if exists "members read current scores" on public.scores;
create policy "members read current scores" on public.scores for select to authenticated using (
  deleted_at is null and (scope = 'festivity' or week = public.shalom_week())
  and exists (select 1 from public.members m where m.room_id = scores.room_id and m.user_id = auth.uid())
);

-- Storage: o app envia o código no cabeçalho x-shalom-band.
drop policy if exists "band key reads PDFs" on storage.objects;
create policy "band key reads PDFs" on storage.objects for select to anon, authenticated using (
  bucket_id = 'scores'
  and (storage.foldername(name))[2] in ('festivity', public.shalom_week()::text)
  and public.shalom_band_folder((storage.foldername(name))[1])
);
drop policy if exists "band key uploads PDFs" on storage.objects;
create policy "band key uploads PDFs" on storage.objects for insert to anon, authenticated with check (
  bucket_id = 'scores'
  and (storage.foldername(name))[2] in ('festivity', public.shalom_week()::text)
  and public.shalom_band_folder((storage.foldername(name))[1])
);
drop policy if exists "band key removes PDFs" on storage.objects;
create policy "band key removes PDFs" on storage.objects for delete to anon, authenticated using (
  bucket_id = 'scores'
  and public.shalom_band_folder((storage.foldername(name))[1])
  and public.shalom_pdf_removable(name, created_at)
);
commit;

notify pgrst, 'reload schema';
