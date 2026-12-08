import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import { forgetScore, getPdf, getScores, removeScore, savePdf, saveScore } from './db';
import { type Room, type Score, weekKey, isActiveScore, scoreFolder, normalizeCode, BAND_CODE_LENGTH } from './domain';
import { describeUploadError, isConnectionError } from './uploadErrors';
import { nativeAndroid } from './native';

// Conexão pelo código da banda: não existe login nem sessão para expirar.
// Cada pedido leva o código no cabeçalho x-shalom-band (Storage) ou como
// parâmetro (funções band_* do banco). Veja supabase/migrations/20261207_band_key_access.sql.
const url = import.meta.env.VITE_SUPABASE_URL, key = import.meta.env.VITE_SUPABASE_ANON_KEY;
const project = url ?? 'local';
export const BAND_KEY = `shalom-band:${project}`;
const LEGACY_ROOM_KEY = `shalom-room:${project}`;
const DEVICE_KEY = 'shalom-device';
let activeCode = '';

export const cloud = url && key ? createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'shalom-band-auth' },
  global: {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (activeCode) headers.set('x-shalom-band', activeCode);
      return fetch(input, { ...init, headers });
    }
  }
}) : null;
export function requireCloud() { if (!cloud) throw new Error('Configure o Supabase para conectar os aparelhos. Veja o README do projeto.'); return cloud; }

export class BandError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'BandError'; }
}
const messages: Record<string, string> = {
  invalid_code: 'Código não encontrado. Confira as letras e os números com quem enviou o convite.',
  too_many_attempts: 'Muitas tentativas com código errado nesta rede. Aguarde 10 minutos e tente de novo.',
  wrong_week: 'A data deste aparelho não corresponde à semana atual. Ative data e hora automáticas e tente de novo.',
  missing_file: 'O PDF não chegou ao servidor. Tente enviar novamente.',
  invalid_score: 'Os dados do hino são inválidos. Confira nome, grupo e BPM.',
  invalid_name: 'Informe um nome para a banda.',
  not_found: 'Esta partitura não está mais na lixeira.',
  offline: 'Sem conexão com o servidor. Verifique a internet e tente de novo.',
  server_outdated: 'O servidor da banda ainda não foi atualizado para esta versão. Execute a migração 20261207_band_key_access.sql no Supabase.'
};
export const isBandError = (error: unknown, code: string) => error instanceof BandError && error.code === code;
async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  let response;
  try { response = await requireCloud().rpc(name, args); }
  catch { throw new BandError('offline', messages.offline); }
  const { data, error } = response;
  if (error) {
    const detail = `${error.message ?? ''} ${error.code ?? ''}`;
    if (/too_many_attempts/.test(detail)) throw new BandError('too_many_attempts', messages.too_many_attempts);
    if (/PGRST202|Could not find the function/i.test(detail)) throw new BandError('server_outdated', messages.server_outdated);
    if (isConnectionError(error) || !navigator.onLine) throw new BandError('offline', messages.offline);
    throw new BandError('server', `O servidor respondeu com um erro: ${error.message || 'desconhecido'}.`);
  }
  const result = data as { error?: string } | null;
  if (result?.error) throw new BandError(result.error, messages[result.error] ?? `Erro do servidor: ${result.error}.`);
  return data as T;
}

// Banda salva neste aparelho --------------------------------------------------
function validBand(value: unknown): value is Room {
  const band = value as Room | null;
  return !!band && typeof band.id === 'string' && typeof band.name === 'string' && typeof band.code === 'string' && normalizeCode(band.code).length === BAND_CODE_LENGTH;
}
/** Lê a banda deste aparelho. Também aproveita a conexão salva pelas versões até a 0.3.10. */
export function loadBand(): Room | null {
  if (!cloud) return null;
  for (const storageKey of [BAND_KEY, LEGACY_ROOM_KEY]) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (validBand(saved)) { const band = { id: saved.id, name: saved.name, code: normalizeCode(saved.code) }; activeCode = band.code; return band; }
    } catch { /* tenta a próxima chave */ }
  }
  return null;
}
export function saveBand(band: Room | null) {
  activeCode = band?.code ?? '';
  if (band) localStorage.setItem(BAND_KEY, JSON.stringify({ id: band.id, name: band.name, code: band.code }));
  else localStorage.removeItem(BAND_KEY);
  try { localStorage.removeItem(LEGACY_ROOM_KEY); } catch { /* sem efeito na conexão */ }
}
export const currentBandCode = () => activeCode;

// Identificação deste aparelho ----------------------------------------------
export type DeviceInfo = { id: string; name: string };
export function platformName() {
  const agent = navigator.userAgent;
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return 'ipad';
  if (/iPhone|iPod/.test(agent)) return 'iphone';
  if (nativeAndroid || /Android/.test(agent)) return 'android';
  return 'web';
}
function defaultDeviceName() {
  const platform = platformName();
  const base = platform === 'ipad' ? 'iPad' : platform === 'iphone' ? 'iPhone' : platform === 'android' ? (/Mobile/.test(navigator.userAgent) ? 'Celular Android' : 'Tablet Android') : 'Computador';
  return `${base} ${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
}
export function getDevice(): DeviceInfo {
  try {
    const saved = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? 'null');
    if (saved && typeof saved.id === 'string' && /^[0-9a-f-]{36}$/.test(saved.id) && typeof saved.name === 'string' && saved.name.trim()) return saved;
  } catch { /* cria uma nova identificação */ }
  const device = { id: crypto.randomUUID(), name: defaultDeviceName() };
  try { localStorage.setItem(DEVICE_KEY, JSON.stringify(device)); } catch { /* usa nesta abertura */ }
  return device;
}
export function renameDevice(name: string) {
  const device = { ...getDevice(), name: name.trim().slice(0, 60) || defaultDeviceName() };
  localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
  return device;
}
const deviceArgs = () => { const device = getDevice(); return { device: device.id, device_name: device.name, device_platform: platformName() }; };

// Entrada e manutenção da banda ------------------------------------------------
export async function joinBand(code: string) {
  const normalized = normalizeCode(code);
  if (normalized.length !== BAND_CODE_LENGTH) throw new BandError('invalid_code', 'O código da banda tem 12 letras e números.');
  const { band } = await call<{ band: Room }>('band_join', { code: normalized, ...deviceArgs() });
  saveBand(band); return band;
}
export async function createBand(name: string) {
  const { band } = await call<{ band: Room }>('band_create', { band_name: name, ...deviceArgs() });
  saveBand(band); return band;
}
export async function renameBand(room: Room, name: string) { return (await call<{ band: Room }>('band_rename', { code: room.code, band_name: name })).band; }
export async function rotateCode(room: Room) { return (await call<{ band: Room }>('band_rotate_code', { code: room.code })).band; }
export async function leaveBand(room: Room) { try { await call('band_leave', { code: room.code, device: getDevice().id }); } catch { /* sair funciona mesmo offline */ } }

export type BandDevice = { id: string; name: string; platform: string; pdfs_ready: number; pdfs_total: number; last_seen: string };
export async function listDevices(room: Room) { return call<{ now: string; devices: BandDevice[] }>('band_devices', { code: room.code }); }
export type TrashItem = { id: string; title: string; group_name: Score['group']; day: Score['day']; scope: Score['scope']; deleted_at: string; deleted_by: string | null };
export async function listTrash(room: Room) { return call<{ now: string; items: TrashItem[] }>('band_trash', { code: room.code }); }

// Repertório ----------------------------------------------------------------
function fromRow(row: Record<string, unknown>): Score {
  return { id: String(row.id), title: String(row.title), group: row.group_name as Score['group'], day: row.day as Score['day'], week: row.week == null ? null : String(row.week), scope: row.scope === 'festivity' ? 'festivity' : 'weekly', bpm: Number(row.bpm), pages: Number(row.pages), position: Number(row.position), filename: String(row.filename), roomId: String(row.room_id), storagePath: String(row.storage_path), addedBy: row.added_by ? String(row.added_by) : undefined };
}
export type SyncResult = { band: Room; version: string; scores: Score[] | null; trash: number; expired: { id: string; path: string }[] };
/** Uma chamada leve: confirma o código, registra o aparelho e só devolve os hinos quando algo mudou. */
export async function syncBand(room: Room, known: string | null, ready: number, total: number): Promise<SyncResult> {
  const result = await call<{ band: Room; version: string; scores: Record<string, unknown>[] | null; trash: number; expired: { id: string; path: string }[] }>('band_sync', { code: room.code, ...deviceArgs(), ready, total, known });
  return { ...result, scores: result.scores ? result.scores.map(fromRow) : null };
}
/** Atualiza o repertório local; anotações de hinos excluídos ficam guardadas para uma restauração. */
export async function applyScores(room: Room, scores: Score[]) {
  const ids = new Set(scores.map(s => s.id));
  for (const local of await getScores()) if (local.roomId === room.id && isActiveScore(local, weekKey()) && !ids.has(local.id)) await forgetScore(local.id);
  const current = new Map((await getScores()).map(s => [s.id, s]));
  for (const score of scores) {
    const previous = current.get(score.id);
    if (!previous || JSON.stringify({ ...previous }) !== JSON.stringify({ ...previous, ...score })) await saveScore({ ...previous, ...score });
  }
}
export async function purgeExpired(room: Room, expired: { id: string; path: string }[]) {
  if (!expired.length) return;
  await requireCloud().storage.from('scores').remove(expired.map(item => item.path)).catch(() => undefined);
  await call('band_purge', { code: room.code, ids: expired.map(item => item.id) }).catch(() => undefined);
}

export async function downloadPdf(score: Score, refresh = false) {
  const cached = await getPdf(score.id);
  if (cached && (!refresh || !navigator.onLine || !score.storagePath)) return cached;
  if (!score.storagePath) throw new Error('PDF não encontrado neste aparelho.');
  if (!activeCode) loadBand();
  const { data, error } = await requireCloud().storage.from('scores').download(score.storagePath, refresh ? { cacheNonce: String(Date.now()) } : {}, refresh ? { cache: 'no-store' } : undefined);
  if (error) throw new Error('Não foi possível baixar a partitura. Verifique sua conexão.');
  // A full disk must not stop an otherwise successful online reading.
  try { await savePdf(score.id, data); } catch { /* Keep the previous offline copy. */ }
  return data;
}

export async function publishScore(score: Score, file: Blob, room: Room) {
  const client = requireCloud(), path = `${room.id}/${scoreFolder(score)}/${score.id}.pdf`;
  activeCode = room.code;
  // Materialize the PDF before fetch: Android picker files can be backed by a
  // temporary content URI which cannot be streamed reliably through FormData.
  let bytes: ArrayBuffer;
  try { bytes = await file.arrayBuffer(); } catch (error) { throw describeUploadError('leitura do PDF', error); }
  try {
    const upload = await client.storage.from('scores').upload(path, bytes, { contentType: 'application/pdf', upsert: false });
    if (upload.error) throw upload.error;
  } catch (error) { throw describeUploadError('envio do PDF', error); }
  const device = getDevice();
  const args = { code: room.code, device_name: device.name, score: { id: score.id, title: score.title, group_name: score.group, day: score.day, week: score.week, scope: score.scope ?? 'weekly', bpm: score.bpm, pages: score.pages, position: score.position, filename: score.filename } };
  try {
    // O cadastro é idempotente: repetir após uma resposta perdida não duplica o hino.
    try { await call('band_add_score', args); }
    catch (error) { if (isBandError(error, 'offline')) await call('band_add_score', args); else throw error; }
  } catch (error) {
    if (isBandError(error, 'offline')) throw describeUploadError('cadastro do hino', new Error('Failed to fetch'));
    await client.storage.from('scores').remove([path]).catch(() => undefined);
    throw error instanceof BandError ? new Error(`Falha durante cadastro do hino: ${error.message}`) : describeUploadError('cadastro do hino', error);
  }
  await saveScore({ ...score, roomId: room.id, storagePath: path, addedBy: device.name }, file);
}

/** Excluir manda para a lixeira da banda por 7 dias; qualquer aparelho pode restaurar. */
export async function deleteScore(score: Score) {
  const band = loadBand();
  if (score.roomId && band && band.id === score.roomId) {
    await call('band_delete_score', { code: band.code, device_name: getDevice().name, score_id: score.id });
    await forgetScore(score.id);
  } else await removeScore(score.id);
}
export async function restoreScore(room: Room, id: string) { await call('band_restore_score', { code: room.code, score_id: id }); }

// Aviso instantâneo entre aparelhos; a verificação a cada 30 s cobre falhas.
let channel: RealtimeChannel | null = null;
export function listenBand(room: Room, onChange: () => void) {
  if (!cloud) return () => {};
  const current = cloud.channel(`shalom-band-${room.id}`, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'changed' }, () => onChange()).subscribe();
  channel = current;
  return () => { if (channel === current) channel = null; void cloud.removeChannel(current); };
}
export function announceChange() {
  try { void channel?.send({ type: 'broadcast', event: 'changed', payload: {} }).catch(() => undefined); } catch { /* a verificação periódica cobre */ }
}
