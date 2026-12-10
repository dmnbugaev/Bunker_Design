import { guardJsonRequest } from "../../../utils/request-guard";
import { serviceTokenValid } from "../../../utils/service-token";
import { issueAuthCode } from "../../../utils/auth-code";
import {
  captureContactChallenge,
  failContactChallenge,
  findChallengeBySecret,
  releaseContactProcessing,
  resolveContactChallenge,
  type ContactPurpose,
} from "../../../services/auth-challenge-store";
import {
  hashAuthSecret,
  sanitizeTelegramUsername,
} from "../../../services/telegram-2fa";
import { findUserByTelegramChatId } from "../../../services/user-store";

/**
 * Внутренний вызов Bunker_MiniApp → сайт: пользователь нажал Start с
 * deep-link входа/восстановления (start=login-<nonce> / recover-<nonce>)
 * и поделился контактом (request_contact). Аккаунт определяется по
 * ПРИВЯЗАННОМУ чату — связка чат↔аккаунт установлена заранее (с паролем
 * в кабинете или при регистрации), а не по телефону: номер в Telegram
 * может отличаться от номера аккаунта (решение владельца 01.12.2026).
 * Контакт здесь — явное согласие пользователя, не ключ поиска. Код
 * уходит в этот чат; ответ всегда 200 {ok, message}. Аутентификация
 * вызова — TELEGRAM_LINK_SECRET (x-service-token).
 */
interface ContactBody {
  purpose?: unknown;
  nonce?: unknown;
  chatId?: unknown;
  phone?: unknown;
  username?: unknown;
}

export default defineEventHandler(async (event) => {
  if (!serviceTokenValid(event))
    throw createError({ statusCode: 403, statusMessage: "Forbidden" });
  const body = (await guardJsonRequest(event, 4096)) as ContactBody;
  const purpose: ContactPurpose | null =
    body.purpose === "login" || body.purpose === "recover"
      ? body.purpose
      : null;
  const nonce = typeof body.nonce === "string" ? body.nonce.trim() : "";
  const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
  // Имя/юзернейм из контакта сайту не нужны: аккаунт определяется чатом.
  sanitizeTelegramUsername(body.username);
  if (
    !purpose ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) ||
    !/^\d{1,13}$/.test(chatId)
  )
    return {
      ok: false,
      message: "Не понял запрос — начните заново на сайте.",
    };
  const challenge = await findChallengeBySecret(
    "contact",
    hashAuthSecret(nonce),
  );
  if (!challenge || challenge.purpose !== purpose)
    return {
      ok: false,
      message: "Ссылка устарела — начните заново на сайте.",
    };

  const fail = async (message: string) => {
    await failContactChallenge(challenge.id, message);
    return { ok: false, message };
  };

  const sentMessage =
    purpose === "login"
      ? "Код входа отправлен в этот чат — введите его на сайте."
      : "Код сброса пароля отправлен в этот чат — введите его и новый пароль на сайте.";

  // Атомарный захват обработки: параллельные callback бота (ретрай
  // Telegram, двойное нажатие) не запускают вторую выдачу. Завершённый
  // челлендж возвращает прежний результат — живой код не аннулируется;
  // обрабатываемый сейчас — мягкий отказ без записи failure (браузер
  // остаётся pending и дождётся результата первого callback).
  const capture = await captureContactChallenge(challenge.id);
  if (capture.status === "resolved") return { ok: true, message: sentMessage };
  if (capture.status === "failed")
    return { ok: false, message: capture.message };
  if (capture.status === "processing")
    return {
      ok: false,
      message: "Запрос уже обрабатывается — дождитесь кода в этом чате.",
    };
  if (capture.status === "missing")
    return {
      ok: false,
      message: "Ссылка устарела — начните заново на сайте.",
    };

  try {
    const user = await findUserByTelegramChatId(chatId);
    if (!user)
      return await fail(
        purpose === "recover"
          ? "Восстановить пароль нельзя: этот чат не привязан к аккаунту Бункера. Обратитесь в магазин Бункер."
          : "Этот чат не привязан к аккаунту Бункера. Сначала привяжите Telegram в личном кабинете (вход по паролю).",
      );

    if (purpose === "recover" && user.passwordHash == null)
      return await fail(
        "У этого аккаунта пароль не установлен — войдите кодом на странице входа.",
      );

    const issued = await issueAuthCode(
      purpose === "login" ? "login-code" : "reset-code",
      user,
      purpose === "login" ? "login" : "reset",
      // Код уходит в чат, из которого пришло подтверждение контакта.
      "telegram",
    );
    if (!issued.ok)
      return await fail(
        issued.reason === "cooldown"
          ? "Код уже отправлен недавно — подождите минуту и начните заново на сайте."
          : "Не удалось отправить код — начните заново на сайте.",
      );
    // Браузер переводится в ready только при реальной доставке (или явном
    // тестовом silence в e2e): «отправлен» при недоставленном коде — ложь,
    // пользователь бы завис на экране ввода.
    if (!issued.delivered && !issued.silenced)
      return await fail(
        issued.message ??
          "Не удалось отправить код в этот чат — начните заново на сайте.",
      );
    await resolveContactChallenge(challenge.id, issued.challengeId);
    return {
      ok: true,
      delivered: issued.delivered,
      message: sentMessage,
    };
  } finally {
    await releaseContactProcessing(challenge.id);
  }
});
