// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {ArtifactPanel} from './ArtifactPanel';
import {ResponseAsset} from './ResponseAsset';
import {saveTextFile} from '../core/native';

vi.mock('../core/native',()=>({saveTextFile:vi.fn(async()=>{}),safeWebUrl:vi.fn(),openWebUrl:vi.fn()}));
afterEach(()=>{cleanup();vi.clearAllMocks();});

function EditableArtifact(){
  const [content,setContent]=useState('A');
  const artifact={id:'1:text',messageIndex:1,name:'code.txt',language:'text',content};
  return <ArtifactPanel artifacts={[artifact]} preferredId={artifact.id} fallback="" onClose={()=>{}}
    versions={{[artifact.id]:[{content:'C',timestamp:1}]}} onEdit={(_,next)=>setContent(next??'A')}/>;
}

it('discards obsolete editor drafts when resetting and restoring a version',()=>{
  render(<EditableArtifact/>);
  const edit=()=>{
    fireEvent.click(screen.getByText('Редактор'));
    return screen.getByLabelText('Редактор артефакта') as HTMLTextAreaElement;
  };
  fireEvent.change(edit(),{target:{value:'B'}});
  fireEvent.click(screen.getByText('Сохранить изменения'));
  expect(screen.getByText('B')).toBeTruthy();
  fireEvent.click(screen.getByTitle('Вернуть исходный ответ'));
  const editor=edit();
  expect(editor.value).toBe('A');
  fireEvent.change(editor,{target:{value:'unsaved'}});
  fireEvent.change(screen.getByLabelText('История изменений артефакта'),{target:{value:'0'}});
  expect(edit().value).toBe('C');
});

it.each(['notes.pdf','words.docx','book.xlsx'])('exports extracted text as .txt instead of suggesting a replacement for %s',name=>{
  render(<ResponseAsset asset={{id:'file',origin:'attachment',kind:'file',name,text:'extracted text'}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Сохранить текст (.txt) из '+name}));
  expect(saveTextFile).toHaveBeenCalledWith('extracted text',name+'.txt');
});
