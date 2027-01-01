export type GeoPoint = { lat: number; lng: number };

export type CourierStatus = "available" | "busy" | "paused" | "offline";

/** Por qué una oferta salió del paso: expiró sin respuesta o el motorizado la
 *  rechazó. Ya no se hacen ofertas; queda por la columna que las guardaba. */
export type OfferOutcome = "accepted" | "rejected" | "expired";
