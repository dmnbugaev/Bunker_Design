import { requireStoredUser } from "../../utils/session";
import { getLoyaltySummary } from "../../services/loyalty";
import { TELEGRAM_BOT_USERNAME } from "../../services/telegram-2fa";

const UNAVAILABLE = {
  status: "unavailable" as const,
  message: "Не удалось загрузить информацию о бонусах. Попробуйте позже.",
};

export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");
  const user = await requireStoredUser(event);
  // «Лоя» резолвит участника по телефону сети; карту могли оформить в
  // магазине уже после регистрации — отдельной привязки на сайте нет.
  const loyalty = await getLoyaltySummary({ phone: user.phone });
  if (!loyalty.ok) {
    // «not-configured» и «unavailable» для кабинета одинаковы — честный 503.
    throw createError({
      statusCode: 503,
      statusMessage: "Loyalty unavailable",
      data: UNAVAILABLE,
    });
  }
  if (!loyalty.summary) {
    // Участника в «Лое» нет: карту клиент создаёт сам в боте сети
    // («Карта Лоя» → «Поделиться номером»), сайт карт не заводит —
    // «Лоя» остаётся источником истины.
    return {
      status: "unlinked" as const,
      cardBotUrl: `https://t.me/${TELEGRAM_BOT_USERNAME}`,
      message:
        "Бонусная карта пока не привязана. Карта создаётся в боте: раздел «Карта Лоя» → «Поделиться номером» — после этого баланс появится здесь автоматически.",
    };
  }
  const { terms, ...rest } = loyalty.summary;
  return {
    status: "ok" as const,
    counterpartyName: rest.memberName,
    balance: rest.balance,
    enrolled: rest.enrolled,
    ...(rest.accountStatus ? { accountStatus: rest.accountStatus } : {}),
    ...(rest.memberStatus ? { memberStatus: rest.memberStatus } : {}),
    ...(rest.tierKey ? { tierKey: rest.tierKey } : {}),
    ...(rest.loyaltyLevel ? { loyaltyLevel: rest.loyaltyLevel } : {}),
    ...(typeof rest.cashbackPercent === "number"
      ? {
          cashbackPercent: rest.cashbackPercent,
          nextStepProgress: rest.nextStepProgress ?? null,
        }
      : {}),
    ...(rest.expiring ? { expiring: rest.expiring } : {}),
    ...(terms
      ? {
          program: {
            name: terms.name,
            earnRateRoublesToPoint: terms.earnRateRoublesToPoint,
            spendRatePointsToRouble: terms.spendRatePointsToRouble,
            maxPaidRatePercents: terms.maxPaidRatePercents,
            earnWhileRedeeming: terms.earnWhileRedeeming,
          },
        }
      : {}),
  };
});
