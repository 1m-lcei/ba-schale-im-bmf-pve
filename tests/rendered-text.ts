import type { Locator } from 'playwright';

export function renderedText(locator: Locator): Promise<string> {
  // biome-ignore lint/performance/useDomNodeTextContent: These assertions need CSS line breaks or must exclude hidden descendants.
  return locator.innerText();
}
