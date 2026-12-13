import { useRef, useState } from 'react';
import { FilePlus2, Folder, Trash2, X } from 'lucide-react';
import type { Project } from '../core/types';
import { errorMessage } from '../core/types';
import { chooseDirectory, chooseFiles, isTauri } from '../core/native';
import { useDialog } from './useDialog';

export function ProjectModal({ project, onSave, onClose, onDelete }: { project: Project; onSave: (project: Project) => void; onClose: () => void; onDelete?: () => void }) {
  const [draft, setDraft] = useState(() => structuredClone(project));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const ref = useDialog(onClose);
  async function addFiles(files: File[]) {
    setLoading(true); setError('');
    try {
      const { parseFile } = await import('../core/fileParser');
      const documents = [...draft.documents];
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name}: максимальный размер 20 МБ.`);
        const parsed = await parseFile(file);
        if (parsed.type !== 'text') throw new Error(parsed.error || 'В материалы проекта можно добавлять текстовые документы. Изображения прикрепляйте к сообщению.');
        if (documents.length >= 20) throw new Error('В проекте может быть не больше 20 документов.');
        documents.push({ id: crypto.randomUUID(), name: parsed.name, text: parsed.content || '' });
        if (documents.reduce((total, doc) => total + doc.text.length, 0) > 100_000) throw new Error('Материалы проекта превышают 100 000 символов. Добавьте выдержки из больших документов.');
      }
      setDraft(current => ({ ...current, documents }));
    } catch (error) { setError(errorMessage(error)); }
    finally { setLoading(false); }
  }
  return <div className="modal-overlay" onClick={onClose}><div className="settings-modal-large" ref={ref} role="dialog" aria-modal="true" aria-label="Настройки проекта" onClick={event => event.stopPropagation()}>
    <div className="settings-header"><h2>Проект</h2><button className="icon-btn" aria-label="Закрыть проект" onClick={onClose}><X size={20}/></button></div>
    <div className="settings-content">
      <label className="settings-label">Название проекта<input data-dialog-focus maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
      <label className="settings-label">Инструкции проекта<textarea rows={4} maxLength={20_000} placeholder="Контекст, цели, формат ответа. Применяются во всех чатах этого проекта." value={draft.instructions} onChange={event => setDraft({ ...draft, instructions: event.target.value })}/></label>
      <div className="project-folder"><span>{draft.directory || 'Рабочая папка не выбрана'}</span><button className="secondary-btn" onClick={() => { void chooseDirectory().then(directory => { if (directory) setDraft(current => ({ ...current, directory })); }).catch(error => setError(errorMessage(error))); }}><Folder size={15}/>Выбрать папку</button>{draft.directory && <button className="icon-btn" aria-label="Отвязать папку" onClick={() => setDraft({ ...draft, directory: null })}><X size={15}/></button>}</div>
      <h3>Материалы проекта</h3><p className="settings-help">Эти документы доступны модели в каждом чате проекта. До 20 документов и 100 000 символов суммарно.</p>
      <input hidden ref={inputRef} multiple type="file" onChange={event => { void addFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
      {draft.documents.map(doc => <div className="project-document" key={doc.id}><span>{doc.name}<small>{doc.text.length.toLocaleString('ru-RU')} символов</small></span><button className="icon-btn" aria-label={`Убрать ${doc.name}`} onClick={() => setDraft(current => ({ ...current, documents: current.documents.filter(file => file.id !== doc.id) }))}><X size={15}/></button></div>)}
      <button className="secondary-btn" disabled={loading} onClick={() => { if (!isTauri()) inputRef.current?.click(); else { setLoading(true); void chooseFiles().then(addFiles).catch(error => setError(errorMessage(error))).finally(() => setLoading(false)); } }}><FilePlus2 size={15}/>{loading ? 'Читаю документы…' : 'Добавить документы'}</button>
      {error && <div role="alert" className="inline-error">{error}</div>}
      {confirmDelete && <div className="delete-confirm"><p>Удалить проект и его материалы? Чаты останутся в общей истории.</p><button className="secondary-btn danger-text" onClick={onDelete}>Удалить проект</button><button className="secondary-btn" onClick={() => setConfirmDelete(false)}>Отмена</button></div>}
    </div><div className="settings-footer split-footer">{onDelete ? <button className="icon-btn danger-text" title="Удалить проект" onClick={() => setConfirmDelete(true)}><Trash2 size={17}/></button> : <span/>}<button className="btn-primary" disabled={loading || !draft.name.trim()} onClick={() => onSave({ ...draft, name: draft.name.trim(), updatedAt: Date.now() })}>Сохранить проект</button></div>
  </div></div>;
}
