import { useCallback, useEffect, useRef, useState } from 'react';
import { PDFDocument } from 'pdf-lib';
import { Music2, CalendarDays, BookOpen, Users, Settings2, Plus, Search, ChevronDown, ChevronRight, ArrowUpRight, FileMusic, CloudDownload, Check, WifiOff, X, UploadCloud, Smartphone, Tablet, ShieldCheck, LoaderCircle, RefreshCw, Trash2, Info, Sparkles, Download, PartyPopper, TriangleAlert, HardDrive } from 'lucide-react';
import { GROUPS, MAX_PDF_BYTES, extractCode, formatDate, sortScores, validBpm, weekKey, weekendDate, isActiveScore, isFestivity, type ScoreScope, type Day, type Group, type Room, type Score } from './domain';
import { clearExpired, getPdf, getScores, removeScore, saveScore } from './db';
import { announceChange, applyScores, cloud, deleteScore, downloadPdf, isBandError, leaveBand, listenBand, loadBand, publishScore, purgeExpired, restoreScore, saveBand, syncBand } from './sync';
import { loadDemo } from './demo';
import Reader from './Reader';
import Festivities from './Festivities';
import { hasAppUpdate, updateApp, appVersion } from './pwa';
import { nativeAndroid, readerDisplay, programs } from './native';
import { importDrivePdfs } from './driveImport';
import ProgramImport from './ProgramImport';
import { ModalFrame, ConfirmDialog } from './Modal';
import { BandView, ConnectModal, Readiness } from './Band';

type View = 'week' | 'library' | 'festivity' | 'band' | 'settings';
type Modal = 'upload' | 'connect' | 'program' | null;
type ToastAction = { label: string; run: () => Promise<void> };
const navigation = [ { id: 'week' as View, title: 'Repertório', icon: CalendarDays }, { id: 'festivity' as View, title: 'Festividade', icon: PartyPopper }, { id: 'library' as View, title: 'Partituras', icon: BookOpen }, { id: 'band' as View, title: 'Nossa banda', icon: Users }, { id: 'settings' as View, title: 'Ajustes', icon: Settings2 } ];
const groupClass = (group: Group) => `group-${GROUPS.indexOf(group)}`;

function Upload({ room, position, scope = 'weekly', initialGroup = 'Grupo de louvor', onClose, onSaved }: { room: Room | null; position: number; scope?: ScoreScope; initialGroup?: Group; onClose: () => void; onSaved: (group: Group) => void }) {
  const [files, setFiles] = useState<File[]>([]), [title, setTitle] = useState('');
  const [day, setDay] = useState<Day>('saturday'), [group, setGroup] = useState<Group>(initialGroup), [bpm, setBpm] = useState(80);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [progress, setProgress] = useState('');
  function choose(list: FileList | File[] | null) { const chosen = Array.from(list ?? []); setFiles(chosen); setTitle(chosen.length === 1 ? chosen[0].name.replace(/\.pdf$/i, '') : ''); setError(''); }
  async function fromDrive() {
    if (busy) return;
    setBusy(true); setError(''); setProgress('Abrindo arquivos…');
    try { const selected = await importDrivePdfs(); if (selected.length) choose(selected); }
    catch (error) { setError(error instanceof Error ? error.message : 'Não foi possível importar os PDFs. Verifique a conexão com o Drive.'); }
    finally { setBusy(false); setProgress(''); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!files.length || busy) return;
    setBusy(true); setError(''); let completed = 0;
    try {
      // Validate the whole batch before publishing any file.
      const documents = [];
      for (const file of files) {
        if (file.size > MAX_PDF_BYTES) throw new Error(`${file.name}: o limite é de 20 MB por PDF.`);
        if (!file.name.toLowerCase().endsWith('.pdf')) throw new Error('Escolha apenas arquivos PDF.');
        let pdf; try { pdf = await PDFDocument.load(await file.arrayBuffer()); } catch { throw new Error(`${file.name}: PDF inválido ou protegido por senha.`); }
        if (!pdf.getPageCount()) throw new Error(`${file.name}: o PDF está vazio.`);
        documents.push({ file, pages: pdf.getPageCount() });
      }
      for (const [i, { file, pages }] of documents.entries()) {
        setProgress(`Enviando ${i + 1} de ${files.length}…`);
        const score: Score = { id: crypto.randomUUID(), title: (files.length === 1 ? title.trim() : file.name.replace(/\.pdf$/i, '')).slice(0,120), day, group, scope, bpm: validBpm(bpm), week: scope === 'festivity' ? null : weekKey(), pages, position: position + i, filename: file.name };
        if (!score.title) throw new Error('Informe o nome do hino.');
        if (room) await publishScore(score, file, room); else await saveScore(score, file);
        completed++;
      }
      onSaved(group);
    } catch (e) { setFiles(files.slice(completed)); setError(`${e instanceof Error ? e.message : 'Não foi possível enviar.'}${completed ? ` ${completed} PDF(s) já foram enviados; tente novamente os restantes.` : ''}`); }
    finally { setBusy(false); setProgress(''); }
  }
  return <ModalFrame title={scope === 'festivity' ? 'Partituras da festividade' : room ? 'Enviar partituras' : 'Adicionar partituras'} description={scope === 'festivity' ? 'Escolha o grupo. Os PDFs permanecem disponíveis até a exclusão manual.' : room ? 'Os tablets conectados receberão os PDFs automaticamente.' : 'Salve PDFs neste aparelho. Conecte a banda para distribuir aos tablets.'} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={submit}><label className="dropzone" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files); }}><UploadCloud size={30} /><strong>{files.length ? `${files.length} PDF${files.length > 1 ? 's selecionados' : ' selecionado'}` : 'Escolha suas partituras'}</strong><span>{files.length ? files.map(f => f.name).join(', ') : 'Toque para selecionar ou arraste os PDFs aqui'}</span><small>PDF · Até 20 MB por arquivo</small><input aria-label="Selecionar PDFs" type="file" accept="application/pdf,.pdf" multiple onChange={e => choose(e.target.files)} disabled={busy} /></label>
    {nativeAndroid && <div className="drive-import"><button type="button" className="button ghost full" disabled={busy} onClick={() => void fromDrive()}><HardDrive size={18} />Importar do Google Drive</button><p>No seletor, abra o menu lateral e escolha Google Drive. O Drive precisa estar instalado e conectado à sua conta.</p></div>}
    {files.length === 1 && <label>Nome do hino<input value={title} onChange={e => setTitle(e.target.value)} required maxLength={120} /></label>}
    <div className="form-row">{scope === 'weekly' && <label>Dia<select aria-label="Dia" value={day} onChange={e => setDay(e.target.value as Day)}><option value="saturday">Sábado</option><option value="sunday">Domingo</option></select></label>}<label>Grupo<select aria-label="Grupo" value={group} onChange={e => setGroup(e.target.value as Group)}>{GROUPS.map(g => <option key={g}>{g}</option>)}</select></label></div>
    <label>Andamento inicial (BPM)<input type="number" min="30" max="240" value={bpm} onChange={e => setBpm(Number(e.target.value))} required /></label>
    {error && <p className="form-error" role="alert">{error}</p>}<button type="submit" className="button primary full" disabled={!files.length || busy}>{busy ? <LoaderCircle size={18} className="spin" /> : <UploadCloud size={18} />}{progress || (room ? 'Enviar para a banda' : 'Salvar neste aparelho')}</button>
    </form>
  </ModalFrame>;
}

function ScoreRow({ score, cached, onOpen, canEdit, onDelete }: { score: Score; cached: boolean; onOpen: () => void; canEdit: boolean; onDelete: () => void }) {
  return <div className="score-row"><button className="score-open" onClick={onOpen}><span className={`score-icon ${groupClass(score.group)}`}><FileMusic size={22} /></span><span className="score-info"><strong>{score.title}</strong><span><i className={`group-dot ${groupClass(score.group)}`} />{score.group}<b>·</b>{score.pages} páginas{isFestivity(score) && <b className="festivity-tag">Festividade</b>}{score.demo && <b className="example-tag">Exemplo</b>}</span></span><span className="score-tempo">{score.bpm}<small>BPM</small></span><span className="score-cache" title={cached ? 'PDF salvo neste aparelho' : 'O PDF será baixado ao abrir'}>{cached ? <Check size={16} /> : <CloudDownload size={17} />}</span><ChevronRight size={19} className="score-arrow" /></button>{canEdit && <button className="icon-button delete-score" aria-label={`Remover ${score.title}`} onClick={onDelete}><Trash2 size={16} /></button>}</div>;
}

export default function App() {
  const [programText,setProgramText]=useState(()=>localStorage.getItem('shalom-program-draft')??'');
  useEffect(()=>{
    if(!nativeAndroid)return;
    const receive=async()=>{try{const {text}=await programs.pending();if(text){setProgramText(text);localStorage.setItem('shalom-program-draft',text);await programs.clear({text});}}catch{/* Not all previous APKs have this plugin. */}};
    void receive();window.addEventListener('focus',receive);window.addEventListener('shalom-program-received',receive);
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void receive();},15000);
    return()=>{clearInterval(timer);window.removeEventListener('focus',receive);window.removeEventListener('shalom-program-received',receive);};
  },[]);
  const [view, setView] = useState<View>('week'), [modal, setModal] = useState<Modal>(null), [reader, setReader] = useState<Score | null>(null);
  // A banda fica salva no aparelho e só sai quando alguém toca em Desconectar.
  const [scores, setScores] = useState<Score[]>([]), [room, setRoom] = useState<Room | null>(loadBand), [week, setWeek] = useState(weekKey());
  const [filter, setFilter] = useState<Group | 'all'>('all'), [query, setQuery] = useState(''), [expanded, setExpanded] = useState<Set<Day>>(new Set(['saturday']));
  const [festivityGroup, setFestivityGroup] = useState<Group>('Grupo de louvor'), [deleting, setDeleting] = useState<Score | null>(null);
  const [cached, setCached] = useState<Set<string>>(new Set()), [syncing, setSyncing] = useState(false), [lastSync, setLastSync] = useState<number | null>(null), [online, setOnline] = useState(navigator.onLine);
  const [toast, setToast] = useState<{ message: string; action?: ToastAction } | null>(null);
  const [codeProblem, setCodeProblem] = useState(false), [trashCount, setTrashCount] = useState(0), [joinCode, setJoinCode] = useState('');
  const [loading, setLoading] = useState(true), [demoBusy, setDemoBusy] = useState(false);
  const [appUpdate, setAppUpdate] = useState(hasAppUpdate);
  const [readerLastPage, setReaderLastPage] = useState(false);
  const reading = !!reader;
  useEffect(() => {
    if (nativeAndroid) void readerDisplay.setReading({ reading }).catch(() => {});
    else if (!reading && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, [reading]);
  useEffect(() => { const update = () => setAppUpdate(true); window.addEventListener('shalom-app-update',update); return () => window.removeEventListener('shalom-app-update',update); }, []);
  const syncLock = useRef(false), roomRef = useRef<Room | null>(room), knownVersion = useRef<string | null>(null), readiness = useRef({ ready: 0, total: 0 });
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = useCallback((message: string, action?: ToastAction) => { setToast({ message, action }); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), action ? 9000 : 6000); }, []);
  const reload = useCallback(async () => {
    const all = await getScores(); setScores(sortScores(all.filter(s => isActiveScore(s, weekKey()))));
    const flags = await Promise.all(all.map(async s => await getPdf(s.id) ? s.id : null));
    setCached(new Set(flags.filter((id): id is string => !!id)));
  }, []);
  useEffect(() => {
    let disposed = false;
    void (async () => {
      try { await clearExpired(weekKey()); await reload(); }
      catch { notify('Não foi possível ler as partituras salvas neste aparelho.'); }
      finally { if (!disposed) setLoading(false); }
    })();
    // Convite aberto pelo link: o código vem depois de #banda=.
    if (/banda=/i.test(location.hash)) {
      setJoinCode(extractCode(decodeURIComponent(location.hash))); setModal('connect');
      try { history.replaceState(null, '', location.pathname + location.search); } catch { /* o código continua no formulário */ }
    }
    return () => { disposed = true; };
  }, [reload, notify]);
  useEffect(() => { roomRef.current = room; try { saveBand(room); } catch { notify('Não foi possível salvar a banda neste aparelho. Verifique o espaço disponível.'); } }, [room, notify]);
  const synchronize = useCallback(async (silent = false) => {
    const connected = roomRef.current;
    if (!connected || syncLock.current || !navigator.onLine) return;
    syncLock.current = true; setSyncing(true);
    try {
      const result = await syncBand(connected, knownVersion.current, readiness.current.ready, readiness.current.total);
      if (roomRef.current?.id !== connected.id) return;
      setCodeProblem(false); setTrashCount(result.trash);
      if (result.band.name !== connected.name || result.band.code !== connected.code) { roomRef.current = result.band; setRoom(result.band); }
      if (result.scores) await applyScores(connected, result.scores);
      knownVersion.current = result.version;
      await reload(); setLastSync(Date.now());
      let failed = 0;
      for (const score of await getScores()) {
        if (roomRef.current?.id !== connected.id) break;
        if (score.roomId !== connected.id || !isActiveScore(score, weekKey()) || await getPdf(score.id)) continue;
        try { await downloadPdf(score); } catch { failed++; }
      }
      await reload();
      void purgeExpired(connected, result.expired);
      if (!silent) notify(failed ? `Repertório atualizado. ${failed} PDF(s) não baixaram; tente novamente.` : 'Repertório atualizado e PDFs salvos neste aparelho.');
    } catch (error) {
      // Nenhum erro desconecta o aparelho. Código trocado mostra um aviso e mantém os PDFs.
      if (isBandError(error, 'invalid_code')) setCodeProblem(true);
      if (!silent) notify(isBandError(error, 'invalid_code') ? 'O código desta banda foi trocado. Peça o novo código à banda.' : error instanceof Error ? error.message : 'Não foi possível atualizar. Os PDFs salvos continuam disponíveis.');
    } finally { syncLock.current = false; setSyncing(false); }
  }, [reload, notify]);
  useEffect(() => {
    if (!room || !cloud) return;
    void synchronize(true);
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void synchronize(true); }, 30000);
    const stop = listenBand(room, () => void synchronize(true));
    return () => { clearInterval(timer); stop(); };
  }, [room?.id, synchronize]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const checkWeek = (sync: boolean) => {
      const current = weekKey();
      if (current !== week) { setWeek(current); setReader(active => active && isFestivity(active) ? active : null); void clearExpired(current).then(reload).catch(() => notify('Não foi possível limpar os arquivos antigos neste aparelho.')); notify('Repertório da semana anterior removido.'); }
      if (sync && navigator.onLine) void synchronize(true);
    };
    const connectivity = () => { setOnline(navigator.onLine); if (navigator.onLine) checkWeek(true); };
    const visibility = () => { if (document.visibilityState === 'visible') checkWeek(true); };
    const timer = setInterval(() => checkWeek(false), 60000);
    window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity); document.addEventListener('visibilitychange', visibility);
    return () => { clearInterval(timer); window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity); document.removeEventListener('visibilitychange', visibility); clearTimeout(toastTimer.current); };
  }, [week, reload, notify, synchronize]);
  const bandScores = scores.filter(s => room ? s.roomId === room.id : !s.roomId);
  const visibleScores = view === 'week' ? bandScores.filter(s => !isFestivity(s)) : bandScores;
  const ready = bandScores.filter(s => cached.has(s.id)).length, total = bandScores.length;
  useEffect(() => { readiness.current = { ready, total }; }, [ready, total]);
  const readingDay = reader ? bandScores.filter(s => isFestivity(reader) ? isFestivity(s) && s.group === reader.group : !isFestivity(s) && s.day === reader.day) : [];
  const readingIndex = readingDay.findIndex(s => s.id === reader?.id);
  const filtered = visibleScores.filter(s => (filter === 'all' || s.group === filter) && `${s.title} ${s.group}`.toLocaleLowerCase('pt-BR').includes(query.toLocaleLowerCase('pt-BR')));
  const demo = visibleScores.some(s => s.demo);
  async function remove(score: Score) {
    await deleteScore(score); setDeleting(null); await reload();
    if (score.roomId && roomRef.current) {
      const band = roomRef.current; announceChange(); setTrashCount(count => count + 1);
      notify(`${score.title} foi para a lixeira.`, { label: 'Desfazer', run: async () => { await restoreScore(band, score.id); knownVersion.current = null; announceChange(); await synchronize(true); notify(`${score.title} voltou para o repertório.`); } });
    } else notify('Partitura removida deste aparelho.');
  }
  async function startDemo() { setDemoBusy(true); try { await loadDemo(); await reload(); setExpanded(new Set(['saturday', 'sunday'])); notify('Exemplos carregados. Abra um PDF para experimentar o leitor.'); } catch { notify('Não foi possível carregar os exemplos.'); } finally { setDemoBusy(false); } }
  async function endDemo() { for (const s of scores.filter(s => s.demo)) await removeScore(s.id); await reload(); }
  async function forgetBandScores(id: string) { for (const s of await getScores()) if (s.roomId === id) await removeScore(s.id); }
  async function disconnect() {
    const previous = roomRef.current;
    if (!previous) return;
    await leaveBand(previous);
    roomRef.current = null; knownVersion.current = null; setRoom(null); setCodeProblem(false); setLastSync(null); setTrashCount(0);
    await forgetBandScores(previous.id);
    await reload(); setView('week'); notify('Este aparelho foi desconectado da banda.');
  }
  async function connected(next: Room) {
    const previous = roomRef.current;
    if (previous && previous.id !== next.id) await forgetBandScores(previous.id);
    knownVersion.current = null; roomRef.current = next; setCodeProblem(false); setRoom(next); setModal(null); setView('week'); setExpanded(new Set(['saturday', 'sunday']));
    notify(`Conectado à ${next.name}. Baixando as partituras…`);
  }
  const published = () => { announceChange(); knownVersion.current = null; void synchronize(true); };
  const saturday = weekendDate(week, 'saturday'), sunday = weekendDate(week, 'sunday');
  const status = !online ? 'Sem internet' : !room ? 'Neste aparelho' : codeProblem ? 'Código trocado' : syncing && !lastSync ? 'Conectando…' : !lastSync ? 'Aguardando conexão' : total && ready >= total ? 'Pronto para o culto' : total ? `${ready} de ${total} PDFs` : 'Banda conectada';
  const bandInitial = (room?.name ?? 'Shalom').trim().charAt(0).toUpperCase() || 'S';
  const renderScore = (score: Score) => <ScoreRow key={score.id} score={score} cached={cached.has(score.id)} canEdit onOpen={() => setReader(score)} onDelete={() => setDeleting(score)} />;
  return <>
    {reader ? <Reader key={reader.id} score={reader} initialPage={readerLastPage ? reader.pages : 1}
      previous={readingIndex >= 0 ? readingDay[readingIndex - 1] : undefined}
      next={readingIndex >= 0 ? readingDay[readingIndex + 1] : undefined}
      onSong={(song, lastPage) => { setReaderLastPage(lastPage); setReader(song); }}
      onClose={() => { setReader(null); setReaderLastPage(false); void reload(); }} notify={notify} /> : <div className="app-shell">
      <aside className="sidebar"><a className="brand" href="#" onClick={e => { e.preventDefault(); setView('week'); }}><span className="brand-mark"><Music2 size={27} /></span><span>shalom<small>PARTITURAS</small></span></a><div className="sidebar-label">ESPAÇO DA BANDA</div><nav>{navigation.map(({ id, title, icon: Icon }) => <button key={id} className={view === id ? 'active' : ''} onClick={() => setView(id)}><Icon size={20} /><span>{title}</span>{view === id && <i />}</button>)}</nav><div className="sidebar-card"><span className="mini-icon"><Tablet size={21} /></span><strong>{room ? room.name : 'Entre na banda'}</strong><p>{room ? status : 'Receba as partituras com o código da banda.'}</p><button onClick={() => room ? setView('band') : setModal('connect')}>{room ? 'Ver banda' : 'Entrar na banda'}<ArrowUpRight size={16} /></button></div><div className="sidebar-bottom"><span className="band-avatar">{bandInitial}</span><div><strong>{room?.name ?? 'Banda Shalom'}</strong><small>{room ? 'Conectado à banda' : 'Aparelho não conectado'}</small></div></div></aside>
      <div className="main-shell"><header className="topbar"><a className="mobile-brand" href="#" aria-label="Shalom, página inicial" onClick={e => { e.preventDefault(); setView('week'); }}><span className="brand-mark"><Music2 size={21} /></span><span>shalom</span></a><span className="breadcrumb"><strong>{navigation.find(n => n.id === view)?.title}</strong></span><div className="topbar-right"><button className={`connection-status ${!online ? 'offline' : ''} ${codeProblem ? 'warning' : ''} ${room && lastSync && total && ready >= total ? 'ready' : ''}`} onClick={() => room ? setView('band') : setModal('connect')}>{!online ? <WifiOff size={14} /> : <i />}{status}</button></div></header>
      <main className="main-content">
        {appUpdate && <div className="app-update"><span>Nova versão disponível.{nativeAndroid ? ' Baixe o APK e confirme a instalação.' : ''}</span><button className="button small primary" onClick={() => void updateApp(true).catch(() => notify('Não foi possível abrir a atualização. Tente novamente.'))}>Atualizar aplicativo</button></div>}
        {codeProblem && view !== 'band' && <div className="code-problem" role="alert"><TriangleAlert size={20} /><div><strong>O código desta banda foi trocado</strong><p>As partituras salvas continuam aqui. Abra Banda para entrar com o novo código.</p></div><button className="button small ghost" onClick={() => setView('band')}>Abrir Banda</button></div>}
        {view === 'week' || view === 'library' ? <>
          <div className="page-heading"><div><h1>{view === 'week' ? 'Repertório' : 'Partituras'}</h1><p>{view === 'week' ? 'Partituras de sábado e domingo.' : 'PDFs do repertório atual.'}</p></div><button className="button primary upload-main" onClick={() => setModal('upload')}><Plus size={19} />{room ? 'Enviar partituras' : 'Adicionar partituras'}</button></div>
          {view === 'week' && cloud && !room && !loading && <section className="join-card"><div><span className="hero-tag"><Users size={16} />Primeiro passo</span><h2>Entre na banda</h2><p>Digite o código que a banda compartilhou para receber as partituras em todos os aparelhos. Sem cadastro e sem senha.</p></div><button className="button primary" onClick={() => setModal('connect')}><ArrowUpRight size={18} />Entrar na banda</button></section>}
          {view==='week'&&room&&<div className="program-entry"><p>{programText?'Programação recebida. Confira os PDFs e os dias.':'Importe os hinos a partir da mensagem da programação.'}</p><button className="button ghost" onClick={()=>setModal('program')}><HardDrive size={17}/>Importar programação</button></div>}
          {view === 'week' && <section className="week-hero"><div className="summary-glow" aria-hidden="true" /><div className="hero-copy"><span className="hero-tag"><CalendarDays size={16} />Semana atual</span><h2>{formatDate(saturday, { day: '2-digit' })} e {formatDate(sunday, { day: '2-digit', month: 'long' })}</h2><div className="summary-total"><strong>{visibleScores.length.toString().padStart(2,'0')}</strong><span>{visibleScores.length === 1 ? 'partitura' : 'partituras'}</span></div><div className="hero-facts"><span><Users size={15} />6 grupos</span><span><Check size={15} />{visibleScores.filter(s => cached.has(s.id)).length} no aparelho</span></div></div><div className="summary-days"><span><i>SÁB</i><strong>{formatDate(saturday, { day: '2-digit' })}</strong><small>{visibleScores.filter(s => s.day === 'saturday').length} hinos</small></span><span><i>DOM</i><strong>{formatDate(sunday, { day: '2-digit' })}</strong><small>{visibleScores.filter(s => s.day === 'sunday').length} hinos</small></span></div></section>}
          {view === 'week' && room && <Readiness ready={ready} total={total} connected syncing={syncing} />}
          {demo && <div className="demo-banner"><Sparkles size={17} /><span>Você está explorando partituras de exemplo.</span><button onClick={() => void endDemo()}>Limpar exemplos<X size={14} /></button></div>}
          <div className="repertoire-heading"><div><h2>{view === 'week' ? 'Hinos da semana' : 'Hinos'}</h2><p>{view === 'week' ? 'Selecione o dia e o grupo.' : 'Os PDFs com ✓ já estão salvos no aparelho.'}</p></div><label className="search"><Search size={17} /><input aria-label="Buscar hino" placeholder="Buscar hino…" value={query} onChange={e => setQuery(e.target.value)} />{query && <button className="icon-button" aria-label="Limpar busca" onClick={() => setQuery('')}><X size={14} /></button>}</label></div>
          <div className="group-filters" aria-label="Filtrar por grupo"><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>Todos os grupos<span>{visibleScores.length}</span></button>{GROUPS.map(group => <button key={group} className={filter === group ? 'active' : ''} onClick={() => setFilter(group)}><i className={`group-dot ${groupClass(group)}`} />{group}</button>)}</div>
          {loading ? <div className="empty-state"><LoaderCircle className="spin" /><p>Carregando repertório…</p></div> : view === 'week' ? <div className="day-cards">{(['saturday', 'sunday'] as Day[]).map(day => {
            const all = visibleScores.filter(s => s.day === day), list = filtered.filter(s => s.day === day), open = expanded.has(day), date = weekendDate(week, day);
            return <section className={`day-card ${open ? 'expanded' : ''}`} key={day}><button className="day-toggle" aria-expanded={open} onClick={() => setExpanded(previous => { const next = new Set(previous); if (next.has(day)) next.delete(day); else next.add(day); return next; })}><span className={`date-square ${day}`}><small>{formatDate(date, { month: 'short' }).replace('.', '')}</small><strong>{formatDate(date, { day: '2-digit' })}</strong></span><span className="day-info"><strong>{day === 'saturday' ? 'Sábado' : 'Domingo'}</strong><span>{formatDate(date, { day: '2-digit', month: 'long' })}</span></span><span className="count-pill">{all.length} {all.length === 1 ? 'hino' : 'hinos'}</span><ChevronDown className="day-chevron" size={20} /></button>{open && <div className="day-content">{list.length ? list.map(renderScore) : <div className="day-empty"><FileMusic size={25} /><div><strong>{all.length ? 'Nenhum hino neste filtro' : 'Nenhum hino adicionado'}</strong><p>{all.length ? 'Experimente outro grupo ou uma nova busca.' : 'Adicione as partituras deste dia.'}</p></div>{!all.length && <button className="icon-button" aria-label={`Adicionar hinos para ${day === 'saturday' ? 'sábado' : 'domingo'}`} onClick={() => setModal('upload')}><Plus size={20} /></button>}</div>}</div>}</section>;
          })}</div> : <div className="library-list">{filtered.length ? filtered.map(renderScore) : <div className="empty-state"><BookOpen size={30} /><h3>Nenhuma partitura por aqui</h3><p>{room ? 'Envie PDFs para a banda.' : 'Adicione PDFs ou entre na banda.'}</p></div>}</div>}
          <div className="week-note"><RefreshCw size={16} /><p>Limpeza semanal.<span> O repertório semanal é limpo na segunda-feira, à meia-noite. Festividades são removidas manualmente.</span></p><span className="note-badge">Renova na segunda</span></div>
          {!visibleScores.length && !room && <div className="explore-note"><span>Leitor PDF</span><button className="text-button" onClick={() => void startDemo()} disabled={demoBusy}>{demoBusy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}Explorar com exemplos<ArrowUpRight size={15} /></button></div>}
        </> : view === 'festivity' ? <Festivities scores={bandScores.filter(isFestivity)} group={festivityGroup} onGroup={setFestivityGroup} canEdit={true} connected={!!room} onUpload={() => setModal('upload')} renderScore={renderScore} />
        : view === 'band' ? room ? <BandView room={room} online={online} syncing={syncing} lastSync={lastSync} ready={ready} total={total} trashCount={trashCount} codeProblem={codeProblem}
            onSync={() => void synchronize()} onRoomChange={next => { roomRef.current = next; setRoom(next); setCodeProblem(false); }} onDisconnect={disconnect} onRestored={published} notify={notify} />
          : <>
          <div className="page-heading"><div><h1>Banda</h1><p>Um código, todos os aparelhos.</p></div></div>
          <section className="connection-card"><div className="connection-illustration"><Smartphone size={36} /><span>···</span><Tablet size={53} /></div><h2>Entrar na banda</h2><p>Digite o código da banda para receber e enviar partituras. Não há cadastro, senha ou responsável: todos os aparelhos têm o mesmo acesso.</p><button className="button primary" onClick={() => setModal('connect')}><Users size={18} />Entrar na banda</button></section>
          <div className="features-grid"><div><CloudDownload /><h3>Receba automaticamente</h3><p>Novos hinos aparecem nos aparelhos conectados à mesma banda.</p></div><div><ShieldCheck /><h3>Leitura offline</h3><p>Após o download, o PDF permanece disponível mesmo sem internet.</p></div><div><FileMusic /><h3>Anotações individuais</h3><p>Marque entradas, dinâmica e lembretes sem alterar o PDF da banda.</p></div></div>
        </> : <>
          <div className="page-heading"><div><h1>Ajustes</h1><p>Downloads e instalação.</p></div></div>
          <section className="settings-card"><h2>No seu aparelho</h2><div className="setting-row"><span className="setting-icon"><Download /></span><div><strong>Partituras salvas</strong><p>{ready} de {total} PDFs disponíveis para leitura sem internet.</p></div>{room && <button className="button small ghost" disabled={syncing} onClick={() => void synchronize()}>{syncing ? 'Baixando…' : 'Baixar todos'}</button>}</div><div className="setting-row"><span className="setting-icon"><CalendarDays /></span><div><strong>Renovação automática</strong><p>Somente o repertório semanal · segunda-feira, à meia-noite de São Paulo.</p></div><span className="setting-value">Ativada<Check size={15} /></span></div><div className="setting-row"><span className="setting-icon"><Tablet /></span><div><strong>Instalar no iPad</strong><p>No Safari, abra o endereço do app, toque em Compartilhar e em “Adicionar à Tela de Início”. A instalação e o modo offline precisam de um endereço HTTPS.</p></div></div><div className="setting-row"><span className="setting-icon"><Smartphone /></span><div><strong>Instalar no Android</strong><p>Instale o APK da banda ou adicione o app à tela inicial pelo Chrome.</p></div></div></section>
          <section className="settings-card"><h2>Sobre o aplicativo</h2><p className="about-copy">Repertório semanal, leitor PDF, anotações individuais e metrônomo visual.</p><div className="about-footer"><span>Versão {appVersion}</span></div></section>
        </>}
        <footer className="main-footer"><span className="mobile-band-summary"><strong>{room?.name ?? 'Banda Shalom'}</strong><small>{room ? 'Conectado à banda' : 'Aparelho não conectado'}</small></span><span className="author-credit">Carlos Bispo</span></footer>
      </main></div><nav className="mobile-nav" aria-label="Navegação principal">{navigation.map(({ id, title, icon: Icon }) => <button key={id} className={view === id ? 'active' : ''} onClick={() => setView(id)}><Icon size={21} /><span>{id === 'band' ? 'Banda' : title}</span></button>)}</nav>
    </div>}
    {modal === 'connect' && <ConnectModal initialCode={joinCode} onClose={() => { setModal(null); setJoinCode(''); }} onConnected={next => { setJoinCode(''); void connected(next); }} />}
    {modal==='program'&&room&&<ProgramImport room={room} existing={bandScores} initialText={programText} onPublished={()=>{announceChange();void reload();}} onClose={()=>{setProgramText(localStorage.getItem('shalom-program-draft')??'');setModal(null);}} onSaved={pending=>{setModal(null);setProgramText(localStorage.getItem('shalom-program-draft')??'');setExpanded(new Set(['saturday','sunday']));published();void reload();notify(pending?`Partituras enviadas. ${pending} ${pending===1?'hino pendente':'hinos pendentes'} para adicionar depois.`:'Programação enviada para a banda.');}}/>}
    {modal === 'upload' && <Upload room={room} scope={view === 'festivity' ? 'festivity' : 'weekly'} initialGroup={view === 'festivity' ? festivityGroup : 'Grupo de louvor'} position={Math.max(0, ...bandScores.map(s => s.position + 1))} onClose={() => setModal(null)} onSaved={group => { setModal(null); if (view === 'festivity') setFestivityGroup(group); setExpanded(new Set(['saturday', 'sunday'])); if (room) published(); void reload(); notify(room ? 'Partituras enviadas para a banda.' : 'Partituras salvas neste aparelho.'); }} />}
    {deleting && <ConfirmDialog title={isFestivity(deleting) ? 'Remover da festividade' : 'Excluir partitura'} description={`${deleting.title} será removida${deleting.roomId ? ' de todos os aparelhos da banda' : ' deste aparelho'}.`} note={deleting.roomId ? 'Fica na lixeira da banda por 7 dias: qualquer aparelho pode restaurar. Suas anotações ficam guardadas.' : 'As anotações dessa partitura também serão removidas.'} confirm={isFestivity(deleting) ? 'Remover partitura' : 'Excluir partitura'} onClose={() => setDeleting(null)} onConfirm={() => remove(deleting)} />}
    {toast && <div className="toast" role="status"><Info size={18} /><span>{toast.message}</span>{toast.action && <button className="toast-action" onClick={() => { const action = toast.action!; setToast(null); void action.run().catch(error => notify(error instanceof Error ? error.message : 'Não foi possível desfazer.')); }}>{toast.action.label}</button>}<button className="icon-button" aria-label="Fechar aviso" onClick={() => setToast(null)}><X size={16} /></button></div>}
  </>;
}
