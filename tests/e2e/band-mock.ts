import type { Page, Route } from '@playwright/test';

// Simula o Supabase da versão 0.4: funções band_* e Storage com o cabeçalho x-shalom-band.
export const base = 'https://vzccxwihuhcjydyjrzym.supabase.co';
export const roomId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const bandCode = 'K7QP3MX92HDA';
export const bandKey = `shalom-band:${base}`;

export type BandCalls = {
  rows: Record<string, unknown>[]; rpc: { name: string; body: Record<string, unknown> }[]; uploads: { path: string; type?: string; band?: string; body?: Buffer }[];
  removals: number; trash: Record<string, unknown>[]; downloads: string[]; headers: (string | undefined)[];
};
export type BandOptions = {
  connected?: boolean; failUpload?: boolean; failUploadAt?: number; loseFirstRegistration?: boolean; codeRejected?: boolean;
  pdf?: Buffer; devices?: Record<string, unknown>[];
};

export async function mockBand(page: Page, options: BandOptions = {}) {
  const calls: BandCalls = { rows: [], rpc: [], uploads: [], removals: 0, trash: [], downloads: [], headers: [] };
  let revision = 0, lostRegistration = false, uploadAttempts = 0;
  const band = { id: roomId, name: 'Banda Shalom', code: bandCode };
  await page.routeWebSocket(/wss:\/\/vzccxwihuhcjydyjrzym\.supabase\.co\/.*/, ws => ws.close());
  await page.route(`${base}/**`, async (route: Route) => {
    const req = route.request(), url = new URL(req.url());
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS' } });
    calls.headers.push(req.headers()['x-shalom-band']);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.slice('/rest/v1/rpc/'.length), body = req.postDataJSON() ?? {};
      calls.rpc.push({ name, body });
      const valid = String(body.code ?? '') === bandCode && !options.codeRejected;
      if (name !== 'band_create' && !valid) return json({ error: 'invalid_code' });
      switch (name) {
        case 'band_join': return json({ band });
        case 'band_sync': {
          const version = `${revision}@week`;
          return json({ band, version, scores: body.known === version ? null : calls.rows.filter(row => !row.deleted_at), trash: calls.trash.length, expired: [] });
        }
        case 'band_add_score': {
          const score = body.score as Record<string, unknown>;
          const path = `${roomId}/${score.scope === 'festivity' ? 'festivity' : score.week}/${score.id}.pdf`;
          if (!calls.rows.some(row => row.id === score.id)) { calls.rows.push({ ...score, room_id: roomId, storage_path: path, added_by: body.device_name }); revision++; }
          if (options.loseFirstRegistration && !lostRegistration) { lostRegistration = true; return route.abort('failed'); }
          return json({ ok: true, path });
        }
        case 'band_delete_score': {
          const index = calls.rows.findIndex(row => row.id === body.score_id);
          if (index >= 0) { const [row] = calls.rows.splice(index, 1); calls.trash.push({ ...row, deleted_at: new Date().toISOString(), deleted_by: body.device_name }); revision++; }
          return json({ ok: true });
        }
        case 'band_restore_score': {
          const index = calls.trash.findIndex(row => row.id === body.score_id);
          if (index < 0) return json({ error: 'not_found' });
          const [row] = calls.trash.splice(index, 1); calls.rows.push({ ...row, deleted_at: null }); revision++;
          return json({ ok: true });
        }
        case 'band_trash': return json({ now: new Date().toISOString(), items: calls.trash });
        case 'band_devices': return json({ now: new Date().toISOString(), devices: options.devices ?? [{ id: 'other-device', name: 'Tablet do teclado', platform: 'android', pdfs_ready: 2, pdfs_total: 2, last_seen: new Date().toISOString() }] });
        case 'band_rotate_code': return json({ band: { ...band, code: 'NEWC0DE23456' } });
        case 'band_rename': return json({ band: { ...band, name: String(body.band_name) } });
        case 'band_leave': case 'band_purge': return json({ ok: true });
        default: return json({ error: 'unknown' });
      }
    }
    if (url.pathname.startsWith('/storage/v1/object/scores/') && req.method() === 'POST') {
      const path = url.pathname.slice('/storage/v1/object/scores/'.length), type = req.headers()['content-type'];
      // Reproduz um transporte que não consegue enviar arquivos do seletor em multipart.
      uploadAttempts++;
      if (options.failUpload || options.failUploadAt === uploadAttempts || type?.startsWith('multipart/')) return route.abort('failed');
      calls.uploads.push({ path, type, band: req.headers()['x-shalom-band'], body: req.postDataBuffer() ?? undefined });
      return json({ Id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', Key: `scores/${path}` });
    }
    if (url.pathname.startsWith('/storage/v1/object/scores') && req.method() === 'DELETE') { calls.removals++; return json([]); }
    if (url.pathname.startsWith('/storage/v1/object/scores/') && req.method() === 'GET') {
      calls.downloads.push(url.pathname);
      if (!options.pdf) return json({ error: 'not found' }, 404);
      return route.fulfill({ contentType: 'application/pdf', body: options.pdf });
    }
    return json(null);
  });
  if (options.connected !== false) await page.addInitScript(({ bandKey, band }) => {
    if (!sessionStorage.getItem('band-mock-ready')) { localStorage.setItem(bandKey, JSON.stringify(band)); sessionStorage.setItem('band-mock-ready', '1'); }
  }, { bandKey, band });
  return calls;
}
