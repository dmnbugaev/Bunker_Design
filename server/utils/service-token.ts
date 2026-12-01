import { timingSafeEqual } from "node:crypto";
import type { H3Event } from "h3";

/**
 * Внутренние сервисные вызовы бот → сайт (Bunker_MiniApp подтверждает
 * deep-link привязки Telegram и передаёт контакт). Секрет
 * TELEGRAM_LINK_SECRET общий для сайта и миниаппа, передаётся в заголовке
 * x-service-token, сравнение агностично по времени — по образцу
 * x-monitor-secret.
 */
export function serviceTokenValid(event: H3Event): boolean {
  const expected = process.env.TELEGRAM_LINK_SECRET?.trim() ?? "";
  const provided = getHeader(event, "x-service-token")?.trim() ?? "";
  if (!expected || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}
