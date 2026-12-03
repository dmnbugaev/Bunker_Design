/**
 * Сезонный снегопад — общий конфиг и логика сезона.
 *
 * Модуль не зависит от окружения (только Intl, без window/document):
 * один и тот же код работает на клиенте и в unit-тестах (node --test
 * + jiti). Расписание ежегодное и «вечное»: включение 1 декабря в 00:00,
 * отключение 15 января в 00:00 (последний день работы — 14 января),
 * всегда по Europe/Moscow, независимо от часового пояса посетителя.
 * Решение принимается по текущей дате во время работы сайта, а не на
 * сборке: сезонное состояние не зависит от даты последнего деплоя.
 */

export type SnowfallMode = "auto" | "on" | "off";

export interface SnowfallLayerConfig {
  /** Число частиц слоя: desktop — широкие экраны, mobile — узкие. */
  count: { desktop: number; mobile: number };
  /** Диапазон размера снежинки, CSS px по большей стороне. */
  size: [number, number];
  /** Диапазон прозрачности отрисовки частицы. */
  opacity: [number, number];
  /** Диапазон скорости падения, px/с. */
  speed: [number, number];
  /** Амплитуда бокового покачивания, px (у частицы свой случайный множитель). */
  sway: number;
  /** Диапазон угловой скорости вращения, рад/с (знак — направление). */
  spin: [number, number];
}

export interface SnowfallConfig {
  /** auto — по ежегодному расписанию; on/off — принудительно
   * (предпросмотр вне сезона / полное отключение). */
  mode: SnowfallMode;
  timeZone: string;
  season: {
    /** Включение: 1 декабря 00:00 по timeZone. */
    startMonth: number;
    startDay: number;
    /** Отключение: 15 января 00:00 по timeZone. */
    endMonth: number;
    endDay: number;
  };
  /** Экраны уже этой ширины (px) обслуживаются мобильной плотностью. */
  mobileMaxWidth: number;
  /** На мобильных размеры снежинок умножаются на этот коэффициент. */
  mobileScale: number;
  /** Верхняя граница devicePixelRatio для бэкбуфера canvas. */
  maxPixelRatio: number;
  /** Слои сзади наперёд: дальний, средний, передний. */
  layers: [SnowfallLayerConfig, SnowfallLayerConfig, SnowfallLayerConfig];
  /** Вариантов картинок снежинок в public/images/snowfall/. */
  imageCount: number;
}

export const SNOWFALL_CONFIG: SnowfallConfig = {
  mode: "auto",
  timeZone: "Europe/Moscow",
  season: { startMonth: 12, startDay: 1, endMonth: 1, endDay: 15 },
  mobileMaxWidth: 768,
  mobileScale: 0.75,
  maxPixelRatio: 2,
  layers: [
    // Дальний: мелкие, полупрозрачные, медленные.
    {
      count: { desktop: 64, mobile: 30 },
      size: [7, 15],
      opacity: [0.3, 0.58],
      speed: [10, 22],
      sway: 6,
      spin: [-0.4, 0.4],
    },
    // Средний: заметные, разноскоростные, с явным покачиванием.
    {
      count: { desktop: 44, mobile: 20 },
      size: [16, 34],
      opacity: [0.55, 0.95],
      speed: [26, 52],
      sway: 14,
      spin: [-0.7, 0.7],
    },
    // Передний: редкие крупные полупрозрачные «хлопья».
    {
      count: { desktop: 8, mobile: 3 },
      size: [48, 92],
      opacity: [0.17, 0.34],
      speed: [16, 34],
      sway: 10,
      spin: [-0.25, 0.25],
    },
  ],
  imageCount: 6,
};

/** setTimeout принимает задержку не больше 2^31-1 мс (≈24,8 суток). */
export const SNOWFALL_MAX_TIMEOUT_MS = 2 ** 31 - 1;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

// Форматтеры по зонам кешируются: создание Intl.DateTimeFormat — дорогая
// операция, а вызовов немного (проверка сезона и планировщик).
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    zoneFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Части настенных часов даты в заданной таймзоне. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = zoneFormatter(timeZone).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
  };
}

/** Ключ «момент в году» без года: (месяц, день, час, минута) → число. */
function minuteKey(
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  return ((month * 100 + day) * 100 + hour) * 100 + minute;
}

/** Ключ настенного времени с годом — для порядка границ между собой. */
function wallKey(parts: ZonedParts): number {
  return (
    parts.year * 1e10 +
    minuteKey(parts.month, parts.day, parts.hour, parts.minute)
  );
}

/** Настенное время в зоне → момент (мс эпохи), без внешних библиотек.
 * Начальное приближение «как будто это UTC», затем до трёх коррекций по
 * фактическому смещению зоны из Intl (сходится и для фиксированных зон,
 * и для DST-сдвигов; Москва — круглогодичные UTC+3). */
export function zonedWallToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  let guess = Date.UTC(year, month - 1, day, hour, minute);
  for (let step = 0; step < 3; step += 1) {
    const actual = zonedParts(new Date(guess), timeZone);
    const drift =
      Date.UTC(year, month - 1, day, hour, minute) -
      Date.UTC(
        actual.year,
        actual.month - 1,
        actual.day,
        actual.hour,
        actual.minute,
      );
    if (drift === 0) break;
    guess += drift;
  }
  return guess;
}

/** Сезон активен в данной зоне (без учёта mode — только расписание). */
function seasonActiveBySchedule(date: Date, config: SnowfallConfig): boolean {
  const { month, day, hour, minute } = zonedParts(date, config.timeZone);
  const now = minuteKey(month, day, hour, minute);
  const start = minuteKey(
    config.season.startMonth,
    config.season.startDay,
    0,
    0,
  );
  const end = minuteKey(config.season.endMonth, config.season.endDay, 0, 0);
  // Сезон через Новый год (декабрь → январь): start > end. Активен с
  // включения (>= start) до отключения (< end): 14 января 23:59 ещё снег,
  // 15 января 00:00 — уже нет.
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

/** Включён ли снегопад в этот момент: режим конфига + ежегодное расписание. */
export function isSnowSeason(date: Date, config: SnowfallConfig): boolean {
  if (config.mode === "on") return true;
  if (config.mode === "off") return false;
  return seasonActiveBySchedule(date, config);
}

/** Ближайшая смена состояния сезона (момент включения ИЛИ отключения) после
 * переданного момента; null — расписание не действует (режимы on/off). */
export function nextSeasonFlip(
  date: Date,
  config: SnowfallConfig,
): Date | null {
  if (config.mode !== "auto") return null;
  const now = zonedParts(date, config.timeZone);
  const nowWall = wallKey(now);
  const boundaries: Array<{ month: number; day: number }> = [
    { month: config.season.startMonth, day: config.season.startDay },
    { month: config.season.endMonth, day: config.season.endDay },
  ];
  let best: number | null = null;
  for (const boundary of boundaries) {
    // Первый год, в котором эта граница ещё впереди по настенным часам.
    for (let year = now.year; year <= now.year + 1; year += 1) {
      const wall = wallKey({
        ...now,
        year,
        hour: 0,
        minute: 0,
        month: boundary.month,
        day: boundary.day,
      });
      if (wall <= nowWall) continue;
      const at = zonedWallToUtc(
        year,
        boundary.month,
        boundary.day,
        0,
        0,
        config.timeZone,
      );
      if (best === null || at < best) best = at;
      break;
    }
  }
  return best === null ? null : new Date(best);
}

/** Миллисекунд до ближайшей смены сезона; null — расписание не действует. */
export function msUntilNextFlip(
  date: Date,
  config: SnowfallConfig,
): number | null {
  const flip = nextSeasonFlip(date, config);
  if (flip === null) return null;
  return Math.max(0, flip.getTime() - date.getTime());
}

/** Задержка, безопасная для setTimeout: далёкие даты (за пределом 2^31-1 мс)
 * обрезаются — потребитель перезапускает таймер после каждого срабатывания,
 * поэтому цепочка всё равно доходит до нужного момента. */
export function clampDelay(ms: number): number {
  return Math.min(Math.max(0, ms), SNOWFALL_MAX_TIMEOUT_MS);
}
