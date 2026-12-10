import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolveDataDir } from "../utils/data-dir";
import { resolve } from "node:path";
import type { RegistrationProfile } from "../../shared/utils/account";
import type { OtpChannel } from "./otp/channels";
import {
  OTP_MAX_ATTEMPTS,
  OTP_MAX_RESENDS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
} from "./otp/config";
import { verifyAuthSecret } from "./telegram-2fa";

/**
 * Одноразовые задачи идентификации: коды входа/восстановления, ожидающие
 * привязки Telegram (кабинет) и незавершённые регистрации (deep-link).
 * В хранилище попадает только HMAC кода/токена с ключом OTP_SECRET —
 * утечка файла не даёт ни кодов, ни чужих чатов. TTL короткий; истёкшие
 * записи чистятся при каждой записи, как в session-store.
 *
 * Конкурентность: все read-modify-write операции выполняются в
 * сериализованной критической секции процесса (enqueue) — параллельные
 * verify/resend/issue не могут подтвердить один код дважды или потерять
 * запись. Ограничение: очередь процессная (один процесс Nitro на
 * инстанс); межпроцессной атомарности нет.
 */
export type AuthChallengeKind =
  "login-code" | "reset-code" | "link" | "register" | "contact";

/** Цель шаринга номера через бота (request_contact). */
export type ContactPurpose = "login" | "recover";

export interface AuthChallenge {
  id: string;
  kind: AuthChallengeKind;
  /** Для login-code/reset-code/link — пользователь, для register — null. */
  userId: string | null;
  /** Профиль незавершённой регистрации (kind === "register"). */
  profile: RegistrationProfile | null;
  /** HMAC кода (6 цифр) или токена deep-link, hex. */
  secretHash: string;
  /**
   * Канал доставки кода (login-code/reset-code). Отсутствует у записей,
   * созданных до появления SMS — они доставлялись в Telegram.
   */
  channel?: OtpChannel;
  /** Заполненный chat_id после подтверждения ботом (link/register). */
  chatId: string | null;
  /** Цель шаринга номера (kind === "contact"). */
  purpose?: ContactPurpose;
  /** Готовый кодовый челлендж после подтверждения контакта ботом. */
  resultChallengeId?: string;
  /** Текст отказа бота для показа на сайте (kind === "contact"). */
  failureMessage?: string;
  attempts: number;
  resends: number;
  lastSentAt: string | null;
  createdAt: string;
  expiresAt: number;
}

interface ChallengeFile {
  version: 1;
  challenges: AuthChallenge[];
}

const DATA_DIR = resolveDataDir("ACCOUNT_DATA_DIR", "account");
const FILE = resolve(DATA_DIR, "auth-challenges.json");

/** Код входа/восстановления действует OTP_TTL_SECONDS (по умолчанию 5 минут). */
export const CODE_TTL_MS = OTP_TTL_MS;
/** Ожидание привязки Telegram (кабинет/регистрация) — 15 минут. */
export const LINK_TTL_MS = 15 * 60 * 1000;
export const MAX_VERIFY_ATTEMPTS = OTP_MAX_ATTEMPTS;
export const MAX_RESENDS = OTP_MAX_RESENDS;
export const RESEND_COOLDOWN_MS = OTP_RESEND_COOLDOWN_MS;

let file: ChallengeFile | undefined;
// Single-flight первой загрузки: два параллельных readFile при холодном
// старте создали бы два независимых кеша, и запись в «проигравший»
// терялась бы (флак e2e: confirm deep-link не находил свежий челлендж).
let loading: Promise<ChallengeFile> | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<ChallengeFile> {
  if (file) return file;
  const pending = (loading ??= readFile(FILE, "utf8").then(
    (raw): ChallengeFile => {
      const parsed = JSON.parse(raw) as ChallengeFile;
      return Array.isArray(parsed.challenges)
        ? parsed
        : { version: 1, challenges: [] };
    },
    (): ChallengeFile => ({ version: 1, challenges: [] }),
  ));
  file = await pending;
  return file;
}

/**
 * Сериализованная критическая секция процесса: задачи выполняются
 * строго по одной, в порядке поступления. Ошибка задачи видна её
 * вызывающему и не ломает очередь.
 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  queue = result.catch(() => {});
  return result;
}

/** Запись файла БЕЗ постановки в очередь — только из критической секции. */
async function persistNow(next: ChallengeFile): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const temp = `${FILE}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
  await rename(temp, FILE);
}

/** Челлендж ещё жив (TTL не истёк). */
export function isAlive(
  challenge: AuthChallenge | undefined,
  now = Date.now(),
): challenge is AuthChallenge {
  return !!challenge && challenge.expiresAt > now;
}

async function aliveById(id: string): Promise<AuthChallenge | undefined> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  return isAlive(challenge) ? challenge : undefined;
}

/** Сборка нового кодового челленджа (внутри критической секции). */
function buildCodeChallenge(
  kind: "login-code" | "reset-code",
  userId: string,
  secretHash: string,
  options: {
    channel?: OtpChannel;
    carry?: { attempts: number; resends: number };
  },
  now: number,
): AuthChallenge {
  return {
    id: randomUUID(),
    kind,
    userId,
    profile: null,
    secretHash,
    channel: options.channel ?? "telegram",
    chatId: null,
    attempts: options.carry?.attempts ?? 0,
    resends: options.carry?.resends ?? 0,
    lastSentAt: new Date(now).toISOString(),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + CODE_TTL_MS,
  };
}

interface CodeChallengeOptions {
  channel?: OtpChannel;
  now?: number;
  carry?: { attempts: number; resends: number };
}

/**
 * Создаёт челлендж с кодом (login-code/reset-code) и гасит прежние
 * незакрытые челленджи того же вида для этого пользователя: код всегда
 * ровно один — новый код аннулирует старый, в том числе при смене канала
 * доставки. carry переносит попытки ввода и счётчик отправок, чтобы смена
 * канала не сбрасывала лимиты (защита от обхода через переключение).
 * Паузу между отправками НЕ проверяет — для потока «новая выдача»
 * используйте createCodeChallengeChecked.
 */
export async function createCodeChallenge(
  kind: "login-code" | "reset-code",
  userId: string,
  secretHash: string,
  options: CodeChallengeOptions = {},
): Promise<AuthChallenge> {
  const now = options.now ?? Date.now();
  return enqueue(async () => {
    const data = await load();
    data.challenges = data.challenges.filter(
      (item) =>
        !(item.kind === kind && item.userId === userId) && item.expiresAt > now,
    );
    const challenge = buildCodeChallenge(
      kind,
      userId,
      secretHash,
      options,
      now,
    );
    data.challenges.push(challenge);
    await persistNow(data);
    return challenge;
  });
}

export type CreateCodeChallengeResult =
  | { ok: true; challenge: AuthChallenge }
  | { ok: false; reason: "cooldown"; retryAfterMs: number };

/**
 * Выдача нового кода (поток start/login): как createCodeChallenge, но
 * с per-user+kind паузой между отправками. Пока жив прежний челлендж и
 * прошло меньше RESEND_COOLDOWN_MS — отказ с retryAfterMs: повторный
 * запуск формы не может обойти паузу, удаляя прежний челлендж (включая
 * попытку смены канала — смена делается через resend). Проверка и
 * замещение атомарны (одна критическая секция).
 */
export async function createCodeChallengeChecked(
  kind: "login-code" | "reset-code",
  userId: string,
  secretHash: string,
  options: CodeChallengeOptions = {},
): Promise<CreateCodeChallengeResult> {
  const now = options.now ?? Date.now();
  return enqueue(async () => {
    const data = await load();
    const existing = data.challenges.find(
      (item) =>
        item.kind === kind && item.userId === userId && item.expiresAt > now,
    );
    if (existing?.lastSentAt) {
      const elapsed = now - new Date(existing.lastSentAt).getTime();
      if (elapsed < RESEND_COOLDOWN_MS)
        return {
          ok: false as const,
          reason: "cooldown" as const,
          retryAfterMs: RESEND_COOLDOWN_MS - elapsed,
        };
    }
    data.challenges = data.challenges.filter(
      (item) =>
        !(item.kind === kind && item.userId === userId) && item.expiresAt > now,
    );
    const challenge = buildCodeChallenge(
      kind,
      userId,
      secretHash,
      options,
      now,
    );
    data.challenges.push(challenge);
    await persistNow(data);
    return { ok: true as const, challenge };
  });
}

/**
 * Ожидание шаринга номера через бота: браузер создаёт запрос и показывает
 * deep-link, бот после request_contact возвращает номер, сайт отправляет
 * код и привязывает результат к nonce для поллинга этим же браузером.
 */
export async function createContactChallenge(
  purpose: ContactPurpose,
  secretHash: string,
  now = Date.now(),
): Promise<AuthChallenge> {
  return enqueue(async () => {
    const data = await load();
    const nowIso = new Date(now).toISOString();
    const challenge: AuthChallenge = {
      id: randomUUID(),
      kind: "contact",
      userId: null,
      profile: null,
      secretHash,
      chatId: null,
      purpose,
      attempts: 0,
      resends: 0,
      lastSentAt: nowIso,
      createdAt: nowIso,
      expiresAt: now + LINK_TTL_MS,
    };
    data.challenges.push(challenge);
    await persistNow(data);
    return challenge;
  });
}

/** Кодовый челлендж готов (код отправлен в чат) — для поллинга браузера. */
export async function resolveContactChallenge(
  id: string,
  resultChallengeId: string,
): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge) return;
    // Первый терминал побеждает: result+failure одновременно недопустимы
    // (status выбирал бы failed при готовом коде). Поздний resolve после
    // fail игнорируется.
    if (challenge.failureMessage) return;
    challenge.resultChallengeId = resultChallengeId;
    await persistNow(data);
  });
}

/** Бот сообщил об отказе — текст для показа на сайте и завершение. */
export async function failContactChallenge(
  id: string,
  message: string,
): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge) return;
    // Успех уже зафиксирован — поздний отказ его не перекрывает.
    if (challenge.resultChallengeId) return;
    challenge.failureMessage = message.slice(0, 300);
    await persistNow(data);
  });
}

/** Идентификаторы contact-челленджей, обрабатываемых прямо сейчас (in-memory). */
const processingContacts = new Set<string>();

export type ContactCapture =
  | { status: "captured" }
  | { status: "processing" }
  | { status: "resolved"; resultChallengeId: string }
  | { status: "failed"; message: string }
  | { status: "missing" };

/**
 * Атомарный захват обработки contact-челленджа (callback бота). В одной
 * критической секции решается судьба параллельных callback: первый
 * получает "captured" и ведёт issue, остальные — "processing" (ничего не
 * отправляют и не записывают, браузер остаётся pending). Завершённый
 * челлендж возвращает прежний терминал (resolved/failed) — повторная
 * отправка невозможна, живой код не аннулируется. Маркер processing —
 * in-memory: перезапуск процесса разрешает повторную обработку (прежняя
 * не завершилась), а дублей в пределах минуты страхует cooldown выдачи.
 */
export async function captureContactChallenge(
  id: string,
): Promise<ContactCapture> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge || challenge.kind !== "contact" || !isAlive(challenge))
      return { status: "missing" as const };
    if (challenge.resultChallengeId)
      return {
        status: "resolved" as const,
        resultChallengeId: challenge.resultChallengeId,
      };
    if (challenge.failureMessage)
      return { status: "failed" as const, message: challenge.failureMessage };
    if (processingContacts.has(id)) return { status: "processing" as const };
    processingContacts.add(id);
    return { status: "captured" as const };
  });
}

/** Снятие маркера processing (после завершения обработки callback). */
export async function releaseContactProcessing(id: string): Promise<void> {
  return enqueue(async () => {
    processingContacts.delete(id);
  });
}

/** Ожидающая привязка Telegram (кабинет) или регистрация (deep-link). */
export async function createLinkChallenge(
  kind: "link" | "register",
  secretHash: string,
  options: { userId?: string; profile?: RegistrationProfile } = {},
  now = Date.now(),
): Promise<AuthChallenge> {
  return enqueue(async () => {
    const data = await load();
    const nowIso = new Date(now).toISOString();
    if (kind === "link" && options.userId) {
      // Один активный запрос привязки на пользователя.
      data.challenges = data.challenges.filter(
        (item) =>
          !(item.kind === "link" && item.userId === options.userId) &&
          item.expiresAt > now,
      );
    }
    const challenge: AuthChallenge = {
      id: randomUUID(),
      kind,
      userId: options.userId ?? null,
      profile: options.profile ?? null,
      secretHash,
      chatId: null,
      attempts: 0,
      resends: 0,
      lastSentAt: nowIso,
      createdAt: nowIso,
      expiresAt: now + LINK_TTL_MS,
    };
    data.challenges.push(challenge);
    await persistNow(data);
    return challenge;
  });
}

export async function findChallenge(
  id: string,
): Promise<AuthChallenge | undefined> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return undefined;
  return aliveById(id);
}

/** Поиск по секрету (хеш кода/токена) — путь подтверждения от бота. */
export async function findChallengeBySecret(
  kind: AuthChallengeKind,
  secretHash: string,
): Promise<AuthChallenge | undefined> {
  const data = await load();
  const challenge = data.challenges.find(
    (item) =>
      item.kind === kind &&
      item.secretHash === secretHash &&
      item.expiresAt > Date.now(),
  );
  return challenge;
}

/** Отметка неудачной попытки ввода кода. */
export async function recordVerifyAttempt(
  id: string,
): Promise<AuthChallenge | undefined> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge || !isAlive(challenge)) return undefined;
    challenge.attempts += 1;
    await persistNow(data);
    return challenge;
  });
}

/**
 * Повторная отправка кода: значение кода меняется (plaintext не хранится),
 * срок жизни челленджа продлевается от момента повторной отправки
 * (expiresAt = now + CODE_TTL_MS).
 */
export async function recordResend(
  id: string,
  secretHash: string,
  channel?: OtpChannel,
  now = Date.now(),
): Promise<AuthChallenge | undefined> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge || !isAlive(challenge, now)) return undefined;
    challenge.resends += 1;
    challenge.secretHash = secretHash;
    if (channel) challenge.channel = channel;
    challenge.lastSentAt = new Date(now).toISOString();
    challenge.expiresAt = now + CODE_TTL_MS;
    await persistNow(data);
    return challenge;
  });
}

export type ResendCodeChallengeResult =
  | { ok: true; challenge: AuthChallenge; switched: boolean }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "resends-exhausted" }
  | { ok: false; reason: "cooldown"; retryAfterMs: number };

/**
 * Атомарный повтор кодового челленджа (resend): вид, TTL, лимит повторов
 * (MAX_RESENDS) и пауза (RESEND_COOLDOWN_MS) проверяются в одной
 * критической секции вместе с обновлением челленджа — два параллельных
 * resend одного объекта не проходят оба: отправку разрешает первый,
 * второй получает cooldown/исчерпание. Тот же канал — новый код в том же
 * челлендже (expiresAt продлевается); смена канала — новый челлендж
 * взамен прежнего (код аннулирован) с переносом попыток и счётчика
 * отправок. Счётчики никогда не превышают лимиты, сквозные правила
 * сохраняются.
 */
export async function resendCodeChallenge(
  id: string,
  secretHash: string,
  options: { channel?: OtpChannel; now?: number } = {},
): Promise<ResendCodeChallengeResult> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return { ok: false, reason: "not-found" };
  const now = options.now ?? Date.now();
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (
      !challenge ||
      (challenge.kind !== "login-code" && challenge.kind !== "reset-code") ||
      !isAlive(challenge, now)
    )
      return { ok: false as const, reason: "not-found" as const };
    if (challenge.resends >= MAX_RESENDS)
      return { ok: false as const, reason: "resends-exhausted" as const };
    const elapsed = challenge.lastSentAt
      ? now - new Date(challenge.lastSentAt).getTime()
      : Infinity;
    if (elapsed < RESEND_COOLDOWN_MS)
      return {
        ok: false as const,
        reason: "cooldown" as const,
        retryAfterMs: RESEND_COOLDOWN_MS - elapsed,
      };
    const current = challenge.channel ?? "telegram";
    const target = options.channel ?? current;
    if (target === current) {
      challenge.resends += 1;
      challenge.secretHash = secretHash;
      challenge.lastSentAt = new Date(now).toISOString();
      challenge.expiresAt = now + CODE_TTL_MS;
      await persistNow(data);
      return { ok: true as const, challenge, switched: false };
    }
    // Смена канала: новый челлендж взамен (прежний код аннулирован),
    // попытки и счётчик отправок перенесены — переключение лимиты
    // не сбрасывает.
    data.challenges = data.challenges.filter(
      (item) => item.id !== id && item.expiresAt > now,
    );
    const replacement = buildCodeChallenge(
      challenge.kind,
      challenge.userId ?? "",
      secretHash,
      {
        channel: target,
        carry: { attempts: challenge.attempts, resends: challenge.resends + 1 },
      },
      now,
    );
    data.challenges.push(replacement);
    await persistNow(data);
    return { ok: true as const, challenge: replacement, switched: true };
  });
}

export type VerifyConsumeResult =
  | { status: "ok"; challenge: AuthChallenge }
  | { status: "not-found" }
  | { status: "attempts-exhausted" }
  | { status: "invalid"; challenge: AuthChallenge };

/**
 * Атомарная проверка и поглощение кода (login/verify, reset/confirm):
 * поиск, вид, TTL, счётчик попыток и HMAC-сверка выполняются в одной
 * критической секции, успешный челлендж удаляется ДО возврата — то есть
 * до любых побочных эффектов вызывающего (сессия, смена пароля).
 * Параллельные подтверждения одного кода (Promise.all) дают ровно один
 * успех; повторное использование кода невозможно — записи больше нет.
 * Неверный код учитывает попытку здесь же; при исчерпании лимита
 * челлендж гасится.
 */
export async function verifyAndConsumeCodeChallenge(
  kind: "login-code" | "reset-code",
  id: string,
  code: string,
  now = Date.now(),
): Promise<VerifyConsumeResult> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return { status: "not-found" };
  return enqueue(async () => {
    const data = await load();
    const index = data.challenges.findIndex((item) => item.id === id);
    const challenge = index >= 0 ? data.challenges[index] : undefined;
    if (!challenge || challenge.kind !== kind || !isAlive(challenge, now))
      return { status: "not-found" as const };
    if (challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
      data.challenges.splice(index, 1);
      await persistNow(data);
      return { status: "attempts-exhausted" as const };
    }
    if (!verifyAuthSecret(code, challenge.secretHash)) {
      challenge.attempts += 1;
      if (challenge.attempts >= MAX_VERIFY_ATTEMPTS)
        data.challenges.splice(index, 1);
      await persistNow(data);
      return { status: "invalid" as const, challenge };
    }
    data.challenges.splice(index, 1);
    await persistNow(data);
    return { status: "ok" as const, challenge };
  });
}

/** Успешное подтверждение: челлендж закрывается. */
export async function consumeChallenge(id: string): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const before = data.challenges.length;
    data.challenges = data.challenges.filter((item) => item.id !== id);
    if (data.challenges.length !== before) await persistNow(data);
  });
}

/**
 * Бот подтвердил deep-link: чат запоминается в челлендже. Сам челлендж
 * не закрывается — его закроет поллинг создателя (кабинет/регистрация),
 * чтобы сессия началась в том же браузере.
 */
export async function attachChatToChallenge(
  id: string,
  chatId: string,
): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge) return;
    challenge.chatId = chatId;
    await persistNow(data);
  });
}

/** Завершённая регистрация: челлендж получает id созданного пользователя. */
export async function attachUserToChallenge(
  id: string,
  userId: string,
): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const challenge = data.challenges.find((item) => item.id === id);
    if (!challenge) return;
    challenge.userId = userId;
    await persistNow(data);
  });
}

/** Живые челленджи пользователя данного вида (поллинг статуса привязки). */
export async function findLiveChallengesByUser(
  userId: string,
  kind: AuthChallengeKind,
): Promise<AuthChallenge[]> {
  const data = await load();
  return data.challenges.filter(
    (item) => item.kind === kind && item.userId === userId && isAlive(item),
  );
}

/** Удаление челленджа (отмена запроса привязки из кабинета). */
export async function deleteChallenge(id: string): Promise<void> {
  return enqueue(async () => {
    const data = await load();
    const before = data.challenges.length;
    data.challenges = data.challenges.filter((item) => item.id !== id);
    if (data.challenges.length !== before) await persistNow(data);
  });
}
