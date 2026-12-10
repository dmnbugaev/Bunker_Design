import { maskPhone, normalizePhone } from "../../../../shared/utils/account";
import { allowResetStart } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { issueAuthCode, otpChannelsFor } from "../../../utils/auth-code";
import { resolveChannelId, smsChannel } from "../../../services/otp/channels";
import { findUserByPhone } from "../../../services/user-store";

/**
 * «Забыл пароль», шаг 1: код восстановления уходит в привязанный
 * Telegram (решение владельца 30.11.2026 — привязывать Telegram из
 * восстановления нельзя: чат не доказывает владение номером), а если
 * чата нет — по SMS на номер аккаунта: владение номером SMS как раз
 * доказывает. После подтверждения кода 2FA включается автоматически.
 * Неизвестный номер получает тот же отказ, что и аккаунт без каналов —
 * существование номера не раскрывается.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 4096)) as {
    phone?: unknown;
    channel?: unknown;
  };
  const phone = normalizePhone(
    typeof body.phone === "string" ? body.phone : "",
  );
  const channel = resolveChannelId(body.channel);
  if (!phone)
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: {
        errors: { phone: "Укажите телефон в формате +7 (999) 123-45-67." },
      },
    });
  if (!allowResetStart(getRequestIP(event) ?? "unknown", phone)) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const user = await findUserByPhone(phone);
  // SMS-восстановление доступно любому аккаунту с валидным номером;
  // Telegram — только с привязанным чатом.
  const recoveryPossible =
    !!user && (!!user.telegramChatId || smsChannel.available(user));
  if (!recoveryPossible)
    // Один ответ и для неизвестного номера, и для аккаунта без каналов.
    throw createError({
      statusCode: 422,
      statusMessage: "Recovery unavailable",
      data: {
        message:
          "Восстановить пароль по коду нельзя: к этому номеру не привязан Telegram, а SMS-коды недоступны. Обратитесь в магазин Бункер — сотрудники восстановят доступ по документу.",
      },
    });
  if (user!.passwordHash == null)
    throw createError({
      statusCode: 422,
      statusMessage: "Recovery unavailable",
      data: {
        message:
          "У этого аккаунта пароль не установлен. Войдите кодом на странице входа.",
      },
    });
  const issued = await issueAuthCode(
    "reset-code",
    user!,
    "reset",
    channel ?? undefined,
  );
  if (!issued.ok) {
    if (issued.reason === "cooldown") {
      setResponseHeader(
        event,
        "Retry-After",
        Math.ceil(issued.retryAfterMs / 1000),
      );
      throw createError({
        statusCode: 429,
        statusMessage: "Cooldown",
        data: { message: "Повтор будет доступен через минуту." },
      });
    }
    throw createError({
      statusCode: 422,
      statusMessage: "Channel unavailable",
      data: {
        message: "Этот способ получения кода недоступен. Выберите другой.",
      },
    });
  }
  return {
    challengeId: issued.challengeId,
    delivered: issued.delivered,
    fatal: issued.fatal,
    silenced: issued.silenced,
    channel: issued.channel,
    message: issued.message,
    channels: otpChannelsFor(user!),
    phoneMasked: maskPhone(user!.phone),
  };
});
