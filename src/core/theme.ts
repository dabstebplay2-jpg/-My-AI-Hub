import type {AppSettings} from './types';

export const BRAND_ACCENT='#dd794e';
/** Older defaults follow the new brand; an explicitly chosen custom accent survives. */
export function themeAccent(value:string):string {
  return ['#8ba9a0','#7c9eff','#7b9eff'].includes(value.toLowerCase()) ? BRAND_ACCENT : /^#[a-f\d]{6}$/i.test(value)?value:BRAND_ACCENT;
}
export function applyAppearance(settings:AppSettings,systemDark:boolean) {
  const root=document.documentElement;
  root.dataset.theme=settings.theme==='system'?(systemDark?'dark':'light'):settings.theme;
  root.style.setProperty('--accent',themeAccent(settings.accentColor));
  root.dataset.density=settings.uiDensity;
  root.dataset.motion=settings.reduceMotion?'reduced':'system';
}
