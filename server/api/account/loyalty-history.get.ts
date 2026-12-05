import { requireStoredUser } from "../../utils/session";
import { getLoyaltyHistory } from "../../services/loyalty";

const UNAVAILABLE = {
  status: "unavailable" as const,
  message: "Не удалось загрузить историю бонусов. Попробуйте позже.",
};

/**
 * Мини-история баллов личного кабинета: последние операции участника
 * из ledger «Лои». Доступ — только по своей сессии, телефон берётся
 * из хранилища пользователей, а не из параметров запроса.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");
  const user = await requireStoredUser(event);
  const history = await getLoyaltyHistory({ phone: user.phone, limit: 5 });
  if (!history.ok) {
    // «not-configured» и «unavailable» для кабинета одинаковы — честный 503.
    throw createError({
      statusCode: 503,
      statusMessage: "Loyalty unavailable",
      data: UNAVAILABLE,
    });
  }
  if (!history.items) {
    // Участника в «Лое» нет — истории тоже нет; карта оформляется в магазине.
    return { status: "unlinked" as const, items: [] };
  }
  return { status: "ok" as const, items: history.items };
});
