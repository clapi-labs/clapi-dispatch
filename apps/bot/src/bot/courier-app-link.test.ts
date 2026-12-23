import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { completeCourierOnboarding, consumeCourierAppLink, courierHasAppSession, courierUsesApp, db, schema } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { classifier, getConversation, installMocks, liveCourier, outbox, plain, resetMocks, restoreMocks, sentTo, textFrom, world, type World } from "@/test-support/bot-env";
import type { IncomingMessage } from "@/services/whatsapp/types";

/**
 * El enlace con el que el domiciliario entra a su app (docs/APP-MOTORIZADOS.md,
 * «Cómo entra»): lo pide escribiendo «app», le llega al conectarse si todavía no
 * la tiene abierta, y la central lo manda desde Flota.
 */

type Courier = typeof import("./courier");
type Link = typeof import("./courier-app-link");
let courier: Courier;
let link: Link;

before(async () => {
  // Los módulos que mandan WhatsApp se importan después de los simulados.
  await installMocks();
  courier = await import("./courier");
  link = await import("./courier-app-link");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
  delete process.env.SIMULATOR_ENABLED;
  process.env.PORTAL_HOST = "portal.test";
});

async function act(w: World, message: IncomingMessage) {
  const found = await courier.findCourier(w.courier.phone);
  assert.ok(found, "el motorizado existe y está activo");
  await courier.handleCourier(found, await getConversation(w.courierConversation.id), message);
}
const write = (w: World, text: string) => act(w, textFrom(w.courier.phone, text));
const toCourier = (w: World) => sentTo(w.courier.phone);

/** El código del enlace que le llegó. */
function tokenIn(text: string): string {
  const match = /https:\/\/portal\.test\/m\/entrar\?t=([A-Za-z0-9_-]+)/.exec(text);
  assert.ok(match, `el mensaje trae el enlace: ${text}`);
  return match[1];
}

describe("isAppLinkRequest: quién pide la app y quién cuenta un problema", () => {
  it("«app», «mi app», «la aplicación», «el enlace de la app»", () => {
    for (const text of ["app", "App", "mi app", "la aplicación", "Aplicacion", "me mandas el enlace de la app", "¡app!"]) assert.equal(link.isAppLinkRequest(text), true, text);
  });

  it("lo demás sigue su camino: pedidos, novedades y mensajes largos", () => {
    for (const text of ["hola", "activo", "Recogí", "ya entregué", "enlace", "link de traccar", "se me cayó la app y no pude entregar el pedido del cliente a tiempo hoy", ""]) assert.equal(link.isAppLinkRequest(text), false, text);
  });

  it("«activo», «hola» y «buenas» son para empezar el turno; lo demás no", () => {
    for (const text of ["activo", "Activo!", "hola", "Holaa", "buenas", "Buenos días", "buenas tardes ya activo"]) assert.equal(link.isConnectWord(text), true, text);
    for (const text of ["desactivado", "ok", "ya recogí", "hola, el pedido B-12 no lo recogieron todavía", "inactivo", ""]) assert.equal(link.isConnectWord(text), false, text);
  });

  it("el mensaje lleva el enlace y le habla por su nombre", () => {
    const text = link.appLinkText("Pedro Gómez", "https://portal.test/m/entrar?t=abc");
    assert.match(text, /^📲 Pedro,/);
    assert.match(text, /https:\/\/portal\.test\/m\/entrar\?t=abc/);
    assert.doesNotMatch(text, /código/, "sin código no lo menciona");
  });

  it("con el código, el mensaje dice dónde escribirlo", () => {
    const text = link.appLinkText("Pedro Gómez", "https://portal.test/m/entrar?t=abc", "048213");
    assert.match(text, /app instalada te pide entrar, escribe tu número y este código: \*048213\*/);
  });
});

describe("el dominio del enlace: la app tiene el suyo", () => {
  it("con APP_HOST el enlace va a ese dominio; sin él, al del portal", async () => {
    const { appLinkUrl } = await import("@/bot/courier-app-link");
    process.env.PORTAL_HOST = "portal.test";
    delete process.env.APP_HOST;
    assert.equal(appLinkUrl("abc"), "https://portal.test/m/entrar?t=abc");
    process.env.APP_HOST = "https://app.test/";
    assert.equal(appLinkUrl("abc"), "https://app.test/m/entrar?t=abc");
    delete process.env.APP_HOST;
  });
});

describe("el enlace de la app por WhatsApp (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  it("«app»: le llega el enlace, que sirve para entrar una vez y le crea la cuenta sin clave", async () => {
    const w = await world();
    await write(w, "app");
    assert.equal(toCourier(w).length, 1);
    const token = tokenIn(toCourier(w)[0].text);
    assert.match(toCourier(w)[0].text, /este código: \*\d{6}\*/, "trae el código para la app instalada");

    const [account] = await db.select().from(schema.courierAppAccounts).where(eq(schema.courierAppAccounts.courierId, w.courier.id));
    assert.equal(account.passwordHash, null);
    assert.equal(account.replacesWhatsapp, true);

    assert.deepEqual(await consumeCourierAppLink(token), { id: w.courier.id, name: w.courier.name });
    assert.equal(await consumeCourierAppLink(token), null, "una sola vez");
  });

  it("pedirla otra vez manda uno nuevo y el anterior deja de servir", async () => {
    const w = await world();
    await write(w, "app");
    const first = tokenIn(toCourier(w)[0].text);
    outbox.length = 0;
    await write(w, "mi app");
    const second = tokenIn(toCourier(w)[0].text);
    assert.notEqual(first, second);
    assert.equal(await consumeCourierAppLink(first), null);
    assert.ok(await consumeCourierAppLink(second));
  });

  it("también lo pide quien todavía está en la activación (sin consentimiento ni GPS)", async () => {
    const w = await world({ courier: { status: "offline" } });
    await write(w, "app");
    assert.match(plain(toCourier(w)[0].text), /\/m\/entrar\?t=/);
  });

  it("sin el dominio del portal no hay a dónde mandarlo: se le dice y se avisa a la central", async () => {
    delete process.env.PORTAL_HOST;
    const w = await world();
    await write(w, "app");
    assert.match(plain(toCourier(w)[0].text), /Todavía no podemos mandarte la app/);
    assert.equal((await db.select().from(schema.courierAppLinks)).length, 0);
  });

  it("una moto simulada no recibe enlaces", async () => {
    const w = await world({ courier: { simulated: true } });
    classifier.next({ tipo: "otro" });
    await write(w, "app");
    assert.equal((await db.select().from(schema.courierAppLinks)).length, 0);
  });

  it("al conectarse con «hola» le llega junto a la bienvenida, si todavía no tiene la app", async () => {
    const w = await world({ courier: liveCourier({ status: "offline" }) });
    await completeCourierOnboarding(w.courier.id);
    classifier.next({ tipo: "otro" });
    await write(w, "hola");
    const texts = toCourier(w).map((m) => plain(m.text));
    assert.match(texts[0], /quedaste conectado/);
    assert.match(texts[1], /\/m\/entrar\?t=/);
  });

  it("«activo» desconectado: queda conectado y le llega el enlace", async () => {
    const w = await world({ courier: liveCourier({ status: "offline" }) });
    await completeCourierOnboarding(w.courier.id);
    classifier.next({ tipo: "otro" });
    await write(w, "activo");
    const texts = toCourier(w).map((m) => plain(m.text));
    assert.match(texts[0], /quedaste conectado/);
    assert.match(texts[1], /\/m\/entrar\?t=/);
  });

  it("«activo» con la moto ya conectada también le manda el enlace, una sola vez", async () => {
    const w = await world({ courier: liveCourier({ status: "available" }) });
    classifier.next({ tipo: "otro" });
    await write(w, "activo");
    assert.equal(toCourier(w).length, 1);
    assert.match(plain(toCourier(w)[0].text), /\/m\/entrar\?t=/);
    // Ya abrió el enlace: otro «activo» no manda nada.
    await consumeCourierAppLink(tokenIn(toCourier(w)[0].text));
    await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) });
    outbox.length = 0;
    classifier.next({ tipo: "otro" });
    await write(w, "activo");
    assert.equal(toCourier(w).length, 0);
  });

  it("al conectarse, quien ya tiene su app abierta no recibe otro enlace", async () => {
    const w = await world({ courier: liveCourier({ status: "offline" }) });
    await completeCourierOnboarding(w.courier.id);
    await db.insert(schema.courierAppAccounts).values({ courierId: w.courier.id });
    await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) });
    assert.equal(await courierHasAppSession(w.courier.id), true);
    classifier.next({ tipo: "otro" });
    await write(w, "hola");
    assert.equal(toCourier(w).length, 1);
    assert.match(plain(toCourier(w)[0].text), /quedaste conectado/);
  });

  it("la app solo reemplaza a WhatsApp cuando ya abrió el enlace: antes, los pedidos le llegan completos", async () => {
    const w = await world();
    await write(w, "app");
    assert.equal(await courierUsesApp(w.courier.id), false, "con el enlace sin tocar, todo sigue por WhatsApp");
    await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) });
    assert.equal(await courierUsesApp(w.courier.id), true);
    await db.update(schema.courierAppSessions).set({ expiresAt: new Date(Date.now() - 1000) });
    assert.equal(await courierUsesApp(w.courier.id), false, "una sesión vencida no cuenta");
  });
});
