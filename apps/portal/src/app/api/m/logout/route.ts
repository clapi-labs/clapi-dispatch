import { NextResponse } from "next/server";

import { closeCourierSession, currentCourier } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";

export const dynamic = "force-dynamic";

/** Cierra la sesión de este celular en la app del domiciliario. */
export async function POST() {
  const session = await currentCourier();
  if (session) await closeCourierSession(session.sessionId);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(COURIER_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return response;
}
