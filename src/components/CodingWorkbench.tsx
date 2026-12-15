import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, FileCode2, Folder, Play, Plus, RefreshCw, Square, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { applicableRules, CODING_COMMANDS, codingContext, codingEvent, commandPresets, emptyCodingSession, nextCommand, proposeEdits, proposePlan, reviewCode, ruleMetadata, safeCodePath,
  type CheckpointSummary, type CodeEntry, type CodeFile, type CodeRule, type CodingModel, type CodingSession, type GitOverview } from '../core/coding';
import * as native from '../core/coding-native';
import type { Attachment } from '../core/providers/openai-compatible';
import { errorMessage } from '../core/types';
import { CodeDiff } from './CodeDiff';
import { useDialog } from './useDialog';
import './coding.css';
import './access.css';

type Tab = 'files' | 'changes' | 'terminal' | 'plan' | 'rules' | 'git' | 'journal';
const tabs: [Tab, string][] = [['files', 'Файлы'], ['changes', 'Правки'], ['terminal', 'Терминал'], ['plan', 'План и ревью'], ['rules', 'Правила и skills'], ['git', 'Git'], ['journal', 'История']];
interface Props {
  reasoningControl?: React.ReactNode; modelControl?: React.ReactNode;
  root: string | null; name: string; session?: CodingSession; model: CodingModel; needsKey: boolean; instructions: string;
  onSessionChange: (session: CodingSession) => void; onChooseFolder: () => Promise<void>;
  onToChat: (text: string, attachments: Attachment[]) => void; onSettings: () => void; onClose: () => void;
}

export default function CodingWorkbench(props: Props) {
  const { root, model, needsKey, instructions } = props;
  const [session, setSession] = useState(() => props.session?.root === root ? props.session : emptyCodingSession(root || ''));
  const current = useRef(session); const callbacks = useRef(props); callbacks.current = props;
  const [tab, setTab] = useState<Tab>(session.selectedPaths.length||session.pending.length?'files':'terminal');
  const [tree, setTree] = useState<Record<string, CodeEntry[]>>({});
  const [expanded, setExpanded] = useState<string[]>(['']);
  const [files, setFiles] = useState<CodeFile[]>([]);
  const [active, setActive] = useState('');
  const [rules, setRules] = useState<CodeRule[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [writing, setWriting] = useState(false);
  const [loadingFile, setLoadingFile] = useState(!!root && !!(session.selectedPaths.length || session.pending.length));
  const [newPath, setNewPath] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Awaited<ReturnType<typeof native.codeSearch>> | null>(null);
  const [accepted, setAccepted] = useState<string[]>(() => session.pending.map(edit => edit.path));
  const [command, setCommand] = useState(session.testCommand);
  const [presets, setPresets] = useState<ReturnType<typeof commandPresets>>([]);
  const [timeout, setTimeout] = useState(60);
  const [job, setJob] = useState<string | null>(null);
  const [access, setAccess] = useState<native.AccessMode>('always_ask');
  const [accessReady, setAccessReady] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false);
  const [shell, setShell] = useState<native.CommandShell>('powershell');
  const [scope, setScope] = useState<native.CommandScope>('sandbox');
  const [pythonCode, setPythonCode] = useState('');
  const lastTerminalInput = useRef('');
  const [approval, setApproval] = useState<native.CommandTicket | null>(null);
  const [agentActive, setAgentActive] = useState(false);
  const [agentMessage, setAgentMessage] = useState('');
  const agent = useRef<{ controller: AbortController; count: number; results: string; goal: string; context: string } | null>(null);
  const [output, setOutput] = useState(() => session.lastRun ? session.lastRun.stdout + session.lastRun.stderr : '');
  const [git, setGit] = useState<GitOverview | null>(null);
  const [gitPath, setGitPath] = useState('');
  const [loadingGit, setLoadingGit] = useState(false);
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const [newTask, setNewTask] = useState('');
  const [pendingExit, setPendingExit] = useState<(() => void) | null>(null);
  const ai = useRef<AbortController | null>(null); const jobRef = useRef<string | null>(null);
  const mounted = useRef(true); const writeRef = useRef(false);
  const dirty = files.some(file => file.before === null || file.content !== file.before);
  const unpreserved = files.some(file => (file.before === null || file.content !== file.before) && !session.pending.some(edit => edit.path === file.path && edit.before === file.before && edit.after === file.content));
  function update(change: Partial<CodingSession> | ((value: CodingSession) => CodingSession)) {
    if (!mounted.current) return;
    const value = typeof change === 'function' ? change(current.current) : { ...current.current, ...change };
    current.current = value; setSession(value); callbacks.current.onSessionChange(value);
  }
  function fail(error: unknown) { if (mounted.current) setError(errorMessage(error)); }
  function requestExit(action: () => void) {
    if (writeRef.current) return;
    if (unpreserved) setPendingExit(() => action);
    else action();
  }
  function close() {
    if (pendingExit) setPendingExit(null);
    else requestExit(props.onClose);
  }
  function finishExit(save: boolean) {
    setPendingExit(null);
    if (!writeRef.current && (!save || stageDrafts())) pendingExit?.();
  }
  const dialog = useDialog(close);
  useEffect(() => {
    mounted.current = true;
    void native.codeAccessStatus().then(mode => { if (mounted.current) { setAccess(mode); setAccessReady(true); } }).catch(fail);
    if (root) {
      void native.codeList(root).then(entries => { if (mounted.current) setTree({ '': entries }); }).catch(fail);
      void native.codeRead(root, 'package.json').then(text => { if (mounted.current) setPresets(commandPresets(text)); }).catch(() => {});
      const paths = [...new Set([...current.current.selectedPaths, ...current.current.pending.map(edit => edit.path)])].slice(0, 8);
      void Promise.allSettled(paths.map(async path => {
        const edit = current.current.pending.find(edit => edit.path === path);
        return edit ? { path, before: edit.before, content: edit.after } : { path, before: await native.codeRead(root, path), content: '' };
      })).then(results => {
        if (!mounted.current) return;
        const restored = results.flatMap(result => result.status === 'fulfilled' ? [{ ...result.value, content: current.current.pending.some(edit => edit.path === result.value.path) ? result.value.content : result.value.before || '' }] : []);
        const failed = results.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') fail(failed.reason);
        setFiles(restored); setActive(restored[0]?.path || ''); update({ selectedPaths: restored.map(file => file.path) });
      }).catch(fail).finally(() => { if (mounted.current) setLoadingFile(false); });
    }
    return () => { mounted.current = false; ai.current?.abort(); agent.current?.controller.abort(); if (jobRef.current) void native.codeCancel(jobRef.current).catch(() => {}); };
  }, [root]);
  const pathsKey = files.map(file => file.path).join('\0');
  useEffect(() => {
    let cancelled = false;
    if (root) void native.codeRules(root, files.map(file => file.path)).then(value => { if (!cancelled) setRules(value); }).catch(fail);
    return () => { cancelled = true; };
  }, [root, pathsKey]);
  useEffect(() => { if (tab === 'journal' && root) void native.codeCheckpoints(root).then(setCheckpoints).catch(fail); }, [tab, root]);

  async function toggleDirectory(path: string) {
    if (!root) return;
    if (expanded.includes(path)) { setExpanded(value => value.filter(item => item !== path)); return; }
    try { const entries = await native.codeList(root, path); setTree(value => ({ ...value, [path]: entries })); setExpanded(value => [...value, path]); } catch (error) { fail(error); }
  }
  async function openFile(path: string) {
    if (!root || loadingFile) return;
    if (files.some(file => file.path === path)) { setActive(path); setTab('files'); return; }
    if (files.length >= 8) { setError('Можно выбрать до 8 файлов. Уберите лишние из контекста.'); return; }
    setLoadingFile(true); setError('');
    try {
      const text = await native.codeRead(root, path);
      if (!mounted.current) return;
      setFiles(value => [...value, { path, before: text, content: text }]); setActive(path); setTab('files');
      update(value => ({ ...value, selectedPaths: [...new Set([...value.selectedPaths, path])].slice(0, 8) }));
    } catch (error) { fail(error); } finally { setLoadingFile(false); }
  }
  function stageDrafts() {
    const pending = files.filter(file => file.before === null || file.content !== file.before).map(file => ({ path: file.path, before: file.before, after: file.content }));
    if (!pending.length) { setError('В редакторе нет изменений.'); return false; }
    const encoder = new TextEncoder();
    if (pending.some(edit => edit.after.includes('\0') || encoder.encode(edit.after).length > 512 * 1024)) {
      setError('Черновик слишком большой или содержит двоичные данные. Сократите файл до 512 КиБ.');
      return false;
    }
    update(value => codingEvent({ ...value, pending }, 'proposal', `Подготовлены правки: ${pending.map(edit => edit.path).join(', ')}`));
    setAccepted(pending.map(edit => edit.path)); setTab('changes');
    return true;
  }
  function discardChange(path: string, proposalText?: string) {
    const file = files.find(item => item.path === path);
    // Reject the proposal without dropping any subsequent edits to the same file.
    const reset = file && (proposalText === undefined || file.content === proposalText);
    const remove = reset && file.before === null;
    if (remove) {
      setFiles(value => value.filter(item => item.path !== path));
      if (active === path) setActive(files.find(item => item.path !== path)?.path || '');
    } else if (reset) {
      setFiles(value => value.map(item => item.path === path ? { ...item, content: item.before ?? '' } : item));
    }
    update(value => ({
      ...value,
      pending: value.pending.filter(edit => edit.path !== path),
      selectedPaths: remove ? value.selectedPaths.filter(item => item !== path) : value.selectedPaths,
    }));
    setAccepted(value => value.filter(item => item !== path));
  }
  async function refreshGit() {
    if (!root || loadingGit) return;
    setLoadingGit(true);
    setError('');
    setGit(null);
    try { setGit(await native.codeGit(root, gitPath)); }
    catch (error) { fail(error); }
    finally { setLoadingGit(false); }
  }
  async function runAi(action: 'plan' | 'review' | 'edit') {
    if (ai.current || !session.goal.trim()) return;
    if (needsKey) { setError('Добавьте ключ выбранной модели в настройках.'); return; }
    const controller = new AbortController(); ai.current = controller; setBusy(action); setError('');
    try {
      const params = { ...model, signal: controller.signal };
      if (action === 'edit') {
        const pending = await proposeEdits(params, session.goal, files, rules, session.selectedSkills, instructions);
        update(value => codingEvent({ ...value, pending }, 'proposal', `Модель предложила ${pending.length} файлов для просмотра`));
        if (mounted.current) { setFiles(value => value.map(file => ({ ...file, content: pending.find(edit => edit.path === file.path)?.after ?? file.content }))); setAccepted(pending.map(edit => edit.path)); setTab('changes'); }
      } else if (action === 'plan') {
        const tasks = await proposePlan(params, session.goal, files, rules, session.selectedSkills, instructions);
        update(value => codingEvent({ ...value, tasks }, 'plan', `План: ${tasks.length} шагов`)); setTab('plan');
      } else {
        const report = await reviewCode(params, session.goal, files, rules, session.selectedSkills, instructions);
        update(value => codingEvent({ ...value, report }, 'review', 'Подготовлен отчёт ревью')); setTab('plan');
      }
    } catch (error) { if (!controller.signal.aborted) fail(error); }
    finally { ai.current = null; if (mounted.current) setBusy(''); }
  }
  async function apply() {
    if (!root || writeRef.current) return;
    const edits = session.pending.filter(edit => accepted.includes(edit.path)); if (!edits.length) return;
    writeRef.current = true; setWriting(true); setError('');
    try {
      const checkpoint = await native.codeApply(root, edits, session.goal || 'Правки из редактора');
      const changed = new Map(edits.map(edit => [edit.path, edit.after]));
      setFiles(value => value.map(file => changed.has(file.path) ? { ...file, before: changed.get(file.path)!, content: file.content === file.before || file.content === changed.get(file.path) ? changed.get(file.path)! : file.content } : file));
      update(value => codingEvent({ ...value, pending: value.pending.filter(edit => !changed.has(edit.path)) }, 'apply', `Применены ${edits.length} файлов · контрольная точка ${checkpoint.id}`));
      setAccepted([]); setTree({ '': await native.codeList(root) }); setExpanded(['']);
    } catch (error) { fail(error); update(value => codingEvent(value, 'error', errorMessage(error))); }
    finally { writeRef.current = false; setWriting(false); }
  }
  async function restore(id: string) {
    if (!root || writeRef.current) return;
    if (dirty) { setError('Сначала примените или отмените черновики редактора.'); return; }
    writeRef.current = true; setWriting(true); setError('');
    try {
      await native.codeRestore(root, id);
      update(value => codingEvent({ ...value, pending: [], selectedPaths: [] }, 'restore', `Восстановлена контрольная точка ${id}`));
      setFiles([]); setAccepted([]); setActive(''); setRestoreId(null); setCheckpoints(await native.codeCheckpoints(root)); setTree({ '': await native.codeList(root) });
    } catch (error) {
      fail(error);
      // The native side may have recorded a partially restored checkpoint.
      void native.codeCheckpoints(root).then(setCheckpoints).catch(() => {});
    } finally { writeRef.current = false; setWriting(false); }
  }
  function stopAgent() { agent.current?.controller.abort(); agent.current=null; setAgentActive(false); if (approval) { void native.codeApproveCommand(approval.id,false).catch(fail); setApproval(null); } if (jobRef.current) void native.codeCancel(jobRef.current).catch(fail); }
  async function changeAccess(mode: native.AccessMode) { try { await native.codeSetAccess(mode); setAccess(mode); setApproval(null); stopAgent(); setConfirmFull(false); update(value=>codingEvent(value,'terminal',`Уровень доступа изменён пользователем: ${mode}`)); } catch(error) { fail(error); } }
  async function agentStep() {
    const run=agent.current; if (!run || run.controller.signal.aborted || !root) return;
    if (run.count >= 5) { setAgentMessage('Достигнут лимит 5 команд. Проверьте результат перед новым запуском.'); agent.current=null; setAgentActive(false); return; }
    try {
      const decision=await nextCommand({...model,signal:run.controller.signal},run.goal,run.context,run.results);
      if (run.controller.signal.aborted || !mounted.current) return;
      setAgentMessage(decision.message); update(value=>codingEvent(value,'terminal',decision.message));
      if (decision.done) { agent.current=null; setAgentActive(false); return; }
      setCommand(decision.command!); setShell(decision.shell!); setScope(decision.scope!);
      const ticket=await native.codePrepareCommand(root,decision.command!,decision.shell!,decision.scope!,timeout);
      if (run.controller.signal.aborted) { await native.codeApproveCommand(ticket.id,false); return; }
      if (ticket.needsApproval) setApproval(ticket); else await executeTicket(ticket);
    } catch(error) { if (!run.controller.signal.aborted) fail(error); agent.current=null; setAgentActive(false); }
  }
  async function startAgent() {
    if (!root || !accessReady || needsKey || !session.goal.trim() || agent.current || jobRef.current) return;
    try { const context=[instructions,codingContext(files,rules,session.selectedSkills)].filter(Boolean).join('\n\n'); agent.current={controller:new AbortController(),count:0,results:'',goal:session.goal,context}; setAgentActive(true); setError(''); await agentStep(); } catch(error) { fail(error); setAgentActive(false); }
  }
  async function runCommand() {
    const input = shell === 'python' ? pythonCode : command;
    if (!root || jobRef.current || agentActive || approval || !accessReady || !input.trim()) return;
    try { const ticket=await native.codePrepareCommand(root,input,shell,scope,timeout); if(!mounted.current) { await native.codeApproveCommand(ticket.id,false); return; } if(ticket.needsApproval) setApproval(ticket); else await executeTicket(ticket); } catch(error) { fail(error); }
  }
  async function executeTicket(ticket: native.CommandTicket) {
    if (!root || jobRef.current || !mounted.current) return;
    const id = crypto.randomUUID(); jobRef.current = id; setJob(id); setOutput(''); setError('');
    lastTerminalInput.current = ticket.command;
    setApproval(null); update(value => codingEvent({ ...value, testCommand: ticket.shell==='python'?value.testCommand:ticket.command, lastRun:undefined }, 'terminal', `Запуск (${ticket.scope}, ${ticket.shell}): ${ticket.command}`));
    let continueAgent=false;
    try {
      const result = await native.codeRun(root, id, ticket.command, ticket.timeout, chunk => { if (mounted.current) setOutput(value => (value + chunk.text).slice(-1_048_576)); },ticket.id);
      update(value => codingEvent({ ...value, lastRun: { ...result, stdout: result.stdout.slice(-20_000), stderr: result.stderr.slice(-20_000) } }, 'terminal', `${result.status} · код ${result.code ?? '—'} · ${result.elapsedMs} мс${result.truncated ? ' · вывод сокращён' : ''}\n${result.stdout.slice(-12000)}\n${result.stderr.slice(-8000)}`));
      const run=agent.current; if(run && !run.controller.signal.aborted && result.status==='completed') { run.count++; run.results+=`\nКоманда (${ticket.scope}/${ticket.shell}): ${ticket.command}\nКод: ${result.code}\n${result.stdout.slice(-12000)}\n${result.stderr.slice(-8000)}`; continueAgent=true; }
    } catch (error) { fail(error); update(value => codingEvent(value, 'error', errorMessage(error))); agent.current?.controller.abort(); agent.current=null; setAgentActive(false); }
    finally { jobRef.current = null; if (mounted.current) setJob(null); }
    if(continueAgent) await agentStep(); else if(agent.current) { agent.current=null; setAgentActive(false); }
  }
  function toChat(prompt: string) {
    try {
      const context = codingContext(files, rules, session.selectedSkills);
      requestExit(() => props.onToChat(`${prompt}\n\nЗадача: ${session.goal}`, [{ name: 'Контекст кода.txt', type: 'text/plain', text: context }]));
    } catch (error) { fail(error); }
  }
  function renderTree(path: string, depth = 0): React.ReactNode {
    return (tree[path] || []).map(entry => <div key={entry.path}><button className={`code-tree-item ${active === entry.path ? 'selected' : ''}`} style={{ paddingLeft: 10 + depth * 14 }} disabled={loadingFile || !!busy || writing} onClick={() => void (entry.directory ? toggleDirectory(entry.path) : openFile(entry.path))} title={entry.path}>
      {entry.directory ? expanded.includes(entry.path) ? <ChevronDown size={13}/> : <ChevronRight size={13}/> : <FileCode2 size={13}/>}<span>{entry.name}</span></button>{entry.directory && expanded.includes(entry.path) && renderTree(entry.path, depth + 1)}</div>);
  }
  const selected = files.find(file => file.path === active);
  const applicable = applicableRules(rules, files.map(file => file.path), session.selectedSkills);
  return <div className="code-overlay"><div className="code-workbench" role="dialog" aria-modal="true" aria-label="dabsteb code" ref={dialog}>
    <header className="code-header" inert={!!pendingExit}><div><h2><FileCode2 size={21}/>dabsteb code</h2><small title={root || ''}>{root || props.name}</small></div><button className="icon-btn" disabled={writing} aria-label="Закрыть dabsteb code" onClick={close}><X size={20}/></button></header>
    {!root ? <div className="code-empty"><Folder size={40}/><h2>Откройте папку проекта</h2><p>Редактор, предложения правок, терминал и контрольные точки.</p><button className="btn-primary" onClick={() => void props.onChooseFolder().catch(fail)}>Открыть папку</button>{error && <p role="alert">{error}</p>}</div> : <>
      <div className="code-goal" inert={!!pendingExit}><label>Задача<textarea aria-label="Задача для кода" rows={2} maxLength={8000} value={session.goal} placeholder="Что нужно изменить или проверить?" disabled={!!busy || writing || agentActive || !!job} onChange={event => update({ goal: event.target.value })}/></label><div className="code-actions"><button className="btn-primary" disabled={!accessReady || !!job || agentActive || !!approval || needsKey || !session.goal.trim()} onClick={()=>{setTab('terminal');void startAgent();}}>Выполнить задачу моделью</button>{agentActive && <button className="secondary-btn" onClick={stopAgent}>Остановить агента</button>}<button className="secondary-btn" disabled={!!busy || writing || !session.goal.trim()} onClick={() => void runAi('plan')}>Составить план</button><button className="secondary-btn" disabled={!!busy || writing || !files.length || !session.goal.trim()} onClick={() => void runAi('review')}>Ревью кода</button><button className="btn-primary" disabled={!!busy || writing || !files.length || !session.goal.trim()} onClick={() => void runAi('edit')}>Предложить правки</button>{busy && <button className="secondary-btn" onClick={() => ai.current?.abort()}><Square size={13}/>Остановить модель</button>}</div><small>{busy ? 'Модель готовит ответ…' : `${files.length}/8 файлов в контексте · ${applicable.length} правил и skills`}{needsKey && <> · <button className="text-btn" onClick={() => requestExit(props.onSettings)}>Добавить API-ключ</button></>}</small><div className="composer-model-controls code-composer-controls" inert={!!busy||writing||agentActive||!!job}>{props.reasoningControl}{props.modelControl||<span>{model.model}</span>}</div></div>
      <div className="code-body" inert={!!pendingExit}><nav className="code-tabs" aria-label="Разделы кода">{tabs.map(([id, name]) => <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{name}{id === 'changes' && !!session.pending.length && <b>{session.pending.length}</b>}</button>)}</nav>
      {error && <div className="inline-error code-error" role="alert">{error}<button className="icon-btn" aria-label="Закрыть ошибку" onClick={() => setError('')}><X size={14}/></button></div>}
      {tab === 'terminal' && <div className="code-permissions">
        <div className="code-actions"><label>Доступ <select aria-label="Уровень доступа" value={access} disabled={!accessReady || !!job || agentActive} onChange={event=>{ const mode=event.target.value as native.AccessMode; if(mode==='full')setConfirmFull(true); else void changeAccess(mode); }}><option value="always_ask">Запрашивать всегда</option><option value="auto">Решать за меня</option><option value="full">Полный доступ</option></select></label>
        <label>Среда <select aria-label="Среда выполнения" value={scope} disabled={!!job || agentActive || !!approval} onChange={event=>setScope(event.target.value as native.CommandScope)}><option value="sandbox">Docker-песочница · без сети</option><option value="host" disabled={shell==='python'}>Компьютер · папка проекта</option></select></label>
        <label>Оболочка <select aria-label="Оболочка команд" value={shell} disabled={!!job || agentActive || !!approval} onChange={event=>setShell(event.target.value as native.CommandShell)}><option value="powershell">PowerShell</option><option value="cmd" disabled={scope==='sandbox'}>Windows CMD</option><option value="python" disabled={scope==='host'}>Python</option></select></label>
        </div>
        <small>{!accessReady ? 'Подключение системы разрешений…' : access==='always_ask' ? 'Каждая команда требует подтверждения.' : access==='auto' ? 'Команды в Docker и создание новых файлов в папке проекта выполняются автоматически. Команды на компьютере требуют подтверждения.' : 'Команды на компьютере выполняются без подтверждений, с правами пользователя.'} Выбор «Запрашивать всегда» или «Решать за меня» сохраняется; полный доступ действует только до перезапуска.</small>
        <small>{shell==='python'?'Python: образ python:3.12-slim, без сети и доступа к файлам проекта. Временные файлы исчезают после завершения.':'Песочница: PowerShell для Linux + .NET SDK, /workspace, без сети. Проект и ключи не монтируются. Образ: mcr.microsoft.com/dotnet/sdk:8.0. CMD доступен на компьютере Windows.'}</small>
        {confirmFull && <div role="alert"><p>Полный доступ разрешит модели выполнять произвольные команды на компьютере без отдельных подтверждений, включая изменение и удаление файлов. Права администратора не предоставляются.</p><button className="secondary-btn danger-text" onClick={()=>void changeAccess('full')}>Подтвердить полный доступ на этот запуск</button><button className="text-btn" onClick={()=>setConfirmFull(false)}>Отмена</button></div>}
        {agentMessage && <p>{agentMessage}</p>}
        {approval && <div className="code-approval" role="region" aria-label="Разрешение команды"><b>{approval.scope==='host' ? 'Выход из песочницы: выполнить на компьютере?' : 'Разрешить команду в песочнице?'}</b><p>{approval.shell} · {approval.scope==='host' ? approval.root : approval.shell==='python'?'/tmp (Docker)':'/workspace (Docker)'} · {approval.timeout} сек</p><pre>{approval.command}</pre><button className="btn-primary" onClick={()=>{ const ticket=approval; void native.codeApproveCommand(ticket.id,true).then(()=>executeTicket(ticket)).catch(fail); }}>Разрешить один раз</button><button className="secondary-btn" onClick={()=>{ void native.codeApproveCommand(approval.id,false).catch(fail); setApproval(null); stopAgent(); }}>Отклонить</button></div>}
      </div>}
      <div className="code-content">
        {tab === 'files' && <div className="code-files"><aside className="code-explorer"><div className="code-explorer-title">Файлы<button className="icon-btn" title="Обновить дерево" onClick={() => void native.codeList(root).then(entries => { setTree({ '': entries }); setExpanded(['']); }).catch(fail)}><RefreshCw size={14}/></button></div><div className="code-search"><input aria-label="Поиск по коду" value={query} maxLength={200} placeholder="Поиск по содержимому" onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void native.codeSearch(root, query).then(setHits).catch(fail); }}/><button className="text-btn" onClick={() => void native.codeSearch(root, query).then(setHits).catch(fail)}>Найти</button></div>
          {hits ? <div className="code-hits"><button className="text-btn" onClick={() => setHits(null)}>← К дереву</button><small>{hits.hits.length} совпадений{hits.limited ? ' · достигнут лимит' : ''}</small>{hits.hits.map((hit, index) => <button key={index} onClick={() => void openFile(hit.path)}><b>{hit.path}:{hit.line}</b><code>{hit.text}</code></button>)}</div> : renderTree('')}
          <div className="code-new-file"><input aria-label="Путь нового файла" placeholder="src/new-file.ts" value={newPath} onChange={event => setNewPath(event.target.value)}/><button className="secondary-btn" disabled={!!busy || writing || files.length >= 8} onClick={() => {
            const path = safeCodePath(newPath.trim()); if (!path) { setError('Укажите относительный путь внутри проекта.'); return; }
            if (files.some(file => file.path === path)) { setActive(path); return; }
            setFiles(value => [...value, { path, before: null, content: '' }]); setActive(path); setNewPath('');
          }}><Plus size={13}/>Новый файл</button></div>
        </aside><section className="code-editor-area"><div className="code-file-tabs">{files.map(file => <button key={file.path} className={active === file.path ? 'selected' : ''} onClick={() => setActive(file.path)}>{file.path}{(file.before === null || file.content !== file.before) && ' •'}</button>)}</div>{selected ? <><div className="code-editor-toolbar"><span>{selected.before === null ? 'Новый файл · создастся после применения' : 'Черновик · сохранение через просмотр правок'}</span><button className="text-btn" disabled={!!busy || writing} onClick={() => {
              if (selected.before === null || selected.content !== selected.before) { setError('Сначала отмените черновик кнопкой «Сбросить черновик».'); return; }
              setFiles(value => value.filter(file => file.path !== active)); update(value => ({ ...value, selectedPaths: value.selectedPaths.filter(path => path !== active) })); setActive(files.find(file => file.path !== active)?.path || '');
            }}>Убрать из контекста</button><button className="text-btn" disabled={!!busy || writing} onClick={() => discardChange(selected.path)}>Сбросить черновик</button></div><textarea className="code-editor" spellCheck={false} aria-label={`Код ${selected.path}`} value={selected.content} disabled={!!busy || writing} onChange={event => setFiles(value => value.map(file => file.path === active ? { ...file, content: event.target.value } : file))}/></> : <div className="code-empty"><FileCode2 size={32}/><p>Выберите файл в дереве. Модель получает только выбранные файлы и применимые правила.</p></div>}<footer className="code-editor-footer"><button className="btn-primary" disabled={!dirty || !!busy || writing} onClick={stageDrafts}>Просмотреть правки</button><button className="secondary-btn" disabled={!files.length || !!busy || writing || !!job} onClick={() => toChat('Помоги разобраться с выбранным кодом.')}>Контекст в чат</button><span>{files.reduce((total, file) => total + file.content.length, 0).toLocaleString('ru-RU')} символов</span></footer></section></div>}
        {tab === 'changes' && <section className="code-scroll"><div className="code-section-heading"><div><h3>Предложения правок</h3><p>Выберите файлы и примените. Перед записью создаётся контрольная точка; изменения на диске проверяются на конфликт.</p></div><button className="btn-primary" disabled={writing || !!busy || !!job || !session.pending.some(edit => accepted.includes(edit.path))} onClick={() => void apply()}><Check size={15}/>{writing ? 'Сохраняю…' : `Применить выбранные (${accepted.length})`}</button></div>{!session.pending.length && <p className="code-placeholder">Правок пока нет. Измените файл в редакторе или попросите модель предложить изменения.</p>}{session.pending.map(edit => <article className="code-change" key={edit.path}><header><label><input type="checkbox" disabled={writing} checked={accepted.includes(edit.path)} onChange={event => setAccepted(value => event.target.checked ? [...value, edit.path] : value.filter(path => path !== edit.path))}/>{edit.path}{edit.before === null && <small>новый файл</small>}</label><button className="text-btn" disabled={writing} onClick={() => discardChange(edit.path, edit.after)}>Отклонить</button></header><CodeDiff edit={edit}/></article>)}</section>}
        {tab === 'terminal' && <section className="code-scroll code-terminal">
          <h3>Сессия · dabsteb code</h3>
          <div className="code-session-feed" aria-label="Лента действий">{session.events.slice(-18).map(event=><details key={event.id} className={'event-'+event.kind}><summary>{event.kind==='terminal'?'⌘':event.kind==='apply'?'✎':'◇'} {event.text.split('\n')[0].slice(0,160)}</summary><pre>{event.text}</pre></details>)}</div>
          {shell==='python'
            ? <label className="settings-label">Код Python<textarea rows={5} maxLength={8000} value={pythonCode} disabled={!!job || !!approval} onChange={event=>setPythonCode(event.target.value)}/></label>
            : <>
              <p>Рабочая папка: {scope==='host' ? root : '/workspace (Docker)'}.</p>
              <div className="code-presets">{presets.map(preset => <button className="secondary-btn" disabled={!!job || !!approval} key={preset.command} onClick={() => { setCommand(preset.command); update({ testCommand: preset.command }); }}>{preset.label}</button>)}</div>
              <label className="settings-label">Команда<textarea aria-label="Команда терминала" rows={3} maxLength={8000} value={command} disabled={!!job || !!approval} onChange={event => { setCommand(event.target.value); update({ testCommand: event.target.value }); }}/></label>
            </>}
          <div className="code-actions">
            <label>Лимит, сек <input className="code-timeout" type="number" min={1} max={120} value={timeout} disabled={!!job || !!approval} onChange={event => setTimeout(Math.max(1, Math.min(120, Number(event.target.value) || 60)))}/></label>
            <button className="btn-primary" disabled={!!job || !!approval || writing || !(shell==='python'?pythonCode:command).trim()} onClick={() => void runCommand()}><Play size={14}/>Запустить</button>
            {job && <button className="secondary-btn" onClick={() => void native.codeCancel(job).catch(fail)}><Square size={14}/>Остановить команду</button>}
            <button className="secondary-btn" disabled={!!job || !output} onClick={() => requestExit(() => props.onToChat('Разбери результат команды и предложи следующие шаги.\n\n' + lastTerminalInput.current, [{ name: 'Вывод терминала.txt', type: 'text/plain', text: output.slice(-30_000) }]))}>Результат в чат</button>
          </div>
          <small>{job ? 'Выполняется…' : session.lastRun ? `${session.lastRun.status} · код ${session.lastRun.code ?? '—'} · ${session.lastRun.elapsedMs} мс${session.lastRun.truncated ? ' · вывод сокращён до 1 МиБ' : ''}` : 'Команды ещё не запускались.'}</small>
          <pre aria-live="polite" aria-label="Вывод терминала">{output || 'Вывод появится здесь.'}</pre>
        </section>}
        {tab === 'plan' && <section className="code-scroll"><h3>План работы</h3>{session.tasks.map(task => <label className="code-task" key={task.id}><input type="checkbox" checked={task.done} onChange={event => update(value => ({ ...value, tasks: value.tasks.map(item => item.id === task.id ? { ...item, done: event.target.checked } : item) }))}/><span className={task.done ? 'done' : ''}>{task.text}</span><button className="icon-btn" aria-label={`Удалить шаг ${task.text}`} onClick={() => update(value => ({ ...value, tasks: value.tasks.filter(item => item.id !== task.id) }))}><X size={13}/></button></label>)}<form className="code-add-task" onSubmit={event => { event.preventDefault(); if (newTask.trim() && session.tasks.length < 30) { update(value => ({ ...value, tasks: [...value.tasks, { id: crypto.randomUUID(), text: newTask.trim(), done: false }] })); setNewTask(''); } }}><input aria-label="Новый шаг" maxLength={600} value={newTask} onChange={event => setNewTask(event.target.value)} placeholder="Добавить шаг вручную"/><button className="secondary-btn" disabled={!newTask.trim() || session.tasks.length >= 30}>Добавить</button></form><h3>Команды для чата</h3><div className="code-presets">{CODING_COMMANDS.map(item => <button key={item.name} disabled={!!busy || !!job || writing} className="secondary-btn" onClick={() => toChat(item.prompt)} title={item.prompt}>{item.name}</button>)}</div><h3>Ревью</h3>{session.report ? <div className="markdown-body code-review"><ReactMarkdown remarkPlugins={[remarkGfm]}>{session.report}</ReactMarkdown></div> : <p className="code-placeholder">Выберите файлы и нажмите «Ревью кода». Отчёт модели появится здесь.</p>}</section>}
        {tab === 'rules' && <section className="code-scroll"><h3>Контекст проекта</h3><p>AGENTS.md и CLAUDE.md применяются с учётом папки файла. Cursor rules учитывают alwaysApply и globs. Skills и команды Markdown подключаются вручную как инструкции.</p>{!rules.length && <p className="code-placeholder">Правила не найдены. Добавьте AGENTS.md, CLAUDE.md, .cursor/rules/*.mdc или .agents/skills/&lt;имя&gt;/SKILL.md.</p>}{rules.map(rule => { const meta = ruleMetadata(rule); const enabled = applicable.some(item => item.path === rule.path); return <details className="code-rule" key={rule.path}><summary><span>{rule.kind !== 'instruction' && <input aria-label={`Подключить ${rule.path}`} type="checkbox" disabled={!!busy} checked={session.selectedSkills.includes(rule.path)} onClick={event => event.stopPropagation()} onChange={event => update(value => ({ ...value, selectedSkills: event.target.checked ? [...value.selectedSkills, rule.path] : value.selectedSkills.filter(path => path !== rule.path) }))}/>}<b>{rule.path}</b></span><small>{enabled ? 'В контексте' : 'Не подключено'} · {rule.kind}</small></summary>{meta.description && <p>{meta.description}</p>}<pre>{rule.content}</pre></details>; })}</section>}
        {tab === 'git' && <section className="code-scroll">
          <h3>Изменения Git</h3>
          <form className="code-add-task" onSubmit={event => { event.preventDefault(); void refreshGit(); }}>
            <input aria-label="Путь для Git" list="code-git-paths" placeholder="Все файлы или путь от корня проекта" value={gitPath} disabled={loadingGit}
              onChange={event => { setGitPath(event.target.value); setGit(null); }}/>
            <datalist id="code-git-paths">{files.map(file => <option value={file.path} key={file.path}/>)}</datalist>
            <button type="submit" className="secondary-btn" disabled={writing || loadingGit}><RefreshCw size={14}/>Обновить Git</button>
          </form>
          <p>Оставьте поле пустым для всей папки или укажите путь к одному файлу.</p>
          {git && (['status', 'unstaged', 'staged'] as const).map(key => {
            const output = git[key];
            return <div key={key}>
              <h4>{{ status: 'Статус', unstaged: 'Не добавлено в индекс', staged: 'В индексе' }[key]}</h4>
              {output.truncated && <p role="alert">Вывод Git обрезан до 1 МиБ. {gitPath ? 'Для полного просмотра используйте Git в терминале.' : 'Укажите путь к отдельному файлу и обновите Git.'}</p>}
              <pre>{output.text || (output.truncated ? '' : 'Нет изменений')}</pre>
            </div>;
          })}
        </section>}
        {tab === 'journal' && <section className="code-scroll"><div className="code-section-heading"><h3>Контрольные точки</h3><button className="secondary-btn" onClick={() => void native.codeCheckpoints(root).then(setCheckpoints).catch(fail)}>Обновить</button></div>{!checkpoints.length && <p className="code-placeholder">Создаются перед применением правок и сохраняются в данных приложения.</p>}{checkpoints.map(checkpoint => <article className="code-checkpoint" key={checkpoint.id}><div><b>{checkpoint.label}</b><small>{new Date(checkpoint.createdAt).toLocaleString('ru-RU')} · {checkpoint.status === 'partially_restored' ? 'Частичный откат' : checkpoint.status} · {checkpoint.edits.length} файлов</small><code>{checkpoint.edits.map(edit => edit.path).join(', ')}</code></div>{checkpoint.status !== 'restored' && <button className="secondary-btn" disabled={writing || !!job || !!busy} onClick={() => setRestoreId(checkpoint.id)}>Восстановить</button>}{restoreId === checkpoint.id && <div className="code-restore-confirm"><p>Вернуть эти файлы к состоянию до правок? Более поздние изменения вызовут конфликт.</p><button className="secondary-btn" disabled={writing} onClick={() => void restore(checkpoint.id)}>Подтвердить откат</button><button className="text-btn" disabled={writing} onClick={() => setRestoreId(null)}>Отмена</button></div>}</article>)}<h3>Журнал действий</h3>{[...session.events].reverse().map(event => <div className="code-event" key={event.id}><small>{new Date(event.time).toLocaleTimeString('ru-RU')} · {event.kind}</small><p>{event.text}</p></div>)}</section>}
      </div></div><footer className="code-status"><span>{files.length} файлов · {session.tasks.filter(task => task.done).length}/{session.tasks.length} шагов</span><span>Правки после просмотра · команды по кнопке</span></footer>
    </>}
    {pendingExit && <div className="code-close-confirm" role="alertdialog" aria-modal="true" aria-label="Несохранённые черновики">
      <h3>В редакторе есть черновики</h3>
      <p>Сохранить их для просмотра перед выходом из редактора?</p>
      <button className="btn-primary" onClick={() => finishExit(true)}>Сохранить как предложение</button>
      <button className="secondary-btn" onClick={() => finishExit(false)}>Закрыть без черновиков</button>
      <button className="text-btn" autoFocus onClick={() => setPendingExit(null)}>Продолжить работу</button>
    </div>}
  </div></div>;
}
