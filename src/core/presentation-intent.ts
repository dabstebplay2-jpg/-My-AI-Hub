/** A useful view is opt-in by task meaning, never required for simple conversation. */
export function interactiveResponseIntent(text:string):boolean {
  // Do not turn a request to change the product itself into a request to build
  // an interactive widget inside the current answer.
  if(/(?:улучш\w*.{0,45}(?:визуал|оформлен|ответ|чат)|(?:добав|реализ|поддержк|разработ)\w*.{0,70}(?:возможност|функц|поддержк|интерактив|html|виджет)|в\s+приложени\w*.{0,50}(?:интерактив|html|калькулятор|страниц))/iu.test(text))return false;
  const inlineMiniPage=/(?:прямо\s+в\s+(?:ответ|чате)|внутри\s+(?:ответа|чата)|встроенн\w{0,16}\s+(?:в\s+ответ|в\s+чат)|мини[- ]?(?:html[- ]?)?(?:страниц|приложени|виджет)|(?:html|веб)[- ]?(?:страниц|калькулятор).{0,45}(?:ответ|чате)|(?:ответ|чат).{0,45}(?:мини[- ]?(?:страниц|приложени|виджет)|html[- ]?калькулятор))/iu.test(text);
  const explicitInteraction=/интерактив|калькулятор|менять\s+(?:значени|расход|параметр)|ползунок|симуляц|мини[- ]?(?:игр|приложени)|interactive|calculator|slider|widget/iu.test(text);
  return (explicitInteraction||inlineMiniPage)&&!/(?:создай|сохрани|запиши|экспорт).{0,50}(?:файл|\.html\b|на\s+диск)|\b(?:react|tsx|jsx)\b/iu.test(text);
}
export function adaptiveResponseIntent(text:string):boolean {
  return /интерактив|калькулятор\s+(?:бюджета|расходов)|менять\s+(?:значени|расход|параметр)|симуляц|мини[- ]?(?:игр|приложени)|(?:построй|покажи|добавь|создай|нарисуй).{0,45}(?:диаграмм|график)|(?:график|диаграмм).{0,45}(?:данн|таблиц|расход)|(?:show|plot|draw|create).{0,30}\b(?:chart|graph)\b/iu.test(text)&&!/(?:создай|сохрани|запиши|экспорт).{0,50}(?:файл|\.html\b|на\s+диск)|\b(?:react|tsx|jsx)\b/iu.test(text);
}
