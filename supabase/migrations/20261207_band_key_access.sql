-- Shalom 0.4.0: acesso pelo código da banda, sem login e sem hierarquia.
-- Cada aparelho guarda apenas o código. Não há sessão para expirar, nem limite
-- de login anônimo por rede. Todos os aparelhos da banda têm o mesmo acesso.
-- Preserva bandas, códigos, hinos e PDFs. Pode ser executado mais de uma vez.
-- As regras antigas continuam ativas para os APKs anteriores até a atualização.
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
