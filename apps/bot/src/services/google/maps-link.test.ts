import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mapsLinkIn, readMapsUrl, resolveMapsLink } from "./maps-link";

describe("enlaces de Google Maps como dirección (A-79, 2/12)", () => {
  it("encuentra el enlace dentro del texto", () => {
    assert.equal(mapsLinkIn("https://maps.app.goo.gl/AbCdEf123?g_st=aw"), "https://maps.app.goo.gl/AbCdEf123?g_st=aw");
    assert.equal(mapsLinkIn("al cliente aquí https://www.google.com/maps/place/3.37,-76.52 porfa"), "https://www.google.com/maps/place/3.37,-76.52");
    assert.equal(mapsLinkIn("Calle 5 # 10-20"), null);
  });

  it("lee el pin exacto antes que el centro de la vista", () => {
    assert.deepEqual(readMapsUrl("https://www.google.com/maps/place/Algo/@3.40,-76.50,17z/data=!3m1!4b1!4m6!3m5!3d3.4123!4d-76.5321"), {
      kind: "point",
      location: { lat: 3.4123, lng: -76.5321 },
      name: "Algo",
    });
    assert.deepEqual(readMapsUrl("https://maps.google.com/?q=3.3709,-76.5201"), { kind: "point", location: { lat: 3.3709, lng: -76.5201 }, name: null });
  });

  it("sin coordenadas, el nombre del lugar (como el del chat: un condominio de Jamundí)", () => {
    assert.deepEqual(readMapsUrl("https://www.google.com/maps/place/Remanso+De+Las+Palmas,+Jamund%C3%AD,+Valle+del+Cauca/data=!4m2!3m1!1s0x8e:0xc5"), {
      kind: "name",
      name: "Remanso De Las Palmas, Jamundí, Valle del Cauca",
    });
  });

  it("el enlace corto se abre siguiendo la redirección", async () => {
    const fetcher = (async (url: string) =>
      new Response(null, { status: 302, headers: { location: url.includes("goo.gl") ? "https://www.google.com/maps/place/Lugar/@3.1,-76.1,15z/data=!3d3.3711!4d-76.5199" : "" } })) as unknown as typeof fetch;
    assert.deepEqual(await resolveMapsLink("https://maps.app.goo.gl/AbCdEf123", fetcher), { kind: "point", location: { lat: 3.3711, lng: -76.5199 }, name: "Lugar" });
  });
});
