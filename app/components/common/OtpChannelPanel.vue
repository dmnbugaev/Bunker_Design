<script setup lang="ts">
import type { OtpChannel } from "~~/shared/types/account";

/**
 * Панель канала доставки на экране ввода кода: куда отправлен код,
 * повторная отправка с таймером и переключение Telegram↔SMS (смена
 * канала аннулирует прежний код — об этом честно предупреждаем).
 * Общая для страниц входа и восстановления пароля.
 *
 * При подтверждённой недоставке (deliveryFailed) успешная формулировка
 * не показывается; при фатальной недоставке и наличии другого канала
 * повтор тем же каналом скрывается — предлагаем переключиться.
 */
const props = withDefaults(
  defineProps<{
    channel: OtpChannel;
    channels: OtpChannel[];
    phoneMasked?: string;
    /** Секунд до разблокировки повторной отправки. */
    seconds: number;
    pending: boolean;
    /** Сервер подтвердил недоставку (delivered=false с fatal/message). */
    deliveryFailed?: boolean;
    /** Недоставка фатальна: повтор тем же каналом бессмыслен. */
    deliveryFatal?: boolean;
  }>(),
  { deliveryFailed: false, deliveryFatal: false },
);

const emit = defineEmits<{
  resend: [];
  switch: [channel: OtpChannel];
}>();

const otherChannel = computed<OtpChannel | null>(() =>
  props.channels.includes("sms") && props.channel === "telegram"
    ? "sms"
    : props.channels.includes("telegram") && props.channel === "sms"
      ? "telegram"
      : null,
);

const otherLabel = computed(() =>
  otherChannel.value === "sms"
    ? `Получить код по SMS${props.phoneMasked ? ` на ${props.phoneMasked}` : ""}`
    : "Получить код в Telegram",
);

// Фатальная недоставка + есть другой канал: повтор тем же не предлагаем.
const hideResend = computed(
  () => props.deliveryFailed && props.deliveryFatal && !!otherChannel.value,
);
</script>

<template>
  <div class="otp-panel">
    <p class="otp-panel__note">
      <svg
        v-if="channel === 'sms'"
        class="otp-panel__icon"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9.4L5 21v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 5a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 8 9Zm4 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 12 9Zm4 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 16 9Z"
        />
      </svg>
      <SocialIcon v-else :network="'telegram'" :size="18" />
      <span v-if="deliveryFailed">{{
        channel === "sms"
          ? "Код по SMS не доставлен."
          : "Код в Telegram не доставлен."
      }}</span>
      <span v-else>{{
        channel === "sms"
          ? `Код отправлен по SMS${phoneMasked ? ` на ${phoneMasked}` : ""}.`
          : "Код отправлен в чат бота @bunker_app_bot."
      }}</span>
    </p>
    <p class="otp-panel__actions">
      <button
        v-if="!hideResend"
        type="button"
        class="text-link"
        :disabled="pending || seconds > 0"
        @click="emit('resend')"
      >
        {{
          seconds > 0
            ? `Отправить ещё раз (через ${seconds} с)`
            : "Отправить ещё раз"
        }}
      </button>
      <button
        v-if="otherChannel"
        type="button"
        class="text-link"
        :disabled="pending || seconds > 0"
        @click="emit('switch', otherChannel)"
      >
        {{ otherLabel }}
      </button>
    </p>
    <p v-if="otherChannel" class="otp-panel__hint">
      Прежний код аннулируется, новый придёт выбранным способом.
    </p>
  </div>
</template>

<style scoped>
.otp-panel {
  display: grid;
  gap: var(--space-2);
}
.otp-panel__note {
  margin: 0;
  color: var(--color-text-secondary);
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.otp-panel__note :deep(svg) {
  flex: none;
  color: var(--color-text-secondary);
}
.otp-panel__actions {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
}
.otp-panel__hint {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
}
</style>
