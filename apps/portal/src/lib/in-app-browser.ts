/**
 * El navegador que abre el enlace de WhatsApp en Android a veces es uno de
 * adentro (un WebView), donde no sale «Instalar app» y la sesión que se abre ahí
 * no pasa a Chrome. Se detecta por el user agent y, antes de gastar el enlace,
 * se le ofrece abrirlo en Chrome (docs/APP-MOTORIZADOS.md, «Cómo entra»).
 */

/** Android con un navegador metido en otra app: WebView (`wv`), WhatsApp, Facebook, Instagram, Line, WeChat. */
export function isAndroidInAppBrowser(ua: string): boolean {
  return /Android/.test(ua) && (/;\s*wv\)/.test(ua) || /FBAN|FBAV|Instagram|WhatsApp|Line\/|MicroMessenger/i.test(ua));
}

/**
 * Un enlace que abre Chrome con esta misma dirección (`intent://`). Si Chrome no
 * está, el celular abre la misma dirección en el navegador de ahora.
 */
export function chromeIntentUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const scheme = url.protocol.slice(0, -1);
  return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`;
}
