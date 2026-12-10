import { toSessionUser } from "../../../../shared/utils/account";
import { allowCodeVerify } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { startSession } from "../../../utils/session";
import { verifyAndConsumeCodeChallenge } from "../../../services/auth-challenge-store";
import { findUserById } from "../../../services/user-store";

/**
 * Второй шаг входа: проверка кода из Telegram или SMS (2FA парольного
 * входа или единственный фактор passwordless-аккаунта). Проверка и
 * поглощение челленджа атомарны (verifyAndConsumeCodeChallenge): код
 * нельзя подтвердить дважды параллельными запросами. На успех — сессия.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as {
    challengeId?: unknown;
    code?: unknown;
  };
  const challengeId =
    typeof body.challengeId === "string" ? body.challengeId : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code))
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: { errors: { code: "Код — шесть цифр." } },
    });
  if (!allowCodeVerify(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const result = await verifyAndConsumeCodeChallenge(
    "login-code",
    challengeId,
    code,
  );
  if (result.status === "not-found")
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Код не найден или устарел. Начните вход заново.",
      },
    });
  if (result.status === "attempts-exhausted")
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Слишком много неверных попыток. Начните вход заново.",
      },
    });
  if (result.status === "invalid")
    throw createError({
      statusCode: 401,
      statusMessage: "Invalid code",
      data: {
        message:
          (result.challenge.channel ?? "telegram") === "sms"
            ? "Неверный код. Проверьте SMS-сообщение на телефоне."
            : "Неверный код. Проверьте чат с ботом @bunker_app_bot.",
      },
    });
  // Челлендж уже поглощён (до побочных эффектов) — сессия ниже единственная.
  const user = result.challenge.userId
    ? await findUserById(result.challenge.userId)
    : undefined;
  if (!user)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: { message: "Код не найден или устарел. Начните вход заново." },
    });
  await startSession(event, user.id);
  return { status: "ok", user: toSessionUser(user) };
});
