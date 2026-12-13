// @vitest-environment jsdom
import {render,screen,cleanup,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {ChatTerminalAccess} from './ChatTerminalAccess';
import * as native from '../core/coding-native';
vi.mock('../core/native',()=>({isTauri:()=>true}));
vi.mock('../core/coding-native',()=>({codeAccessStatus:vi.fn(),codeSetAccess:vi.fn()}));
beforeEach(()=>{vi.resetAllMocks();vi.mocked(native.codeAccessStatus).mockResolvedValue('always_ask');vi.mocked(native.codeSetAccess).mockResolvedValue();});afterEach(cleanup);
it('requires explicit confirmation to enable full access from the chat',async()=>{render(<ChatTerminalAccess/>);const user=userEvent.setup();await user.click(screen.getByText('Доступ: спрашивать'));await waitFor(()=>expect((screen.getByLabelText('Доступ к терминалу чата') as HTMLSelectElement).disabled).toBe(false));await user.selectOptions(screen.getByLabelText('Доступ к терминалу чата'),'full');expect(native.codeSetAccess).not.toHaveBeenCalled();await user.click(screen.getByRole('button',{name:'Подтвердить полный доступ в чате'}));await waitFor(()=>expect(native.codeSetAccess).toHaveBeenCalledWith('full'));});
it('lets auto mode use the existing native policy rather than saving permissions locally',async()=>{render(<ChatTerminalAccess/>);const user=userEvent.setup();await user.click(screen.getByText('Доступ: спрашивать'));await waitFor(()=>expect((screen.getByLabelText('Доступ к терминалу чата') as HTMLSelectElement).disabled).toBe(false));await user.selectOptions(screen.getByLabelText('Доступ к терминалу чата'),'auto');await waitFor(()=>expect(native.codeSetAccess).toHaveBeenCalledWith('auto'));});
