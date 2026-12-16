// The data URL comes from the page address and the links from the loaded data, so only
// web URLs (and mailto for links) are used.
export const DATA_URL_PROTOCOLS = ['http:', 'https:'];
export const LINK_PROTOCOLS = ['http:', 'https:', 'mailto:'];

export function toSafeUrl(value, protocols, base = window.location.href) {
  if (typeof value !== 'string' || value === '') return '';
  try {
    const url = new URL(value, base);
    return protocols.includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}
