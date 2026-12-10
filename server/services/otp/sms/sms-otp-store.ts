import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { resolveDataDir } from "../../../utils/data-dir";
import { OTP_SMS_DAILY_LIMIT, OTP_SMS_MAX_PER_HOUR } from "../config";

/**
 * Журнал отправок SMS-кодов: запись на каждую попытку обращения к
 * провайдеру (успешную и нет). Питает три защиты: не больше N SMS на
 * номер за час (флуд/пампинг), глобальный суточный лимит сайта (бюджет)
 * и статистику доставки без персональных данных. Полный номер живёт
 * только в этом файле вне Git — как и users.json; в логи идёт маска.
 *
 * Записи старше 25 часов вычищаются при каждой записи.
 *
 * Атомарность лимитов: резервирование отправки (reserveSmsSend) — это
 * проверка лимитов И запись в журнал одной read-modify-write операцией
 * в сериализованной очереди процесса, ДО обращения к провайдеру.
 * Параллельные Promise.all не могут проскочить между проверкой и записью.
 * Ограничение: очередь процессная — межпроцессной атомарности нет
 * (один процесс Nitro на инстанс; горизонтальный шардинг потребует
 * внешний стор с транзакциями).
 */

interface SmsSendRecord {
  /** Идентификатор резервирования (для finalizeSmsSend). */
  id?: string;
  /** Момент обращения к провайдеру, epoch ms. */
  at: number;
  /** Нормализованный номер 7XXXXXXXXXX. */
  phone: string;
  /** Провайдер принял сообщение (получен message_id). */
  ok: boolean;
}

interface SmsOtpFile {
  version: 1;
  sends: SmsSendRecord[];
}

const DATA_DIR = resolveDataDir("ACCOUNT_DATA_DIR", "account");
const FILE = resolve(DATA_DIR, "sms-otp.json");

/** Записи живут 25 часов: хватает и часового окна, и календарных суток. */
const RETENTION_MS = 25 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

let file: SmsOtpFile | undefined;
// Single-flight холодной загрузки: параллельные reserve при старте не
// создают два независимых кеша (иначе запись «проигравшего» теряется).
let loading: Promise<SmsOtpFile> | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<SmsOtpFile> {
  if (file) return file;
  const pending = (loading ??= readFile(FILE, "utf8").then(
    (raw): SmsOtpFile => {
      const parsed = JSON.parse(raw) as SmsOtpFile;
      return Array.isArray(parsed.sends) ? parsed : { version: 1, sends: [] };
    },
    (): SmsOtpFile => ({ version: 1, sends: [] }),
  ));
  file = await pending;
  return file;
}

/**
 * Сериализованная критическая секция процесса: все read-modify-write
 * операции журнала выполняются по одной, в порядке поступления.
 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  // Ошибка задачи видна её вызывающему; очередь продолжается со следующей.
  queue = result.catch(() => {});
  return result;
}

async function persistNow(next: SmsOtpFile): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const temp = `${FILE}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
  await rename(temp, FILE);
}

/**
 * Календарный день записи в Саратове (UTC+4, без перехода на летнее
 * время) как число — совпадающие значения лежат в одних сутках.
 */
function saratovDay(at: number): number {
  return Math.floor((at + 4 * 60 * 60 * 1000) / 86_400_000);
}

/** Отправки конкретного номера за окно windowMs до now. */
export async function countPhoneSends(
  phone: string,
  windowMs: number,
  now = Date.now(),
): Promise<number> {
  const data = await load();
  return data.sends.filter(
    (item) => item.phone === phone && now - item.at < windowMs,
  ).length;
}

/** Все отправки сайта за текущие календарные сутки (Саратов). */
export async function countDaySends(now = Date.now()): Promise<number> {
  const data = await load();
  const day = saratovDay(now);
  return data.sends.filter((item) => saratovDay(item.at) === day).length;
}

export type SmsReservation =
  | { ok: true; id: string }
  | { ok: false; reason: "phone-hourly" | "site-daily" };

/**
 * Атомарное резервирование отправки: лимиты проверяются и запись
 * фиксируется одной критической секцией ДО вызова провайдера — параллельные
 * отправки не обходят ни часовой лимит номера, ни суточный лимит сайта.
 * Резервирование расходует лимит даже при сетевой ошибке провайдера
 * (ответ неоднозначен, SMS могла уйти); silence/not-configured сюда не
 * доходят — канал отклоняет их до резервирования.
 */
export async function reserveSmsSend(
  phone: string,
  now = Date.now(),
): Promise<SmsReservation> {
  return enqueue(async () => {
    const data = await load();
    data.sends = data.sends.filter((item) => now - item.at < RETENTION_MS);
    const hourly = data.sends.filter(
      (item) => item.phone === phone && now - item.at < HOUR_MS,
    ).length;
    if (hourly >= OTP_SMS_MAX_PER_HOUR)
      return { ok: false as const, reason: "phone-hourly" as const };
    const day = saratovDay(now);
    const daily = data.sends.filter(
      (item) => saratovDay(item.at) === day,
    ).length;
    if (daily >= OTP_SMS_DAILY_LIMIT)
      return { ok: false as const, reason: "site-daily" as const };
    const id = randomUUID();
    // Запись-резерв: ok=false до ответа провайдера (finalizeSmsSend).
    data.sends.push({ id, at: now, phone, ok: false });
    await persistNow(data);
    return { ok: true as const, id };
  });
}

/** Ответ провайдера: резерв помечается успехом/ошибкой (идемпотентно). */
export async function finalizeSmsSend(id: string, ok: boolean): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const record = data.sends.find((item) => item.id === id);
    if (!record) return;
    record.ok = ok;
    await persistNow(data);
  });
}

/** Запись попытки отправки + чистка протухших записей. */
export async function recordSmsSend(
  phone: string,
  ok: boolean,
  now = Date.now(),
): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    data.sends.push({ at: now, phone, ok });
    data.sends = data.sends.filter((item) => now - item.at < RETENTION_MS);
    await persistNow(data);
  });
}

/** Сводка для мониторинга: только счётчики, без номеров. */
export async function smsSendStats(
  now = Date.now(),
): Promise<{ hour: number; day: number; dayOk: number; dayFailed: number }> {
  const data = await load();
  const dayNumber = saratovDay(now);
  const day = data.sends.filter((item) => saratovDay(item.at) === dayNumber);
  return {
    hour: data.sends.filter((item) => now - item.at < 3_600_000).length,
    day: day.length,
    dayOk: day.filter((item) => item.ok).length,
    dayFailed: day.filter((item) => !item.ok).length,
  };
}
