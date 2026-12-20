// Service worker del portal: recibe las alertas al celular y, al tocarlas,
// abre el portal donde está lo que avisan (docs/INTERVENCION-MANUAL.md,
// «Alertas al celular»). No guarda nada en caché: el portal siempre se ve en
// vivo.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Cómo se ve y se siente cada nivel (PushMessage.severity en @dispatch/shared):
// naranja pide atención; rojo es una emergencia y no se va hasta que la toquen.
const LEVELS = {
  attention: { icon: "/icons/alert-orange-192.png", vibrate: [200, 100, 200], requireInteraction: false },
  critical: { icon: "/icons/alert-red-192.png", vibrate: [350, 120, 350, 120, 450], requireInteraction: true },
};

// Pedido nuevo para el domiciliario: va con el celular en el bolsillo.
const ORDER = { icon: "/icons/icon-192.png", vibrate: [800, 200, 800, 200, 800, 200, 800], requireInteraction: true };

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Clapi";
  const level = data.order ? ORDER : LEVELS[data.severity] || LEVELS.attention;
  const show = () =>
    self.registration.showNotification(title, {
      body: data.body || "",
      // Una por chat o pedido: la nueva reemplaza a la anterior y vuelve a sonar.
      tag: data.tag || undefined,
      renotify: Boolean(data.tag),
      icon: level.icon,
      badge: "/icons/badge-96.png",
      timestamp: data.at || Date.now(),
      vibrate: level.vibrate,
      requireInteraction: level.requireInteraction,
      data: { url: data.url || "/viajes" },
    });
  // Siempre se muestra: iPhone retira el permiso si un aviso llega sin notificación.
  if (!data.order) {
    event.waitUntil(show());
    return;
  }
  // Pedido para el domiciliario.
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Que la app abierta mire ya sus pedidos y suene su aviso, sin esperar el sondeo.
      for (const w of windows) w.postMessage({ type: "pedido-nuevo" });
      // Con la app a la vista ya avisa ella misma: no hace falta otro aviso en la barra. En iPhone sí
      // hay que mostrarlo siempre.
      const ios = /iphone|ipad|ipod/i.test((self.navigator && self.navigator.userAgent) || "");
      if (!ios && windows.some((w) => w.visibilityState === "visible")) return;
      await show();
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/viajes", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        // El portal ya está abierto: se trae al frente y él mismo va al chat o al pedido.
        try {
          await open.focus();
        } catch {}
        open.postMessage({ type: "abrir", url });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});

// El navegador cambió la suscripción por su cuenta: se guarda la nueva.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription?.options;
      const subscription =
        event.newSubscription ||
        (options ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey }) : null);
      if (!subscription) return;
      const save = (api) =>
        fetch(api, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: subscription.toJSON() }),
        });
      // Sin sesión de la central, es el celular de un domiciliario.
      if ((await save("/api/push")).status === 401) await save("/api/m/push");
    })(),
  );
});
