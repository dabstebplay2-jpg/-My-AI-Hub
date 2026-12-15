import { ExternalMaterialApproval } from './components/ExternalMaterialApproval';
import { WindowTitleBar } from './components/WindowTitleBar';
import { lazy,Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AnimatePresence,MotionConfig } from 'framer-motion';
import { Archive,Code2,Database,Download,Folder,FolderPlus,GitBranch,Home,Lightbulb,Menu,MessageSquare,MoreHorizontal,Pin,Plus,Search,Settings,Sparkles,Trash2,X } from 'lucide-react';
import { BrandMark,Daba } from './components/Brand';
import { responseAssets,localProvider } from './core/response-assets';
import { applyAppearance } from './core/theme';
import { getProvider,configureProviders } from './config/providers';
import { type Attachment } from './core/providers/openai-compatible';
import { useModelCatalog } from './components/useModelCatalog';
import { emptyModelFilters,modelKey,modelRef } from './core/model-catalog';
import { chooseDirectory,isTauri,saveTextFile } from './core/native';
import { messageText,routeRequest } from './core/router';
import { type SearchMode } from './core/auto-route';
import { DEFAULT_SETTINGS,errorMessage,type ActivityStep,type AppSettings,type ChatSession,type Project } from './core/types';
import { MessageBubble } from './components/MessageBubble';
import { ChatComposer,type ComposerDraft } from './components/ChatComposer';
import { ArtifactPanel } from './components/ArtifactPanel';
import { SettingsModal } from './components/SettingsModal';
import { SkillsPanel } from './components/SkillsPanel';
import { ModelSelector } from './components/ModelSelector';
import { EMPTY_STATE,exportChat,forkChat,newChat,newProject } from './core/workspace';
import { flushWorkspace,legacyWorkspace,readWorkspace,writeWorkspace } from './core/storage';
import { readSettings,restoreCredentials,saveSettings,settingsSecrets,type CredentialState } from './core/settings-vault';
import { ContextMonitor } from './components/ContextMonitor';
import { chatArtifacts } from './core/artifacts';
import { ProjectModal } from './components/ProjectModal';
import { HistoryModal } from './components/HistoryModal';
import { useDialog } from './components/useDialog';
import { DataModal } from './components/DataModal';
import { ReasoningSelector,useReasoning } from './components/ReasoningSelector';
import { reasoningBody,reasoningKey } from './core/reasoning';
import { MemoryPanel } from './components/MemoryPanel';
import { MediaStudio } from './components/MediaStudio';
import type { CodingSession } from './core/coding';
import { generatedAssets,imageMarkdown,type MediaResult,type MediaTarget } from './core/media';
import { ChatTerminalAccess } from './components/ChatTerminalAccess';
import { ChatController,DIRECT_SEARCH } from './core/chat-controller';
import { redactDiagnostic,terminalStatus,legacyExecution,canContinueExecution } from './core/execution';
import { InlineWork,WorkPanel } from './components/WorkPanel';
import { analyzeIntent } from './core/intent';
import type { ResearchMode } from './core/research/types';
import type { CommandTicket } from './core/coding-native';
const CodingWorkbench = lazy(() => import('./components/CodingWorkbench'));

const SETTINGS_KEY = 'ai-hub-settings-v20';

function loadSettings(): AppSettings {
  try {
    const value = readSettings(SETTINGS_KEY);
    configureProviders(value.customProviders);
    return { ...DEFAULT_SETTINGS, ...value,modelCatalogVersion:1, apiKeys: { ...DEFAULT_SETTINGS.apiKeys, ...value.apiKeys },
      enabledTools: { ...DEFAULT_SETTINGS.enabledTools, ...value.enabledTools } };
  } catch { return DEFAULT_SETTINGS; }
}

export default function App() {
  const [state, setState] = useState(EMPTY_STATE);
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [confirmReset, setConfirmReset] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [exitSnapshotId, setExitSnapshotId] = useState<number>();
  const exitRequest = useRef<number|undefined>(undefined);
  const exitSnapshot = useRef<{id:number; resolve:(snapshot:typeof state | null)=>void}|undefined>(undefined);
  const pendingConsent = useRef(new Set<()=>void>());
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [credentialBaseline, setCredentialBaseline] = useState<CredentialState>();
  const credentialLoad = useRef<Promise<CredentialState> | null>(null);
  const [credentialAttempt, setCredentialAttempt] = useState(0);
  const [readingKeys, setReadingKeys] = useState(true);
  const [running, setRunning] = useState<{ chatId: string; index: number } | null>(null);
  const [isThinking, setIsThinking] = useState(false);
  const [isViewingImage, setIsViewingImage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [showArtifact, setShowArtifact] = useState(false);
  const [showWork,setShowWork]=useState(false);
  const [workIndex,setWorkIndex]=useState<number|null>(null);
  const dismissedRuns=useRef(new Set<string>());
  const scrollPositions=useRef(new Map<string,number>());
  const [showSettings, setShowSettings] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showHistory, setShowHistory] = useState<'chats' | 'archive' | null>(null);
  const [showMemory,setShowMemory]=useState(false);
  const [unplacedMedia,setUnplacedMedia]=useState<MediaResult[]>([]);
  const [mediaKind,setMediaKind]=useState<'image'|'video'|null>(null);
  const [conversationMode,setConversationMode]=useState<'chat'|'goal'|'plan'>('chat');
  const [researchMode,setResearchMode]=useState<ResearchMode>('smart');
  configureProviders(settings.customProviders);
  const [showData, setShowData] = useState(false);
  const [showCoding, setShowCoding] = useState(false);
  const [showProjects,setShowProjects]=useState(false);
  const [externalApproval,setExternalApproval]=useState<{provider:string;count:number;proceed:()=>void;cancel:()=>void}|null>(null);
  const [projectEditor, setProjectEditor] = useState<Project | null>(null);
  const [preferredArtifact, setPreferredArtifact] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(()=>localStorage.getItem('dabsteb-sidebar-collapsed')==='true');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarDialog = useDialog<HTMLElement>(() => setSidebarOpen(false), sidebarOpen);
  useEffect(()=>{localStorage.setItem('dabsteb-sidebar-collapsed',String(sidebarCollapsed));},[sidebarCollapsed]);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 740px)');
    const onResize = () => { if (!narrow.matches) setSidebarOpen(false); };
    narrow.addEventListener('change', onResize);
    return () => narrow.removeEventListener('change', onResize);
  }, []);
  const [chatMenu, setChatMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [directory, setDirectory] = useState<string | null>(null);
  const [editing, setEditing] = useState<ComposerDraft | null>(null);
  const {catalogs:models,refresh:refreshModels}=useModelCatalog(settings);
  const settingsRef=useRef(settings);settingsRef.current=settings;
  const codeThread=useRef<string|null>(null); const codeSeen=useRef(new Set<string>());
    const [commandApproval,setCommandApproval]=useState<{chatId:string;index:number;ticket:CommandTicket}|null>(null);
  const approvalDecision=useRef<((allowed:boolean)=>void)|null>(null);
  const [terminalOutput,setTerminalOutput]=useState<{chatId:string;index:number;text:string}|null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const autoScroll = useRef(true);
  const activeChat = state.activeChatId ? state.chats[state.activeChatId] : undefined;
  const activeProject = state.activeProjectId ? state.projects[state.activeProjectId] : undefined;
  const effectiveDirectory = activeProject ? activeProject.directory : directory;
  const selectedProvider = getProvider(state.providerId);
  const hasDraft=useRef(false);
  // A grant belongs to one destination and one immutable snapshot of the materials.
  const consentScope=useMemo(()=>({}),[selectedProvider.id,selectedProvider.endpoint,state.model,
    state.chats,activeProject,state.memories,effectiveDirectory,settings.memoryEnabled]);
  const activeContext=Object.values(activeChat?.executions||{}).reverse().find(run=>run.context&&run.task?.provider===selectedProvider.id&&run.task.model===state.model);
  const reasoningState = useReasoning(selectedProvider, state.model, settings.apiKeys[selectedProvider.id] || '', settings.reasoningPreferences?.[reasoningKey(selectedProvider.id, state.model)],settings.modelOverrides?.[modelKey(state.providerId,state.model)]?.reasoning);
  const stateRef=useRef(state);stateRef.current=state;
  const modelsRef=useRef(models);modelsRef.current=models;
  const directoryRef=useRef(directory);directoryRef.current=directory;
  const reasoningRef=useRef(reasoningState);reasoningRef.current=reasoningState;
  const controllerRef=useRef<ChatController|null>(null);
  if(!controllerRef.current)controllerRef.current=new ChatController({
    getState:()=>stateRef.current,
    update:next=>setState(next),
    updateChat:(id,change)=>updateChat(id,change),
    settings:()=>settingsRef.current,
    models:()=>modelsRef.current,
    reasoning:()=>reasoningRef.current,
    directory:()=>directoryRef.current,
    onError:message=>setError(message),
    onRunning:run=>setRunning(run),
    onThinking:value=>setIsThinking(value),
    onViewingImage:value=>setIsViewingImage(value),
    onEditing:edit=>setEditing(edit),
    onTerminalOutput:output=>setTerminalOutput(output),
    onArtifact:(chatId,index,id)=>{if(stateRef.current.activeChatId!==chatId)return;setPreferredArtifact(id||`${index}:code:1`);setShowArtifact(true);setShowWork(false);},
    onRequestSettings:()=>setShowSettings(true),
    requestExternalConsent:info=>new Promise<boolean>(resolve=>{
      if(exitRequest.current!==undefined||info.signal.aborted){resolve(false);return;}
      let settled=false;
      const finish=(allowed:boolean)=>{
        if(settled)return;
        settled=true;
        pendingConsent.current.delete(cancel);
        info.signal.removeEventListener('abort',cancel);
        setExternalApproval(null);
        resolve(allowed&&exitRequest.current===undefined);
      };
      const cancel=()=>finish(false);
      pendingConsent.current.add(cancel);
      info.signal.addEventListener('abort',cancel,{once:true});
      setExternalApproval({provider:info.provider,count:info.count,proceed:()=>finish(true),cancel});
    }),
  });
  const chatController=controllerRef.current;
  useEffect(() => chatController.onApproval(lifecycle => {
    if (lifecycle.kind === 'open') {
      setWorkIndex(lifecycle.meta.index);
      updateChat(lifecycle.meta.chatId, current => { const run = current.executions?.[lifecycle.meta.index]; return run ? { ...current, executions: { ...current.executions, [lifecycle.meta.index]: { ...run, status: 'awaiting_approval' as const } } } : current; });
      setIsThinking(false);
      setCommandApproval({ chatId: lifecycle.meta.chatId, index: lifecycle.meta.index, ticket: lifecycle.ticket });
      approvalDecision.current = (ok: boolean) => chatController.resolveApproval(lifecycle.requestId, ok);
    } else {
      approvalDecision.current = null; setCommandApproval(null);
    }
  }), []);
  function selectModel(providerId:string,model:string){setError(null);setState(previous=>({...previous,providerId,model,chats:previous.activeChatId?{...previous.chats,[previous.activeChatId]:{...previous.chats[previous.activeChatId],modelSelection:modelRef(providerId,model),modelSelectionIssue:undefined}}:previous.chats}));}
  const modelControl=<ModelSelector providers={models} activeProviderId={state.providerId} activeModel={state.model} onSelect={selectModel} onRefresh={refreshModels} filters={settings.modelFilters||emptyModelFilters} onFilters={modelFilters=>setSettings(previous=>({...previous,modelFilters}))}/>;
  const reasoningControl = <ReasoningSelector state={reasoningState} disabled={!!running} onChange={(choice, budget) => setSettings(previous => ({ ...previous, reasoningPreferences: { ...previous.reasoningPreferences, [reasoningKey(state.providerId, state.model)]: { choice, budget } } }))}/>;
  const recent = useMemo(() => Object.values(state.chats).filter(chat => !chat.archived && chat.projectId === state.activeProjectId).sort((a, b) => b.updatedAt - a.updatedAt), [state.chats, state.activeProjectId]);
  const artifacts = useMemo(() => chatArtifacts(activeChat), [activeChat]);
  const lastAssistant = [...(activeChat?.messages || [])].reverse().find(m => m.role === 'assistant');
  useEffect(()=>{
    const fit=()=>{if((showWork||showArtifact)&&window.innerWidth<1100)setSidebarCollapsed(true);};
    fit();window.addEventListener('resize',fit);return()=>window.removeEventListener('resize',fit);
  },[showWork,showArtifact]);
  useEffect(()=>{setResearchMode(activeChat?.researchMode||'smart');},[activeChat?.id]);
  useEffect(()=>{
    if(!running||settings.autoOpenWorkPanel===false||showWork||showArtifact||window.innerWidth<1100)return;
    const run=state.chats[running.chatId]?.executions?.[running.index];
    if(!run||terminalStatus(run.status)||dismissedRuns.current.has(run.id)||!run.events.some(event=>['tool','search','command'].includes(event.type)))return;
    const timer=window.setTimeout(()=>{setWorkIndex(running.index);setShowWork(true);},Math.max(0,3500-(Date.now()-run.startedAt)));
    return ()=>window.clearTimeout(timer);
  },[running,activeChat?.executions,settings.autoOpenWorkPanel,showWork,showArtifact]);

  useEffect(() => {
    let cancelled = false;
    void readWorkspace().then(saved => {
      if (cancelled) return;
      setState(saved ?? legacyWorkspace());
      setHydrated(true);
    }).catch(error => { if (!cancelled) setLoadError(errorMessage(error)); });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setTimeout(() => {
      if (exitRequest.current === undefined) {
        void writeWorkspace(state).catch(error => setStorageError(`Не удалось сохранить данные: ${errorMessage(error)}`));
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [state, hydrated]);

  useLayoutEffect(() => {
    const snapshot = exitSnapshot.current;
    if (snapshot && snapshot.id === exitSnapshotId) {
      exitSnapshot.current = undefined;
      snapshot.resolve(hydrated ? state : null);
    }
  }, [state, exitSnapshotId, hydrated]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const beginExit = async (id:number) => {
      if (disposed || exitRequest.current === id) return;
      exitRequest.current = id;
      setExiting(true);
      for (const cancel of pendingConsent.current) cancel();
      chatController.cancel();
      let error: string | null = null;
      try {
        const deadline = Date.now() + 10_000;
        while (chatController.isBusy()) {
          if (Date.now() >= deadline) throw new Error('Задача ещё завершается. Повторите выход.');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        await invoke('runtime_drain', {id});
        if (exitRequest.current !== id) return;
        // A state commit at the ordinary priority observes the task's final React updates.
        const snapshot = await new Promise<typeof state | null>(resolve => {
          exitSnapshot.current = {id, resolve};
          setExitSnapshotId(id);
        });
        if (exitRequest.current !== id) return;
        if (snapshot) await flushWorkspace(snapshot);
      } catch (failure) {
        error = errorMessage(failure);
      }
      await invoke('runtime_exit_finished', {id, error});
    };
    const start = (id:number) => { void beginExit(id).catch(error => setStorageError(errorMessage(error))); };
    const listeners = [
      listen<number>('runtime-exit-requested', ({payload}) => start(payload)),
      listen<string>('runtime-exit-failed', ({payload}) => {
        exitRequest.current = undefined;
        setExiting(false);
        setStorageError(`Выход отложен. ${payload}`);
      }),
    ];
    void Promise.all(listeners).then(() => invoke<number|null>('runtime_exit_pending'))
      .then(id => { if (id !== null) start(id); })
      .catch(error => setStorageError(errorMessage(error)));
    return () => {
      disposed = true;
      for (const listener of listeners) void listener.then(unlisten => unlisten()).catch(() => {});
    };
  }, [chatController]);

  useEffect(() => {
    let active = true;
    credentialLoad.current ??= restoreCredentials(settingsRef.current);
    void credentialLoad.current.then(restored => {
      if (!active) return;
      setSettings(restored.merge);
      setCredentialBaseline(restored);
    }).catch(error => {
      if (active) setStorageError(`Не удалось прочитать системное хранилище ключей. ${errorMessage(error)}`);
    }).finally(() => { if (active) setReadingKeys(false); });
    return () => { active = false; };
  }, [credentialAttempt]);

  useEffect(()=>{
    if(credentialBaseline)void saveSettings(SETTINGS_KEY,settings,credentialBaseline).catch(error=>setStorageError(`Не удалось сохранить настройки подключения. ${errorMessage(error)}`));
  },[settings,credentialBaseline]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      applyAppearance(settings,media.matches);
    };
    applyTheme();
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [settings]);


  useEffect(() => {
    if (autoScroll.current && viewportRef.current) viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
  }, [activeChat?.messages, activeChat?.executions, activeChat?.reasonings, activeChat?.steps,commandApproval]);
  useEffect(() => { const el=viewportRef.current;const saved=state.activeChatId?scrollPositions.current.get(state.activeChatId):undefined;autoScroll.current=saved===undefined;if(el)el.scrollTop=saved??el.scrollHeight;setWorkIndex(null);setEditing(null); setError(null); setPreferredArtifact(null); setConversationMode(activeChat?.mode||'chat'); }, [state.activeChatId,state.activeProjectId]);
  useEffect(() => () => chatController.cancel(), []);
  useEffect(()=>{if(settings.terminalEnabled===false&&chatController.isTerminalActive())chatController.cancel();},[settings.terminalEnabled]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (hydrated && !showSettings && !showSkills && !showData && !showCoding && !projectEditor && !renaming && !pendingDelete) {
          setSidebarOpen(false);
          setShowHistory('chats');
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [hydrated, showSettings, showSkills, showData, showCoding, projectEditor, renaming, pendingDelete]);

  function updateChat(id: string, change: (chat: ChatSession) => ChatSession) {
    setState(previous => {
      const chat = previous.chats[id];
      return chat ? { ...previous, chats: { ...previous.chats, [id]: change(chat) } } : previous;
    });
  }
  function approvalFor(index:number){
    if(!commandApproval||commandApproval.chatId!==activeChat?.id||commandApproval.index!==index)return undefined;
    const ticket=commandApproval.ticket;
    return <div className="chat-command-approval" role="region" aria-label="Подтверждение действия"><strong>{ticket.operation==='create_file'?'Создать новый файл?':ticket.scope==='host'?'Выполнить на компьютере?':'Выполнить в песочнице?'}</strong><p>{ticket.root}</p><pre>{ticket.command}</pre><button className="btn-primary" onClick={()=>approvalDecision.current?.(true)}>Разрешить один раз</button><button className="secondary-btn" onClick={()=>approvalDecision.current?.(false)}>Отклонить</button></div>;
  }
  function continueExecution(index:number){
    if(running||!activeChat)return;
    const run=activeChat.executions?.[index];
    if(!run||!canContinueExecution(run))return;
    const task=run.task?.request||messageText(activeChat.messages[index-1]?.content||'');
    void handleSend(`Продолжи незавершённую задачу: ${task}\nПроверь результаты выполненных шагов. Не повторяй успешные изменяющие операции.`,[],'auto',undefined,false,false,index);
  }

  function createNewChat() {
    setShowProjects(false);
    const chat = newChat(state.activeProjectId);
    setState(previous => ({ ...previous, chats: { ...previous.chats, [chat.id]: chat }, activeChatId: chat.id }));
    setEditing(null);
  }

  function selectConversationMode(mode:'chat'|'goal'|'plan') {
    setConversationMode(mode);
    if(activeChat)updateChat(activeChat.id,chat=>({...chat,mode,...(mode==='chat'?{goal:undefined}:{})}));
  }
  const mediaTarget:MediaTarget={chatId:state.activeChatId,projectId:state.activeProjectId};
  function saveMediaResult(result:MediaResult, target?:MediaTarget){
    const current=stateRef.current;
    if (!target || (target.chatId && current.chats[target.chatId]?.projectId!==target.projectId)
        || (target.projectId && !current.projects[target.projectId])) {
      setUnplacedMedia(queue=>[...queue,result]);
      return false;
    }
    const empty=target.chatId ? null : newChat(target.projectId);
    setState(previous=>{
      const chat=target.chatId ? previous.chats[target.chatId] : empty;
      if (!chat || chat.projectId!==target.projectId || (target.projectId && !previous.projects[target.projectId])) return previous;
      const index=chat.messages.length+1;
      const image=result.kind==='image';
      const content=image ? imageMarkdown(result.urls) : result.urls.map((url,i)=>`[Открыть видео ${i+1}](<${url}>)`).join('\n\n');
      const select=empty && !previous.activeChatId && previous.activeProjectId===target.projectId;
      return {...previous,activeChatId:select?chat.id:previous.activeChatId,chats:{...previous.chats,[chat.id]:{
        ...chat,title:chat.messages.length?chat.title:result.prompt.slice(0,48),
        messages:[...chat.messages,{role:'user',content:result.prompt},{role:'assistant',content}],
        ...(image?{media:{...chat.media,[index]:result.urls}}:{}),
        steps:{...chat.steps,[index]:[{kind:'action',text:image?'Генерация изображения':'Генерация видео'},{kind:'observation',text:'Медиа API вернул результат'}]},
        generationModels:{...chat.generationModels,[index]:{provider:result.provider,model:result.model}},updatedAt:Date.now(),
      }}};
    });
    return true;
  }

  async function selectDirectory() {
    try {
      const path = await chooseDirectory();
      if (path && activeProject) setState(previous => ({ ...previous, projects: { ...previous.projects, [activeProject.id]: { ...previous.projects[activeProject.id], directory: path } } }));
      else if (path) setDirectory(path);
    }
    catch (error) { setError(errorMessage(error)); }
  }

  async function chooseCodingFolder() {
    const path = await chooseDirectory(); if (!path) return;
    setState(previous => {
      const project = previous.activeProjectId ? previous.projects[previous.activeProjectId] : undefined;
      if (project) return { ...previous, projects: { ...previous.projects, [project.id]: { ...project, directory: path, coding: project.directory === path ? project.coding : undefined, updatedAt: Date.now() } } };
      const created = { ...newProject(), name: path.split(/[\\/]/).filter(Boolean).pop() || 'Код', directory: path };
      return { ...previous, projects: { ...previous.projects, [created.id]: created }, activeProjectId: created.id, activeChatId: null };
    });
  }

  function saveCodingSession(coding:CodingSession){
    if(!activeProject||activeProject.directory!==coding.root)return;
    const fresh=coding.events.filter(event=>!codeSeen.current.has(event.id));coding.events.forEach(event=>codeSeen.current.add(event.id));
    const meaningful=fresh.filter(event=>event.kind==='apply'||event.kind==='restore'||event.kind==='terminal'||(event.kind==='error'&&!!codeThread.current));
    const started=meaningful.some(event=>event.text.startsWith('Запуск (')||event.kind==='apply'||event.kind==='restore');
    const created=!codeThread.current&&started?{...newChat(activeProject.id),title:(coding.goal||'dabsteb code').slice(0,60),messages:[{role:'user' as const,content:coding.goal||'Сессия dabsteb code'},{role:'assistant' as const,content:'Сессия dabsteb code'}]}:null;
    if(created)codeThread.current=created.id;
    setState(previous=>{
      const project=previous.projects[activeProject.id];if(!project)return previous;
      const chats={...previous.chats};if(created)chats[created.id]=created;const id=codeThread.current;
      if(id&&chats[id]&&meaningful.length){
        const chat=chats[id],latest=meaningful.at(-1)!,now=Date.now();
        const steps:ActivityStep[]=[...(chat.steps[1]||[]),...meaningful.map(event=>({kind:event.kind==='error'||(event.kind==='terminal'&&!event.text.startsWith('Запуск ('))?'observation' as const:'action' as const,text:String(redactDiagnostic(event.text,settingsSecrets(settings)))}))];
        const run=legacyExecution(steps,chat.id,1,now)!;
        const executing=latest.kind==='terminal'&&latest.text.startsWith('Запуск (');
        run.status=executing?'running':latest.kind==='error'?'error':latest.kind==='terminal'&&coding.lastRun?(coding.lastRun.status==='cancelled'?'stopped':coding.lastRun.status==='timeout'?'limited':coding.lastRun.code===0?'completed':'error'):'completed';
        run.events=run.events.map((event,index)=>({...event,status:index===run.events.length-1?run.status:event.status==='partial'?'completed':event.status}));
        if(executing)delete run.finishedAt;
        const content=executing?'DabsteB Code выполняет команду.':run.status==='completed'?'Действие DabsteB Code завершено.':run.status==='stopped'?'Команда DabsteB Code остановлена.':run.status==='limited'?'Команда DabsteB Code достигла лимита времени.':'Действие DabsteB Code завершилось с ошибкой.';
        chats[id]={...chat,steps:{...chat.steps,[1]:steps},executions:{...chat.executions,[1]:redactDiagnostic(run,settingsSecrets(settings)) as typeof run},toolContexts:{...chat.toolContexts,[1]:steps.map(step=>step.text).join('\n').slice(-60000)},messages:[chat.messages[0],{role:'assistant',content:content+' Подробности — в панели «Работаю».'}],updatedAt:now};
      }
      return {...previous,projects:{...previous.projects,[project.id]:{...project,coding,updatedAt:Date.now()}},chats,activeChatId:created?created.id:previous.activeChatId};
    });
  }
  useEffect(()=>{if(showCoding){codeThread.current=null;codeSeen.current=new Set(activeProject?.coding?.events.map(event=>event.id)||[]);}},[showCoding,activeProject?.id,effectiveDirectory]);
  function handleSend(text: string, attachments: Attachment[], search: boolean | SearchMode, editIndex?: number, regenerate = false,refreshResearch=false,resumeIndex?:number,externalConsent=false) {
    if(exitRequest.current!==undefined)return false;
    if(regenerate&&hasDraft.current){
      setError('Сначала отправьте или уберите черновик. Повтор ответа откроет новую ветку.');
      return false;
    }
    autoScroll.current = true;
    const admission=chatController.run({ text, attachments, search, editIndex, regenerate, refreshResearch, resumeIndex, externalConsent, mode: conversationMode, researchMode, chatId: state.activeChatId ?? undefined, source: 'ui' });
    return admission.status==='ACCEPTED' ? admission.submitted : false;
  }

  function regenerate(index: number) {
    if (!activeChat) return;
    let userIndex = index - 1;
    while (userIndex >= 0 && activeChat.messages[userIndex].role !== 'user') userIndex--;
    if (userIndex < 0) return;
    void handleSend(messageText(activeChat.messages[userIndex].content), activeChat.attachments[userIndex] || [], activeChat.searchModes[userIndex] || false, userIndex, true);
  }

  function openChat(id: string) {
    setShowProjects(false);
    const chat = state.chats[id]; if (!chat) return;
    setError(chat.modelSelectionIssue||null);
    autoScroll.current = true;
    setState(previous => ({ ...previous, activeChatId: id, activeProjectId: chat.projectId,...(chat.modelSelection?{providerId:chat.modelSelection.providerId,model:chat.modelSelection.modelId}:{}) }));
    setPreferredArtifact(null); setShowHistory(null);
  }
  function branchFrom(index: number) {
    if (!activeChat || running) return;
    const branch = forkChat(activeChat, index);
    setState(previous => ({ ...previous, chats: { ...previous.chats, [branch.id]: branch }, activeChatId: branch.id }));
    setPreferredArtifact(null);
  }
  function openArtifact(index: number) {
    const artifact = artifacts.find(item => item.messageIndex === index&&item.binary!==undefined)||artifacts.find(item => item.messageIndex === index);
    setPreferredArtifact(artifact?.id || null); setShowArtifact(true);setShowWork(false);
  }
  function archiveChat(id: string) {
    updateChat(id, chat => ({ ...chat, archived: !chat.archived })); setChatMenu(null);
  }

  function renderHistory(chats: ChatSession[], label: string) {
    return chats.length > 0 && <section className="sidebar-section"><div className="section-title">{label}</div>
      {chats.map(chat => <div className={`sidebar-item ${chat.id === state.activeChatId ? 'active' : ''}`} key={chat.id}>
        <button className="chat-select" onClick={() => openChat(chat.id)}>
          {chat.pinned ? <Pin size={14}/> : <MessageSquare size={14}/>}<span className="item-title">{chat.title}</span>
        </button>
        <button className="chat-menu-btn" aria-label={`Действия: ${chat.title}`} onClick={() => setChatMenu(chat.id)}><MoreHorizontal size={16}/></button>
      </div>)}
    </section>;
  }

  if (!hydrated) return <><WindowTitleBar native={isTauri()}/><div className="startup-screen" inert={exiting}>
    <Daba/>
    {loadError === null ? <p>Открываю DabsteB…</p> : <>
      <h2>История не загружена</h2>
      <p role="alert">{loadError}</p>
      <p>Автосохранение отключено. При выходе история останется без изменений.</p>
      <button className="btn-primary" onClick={() => {
        setLoadError(null);
        setConfirmReset(false);
        setLoadAttempt(previous => previous + 1);
      }}>Повторить загрузку</button>
      {confirmReset ? <>
        <p>Новая история заменит текущие чаты и проекты. Сохраните копию исходных данных перед продолжением.</p>
        <button className="danger-text" onClick={() => {
          setState({ ...EMPTY_STATE, chats: {}, projects: {} });
          setHydrated(true);
        }}>Заменить историю пустой</button>
        <button className="secondary-btn" onClick={() => setConfirmReset(false)}>Отмена</button>
      </> : <button className="text-btn" onClick={() => setConfirmReset(true)}>Создать новую историю</button>}
      {storageError && <p role="alert">{storageError}</p>}
    </>}
  </div></>;
  return <MotionConfig reducedMotion={settings.reduceMotion?'always':'user'}><div inert={exiting} className={`app-layout ${isTauri()?'desktop-window':''} ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${sidebarOpen ? 'sidebar-open' : ''}`}>
    <WindowTitleBar native={isTauri()}/>
    {sidebarOpen && <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setSidebarOpen(false)}/>}
    <aside className="sidebar" id="app-sidebar" ref={sidebarDialog}
      role={sidebarOpen ? 'dialog' : undefined} aria-modal={sidebarOpen || undefined} aria-label="Навигация"
      onClick={event => {
        if (sidebarOpen && event.target instanceof Element && event.target.closest('button')) setSidebarOpen(false);
      }}>
      <nav className="sidebar-rail" hidden={!sidebarCollapsed} aria-label="Компактная навигация">
        <button className="icon-btn" title="Открыть меню" aria-label="Открыть меню" onClick={()=>setSidebarCollapsed(false)}><BrandMark/></button>
        <button className="icon-btn" title="Новый чат" aria-label="Новый чат" onClick={createNewChat}><Plus size={20}/></button>
        <button className="icon-btn" title="Главная" aria-label="Главная" onClick={()=>{setShowProjects(false);setState(previous=>({...previous,activeChatId:null,activeProjectId:null}));}}><Home size={19}/></button>
        <button className="icon-btn" title="Поиск чатов" aria-label="Поиск чатов" onClick={()=>setShowHistory('chats')}><Search size={19}/></button>
        <button className="icon-btn" title="Проекты" aria-label="Проекты" onClick={()=>setShowProjects(true)}><Folder size={19}/></button>
        <button className="icon-btn" title="Инструменты" aria-label="Инструменты" onClick={()=>setShowSkills(true)}><Sparkles size={19}/></button>
        <button className="icon-btn rail-settings" title="Настройки" aria-label="Настройки" onClick={()=>setShowSettings(true)}><Settings size={19}/></button>
      </nav>
      <div className="sidebar-header"><div className="brand"><BrandMark/><span className="brand-wordmark">DabsteB</span></div>
        <button className="icon-btn sidebar-collapse" title="Свернуть меню" onClick={() => setSidebarCollapsed(true)}><Menu size={18}/></button>
        {sidebarOpen && <button className="icon-btn sidebar-close" aria-label="Закрыть меню" data-dialog-focus onClick={() => setSidebarOpen(false)}><X size={20}/></button>}
      </div>
      <button className="new-chat-btn" onClick={createNewChat}><Plus size={18}/> Новый чат</button>
      <button className="new-chat-btn" onClick={()=>{setShowProjects(false);setState(previous=>({...previous,activeChatId:null,activeProjectId:null}));}}><Home size={18}/>Главная</button>
      <button className="new-chat-btn" onClick={()=>setShowProjects(true)}><Folder size={18}/>Проекты</button>
      <button className="new-chat-btn" onClick={() => setShowHistory('chats')}><Search size={18}/>Поиск чатов<kbd className="shortcut-label">Ctrl K</kbd></button>
      <button className="new-chat-btn" onClick={() => setShowSkills(true)}><Sparkles size={18}/> Инструменты</button>
      <button className="new-chat-btn" onClick={() => { if (!activeProject && directory) { const project = { ...newProject(), name: directory.split(/[\\/]/).filter(Boolean).pop() || 'Код', directory }; setState(previous => ({ ...previous, projects: { ...previous.projects, [project.id]: project }, activeProjectId: project.id, activeChatId: null })); } setShowCoding(true); }}><Code2 size={18}/>DabsteB Code</button>
      <button className={`new-chat-btn ${effectiveDirectory ? 'selected-folder' : ''}`} title={effectiveDirectory || 'Выбрать рабочую папку'} onClick={() => void selectDirectory()}><Folder size={18}/><span className="item-title">{effectiveDirectory ? effectiveDirectory.split(/[\\/]/).pop() || effectiveDirectory : 'Выбрать папку'}</span></button>
      <div className="sidebar-scroll">
        <section className="sidebar-section projects-section"><div className="section-title">Проекты<button className="icon-btn" title="Новый проект" aria-label="Новый проект" onClick={() => setProjectEditor(newProject())}><FolderPlus size={15}/></button></div>
          <button className={`project-select ${!activeProject ? 'active' : ''}`} onClick={() => setState(previous => ({ ...previous, activeProjectId: null, activeChatId: null }))}><MessageSquare size={15}/><span>Без проекта</span></button>
          {Object.values(state.projects).sort((a, b) => b.updatedAt - a.updatedAt).map(project => <div className={`sidebar-item ${project.id === state.activeProjectId ? 'active' : ''}`} key={project.id}><button className="chat-select" onClick={() => setState(previous => ({ ...previous, activeProjectId: project.id, activeChatId: null }))}><Folder size={15}/><span className="item-title">{project.name}</span></button><button className="chat-menu-btn" aria-label={`Настроить проект ${project.name}`} onClick={() => setProjectEditor(project)}><MoreHorizontal size={15}/></button></div>)}
        </section>
        {renderHistory(recent.filter(c => c.pinned), 'Закреплённые')}{renderHistory(recent.filter(c => !c.pinned), 'Недавние')}
      </div>
      <div className="sidebar-footer"><div className="daba-status"><Daba/><div><strong>Даба</strong><small>{running?'Работаю над задачей':'Рядом, когда нужно'}</small></div></div><div className="sidebar-utilities"><button className="new-chat-btn" onClick={()=>setShowHistory('archive')}><Archive size={16}/>Архив</button><button className="new-chat-btn" onClick={()=>setShowData(true)}><Database size={16}/>Резервные копии</button><button className="new-chat-btn" onClick={()=>setShowMemory(true)}>◈ Память</button></div><button className="new-chat-btn" onClick={() => setShowSettings(true)}><Settings size={18}/> Настройки</button>
      </div>
    </aside>
    <main className="main-area">
      <header className="top-header"><div className="header-left">
        <button className="icon-btn mobile-sidebar-toggle" aria-label="Открыть меню" aria-haspopup="dialog"
          aria-expanded={sidebarOpen} aria-controls="app-sidebar" onClick={() => setSidebarOpen(true)}><Menu size={20}/></button>
        <span className="header-title">{showProjects?'Проекты':activeChat?.title || 'DabsteB'}</span></div>
        <div className="header-actions"><button className={`workspace-toggle ${showWork?'active':''}`} aria-label="Открыть панель Работаю" onClick={()=>{if(showWork&&running){const run=state.chats[running.chatId]?.executions?.[running.index];if(run)dismissedRuns.current.add(run.id);}setShowWork(!showWork);setShowArtifact(false);}}>Работаю</button><button className={`icon-btn ${showArtifact ? 'active' : ''}`} title="Открыть артефакт" onClick={() => {setShowArtifact(!showArtifact);setShowWork(false);}}><Code2 size={18}/></button></div>
      </header>
      <div className="chat-context-bar"><span>{activeProject ? <><Folder size={13}/>{activeProject.name} · {activeProject.documents.length} документов</> : 'Личный чат'}</span>
        {activeChat && <button className="icon-btn" title="Экспортировать чат в Markdown" aria-label="Экспортировать чат" onClick={() => { void saveTextFile(exportChat(activeChat), 'chat.md').catch(error => setError(errorMessage(error))); }}><Download size={15}/></button>}
      </div>
      {unplacedMedia.length>0&&<div className="chat-banner" role="status">
        Исходный чат генерации недоступен. Выберите чат для готового результата.
        <button className="secondary-btn" onClick={()=>{if(saveMediaResult(unplacedMedia[0],mediaTarget))setUnplacedMedia(queue=>queue.slice(1));}}>Добавить в текущий чат</button>
        <button className="text-btn" onClick={()=>setUnplacedMedia(queue=>queue.slice(1))}>Пропустить</button>
      </div>}
      {activeChat?.archived && <div className="chat-banner">Чат в архиве<button className="secondary-btn" onClick={() => archiveChat(activeChat.id)}>Восстановить</button></div>}
      {activeChat?.parent && state.chats[activeChat.parent.chatId] && <div className="chat-banner"><GitBranch size={14}/>Ветка диалога<button className="text-btn" onClick={() => openChat(activeChat.parent!.chatId)}>{state.chats[activeChat.parent.chatId].title}</button></div>}
      <div className="chat-viewport" ref={viewportRef} onScroll={event => { const el = event.currentTarget;if(state.activeChatId)scrollPositions.current.set(state.activeChatId,el.scrollTop); autoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100; }}>
        {showProjects?<section className="projects-overview"><header><div><h1>Проекты</h1><p>Связанные идеи, диалоги и материалы.</p></div><button className="btn-primary" onClick={()=>setProjectEditor(newProject())}><Plus size={16}/>Создать проект</button></header><div className="project-cards">{Object.values(state.projects).sort((a,b)=>b.updatedAt-a.updatedAt).map(project=><article key={project.id}><button className="project-card" onClick={()=>{setShowProjects(false);setState(previous=>({...previous,activeProjectId:project.id,activeChatId:null}));}}><Folder size={25}/><strong>{project.name}</strong><span>{Object.values(state.chats).filter(chat=>chat.projectId===project.id).length} чатов · {project.documents.length} документов</span></button><button className="icon-btn" aria-label={`Настроить проект ${project.name}`} onClick={()=>setProjectEditor(project)}><MoreHorizontal size={16}/></button></article>)}</div>{!Object.keys(state.projects).length&&<p className="projects-empty">Создайте проект, чтобы объединить инструкции, документы и диалоги по одной теме.</p>}</section>:!activeChat?.messages.length ? <div className="empty-state"><Daba className="welcome-daba"/><h1>{activeProject ? activeProject.name : 'Привет! Я Даба'}</h1><p>{activeProject ? 'Новый диалог с инструкциями и материалами проекта.' : 'Помогу разобраться, найти информацию и воплотить идеи.'}</p>
          <div className="welcome-hints"><button onClick={()=>setEditing({text:'Помоги разобраться в сложной теме',attachments:[],search:'auto'})}><Lightbulb size={19}/>Обсудить идею</button><button onClick={()=>setEditing({text:'Создай интерактивный калькулятор бюджета: бюджет 65000 ₽, жильё 24000 ₽, продукты 12000 ₽, транспорт 5000 ₽, подписки 4000 ₽.',attachments:[],search:'off'})}><Sparkles size={19}/>Рассчитать бюджет</button><button onClick={()=>void selectDirectory()}><Folder size={19}/>Работать с файлами</button></div></div>
          : activeChat.messages.map((message, index) => message.role !== 'system' && message.role !== 'tool' && <MessageBubble key={`${activeChat.id}-${index}`}
            providedData={()=>[...activeChat.messages.slice(0,index).filter(m=>m.role==='user').map(m=>messageText(m.content)),...Object.entries(activeChat.attachments).filter(([i])=>Number(i)<=index).flatMap(([,files])=>files.map(f=>f.text||''))]}
            answerProgress={activeChat.executions?.[index]?.progress}
            assets={[...generatedAssets(activeChat.media?.[index]),...responseAssets(Object.entries(activeChat.attachments).filter(([i])=>Number(i)<=index).flatMap(([,files])=>files),activeChat.research?.[index],activeChat.executions?.[index])]}
            messageIndex={index} dynamicEnabled={settings.dynamicUIEnabled!==false} dynamicValues={activeChat.dynamicValues} onDynamicChange={(id,values)=>updateChat(activeChat.id,current=>({...current,dynamicValues:{...current.dynamicValues,[id]:values}}))}
            workStatus={activeChat.executions?.[index]&&(activeChat.executions[index].events.some(event=>['tool','search','command'].includes(event.type))||['error','limited','stopped','awaiting_approval','partial'].includes(activeChat.executions[index].status)||!terminalStatus(activeChat.executions[index].status)&&activeChat.executions[index].task?.intent?.needsTools)?<InlineWork run={activeChat.executions[index]} autoExpand={false} secrets={settingsSecrets(settings)} approval={approvalFor(index)} liveOutput={terminalOutput?.chatId===activeChat.id&&terminalOutput.index===index?terminalOutput.text:undefined} onStop={running?.chatId===activeChat.id&&running.index===index?()=>chatController.cancel():undefined} onContinue={!running?()=>continueExecution(index):undefined} onInspect={()=>{setWorkIndex(index);setShowWork(true);setShowArtifact(false);}}/>:undefined}
            onNavigateChat={id=>{if(state.chats[id])openChat(id);}} role={message.role} content={messageText(message.content)} reasoning={activeChat.reasonings[index]} steps={activeChat.steps[index]}
            sources={activeChat.sources[index]} attachments={activeChat.attachments[index]}
            research={activeChat.research?.[index]} onRepeatSearch={!running&&activeChat.research?.[index]?()=>{const userIndex=index-1;void handleSend(messageText(activeChat.messages[userIndex].content),activeChat.attachments[userIndex]||[],'on',userIndex,true,true);}:undefined}
            isThinking={running?.chatId === activeChat.id && running.index === index && isThinking}
            isViewingImage={running?.chatId === activeChat.id && running.index === index && isViewingImage}
            onRegenerate={!running && message.role === 'assistant' ? () => regenerate(index) : undefined}
            onFork={!running && message.role === 'assistant' ? () => branchFrom(index) : undefined}
            onArtifact={message.role === 'assistant' && (messageText(message.content)||activeChat.pythonFiles?.[index]?.length) ? () => openArtifact(index) : undefined}
            modelLabel={[activeChat.generationModels[index]?.model, activeChat.generationModels[index]?.reasoning].filter(Boolean).join(' · ')}
            onEdit={!running && message.role === 'user' ? () => setEditing({ index, text: messageText(message.content), attachments: activeChat.attachments[index] || [], search: activeChat.searchModes[index] || false }) : undefined}/>) }
      </div>
      {!!credentialBaseline?.failed.size && <div className="app-notice" role="alert">
        Не удалось прочитать часть ключей ({credentialBaseline.failed.size}). Изменения этих ключей не сохранятся до успешного чтения.
        <button className="secondary-btn" disabled={readingKeys} onClick={() => {
          setReadingKeys(true);
          credentialLoad.current = restoreCredentials(settings, credentialBaseline);
          setCredentialAttempt(n => n + 1);
        }}>Повторить чтение ключей</button>
      </div>}
      {(error || storageError) && <div className="app-notice" role="alert">{error || storageError}<button className="icon-btn" aria-label="Закрыть уведомление" onClick={() => { setError(null); setStorageError(null); }}><X size={16}/></button></div>}
      {conversationMode!=='chat'&&<div className="mode-banner">{conversationMode==='plan'?'Планирование':'Цель'}<button onClick={()=>selectConversationMode('chat')}>Вернуться к чату ×</button></div>}
      <div hidden={showProjects}><ChatComposer fileDestination={!localProvider(selectedProvider.endpoint)?selectedProvider.name:undefined} externalFiles={Object.values(activeChat?.attachments||{}).reduce((sum,files)=>sum+files.length,0)+(activeProject?.documents.length||0)} researchMode={researchMode} onResearchMode={mode=>{setResearchMode(mode);if(activeChat)updateChat(activeChat.id,current=>({...current,researchMode:mode}));}} accessControl={settings.terminalEnabled!==false?<ChatTerminalAccess disabled={!!running}/>:undefined} key={JSON.stringify([state.activeProjectId,state.activeChatId])}
        consentScope={consentScope} hasDraft={hasDraft} draft={editing} controls={<>{reasoningControl}{modelControl}<ContextMonitor run={activeContext} provider={selectedProvider.name} model={state.model}/></>} tools={settings.customTools} onMemory={()=>setShowMemory(true)} onMode={mode=>{if(mode==='image'||mode==='video')setMediaKind(mode);else if(mode==='deep'){const choices=reasoningState.cap?.choices;const pick=['max','xhigh','high','medium','low','on'].map(id=>choices?.find(c=>c.id===id)).find(Boolean);if(pick)setSettings(previous=>({...previous,reasoningPreferences:{...previous.reasoningPreferences,[reasoningKey(state.providerId,state.model)]:{choice:pick.id,budget:24000}}}));else setError('У этой модели нет подтверждённого режима глубокого мышления. Выберите поддерживаемую модель.');}else selectConversationMode(mode==='plan'?'plan':mode==='goal'?'goal':'chat');}} onCancelEdit={() => setEditing(null)}
        onSend={(text, attachments, search,externalConsent) => {
          if (chatController.isBusy()) return false;
          const provider = getProvider(state.providerId);
          const quick=analyzeIntent(text,[],undefined,{attachments:attachments.length>0});const localOnly=DIRECT_SEARCH.test(text.trim())||quick.goal==='clock'||quick.goal==='calculation'&&settings.enabledTools.calculate&&routeRequest(text,false).kind==='tool';
          if(!localOnly){try { reasoningBody(provider.endpoint, state.model, reasoningState.config); } catch (error) { setError(errorMessage(error)); return false; }
          if (provider.requiresKey && !settings.apiKeys[provider.id]) { setError(`Добавьте API-ключ ${provider.name} в настройках.`); setShowSettings(true); return false; }}
          return handleSend(text, attachments, search, editing?.index,false,false,undefined,externalConsent);
        }}
        isStreaming={!!running} onStop={() => chatController.cancel()}/></div>
    </main>
    {showWork&&<WorkPanel runs={activeChat?.executions||{}} selected={workIndex} onSelect={setWorkIndex} liveOutput={terminalOutput?.chatId===activeChat?.id&&(workIndex===null||workIndex===terminalOutput?.index)?terminalOutput?.text:undefined} onClose={()=>{const currentRun=running&&state.chats[running.chatId]?.executions?.[running.index];if(currentRun)dismissedRuns.current.add(currentRun.id);setShowWork(false);}} secrets={settingsSecrets(settings)}
      onStop={running?.chatId===activeChat?.id?()=>chatController.cancel():undefined}
      onContinue={!running&&activeChat?()=>continueExecution(workIndex??Math.max(...Object.keys(activeChat.executions||{}).map(Number))):undefined}/>}
    <AnimatePresence>{showArtifact && <ArtifactPanel key={activeChat?.id || 'empty'} artifacts={artifacts} versions={activeChat?.artifactVersions} uiValues={activeChat?.dynamicValues} onUIChange={(id,values)=>{if(activeChat)updateChat(activeChat.id,chat=>({...chat,dynamicValues:{...chat.dynamicValues,[id]:values}}));}} fallback={lastAssistant ? messageText(lastAssistant.content) : ''} preferredId={preferredArtifact}
      onEdit={(id, content) => { if (activeChat) updateChat(activeChat.id, chat => { const artifactEdits = { ...chat.artifactEdits };const previous=chatArtifacts(chat).find(item=>item.id===id)?.content;const versions=[...(chat.artifactVersions?.[id]||[])];if(previous!==undefined&&previous!==content&&versions.at(-1)?.content!==previous)versions.push({content:previous,timestamp:Date.now()}); if (content === null) delete artifactEdits[id]; else artifactEdits[id] = content; return { ...chat, artifactEdits,artifactVersions:{...chat.artifactVersions,[id]:versions.slice(-20)} }; }); }} onClose={() => setShowArtifact(false)}/>}</AnimatePresence>
    {externalApproval&&<ExternalMaterialApproval {...externalApproval}/>}
    {showSettings && <SettingsModal providerId={state.providerId} model={state.model} settings={settings} onUpdate={partial => setSettings(previous => ({ ...previous, ...partial }))} onClose={() => setShowSettings(false)}/>}
    {showSkills && <SkillsPanel settings={settings} onUpdate={partial => setSettings(previous => ({ ...previous, ...partial }))} onClose={() => setShowSkills(false)}/>}
    {showHistory && <HistoryModal key={showHistory} state={state} initialArchive={showHistory === 'archive'} onSelect={openChat} onRestore={id => updateChat(id, chat => ({ ...chat, archived: false }))} onClose={() => setShowHistory(null)}/>}
    {showMemory&&<MemoryPanel items={state.memories||[]} onUpdate={memories=>setState(previous=>({...previous,memories}))} onClose={()=>setShowMemory(false)} onOpen={id=>{if(state.chats[id]){setShowMemory(false);openChat(id);}}}/>}
    {mediaKind&&<MediaStudio target={mediaTarget} key={mediaKind} onResult={saveMediaResult} kind={mediaKind} keys={settings.apiKeys} onClose={()=>setMediaKind(null)}/>}
    {showData && <DataModal state={state} onImport={imported => setState(imported)} onClose={() => setShowData(false)}/>}
    {showCoding && <Suspense fallback={<div className="modal-overlay">Открываю редактор…</div>}><CodingWorkbench key={`${activeProject?.id || 'none'}:${effectiveDirectory || ''}`}
      root={effectiveDirectory} name={activeProject?.name || 'DabsteB (DB AI)'} session={activeProject?.coding}
      model={{ endpoint: selectedProvider.endpoint, apiKey: settings.apiKeys[state.providerId] || '', model: state.model, providerId: state.providerId, protocol: selectedProvider.protocol, providerAdapter: selectedProvider.adapter, modelsEndpoint: selectedProvider.modelsEndpoint, reasoning: reasoningState.config }} reasoningControl={reasoningControl} modelControl={modelControl}
      needsKey={getProvider(state.providerId).requiresKey && !settings.apiKeys[state.providerId]}
      instructions={[settings.globalInstructions, activeProject?.instructions].filter(Boolean).join('\n\n')}
      onChooseFolder={chooseCodingFolder} onClose={() => setShowCoding(false)} onSettings={() => { setShowCoding(false); setShowSettings(true); }}
      onToChat={(text, attachments) => { setEditing({ text, attachments, search: false }); setShowCoding(false); }}
      onSessionChange={saveCodingSession}/></Suspense>}
    {projectEditor && <ProjectModal key={projectEditor.id} project={projectEditor} onClose={() => setProjectEditor(null)}
      onSave={project => { setState(previous => ({ ...previous, projects: { ...previous.projects, [project.id]: project }, activeProjectId: project.id, activeChatId: previous.activeChatId && previous.chats[previous.activeChatId]?.projectId === project.id ? previous.activeChatId : null })); setProjectEditor(null); }}
      onDelete={state.projects[projectEditor.id] ? () => { const id = projectEditor.id; setState(previous => { const projects = { ...previous.projects }; delete projects[id]; return { ...previous, projects, chats: Object.fromEntries(Object.entries(previous.chats).map(([key, chat]) => [key, chat.projectId === id ? { ...chat, projectId: null } : chat])), activeProjectId: previous.activeProjectId === id ? null : previous.activeProjectId }; }); setProjectEditor(null); } : undefined}/>}
    {chatMenu && state.chats[chatMenu] && <div className="context-menu-overlay" onClick={() => setChatMenu(null)}><div className="context-menu" onClick={event => event.stopPropagation()}>
      <button onClick={() => { updateChat(chatMenu, chat => ({ ...chat, pinned: !chat.pinned })); setChatMenu(null); }}><Pin size={15}/>{state.chats[chatMenu].pinned ? 'Открепить' : 'Закрепить'}</button>
      <button onClick={() => { setRenaming({ id: chatMenu, title: state.chats[chatMenu].title }); setChatMenu(null); }}>Переименовать</button>
      <button onClick={() => archiveChat(chatMenu)}><Archive size={15}/>{state.chats[chatMenu].archived ? 'Восстановить' : 'В архив'}</button>
      <label className="menu-project-label">Проект чата<select aria-label="Переместить чат в проект" value={state.chats[chatMenu].projectId || ''} onChange={event => { const id = chatMenu; const projectId = event.target.value || null; setState(previous => ({ ...previous, chats: { ...previous.chats, [id]: { ...previous.chats[id], projectId } }, activeProjectId: previous.activeChatId === id ? projectId : previous.activeProjectId })); setChatMenu(null); }}><option value="">Без проекта</option>{Object.values(state.projects).map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
      <button className="danger-text" onClick={() => { setPendingDelete(chatMenu); setChatMenu(null); }}><Trash2 size={15}/>Удалить чат</button>
    </div></div>}
    {pendingDelete && <div className="modal-overlay" onClick={() => setPendingDelete(null)}><div className="modal-content" role="dialog" aria-modal="true" aria-label="Удаление чата" onClick={event => event.stopPropagation()}><h3>Удалить чат?</h3><p>Чат и его вложения будут удалены. Чтобы сохранить их, переместите чат в архив.</p><button className="danger-text" onClick={() => { const id = pendingDelete; if (running?.chatId === id) chatController.cancel(); setState(previous => { const chats = { ...previous.chats }; delete chats[id]; return { ...previous, chats, activeChatId: previous.activeChatId === id ? null : previous.activeChatId }; }); setPendingDelete(null); }}>Удалить окончательно</button><button onClick={() => setPendingDelete(null)}>Отмена</button></div></div>}
    {renaming && <div className="modal-overlay" onClick={() => setRenaming(null)}><form className="modal-content" onClick={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); if (renaming.title.trim()) { updateChat(renaming.id, chat => ({ ...chat, title: renaming.title.trim() })); setRenaming(null); } }}>
      <h3>Название чата</h3><input autoFocus aria-label="Название чата" value={renaming.title} onChange={event => setRenaming({ ...renaming, title: event.target.value })}/><button type="submit">Сохранить</button><button type="button" onClick={() => setRenaming(null)}>Отмена</button>
    </form></div>}
  </div></MotionConfig>;
}
