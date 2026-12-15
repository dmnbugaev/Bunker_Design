/**
 * Бонусная программа «Лоя» — чтение баланса, прогресса и истории (без записей).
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

/** Ближайшее сгорание баллов (первый месяц с ненулевым остатком). */
export interface ExpiringPoints {
  points: number;
  /** ISO-дата сгорания. */
  expiresAt: string;
}

export interface LoyaltySummary {
  /** Имя участника («Фамилия Имя») — показывается в кабинете. */
  memberName: string;
  /** Баланс бонусных баллов. */
  balance: number;
  /** Участник сети всегда участвует в программе. */
  enrolled: boolean;
  terms: ProgramTerms | null;
  /** Статус счёта в «Лое» (active/…). */
  accountStatus?: string;
  /** Статус участника (active/blocked). */
  memberStatus?: string;
  /** Ключ тира («friend»/«insider»/«boss») — для лестницы статусов. */
  tierKey?: string;
  /** Название тира («Друг»/«Свой»/«Босс»). */
  loyaltyLevel?: string;
  /** Личный кешбэк текущего месяца, целые проценты. */
  cashbackPercent?: number;
  /** Прогресс до следующей ступени +1% (0..1); null — уже максимум. */
  nextStepProgress?: number | null;
  /** Ближайшее сгорание баллов, если есть активные лоты с дедлайном. */
  expiring?: ExpiringPoints;
}

/** Одна операция по баллам из ledger «Лои» (для мини-истории в ЛК). */
export interface LoyaltyHistoryItem {
  id: string;
  /** accrual | redemption | refund | adjustment | expire | import_opening. */
  entryType: string;
  /** Знаковая дельта баллов. */
  points: number;
  balanceAfter: number;
  createdAt: string;
  reason: string | null;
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

const FIXTURE_SUMMARY: LoyaltySummary = {
  memberName: "Тестовый покупатель",
  balance: FIXTURE_BONUS_BALANCE,
  enrolled: true,
  terms: FIXTURE_TERMS,
  accountStatus: "active",
  memberStatus: "active",
  tierKey: "insider",
  loyaltyLevel: "Свой",
  cashbackPercent: 5,
  nextStepProgress: 0.4,
  expiring: { points: 120, expiresAt: "2027-01-01T00:00:00.000Z" },
};

const FIXTURE_HISTORY: LoyaltyHistoryItem[] = [
  {
    id: "fixture-1",
    entryType: "accrual",
    points: 150,
    balanceAfter: 500,
    createdAt: "2026-12-01T10:00:00.000Z",
    reason: null,
  },
  {
    id: "fixture-2",
    entryType: "redemption",
    points: -200,
    balanceAfter: 350,
    createdAt: "2026-11-28T10:00:00.000Z",
    reason: null,
  },
];

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface LoyaBalanceResponse {
  balancePoints?: number;
  status?: string;
  memberStatus?: string;
  member?: { firstName?: string | null; lastName?: string | null } | null;
  progress?: {
    tier?: { key?: string; name?: string } | null;
    cashback?: { percent?: number; nextStepProgress?: number | null } | null;
    expiry?: Array<{
      earnedPeriod?: string;
      points?: number;
      expiresAt?: string;
    }>;
  };
  program?: ProgramTerms | null;
}

interface LoyaHistoryResponse {
  items?: Array<{
    id?: string;
    entryType?: string;
    points?: number;
    balanceAfter?: number;
    createdAt?: string;
    reason?: string | null;
  }>;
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

/** Ближайший месяц сгорания: первый в отсортированном «Лоей» списке. */
function nearestExpiry(
  expiry: NonNullable<LoyaBalanceResponse["progress"]>["expiry"],
): ExpiringPoints | undefined {
  const first = (expiry ?? [])[0];
  const points = Number(first?.points ?? 0);
  if (!first?.expiresAt || points <= 0) return undefined;
  return { points, expiresAt: first.expiresAt };
}

/**
 * Бонусный профиль покупателя: баланс участника сети, прогресс клуба и
 * термины программы. Участника нет в «Лое» → ok:true, summary:null (карта
 * создаётся клиентом в боте сети); сетевые проблемы → unavailable.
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
    return { ok: true, summary: { ...FIXTURE_SUMMARY } };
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
    const summary: LoyaltySummary = {
      memberName: names.join(" "),
      balance: Math.trunc(Number(body.balancePoints ?? 0)) || 0,
      enrolled: true,
      terms: body.program ?? null,
    };
    if (typeof body.status === "string" && body.status)
      summary.accountStatus = body.status;
    if (typeof body.memberStatus === "string" && body.memberStatus)
      summary.memberStatus = body.memberStatus;
    const tier = body.progress?.tier;
    if (typeof tier?.key === "string" && tier.key) summary.tierKey = tier.key;
    if (typeof tier?.name === "string" && tier.name)
      summary.loyaltyLevel = tier.name;
    const cashback = body.progress?.cashback;
    if (cashback && typeof cashback.percent === "number") {
      summary.cashbackPercent = cashback.percent;
      summary.nextStepProgress =
        typeof cashback.nextStepProgress === "number"
          ? cashback.nextStepProgress
          : null;
    }
    const expiring = nearestExpiry(body.progress?.expiry);
    if (expiring) summary.expiring = expiring;
    return { ok: true, summary };
  } catch (error) {
    logFailure("balance fetch", error);
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * Последние операции по баллам участника (мини-история в ЛК).
 * Та же модель доступа, что и у баланса: 404 → null, сбой → unavailable.
 */
export async function getLoyaltyHistory(input: {
  phone: string;
  limit?: number;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true; items: LoyaltyHistoryItem[] | null }
  | { ok: false; reason: "not-configured" | "unavailable" }
> {
  if (isFixtureMode()) {
    if (input.phone !== FIXTURE_BONUS_PHONE) return { ok: true, items: null };
    return { ok: true, items: FIXTURE_HISTORY.map((item) => ({ ...item })) };
  }
  const token = process.env.LOYALTY_API_TOKEN?.trim();
  if (!token) return { ok: false, reason: "not-configured" };
  const fetchImpl = input.fetchImpl ?? fetch;
  const limit = Math.min(100, Math.max(1, input.limit ?? 5));
  try {
    const response = await fetchImpl(
      `${apiUrl()}/v1/integrations/website/history?tenantSlug=${TENANT_SLUG}&phone=${encodeURIComponent(input.phone)}&limit=${limit}`,
      {
        headers: { "X-Service-Token": token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (response.status === 404) return { ok: true, items: null };
    if (!response.ok) throw new Error(`HTTP ${response.status} from history`);
    const body = (await response.json()) as LoyaHistoryResponse;
    const items: LoyaltyHistoryItem[] = (body.items ?? [])
      .filter((entry) => typeof entry.id === "string")
      .map((entry) => ({
        id: entry.id as string,
        entryType: String(entry.entryType ?? "adjustment"),
        points: Number(entry.points ?? 0),
        balanceAfter: Number(entry.balanceAfter ?? 0),
        createdAt: String(entry.createdAt ?? ""),
        reason: typeof entry.reason === "string" ? entry.reason : null,
      }));
    return { ok: true, items };
  } catch (error) {
    logFailure("history fetch", error);
    return { ok: false, reason: "unavailable" };
  }
}
