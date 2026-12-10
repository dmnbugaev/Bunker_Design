import { maskPhone } from "../../../shared/utils/account";
import { telegramSilenced } from "../../utils/telegram-silence";
import type { AuthCodePurpose, AuthCodeSendResult } from "../telegram-2fa";
import { authCodeMessage, sendTelegramAuthText } from "../telegram-2fa";
import type { StoredUser } from "../user-store";
import { MTS_EXOLVE_MIN_BALANCE, smsChannelEnabled } from "./config";
import { fetchBalance, sendSms, exolveConfigured } from "./sms/exolve";
import { finalizeSmsSend, reserveSmsSend } from "./sms/sms-otp-store";

/**
 * Каналы доставки OTP-кодов. Бизнес-логика кодов (генерация, хранение,
 * лимиты попыток) живёт в auth-code.ts и challenge-сторе и от канала не
 * зависит; канал отвечает только за доступность пользователю и доставку.
 * Новый канал (MAX, Email) = новый дескриптор в этом списке.
 */
export type OtpChannel = "telegram" | "sms";

/** Результат доставки с публичным сообщением для пользователя (русским). */
export type ChannelDeliveryResult = AuthCodeSendResult & {
  /** Понятное пользователю пояснение при неудаче (или null — общий текст). */
  message?: string;
};

export interface OtpChannelDescriptor {
  id: OtpChannel;
  /** Канал доступен этому пользователю (привязка/номер/рубильники). */
  available(user: StoredUser): boolean;
  deliver(
    user: StoredUser,
    code: string,
    purpose: AuthCodePurpose,
    /** Инъекция fetch для тестов (по образцу sendTelegramAuthText). */
    request?: typeof fetch,
  ): Promise<ChannelDeliveryResult>;
}

/** Telegram: код уходит в привязанный чат @bunker_app_bot. */
export const telegramChannel: OtpChannelDescriptor = {
  id: "telegram",
  available(user) {
    return !!user.telegramChatId;
  },
  async deliver(user, code, purpose, request) {
    return sendTelegramAuthText(
      user.telegramChatId ?? "",
      authCodeMessage(code, purpose),
      request,
    );
  },
};

/** Текст SMS-кода: один сегмент (кириллица = UCS-2, лимит 70 символов). */
export function smsCodeMessage(code: string, purpose: AuthCodePurpose): string {
  return purpose === "reset"
    ? `Бункер: ваш код сброса пароля — ${code}. Никому не сообщайте этот код`
    : `Бункер: ваш код подтверждения — ${code}. Никому не сообщайте этот код`;
}

/**
 * Русские сообщения об ошибках провайдера — без технических деталей.
 * Telegram не упоминаем: канал может быть недоступен именно у тех,
 * кто выбрал SMS, потому что Telegram у них не привязан вовсе.
 */
function smsUserMessage(kind: string): string {
  if (kind === "network")
    return "SMS не отправилось. Попробуйте ещё раз через минуту.";
  if (kind === "invalid-destination" || kind === "not-permitted")
    return "SMS на этот номер не доставляется. Попробуйте позже или обратитесь в магазин.";
  return "SMS-сервис временно недоступен. Попробуйте позже.";
}

function smsFatal(kind: string): boolean {
  return (
    kind === "auth" ||
    kind === "invalid-sender" ||
    kind === "invalid-destination" ||
    kind === "not-permitted" ||
    kind === "account"
  );
}

/**
 * Идентификатор сообщения провайдера для лога: строгая проверка по
 * allowlist-шаблону целиком — всё, что не похоже на безопасный id
 * (переводы строк, разделители, вкрапления PII), заменяется на
 * «unknown». Сырые description/messageId в журнал не попадают.
 */
function safeLogId(raw: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : "unknown";
}

/** SMS через МТС Exolve: лимиты бюджета резервируются до обращения к API. */
export const smsChannel: OtpChannelDescriptor = {
  id: "sms",
  available(user) {
    return smsChannelEnabled() && /^7\d{10}$/.test(user.phone);
  },
  async deliver(user, code, purpose, request) {
    // Тестовый рубильник проекта (TELEGRAM_SILENT=1 в e2e): к провайдеру
    // не ходим и лимиты не расходуем.
    if (telegramSilenced())
      return { delivered: false, fatal: false, silenced: true };
    if (!smsChannelEnabled())
      return {
        delivered: false,
        fatal: true,
        silenced: false,
        message: "SMS-коды отключены. Воспользуйтесь кодом из Telegram.",
      };
    // «Не настроено» — не отправка и не расход лимита: резерв не делаем.
    if (!exolveConfigured())
      return {
        delivered: false,
        fatal: false,
        silenced: false,
        message: smsUserMessage("not-configured"),
      };
    // Атомарное резервирование: проверка часового/суточного лимита и запись
    // в журнал — одна критическая секция ДО обращения к провайдеру;
    // параллельные отправки (Promise.all) лимиты не обходят.
    const reservation = await reserveSmsSend(user.phone);
    if (!reservation.ok)
      return {
        delivered: false,
        fatal: false,
        silenced: false,
        message:
          reservation.reason === "phone-hourly"
            ? "Слишком много SMS на этот номер за последний час. Попробуйте позже или используйте Telegram."
            : "Суточный лимит SMS на сайте исчерпан. Воспользуйтесь кодом из Telegram.",
      };
    // Предохранитель бюджета: при известном балансе ниже порога не платим
    // за заведомо рискованную отправку (резерв при этом уже учтён —
    // консервативно, против перебора лимитов).
    if (MTS_EXOLVE_MIN_BALANCE > 0) {
      const balance = await fetchBalance(request);
      if (balance !== null && balance < MTS_EXOLVE_MIN_BALANCE)
        return {
          delivered: false,
          fatal: true,
          silenced: false,
          message: "SMS временно недоступны. Воспользуйтесь кодом из Telegram.",
        };
    }
    const result = await sendSms(
      user.phone,
      smsCodeMessage(code, purpose),
      request,
    );
    await finalizeSmsSend(reservation.id, result.ok);
    if (result.ok) {
      // Персональных данных в логе нет: маска номера, без текста и кода.
      console.info(
        `sms-otp: код ${purpose} доставлен ${maskPhone(user.phone)} (message_id=${safeLogId(result.messageId)})`,
      );
      return { delivered: true, fatal: false, silenced: false };
    }
    // В лог — только allowlisted kind (из нашего union-типа) и маска:
    // сырой description провайдера может содержать PII и переводы строк.
    console.warn(
      `sms-otp: ошибка отправки ${maskPhone(user.phone)} kind=${result.kind}`,
    );
    return {
      delivered: false,
      fatal: smsFatal(result.kind),
      silenced: false,
      message: smsUserMessage(result.kind),
    };
  },
};

const CHANNELS: OtpChannelDescriptor[] = [telegramChannel, smsChannel];

/** Каналы, доступные пользователю; Telegram первым — он способ по умолчанию. */
export function availableChannels(user: StoredUser): OtpChannel[] {
  return CHANNELS.filter((channel) => channel.available(user)).map(
    (channel) => channel.id,
  );
}

/** Канал по умолчанию: Telegram, иначе SMS (задача: TG — основной способ). */
export function preferredChannel(user: StoredUser): OtpChannel | null {
  const channels = availableChannels(user);
  return channels[0] ?? null;
}

export function channelById(id: OtpChannel): OtpChannelDescriptor | undefined {
  return CHANNELS.find((channel) => channel.id === id);
}

/** Валидация канала из запроса клиента. */
export function resolveChannelId(raw: unknown): OtpChannel | null {
  return raw === "telegram" || raw === "sms" ? raw : null;
}
