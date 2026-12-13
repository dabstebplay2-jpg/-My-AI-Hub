import {it,expect,vi,beforeEach} from 'vitest';
import {prepareChatEnvironment} from './chat-terminal';
import {mkdir} from '@tauri-apps/plugin-fs';
vi.mock('./native',()=>({requireDesktop:vi.fn()}));
vi.mock('@tauri-apps/plugin-fs',()=>({mkdir:vi.fn()}));
vi.mock('@tauri-apps/api/path',()=>({appDataDir:async()=> 'C:/AppData/DabsteB',desktopDir:async()=> 'C:/Users/Fixture/OneDrive/Desktop',downloadDir:async()=> 'D:/Downloads',join:async(...parts:string[])=>parts.join('/')}));
beforeEach(()=>vi.clearAllMocks());
it('creates an isolated chat root without treating an imported chat ID as a path',async()=>{const env=await prepareChatEnvironment(null,'../../outside');expect(env.root).toMatch(/^C:\/AppData\/DabsteB\/chat-workspaces\/[a-f0-9]{64}$/);expect(mkdir).toHaveBeenCalledWith(env.root,{recursive:true});expect(env.desktop).toBe('C:/Users/Fixture/OneDrive/Desktop');expect(env.downloads).toBe('D:/Downloads');});
it('uses the selected project as command working directory without creating it',async()=>{const env=await prepareChatEnvironment('Z:/project','chat');expect(env.root).toBe('Z:/project');expect(mkdir).not.toHaveBeenCalled();});
