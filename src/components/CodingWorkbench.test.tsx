// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CodingWorkbench from './CodingWorkbench';
import * as native from '../core/coding-native';
import { emptyCodingSession, type CodingSession } from '../core/coding';
import { streamChat } from '../core/providers/openai-compatible';
vi.mock('../core/coding-native', () => ({ codeList: vi.fn(), codeRead: vi.fn(), codeRules: vi.fn(), codeSearch: vi.fn(), codeApply: vi.fn(), codeCheckpoints: vi.fn(), codeRestore: vi.fn(), codeGit: vi.fn(), codeCancel: vi.fn(), codeRun: vi.fn(), codeAccessStatus: vi.fn(), codeSetAccess: vi.fn(), codePrepareCommand: vi.fn(), codeApproveCommand: vi.fn() }));
vi.mock('../core/providers/openai-compatible', async original => ({ ...await original<object>(), streamChat: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(native.codeList).mockResolvedValue([{ name: 'a.ts', path: 'a.ts', directory: false, size: 3 }]);
  vi.mocked(native.codeRead).mockImplementation(async (_root, path) => path === 'package.json' ? '{"scripts":{"test":"vitest"}}' : 'old');
  vi.mocked(native.codeRules).mockResolvedValue([]); vi.mocked(native.codeCheckpoints).mockResolvedValue([]);
  vi.mocked(native.codeApply).mockResolvedValue({ id: 'abc-1', root: 'C:\\fixture', label: 'test', createdAt: Date.now(), status: 'applied', edits: [] });
  vi.mocked(native.codeCancel).mockResolvedValue();
  vi.mocked(native.codeAccessStatus).mockResolvedValue('always_ask'); vi.mocked(native.codeSetAccess).mockResolvedValue(); vi.mocked(native.codeApproveCommand).mockResolvedValue();
  vi.mocked(native.codePrepareCommand).mockImplementation(async (root,command,shell,scope,timeout)=>({id:'ticket',root,command,shell,scope,timeout,needsApproval:true,approved:false}));
});
afterEach(cleanup);
function start(session?: CodingSession, root: string | null = 'C:\\fixture', needsKey = false) {
  const props = { root, name: 'Fixture', session, model: { endpoint: 'https://example.test/chat', model: 'test' }, needsKey, instructions: '', onSessionChange: vi.fn(), onChooseFolder: vi.fn().mockResolvedValue(undefined), onToChat: vi.fn(), onSettings: vi.fn(), onClose: vi.fn() };
  render(<CodingWorkbench {...props}/>); return { user: userEvent.setup(), props };
}
async function editFile(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', {name:'Файлы'})); await user.click(await screen.findByRole('button', { name: 'a.ts' }));
  const editor = await screen.findByRole('textbox', { name: 'Код a.ts' }); fireEvent.change(editor, { target: { value: 'new' } });
}
describe('coding workspace review and execution boundaries', () => {
  it('runs Python only through the sandbox approval and preserves the previous shell command', async () => {
    vi.mocked(native.codeRun).mockImplementation(async (_root,_id,_code,_timeout,output) => {
      output({stream:'stdout',text:'45'});
      return {code:0,stdout:'45',stderr:'',status:'completed',truncated:false,elapsedMs:120};
    });
    const {user,props}=start({...emptyCodingSession('C:\\fixture'),testCommand:'npm test'});
    await user.click(screen.getByRole('button',{name:'Терминал'}));
    await user.selectOptions(screen.getByLabelText('Оболочка команд'),'python');
    expect(screen.getByRole<HTMLOptionElement>('option',{name:'Компьютер · папка проекта'}).disabled).toBe(true);
    const code='print(sum(range(10)))';
    fireEvent.change(screen.getByLabelText('Код Python'),{target:{value:code}});
    await user.click(screen.getByRole('button',{name:'Запустить'}));
    expect(native.codePrepareCommand).toHaveBeenCalledWith('C:\\fixture',code,'python','sandbox',60);
    expect(native.codeRun).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button',{name:'Разрешить один раз'}));
    await waitFor(()=>expect(screen.getByLabelText('Вывод терминала').textContent).toBe('45'));
    expect(props.onSessionChange.mock.calls.at(-1)?.[0].testCommand).toBe('npm test');
    await user.selectOptions(screen.getByLabelText('Оболочка команд'),'powershell');
    expect(screen.getByLabelText('Команда терминала')).toHaveProperty('value','npm test');
  });
  it('requires a separate action to enable full access', async () => {
    const {user}=start(); await user.click(screen.getByRole('button',{name:'Терминал'}));
    await waitFor(()=>expect((screen.getByLabelText('Уровень доступа') as HTMLSelectElement).disabled).toBe(false));
    await user.selectOptions(screen.getByLabelText('Уровень доступа'),'full'); expect(native.codeSetAccess).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button',{name:'Подтвердить полный доступ на этот запуск'}));
    await waitFor(()=>expect(native.codeSetAccess).toHaveBeenCalledWith('full'));
  });
  it('rejecting a permission request does not execute its command', async () => {
    const {user}=start(); await user.click(screen.getByRole('button',{name:'Терминал'})); await user.click(await screen.findByRole('button',{name:'npm · test'}));
    await user.click(screen.getByRole('button',{name:'Запустить'})); await user.click(await screen.findByRole('button',{name:'Отклонить'}));
    expect(native.codeApproveCommand).toHaveBeenCalledWith('ticket',false); expect(native.codeRun).not.toHaveBeenCalled();
  });
  it('pauses a model command for approval and feeds its actual output into the next step', async () => {
    let turn=0; vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:turn++===0 ? '{"done":false,"message":"Inspect project","command":"Get-Location","shell":"powershell","scope":"host"}' : '{"done":true,"message":"Agent finished"}'};});
    vi.mocked(native.codeRun).mockResolvedValue({code:0,stdout:'C:\\fixture',stderr:'',status:'completed',truncated:false,elapsedMs:20});
    const {user}=start(); await user.type(screen.getByLabelText('Задача для кода'),'Inspect'); await user.click(screen.getByRole('button',{name:'Терминал'}));
    await user.click(screen.getByRole('button',{name:'Выполнить задачу моделью'}));
    await screen.findByText('Выход из песочницы: выполнить на компьютере?'); expect(native.codeRun).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button',{name:'Разрешить один раз'})); await waitFor(()=>expect(screen.getAllByText('Agent finished').length).toBeGreaterThan(0)); expect(native.codeRun).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(streamChat).mock.calls[1][0].messages)).toContain('C:\\\\fixture');
  });
  it('stages manual edits, preserves a closeable draft, and applies only on explicit click', async () => {
    const { user, props } = start(); await editFile(user);
    expect(native.codeApply).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Просмотреть правки' }));
    expect(screen.getByLabelText('Различия a.ts').textContent).toContain('new'); expect(native.codeApply).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Применить выбранные/ }));
    await waitFor(() => expect(native.codeApply).toHaveBeenCalledWith('C:\\fixture', [{ path: 'a.ts', before: 'old', after: 'new' }], 'Правки из редактора'));
    expect(props.onSessionChange.mock.calls.at(-1)![0].events.at(-1).kind).toBe('apply');
  });
  it('does not apply deselected files', async () => {
    const { user } = start(); await editFile(user); await user.click(screen.getByRole('button', { name: 'Просмотреть правки' }));
    await user.click(screen.getByRole('checkbox', { name: 'a.ts' }));
    expect((screen.getByRole('button', { name: /Применить выбранные/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(native.codeApply).not.toHaveBeenCalled();
  });
  it('keeps pending edits when a disk conflict occurs', async () => {
    vi.mocked(native.codeApply).mockRejectedValue(new Error('Конфликт: a.ts изменён на диске'));
    const { user, props } = start(); await editFile(user); await user.click(screen.getByRole('button', { name: 'Просмотреть правки' }));
    await user.click(screen.getByRole('button', { name: /Применить выбранные/ }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Конфликт'));
    expect(props.onSessionChange.mock.calls.at(-1)![0].pending).toHaveLength(1);
  });
  it('restores new file proposals on reopening and closes without losing saved proposals', async () => {
    const session = { ...emptyCodingSession('C:\\fixture'), pending: [{ path: 'new.ts', before: null, after: 'new' }] };
    const { user, props } = start(session);
    expect((await screen.findByRole('textbox', { name: 'Код new.ts' }) as HTMLTextAreaElement).value).toBe('new');
    expect(native.codeRead).not.toHaveBeenCalledWith('C:\\fixture', 'new.ts');
    await user.click(screen.getByRole('button', { name: 'Закрыть dabsteb code' })); expect(props.onClose).toHaveBeenCalled();
  });
  it('shows unsaved edits before closing and can preserve them as a proposal', async () => {
    const { user, props } = start(); await editFile(user); await user.click(screen.getByRole('button', { name: 'Закрыть dabsteb code' }));
    expect(props.onClose).not.toHaveBeenCalled(); await user.click(screen.getByRole('button', { name: 'Сохранить как предложение' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onSessionChange.mock.calls.at(-1)![0].pending[0].after).toBe('new');
  });
  it('guards the settings transition and resumes it after preserving the draft', async () => {
    const { user, props } = start(undefined, 'C:\\fixture', true);
    await editFile(user);
    await user.click(screen.getByText('Добавить API-ключ'));
    expect(props.onSettings).not.toHaveBeenCalled();
    await user.click(screen.getByText('Продолжить работу'));
    expect(screen.getByLabelText('Код a.ts')).toHaveProperty('value', 'new');
    await user.click(screen.getByText('Добавить API-ключ'));
    await user.click(screen.getByText('Сохранить как предложение'));
    expect(props.onSessionChange.mock.calls.at(-1)?.[0].pending).toEqual([{path:'a.ts', before:'old', after:'new'}]);
    expect(props.onSettings).toHaveBeenCalledTimes(1);
    expect(native.codeApply).not.toHaveBeenCalled();
  });
  it('guards both the code and terminal handoff to chat', async () => {
    const { user, props } = start({ ...emptyCodingSession('C:\\fixture'),
      lastRun: { stdout:'result', stderr:'', code:0, status:'completed', truncated:false, elapsedMs:1 } });
    await editFile(user);
    await user.click(screen.getByText('Контекст в чат'));
    expect(props.onToChat).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByText('Терминал'));
    await user.click(screen.getByText('Результат в чат'));
    expect(props.onToChat).not.toHaveBeenCalled();
    await user.click(screen.getByText('Закрыть без черновиков'));
    expect(props.onToChat).toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ text:'result' })]);
  });
  it('does not re-stage rejected text when reviewing another file', async () => {
    const {user, props} = start();
    await editFile(user);
    await user.click(screen.getByText('Просмотреть правки'));
    await user.click(screen.getByText('Отклонить'));
    await user.click(screen.getByText('Файлы'));
    expect(screen.getByLabelText('Код a.ts')).toHaveProperty('value','old');
    await user.type(screen.getByLabelText('Путь нового файла'), 'b.ts');
    await user.click(screen.getByText('Новый файл'));
    await user.click(screen.getByText('Просмотреть правки'));
    expect(props.onSessionChange.mock.calls.at(-1)?.[0].pending).toEqual([{path:'b.ts', before:null, after:''}]);
    expect(screen.getByText('Применить выбранные (1)')).toBeTruthy();
  });
  it('removes pending and selected new files when resetting the draft', async () => {
    const {user, props} = start({...emptyCodingSession('C:\\fixture'), selectedPaths:['new.ts'],
      pending: [{path:'new.ts', before:null, after:'new'}]});
    await screen.findByLabelText('Код new.ts');
    await user.click(screen.getByText('Сбросить черновик'));
    expect(props.onSessionChange.mock.calls.at(-1)?.[0]).toMatchObject({pending:[],selectedPaths:[]});
    expect(screen.queryByLabelText('Код new.ts')).toBeNull();
  });
  it('does not resurrect a reset draft when reopening the saved session', async () => {
    const {user, props} = start();
    await editFile(user);
    await user.click(screen.getByText('Просмотреть правки'));
    await user.click(screen.getByText('Файлы'));
    await user.click(screen.getByText('Сбросить черновик'));
    const session = props.onSessionChange.mock.calls.at(-1)?.[0];
    expect(session).toMatchObject({pending:[],selectedPaths:['a.ts']});
    cleanup();
    start(session);
    expect(await screen.findByLabelText('Код a.ts')).toHaveProperty('value','old');
  });
  it('retains newer unstaged editor text when rejecting an older proposal', async () => {
    const { user, props } = start();
    await editFile(user);
    await user.click(screen.getByText('Просмотреть правки'));
    await user.click(screen.getByText('Файлы'));
    fireEvent.change(screen.getByLabelText('Код a.ts'), {target:{value:'newer'}});
    await user.click(screen.getByRole('button',{name:/^Правки/}));
    await user.click(screen.getByText('Отклонить'));
    await user.click(screen.getByText('Файлы'));
    expect(screen.getByLabelText('Код a.ts')).toHaveProperty('value','newer');
    expect(props.onSessionChange.mock.calls.at(-1)?.[0].pending).toEqual([]);
  });
  it('marks truncated Git output and accepts a relative path filter', async () => {
    const empty = {text:'', truncated:false};
    vi.mocked(native.codeGit)
      .mockResolvedValueOnce({status:empty,unstaged:{text:'partial',truncated:true},staged:empty})
      .mockResolvedValueOnce({status:empty,unstaged:{text:'full',truncated:false},staged:empty});
    const {user} = start();
    await user.click(screen.getByText('Git'));
    await user.click(screen.getByText('Обновить Git'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent',expect.stringContaining('1 МиБ'));
    await user.type(screen.getByLabelText('Путь для Git'),'src/a.ts');
    await user.click(screen.getByText('Обновить Git'));
    await screen.findByText('full');
    expect(native.codeGit).toHaveBeenLastCalledWith('C:\\fixture','src/a.ts');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('runs terminal presets only after explicit launch and supports stop', async () => {
    vi.mocked(native.codeRun).mockImplementation(async (_root, _id, _text, _timeout, output) => { output({ stream: 'stdout', text: 'running' }); return new Promise(() => {}); });
    const { user } = start(); await user.click(screen.getByRole('button', { name: 'Терминал' }));
    await user.click(await screen.findByRole('button', { name: 'npm · test' })); expect(native.codeRun).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Запустить' })); expect(native.codeRun).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button',{name:'Разрешить один раз'})); expect(await screen.findByText('running')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Остановить команду' }));
    expect(native.codeCancel).toHaveBeenCalledWith(vi.mocked(native.codeRun).mock.calls[0][1]);
  });
  it('rejects model tool calls and paths outside selected files', async () => {
    vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text: '{"files":[{"path":"outside.txt","content":"bad"}]}' }; });
    const { user } = start(); await user.click(await screen.findByRole('button', {name:'Файлы'})); await user.click(await screen.findByRole('button', { name: 'a.ts' }));
    await user.type(screen.getByRole('textbox', { name: 'Задача для кода' }), 'fix');
    await user.click(screen.getByRole('button', { name: 'Предложить правки' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('незапрошенный'));
    expect(native.codeApply).not.toHaveBeenCalled(); expect(native.codeRun).not.toHaveBeenCalled();
  });
  it('opens a folder chooser when no project is attached', async () => {
    const { user, props } = start(undefined, null); await user.click(screen.getByRole('button', { name: 'Открыть папку' })); expect(props.onChooseFolder).toHaveBeenCalled();
  });
});
