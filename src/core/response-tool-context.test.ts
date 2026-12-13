import {expect,it} from 'vitest';
import {responseToolContext} from './response-tool-context';
it('excludes an obsolete UI observation only for static responses without erasing native receipts',()=>{const data='create_file: {"Verified":true}\n\ndabsteb-ui: {"result":"example 92000"}\nrun_command: {"exit":0}';expect(responseToolContext(data,false)).toBe('create_file: {"Verified":true}\n\nrun_command: {"exit":0}');expect(responseToolContext(data,true)).toBe(data);});
