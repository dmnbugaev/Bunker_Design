import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);

const {
  SNOWFALL_CONFIG,
  SNOWFALL_MAX_TIMEOUT_MS,
  clampDelay,
  isSnowSeason,
  msUntilNextFlip,
  nextSeasonFlip,
  zonedParts,
  zonedWallToUtc,
} = await jiti("../shared/season/snowfall.ts");

// Москва круглогодично UTC+3 — независимая от модуля проверка границ:
// «1 декабря 00:00 по Москве» = этот момент эпохи (минус 3 ЧАСА, Date.UTC
// сам переносит через полночь).
const msk = (year, month, day, hour, minute) =>
  new Date(Date.UTC(year, month - 1, day, hour - 3, minute));

// ------------------------------------------------------------- таймзона/математика

test("zonedParts читает настенные часы Europe/Moscow независимо от зоны хоста", () => {
  assert.deepEqual(zonedParts(msk(2026, 12, 1, 0, 0), "Europe/Moscow"), {
    year: 2026,
    month: 12,
    day: 1,
    hour: 0,
    minute: 0,
  });
  // Перенос через Новый год: в Москве уже 1 января, в UTC ещё 31 декабря.
  assert.deepEqual(zonedParts(msk(2027, 1, 1, 1, 30), "Europe/Moscow"), {
    year: 2027,
    month: 1,
    day: 1,
    hour: 1,
    minute: 30,
  });
});

test("zonedWallToUtc переводит настенное время зоны в момент эпохи", () => {
  // Москва = UTC+3: совпадает с независимым расчётом.
  assert.equal(
    zonedWallToUtc(2026, 12, 1, 0, 0, "Europe/Moscow"),
    msk(2026, 12, 1, 0, 0).getTime(),
  );
  // Для UTC формула обязана быть тождественной — зонная математика общая.
  assert.equal(
    zonedWallToUtc(2026, 12, 1, 0, 0, "UTC"),
    Date.UTC(2026, 11, 1, 0, 0),
  );
});

// ------------------------------------------------------------- границы сезона

test("границы сезона по Москве: 30.11 23:59 выкл → 1.12 00:00 вкл", () => {
  assert.equal(isSnowSeason(msk(2026, 11, 30, 23, 59), SNOWFALL_CONFIG), false);
  assert.equal(isSnowSeason(msk(2026, 12, 1, 0, 0), SNOWFALL_CONFIG), true);
});

test("Новый год не разрывает сезон: 31.12 и 1.01 включены", () => {
  assert.equal(isSnowSeason(msk(2026, 12, 31, 23, 59), SNOWFALL_CONFIG), true);
  assert.equal(isSnowSeason(msk(2027, 1, 1, 0, 0), SNOWFALL_CONFIG), true);
  assert.equal(isSnowSeason(msk(2027, 1, 7, 12, 0), SNOWFALL_CONFIG), true);
});

test("последний день работы — 14 января: 23:59 вкл, 15.01 00:00 выкл", () => {
  assert.equal(isSnowSeason(msk(2027, 1, 14, 23, 59), SNOWFALL_CONFIG), true);
  assert.equal(isSnowSeason(msk(2027, 1, 15, 0, 0), SNOWFALL_CONFIG), false);
  assert.equal(isSnowSeason(msk(2027, 2, 1, 0, 0), SNOWFALL_CONFIG), false);
});

test("цикл повторяется каждый год без изменения кода", () => {
  assert.equal(isSnowSeason(msk(2027, 11, 30, 23, 59), SNOWFALL_CONFIG), false);
  assert.equal(isSnowSeason(msk(2027, 12, 1, 0, 0), SNOWFALL_CONFIG), true);
  assert.equal(isSnowSeason(msk(2028, 1, 14, 23, 59), SNOWFALL_CONFIG), true);
  assert.equal(isSnowSeason(msk(2028, 1, 15, 0, 0), SNOWFALL_CONFIG), false);
});

test("решение по Москве, а не по часам посетителя", () => {
  // 1 декабря 01:00 по Москве = 30 ноября 22:00 UTC: в большинстве зон
  // «ещё ноябрь», но по Москве сезон уже открыт.
  assert.equal(
    isSnowSeason(new Date(Date.UTC(2026, 10, 30, 22, 0)), SNOWFALL_CONFIG),
    true,
  );
  // 15 января 02:00 по Москве = 14 января 23:00 UTC — сезон закрыт.
  assert.equal(
    isSnowSeason(new Date(Date.UTC(2027, 0, 14, 23, 0)), SNOWFALL_CONFIG),
    false,
  );
});

test("режимы on/off перекрывают расписание в любую дату", () => {
  const july = msk(2026, 7, 15, 12, 0);
  const december = msk(2026, 12, 10, 12, 0);
  assert.equal(isSnowSeason(july, { ...SNOWFALL_CONFIG, mode: "on" }), true);
  assert.equal(
    isSnowSeason(december, { ...SNOWFALL_CONFIG, mode: "off" }),
    false,
  );
  // У on/off расписание не действует — ближайшей смены нет.
  assert.equal(nextSeasonFlip(july, { ...SNOWFALL_CONFIG, mode: "on" }), null);
  assert.equal(
    nextSeasonFlip(december, { ...SNOWFALL_CONFIG, mode: "off" }),
    null,
  );
});

// ------------------------------------------------------------- планировщик

test("nextSeasonFlip: до сезона — момент включения 1 декабря 00:00 МСК", () => {
  const flip = nextSeasonFlip(msk(2026, 11, 30, 22, 0), SNOWFALL_CONFIG);
  assert.equal(flip?.getTime(), msk(2026, 12, 1, 0, 0).getTime());
});

test("nextSeasonFlip: в сезоне — момент отключения 15 января 00:00 МСК", () => {
  const inDecember = nextSeasonFlip(msk(2026, 12, 5, 18, 0), SNOWFALL_CONFIG);
  assert.equal(inDecember?.getTime(), msk(2027, 1, 15, 0, 0).getTime());
  // В момент включения сам старт не считается сменой — ждём отключение.
  const atStart = nextSeasonFlip(msk(2026, 12, 1, 0, 0), SNOWFALL_CONFIG);
  assert.equal(atStart?.getTime(), msk(2027, 1, 15, 0, 0).getTime());
});

test("nextSeasonFlip: после сезона — включение в следующем году", () => {
  const after = nextSeasonFlip(msk(2027, 1, 20, 10, 0), SNOWFALL_CONFIG);
  assert.equal(after?.getTime(), msk(2027, 12, 1, 0, 0).getTime());
  const february = nextSeasonFlip(msk(2026, 2, 1, 0, 0), SNOWFALL_CONFIG);
  assert.equal(february?.getTime(), msk(2026, 12, 1, 0, 0).getTime());
});

test("задержка неотрицательна, клампится пределом setTimeout, цепочка доходит", () => {
  const delay = msUntilNextFlip(msk(2026, 11, 30, 23, 0), SNOWFALL_CONFIG);
  assert.equal(delay, 60 * 60 * 1000);
  assert.ok(delay !== null && delay >= 0);
  // Летом до включения ~9 месяцев: реальная задержка больше предела setTimeout.
  const far = msUntilNextFlip(msk(2026, 3, 1, 0, 0), SNOWFALL_CONFIG);
  assert.ok(far !== null && far > SNOWFALL_MAX_TIMEOUT_MS);
  assert.equal(clampDelay(far), SNOWFALL_MAX_TIMEOUT_MS);
  assert.equal(clampDelay(-5), 0);
  assert.equal(SNOWFALL_MAX_TIMEOUT_MS, 2 ** 31 - 1);
  // Вне режима auto расписание не действует.
  assert.equal(
    msUntilNextFlip(msk(2026, 3, 1, 0, 0), { ...SNOWFALL_CONFIG, mode: "off" }),
    null,
  );
});
