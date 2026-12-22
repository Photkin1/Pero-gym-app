import { createContext, useContext, useEffect, useReducer, type ReactNode } from 'react';
import { AppState, useColorScheme } from 'react-native';
import { THEMES, type Theme, type ThemeChoice, type ThemeId } from './themes';
import { getSetting, setSetting } from '../db/repo';
import { useLive } from '../db/hooks';
import { isNewYearSeason, seasonYear } from '../core/season';

const Ctx = createContext<Theme>(THEMES.graphite);

/** Новогодняя тема включена, если сейчас сезон и в этом сезоне её не отключили, выбрав другую */
const newYearOn = () => isNewYearSeason() && getSetting('newyear.off', 0) !== seasonYear();

/** Какая тема сейчас на экране. Выбранная тема не затирается: после 8 января она вернётся сама */
export function currentTheme(scheme: string | null | undefined): ThemeId {
  if (newYearOn()) return 'newyear';
  const choice = getSetting<ThemeChoice>('theme', 'system');
  if (choice === 'system') return scheme === 'light' ? 'chalk' : 'graphite';
  return THEMES[choice] ? choice : 'graphite';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  // Сезон мог смениться, пока приложение было свёрнуто
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    return () => sub.remove();
  }, []);
  useLive(() => [getSetting('theme', 'system'), getSetting('newyear.off', 0)]);
  return <Ctx.Provider value={THEMES[currentTheme(scheme)]}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);
export const useThemeChoice = () => useLive<ThemeChoice | 'newyear'>(() => (newYearOn() ? 'newyear' : getSetting<ThemeChoice>('theme', 'system')));
export function setThemeChoice(c: ThemeChoice | 'newyear') {
  if (c === 'newyear') {
    setSetting('newyear.off', 0);
    return;
  }
  if (isNewYearSeason()) setSetting('newyear.off', seasonYear());
  setSetting('theme', c);
}
export { THEMES };
export type { Theme };
