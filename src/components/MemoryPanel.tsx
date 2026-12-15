import { useState } from 'react';
import type { MemoryItem } from '../core/memory';
import { useDialog } from './useDialog';

interface Props {
  items: MemoryItem[];
  onUpdate: (value: MemoryItem[]) => void;
  onClose: () => void;
  onOpen: (id: string) => void;
}

export function MemoryPanel({ items, onUpdate, onClose, onOpen }: Props) {
  const ref = useDialog(onClose);
  const [text, setText] = useState('');
  function change(id: string, patch: Partial<MemoryItem>) {
    onUpdate(items.map(item => item.id === id ? { ...item, ...patch } : item));
  }
  return <div className="modal-overlay">
    <div className="settings-modal-large" role="dialog" aria-modal="true" aria-label="Память" ref={ref}>
      <div className="settings-header"><h2>Память</h2><button onClick={onClose}>×</button></div>
      <div className="settings-content">
        <p className="settings-help">В запрос модели передаются включённые записи. Предложения модели нужно подтвердить. «Забыть» удаляет текст записи и блокирует её повторное сохранение с тем же ID. История чатов ищется отдельно, когда вы просите вспомнить разговор.</p>
        {items.filter(item => item.text).map(item => <div className="memory-row" key={item.id}>
          {item.pending
            ? <button className="secondary-btn" onClick={() => change(item.id, { disabled: false, pending: false })}>Подтвердить</button>
            : <input type="checkbox" aria-label={`Использовать: ${item.text}`} checked={!item.disabled} onChange={event => change(item.id, { disabled: !event.target.checked })}/>}
          <textarea aria-label="Текст воспоминания" value={item.text} onChange={event => change(item.id, { text: event.target.value.slice(0, 1000) })}/>
          <button className="text-btn" disabled={!item.sourceChat} onClick={() => onOpen(item.sourceChat)}>Источник</button>
          <button className="text-btn" aria-label={`Забыть: ${item.text}`} onClick={() => change(item.id, { text: '', sourceChat: '', disabled: true, pending: false })}>Забыть</button>
        </div>)}
        <textarea aria-label="Новое воспоминание" value={text} onChange={e => setText(e.target.value)} placeholder="Что стоит помнить о вас?"/>
        <button className="secondary-btn" disabled={!text.trim()} onClick={() => {
          onUpdate([...items, { id: crypto.randomUUID(), text: text.trim().slice(0, 1000), sourceChat: '', updatedAt: Date.now() }].slice(-300));
          setText('');
        }}>Запомнить</button>
      </div>
    </div>
  </div>;
}
