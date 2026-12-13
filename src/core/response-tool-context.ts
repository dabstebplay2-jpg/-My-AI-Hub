/** Tool observations are stored as one JSON record per line. Regenerating a
 * static response must not inherit an old UI example as factual input. Keep
 * filesystem receipts and all other observations, so mutations stay protected. */
export function responseToolContext(value:string,interactive:boolean):string {
 return interactive?value:value.split('\n').filter(line=>!/^dabsteb-ui:\s*\{/.test(line.trim())).join('\n').trim();
}
