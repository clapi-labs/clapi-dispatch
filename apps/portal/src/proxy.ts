import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { getSession } from "@/lib/auth";
import { authDisabled, isSimulatorPath, SESSION_COOKIE } from "@/lib/session";

/**
 * Todo el portal exige sesión salvo la pantalla de login y su API, y /clave/<token> (crear o cambiar la contraseña con un enlace de un solo uso), y lo que el
 * celular pide sin cookie para instalar el portal como app (manifest, íconos y
 * service worker). Las páginas redirigen a /login; la API responde 401.
 *
 * La app del domiciliario (`/m` y `/api/m`) no pasa por aquí: tiene su propia
 * sesión (`lib/courier-auth.ts`) y cada página y cada ruta la revisa.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // El dominio de la app del domiciliario solo sirve `/m`: lo demás (la raíz, el tablero) lleva a su app.
  const appHost = (process.env.APP_HOST ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (appHost && request.headers.get("host") === appHost) return NextResponse.redirect(new URL("/m", request.url));
  // El simulador pide sesión aunque el login esté apagado (AUTH_DISABLED): desde
  // ahí se crean pedidos y se reinicia lo simulado.
  const loginOptional = authDisabled() && !isSimulatorPath(pathname);
  if (loginOptional || (await getSession(request.cookies.get(SESSION_COOKIE)?.value)) !== null) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return Response.json({ error: "No autenticado" }, { status: 401 });
  }

  const login = new URL("/login", request.url);
  if (pathname !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!login|clave/|tratamiento-de-datos|api/auth|m$|m/|api/m/|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|icons/).*)"],
};
