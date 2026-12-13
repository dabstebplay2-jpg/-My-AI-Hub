import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useState } from 'react';

interface Props {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  isThinking?: boolean;
}

export function ChatMessage({ role, content, reasoning, isThinking }: Props) {
  const [reasoningOpen, setReasoningOpen] = useState(false);

  return (
    <div className={'message ' + role}>
      <div className="message-role">{role === 'user' ? 'Вы' : 'AI'}</div>

      {reasoning && (
        <div className="reasoning-block">
          <button
            className="reasoning-toggle"
            onClick={() => setReasoningOpen(!reasoningOpen)}
          >
            {isThinking ? '🤔 Думает…' : '🧠 Размышления'} {reasoningOpen ? '▲' : '▼'}
          </button>
          {reasoningOpen && <pre className="reasoning-text">{reasoning}</pre>}
        </div>
      )}

      <div className="message-content">
        {role === 'assistant' ? (
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
        ) : (
          <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{content}</p>
        )}
        {isThinking && !content && <span className="thinking-cursor">▍</span>}
      </div>
    </div>
  );
}
