import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chromeIntentUrl, isAndroidInAppBrowser } from "./in-app-browser";

const CHROME = "Mozilla/5.0 (Linux; Android 13; SM-A135M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const WEBVIEW = "Mozilla/5.0 (Linux; Android 13; SM-A135M; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";

describe("navegador de adentro de otra app", () => {
  it("Chrome normal no lo es; un WebView o el de Facebook o Instagram sí", () => {
    assert.equal(isAndroidInAppBrowser(CHROME), false);
    assert.equal(isAndroidInAppBrowser(WEBVIEW), true);
    assert.equal(isAndroidInAppBrowser(`${CHROME} [FB_IAB/FB4A;FBAV/430.0]`), true);
    assert.equal(isAndroidInAppBrowser(`${CHROME} Instagram 320.0`), true);
  });

  it("en iPhone no se decide por aquí", () => {
    assert.equal(isAndroidInAppBrowser(IPHONE), false);
  });
});

describe("abrir en Chrome", () => {
  it("lleva el mismo camino y el mismo código del enlace, y vuelve al navegador de ahora si no hay Chrome", () => {
    const href = "https://portal.test/m/entrar?t=abc_DEF-123";
    const url = chromeIntentUrl(href)!;
    assert.ok(url.startsWith("intent://portal.test/m/entrar?t=abc_DEF-123#Intent;scheme=https;package=com.android.chrome;"));
    assert.ok(url.includes(`S.browser_fallback_url=${encodeURIComponent(href)}`));
  });

  it("no arma nada con lo que no es una dirección web", () => {
    assert.equal(chromeIntentUrl("javascript:alert(1)"), null);
    assert.equal(chromeIntentUrl("no es una url"), null);
  });
});
