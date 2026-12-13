import { useMemo } from 'react';
import { diffLines } from 'diff';
import type { FileEdit } from '../core/coding';

export function CodeDiff({ edit }: { edit: FileEdit }) {
  const parts = useMemo(() => diffLines(edit.before || '', edit.after, { timeout: 80, maxEditLength: 4000 }), [edit.before, edit.after]);
  if (!parts) return <div className="code-diff-fallback"><p>Большой diff. Сравните полные версии.</p><div><pre>{edit.before || '(новый файл)'}</pre><pre>{edit.after}</pre></div></div>;
  let oldLine = 0; let newLine = 0; let shown = 0;
  return <div className="code-diff" aria-label={`Различия ${edit.path}`}>{parts.flatMap((part, partIndex) => {
    const lines = part.value.split('\n'); if (lines.at(-1) === '') lines.pop();
    return lines.flatMap((line, index) => {
      if (!part.added) oldLine++; if (!part.removed) newLine++; shown++;
      if (shown > 1500) return [];
      return <div className={part.added ? 'added' : part.removed ? 'removed' : ''} key={`${partIndex}-${index}`}><span>{part.added ? '' : oldLine}</span><span>{part.removed ? '' : newLine}</span><code>{part.added ? '+' : part.removed ? '−' : ' '} {line || ' '}</code></div>;
    });
  })}{shown > 1500 && <p>Показаны первые 1500 строк. Полный текст доступен в редакторе.</p>}</div>;
}
