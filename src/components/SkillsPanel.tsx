import { X } from 'lucide-react';
import type { AppSettings, ToolName } from '../core/types';
import { SearchSettings } from './SettingsModal';
import { useDialog } from './useDialog';
import { ConnectionsEditor } from './ConnectionsEditor';

const TOOLS: { id: ToolName; name: string; description: string; icon: string }[] = [
  {id:'read_webpage',name:'Чтение веб-страницы',description:'«Прочитай статью https://…». Извлекает текст страницы; сайты с авторизацией и JavaScript могут потребовать браузер.',icon:'📖'},
  {id:'calculate',name:'Калькулятор',description:'«Посчитай 1250 * 1.2». Числа, скобки, степени и проценты; вычисляется локально.',icon:'🧮'},
  { id: 'web_search', name: 'Веб-поиск', description: 'Fast, Smart и Deep Research: несколько запросов, чтение статей и десятки источников по заданному лимиту.', icon: '🌐' },
  { id: 'image_search', name: 'Поиск изображений', description: 'Настоящие изображения, исходные страницы и доступные сведения об авторстве. Не генерация.', icon: '🖼️' },
  { id: 'video_search', name: 'Поиск видео', description: 'Видеоматериалы из доступных поисковых API; просмотр на платформе и разрешённое встраивание.', icon: '🎬' },
  { id: 'read_file', name: 'Чтение файла', description: '«Прочитай файл C:\\Users\\Name\\Downloads\\test.txt»', icon: '📄' },
  { id: 'create_file', name: 'Создание файла', description: '«Создай файл на рабочем столе и сделай маленький сайт». Команда записи проходит нативную политику разрешений.', icon: '✏️' },
  { id: 'list_files', name: 'Список файлов', description: '«Покажи файлы в папке C:\\Users\\Name\\Downloads»', icon: '📁' },
  { id: 'local_search', name: 'Поиск по содержимому', description: '«Найди в файлах строка». Работает с текстовыми файлами в выбранной папке.', icon: '🔎' },
];
const GROUPS=[{title:'Интернет',ids:['web_search','read_webpage','image_search','video_search']},{title:'Локальные файлы',ids:['read_file','create_file','list_files','local_search']},{title:'Вычисления',ids:['calculate']}];
export function SkillsPanel({ settings, onUpdate, onClose }: { settings: AppSettings; onUpdate: (partial: Partial<AppSettings>) => void; onClose: () => void }) {
  const dialogRef = useDialog(onClose);
  return <div className="skills-overlay" onClick={onClose}><div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Инструменты" className="skills-modal" onClick={event => event.stopPropagation()}>
    <div className="settings-header"><h2>Инструменты</h2><button className="icon-btn" aria-label="Закрыть инструменты" onClick={onClose}><X size={20}/></button></div>
    <div className="settings-content"><p className="settings-help">Приложение выполняет ваши явные команды. Абсолютный путь работает без выбора папки; относительный путь использует выбранную папку.</p>
      {GROUPS.map(group=><section key={group.title}><h3>{group.title}</h3><div className="skills-grid">{TOOLS.filter(tool=>group.ids.includes(tool.id)).map(tool => <label className={`skill-card ${settings.enabledTools[tool.id] ? 'active' : ''}`} key={tool.id}><span className="skill-icon">{tool.icon}</span><span className="skill-info"><span className="skill-name">{tool.name}</span><span className="skill-desc">{tool.description}</span></span>
        <input type="checkbox" aria-label={tool.name} checked={settings.enabledTools[tool.id]} onChange={event => onUpdate({ enabledTools: { ...settings.enabledTools, [tool.id]: event.target.checked } })}/>
      </label>)}</div></section>)}<h3>Интерактивные ответы</h3><label><input type="checkbox" checked={settings.dynamicUIEnabled!==false} onChange={event=>onUpdate({dynamicUIEnabled:event.target.checked})}/>Разрешить карточки, вычисления и локальные действия интерфейса</label><h3>Документы</h3><p className="settings-help">Прикреплённые документы доступны только в своём чате. Текст читается по фрагментам с номерами страниц; OCR изображений пока недоступен.</p><h3>Команды и разработка</h3><label><input type="checkbox" checked={settings.terminalEnabled!==false} onChange={event=>onUpdate({terminalEnabled:event.target.checked})}/>Предлагать команды и запись новых файлов с нативными разрешениями</label><p className="settings-help">Область доступа и режим подтверждения выбираются рядом с полем ввода. Отключённые возможности модель не может включить через discover_tools.</p><h3>Параметры поиска</h3><SearchSettings settings={settings} onUpdate={onUpdate}/><h3>Внешние подключения</h3><ConnectionsEditor settings={settings} onUpdate={onUpdate}/>
    </div><div className="settings-footer"><button className="btn-primary" onClick={onClose}>Готово</button></div>
  </div></div>;
}
