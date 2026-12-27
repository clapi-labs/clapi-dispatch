import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { freshNotices, maxNoticeId, unreadCount } from "./notices";

const list = [{ id: 9 }, { id: 7 }, { id: 4 }];

describe("freshNotices: qué avisos hacen sonar la app", () => {
  it("la primera carga solo aprende, no suena", () => {
    assert.deepEqual(freshNotices(null, list), []);
  });
  it("los más nuevos que el último conocido suenan", () => {
    assert.deepEqual(freshNotices(7, list), [{ id: 9 }]);
  });
  it("sin nada nuevo no suena", () => {
    assert.deepEqual(freshNotices(9, list), []);
    assert.deepEqual(freshNotices(0, []), []);
  });
});

describe("maxNoticeId y unreadCount", () => {
  it("el más alto, o 0 sin avisos", () => {
    assert.equal(maxNoticeId(list), 9);
    assert.equal(maxNoticeId([]), 0);
  });
  it("sin leer son los que pasan del último visto", () => {
    assert.equal(unreadCount(list, 0), 3);
    assert.equal(unreadCount(list, 7), 1);
    assert.equal(unreadCount(list, 9), 0);
  });
});
