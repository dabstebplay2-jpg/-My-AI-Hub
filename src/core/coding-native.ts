import { Channel, invoke } from '@tauri-apps/api/core';
import { requireDesktop } from './native';
import type { CheckpointSummary, CodeCheckpoint, CodeEntry, CodeRule, Execution, FileEdit, GitOverview, TerminalChunk } from './coding';

async function command<T>(name: string, args: Record<string, unknown>): Promise<T> { requireDesktop(); return invoke<T>(name, args); }
export const codeList = (root: string, path = '') => command<CodeEntry[]>('code_list', { root, path });
export const codeRead = (root: string, path: string) => command<string>('code_read', { root, path });
export const codeRules = (root: string, paths: string[]) => command<CodeRule[]>('code_rules', { root, paths });
export const codeSearch = (root: string, query: string) => command<{ hits: { path: string; line: number; text: string }[]; visited: number; limited: boolean }>('code_search', { root, query });
export const codeApply = (root: string, edits: FileEdit[], label: string) => command<CodeCheckpoint>('code_apply', { root, edits, label });
export const codeCheckpoints = (root: string) => command<CheckpointSummary[]>('code_checkpoints', { root });
export const codeRestore = (root: string, id: string) => command<CodeCheckpoint>('code_restore', { root, id });
export const codeGit = (root: string, path = '') => command<GitOverview>('code_git', { root, path });
export const codeCancel = (id: string) => command<void>('code_cancel', { id });
export type AccessMode = 'always_ask' | 'auto' | 'full';
export type CommandShell = 'powershell' | 'cmd' | 'python';
export type CommandScope = 'sandbox' | 'host';
export interface CommandTicket { id: string; root: string; command: string; shell: CommandShell; scope: CommandScope; timeout: number; needsApproval: boolean; approved: boolean; operation?:'command'|'create_file'|'run_python' }
export interface FileReceipt { FullName:string; Length:number; Words:number; Verified:boolean }
export const prepareNativeFile = (root:string,path:string,content:string) => command<CommandTicket>('chat_prepare_file',{root,path,content});
export const writeNativeFile = (root:string,grant:string) => command<FileReceipt>('chat_write_file',{root,grant});
export const codeAccessStatus = () => command<AccessMode>('code_access_status', {});
export async function codeSetAccess(mode: AccessMode):Promise<void> {
  await command<void>('code_set_access', { mode });
  if(typeof window!=='undefined')window.dispatchEvent(new Event('dabsteb-access-changed'));
}
export const codePrepareCommand = (root: string, text: string, shell: CommandShell, scope: CommandScope, timeout: number) => command<CommandTicket>('code_prepare_command', { root, command: text, shell, scope, timeout });
export interface PythonRequest { code: string; inputs: string[]; outputs: string[]; timeout: number; environment:'standard'|'data' }
export const codePreparePython = (root: string, request: PythonRequest) => command<CommandTicket>('code_prepare_python', { root, request });
export const codeApproveCommand = (id: string, allow: boolean) => command<void>('code_approve_command', { id, allow });
export function codeRun(root: string, id: string, text: string, timeout: number, output: (chunk: TerminalChunk) => void, grant: string): Promise<Execution> {
  const onOutput = new Channel<TerminalChunk>(); onOutput.onmessage = output;
  return command<Execution>('code_run', { root, id, command: text, timeout, onOutput, grant });
}
