import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { createCourierToken, verifyCourierToken } from "./courier-session";
import { createSessionToken, verifySessionToken } from "./session";

const SECRET = "secreto-de-sesion-de-prueba-de-al-menos-32-caracteres";
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

describe("la cookie de la app del domiciliario", () => {
  const saved = process.env.SESSION_SECRET;
  beforeEach(() => {
    process.env.SESSION_SECRET = SECRET;
  });
  afterEach(() => {
    process.env.SESSION_SECRET = saved;
  });

  it("firma y lee de vuelta al domiciliario y su sesión", () => {
    const exp = inAnHour();
    assert.deepEqual(verifyCourierToken(createCourierToken(7, 42, exp)), { courierId: 7, sessionId: 42, expiresAt: exp });
  });

  it("rechaza lo vencido, lo manipulado, lo vacío y lo firmado con otro secreto", () => {
    assert.equal(verifyCourierToken(createCourierToken(7, 42, Math.floor(Date.now() / 1000) - 5)), null);
    const [body, signature] = createCourierToken(7, 42, inAnHour()).split(".");
    const forged = Buffer.from(JSON.stringify({ c: 8, s: 42, exp: inAnHour() })).toString("base64url");
    assert.equal(verifyCourierToken(`${forged}.${signature}`), null);
    assert.equal(verifyCourierToken(`${body}.x${signature}`), null);
    assert.equal(verifyCourierToken(undefined), null);
    assert.equal(verifyCourierToken("basura"), null);
    const token = createCourierToken(7, 42, inAnHour());
    process.env.SESSION_SECRET = "otro-secreto-distinto-de-al-menos-32-caracteres!";
    assert.equal(verifyCourierToken(token), null);
  });

  it("una cookie del portal no sirve como la de un domiciliario, ni al revés", () => {
    const exp = inAnHour();
    assert.equal(verifyCourierToken(createSessionToken(7, 42, exp)), null);
    assert.equal(verifySessionToken(createCourierToken(7, 42, exp)), null);
  });
});
