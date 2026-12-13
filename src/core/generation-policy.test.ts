import {expect,it} from 'vitest';
import {generationParameters,simpleFileTask} from './generation-policy';
import type {ReasoningCapability} from './reasoning';
const capability:ReasoningCapability={providerId:'ollama',model:'qwen',endpoint:'http://localhost:11434/api/chat',source:'local /api/show',adapter:'ollama',choices:[{id:'off',value:false,label:'Off'},{id:'on',value:true,label:'On'}]};
const options={endpoint:capability.endpoint,model:'qwen',ollama:true,openai:false,inputCharacters:4000,reasoning:{choice:'auto',capability}};
it('gives Ollama an explicit output budget and enough context',()=>{
  const result=generationParameters(options);expect(result.body).toMatchObject({options:{num_predict:4096,num_ctx:16384}});
});
it('disables auto thinking for simple filesystem tasks using confirmed model capabilities',()=>{
  expect(generationParameters({...options,simpleTask:true}).body).toMatchObject({think:false});
  expect(generationParameters({...options,simpleTask:true,reasoning:{capability,choice:'on'}}).body).toMatchObject({think:true});
});
it('does not guess a thinking mode for an unknown model',()=>{
  expect(generationParameters({...options,simpleTask:true,reasoning:undefined}).body).not.toHaveProperty('think');
});
it('reserves output inside the allocated context without growing the Ollama allocation',()=>{
  expect(generationParameters({...options,maxOutputTokens:16384}).body).toMatchObject({options:{num_predict:8192,num_ctx:16384}});
});
it('uses the correct output limit field for OpenAI and compatible APIs',()=>{
  expect(generationParameters({...options,reasoning:undefined,ollama:false,openai:true}).body).toEqual({max_completion_tokens:8192});
  expect(generationParameters({...options,reasoning:undefined,ollama:false,openai:false}).body).toEqual({max_tokens:8192});
});
it('identifies a short file creation task without classifying a project rewrite as simple',()=>{
  expect(simpleFileTask('Можешь в папке загрузка создать файл .txt и написать историю на 200–300 слов')).toBe(true);
  expect(simpleFileTask('Создай файл story.txt с историей на 200–300 слов')).toBe(true);
  expect(simpleFileTask('Перепиши архитектуру проекта и создай файл')).toBe(false);
});
