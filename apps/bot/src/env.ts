/**
 * Variables de entorno del bot. Mismo patrón que CLAPI
 * (`demo-delivery-system/apps/bot/src/env.ts`): se validan al leerlas, no al
 * importar — en serverless no hay un "arranque" donde fallar, y Next evalúa
 * módulos durante el build sin tener los secretos a mano.
 */

function required(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Falta la variable de entorno ${key}. Ver .env.example.`);
  }
  return value;
}

function optional(key: string, fallback = ""): string {
  return process.env[key] ?? fallback;
}

export const env = {
  // Las mismas 4 credenciales que usa demo-delivery-system/apps/bot — es el
  // mismo número de WhatsApp mientras se prueba esto (ver docs/DEPLOYMENT
  // pendiente). PHONE_NUMBER_ID y ACCESS_TOKEN desde el panel de Meta;
  // VERIFY_TOKEN es una cadena propia, idéntica acá y en el panel;
  // APP_SECRET firma cada webhook.
  whatsapp: {
    get phoneNumberId() {
      return required("WHATSAPP_PHONE_NUMBER_ID");
    },
    get accessToken() {
      return required("WHATSAPP_ACCESS_TOKEN");
    },
    get verifyToken() {
      return required("WHATSAPP_VERIFY_TOKEN");
    },
    get appSecret() {
      return required("WHATSAPP_APP_SECRET");
    },
    get apiVersion() {
      return optional("WHATSAPP_API_VERSION", "v21.0");
    },
  },

  openai: {
    get apiKey() {
      return required("OPENAI_API_KEY");
    },
    get chatModel() {
      return optional("OPENAI_CHAT_MODEL", "gpt-4o-mini");
    },
    /** El que lee los mensajes con foto. gpt-4o-mini cambiaba dígitos del teléfono
     *  (7 de 87 fotos, 20/12) y cobra cada foto como ~37.000 tokens; gpt-4.1-mini no
     *  cambió ninguno y la foto le cuesta ~1.400 (`npm run bot:eval:fotos`). */
    get visionModel() {
      return optional("OPENAI_VISION_MODEL", "gpt-4.1-mini");
    },
  },

  /** Opcional: sin la llave, los viajes se crean sin coordenadas y los asigna
   *  la cola actual. Con ella, la dirección de entrega se exige ubicada. */
  google: {
    get mapsApiKey() {
      return optional("GOOGLE_MAPS_API_KEY");
    },
  },

  /** Opcional: el engine de asignación (apps/engine). Sin él, el modo sombra
   *  no corre y todo sigue con la cola. */
  get engineUrl() {
    return optional("ENGINE_URL").replace(/\/+$/, "");
  },

  /**
   * El número se comparte con el sistema de pedidos de restaurante
   * (`demo-delivery-system`) mientras se prueba esto — nunca los dos activos
   * a la vez. Por defecto apagado: hay que prenderlo a propósito.
   */
  get botActive() {
    return optional("BOT_ACTIVE", "false") === "true";
  },

  /** Pruebas locales: los envíos se imprimen en vez de ir a Meta. */
  get whatsappSimulated() {
    return optional("WHATSAPP_SIMULADO", "false") === "true";
  },
  /** Ubicaciones inventadas en vez de Google: solo pruebas y demostraciones. */
  get geocodeSimulated() {
    return optional("GEOCODE_SIMULADO", "false") === "true";
  },

  /** Host público del bot para armar la URL del receptor de GPS (`https://<host>/api/gps`). */
  get botHost() {
    return optional("BOT_HOST").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  },
  /** El dominio propio de la app del domiciliario (`/m`). Aparte del portal, para que la app instalada del
   *  portal (alcance «/») no capture sus enlaces de WhatsApp. Sin él, usa el del portal. */
  get appHost() {
    return optional("APP_HOST").replace(/^https?:\/\//, "").replace(/\/+$/, "") || this.portalHost;
  },
  /** El dominio del portal: ahí vive la política de tratamiento de datos que se le enlaza al domiciliario. */
  get portalHost() {
    return optional("PORTAL_HOST").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  },

  get internalSecret() {
    return required("INTERNAL_SECRET");
  },
};

export function assertEnv(): { ok: boolean; missing: string[] } {
  const missing = [
    "DATABASE_URL",
    "WHATSAPP_PHONE_NUMBER_ID",
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_VERIFY_TOKEN",
    "WHATSAPP_APP_SECRET",
    "OPENAI_API_KEY",
    "INTERNAL_SECRET",
  ].filter((key) => !process.env[key]);

  return { ok: missing.length === 0, missing };
}
