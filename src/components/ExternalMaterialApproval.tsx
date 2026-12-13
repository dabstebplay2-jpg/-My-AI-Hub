import {useDialog} from './useDialog';

interface Props {provider:string;count:number;proceed:()=>void;cancel:()=>void}
export function ExternalMaterialApproval({provider,count,proceed,cancel}:Props){
  const ref=useDialog(cancel);
  return <div className="modal-overlay" onClick={cancel}><div ref={ref} role="dialog" aria-modal="true" aria-label="Передача материалов провайдеру" className="modal-content" onClick={event=>event.stopPropagation()}>
    <h3>Передать материалы?</h3><p>Запрос к {provider} может включать локальные файлы, результаты команд, документы проекта, фрагменты других чатов и записи памяти. Найдено материалов: {count}.</p>
    <button className="btn-primary" onClick={proceed}>Передать и продолжить</button><button data-dialog-focus className="secondary-btn" onClick={cancel}>Отмена</button>
  </div></div>;
}
