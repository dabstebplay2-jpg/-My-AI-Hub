import {expect,it} from 'vitest';
import {extractTarget} from './entity-target';
import {analyzeIntent} from './intent';
it('keeps the named subject when a later illustration request contains a generic character mention',()=>{
  const text='Найди краткий гайд по Ахерон из Honkai: Star Rail: роль, световые конусы и реликвии. Подбери настоящее изображение персонажа с источником, если найдётся. Не выдумывай названия экипировки.';
  expect(extractTarget(text)?.name).toBe('Ахерон');expect(analyzeIntent(text,[]).subject?.name).toBe('Ахерон');
});
it('does not let an incidental stopword override arbitrary names or discard later valid candidates',()=>{
  expect(extractTarget('Найди информацию о персонаже с картинки. Гайд по Example из Sample Game.')?.name).toBe('Example');
  expect(extractTarget('Покажи изображение персонажа с источником. Найди персонажа Тестор.')?.name).toBe('Тестор');
  expect(extractTarget('Покажи изображение персонажа с источником.')).toBeUndefined();
});
it('keeps file capabilities alongside attachments when a real local path is requested',()=>{
  const intent=analyzeIntent('Прочитай вложение и локальный файл Z:\\Projects\\sample.txt. Ничего не ищи в интернете.',[],undefined,{attachments:true});
  expect(intent.groups).toContain('documents');expect(intent.groups).toContain('files');expect(intent.groups).not.toContain('web');
  expect(analyzeIntent('Прочитай вложение',[],undefined,{attachments:true}).groups).not.toContain('files');
});
