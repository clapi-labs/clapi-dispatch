import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildGeocodeQuery, interpretGeocode, interpretPlaces, namesAUnit, requestedMunicipality, resolveGeocode, type GooglePlacesResponse } from "./geocode";

describe("requestedMunicipality y buildGeocodeQuery", () => {
  it("para una dirección de Cali agrega «, Cali, Valle del Cauca» y separa el #", () => {
    assert.equal(requestedMunicipality("Cra 100#5-169 Ciudad Jardín"), null);
    assert.equal(buildGeocodeQuery("Cra 100#5-169 Ciudad Jardín"), "Cra 100 # 5-169 Ciudad Jardín, Cali, Valle del Cauca");
  });

  it("no agrega «, Cali» cuando la dirección es de Jamundí, Yumbo, Candelaria o Palmira", () => {
    assert.equal(requestedMunicipality("Calle 30#1-15 jamundi")?.key, "jamundi");
    assert.equal(buildGeocodeQuery("Calle 30#1-15 jamundi"), "Calle 30 # 1-15, Jamundí, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Cra 10 # 5-20, Yumbo"), "Cra 10 # 5-20, Yumbo, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Alfaguara, Calle 3 # 10-20"), "Alfaguara, Calle 3 # 10-20, Jamundí, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Poblado Campestre, Manzana B Casa 4"), "Poblado Campestre, Manzana B Casa 4, Candelaria, Valle del Cauca");
  });

  it("«CRA 39 con 53-71»: el «con» antes de una placa con guion es el «#» (14/12)", () => {
    assert.equal(buildGeocodeQuery("CRA 39 con 53-71, Retiro"), "CRA 39 # 53-71, Retiro, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Calle 5B con 38-10"), "Calle 5B # 38-10, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Cra 85 c con 45 - 20"), "Cra 85C # 45 - 20, Cali, Valle del Cauca");
  });

  it("un cruce de verdad («Cra 39 con 53») se deja como está", () => {
    assert.equal(buildGeocodeQuery("Cra 39 con 53"), "Cra 39 con 53, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Calle 5 con carrera 38"), "Calle 5 con carrera 38, Cali, Valle del Cauca");
  });

  it("no confunde «Vía Cali - Jamundí» o «Autopista Cali Yumbo» con otro municipio", () => {
    assert.equal(requestedMunicipality("Cra 122 # 18-50 Vía Cali - Jamundí, Pance"), null);
    assert.equal(buildGeocodeQuery("Cra 122 # 18-50 Vía Cali - Jamundí, Pance"), "Cra 122 # 18-50 Vía Cali - Jamundí, Pance, Cali, Valle del Cauca");
  });
});

describe("interpretGeocode: no cruza municipios ni inventa otra calle", () => {
  it("rechaza un punto en Ciudad Pacífica / Villa Fátima (Cali) cuando la dirección pedía Jamundí", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            formatted_address: "Cl. 30 #1-15, Villa Fatima, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.3433, lng: -76.5215 }, location_type: "RANGE_INTERPOLATED" },
            address_components: [
              { long_name: "1-15", types: ["street_number"] },
              { long_name: "Calle 30", types: ["route"] },
              { long_name: "Villa Fatima", types: ["neighborhood"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 30#1-15 jamundi",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("acepta un punto real en Jamundí cuando la dirección pide Jamundí", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            formatted_address: "Cl. 10 #5-20, Jamundí, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.2615, lng: -76.5368 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "5-20", types: ["street_number"] },
              { long_name: "Calle 10", types: ["route"] },
              { long_name: "Alfaguara", types: ["neighborhood"] },
              { long_name: "Jamundí", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 10 # 5-20 Jamundí",
    );
    assert.deepEqual(outcome, {
      kind: "found",
      location: { lat: 3.2615, lng: -76.5368 },
      neighborhood: "Alfaguara, Jamundí",
    });
  });

  it("rechaza un resultado en Jamundí o Yumbo cuando el restaurante no nombró otro municipio (pedía en Cali)", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            formatted_address: "Cl. 10 #5-20, Jamundí, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.2615, lng: -76.5368 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "5-20", types: ["street_number"] },
              { long_name: "Calle 10", types: ["route"] },
              { long_name: "Jamundí", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 10 # 5-20",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("rechaza un resultado donde Google salta a otra calle que no coincide ni en vía ni en placa", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            partial_match: true,
            formatted_address: "Cl. 40 #121-10, Ciudad Pacífica, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.3433, lng: -76.5215 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "121-10", types: ["street_number"] },
              { long_name: "Calle 40", types: ["route"] },
              { long_name: "Ciudad Pacífica", types: ["neighborhood"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 30 # 1-15, Ciudad Pacífica",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("acepta una dirección válida de Cali incluso si la avenida tiene nombre propio pero conserva la placa", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            formatted_address: "Av. Pasoancho #80-20, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.385, lng: -76.538 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "80-20", types: ["street_number"] },
              { long_name: "Avenida Pasoancho", types: ["route"] },
              { long_name: "Capri", types: ["neighborhood"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 13 # 80-20",
    );
    assert.deepEqual(outcome, {
      kind: "found",
      location: { lat: 3.385, lng: -76.538 },
      neighborhood: "Capri",
    });
  });
});

/** Respuestas reales de Google desde staging (medición del 17 de noviembre de
 *  2026, docs/DIRECCIONES-Y-ZONAS.md, «Precisión de las direcciones»), recortadas. */
describe("interpretGeocode: lo que destapó la medición contra Google", () => {
  it("dos lugares con la misma placa, lejos uno del otro: no elige, decide la central", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["premise", "street_address"],
            formatted_address: "Cl. 52 #3-29, Comuna 5, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.46519, lng: -76.50023 }, location_type: "GEOMETRIC_CENTER" },
            address_components: [
              { long_name: "Calle 52", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
          {
            types: ["street_address", "subpremise"],
            formatted_address: "Cl. 52 #3-29, San Pedro Claver, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.42659, lng: -76.50247 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "3-29", types: ["street_number"] },
              { long_name: "Calle 52", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Cl 52 # 3-29",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("el centro de la calle lejos de la placa no la vuelve ambigua", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["street_address"],
            formatted_address: "Cra. 81 #45-05, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.38744, lng: -76.51823 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "45-05", types: ["street_number"] },
              { long_name: "Carrera 81", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
          {
            types: ["route"],
            formatted_address: "Cra. 81, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.40, lng: -76.52 }, location_type: "GEOMETRIC_CENTER" },
            address_components: [
              { long_name: "Carrera 81", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Cra 81 # 45-05",
    );
    assert.equal(outcome.kind, "found");
  });

  it("sin vía ni placa, un resultado parcial es Google adivinando: «Valle del Lili» no es la clínica", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            partial_match: true,
            types: ["hospital", "establishment", "point_of_interest"],
            formatted_address: "Av. Simón Bolívar, first floor, Cra. 98 #18-49, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.37274, lng: -76.52563 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "Carrera 98", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Valle del Lili",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("parcial, pero con la vía y la placa del resultado escritas sin «#» («kra 95a 42 141»): se ubica", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            partial_match: true,
            types: ["premise", "street_address"],
            formatted_address: "Cra. 95A # 42-141, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.37369, lng: -76.51903 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "42-141", types: ["street_number"] },
              { long_name: "Carrera 95A", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "kra 95a 42 141",
    );
    assert.equal(outcome.kind, "found");
  });

  it("parcial con números que no son los del resultado («kra 95a 41 141»): no se ubica", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            partial_match: true,
            types: ["premise", "street_address"],
            formatted_address: "Cra. 95A # 42-141, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.37369, lng: -76.51903 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "42-141", types: ["street_number"] },
              { long_name: "Carrera 95A", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "kra 95a 41 141",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("un lugar con nombre que Google encuentra completo sí se ubica", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["establishment", "point_of_interest"],
            formatted_address: "Cra. 98 #16-200, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.36893, lng: -76.52834 }, location_type: "ROOFTOP" },
            address_components: [{ long_name: "Cali", types: ["locality"] }],
          },
        ],
      },
      "Centro Comercial Jardín Plaza",
    );
    assert.equal(outcome.kind, "found");
  });

  it("si la vía del resultado tiene otro número, coincidir en la placa no basta", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["beauty_salon", "establishment", "point_of_interest"],
            formatted_address: "Cra 94A #42-64, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.37437, lng: -76.51961 }, location_type: "ROOFTOP" },
            address_components: [
              { long_name: "42-64", types: ["street_number"] },
              { long_name: "Carrera 94A", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Carrera 97 # 42-10, Calicanto",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("una esquina («Calle 42 con Carrera 85C») es un punto exacto aunque Google la dé como centro", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["intersection"],
            formatted_address: "Cl. 42 & Cra 85c, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.38086, lng: -76.52026 }, location_type: "GEOMETRIC_CENTER" },
            address_components: [{ long_name: "Cali", types: ["locality"] }],
          },
        ],
      },
      "Calle 42 con Carrera 85C",
    );
    assert.deepEqual(outcome, { kind: "found", location: { lat: 3.38086, lng: -76.52026 }, neighborhood: null });
  });

  it("acepta una esquina cuando Google pone la vía cruzada en route y descarta otra calle distinta", () => {
    const crossRoute = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["intersection"],
            formatted_address: "Cl. 42 & Cra 85c, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.38086, lng: -76.52026 }, location_type: "GEOMETRIC_CENTER" },
            address_components: [
              { long_name: "Carrera 85C", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 42 con Carrera 85C",
    );
    assert.equal(crossRoute.kind, "found");

    const wrongRoute = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["intersection"],
            formatted_address: "Cl. 99 & Cra 85c, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.38086, lng: -76.52026 }, location_type: "GEOMETRIC_CENTER" },
            address_components: [
              { long_name: "Calle 99", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "Calle 42 con Carrera 85C",
    );
    assert.deepEqual(wrongRoute, { kind: "not_found" });
  });

  it("también valida el número de vía cuando escriben «Kra» o «Carerra»", () => {
    const wrongWayResponse = {
      status: "OK",
      results: [
        {
          types: ["beauty_salon", "establishment", "point_of_interest"],
          formatted_address: "Cra 94A #42-64, Comuna 17, Cali, Valle del Cauca, Colombia",
          geometry: { location: { lat: 3.37437, lng: -76.51961 }, location_type: "ROOFTOP" },
          address_components: [
            { long_name: "42-64", types: ["street_number"] },
            { long_name: "Carrera 94A", types: ["route"] },
            { long_name: "Cali", types: ["locality"] },
          ],
        },
      ],
    };
    for (const addr of ["Kra 97 # 42-10, Calicanto", "Carerra 97 # 42-10"]) {
      assert.deepEqual(interpretGeocode(wrongWayResponse, addr), { kind: "not_found" }, addr);
    }
  });

  it("normaliza tipeos de vía (kra, cale, carerra) y letra suelta antes de consultar a Google", () => {
    assert.equal(buildGeocodeQuery("KRA 85 #43-76"), "Carrera 85 # 43-76, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("kra 98 # 42-55"), "Carrera 98 # 42-55, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Cale 42 # 81-15"), "Calle 42 # 81-15, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("Carerra 98 # 42-55"), "Carrera 98 # 42-55, Cali, Valle del Cauca");
    assert.equal(buildGeocodeQuery("calle 42 con cra 85 c"), "calle 42 con cra 85C, Cali, Valle del Cauca");
  });

  it("una dirección con placa (#) nunca acepta un cruce parcial en otra vía (Dg. 42 Oe. para kra 98 # 42-55)", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            partial_match: true,
            types: ["intersection"],
            formatted_address: "Dg. 42 Oe., Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.37228, lng: -76.54697 }, location_type: "GEOMETRIC_CENTER" },
            address_components: [
              { long_name: "Diagonal 42 Oeste", types: ["route"] },
              { long_name: "Cali", types: ["locality"] },
            ],
          },
        ],
      },
      "kra 98 # 42-55",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("un texto genérico sin nombre («Conjunto residencial») se descarta aunque Google dé ROOFTOP exacto", () => {
    const fakeRooftop = {
      status: "OK",
      results: [
        {
          types: ["premise"],
          formatted_address: "Cra. 38 #9 A OESTE 50, Maracaibo, Cali, Valle del Cauca, Colombia",
          geometry: { location: { lat: 3.41983, lng: -76.51925 }, location_type: "ROOFTOP" },
          address_components: [
            { long_name: "Cali", types: ["locality"] },
          ],
        },
      ],
    };
    for (const addr of ["Conjunto residencial", "Unidad residencial", "Edificio"]) {
      assert.deepEqual(interpretGeocode(fakeRooftop, addr), { kind: "not_found" }, addr);
    }
  });
});

describe("namesAUnit: Google dice que el punto es de unidades", () => {
  const result = (over: Record<string, unknown>) => ({
    formatted_address: "Carrera 50 #10 - 25, El Ingenio, Cali, Valle del Cauca, Colombia",
    geometry: { location: { lat: 3.38, lng: -76.53 }, location_type: "ROOFTOP" },
    types: ["premise", "street_address"],
    address_components: [
      { long_name: "10 - 25", types: ["street_number"] },
      { long_name: "Carrera 50", types: ["route"] },
    ],
    ...over,
  });

  it("una casa (premise y street_address, sin nombre de conjunto) no", () => {
    assert.equal(namesAUnit(result({})), false);
  });

  it("una unidad dentro de un predio, o el predio con nombre de conjunto o edificio, sí", () => {
    assert.equal(namesAUnit(result({ types: ["street_address", "subpremise"] })), true);
    assert.equal(namesAUnit(result({ address_components: [{ long_name: "Conjunto Residencial Los Almendros", types: ["premise"] }] })), true);
    assert.equal(namesAUnit(result({ formatted_address: "Edificio Torre Alta, Carrera 50 #10 - 25, Cali, Colombia" })), true);
  });

  it("llega en lo que devuelve interpretGeocode, sin otra llamada", () => {
    const outcome = interpretGeocode({ status: "OK", results: [result({ types: ["street_address", "subpremise"] })] }, "Carrera 50 # 10-25");
    assert.equal(outcome.kind === "found" && outcome.unit, true);
  });
});

describe("interpretGeocode: direcciones exactas que pasaban a la central (pruebas del 2/12)", () => {
  const comps = (route: string, plate: string) => [
    { long_name: plate, types: ["street_number"] },
    { long_name: route, types: ["route"] },
    { long_name: "Cali", types: ["locality"] },
  ];

  it("un predio con la vía y la placa escritas como GEOMETRIC_CENTER es el predio: se ubica", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["premise", "street_address"],
            formatted_address: "Cra 96 #47-31, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.3721, lng: -76.5161 }, location_type: "GEOMETRIC_CENTER" },
            address_components: comps("Carrera 96", "47-31"),
          },
        ],
      },
      "Carrera 96 # 47-31",
    );
    assert.deepEqual(outcome.kind === "found" && outcome.location, { lat: 3.3721, lng: -76.5161 });
  });

  it("GEOMETRIC_CENTER de otra placa sigue sin valer", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["premise", "street_address"],
            formatted_address: "Cra 96 #47-90, Comuna 17, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.3721, lng: -76.5161 }, location_type: "GEOMETRIC_CENTER" },
            address_components: comps("Carrera 96", "47-90"),
          },
        ],
      },
      "Carrera 96 # 47-31",
    );
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("la placa exacta no se vuelve dudosa por otro conjunto de la misma carrera en otra cuadra", () => {
    const outcome = interpretGeocode(
      {
        status: "OK",
        results: [
          {
            types: ["establishment", "point_of_interest"],
            partial_match: true,
            formatted_address: "Cra 118 B #52 - 101, Villa Fatima, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.3509, lng: -76.5069 }, location_type: "ROOFTOP" },
            address_components: comps("Carrera 118 B", "52 - 101"),
          },
          {
            types: ["establishment", "point_of_interest"],
            partial_match: true,
            formatted_address: "Conjunto, Cra 118b #58-140, Villa Fatima, Cali, Valle del Cauca, Colombia",
            geometry: { location: { lat: 3.3539, lng: -76.5007 }, location_type: "ROOFTOP" },
            address_components: comps("Carrera 118b", "58-140"),
          },
        ],
      },
      "Carrera 118b # 52-101, Hacienda",
    );
    assert.deepEqual(outcome.kind === "found" && outcome.location, { lat: 3.3509, lng: -76.5069 });
  });

  it("«…, Cali, Valle» no se manda con la ciudad dos veces", () => {
    assert.equal(buildGeocodeQuery("Carrera 96 # 47-31, Cali, Valle"), "Carrera 96 # 47-31, Cali, Valle del Cauca");
  });
});

describe("interpretPlaces: lugares con nombre que Geocoding no ubica (pruebas del 2/12)", () => {
  const RESTAURANT = { lat: 3.3737, lng: -76.519 };
  const place = (name: string, lat: number, lng: number, address = "Cali, Valle del Cauca") => ({ displayName: { text: name }, formattedAddress: address, location: { latitude: lat, longitude: lng } });

  it("un solo lugar con ese nombre: ese, con su nombre para mostrarlo", () => {
    const outcome = interpretPlaces({ places: [place("Clínica Los Robles", 3.3727, -76.5256, "Cra. 98 #18-49, Comuna 17, Cali")] }, "Clínica Los Robles, entrada de urgencias", RESTAURANT);
    assert.deepEqual(outcome, { kind: "found", location: { lat: 3.3727, lng: -76.5256 }, byName: true, place: "Clínica Los Robles, Cra. 98 #18-49" });
  });

  it("varios con el mismo nombre en sitios distintos: el más cercano al restaurante, marcado para confirmar", () => {
    const outcome = interpretPlaces(
      {
        places: [
          place("Conjunto Los Almendros", 3.4857, -76.511, "Cl. 56 Nte. #2HN-89, Cali"),
          place("Conjunto Residencial Los Almendros", 3.3716, -76.5147, "Cra 9 #8-76, Comuna 17, Cali"),
          place("Conjunto residencial Los Almendros - Manzana B", 3.4296, -76.5292, "Colseguros, Cali"),
        ],
      },
      "Unidad Los Almendros",
      RESTAURANT,
    );
    assert.equal(outcome.kind, "found");
    assert.deepEqual(outcome.kind === "found" && [outcome.location, outcome.guessed, outcome.byName], [{ lat: 3.3716, lng: -76.5147 }, true, true]);
  });

  it("varios con el mismo nombre y ninguno cerca del restaurante: no elige (central)", () => {
    const outcome = interpretPlaces({ places: [place("Conjunto Los Almendros", 3.4857, -76.511), place("Conjunto Los Almendros", 3.4296, -76.5292)] }, "Unidad Los Almendros", RESTAURANT);
    assert.deepEqual(outcome, { kind: "not_found" });
  });

  it("gana el que más palabras comparte, no el de nombre más corto", () => {
    const outcome = interpretPlaces(
      { places: [place("Centro Comercial Alfaguara", 3.2597, -76.5588, "Jamundí, Valle del Cauca"), place("Parcelación Campestre Océano Verde", 3.2483, -76.5845, "Via Chipaya, Jamundí, Valle del Cauca")] },
      "Km 3.5 Av Chipaya, Parcelación Océano Verde, Alfaguara, Jamundí",
      RESTAURANT,
    );
    assert.deepEqual(outcome.kind === "found" && outcome.location, { lat: 3.2483, lng: -76.5845 });
  });

  it("un lugar cuyo nombre no está en lo escrito no vale", () => {
    const outcome = interpretPlaces({ places: [place("Corporación Universitaria Autónoma de Nariño", 3.4217, -76.546)] }, "Universidad Autónoma, en portería 3", RESTAURANT);
    assert.deepEqual(outcome, { kind: "not_found" });
  });
});

describe("resolveGeocode: Places va antes de las otras formas del nombre", () => {
  it("«Unidad Los Almendros» que Geocoding no ubica se busca en Places, y no se prueba «Los Almendros» suelto", async () => {
    const asked: string[] = [];
    const places: string[] = [];
    const response: GooglePlacesResponse = { places: [{ displayName: { text: "Conjunto Residencial Los Almendros" }, formattedAddress: "Cra 9 #8-76, Cali", location: { latitude: 3.3716, longitude: -76.5147 } }] };
    const resolution = await resolveGeocode(
      "Unidad Los Almendros",
      async (address) => {
        asked.push(address);
        return { kind: "response", data: { status: "ZERO_RESULTS", results: [] } };
      },
      { near: { lat: 3.3737, lng: -76.519 }, places: async (address) => (places.push(address), { kind: "response", data: response }) },
    );
    assert.deepEqual(asked, ["Unidad Los Almendros"], "no llega a la variante «Los Almendros»");
    assert.deepEqual(places, ["Unidad Los Almendros"]);
    assert.deepEqual(resolution.outcome.kind === "found" && resolution.outcome.location, { lat: 3.3716, lng: -76.5147 });
  });

  it("si Places no responde, siguen las variantes de siempre", async () => {
    const asked: string[] = [];
    await resolveGeocode(
      "Unidad Los Almendros",
      async (address) => {
        asked.push(address);
        return { kind: "response", data: { status: "ZERO_RESULTS", results: [] } };
      },
      { places: async () => ({ kind: "disabled" }) },
    );
    assert.ok(asked.length > 1, "probó las variantes");
  });
});

describe("buildGeocodeQuery: «C1» por «Cl» en una foto escrita a mano (2/12)", () => {
  it("al comienzo y antes de un número, es la calle", () => {
    assert.equal(buildGeocodeQuery("C1 15 # 20-30"), "Calle 15 # 20-30, Cali, Valle del Cauca");
  });
  it("en otro lugar (una torre C1) no se toca", () => {
    assert.equal(buildGeocodeQuery("Conjunto Los Pinos Torre C1"), "Conjunto Los Pinos Torre C1, Cali, Valle del Cauca");
  });
});

describe("interpretGeocode: otra placa de la escrita (Calle 46 # 120-36, 10/12)", () => {
  const result = (plate: string) => ({
    status: "OK" as const,
    results: [
      {
        formatted_address: `Cl. 46 #${plate}, Cali, Valle del Cauca, Colombia`,
        geometry: { location: { lat: 3.4365, lng: -76.4630 }, location_type: "ROOFTOP" },
        address_components: [
          { long_name: plate, types: ["street_number"] },
          { long_name: "Calle 46", types: ["route"] },
          { long_name: "Cali", types: ["locality"] },
        ],
      },
    ],
  });

  it("misma calle y cruce pero otro número de casa: se marca, para que fuera de zona lo revise la central", () => {
    const outcome = interpretGeocode(result("120-82"), "Calle 46 # 120-36");
    assert.equal(outcome.kind, "found");
    assert.equal(outcome.kind === "found" && outcome.otherPlate, true);
  });

  it("la misma placa no se marca", () => {
    const outcome = interpretGeocode(result("120-36"), "Calle 46 #120-36");
    assert.equal(outcome.kind === "found" && outcome.otherPlate, undefined);
  });
});

describe("la placa del resultado tiene que ser la escrita", () => {
  const otraCuadra = {
    status: "OK",
    results: [
      {
        formatted_address: "Cra. 50 # 18 - 28, Barrio Uno, Cali, Valle del Cauca, Colombia",
        geometry: { location: { lat: 3.4, lng: -76.5 }, location_type: "ROOFTOP" },
        address_components: [
          { long_name: "18 - 28", types: ["street_number"] },
          { long_name: "Carrera 50", short_name: "Cra. 50", types: ["route"] },
          { long_name: "Barrio Uno", types: ["neighborhood"] },
          { long_name: "Cali", types: ["locality"] },
        ],
      },
    ],
  };
  const lamisma = {
    status: "OK",
    results: [
      {
        formatted_address: "Cra. 50 #28, Comuna 99, Cali, Valle del Cauca, Colombia",
        geometry: { location: { lat: 3.4, lng: -76.49 }, location_type: "ROOFTOP" },
        address_components: [
          { long_name: "28", types: ["street_number"] },
          { long_name: "Carrera 50", short_name: "Cra. 50", types: ["route"] },
          { long_name: "Barrio Dos", types: ["neighborhood"] },
          { long_name: "Cali", types: ["locality"] },
        ],
      },
    ],
  };

  it("«Cra 50 # 28-47» no se da por ubicada en «Cra 50 # 18-28», aunque Google la marque exacta", () => {
    assert.deepEqual(interpretGeocode(otraCuadra, "Cra 50 # 28-47, Ciudadela Ejemplo"), { kind: "not_found" });
  });

  it("la misma cuadra con otro número de puerta sí vale, y «#6934» pegado también", () => {
    assert.equal(interpretGeocode(lamisma, "Cra 50 # 28-47").kind, "found");
    const pegada = { ...lamisma, results: [{ ...lamisma.results[0], formatted_address: "Cra. 50 #2847, Cali", address_components: [{ long_name: "2847", types: ["street_number"] }, ...lamisma.results[0].address_components.slice(1)] }] };
    assert.equal(interpretGeocode(pegada, "Cra 50 # 28-47").kind, "found");
  });

  it("con el barrio pegado Google mueve la placa: se reintenta solo con la vía y la placa", async () => {
    const asked: string[] = [];
    const resolution = await resolveGeocode(
      "Cra 50 # 28-47, Ciudadela Ejemplo",
      async (address) => {
        asked.push(address);
        return { kind: "response", data: address.includes("Ejemplo") ? otraCuadra : lamisma };
      },
      { places: async () => ({ kind: "disabled" }) },
    );
    assert.deepEqual(asked, ["Cra 50 # 28-47, Ciudadela Ejemplo", "Cra 50 # 28-47"]);
    assert.deepEqual(resolution.outcome.kind === "found" && resolution.outcome.location, { lat: 3.4, lng: -76.49 });
  });

  it("si sin el barrio sigue siendo otra placa, no se ubica", async () => {
    const resolution = await resolveGeocode("Cra 50 # 28-47, Ciudadela Ejemplo", async () => ({ kind: "response", data: otraCuadra }), { places: async () => ({ kind: "disabled" }) });
    assert.deepEqual(resolution.outcome, { kind: "not_found" });
  });
});
