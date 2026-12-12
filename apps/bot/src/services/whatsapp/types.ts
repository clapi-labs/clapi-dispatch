import type { WaPricing } from "@dispatch/shared";

/** Forma del webhook de la Cloud API — solo lo que usamos. Igual que CLAPI. */

export type WaTextMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "text";
  text: { body: string };
};

/** Respuesta a un botón de respuesta rápida (el «Recogí» del mensaje al motorizado). */
export type WaInteractiveMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "interactive";
  interactive: {
    type: "button_reply" | "list_reply";
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string };
  };
};

/** El pin de ubicación de WhatsApp: coordenadas exactas, sin geocodificar. */
export type WaLocationMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "location";
  location: { latitude: number; longitude: number; name?: string; address?: string };
};

/** Foto o captura: un pedido que el restaurante copió de otra app, por ejemplo. */
export type WaImageMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "image";
  image: { id: string; mime_type?: string; caption?: string };
};

/** Una nota de voz o un audio. El bot no lo interpreta: queda para la central. */
export type WaAudioMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "audio";
  audio: { id: string; mime_type?: string; voice?: boolean };
};

/** Un documento (PDF, Word, Excel…). El bot no lo interpreta: queda para la central. */
export type WaDocumentMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "document";
  document: { id: string; mime_type?: string; filename?: string; caption?: string };
};

/** Un contacto compartido: el restaurante manda la tarjeta de su cliente. */
export type WaContactsMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: "contacts";
  contacts: { name?: { formatted_name?: string; first_name?: string; last_name?: string }; phones?: { phone?: string; wa_id?: string }[]; origin?: string }[];
};

export type WaOtherMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: string;
};

/** Cuando el restaurante responde citando un mensaje, llega `context.id`. */
export type WaMessage = (WaTextMessage | WaInteractiveMessage | WaLocationMessage | WaImageMessage | WaAudioMessage | WaDocumentMessage | WaContactsMessage | WaOtherMessage) & {
  context?: { id?: string; from?: string };
  /** El ID de usuario de WhatsApp (BSUID). Siempre viene; `from` (el teléfono)
   *  falta cuando la persona tiene nombre de usuario y Meta no lo comparte. */
  from_user_id?: string;
};

export type WaContact = { wa_id?: string; user_id?: string; profile?: { name?: string; username?: string } };

export type WaStatus = {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  recipient_id: string;
  /** Segundos desde 1970, como texto. */
  timestamp?: string;
  /** Si Meta lo cobra y en qué categoría. No todos los acuses lo traen. */
  pricing?: WaPricing;
  errors?: { code?: number; title?: string }[];
};

export type WaWebhookPayload = {
  object: string;
  entry?: {
    id: string;
    changes?: {
      field: string;
      value: {
        messaging_product: string;
        contacts?: WaContact[];
        messages?: WaMessage[];
        statuses?: WaStatus[];
      };
    }[];
  }[];
};

/** Un pin dentro de un turno. `beforeText`: llegó antes de cualquier texto,
 *  así que el texto se lee ya con la entrega del pin. */
export type TurnPin = { lat: number; lng: number; label: string | null; beforeText: boolean };

export type TurnButton = { buttonId: string; title: string };

export type IncomingMessage = {
  waMessageId: string;
  phone: string;
  profileName: string | null;
  timestamp: Date;
  /** El wamid del mensaje que citó, si respondió a uno. */
  replyTo?: string | null;
  /** El ID de usuario de WhatsApp (BSUID), si Meta lo mandó. `phone` es el
   *  teléfono, o este mismo ID si Meta no compartió el teléfono. */
  userId?: string | null;
  /** El wamid de cada mensaje del turno, si son varios. */
  turnMessageIds?: string[];
} & (
  /** Un turno: lo que el restaurante mandó seguido, junto (`bot/turns.ts`).
   *  `images`: fotos (ids de Meta); el texto es su pie de foto o lo que se
   *  escribió junto a ellas. `pins` y `buttons`: ubicaciones y botones que
   *  llegaron en el mismo turno. `unsupported`: también mandó algo que no se
   *  lee (un audio, un sticker). `imageMessageIds`: el wamid de cada foto, en
   *  el orden de `images`. `dataMessageId`: el mensaje del turno que trae los
   *  datos del pedido (la foto, o el texto con la dirección), que es el que se
   *  cita: al tocar la cita, el restaurante llega al pedido. */
  | {
      kind: "text";
      text: string;
      images?: string[];
      imageMessageIds?: string[];
      dataMessageId?: string;
      pins?: TurnPin[];
      buttons?: TurnButton[];
      unsupported?: boolean;
    }
  | { kind: "image"; mediaId: string; caption: string | null }
  | { kind: "location"; lat: number; lng: number; label: string | null }
  | { kind: "button"; buttonId: string; title: string }
  /** Algo que el bot no lee. Un audio o un documento traen `file`: se guarda
   *  para que la central lo escuche o lo descargue en el chat. Una reacción
   *  (`type: "reaction"`) trae su emoji y cita el mensaje al que reaccionó. */
  | { kind: "unsupported"; type: string; file?: IncomingFile; reaction?: string; sharedPhone?: string }
);

export type IncomingFile = { mediaId: string; mime: string | null; filename: string | null; caption: string | null };
