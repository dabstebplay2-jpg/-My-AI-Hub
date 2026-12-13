export interface Tool {
  id: string;
  name: string;
  icon: string;
  description: string;
  systemPrompt: string;
  isEnabled: boolean;
}

export const DEFAULT_TOOLS: Tool[] = [
  {
    id: 'web_search',
    name: 'Поиск в интернете',
    icon: '🌐',
    description: 'Ищет актуальную информацию в реальном времени.',
    systemPrompt: 'Ты можешь искать информацию в интернете. Если вопрос требует свежих данных, используй этот инструмент.',
    isEnabled: true,
  },
  {
    id: 'file_search',
    name: 'Анализ файлов',
    icon: '📄',
    description: 'Читает и анализирует содержимое загруженных файлов.',
    systemPrompt: 'Ты можешь анализировать содержимое загруженных файлов (PDF, DOCX, TXT и др.).',
    isEnabled: true,
  },
  {
    id: 'code_interpreter',
    name: 'Выполнение кода',
    icon: '💻',
    description: 'Запускает Python-код для вычислений и обработки данных.',
    systemPrompt: 'Ты можешь выполнять Python-код для сложных вычислений, анализа данных и построения графиков.',
    isEnabled: true,
  },
  {
    id: 'terminal',
    name: 'Терминал',
    icon: '🖥️',
    description: 'Выполняет команды в терминале (с осторожностью).',
    systemPrompt: 'Ты можешь выполнять команды в терминале для управления файлами и запуска скриптов.',
    isEnabled: true,
  },
  {
    id: 'image_generation',
    name: 'Генерация изображений',
    icon: '🎨',
    description: 'Создает изображения по текстовому описанию.',
    systemPrompt: 'Ты можешь генерировать изображения на основе текстовых описаний.',
    isEnabled: true,
  },
  {
    id: 'file_system',
    name: 'Файловая система',
    icon: '📁',
    description: 'Чтение, запись и просмотр списка файлов.',
    systemPrompt: 'Ты можешь читать, записывать и просматривать список файлов в рабочей директории.',
    isEnabled: true,
  },
  {
    id: 'url_context',
    name: 'Анализ ссылок',
    icon: '🔗',
    description: 'Читает и анализирует содержимое по указанной ссылке.',
    systemPrompt: 'Ты можешь читать и анализировать содержимое веб-страниц по предоставленным ссылкам.',
    isEnabled: true,
  },
  {
    id: 'computer_use',
    name: 'Управление браузером',
    icon: '🖱️',
    description: 'Управляет браузером и выполняет действия на странице.',
    systemPrompt: 'Ты можешь управлять браузером: открывать страницы, кликать по элементам и заполнять формы.',
    isEnabled: true,
  },
];
