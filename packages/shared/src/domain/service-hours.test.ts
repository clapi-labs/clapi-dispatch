import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  describeDays,
  hoursAt,
  hoursOnDate,
  nextOccurrence,
  specialDateNotice,
  specialOn,
  hoursOnDay,
  normalizeSchedule,
  validateSchedule,
  validateZoneHours,
  zoneClosedText,
  zoneOpen,
  closedMessage,
  closedNoticeDue,
  closingReminderMessage,
  formatClock,
  isOpen,
  lastOpening,
  minutesLeft,
  normalizeClock,
  parseClock,
} from "./service-hours";

/** Una hora de Cali (UTC−5) del 9 de noviembre de 2026; `day` corre el día. */
const cali = (h: number, m: number, day = 0) => new Date(Date.UTC(2026, 10, 9 + day, h + 5, m));

const NORMAL = { opensAt: "10:00", deadline: "23:30" };
const LATE = { opensAt: "10:00", deadline: "01:30" };

describe("parseClock y normalizeClock", () => {
  it("lee horas de 24 horas", () => {
    assert.equal(parseClock("10:00"), 600);
    assert.equal(parseClock("1:30"), 90);
    assert.equal(parseClock("23:59"), 1439);
  });

  it("rechaza lo que no es una hora", () => {
    for (const bad of ["24:00", "10:60", "10", "diez", "", null, 10]) assert.equal(parseClock(bad), null);
  });

  it("deja la hora siempre como HH:MM", () => {
    assert.equal(normalizeClock("1:30"), "01:30");
    assert.equal(normalizeClock(" 23:30 "), "23:30");
    assert.equal(normalizeClock("25:00"), null);
  });
});

describe("formatClock", () => {
  it("en 24 horas, siempre con dos dígitos", () => {
    assert.equal(formatClock("10:00"), "10:00");
    assert.equal(formatClock("23:30"), "23:30");
    assert.equal(formatClock("1:30"), "01:30");
    assert.equal(formatClock("00:15"), "00:15");
    assert.equal(formatClock("12:00"), "12:00");
    assert.equal(formatClock("12:45"), "12:45");
  });
});

describe("isOpen con límite antes de la medianoche", () => {
  it("atiende entre el inicio y el límite", () => {
    assert.equal(isOpen(cali(10, 0), NORMAL), true);
    assert.equal(isOpen(cali(15, 0), NORMAL), true);
    assert.equal(isOpen(cali(23, 29), NORMAL), true);
  });

  it("no atiende desde el límite ni antes del inicio", () => {
    assert.equal(isOpen(cali(23, 30), NORMAL), false);
    assert.equal(isOpen(cali(23, 40), NORMAL), false);
    assert.equal(isOpen(cali(1, 0), NORMAL), false);
    assert.equal(isOpen(cali(9, 30), NORMAL), false);
  });
});

describe("isOpen con límite después de la medianoche", () => {
  it("la 1:30 a. m. es de esa misma noche", () => {
    assert.equal(isOpen(cali(23, 40), LATE), true);
    assert.equal(isOpen(cali(0, 10), LATE), true);
    assert.equal(isOpen(cali(1, 0), LATE), true);
    assert.equal(isOpen(cali(1, 29), LATE), true);
  });

  it("después del límite no atiende hasta el inicio", () => {
    assert.equal(isOpen(cali(1, 30), LATE), false);
    assert.equal(isOpen(cali(1, 40), LATE), false);
    assert.equal(isOpen(cali(9, 59), LATE), false);
    assert.equal(isOpen(cali(10, 0), LATE), true);
  });

  it("límite igual al inicio: atiende todo el día", () => {
    assert.equal(isOpen(cali(4, 0), { opensAt: "10:00", deadline: "10:00" }), true);
  });
});

describe("minutesLeft", () => {
  it("cuenta hasta el límite, también pasando la medianoche", () => {
    assert.equal(minutesLeft(cali(23, 20), NORMAL), 10);
    assert.equal(minutesLeft(cali(23, 40), LATE), 110);
    assert.equal(minutesLeft(cali(1, 20), LATE), 10);
  });

  it("fuera de horario no queda nada", () => {
    assert.equal(minutesLeft(cali(23, 35), NORMAL), null);
  });
});

describe("lastOpening y closedNoticeDue", () => {
  it("la última apertura es la de hoy o, de madrugada, la de ayer", () => {
    assert.deepEqual(lastOpening(cali(15, 12), "10:00"), cali(10, 0));
    assert.deepEqual(lastOpening(cali(1, 40), "10:00"), cali(10, 0, -1));
    assert.deepEqual(lastOpening(cali(9, 30), "10:00"), cali(10, 0, -1));
  });

  it("el aviso no se repite en la misma noche", () => {
    const first = cali(23, 40);
    assert.equal(closedNoticeDue(first, "10:00", null), true);
    assert.equal(closedNoticeDue(cali(23, 55), "10:00", first), false);
    assert.equal(closedNoticeDue(cali(2, 0, 1), "10:00", first), false);
  });

  it("en la mañana, antes de abrir, vuelve a salir una vez", () => {
    const night = cali(23, 40);
    assert.equal(closedNoticeDue(cali(9, 30, 1), "10:00", night), true);
    const morning = cali(9, 30, 1);
    assert.equal(closedNoticeDue(cali(9, 45, 1), "10:00", morning), false);
  });

  it("después de la apertura siguiente, vuelve a salir", () => {
    const first = cali(23, 40);
    assert.equal(closedNoticeDue(cali(23, 40, 1), "10:00", first), true);
  });
});

describe("closedMessage", () => {
  it("de noche espera mañana; antes de abrir, hoy", () => {
    assert.equal(
      closedMessage(cali(23, 40), "10:00"),
      "A esta hora ya no recibimos servicios. Te esperamos mañana desde las 10:00.",
    );
    assert.match(closedMessage(cali(1, 40), "10:00"), /mañana desde las 10:00\.$/);
    assert.match(closedMessage(cali(9, 30), "10:00"), /hoy desde las 10:00\.$/);
  });
});

describe("closingReminderMessage", () => {
  it("dice la hora una sola vez y sin punto doble", () => {
    assert.equal(
      closingReminderMessage("23:30"),
      "⏰ Recibimos servicios hasta las 23:30. Confirma tu pedido antes de esa hora o ya no lo podremos recibir",
    );
    assert.doesNotMatch(closingReminderMessage("12:00"), /\.\./);
  });
});

describe("horario por zona", () => {
  it("sin horario propio siempre está abierta; con horario, solo en esas horas, también pasando la medianoche", () => {
    assert.equal(zoneOpen(cali(3, 0), { opensAt: null, closesAt: null }), true);
    const day = { opensAt: "11:00", closesAt: "21:00" };
    assert.equal(zoneOpen(cali(10, 59), day), false);
    assert.equal(zoneOpen(cali(11, 0), day), true);
    assert.equal(zoneOpen(cali(20, 59), day), true);
    assert.equal(zoneOpen(cali(21, 0), day), false);
    const night = { opensAt: "18:00", closesAt: "01:00" };
    assert.equal(zoneOpen(cali(23, 30), night), true);
    assert.equal(zoneOpen(cali(0, 30), night), true);
    assert.equal(zoneOpen(cali(1, 30), night), false);
    assert.equal(zoneOpen(cali(12, 0), night), false);
  });

  it("del portal: las dos horas o ninguna, y no la misma", () => {
    assert.deepEqual(validateZoneHours("", null), { opensAt: null, closesAt: null });
    assert.deepEqual(validateZoneHours("9:00", "21:30"), { opensAt: "09:00", closesAt: "21:30" });
    assert.ok("error" in validateZoneHours("09:00", ""));
    assert.ok("error" in validateZoneHours("25:00", "21:00"));
    assert.ok("error" in validateZoneHours("09:00", "09:00"));
  });

  it("el texto al restaurante dice a qué horas llegamos", () => {
    assert.equal(
      zoneClosedText([{ name: "Pance", opensAt: "11:00", closesAt: "21:00" }]),
      "Qué pena, a esta hora no puedo tomar ese domicilio. A Pance llegamos de 11:00 a 21:00.",
    );
    assert.equal(zoneClosedText([]), null);
  });
});

// El lunes 9 de noviembre de 2026 (día 0 de `cali`) es lunes: 0 = lunes … 6 = domingo.
describe("horario por día", () => {
  // Lunes a jueves de 11:00 a 23:00; viernes a domingo de 11:00 a 23:30.
  const week = normalizeSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [{ days: [4, 5, 6], opensAt: "11:00", defaultDeadline: "23:30" }] });

  it("un día sin horario propio usa el general", () => {
    assert.deepEqual(hoursOnDay(week, 0), { opensAt: "11:00", defaultDeadline: "23:00" });
    assert.deepEqual(hoursOnDay(week, 5), { opensAt: "11:00", defaultDeadline: "23:30" });
  });

  it("rige el horario del día en que se mira", () => {
    assert.equal(hoursAt(week, cali(15, 0, 3)).defaultDeadline, "23:00", "el jueves");
    assert.equal(hoursAt(week, cali(15, 0, 4)).defaultDeadline, "23:30", "el viernes");
  });

  it("pasada la medianoche sigue el horario del día que abrió", () => {
    const night = normalizeSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [{ days: [5], opensAt: "17:00", defaultDeadline: "02:00" }] });
    // El domingo a la 1:00 a. m. todavía es la jornada del sábado 17:00–02:00; el lunes no tiene la suya.
    assert.deepEqual(hoursAt(night, cali(1, 0, 6)), { opensAt: "17:00", defaultDeadline: "02:00" });
    const tuesday = hoursAt(night, cali(1, 0, 1));
    assert.deepEqual([tuesday.opensAt, tuesday.defaultDeadline], ["11:00", "23:00"], "la 1:00 a. m. del martes ya es de la jornada del lunes, que cerró a las 23:00");
    assert.equal(tuesday.reopens?.date, "2026-11-10", "y se vuelve a abrir ese martes");
  });

  it("fuera de horario, `reopens` dice la próxima apertura: la de hoy antes de abrir y la de mañana después de cerrar", () => {
    const mixed = normalizeSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [{ days: [1], opensAt: "14:00", defaultDeadline: "22:00" }] });
    // Lunes 23:30 (cerrado): mañana es martes y abre a las 14:00.
    assert.equal(hoursAt(mixed, cali(23, 30, 0)).reopens?.opensAt, "14:00");
    // Martes 9:00, antes de abrir: abre hoy a las 14:00.
    assert.equal(hoursAt(mixed, cali(9, 0, 1)).reopens?.opensAt, "14:00");
    // Martes 23:30, ya cerró: mañana miércoles abre a las 11:00.
    assert.equal(hoursAt(mixed, cali(23, 30, 1)).reopens?.opensAt, "11:00");
  });

  it("después de la hora límite del día, el bot ya no recibe aunque el día siguiente cierre más tarde", () => {
    // Jueves 23:15: cerró a las 23:00 y el viernes cierra a las 23:30; el reloj solo no lo distingue.
    const thursday = hoursAt(week, cali(23, 15, 3));
    assert.equal(thursday.defaultDeadline, "23:00");
    assert.equal(isOpen(cali(23, 15, 3), { opensAt: thursday.opensAt, deadline: thursday.defaultDeadline }), false);
    assert.equal(thursday.reopens?.date, "2026-11-13");
    const friday = hoursAt(week, cali(23, 15, 4));
    assert.equal(isOpen(cali(23, 15, 4), { opensAt: friday.opensAt, deadline: friday.defaultDeadline }), true);
  });

  it("sin horarios por día se comporta como antes", () => {
    const same = normalizeSchedule({ opensAt: "10:00", defaultDeadline: "23:30" });
    for (let day = 0; day < 7; day++) assert.deepEqual(hoursAt(same, cali(12, 0, day)), { opensAt: "10:00", defaultDeadline: "23:30" });
    assert.deepEqual(hoursAt(normalizeSchedule(null), cali(12, 0)), { opensAt: "10:00", defaultDeadline: "23:30" });
  });

  it("al guardar se revisa: horas válidas, al menos un día y ningún día en dos horarios", () => {
    const group = { days: [1, 3], opensAt: "12:00", defaultDeadline: "22:00" };
    const ok = validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [group] });
    assert.ok("schedule" in ok);
    assert.deepEqual("schedule" in ok && ok.schedule.byDay, [group]);
    assert.ok("error" in validateSchedule({ opensAt: "no", defaultDeadline: "23:00" }));
    assert.ok("error" in validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [{ ...group, days: [] }] }));
    assert.ok("error" in validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [{ ...group, days: [7] }] }));
    assert.ok("error" in validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: [group, { ...group, days: [3, 4] }] }));
    assert.ok("error" in validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", byDay: "lunes" }));
  });

  it("al leer lo guardado se descarta lo inválido en vez de romper", () => {
    const read = normalizeSchedule({ opensAt: "11:00", defaultDeadline: "x", byDay: [{ days: [9], opensAt: "10:00", defaultDeadline: "22:00" }, null] });
    assert.deepEqual(read, { opensAt: "11:00", defaultDeadline: "23:30", byDay: [], special: [] });
  });

  it("los días se dicen como se leen", () => {
    assert.equal(describeDays([0, 1, 2, 3]), "lunes a jueves");
    assert.equal(describeDays([1, 3]), "martes y jueves");
    assert.equal(describeDays([5]), "sábado");
    assert.equal(describeDays([0, 2, 4]), "lunes, miércoles y viernes");
    assert.equal(describeDays([4, 5, 6]), "viernes a domingo");
  });
});

// 24 de diciembre de 2026: jueves. `cali(h, m, day)` cuenta desde el lunes 9 de noviembre.
const caliOn = (month: number, day: number, h: number, m = 0) => new Date(Date.UTC(2026, month - 1, day, h + 5, m));

describe("fechas especiales", () => {
  const base = { opensAt: "11:00", defaultDeadline: "23:00" };
  const schedule = normalizeSchedule({
    ...base,
    byDay: [{ days: [3], opensAt: "12:00", defaultDeadline: "22:00" }],
    special: [
      { date: "2026-12-24", opensAt: "11:00", defaultDeadline: "18:00", label: "Nochebuena" },
      { date: "2026-01-01", yearly: true, opensAt: "15:00", defaultDeadline: "22:00", label: "Año Nuevo" },
    ],
  });

  it("ese día manda la fecha especial, y los demás su horario de siempre", () => {
    assert.equal(hoursAt(schedule, caliOn(12, 24, 15)).defaultDeadline, "18:00");
    assert.equal(hoursAt(schedule, caliOn(12, 17, 15)).defaultDeadline, "22:00", "el jueves anterior, el de los jueves");
    assert.equal(hoursAt(schedule, caliOn(12, 23, 15)).defaultDeadline, "23:00", "el día anterior, el general");
  });

  it("la que se repite cada año vale en otros años", () => {
    assert.equal(specialOn(schedule, "2027-01-01")?.label, "Año Nuevo");
    assert.equal(specialOn(schedule, "2027-12-24"), null, "la de Nochebuena era solo de 2026");
  });

  it("una fecha exacta le gana a la que se repite", () => {
    const both = normalizeSchedule({
      ...base,
      special: [
        { date: "2026-01-01", yearly: true, opensAt: "15:00", defaultDeadline: "22:00" },
        { date: "2027-01-01", opensAt: "16:00", defaultDeadline: "20:00" },
      ],
    });
    assert.equal(specialOn(both, "2027-01-01")?.opensAt, "16:00");
    assert.equal(specialOn(both, "2028-01-01")?.opensAt, "15:00");
  });

  it("al guardar se revisa: fecha válida, horas válidas y sin fechas repetidas", () => {
    const ok = { date: "2026-12-25", opensAt: "12:00", defaultDeadline: "20:00" };
    assert.ok("schedule" in validateSchedule({ ...base, special: [ok] }));
    assert.ok("error" in validateSchedule({ ...base, special: [{ ...ok, date: "2026-02-30" }] }));
    assert.ok("error" in validateSchedule({ ...base, special: [{ ...ok, opensAt: "" }] }));
    assert.ok("error" in validateSchedule({ ...base, special: [ok, ok] }));
    assert.ok("error" in validateSchedule({ ...base, special: "navidad" }));
  });

  it("guarda las fechas ordenadas y conserva a quién se le avisó", () => {
    const notified = { at: "2026-12-20T20:00:00.000Z", sent: 40, skipped: 5 };
    const read = normalizeSchedule({ ...base, special: [{ date: "2026-12-31", opensAt: "12:00", defaultDeadline: "20:00", notified }, { date: "2026-12-24", opensAt: "11:00", defaultDeadline: "18:00" }] });
    assert.deepEqual(read.special.map((d) => d.date), ["2026-12-24", "2026-12-31"]);
    assert.deepEqual(read.special[1].notified, notified);
  });

  it("el aviso a los restaurantes dice el día, el motivo y el horario", () => {
    assert.equal(
      specialDateNotice(schedule.special[1], "2026-12-24"),
      "📅 Horario especial por Nochebuena: el jueves 24 de diciembre recibimos servicios de 11:00 a 18:00. ¡Te esperamos!",
    );
    assert.equal(specialDateNotice({ date: "2026-12-25", opensAt: "12:00", defaultDeadline: "20:00" }, "2026-12-25"), "📅 Horario especial: el viernes 25 de diciembre recibimos servicios de 12:00 a 20:00. ¡Te esperamos!");
  });

  it("la fecha que se repite cae en la próxima vez que llega", () => {
    const yearly = { date: "2026-01-01", yearly: true };
    assert.equal(nextOccurrence(yearly, "2026-12-26"), "2027-01-01");
    assert.equal(nextOccurrence(yearly, "2027-01-01"), "2027-01-01");
    assert.equal(nextOccurrence({ date: "2026-12-24" }, "2026-12-20"), "2026-12-24");
  });
});

describe("día sin servicio", () => {
  // Lunes a jueves de 11:00 a 23:00 y viernes a domingo hasta las 23:30; el 31 de diciembre de 11:00 a 16:00 y el 1 de enero no hay servicio.
  const schedule = normalizeSchedule({
    opensAt: "11:00",
    defaultDeadline: "23:30",
    byDay: [{ days: [0, 1, 2, 3], opensAt: "11:00", defaultDeadline: "23:00" }],
    special: [
      { date: "2026-12-31", opensAt: "11:00", defaultDeadline: "16:00", label: "fin de año" },
      { date: "2027-01-01", yearly: true, closed: true, label: "Año Nuevo" },
    ],
  });

  it("se guarda sin horas y se revisa como válido", () => {
    const closed = { date: "2027-01-01", closed: true };
    assert.ok("schedule" in validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", special: [closed] }));
    const saved = normalizeSchedule({ opensAt: "11:00", defaultDeadline: "23:00", special: [closed] }).special[0];
    assert.equal(saved.closed, true);
    assert.ok("error" in validateSchedule({ opensAt: "11:00", defaultDeadline: "23:00", special: [{ date: "2027-01-01" }] }));
  });

  it("ese día no se recibe a ninguna hora, y se dice cuándo se vuelve", () => {
    const noon = hoursAt(schedule, caliOn(1, 1, 12));
    assert.equal(noon.closed, true);
    assert.equal(isOpen(caliOn(1, 1, 12), { opensAt: noon.opensAt, deadline: noon.defaultDeadline, closed: noon.closed }), false);
    assert.equal(minutesLeft(caliOn(1, 1, 12), { opensAt: noon.opensAt, deadline: noon.defaultDeadline, closed: noon.closed }), null);
    assert.deepEqual(noon.reopens, { date: "2026-01-02", opensAt: "11:00" });
  });

  it("el 31 cierra a las 4 p. m. y esa noche ya no se recibe", () => {
    const afternoon = hoursAt(schedule, new Date(Date.UTC(2026, 11, 31, 15 + 5)));
    assert.equal(afternoon.defaultDeadline, "16:00");
    const night = hoursAt(schedule, new Date(Date.UTC(2026, 11, 31, 21 + 5)));
    assert.equal(isOpen(new Date(Date.UTC(2026, 11, 31, 21 + 5)), { opensAt: night.opensAt, deadline: night.defaultDeadline, closed: night.closed }), false);
    assert.equal(night.reopens?.date, "2027-01-02", "el 1 no hay servicio");
  });

  it("lo que abrió el 31 no sigue el 1 si ya cerró", () => {
    const early = hoursAt(schedule, caliOn(1, 1, 1));
    assert.equal(isOpen(caliOn(1, 1, 1), { opensAt: early.opensAt, deadline: early.defaultDeadline, closed: early.closed }), false);
  });

  it("el día siguiente abre normal", () => {
    const saturday = hoursAt(schedule, caliOn(1, 2, 12));
    assert.equal(saturday.closed, undefined);
    assert.equal(saturday.defaultDeadline, "23:30");
  });

  it("el aviso dice que no hay servicio, y la respuesta fuera de horario, cuándo volvemos", () => {
    assert.equal(
      specialDateNotice(schedule.special[1], "2027-01-01"),
      "📅 Horario especial por Año Nuevo: el viernes 1 de enero no recibimos servicios. ¡Gracias por entender!",
    );
    assert.match(closedMessage(caliOn(12, 31, 21), "11:00", { date: "2027-01-02", opensAt: "11:00" }), /el sábado 2 de enero desde las 11:00\.$/);
    assert.match(closedMessage(caliOn(12, 30, 23), "11:00", { date: "2026-12-31", opensAt: "11:00" }), /mañana desde las 11:00\.$/);
  });

  it("el plazo del cuadre de un martes sin servicio sigue el horario normal de ese día", () => {
    const tuesday = normalizeSchedule({ opensAt: "11:00", defaultDeadline: "23:30", special: [{ date: "2027-01-05", closed: true }] });
    assert.deepEqual(hoursOnDate(tuesday, "2027-01-05"), { opensAt: "11:00", defaultDeadline: "23:30" });
  });
});
