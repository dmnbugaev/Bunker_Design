<script setup lang="ts">
import type { SessionUser } from "~~/shared/types/account";
import { passwordConfirmError, passwordError } from "~~/shared/utils/account";

usePageSeo(
  "Восстановление пароля",
  "Код сброса приходит в чат бота @bunker_app_bot.",
);

// Восстановление по коду из привязанного Telegram (решение владельца
// 30.11.2026): привязка из восстановления невозможна — чат не доказывает
// владение номером. Основной путь — шаринг номера кнопкой бота; ручной
// ввод телефона оставлен как запасной.
type Step = "share" | "share-wait" | "phone" | "confirm";
const step = ref<Step>("share");
const phone = ref("");
const code = ref("");
const password = ref("");
const passwordConfirm = ref("");
const challengeId = ref("");
const errors = ref<Record<string, string>>({});
const failure = ref("");
const pending = ref(false);
const formElement = ref<HTMLFormElement>();
const route = useRoute();
const target = computed(() => {
  const redirect =
    typeof route.query.redirect === "string" ? route.query.redirect : "";
  return redirect.startsWith("/") && !redirect.startsWith("//")
    ? redirect
    : "/account";
});
const {
  state: contactState,
  deepLink: contactLink,
  challengeId: contactChallenge,
  failure: contactFailure,
  start: contactStart,
  reset: contactReset,
} = useContactShare();

async function openShare() {
  failure.value = "";
  const started = await contactStart("recover");
  if (started) step.value = "share-wait";
}

watch(contactState, (value) => {
  if (value === "ready") {
    challengeId.value = contactChallenge.value;
    contactReset();
    step.value = "confirm";
  } else if (value === "expired") {
    failure.value = contactFailure.value;
    contactReset();
    step.value = "share";
  } else if (value === "failed") {
    // Отказ бота показываем на месте — nonce закрыт, deep-link мёртв.
    failure.value = contactFailure.value;
    contactReset();
    step.value = "share";
  }
});

// Ручной путь: телефон → код уходит в привязанный чат.
async function submitPhone() {
  if (pending.value) return;
  failure.value = "";
  errors.value = /^\+?[\d\s()-]{10,}$/.test(phone.value.trim())
    ? {}
    : { phone: "Укажите телефон в формате +7 (999) 123-45-67." };
  if (Object.keys(errors.value).length) {
    await nextTick();
    formElement.value
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
    return;
  }
  pending.value = true;
  try {
    const response = await $fetch<{
      challengeId: string;
      delivered: boolean;
      fatal: boolean;
    }>("/api/auth/reset/start", {
      method: "POST",
      body: { phone: phone.value.trim() },
      retry: 0,
    });
    challengeId.value = response.challengeId;
    step.value = "confirm";
    if (response.delivered === false)
      failure.value = "Не удалось отправить код. Попробуйте ещё раз.";
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value =
      response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : (response.data?.data?.message ?? "Не удалось отправить код.");
  } finally {
    pending.value = false;
  }
}

// Код + новый пароль.
async function submitConfirm() {
  if (pending.value) return;
  failure.value = "";
  const fieldErrors: Record<string, string> = {};
  if (!/^\d{6}$/.test(code.value.trim()))
    fieldErrors.code = "Код — шесть цифр.";
  const policyError = passwordError(password.value);
  if (policyError) fieldErrors.password = policyError;
  const confirmError = passwordConfirmError(
    password.value,
    passwordConfirm.value,
  );
  if (!policyError && confirmError) fieldErrors.passwordConfirm = confirmError;
  errors.value = fieldErrors;
  if (Object.keys(fieldErrors).length) {
    await nextTick();
    formElement.value
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
    return;
  }
  pending.value = true;
  try {
    const response = await $fetch<{ status: string; user: SessionUser }>(
      "/api/auth/reset/confirm",
      {
        method: "POST",
        body: {
          challengeId: challengeId.value,
          code: code.value.trim(),
          password: password.value,
          passwordConfirm: passwordConfirm.value,
        },
        retry: 0,
      },
    );
    setSessionUser(response.user);
    trackEvent("account_login_success");
    await afterAuthNavigate(target.value);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value =
      response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : (response.data?.data?.message ?? "Не удалось сменить пароль.");
  } finally {
    pending.value = false;
  }
}

function backToShare() {
  contactReset();
  step.value = "share";
  code.value = "";
  password.value = "";
  passwordConfirm.value = "";
  challengeId.value = "";
  errors.value = {};
  failure.value = "";
}
</script>

<template>
  <UiContainer class="page-shell">
    <div class="auth-page">
      <div class="auth-intro">
        <p class="eyebrow">Личный кабинет</p>
        <h1>Восстановление пароля</h1>
        <p>
          Код сброса придёт в чат, привязанный к вашему аккаунту. Привязать
          Telegram со страницы восстановления нельзя — подтвердите его в личном
          кабинете после входа.
        </p>
      </div>
      <section class="auth-card" aria-label="Восстановление пароля">
        <!-- Шаг 1а: шаринг номера в боте (основной путь) -->
        <div v-if="step === 'share'" class="auth-form" aria-live="polite">
          <p class="auth-step-note">
            Код сброса придёт в чат, привязанный к вашему аккаунту.
          </p>
          <div class="auth-actions">
            <button
              type="button"
              class="button button--large"
              :disabled="contactState === 'waiting'"
              @click="openShare"
            >
              Поделиться номером в Telegram
            </button>
          </div>
          <p class="caption auth-waiting" role="status">
            {{
              contactState === "waiting"
                ? "Откройте бота и нажмите «Поделиться номером»…"
                : ""
            }}
          </p>
          <p v-if="failure" role="alert" class="auth-failure">
            {{ failure }}
          </p>
          <button type="button" class="text-link" @click="step = 'phone'">
            Ввести номер вручную
          </button>
        </div>

        <!-- Шаг 1б: ожидание подтверждения шаринга -->
        <div
          v-else-if="step === 'share-wait'"
          class="auth-form"
          aria-live="polite"
        >
          <p class="auth-step-note">
            Нажмите «Поделиться номером» в открывшемся чате — код сброса придёт
            туда же.
          </p>
          <div class="auth-actions">
            <a
              class="button button--large"
              :href="contactLink"
              target="_blank"
              rel="noopener"
              >Открыть Telegram</a
            >
            <UiButton variant="secondary" @click="backToShare">Назад</UiButton>
          </div>
          <p class="caption auth-waiting" role="status">
            {{ contactState === "waiting" ? "Ждём подтверждения…" : "" }}
          </p>
        </div>

        <form
          v-else
          ref="formElement"
          class="auth-form"
          novalidate
          :aria-busy="pending"
          @submit.prevent="step === 'phone' ? submitPhone() : submitConfirm()"
        >
          <fieldset :disabled="pending" class="auth-fields">
            <legend class="sr-only">
              {{ step === "phone" ? "Телефон" : "Код и новый пароль" }}
            </legend>
            <template v-if="step === 'phone'">
              <UiField
                v-model="phone"
                label="Телефон"
                name="phone"
                type="tel"
                autocomplete="tel"
                placeholder="+7 (999) 123-45-67"
                required
                maxlength="32"
                :error="errors.phone"
              />
            </template>
            <template v-else>
              <UiField
                v-model="code"
                label="Код из Telegram"
                name="code"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                placeholder="000000"
                required
                maxlength="6"
                :error="errors.code"
              />
              <UiField
                v-model="password"
                label="Новый пароль"
                name="password"
                type="password"
                autocomplete="new-password"
                placeholder="Минимум 8 символов"
                required
                maxlength="128"
                :error="errors.password"
              />
              <UiField
                v-model="passwordConfirm"
                label="Подтверждение пароля"
                name="passwordConfirm"
                type="password"
                autocomplete="new-password"
                placeholder="Повторите пароль"
                required
                maxlength="128"
                :error="errors.passwordConfirm"
              />
            </template>
          </fieldset>
          <p v-if="failure" role="alert" class="auth-failure">
            {{ failure }}
          </p>
          <div class="auth-actions">
            <UiButton type="submit" size="large" :loading="pending">{{
              pending
                ? "Проверяем…"
                : step === "phone"
                  ? "Отправить код"
                  : "Сменить пароль"
            }}</UiButton>
            <button
              type="button"
              class="text-link"
              @click="
                step === 'phone'
                  ? ((step = 'share'), (failure = ''))
                  : backToShare()
              "
            >
              {{ step === "phone" ? "Поделиться номером в Telegram" : "Назад" }}
            </button>
            <NuxtLink to="/login" class="text-link"
              >Вернуться ко входу</NuxtLink
            >
          </div>
        </form>
      </section>
    </div>
  </UiContainer>
</template>
