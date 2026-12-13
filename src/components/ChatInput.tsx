import { useState } from 'react';

interface Props {
  onSend: (text: string) => void;
  disabled: boolean;
}

export function ChatInput({ onSend, disabled }: Props) {
  const [text, setText] = useState('');

  function submit() {
    if (!text.trim() || disabled) return;
    onSend(text.trim());
    setText('');
  }

  return (
    <div className="chat-input">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="Сообщение… (Enter — отправить, Shift+Enter — новая строка)"
        rows={3}
        disabled={disabled}
      />
      <button onClick={submit} disabled={disabled || !text.trim()}>
        {disabled ? '…' : 'Отправить'}
      </button>
    </div>
  );
}