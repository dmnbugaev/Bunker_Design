/**
 * Бонусная программа «Лоя» — чтение баланса и правил (без записей).
 * Заменила бонусы «МойСклад» (bonusPoints) в декабре 2026.
 *
 * Баланс личного кабинета читается из
 * GET /v1/integrations/website/balance?tenantSlug=bunker&phone=… на
 * LOYALTY_API_URL (по умолчанию https://loyalty.бункер-табак.рф);
 * авторизация — сервис-токен сети LOYALTY_API_TOKEN (совпадает с
 * WEBSITE_API_TOKEN_BUNKER в .env «Лои») в заголовке X-Service-Token,
 * только server-side. Начисление и списание выполняет персонал в магазине
 * (РМК «Лои», коды подтверждения): сайт не создаёт бонусные операции и не
 * списывает баллы дистанционно — модель не нарушает запрет дистанционной
 * продажи (15-ФЗ ст. 19). Термины программы приходят из ответа «Лои»
 * (tenants.settings.programTerms сети).
 */

const REQUEST_TIMEOUT_MS = 8000;
const TENANT_SLUG = "bunker";

export interface ProgramTerms {
  name: string;
  /** Курс начисления: столько рублей покупки = 1 балл. */
  earnRateRoublesToPoint: number;
  /** Курс списания: столько баллов = 1 рубль скидки. */
  spendRatePointsToRouble: number;
  /** Максимальная доля покупки, оплачиваемая баллами, в процентах. */
  maxPaidRatePercents: number;
  /** Разрешено одновременное начисление и списание. */
  earnWhileRedeeming: boolean;
}

export interface LoyaltySummary {
  /** Имя участника («Фамилия Имя») — показывается в кабинете. */
  memberName: string;
  /** Баланс бонусных баллов. */
  balance: number;
  /** Участник сети всегда участвует в программе. */
  enrolled: boolean;
  terms: ProgramTerms | null;
}

export function isLoyaltyConfigured(): boolean {
  return Boolean(process.env.LOYALTY_API_TOKEN?.trim());
}

/**
 * Фикстурный режим e2e-тестов (MOYSKLAD_SNAPSHOT_PATH — исторический флаг
 * e2e-конфигурации): реальные запросы к «Лое» не выполняются, бонусы
 * отвечают детерминированными тестовыми данными. В production без этой
 * переменной ветка недостижима — фиктивных балансов не бывает.
 */
export function isFixtureMode(): boolean {
  return Boolean(process.env.MOYSKLAD_SNAPSHOT_PATH);
}

const FIXTURE_TERMS: ProgramTerms = {
  name: "Тестовая бонусная программа",
  earnRateRoublesToPoint: 50,
  spendRatePointsToRouble: 1,
  maxPaidRatePercents: 50,
  earnWhileRedeeming: false,
};

/** Телефон e2e-пользователя с предустановленным тестовым балансом. */
const FIXTURE_BONUS_PHONE = "79000000001";
const FIXTURE_BONUS_BALANCE = 500;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface LoyaBalanceResponse {
  balancePoints?: number;
  member?: { firstName?: string | null; lastName?: string | null } | null;
  program?: ProgramTerms | null;
}

function apiUrl(): string {
  return (process.env.LOYALTY_API_URL || "https://loyalty.бункер-табак.рф")
    .trim()
    .replace(/\/+$/, "");
}

/** Технический лог без токенов и телефонов. */
function logFailure(context: string, error: unknown) {
  console.error(
    `Loya ${context} failed:`,
    error instanceof Error ? error.message : "unknown error",
  );
}

/**
 * Бонусный профиль покупателя: баланс участника сети и термины программы.
 * Участника нет в «Лое» → ok:true, summary:null (карта оформляется в
 * магазине); сетевые проблемы → unavailable.
 */
export async function getLoyaltySummary(input: {
  phone: string;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true; summary: LoyaltySummary | null }
  | { ok: false; reason: "not-configured" | "unavailable" }
> {
  if (isFixtureMode()) {
    if (input.phone !== FIXTURE_BONUS_PHONE) return { ok: true, summary: null };
    return {
      ok: true,
      summary: {
        memberName: "Тестовый покупатель",
        balance: FIXTURE_BONUS_BALANCE,
        enrolled: true,
        terms: FIXTURE_TERMS,
      },
    };
  }
  const token = process.env.LOYALTY_API_TOKEN?.trim();
  if (!token) return { ok: false, reason: "not-configured" };
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(
      `${apiUrl()}/v1/integrations/website/balance?tenantSlug=${TENANT_SLUG}&phone=${encodeURIComponent(input.phone)}`,
      {
        headers: { "X-Service-Token": token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (response.status === 404) return { ok: true, summary: null };
    if (!response.ok) throw new Error(`HTTP ${response.status} from balance`);
    const body = (await response.json()) as LoyaBalanceResponse;
    const names = [body.member?.lastName, body.member?.firstName]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean);
    return {
      ok: true,
      summary: {
        memberName: names.join(" "),
        balance: Math.trunc(Number(body.balancePoints ?? 0)) || 0,
        enrolled: true,
        terms: body.program ?? null,
      },
    };
  } catch (error) {
    logFailure("balance fetch", error);
    return { ok: false, reason: "unavailable" };
  }
}
