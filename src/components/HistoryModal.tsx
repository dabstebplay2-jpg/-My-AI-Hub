import { useMemo, useState } from 'react';
import { ArchiveRestore, MessageSquare, Search, X } from 'lucide-react';
import type { AppState } from '../core/types';
import { searchChats } from '../core/workspace';
import { useDialog } from './useDialog';

export function HistoryModal({ state, onSelect, onRestore, onClose, initialArchive = false }: { state: AppState; onSelect: (id: string) => void; onRestore: (id: string) => void; onClose: () => void; initialArchive?: boolean }) {
  const [query, setQuery] = useState('');
  const [archive, setArchive] = useState(initialArchive);
  const ref = useDialog(onClose);
  const results = useMemo(() => searchChats(Object.values(state.chats).filter(chat => chat.archived === archive).sort((a, b) => b.updatedAt - a.updatedAt), query), [state.chats, query, archive]);
  return <div className="modal-overlay" onClick={onClose}><div ref={ref} className="settings-modal-large history-modal" role="dialog" aria-modal="true" aria-label="Поиск по истории" onClick={event => event.stopPropagation()}>
    <div className="settings-header"><h2>История</h2><button className="icon-btn" aria-label="Закрыть историю" onClick={onClose}><X size={20}/></button></div>
    <div className="history-search"><Search size={18}/><input data-dialog-focus aria-label="Найти чат" placeholder="По названию или словам из переписки…" value={query} onChange={event => setQuery(event.target.value)}/><kbd>Esc</kbd></div>
    <div className="tab-bar"><button className={!archive ? 'selected' : ''} onClick={() => setArchive(false)}>Чаты</button><button className={archive ? 'selected' : ''} onClick={() => setArchive(true)}>Архив</button><span>{results.length}</span></div>
    <div className="history-results">{results.length ? results.map(({ chat, snippet }) => <div className="history-result" key={chat.id}>
      <button className="history-result-body" onClick={() => onSelect(chat.id)}><MessageSquare size={17}/><span><strong>{chat.title}</strong><small>{chat.projectId ? state.projects[chat.projectId]?.name : 'Без проекта'} · {new Date(chat.updatedAt).toLocaleDateString('ru-RU')}</small><p>{snippet}</p></span></button>
      {archive && <button className="icon-btn" title="Восстановить чат" aria-label={`Восстановить ${chat.title}`} onClick={() => onRestore(chat.id)}><ArchiveRestore size={17}/></button>}
    </div>) : <p className="history-empty">{query ? 'Совпадений не найдено.' : archive ? 'В архиве пока нет чатов.' : 'История пока пуста.'}</p>}</div>
  </div></div>;
}
