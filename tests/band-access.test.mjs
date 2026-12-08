import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');

test('acesso pelo código da banda, sem login e com acesso igual para todos', async t => {
  const db = new PGlite();
  const owner = '11111111-1111-4111-8111-111111111111', outsider = '33333333-3333-4333-8333-333333333333';
  const band = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const tablet = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', phone = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key,email text,is_anonymous boolean default false);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
    create table public.rooms(id uuid primary key default gen_random_uuid(),name text not null default 'Banda Shalom',owner_id uuid not null unique references auth.users,join_code text not null unique,created_at timestamptz not null default now());
    create table public.members(user_id uuid primary key references auth.users,room_id uuid references public.rooms);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner_id text,created_at timestamptz default now());
    create function storage.foldername(path text) returns text[] language sql immutable as $$ select (string_to_array(path,'/'))[1:array_length(string_to_array(path,'/'),1)-1] $$;
    create function public.shalom_week() returns date language sql stable as $$ select date '2026-12-07' $$;
  `);
  await db.exec(schema.match(/create table if not exists public.scores \([\s\S]+?\r?\n\);/)[0]);
  await db.exec(`
    alter table public.rooms enable row level security; alter table public.members enable row level security;
    alter table public.scores enable row level security; alter table storage.objects enable row level security;
    grant usage on schema public,auth,storage to anon,authenticated;
    grant select on public.rooms,public.members,public.scores to authenticated;
    grant insert,delete on public.scores to authenticated;
    grant select,insert,delete on storage.objects to anon,authenticated;
    create policy own_membership on public.members for select to authenticated using(user_id=auth.uid());
  `);
  await db.query('insert into auth.users(id,email) values($1,$2),($3,$4)', [owner, 'owner@test.local', outsider, 'outsider@test.local']);
  await db.query('insert into public.rooms(id,name,owner_id,join_code) values($1,$2,$3,$4),($5,$6,$7,$8)', [band, 'Shalom', owner, 'A1B2C3D4E5F6', other, 'Outra', outsider, 'F6E5D4C3B2A1']);
  await db.query('insert into public.members values($1,$2),($3,$4)', [owner, band, outsider, other]);
  for (const file of ['20261010_multiple_directors.sql', '20261013_director_access.sql', '20261010_fix_pdf_storage_policies.sql', '20261010_festivities.sql', '20261018_member_uploads.sql'])
    await db.exec(await migration(file));
  const current = await migration('20261207_band_key_access.sql');
  await db.exec(current); await db.exec(current); // pode ser executado de novo

  async function anon(code = null, ip = '200.0.0.1') {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','{}',false),set_config('request.headers',$1,false)",
      [JSON.stringify({ 'x-forwarded-for': ip, ...(code ? { 'x-shalom-band': code } : {}) })]);
    await db.exec('set role anon');
  }
  const rpc = async (name, args) => (await db.query(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) as result`, args)).rows[0].result;
  const scoreId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', path = `${band}/2026-12-07/${scoreId}.pdf`;
  const score = { id: scoreId, title: 'Grandioso és Tu', group_name: 'Jovens', day: 'saturday', week: '2026-12-07', scope: 'weekly', bpm: 72, pages: 2, position: 0, filename: 'grandioso.pdf' };

  await t.test('entra com o código existente, aceita espaços, traços e minúsculas e registra o aparelho', async () => {
    await anon();
    const joined = await rpc('band_join', [' a1b2-c3d4-e5f6 ', tablet, 'Tablet do teclado', 'android']);
    assert.deepEqual(joined.band, { id: band, name: 'Shalom', code: 'A1B2C3D4E5F6' });
    assert.equal((await rpc('band_join', ['ZZZZZZZZZZZZ', tablet, 'x', 'web'])).error, 'invalid_code');
    const devices = await rpc('band_devices', ['A1B2C3D4E5F6']);
    assert.equal(devices.devices.length, 1);
    assert.equal(devices.devices[0].name, 'Tablet do teclado');
  });

  await t.test('anônimo não lê tabelas diretamente', async () => {
    await anon('A1B2C3D4E5F6');
    await assert.rejects(db.query('select * from public.scores'), /permission denied/);
    await assert.rejects(db.query('select * from public.devices'), /permission denied/);
    await assert.rejects(db.query('select * from public.rooms'), /permission denied/);
    await assert.rejects(db.query("select public.shalom_room_for_code('A1B2C3D4E5F6')"), /permission denied/);
  });

  await t.test('envio exige o PDF no Storage da própria banda e é idempotente', async () => {
    await anon('A1B2C3D4E5F6');
    assert.equal((await rpc('band_add_score', ['A1B2C3D4E5F6', 'Tablet', JSON.stringify(score)])).error, 'missing_file');
    await db.query('insert into storage.objects(bucket_id,name) values($1,$2)', ['scores', path]);
    assert.equal((await rpc('band_add_score', ['A1B2C3D4E5F6', 'Tablet', JSON.stringify(score)])).ok, true);
    assert.equal((await rpc('band_add_score', ['A1B2C3D4E5F6', 'Tablet', JSON.stringify(score)])).ok, true);
    assert.equal((await rpc('band_add_score', ['A1B2C3D4E5F6', 'Tablet', JSON.stringify({ ...score, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', week: '2026-11-30' })])).error, 'wrong_week');
    const invalid = 'ffffffff-ffff-4fff-8fff-ffffffffffff', invalidPath = `${band}/2026-12-07/${invalid}.pdf`;
    await db.query('insert into storage.objects(bucket_id,name) values($1,$2)', ['scores', invalidPath]);
    assert.equal((await rpc('band_add_score', ['A1B2C3D4E5F6', 'Tablet', JSON.stringify({ ...score, id: invalid, bpm: 999 })])).error, 'invalid_score');
    assert.equal((await db.query('delete from storage.objects where name = $1 returning name', [invalidPath])).rows.length, 1);
  });

  await t.test('Storage respeita o código do cabeçalho e isola outras bandas', async () => {
    await anon('A1B2C3D4E5F6');
    assert.equal((await db.query('select name from storage.objects')).rows.length, 1);
    await db.query('insert into storage.objects(bucket_id,name) values($1,$2)', ['scores', `${band}/festivity/x.pdf`]);
    await assert.rejects(db.query('insert into storage.objects(bucket_id,name) values($1,$2)', ['scores', `${other}/festivity/x.pdf`]), /row-level security/);
    await assert.rejects(db.query('insert into storage.objects(bucket_id,name) values($1,$2)', ['scores', `${band}/2026-11-30/x.pdf`]), /row-level security/);
    await anon('F6E5D4C3B2A1');
    assert.equal((await db.query('select name from storage.objects')).rows.length, 0);
    await anon();
    assert.equal((await db.query('select name from storage.objects')).rows.length, 0);
    // Envio incompleto recente pode ser limpo; PDF publicado não.
    await anon('A1B2C3D4E5F6');
    assert.equal((await db.query('delete from storage.objects returning name')).rows.map(r => r.name).join(), `${band}/festivity/x.pdf`);
  });

  await t.test('sincronização devolve hinos só quando a versão muda e atualiza o aparelho', async () => {
    await anon();
    const first = await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', 3, 4, null]);
    assert.equal(first.scores.length, 1);
    assert.equal(first.scores[0].added_by, 'Tablet');
    const again = await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', 4, 4, first.version]);
    assert.equal(again.scores, null);
    const devices = (await rpc('band_devices', ['A1B2C3D4E5F6'])).devices;
    assert.deepEqual(devices.map(d => d.name).sort(), ['Celular', 'Tablet do teclado']);
    assert.equal(devices.find(d => d.name === 'Celular').pdfs_ready, 4);
  });

  await t.test('qualquer aparelho exclui para a lixeira e restaura', async () => {
    await anon();
    const before = await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', null, null, null]);
    await rpc('band_delete_score', ['A1B2C3D4E5F6', 'Celular', scoreId]);
    const after = await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', null, null, before.version]);
    assert.equal(after.scores.length, 0);
    assert.equal(after.trash, 1);
    const trash = await rpc('band_trash', ['A1B2C3D4E5F6']);
    assert.equal(trash.items[0].deleted_by, 'Celular');
    assert.equal((await rpc('band_restore_score', ['A1B2C3D4E5F6', scoreId])).ok, true);
    assert.equal((await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', null, null, after.version])).scores.length, 1);
    assert.equal((await rpc('band_delete_score', ['F6E5D4C3B2A1', 'Intruso', scoreId])).ok, true);
    assert.equal((await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', null, null, null])).scores.length, 1, 'outra banda não exclui');
  });

  await t.test('APKs antigos deixam de ver hinos da lixeira', async () => {
    await anon();
    await rpc('band_delete_score', ['A1B2C3D4E5F6', 'Celular', scoreId]);
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims','{}',false)", [owner]);
    await db.exec('set role authenticated');
    assert.equal((await db.query('select id from public.scores')).rows.length, 0);
    await anon();
    await rpc('band_restore_score', ['A1B2C3D4E5F6', scoreId]);
  });

  await t.test('lixeira vencida libera o PDF para remoção e depois apaga o cadastro', async () => {
    await db.exec('reset role');
    await db.query("update public.scores set deleted_at = now() - interval '8 days', deleted_by = 'Celular' where id = $1", [scoreId]);
    await anon('A1B2C3D4E5F6');
    const sync = await rpc('band_sync', ['A1B2C3D4E5F6', phone, 'Celular', 'web', null, null, null]);
    assert.deepEqual(sync.expired, [{ id: scoreId, path }]);
    assert.equal((await rpc('band_purge', ['A1B2C3D4E5F6', `{${scoreId}}`])).removed, 0, 'PDF ainda existe');
    assert.equal((await db.query('delete from storage.objects where name = $1 returning name', [path])).rows.length, 1);
    assert.equal((await rpc('band_purge', ['A1B2C3D4E5F6', `{${scoreId}}`])).removed, 1);
  });

  await t.test('cria banda sem conta, com código legível, renomeia e troca o código', async () => {
    await anon();
    const created = (await rpc('band_create', ['Banda Nova', tablet, 'Tablet', 'android'])).band;
    assert.match(created.code, /^[A-HJ-NP-Z2-9]{12}$/);
    assert.equal((await rpc('band_rename', [created.code, 'Louvor Central'])).band.name, 'Louvor Central');
    const rotated = (await rpc('band_rotate_code', [created.code])).band;
    assert.notEqual(rotated.code, created.code);
    assert.equal((await rpc('band_check', [created.code])).error, 'invalid_code');
    assert.equal((await rpc('band_check', [rotated.code])).band.id, created.id);
    // O aparelho foi movido para a nova banda.
    assert.equal((await rpc('band_devices', ['A1B2C3D4E5F6'])).devices.some(d => d.id === tablet), false);
    await rpc('band_leave', [rotated.code, tablet]);
    assert.equal((await rpc('band_devices', [rotated.code])).devices.length, 0);
  });

  await t.test('muitas tentativas com código errado bloqueiam o mesmo endereço', async () => {
    await anon(null, '10.9.9.9');
    for (let i = 0; i < 40; i++) assert.equal((await rpc('band_join', ['AAAAAAAAAAAA', phone, 'x', 'web'])).error, 'invalid_code');
    await assert.rejects(rpc('band_join', ['A1B2C3D4E5F6', phone, 'x', 'web']), /too_many_attempts/);
    await anon(null, '10.9.9.10');
    assert.equal((await rpc('band_join', ['A1B2C3D4E5F6', phone, 'Celular', 'web'])).band.id, band);
  });
  await db.close();
});
