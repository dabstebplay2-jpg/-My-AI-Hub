// @vitest-environment jsdom
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {vi,it,expect,afterEach} from 'vitest';
const win=vi.hoisted(()=>({minimize:vi.fn(async()=>{}),toggleMaximize:vi.fn(async()=>{}),close:vi.fn(async()=>{}),isMaximized:vi.fn(async()=>true),onResized:vi.fn(),unlisten:vi.fn()}));
vi.mock('@tauri-apps/api/window',()=>({getCurrentWindow:()=>win}));
import {WindowTitleBar} from './WindowTitleBar';
afterEach(()=>{cleanup();vi.clearAllMocks();});
it('does not expose native controls in the browser',()=>{
  render(<WindowTitleBar native={false}/>);
  expect(screen.queryByRole('banner')).toBeNull();
  expect(win.onResized).not.toHaveBeenCalled();
});
it('uses real window actions and releases a late native subscription',async()=>{
  let subscribe!:(cleanup:()=>void)=>void;
  win.onResized.mockReturnValue(new Promise<()=>void>(resolve=>{subscribe=resolve;}));
  const view=render(<WindowTitleBar native/>);
  await waitFor(()=>expect(screen.getByLabelText('Восстановить размер окна')).toBeTruthy());
  fireEvent.click(screen.getByLabelText('Свернуть окно'));
  fireEvent.click(screen.getByLabelText('Восстановить размер окна'));
  fireEvent.click(screen.getByLabelText('Закрыть приложение'));
  expect(win.minimize).toHaveBeenCalledOnce();
  expect(win.toggleMaximize).toHaveBeenCalledOnce();
  expect(win.close).toHaveBeenCalledOnce();
  view.unmount();subscribe(win.unlisten);
  await waitFor(()=>expect(win.unlisten).toHaveBeenCalledOnce());
});
