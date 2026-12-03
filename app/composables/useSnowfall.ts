/**
 * Реактивное состояние сезонного снегопада: включён ли слой прямо сейчас.
 *
 * Логика сезона — shared/season/snowfall.ts; здесь только клиентская
 * обвязка: prefers-reduced-motion, планировщик смены сезона и перепроверка
 * при возврате во вкладку. Планировщик живёт всегда (в режиме auto), в том
 * числе когда снег выключен: именно он включает его 1 декабря в уже
 * открытой вкладке, без перезагрузки. Опроса нет — один цепочечный таймер,
 * задержка ограничена пределом setTimeout и перезапускается после каждого
 * срабатывания; дрейф исправляется тем, что в момент срабатывания решение
 * принимается по фактической дате.
 */
import {
  SNOWFALL_CONFIG,
  clampDelay,
  isSnowSeason,
  msUntilNextFlip,
} from "~~/shared/season/snowfall";

export function useSnowfall() {
  const active = ref(false);
  let flipTimer: ReturnType<typeof setTimeout> | undefined;
  let motionQuery: MediaQueryList | undefined;
  let started = false;

  function evaluate(now: Date = new Date()) {
    // prefers-reduced-motion: reduce — снегопада нет вовсе (и CSS-слой
    // в Snowfall.vue страхует display: none на случай рассинхрона).
    const reduced = motionQuery?.matches ?? false;
    active.value = !reduced && isSnowSeason(now, SNOWFALL_CONFIG);
    armTimer(now);
  }

  function armTimer(now: Date) {
    if (flipTimer) {
      clearTimeout(flipTimer);
      flipTimer = undefined;
    }
    const delay = msUntilNextFlip(now, SNOWFALL_CONFIG);
    if (delay === null) return; // режимы on/off — расписание не действует
    flipTimer = setTimeout(() => evaluate(new Date()), clampDelay(delay));
  }

  // Возврат в скрытую вкладку: таймеры в фоне могут дрейфовать —
  // перепроверяем сезон и перезаряжаем таймер по факту.
  const onVisibilityChange = () => {
    if (!document.hidden) evaluate();
  };
  const onMotionChange = () => evaluate();

  onMounted(() => {
    if (started) return;
    started = true;
    motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    motionQuery.addEventListener("change", onMotionChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    evaluate();
  });

  onBeforeUnmount(() => {
    if (flipTimer) clearTimeout(flipTimer);
    motionQuery?.removeEventListener("change", onMotionChange);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });

  return { active };
}
