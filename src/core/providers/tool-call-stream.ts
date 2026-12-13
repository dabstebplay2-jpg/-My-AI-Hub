export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export interface ToolCall {
  id: string; type: 'function'; function: {name: string; arguments: string};
}

interface Pending { id: string; name: string; args: string }
export class ToolCallStream {
  private calls = new Map<number, Pending>();
  private count = 0;

  add(deltas: unknown, ollama = false): void {
    if (deltas === undefined) return;
    if (!Array.isArray(deltas)) throw new Error('Некорректное поле tool_calls провайдера.');
    for (const delta of deltas) {
      if (!delta || typeof delta !== 'object') throw new Error('Некорректный структурированный вызов.');
      const fullArguments=ollama&&delta.function?.arguments&&typeof delta.function.arguments==='object'&&!Array.isArray(delta.function.arguments)?JSON.stringify(delta.function.arguments):null;
      const repeated=ollama?[...this.calls].find(([,call])=>delta.id?call.id===delta.id:fullArguments!==null&&call.name===delta.function?.name&&call.args===fullArguments):undefined;
      const index = ollama ? delta.index ?? delta.function?.index ?? repeated?.[0] ?? this.count++ : delta.index;
      if (!Number.isInteger(index) || index < 0 || index >= 16) throw new Error('Некорректный индекс или превышен лимит 16 вызовов.');
      if (delta.type && delta.type !== 'function') throw new Error('Неподдерживаемый тип инструмента.');
      const current = this.calls.get(index) || {id:'', name:'', args:''};
      if(ollama&&this.calls.has(index)&&fullArguments!==null&&current.name===delta.function?.name&&current.args===fullArguments&&(!delta.id||!current.id||current.id===delta.id))continue;
      if (delta.id !== undefined) {
        if (typeof delta.id !== 'string' || (current.id && current.id !== delta.id)) throw new Error('Изменился ID вызова инструмента.');
        current.id = delta.id;
      }
      if (delta.function?.name !== undefined) {
        if (typeof delta.function.name !== 'string') throw new Error('Некорректное имя инструмента.');
        current.name += delta.function.name;
      }
      const args = delta.function?.arguments;
      if (args !== undefined) {
        if (ollama && args && typeof args === 'object' && !Array.isArray(args)) {
          if (current.args) throw new Error('Повтор аргументов структурированного вызова Ollama.');
          current.args = JSON.stringify(args);
        } else if (typeof args === 'string') current.args += args;
        else throw new Error('Некорректные аргументы tool_calls.');
      }
      if (current.args.length > 2*1024*1024+8192 || current.name.length > 128 || current.id.length > 256) throw new Error('Слишком большой вызов инструмента.');
      this.calls.set(index, current);
    }
  }

  finish(complete: boolean): ToolCall[] {
    if (this.calls.size && !complete) throw new Error('Поток оборвался до завершения tool_calls. Ничего не выполнено.');
    const ids = new Set<string>();
    return [...this.calls].sort(([a], [b]) => a - b).map(([index, call]) => {
      if (!call.name) throw new Error('В tool_calls отсутствует имя функции.');
      const id = call.id || `call_${crypto.randomUUID()}_${index}`;
      if (ids.has(id)) throw new Error('Повтор ID инструмента в ответе.');
      ids.add(id);
      return {id, type:'function', function:{name:call.name, arguments:call.args || '{}'}};
    });
  }
}
