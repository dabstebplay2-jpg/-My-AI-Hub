import { useRef, useState } from 'react';
import { Download, Upload, X } from 'lucide-react';
import type { AppState } from '../core/types';
import { errorMessage, MAX_BACKUP_BYTES } from '../core/types';
import { exportWorkspace, importWorkspace } from '../core/workspace';
import { isTauri, readBackupFile, saveTextFile } from '../core/native';
import { useDialog } from './useDialog';

export function DataModal({ state, onImport, onClose }: { state: AppState; onImport: (incoming: AppState) => void; onClose: () => void }) {
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [incoming, setIncoming] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ chats: number; projects: number; memories: number } | null>(null);
  const [includeMemories, setIncludeMemories] = useState(false);
  const ref = useDialog(onClose); const fileInput = useRef<HTMLInputElement>(null);
  function importError(error: unknown) {
    setError(errorMessage(error));
    setPreview(null);
    setIncoming(null);
    setNotice('');
  }
  function prepare(json: string) {
    try {
      const imported = importWorkspace(json, state);
      setIncoming(json);
      setIncludeMemories(false);
      setPreview({
        chats: Object.keys(imported.chats).length - Object.keys(state.chats).length,
        projects: Object.keys(imported.projects).length - Object.keys(state.projects).length,
        memories: (imported.memories?.length ?? 0) - (state.memories?.length ?? 0),
      });
      setError(''); setNotice('');
    } catch (error) { importError(error); }
  }
  async function saveBackup() {
    try {
      const json = exportWorkspace(state);
      if (new TextEncoder().encode(json).length > MAX_BACKUP_BYTES) throw new Error('Резервная копия больше 200 МБ. Сначала экспортируйте нужные чаты отдельно и удалите ненужные большие вложения.');
      await saveTextFile(json, `ai-hub-backup-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (error) { setError(errorMessage(error)); }
  }
  return <div className="modal-overlay" onClick={onClose}><div ref={ref} className="settings-modal-large" role="dialog" aria-modal="true" aria-label="Данные DabsteB (DB AI)" onClick={event => event.stopPropagation()}>
    <div className="settings-header"><h2>Данные DabsteB (DB AI)</h2><button className="icon-btn" aria-label="Закрыть данные" onClick={onClose}><X size={20}/></button></div>
    <div className="settings-content"><p className="settings-help">Резервная копия содержит проекты, инструкции проектов, документы, чаты, вложения, источники и записи памяти. Ключи API из настроек в неё не входят. Максимальный размер копии — 200 МБ.</p>
      <div className="data-summary"><strong>{Object.keys(state.chats).length}</strong> чатов <strong>{Object.keys(state.projects).length}</strong> проектов</div>
      <button className="secondary-btn" onClick={() => void saveBackup()}><Download size={16}/>Экспортировать резервную копию</button>
      <h3>Восстановление</h3><p className="settings-help">Импорт добавляет копии чатов и проектов. Из истории старого DD преобразуются заголовки и завершённые пары текстовых сообщений.</p>
      <input hidden ref={fileInput} type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (file) { if (file.size > MAX_BACKUP_BYTES) importError('Файл больше 200 МБ.'); else void file.text().then(prepare).catch(importError); } event.target.value = ''; }}/>
      <button className="secondary-btn" onClick={() => { if (!isTauri()) fileInput.current?.click(); else void readBackupFile().then(json => { if (json !== null) prepare(json); }).catch(importError); }}><Upload size={16}/>Выбрать резервную копию</button>
      {preview && <div className="import-preview">{preview.chats || preview.projects || preview.memories
        ? <>
          {(preview.chats > 0 || preview.projects > 0) && <p>Добавить {preview.chats} чатов и {preview.projects} проектов?</p>}
          {preview.memories > 0 && <label><input type="checkbox" checked={includeMemories} onChange={event => setIncludeMemories(event.target.checked)}/>Добавить записи памяти ({preview.memories})</label>}
          <button className="btn-primary" disabled={!preview.chats && !preview.projects && !includeMemories} onClick={() => {
            if (!incoming) return;
            onImport(importWorkspace(incoming, state, { includeMemories }));
            setPreview(null);
            setIncoming(null);
            setNotice('Данные импортированы.');
          }}>Импортировать</button>
        </>
        : <p role="status">Нет новых чатов, проектов или записей памяти для импорта. В памяти доступно до 300 записей.</p>}</div>}
      {notice && <p role="status" className="success-text">{notice}</p>}{error && <p role="alert" className="inline-error">{error}</p>}
    </div>
  </div></div>;
}
