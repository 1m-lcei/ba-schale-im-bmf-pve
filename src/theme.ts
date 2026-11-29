import { parseSettings, parseTheme, settingsKey, type ThemePreference, updateSettings } from './settings';

export function initTheme(preference: ThemePreference): void {
  const toggle = document.querySelector<HTMLButtonElement>('#theme-toggle');
  if (!toggle) throw Error('Theme toggle missing');
  const system = matchMedia('(prefers-color-scheme: dark)');
  const choices = document.querySelectorAll<HTMLInputElement>('input[name="theme"]');

  function applyTheme() {
    const dark = preference === 'dark' || (preference === 'system' && system.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#131c2b' : '#f5f7fb';
    if (toggle) {
      toggle.ariaLabel = dark ? 'ライトモードに切り替える' : 'ダークモードに切り替える';
      toggle.title = toggle.ariaLabel;
    }
    for (const choice of choices) choice.checked = choice.value === preference;
  }

  function setPreference(next: ThemePreference) {
    preference = next;
    applyTheme();
    updateSettings({ theme: next });
  }

  for (const choice of choices) {
    choice.addEventListener('change', () => {
      if (choice.checked) setPreference(parseTheme(choice.value));
    });
  }
  toggle.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setPreference(next === (system.matches ? 'dark' : 'light') ? 'system' : next);
  });
  system.addEventListener('change', applyTheme);
  window.addEventListener('storage', (event) => {
    if (event.key !== settingsKey && event.key !== null) return;
    preference = parseSettings(event.newValue).theme;
    applyTheme();
  });
  applyTheme();
  toggle.hidden = false;
}
