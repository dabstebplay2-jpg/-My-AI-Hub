import {it,expect} from 'vitest';
import {requestedWebUrls,pageReadRequest} from './web-intent';
import {routeRequest} from './router';
it('preserves balanced URL parentheses and deduplicates Markdown link labels',()=>{expect(requestedWebUrls('[https://ria.ru/](https://ria.ru/)')).toEqual(['https://ria.ru/']);expect(requestedWebUrls('прочитай https://example.org/Topic_(test)')).toEqual(['https://example.org/Topic_(test)']);});
it('does not reinterpret a file, example, or search request as a page-reading command',()=>{for(const text of ['Прочитай файл links.md','Напиши пример read https://ria.ru/','Найди в интернете статьи про https://ria.ru/'])expect(pageReadRequest(text)).toBe(false);expect(routeRequest('Прочитай файл links.md',false)).toMatchObject({tool:'read_file'});});
it('does not silently ignore a second requested page',()=>{expect(routeRequest('Прочитай https://one.example/ и https://two.example/',false).kind).toBe('notice');});
