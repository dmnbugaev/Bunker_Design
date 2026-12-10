import {
  fixedTestAuthCode,
  generateAuthCode,
  hashAuthSecret,
  type AuthCodePurpose,
} from "../services/telegram-2fa";
import {
  createCodeChallengeChecked,
  resendCodeChallenge,
  type AuthChallenge,
} from "../services/auth-challenge-store";

/** Кодовый челлендж (kind сужен: пересылать можно только коды). */
export type CodeChallenge = AuthChallenge & {
  kind: "login-code" | "reset-code";
};
import type { StoredUser } from "../services/user-store";
import {
  availableChannels,
  channelById,
  preferredChannel,
  type OtpChannel,
} from "../services/otp/channels";

/**
 * Центральное управление одноразовыми кодами (OtpService). Генерация,
 * хранение, лимиты и аннулирование не зависят от канала доставки; канал
 * (Telegram/SMS) выбирается здесь и отвечает только за доставку. Ключевые
 * инварианты:
 *  — в хранилище только HMAC кода (OTP_SECRET), сам код живёт в момент
 *    отправки;
 *  — на пользователя и вид челленджа жив ровно один код: новая выдача
 *    аннулирует прежнюю, смена канала — тоже;
 *  — попытки ввода и отправки сквозные: смена канала не сбрасывает лимиты;
 *  — пауза между отправками действует и на повторный запуск формы:
 *    удаление прежнего челленджа cooldown не обнуляет;
 *  — явно запрошенный, но недоступный канал — ошибка, а не молчаливый
 *    fallback; fallback на канал по умолчанию — только без явного выбора;
 *  — неудачная доставка челлендж не закрывает — повтор делает пользователь.
 */
export interface IssuedAuthCode {
  challengeId: string;
  delivered: boolean;
  fatal: boolean;
  /** true в e2e/тестах (TELEGRAM_SILENT=1): отправка заглушена. */
  silenced: boolean;
  /** Канал, через который ушла (или пыталась уйти) отправка. */
  channel: OtpChannel;
  /** Понятное пользователю пояснение при неудачной доставке. */
  message?: string;
}

export type IssueAuthCodeFailure =
  | { ok: false; reason: "channel-unavailable" }
  | { ok: false; reason: "cooldown"; retryAfterMs: number };

export type IssueAuthCodeResult =
  IssueAuthCodeFailure | (IssuedAuthCode & { ok: true });

/**
 * Выдача кода (новый запуск формы): channel по умолчанию — Telegram,
 * если он привязан. Явно запрошенный недоступный канал отклоняется до
 * создания челленджа. Между отправками — per-user+kind пауза
 * (RESEND_COOLDOWN_MS), проверяемая атомарно с созданием челленджа.
 */
export async function issueAuthCode(
  kind: "login-code" | "reset-code",
  user: StoredUser,
  purpose: AuthCodePurpose,
  channel?: OtpChannel,
): Promise<IssueAuthCodeResult> {
  // Явный выбор недоступного канала — ошибка, а не подмена каналом
  // по умолчанию: иначе пользователь ждёт SMS, а код ушёл в чат.
  if (channel && !channelById(channel)?.available(user))
    return { ok: false, reason: "channel-unavailable" };
  const target = channel ?? preferredChannel(user) ?? "telegram";
  const code = fixedTestAuthCode() ?? generateAuthCode();
  const created = await createCodeChallengeChecked(
    kind,
    user.id,
    hashAuthSecret(code),
    { channel: target },
  );
  if (!created.ok) return created;
  const send = await channelById(target)!.deliver(user, code, purpose);
  return {
    ok: true,
    challengeId: created.challenge.id,
    delivered: send.delivered,
    fatal: send.fatal,
    silenced: send.silenced,
    channel: target,
    message: send.message,
  };
}

export type ResendFailure =
  | { ok: false; reason: "channel-unavailable" }
  | { ok: false; reason: "resends-exhausted" }
  | { ok: false; reason: "cooldown"; retryAfterMs: number };

export type ResendAuthCodeResult =
  ResendFailure | (IssuedAuthCode & { ok: true; switched: boolean });

/**
 * Повторная отправка/смена канала по живому челленджу. Проверки лимитов
 * (MAX_RESENDS, cooldown) и замещение кода — одна атомарная операция
 * стора (resendCodeChallenge): параллельные resend одного объекта не
 * проходят оба. Смена канала создаёт новый челлендж (прежний код
 * аннулируется) с переносом попыток и счётчика отправок; тот же канал —
 * новый код в том же челлендже. Значение кода меняется всегда: plaintext
 * в хранилище не живёт. Явно запрошенный недоступный канал отклоняется
 * до любых изменений.
 */
export async function resendAuthCode(
  challenge: CodeChallenge,
  user: StoredUser,
  purpose: AuthCodePurpose,
  channel?: OtpChannel,
): Promise<ResendAuthCodeResult> {
  // Явно запрошенный недоступный канал — ошибка без изменений челленджа;
  // без явного выбора продолжаем текущим каналом.
  if (channel && !channelById(channel)?.available(user))
    return { ok: false, reason: "channel-unavailable" };
  const code = fixedTestAuthCode() ?? generateAuthCode();
  // Сначала атомарно фиксируем новый код и счётчики, потом доставляем:
  // даже при упавшей отправке cooldown уже действует — кнопкой «отправить
  // ещё раз» нельзя заспамить канал доставки.
  const updated = await resendCodeChallenge(
    challenge.id,
    hashAuthSecret(code),
    { channel },
  );
  if (!updated.ok) {
    // Челлендж истёк/замещён между чтением и записью — для клиента это
    // тот же «способ недоступен, начните заново», что и раньше.
    if (updated.reason === "not-found")
      return { ok: false, reason: "channel-unavailable" };
    return updated;
  }
  const target = updated.challenge.channel ?? "telegram";
  const send = await channelById(target)!.deliver(user, code, purpose);
  return {
    ok: true,
    switched: updated.switched,
    challengeId: updated.challenge.id,
    delivered: send.delivered,
    fatal: send.fatal,
    silenced: send.silenced,
    channel: target,
    message: send.message,
  };
}

/** Каналы, доступные пользователю (Telegram первым — способ по умолчанию). */
export function otpChannelsFor(user: StoredUser): OtpChannel[] {
  return availableChannels(user);
}
