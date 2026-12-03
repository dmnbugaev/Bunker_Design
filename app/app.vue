<script setup lang="ts">
import { bunkerContacts } from "~~/shared/content/bunker";
import { organizationSchema } from "~~/shared/seo/schema";
import {
  METRIKA_COUNTER_ID,
  resolveMetrika,
  resolveMetrikaCounterId,
} from "~~/shared/analytics/metrika";

// Organization — на всех страницах (проверяемые сведения о продавце).
const config = useRuntimeConfig();
const siteUrl = config.public.siteUrl || "https://bunker.example";
useHead({
  script: [
    {
      type: "application/ld+json",
      innerHTML: JSON.stringify(organizationSchema(bunkerContacts, siteUrl)),
    },
  ],
});
// Пиксель для посетителей без JavaScript (официальный код установки
// Метрики). Отрисовывается только когда счётчик активен И посетитель уже
// дал согласие на аналитические cookie (см. shared/analytics/consent.ts):
// выразить согласие без JavaScript невозможно, поэтому для таких
// посетителей аналитика не собирается вовсе.
const metrikaActive = resolveMetrika({
  setting: config.public.metrikaEnabled,
  prod: process.env.NODE_ENV === "production",
  hostname: useRequestURL().hostname,
});
const metrikaCounterId =
  resolveMetrikaCounterId(config.public.metrikaCounterId) || METRIKA_COUNTER_ID;
const { analyticsAllowed } = useConsentSettings();
if (metrikaActive && analyticsAllowed.value && metrikaCounterId) {
  useHead({
    noscript: [
      {
        innerHTML: `<div><img src="https://mc.yandex.ru/watch/${metrikaCounterId}" style="position:absolute; left:-9999px;" alt="" /></div>`,
      },
    ],
  });
}
</script>

<template>
  <div>
    <NuxtLayout><NuxtPage /></NuxtLayout>
    <!-- Сезонный снегопад: декоративный слой без интерактивности,
         включается по ежегодному расписанию (shared/season/snowfall.ts). -->
    <SnowfallLayer />
  </div>
</template>
