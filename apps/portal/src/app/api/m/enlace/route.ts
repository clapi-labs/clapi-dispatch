import { findCourierForAppLogin } from "@dispatch/shared/db";

import { callBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";
import { isBlocked, recordFailure } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const ANSWER = { ok: true, message: "Si tu número está registrado, te mandamos el enlace por WhatsApp. Ábrelo desde ese chat." };

/**
 * «Mándame el enlace»: el domiciliario escribe su número y el bot le manda por
 * WhatsApp el enlace para entrar (docs/APP-MOTORIZADOS.md). Pública. Responde
 * siempre lo mismo, esté o no el número en la flota: no se puede usar para
 * saber quién trabaja con nosotros. Quien no es el dueño del número no recibe
 * nada que pueda usar, y el límite evita que le llenen el WhatsApp a alguien:
 * cinco por número cada 15 minutos.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const phone = typeof body.phone === "string" ? body.phone.replace(/\D/g, "") : "";
  if (phone.length < 7) return Response.json({ error: "Escribe tu número de WhatsApp" }, { status: 400 });

  const byNumber = `m-pedido|${phone.slice(-10)}`;
  if (isBlocked(byNumber)) return Response.json({ error: "Ya te lo mandamos. Revisa tu WhatsApp o prueba en 15 minutos." }, { status: 429 });
  // Cada pedido cuenta contra el número, exista o no. No se limita por IP: en la red del
  // celular comparten IP muchos domiciliarios.
  recordFailure(byNumber);

  const found = await findCourierForAppLogin(phone);
  if (found) await callBot("/api/internal/app-link", { courierId: found.courier.id });
  return Response.json(ANSWER);
}
