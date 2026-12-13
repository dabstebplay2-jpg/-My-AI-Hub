export interface ToolDiagnostic { time: string; event: string; data: unknown }
const entries: ToolDiagnostic[] = [];

// Never log request headers, prompts, file contents or raw transport bodies.
export function toolDiagnostic(event: string, data: unknown, secrets: string[] = []): void {
  const clean = (value: unknown, key = ''): unknown => {
    if (/authorization|api.?key|password|secret|^(?:(?:access|refresh|auth|bearer)[_-]?)?token$/i.test(key)) return '[REDACTED]';
    if (typeof value === 'string') {
      for (const secret of secrets.filter(Boolean)) value = (value as string).replaceAll(secret, '[REDACTED]');
      return (value as string).slice(0, 2000);
    }
    if (Array.isArray(value)) return value.slice(0, 32).map(item => clean(item));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item, name)]));
    return value;
  };
  const entry = {time:new Date().toISOString(), event, data:clean(data)};
  entries.push(entry);
  if (entries.length > 200) entries.shift();
  console.debug('[DabsteB tools]', entry);
}

export const getToolDiagnostics = (): ToolDiagnostic[] => structuredClone(entries);
