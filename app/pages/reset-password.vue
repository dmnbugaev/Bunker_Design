<script setup lang="ts">
import type { OtpChannel, SessionUser } from "~~/shared/types/account";
import { passwordConfirmError, passwordError } from "~~/shared/utils/account";

usePageSeo(
  "Восстановление пароля",
  "Код сброса приходит в чат бота @bunker_app_bot или по SMS.",
);

// Основной путь — номер телефона: код уходит в привязанный Telegram,
// а без него — по SMS на номер аккаунта. Привязка из восстановления
// невозможна: новый чат не доказывает владение номером. Шаринг номера
// в уже привязанном боте остаётся альтернативой без ручного ввода.
type Step = "share" | "share-wait" | "phone" | "confirm";
const step = ref<Step>("phone");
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
  channel: contactChannel,
  channels: contactChannels,
  phoneMasked: contactPhoneMasked,
  start: contactStart,
  reset: contactReset,
} = useContactShare();
// Канал доставки кода сброса и доступные каналы аккаунта.
const otpChannel = ref<OtpChannel>("telegram");
const otpChannels = ref<OtpChannel[]>(["telegram"]);
const phoneMasked = ref("");
// Подтверждённая сервером недоставка кода вне тестового silence.
const deliveryFailed = ref(false);
const deliveryFatal = ref(false);

/**
 * TELEGRAM_SILENT — единственный допустимый случай delivered=false без
 * ошибки. Реальный сетевой сбой не должен маскироваться под тестовый режим.
 */
function applyDelivery(response: {
  delivered: boolean;
  fatal: boolean;
  silenced?: boolean;
  message?: string;
}) {
  const failed = response.delivered === false && response.silenced !== true;
  deliveryFailed.value = failed;
  deliveryFatal.value = failed && response.fatal;
  if (failed)
    failure.value =
      response.message ?? "Не удалось отправить код. Попробуйте ещё раз.";
}

async function openShare() {
  failure.value = "";
  const started = await contactStart("recover");
  if (started) step.value = "share-wait";
}

watch(contactState, (value) => {
  if (value === "ready") {
    challengeId.value = contactChallenge.value;
    otpChannel.value = contactChannel.value;
    otpChannels.value = contactChannels.value;
    phoneMasked.value = contactPhoneMasked.value;
    deliveryFailed.value = false;
    deliveryFatal.value = false;
    contactReset();
    step.value = "confirm";
    startResendTimer();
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

// Ручной путь: телефон → код уходит в привязанный чат либо по SMS.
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
      silenced?: boolean;
      channel?: OtpChannel;
      channels?: OtpChannel[];
      phoneMasked?: string;
      message?: string;
    }>("/api/auth/reset/start", {
      method: "POST",
      body: { phone: phone.value.trim() },
      retry: 0,
    });
    challengeId.value = response.challengeId;
    if (response.channel) otpChannel.value = response.channel;
    if (response.channels?.length) otpChannels.value = response.channels;
    if (response.phoneMasked) phoneMasked.value = response.phoneMasked;
    step.value = "confirm";
    startResendTimer();
    applyDelivery(response);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    // Серверные 429 различаются: кулдаун/лимиты с message и общий
    // rate-limit (15 минут, без message) — предпочитаем текст сервера.
    failure.value =
      response.data?.data?.message ??
      (response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : "Не удалось отправить код.");
  } finally {
    pending.value = false;
  }
}

// Повторная отправка кода сброса; с параметром — смена канала (прежний
// код аннулируется, challengeId меняется — обновляем).
const resendSeconds = ref(0);
let resendTimer: ReturnType<typeof setInterval> | undefined;
function startResendTimer() {
  resendSeconds.value = 60;
  if (resendTimer) clearInterval(resendTimer);
  resendTimer = setInterval(() => {
    resendSeconds.value -= 1;
    if (resendSeconds.value <= 0 && resendTimer) clearInterval(resendTimer);
  }, 1000);
}
onBeforeUnmount(() => resendTimer && clearInterval(resendTimer));

async function resendCode(channel?: OtpChannel) {
  if (pending.value || resendSeconds.value > 0) return;
  failure.value = "";
  pending.value = true;
  try {
    const response = await $fetch<{
      challengeId: string;
      delivered: boolean;
      fatal: boolean;
      silenced?: boolean;
      channel: OtpChannel;
      switched: boolean;
      message?: string;
    }>("/api/auth/reset/resend", {
      method: "POST",
      body: {
        challengeId: challengeId.value,
        ...(channel ? { channel } : {}),
      },
      retry: 0,
    });
    challengeId.value = response.challengeId;
    otpChannel.value = response.channel;
    startResendTimer();
    applyDelivery(response);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { message?: string } };
    };
    failure.value = response.data?.data?.message ?? "Не удалось отправить код.";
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
      response.data?.data?.message ??
      (response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : "Не удалось сменить пароль.");
  } finally {
    pending.value = false;
  }
}

function backToPhone() {
  contactReset();
  step.value = "phone";
  code.value = "";
  password.value = "";
  passwordConfirm.value = "";
  challengeId.value = "";
  errors.value = {};
  failure.value = "";
  otpChannel.value = "telegram";
  otpChannels.value = ["telegram"];
  phoneMasked.value = "";
  deliveryFailed.value = false;
  deliveryFatal.value = false;
}
</script>

<template>
  <UiContainer class="page-shell">
    <div class="auth-page">
      <div class="auth-intro">
        <p class="eyebrow">Личный кабинет</p>
        <h1>Восстановление пароля</h1>
        <p>
          Код сброса придёт в чат, привязанный к вашему аккаунту, а если
          Telegram не привязан — по SMS на номер аккаунта. Привязать Telegram со
          страницы восстановления нельзя — подтвердите его в личном кабинете
          после входа.
        </p>
      </div>
      <section class="auth-card" aria-label="Восстановление пароля">
        <!-- Альтернатива ручному вводу: шаринг номера в привязанном боте -->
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
            Вернуться к вводу номера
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
            <UiButton variant="secondary" @click="backToPhone">Назад</UiButton>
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
              <p class="auth-step-note">
                Отправим код в привязанный Telegram. Если Telegram не привязан —
                по SMS на номер аккаунта.
              </p>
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
              <OtpChannelPanel
                :channel="otpChannel"
                :channels="otpChannels"
                :phone-masked="phoneMasked"
                :seconds="resendSeconds"
                :pending="pending"
                :delivery-failed="deliveryFailed"
                :delivery-fatal="deliveryFatal"
                @resend="resendCode()"
                @switch="resendCode"
              />
              <UiField
                v-model="code"
                :label="otpChannel === 'sms' ? 'Код из SMS' : 'Код из Telegram'"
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
                  : backToPhone()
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
