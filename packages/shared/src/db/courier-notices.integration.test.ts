import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { sql } from "drizzle-orm";

import { db } from "./client";
import { noticeBody, noticeCourier, pushCentralMessage, recentCourierNotices } from "./courier-push";
import { closeTestDatabase, createCourier, integrationSkip, resetDatabase } from "./test-db";

describe("avisos del domiciliario en la app (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  it("un aviso queda guardado con el texto completo y sin las marcas de WhatsApp, aunque no tenga avisos activados", async () => {
    const moto = await createCourier({ name: "Jaison Puertas" });
    await noticeCourier(moto.id, "K-12 cambió", "📢 *K-12*: la comida ya está lista", "pedido-12");
    const [notice] = await recentCourierNotices(moto.id);
    assert.equal(notice.title, "K-12 cambió");
    assert.equal(notice.body, "📢 K-12: la comida ya está lista");
    assert.equal(notice.tag, "pedido-12");
  });

  it("trae el más nuevo primero, solo los suyos y solo los del último día", async () => {
    const a = await createCourier({ name: "Ana" });
    const b = await createCourier({ name: "Beto" });
    await noticeCourier(a.id, "Uno", "primero", "t1");
    await noticeCourier(b.id, "De otro", "no es de Ana", "t2");
    await noticeCourier(a.id, "Dos", "segundo", "t3");
    assert.deepEqual((await recentCourierNotices(a.id)).map((n) => n.title), ["Dos", "Uno"]);

    await db.execute(sql`update courier_notices set created_at = now() - interval '25 hours' where title = 'Uno'`);
    assert.deepEqual((await recentCourierNotices(a.id)).map((n) => n.title), ["Dos"], "lo de hace más de un día ya no se muestra");
  });

  it("lo viejo se limpia solo al guardar el siguiente aviso de esa moto", async () => {
    const moto = await createCourier({ name: "Ana" });
    await noticeCourier(moto.id, "Viejo", "de hace días", "t1");
    await db.execute(sql`update courier_notices set created_at = now() - interval '4 days'`);
    await noticeCourier(moto.id, "Nuevo", "de ahora", "t2");
    const { rows } = await db.execute(sql`select title from courier_notices`);
    assert.deepEqual(rows.map((r) => r.title), ["Nuevo"]);
  });

  it("lo que escribe la central en el chat de una moto queda en sus avisos", async () => {
    const moto = await createCourier({ name: "Ana", phone: "573001112233" });
    await pushCentralMessage("573001112233", "Pasa por el datáfono antes de las 6");
    const [notice] = await recentCourierNotices(moto.id);
    assert.equal(notice.title, "Central");
    assert.equal(notice.body, "Pasa por el datáfono antes de las 6");
  });

  it("noticeBody quita las marcas y recorta lo larguísimo", () => {
    assert.equal(noticeBody("*hola* _mundo_\n\n\n\nfin"), "hola mundo\n\nfin");
    assert.equal(noticeBody("x".repeat(2000)).length, 1000);
  });
});
