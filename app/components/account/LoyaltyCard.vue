<script setup lang="ts">
import type {
  LoyaltyHistoryItem,
  LoyaltyHistoryResponse,
  LoyaltyResponse,
} from "~~/shared/types/account";
import { pluralBonus } from "~~/shared/utils/account";

/**
 * Гемифицированная карта клуба «Лоя» в личном кабинете: баланс с анимацией,
 * личный кешбэк с прогрессом до следующей ступени, лестница статусов,
 * сгорание баллов, условия программы и мини-история операций.
 * Суммы трат не показываем (client-safe, ADR 0006 «Лои») — только проценты,
 * прогресс-бары и публичные пороги статусов.
 */
const props = defineProps<{ loyalty: LoyaltyResponse }>();

/** Ступени клуба — публичные константы программы (сид «Лои»). */
const TIERS = [
  { key: "friend", name: "Друг", hint: "стартовый статус" },
  { key: "insider", name: "Свой", hint: "от 10 000 ₽ покупок в месяц" },
  { key: "boss", name: "Босс", hint: "от 20 000 ₽ покупок в месяц" },
] as const;

const balance = computed(() => props.loyalty.balance ?? 0);
const blocked = computed(() => props.loyalty.memberStatus === "blocked");
const tierName = computed(
  () =>
    props.loyalty.loyaltyLevel ??
    TIERS.find((tier) => tier.key === props.loyalty.tierKey)?.name ??
    "",
);
const currentTierIndex = computed(() => {
  const byKey = TIERS.findIndex((tier) => tier.key === props.loyalty.tierKey);
  if (byKey >= 0) return byKey;
  const byName = TIERS.findIndex((tier) => tier.name === tierName.value);
  return byName >= 0 ? byName : 0;
});
const nextTier = computed(() => TIERS[currentTierIndex.value + 1] ?? null);

const cashbackPercent = computed(() => props.loyalty.cashbackPercent ?? null);
const nextStepProgress = computed(() => props.loyalty.nextStepProgress ?? null);
const progressPercent = computed(() =>
  nextStepProgress.value === null
    ? 0
    : Math.round(nextStepProgress.value * 100),
);
const cashbackHint = computed(() => {
  if (nextStepProgress.value === null)
    return "Максимальный кешбэк достигнут — вы на вершине!";
  return `Ещё немного покупок в этом месяце — и кешбэк вырастет до ${(cashbackPercent.value ?? 0) + 1}%`;
});
const tierHint = computed(() => {
  if (!nextTier.value) return "Высший статус клуба — так держать!";
  return `Следующий статус — «${nextTier.value.name}»: ${nextTier.value.hint}.`;
});

const expiring = computed(() => props.loyalty.expiring ?? null);
const expiringDate = computed(() => formatDayMonth(expiring.value?.expiresAt));

/* Анимация баланса: SSR отдаёт финальное число, на клиенте оно «набегает»
   от нуля. При prefers-reduced-motion анимация отключена. */
const displayBalance = ref(balance.value);
let balanceRaf = 0;
const barWidth = ref(0);

onMounted(() => {
  const reduceMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const target = balance.value;
  if (!reduceMotion && target > 0) {
    const duration = 900;
    const started = performance.now();
    displayBalance.value = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      displayBalance.value = Math.round(target * eased);
      if (t < 1) balanceRaf = requestAnimationFrame(tick);
    };
    balanceRaf = requestAnimationFrame(tick);
  }
  // Ширину прогресс-бара выставляем после монтирования — сработает
  // CSS-transition заливки.
  requestAnimationFrame(() => {
    barWidth.value = progressPercent.value;
  });
});
onBeforeUnmount(() => cancelAnimationFrame(balanceRaf));

/* Мини-история операций: подгружается лениво после основной карты;
   при сбое блок просто не показываем — это необязательная часть. */
const history = ref<LoyaltyHistoryItem[] | null>(null);
onMounted(async () => {
  try {
    const response = await $fetch<LoyaltyHistoryResponse>(
      "/api/account/loyalty-history",
      { retry: 0 },
    );
    if (response.status === "ok") history.value = response.items ?? [];
  } catch {
    history.value = null;
  }
});

const HISTORY_LABELS: Record<string, string> = {
  accrual: "Начисление за покупку",
  redemption: "Оплата баллами",
  refund: "Возврат баллов",
  expire: "Сгорание баллов",
  adjustment: "Корректировка",
  import_opening: "Перенос баланса",
};

function historyLabel(item: LoyaltyHistoryItem): string {
  return HISTORY_LABELS[item.entryType] ?? "Операция с баллами";
}

function signedPoints(points: number): string {
  return points > 0 ? `+${points}` : `${points}`;
}

function formatDayMonth(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
  }).format(date);
}
</script>

<template>
  <div class="loyalty-card">
    <div class="loyalty-hero">
      <div>
        <p class="account-bonus__value loyalty-balance">
          {{ displayBalance }}
          <span>{{ pluralBonus(balance) }}</span>
        </p>
        <p class="loyalty-hero__caption">1 бонус = 1 ₽ скидки на кассе</p>
      </div>
      <span v-if="tierName" class="loyalty-tier-badge">{{ tierName }}</span>
    </div>

    <p v-if="blocked" class="loyalty-blocked" role="note">
      Бонусная карта заблокирована. Обратитесь в магазин сети — сотрудники
      помогут восстановить доступ к бонусам.
    </p>

    <template v-else>
      <div class="loyalty-grid">
        <section
          v-if="cashbackPercent !== null"
          class="loyalty-widget"
          aria-label="Личный кешбэк"
        >
          <p class="loyalty-widget__title">Личный кешбэк</p>
          <p class="loyalty-cashback">{{ cashbackPercent }}<span>%</span></p>
          <div
            v-if="nextStepProgress !== null"
            class="loyalty-progress"
            role="progressbar"
            :aria-valuenow="progressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-label="`Прогресс до кешбэка ${cashbackPercent + 1}%`"
          >
            <div
              class="loyalty-progress__fill"
              :style="{ width: `${barWidth}%` }"
            />
          </div>
          <p class="loyalty-widget__hint">{{ cashbackHint }}</p>
        </section>

        <section class="loyalty-widget" aria-label="Статус в клубе">
          <p class="loyalty-widget__title">Статус в клубе</p>
          <ol class="loyalty-ladder">
            <li
              v-for="(tier, index) in TIERS"
              :key="tier.key"
              class="loyalty-ladder__step"
              :class="{
                'loyalty-ladder__step--done': index < currentTierIndex,
                'loyalty-ladder__step--current': index === currentTierIndex,
              }"
            >
              <span class="loyalty-ladder__dot" aria-hidden="true">
                {{ index < currentTierIndex ? "✓" : index + 1 }}
              </span>
              <span class="loyalty-ladder__name">{{ tier.name }}</span>
              <span class="loyalty-ladder__hint">{{ tier.hint }}</span>
            </li>
          </ol>
          <p class="loyalty-widget__hint">{{ tierHint }}</p>
        </section>
      </div>

      <p v-if="expiring" class="loyalty-expiry" role="note">
        <strong
          >Сгорят {{ expiring.points }}
          {{ pluralBonus(expiring.points) }}</strong
        >
        <template v-if="expiringDate">
          — успейте потратить до {{ expiringDate }}</template
        >. Бонусы действуют ограниченное время.
      </p>
    </template>

    <!-- Условия программы: имя отдельно, три коротких правила в ряд —
         длинная строка через «·» не читалась. -->
    <div v-if="loyalty.program" class="account-bonus__program">
      <p class="account-bonus__program-name">{{ loyalty.program.name }}</p>
      <dl class="account-bonus__terms">
        <div>
          <dt>Начисление</dt>
          <dd>{{ loyalty.program.earnRateRoublesToPoint }} ₽ = 1 бонус</dd>
        </div>
        <div>
          <dt>Списание</dt>
          <dd>
            {{ loyalty.program.spendRatePointsToRouble }}
            {{ pluralBonus(loyalty.program.spendRatePointsToRouble) }} = 1 ₽
          </dd>
        </div>
        <div>
          <dt>Оплата баллами</dt>
          <dd>до {{ loyalty.program.maxPaidRatePercents }}% покупки</dd>
        </div>
      </dl>
    </div>

    <section
      v-if="history && history.length > 0"
      class="loyalty-history"
      aria-label="История баллов"
    >
      <p class="loyalty-widget__title">История баллов</p>
      <ul>
        <li v-for="item in history" :key="item.id">
          <span class="loyalty-history__label">{{ historyLabel(item) }}</span>
          <span class="loyalty-history__date">{{
            formatDayMonth(item.createdAt)
          }}</span>
          <span
            class="loyalty-history__points"
            :class="{ 'loyalty-history__points--plus': item.points > 0 }"
            >{{ signedPoints(item.points) }}</span
          >
        </li>
      </ul>
    </section>

    <p class="account-bonus__note account-bonus__note--legal">
      Начисление и списание выполняются на кассе магазинов сети — сайт бонусы
      дистанционно не списывает.
    </p>
  </div>
</template>
