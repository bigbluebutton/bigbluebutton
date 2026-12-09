import { useEffect } from 'react';

/**
 * Excalidraw language for a BBB locale ("pt-BR", "pt_BR", "zh-cn", "de"): the exact language
 * when Excalidraw has it, else the first one of the same base language, else English.
 */
export function excalidrawLangCode(locale: string | undefined, codes: readonly string[]): string {
  const wanted = (locale || 'en').replace('_', '-').toLowerCase();
  const exact = codes.find((c) => c.toLowerCase() === wanted);
  if (exact) return exact;
  const base = wanted.split('-')[0];
  return codes.find((c) => c.toLowerCase().split('-')[0] === base) ?? 'en';
}

/**
 * Excalidraw sets <html lang dir> to its own language when it loads one
 * (excalidraw/excalidraw#11963), which would mirror the whole BBB layout under a right-to-left
 * Excalidraw language. BBB owns those attributes: `dir` follows the BBB locale (`isRTL`) and
 * `lang` keeps the value it had before Excalidraw mounted.
 */
export function useKeepDocumentLanguage(isRTL: boolean): void {
  useEffect(() => {
    const html = document.documentElement;
    const lang = html.getAttribute('lang');
    const dir = isRTL ? 'rtl' : 'ltr';
    const restore = () => {
      if (html.getAttribute('lang') !== lang) {
        if (lang === null) html.removeAttribute('lang'); else html.setAttribute('lang', lang);
      }
      if (html.getAttribute('dir') !== dir) html.setAttribute('dir', dir);
    };
    const observer = new MutationObserver(restore);
    observer.observe(html, { attributes: true, attributeFilter: ['lang', 'dir'] });
    return () => {
      observer.disconnect();
      restore();
    };
  }, [isRTL]);
}
