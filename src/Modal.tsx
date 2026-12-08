import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Music2, X } from 'lucide-react';

export function ModalFrame({ title, description, onClose, children }: React.PropsWithChildren<{ title: string; description: string; onClose: () => void }>) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') {
        const elements = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, a[href], [tabindex="0"]');
        if (!elements?.length) return;
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, [onClose]);
  return <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabIndex={-1} ref={panel}><button className="icon-button modal-close" aria-label="Fechar" onClick={onClose}><X /></button><div className="modal-symbol"><Music2 /></div><h2 id="modal-title">{title}</h2><p className="modal-description">{description}</p>{children}</div></div>;
}

/** Confirmação com estado de envio e erro, usada para ações que afetam a banda inteira. */
export function ConfirmDialog({ title, description, note, confirm, onConfirm, onClose }: { title: string; description: string; note?: string; confirm: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function run() {
    setBusy(true); setError('');
    try { await onConfirm(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível concluir. Verifique a conexão e tente novamente.'); setBusy(false); }
  }
  return <ModalFrame title={title} description={description} onClose={() => { if (!busy) onClose(); }}>
    {note && <p className="removal-note">{note}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="connection-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Cancelar</button><button className="button primary" disabled={busy} onClick={() => void run()}>{busy && <LoaderCircle className="spin" size={16} />}{confirm}</button></div>
  </ModalFrame>;
}
