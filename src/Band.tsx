import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Check, CloudDownload, Copy, Info, KeyRound, LoaderCircle, LogOut, Pencil, RefreshCw, RotateCcw, Share2, Smartphone, Tablet, Trash2, TriangleAlert, Users, Monitor } from 'lucide-react';
import { ModalFrame, ConfirmDialog } from './Modal';
import { BAND_CODE_LENGTH, extractCode, formatCode, type Room } from './domain';
import { cloud, createBand, getDevice, joinBand, listDevices, listTrash, renameBand, renameDevice, restoreScore, rotateCode, saveBand, type BandDevice, type TrashItem } from './sync';
import { shareInvitation, shareCancelled } from './sharing';

export function relativeTime(when: string | number, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - new Date(when).getTime()) / 60000));
  if (minutes < 2) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'ontem' : `há ${days} dias`;
}

/** Indicador para conferir antes do culto se todos os PDFs estão no aparelho. */
export function Readiness({ ready, total, connected, syncing }: { ready: number; total: number; connected: boolean; syncing?: boolean }) {
  const done = total > 0 && ready >= total;
  return <div className={`readiness ${done ? 'done' : ''}`} aria-live="polite">
    <span className="readiness-icon">{done ? <Check size={18} /> : syncing ? <LoaderCircle className="spin" size={18} /> : <CloudDownload size={18} />}</span>
    <span><strong>{total === 0 ? 'Nenhuma partitura ainda' : done ? 'Pronto para o culto' : `${ready} de ${total} PDFs neste aparelho`}</strong>
      <small>{total === 0 ? connected ? 'Os hinos enviados pela banda aparecem aqui.' : 'Entre na banda para receber os hinos.' : done ? `Todos os ${total} PDFs abrem sem internet.` : syncing ? 'Baixando as partituras…' : 'Conecte à internet para baixar o restante.'}</small></span>
  </div>;
}

export function ConnectModal({ initialCode = '', onClose, onConnected }: { initialCode?: string; onClose: () => void; onConnected: (room: Room) => void }) {
  const [tab, setTab] = useState<'join' | 'create'>('join');
  const [code, setCode] = useState(extractCode(initialCode)), [deviceName, setDeviceName] = useState(() => getDevice().name), [bandName, setBandName] = useState('Banda Shalom');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError('');
    try {
      renameDevice(deviceName);
      onConnected(tab === 'join' ? await joinBand(code) : await createBand(bandName));
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível conectar.'); }
    finally { setBusy(false); }
  }
  const switchTab = (next: 'join' | 'create') => { setTab(next); setError(''); };
  return <ModalFrame title={tab === 'join' ? 'Entrar na banda' : 'Criar uma banda'} description={tab === 'join' ? 'Digite o código que a banda compartilhou. Não é preciso criar conta.' : 'Crie a banda e compartilhe o código com os músicos.'} onClose={onClose}>
    {!cloud ? <><div className="setup-note"><Info size={22} /><div><strong>A conexão entre aparelhos precisa ser ativada</strong><p>O app já funciona com PDFs neste aparelho. Para distribuir para a banda, configure o projeto gratuito do Supabase conforme o README.</p></div></div><button className="button primary full" onClick={onClose}>Entendi</button></> : <>
      <div className="segmented wide"><button type="button" className={tab === 'join' ? 'active' : ''} onClick={() => switchTab('join')}><Tablet size={16} />Tenho o código</button><button type="button" className={tab === 'create' ? 'active' : ''} onClick={() => switchTab('create')}><Users size={16} />Criar banda</button></div>
      <form onSubmit={submit}>
        {tab === 'join' ? <label>Código da banda<input className="code-input" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="K7QP-3MX9-2HDA" value={formatCode(code)} onChange={e => setCode(extractCode(e.target.value))} required /><small>Pode colar a mensagem do convite inteira: o código é reconhecido.</small></label>
          : <label>Nome da banda<input value={bandName} maxLength={80} onChange={e => setBandName(e.target.value)} required /></label>}
        <label>Nome deste aparelho<input value={deviceName} maxLength={60} onChange={e => setDeviceName(e.target.value)} placeholder="Tablet do teclado" /><small>Aparece para a banda na lista de aparelhos.</small></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button primary full" disabled={busy || (tab === 'join' && code.length !== BAND_CODE_LENGTH)} type="submit">{busy ? <LoaderCircle className="spin" size={18} /> : <ArrowUpRight size={18} />}{tab === 'join' ? 'Entrar na banda' : 'Criar banda'}</button>
      </form>
    </>}
  </ModalFrame>;
}

const platformIcon = (platform: string) => platform === 'iphone' ? Smartphone : platform === 'web' ? Monitor : Tablet;
const groupLabel = (item: TrashItem) => `${item.group_name}${item.scope === 'festivity' ? ' · Festividade' : item.day === 'sunday' ? ' · Domingo' : ' · Sábado'}`;

export function BandView({ room, online, syncing, lastSync, ready, total, trashCount, codeProblem, onSync, onRoomChange, onDisconnect, onRestored, notify }: {
  room: Room; online: boolean; syncing: boolean; lastSync: number | null; ready: number; total: number; trashCount: number; codeProblem: boolean;
  onSync: () => void; onRoomChange: (room: Room) => void; onDisconnect: () => Promise<void>; onRestored: () => void; notify: (message: string) => void;
}) {
  const [devices, setDevices] = useState<{ now: string; devices: BandDevice[] } | null>(null), [trash, setTrash] = useState<TrashItem[]>([]);
  const [editing, setEditing] = useState<'band' | 'device' | null>(null), [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState<'rotate' | 'leave' | null>(null), [restoring, setRestoring] = useState('');
  const [device, setDevice] = useState(getDevice);
  const refresh = useCallback(async () => {
    if (!online) return;
    try { setDevices(await listDevices(room)); } catch { /* lista é informativa */ }
    try { setTrash((await listTrash(room)).items); } catch { /* idem */ }
  }, [room, online]);
  useEffect(() => { if (!syncing) void refresh(); }, [refresh, syncing, trashCount]);
  async function saveName(event: React.FormEvent) {
    event.preventDefault();
    try {
      if (editing === 'band') { const updated = await renameBand(room, draft); saveBand(updated); onRoomChange(updated); notify('Nome da banda atualizado em todos os aparelhos.'); }
      else { setDevice(renameDevice(draft)); onSync(); notify('Nome do aparelho atualizado.'); }
      setEditing(null);
    } catch (e) { notify(e instanceof Error ? e.message : 'Não foi possível salvar o nome.'); }
  }
  async function restore(item: TrashItem) {
    setRestoring(item.id);
    try { await restoreScore(room, item.id); setTrash(list => list.filter(entry => entry.id !== item.id)); onRestored(); notify(`${item.title} voltou para o repertório.`); }
    catch (e) { notify(e instanceof Error ? e.message : 'Não foi possível restaurar.'); }
    finally { setRestoring(''); }
  }
  const share = () => void shareInvitation(room).then(result => { if (result === 'copied') notify('Convite copiado. Cole no aplicativo desejado.'); }).catch(error => { if (!shareCancelled(error)) notify('Não foi possível compartilhar o convite. Use Copiar código.'); });
  const copy = () => void navigator.clipboard.writeText(formatCode(room.code)).then(() => notify('Código copiado.')).catch(() => notify(`Código da banda: ${formatCode(room.code)}`));
  const serverNow = devices ? new Date(devices.now).getTime() : Date.now();
  return <>
    <div className="page-heading"><div><h1>Banda</h1><p>Todos os aparelhos têm o mesmo acesso: ler, enviar, excluir e restaurar.</p></div></div>
    {codeProblem && <div className="code-problem" role="alert"><TriangleAlert size={20} /><div><strong>O código desta banda foi trocado</strong><p>As partituras salvas continuam aqui. Peça o novo código a alguém da banda e toque em Desconectar para entrar com ele.</p></div></div>}
    <section className="connection-card band-card">
      {editing === 'band' ? <form className="inline-edit" onSubmit={saveName}><input aria-label="Nome da banda" value={draft} maxLength={80} onChange={e => setDraft(e.target.value)} autoFocus /><button className="button small primary" type="submit">Salvar</button><button className="button small ghost" type="button" onClick={() => setEditing(null)}>Cancelar</button></form>
        : <h2 className="band-name">{room.name}<button className="icon-button" aria-label="Renomear banda" onClick={() => { setDraft(room.name); setEditing('band'); }}><Pencil size={16} /></button></h2>}
      <p className="band-sync-line">{!online ? 'Sem internet · as partituras salvas continuam disponíveis' : syncing ? 'Atualizando…' : lastSync ? `Atualizado ${relativeTime(lastSync)}` : 'Aguardando a primeira atualização'}</p>
      <Readiness ready={ready} total={total} connected syncing={syncing} />
      <div className="band-code-block"><span className="band-code-label">Código da banda</span><div className="room-code"><span aria-label={`Código da banda ${room.code.split('').join(' ')}`}>{formatCode(room.code)}</span><button className="icon-button" aria-label="Copiar código" onClick={copy}><Copy size={20} /></button></div></div>
      <div className="connection-actions">
        <button className="button primary" disabled={syncing || !online} onClick={onSync}><RefreshCw size={17} className={syncing ? 'spin' : ''} />Atualizar repertório</button>
        <button className="button ghost" onClick={share}><Share2 size={17} />Compartilhar banda</button>
        <button className="button ghost" disabled={!online} onClick={() => setConfirm('rotate')}><KeyRound size={17} />Trocar código</button>
      </div>
    </section>

    <section className="settings-card band-section">
      <h2>Este aparelho</h2>
      {editing === 'device' ? <form className="inline-edit" onSubmit={saveName}><input aria-label="Nome deste aparelho" value={draft} maxLength={60} onChange={e => setDraft(e.target.value)} autoFocus /><button className="button small primary" type="submit">Salvar</button><button className="button small ghost" type="button" onClick={() => setEditing(null)}>Cancelar</button></form>
        : <div className="setting-row"><span className="setting-icon"><Tablet /></span><div><strong>{device.name}</strong><p>Fica conectado até você tocar em Desconectar. Não há sessão que expire.</p></div><button className="button small ghost" onClick={() => { setDraft(device.name); setEditing('device'); }}><Pencil size={15} />Renomear</button></div>}
      <div className="setting-row"><span className="setting-icon"><LogOut /></span><div><strong>Desconectar</strong><p>Remove as partituras da banda deste aparelho. Use para trocar de banda ou de código.</p></div><button className="button small ghost" onClick={() => setConfirm('leave')}>Desconectar</button></div>
    </section>

    <section className="settings-card band-section">
      <h2>Aparelhos da banda{devices && <span className="section-count">{devices.devices.length}</span>}</h2>
      {!devices ? <p className="section-empty">{online ? 'Carregando aparelhos…' : 'Conecte à internet para ver os aparelhos.'}</p>
        : <ul className="device-list">{devices.devices.map(item => {
          const Icon = platformIcon(item.platform), fresh = serverNow - new Date(item.last_seen).getTime() < 120000, done = item.pdfs_total > 0 && item.pdfs_ready >= item.pdfs_total;
          return <li key={item.id}><span className="setting-icon"><Icon /></span><div><strong>{item.name}{item.id === device.id && <b className="self-tag">Este aparelho</b>}</strong><p><i className={`presence ${fresh ? 'on' : ''}`} />{fresh ? 'Online agora' : `Visto ${relativeTime(item.last_seen, serverNow)}`}</p></div><span className={`device-ready ${done ? 'done' : ''}`}>{item.pdfs_total ? `${item.pdfs_ready}/${item.pdfs_total} PDFs` : 'Sem PDFs'}</span></li>;
        })}</ul>}
    </section>

    <section className="settings-card band-section">
      <h2>Lixeira{trash.length > 0 && <span className="section-count">{trash.length}</span>}</h2>
      <p className="section-note">Partituras excluídas ficam aqui por 7 dias e podem ser restauradas por qualquer aparelho.</p>
      {trash.length ? <ul className="device-list trash-list">{trash.map(item => <li key={item.id}><span className="setting-icon"><Trash2 /></span><div><strong>{item.title}</strong><p>{groupLabel(item)} · excluída {relativeTime(item.deleted_at)}{item.deleted_by ? ` por ${item.deleted_by}` : ''}</p></div><button className="button small ghost" disabled={!!restoring || !online} onClick={() => void restore(item)}>{restoring === item.id ? <LoaderCircle className="spin" size={15} /> : <RotateCcw size={15} />}Restaurar</button></li>)}</ul>
        : <p className="section-empty">A lixeira está vazia.</p>}
    </section>

    {confirm === 'rotate' && <ConfirmDialog title="Trocar o código da banda" description="Um novo código será criado. Os outros aparelhos vão precisar digitar o novo código para continuar recebendo hinos." note="Use quando o código tiver sido compartilhado com quem não é da banda. As partituras e a lixeira continuam iguais." confirm="Trocar código" onClose={() => setConfirm(null)} onConfirm={async () => { const updated = await rotateCode(room); saveBand(updated); onRoomChange(updated); setConfirm(null); notify(`Novo código: ${formatCode(updated.code)}. Compartilhe com a banda.`); }} />}
    {confirm === 'leave' && <ConfirmDialog title="Desconectar este aparelho" description={`As partituras de ${room.name} serão removidas deste aparelho.`} note="Para voltar, basta digitar o código da banda de novo." confirm="Desconectar" onClose={() => setConfirm(null)} onConfirm={async () => { await onDisconnect(); setConfirm(null); }} />}
  </>;
}
