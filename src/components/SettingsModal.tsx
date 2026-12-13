import {useState} from 'react';
import {themeAccent} from '../core/theme';
import {ModelContextSettings} from './ModelContextSettings';
import { Bot, Brain, Globe, Monitor, Moon, Palette, Shield, Sun, X } from 'lucide-react';
import { motion } from 'framer-motion';
import {DEFAULT_RESPONSE_INSTRUCTIONS,type AppSettings,type SearchProvider} from '../core/types';
import { useDialog } from './useDialog';
import {ConnectionsEditor} from './ConnectionsEditor';
import {allProviders} from '../config/providers';
import {ConnectionCheck} from './ConnectionCheck';

export const SEARCH_PROVIDERS: { id: SearchProvider; name: string }[] = [
  { id: 'auto', name: 'Авто: параллельный поиск с резервными сервисами' },
  { id: 'searxng', name: 'SearXNG' }, { id: 'tavily', name: 'Tavily' }, { id: 'brave', name: 'Brave' },
  { id: 'serper', name: 'Serper' }, { id: 'purili', name: 'Purili' }, { id: 'duckduckgo', name: 'DuckDuckGo' },
];
export function SearchSettings({ settings, onUpdate }: { settings: AppSettings; onUpdate: (partial: Partial<AppSettings>) => void }) {
  return <div className="search-settings"><label className="settings-label">Провайдер поиска<select value={settings.searchProvider} onChange={event => onUpdate({ searchProvider: event.target.value as SearchProvider })}>
    {SEARCH_PROVIDERS.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
  </select></label><label className="settings-label">SearXNG URL<input type="url" value={settings.apiKeys.searxng || ''} placeholder="http://localhost:6080" onChange={event => onUpdate({ apiKeys: { ...settings.apiKeys, searxng: event.target.value } })}/></label>
    {['tavily', 'brave', 'serper'].map(provider => <label className="settings-label" key={provider}>API-ключ {provider}<input type="password" autoComplete="off" value={settings.apiKeys[provider] || ''} onChange={event => onUpdate({ apiKeys: { ...settings.apiKeys, [provider]: event.target.value } })}/></label>)}
    <label className="settings-label">Максимум источников (3–60)<input type="number" min={3} max={60} placeholder="Авто: 5 / 12 / 35" value={settings.searchOptions?.sourceLimit??''} onChange={event=>onUpdate({searchOptions:{...settings.searchOptions,sourceLimit:event.target.value?Math.max(3,Math.min(60,Number(event.target.value)||12)):undefined}})}/></label>
    <label className="settings-label">Лимит платных поисковых запросов на исследование<input type="number" min={0} max={12} value={settings.searchOptions?.paidRequestLimit??2} onChange={event=>onUpdate({searchOptions:{...settings.searchOptions,paidRequestLimit:Math.max(0,Math.min(12,Number(event.target.value)||0))}})}/></label>
    <label><input type="checkbox" checked={settings.searchOptions?.includeImages!==false} onChange={event=>onUpdate({searchOptions:{...settings.searchOptions,includeImages:event.target.checked}})}/>Подбирать изображения по теме</label>
    <label><input type="checkbox" checked={settings.searchOptions?.includeVideos!==false} onChange={event=>onUpdate({searchOptions:{...settings.searchOptions,includeVideos:event.target.checked}})}/>Подбирать видео по теме</label>
    <p className="settings-help">Fast использует несколько источников; Smart читает статьи; Deep выполняет дополнительный поиск и может изучить десятки страниц. Платные сервисы используются только с заданными ключами и в пределах лимита. Если источник недоступен, ограничение будет показано в результате.</p>
  </div>;
}
interface Props {providerId?:string;model?:string; settings: AppSettings; onUpdate: (partial: Partial<AppSettings>) => void; onClose: () => void }
export function SettingsModal({ settings, onUpdate, onClose,providerId,model }: Props) {
  const dialogRef = useDialog(onClose);
  const [section,setSection]=useState('appearance');
  return <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="settings-overlay" onClick={onClose}>
    <motion.div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Настройки" initial={{ scale: 0.97, y: 12 }} animate={{ scale: 1, y: 0 }} className="settings-modal-large" onClick={event => event.stopPropagation()}>
      <div className="settings-header"><h2>Настройки</h2><button className="icon-btn" aria-label="Закрыть настройки" onClick={onClose}><X size={20}/></button></div>
      <div className="settings-layout"><nav className="settings-nav" aria-label="Разделы настроек">{([{id:'appearance',label:'Внешний вид',Icon:Palette},{id:'tasks',label:'Ответы и задачи',Icon:Bot},{id:'models',label:'Модели',Icon:Monitor},{id:'access',label:'Файлы и доступ',Icon:Shield},{id:'memory',label:'Память',Icon:Brain},{id:'search',label:'Веб-поиск',Icon:Globe}] as const).map(({id,label,Icon})=><button key={id} aria-current={section===id} onClick={()=>setSection(id)}><Icon size={16}/>{label}</button>)}</nav><div className="settings-content">{section==='appearance'&&<><h3>Оформление</h3><div className="theme-toggle-group">
        {([{ id: 'light', title: 'Светлая', Icon: Sun }, { id: 'dark', title: 'Тёмная', Icon: Moon }, { id: 'system', title: 'Системная', Icon: Monitor }] as const).map(({ id, title, Icon }) => <button className={`theme-btn ${settings.theme === id ? 'active' : ''}`} aria-pressed={settings.theme===id} key={id} onClick={() => onUpdate({ theme: id })}><Icon size={17}/>{title}</button>)}
      </div><h3>Акцент</h3><div className="accent-options">{['#dd794e','#c86f85','#a583b3','#74939b','#8d9b71'].map(color=><button key={color} style={{background:color}} aria-label={'Цвет '+color} aria-pressed={themeAccent(settings.accentColor)===color} onClick={()=>onUpdate({accentColor:color})}/>)}</div><label><input type="checkbox" checked={settings.reduceMotion===true} onChange={event=>onUpdate({reduceMotion:event.target.checked})}/>Уменьшить анимацию</label><p className="settings-help">Системное предпочтение уменьшенной анимации учитывается всегда.</p><label className="settings-label">Плотность интерфейса<select value={settings.uiDensity} onChange={event=>onUpdate({uiDensity:event.target.value as AppSettings['uiDensity']})}><option value="comfortable">Комфортная</option><option value="compact">Компактная</option></select></label><label className="settings-label">Глобальные инструкции<textarea rows={4} value={settings.globalInstructions} onChange={event => onUpdate({ globalInstructions: event.target.value })} placeholder="Например: отвечай кратко, примеры кода пиши на TypeScript"/></label>
        </>}
{section==='tasks'&&<><h3>Выполнение задач</h3><label className="settings-label">Лимит агентного цикла (2–32, по умолчанию 8)<input type="number" min={2} max={32} value={settings.agentMaxRounds??8} onChange={event=>onUpdate({agentMaxRounds:Math.max(2,Math.min(32,Number(event.target.value)||8))})}/></label><label><input type="checkbox" checked={settings.autoOpenWorkPanel!==false} onChange={event=>onUpdate({autoOpenWorkPanel:event.target.checked})}/>Автоматически открывать «Работаю» для длительных задач</label><label><input type="checkbox" checked={settings.dynamicUIEnabled!==false} onChange={event=>onUpdate({dynamicUIEnabled:event.target.checked})}/>Интерактивные ответы</label>
        <label className="settings-label">Глубина ответа<select value={settings.responseDepth||'auto'} onChange={e=>onUpdate({responseDepth:e.target.value as AppSettings['responseDepth']})}><option value="auto">Автоматически</option><option value="brief">Кратко</option><option value="detailed">Подробно</option></select></label>
        <label className="settings-label">Базовый промт ответов<textarea rows={9} value={settings.responseInstructions??DEFAULT_RESPONSE_INSTRUCTIONS} onChange={event=>onUpdate({responseInstructions:event.target.value})}/></label><button className="text-btn" onClick={()=>onUpdate({responseInstructions:DEFAULT_RESPONSE_INSTRUCTIONS})}>Вернуть стандартный промт</button><p className="settings-help">Этот промт задаёт обычный формат ответа для чата и исследования. Глобальные инструкции дают модели роль и контекст; сообщение и инструкции проекта могут переопределить формат. Измените текст выше, чтобы настроить ответы под себя.</p>
        </>}
{section==='models'&&<><h3>Модели</h3>{allProviders().map(provider => <label className="settings-label" key={provider.id}>API-ключ {provider.name}<input type="password" autoComplete="off" value={settings.apiKeys[provider.id] || ''} onChange={event => onUpdate({ apiKeys: { ...settings.apiKeys, [provider.id]: event.target.value } })}/></label>)}
        <ModelContextSettings settings={settings} onUpdate={onUpdate} providerId={providerId} model={model}/><ConnectionCheck settings={settings}/><ConnectionsEditor settings={settings} onUpdate={onUpdate}/>
        </>}
{section==='access'&&<><h3>Терминал в чате</h3><label><input type="checkbox" checked={settings.terminalEnabled!==false} onChange={e=>onUpdate({terminalEnabled:e.target.checked})}/>Разрешить предложения команд и создание файлов через систему подтверждений</label></>}
{section==='memory'&&<><h3>Память</h3><label><input type="checkbox" checked={settings.memoryEnabled!==false} onChange={e=>onUpdate({memoryEnabled:e.target.checked})}/>Использовать память и автоматически сохранять явные предпочтения и повторяющиеся интересы</label>
        </>}
{section==='search'&&<><h3>Веб-поиск</h3><SearchSettings settings={settings} onUpdate={onUpdate}/>
</>}      </div></div><div className="settings-footer"><button className="btn-primary" onClick={onClose}>Готово</button></div>
    </motion.div>
  </motion.div>;
}
