<script setup lang="ts">
import type { OtpChannel } from "~~/shared/types/account";

/**
 * Экран выбора способа получения кода (до первой отправки): Telegram —
 * основной, SMS — альтернатива. Показывается, когда аккаунту доступно
 * больше одного канала; одиночный канал отправляется сразу.
 * Это кнопки-действия (нажатие сразу отправляет код), а не радиогруппа:
 * состояния «выбрано» нет, поэтому role=group, без radio keyboard model.
 */
defineProps<{
  channels: OtpChannel[];
  phoneMasked?: string;
  pending: boolean;
}>();

const emit = defineEmits<{ select: [channel: OtpChannel] }>();
</script>

<template>
  <div class="otp-choice" role="group" aria-label="Способ получения кода">
    <button
      v-if="channels.includes('telegram')"
      type="button"
      class="otp-choice__option"
      :disabled="pending"
      @click="emit('select', 'telegram')"
    >
      <SocialIcon network="telegram" :size="22" />
      <span class="otp-choice__text">
        <span class="otp-choice__title">Код в Telegram</span>
        <span class="otp-choice__caption">чат бота @bunker_app_bot</span>
      </span>
    </button>
    <button
      v-if="channels.includes('sms')"
      type="button"
      class="otp-choice__option"
      :disabled="pending"
      @click="emit('select', 'sms')"
    >
      <svg
        class="otp-choice__icon"
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9.4L5 21v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 5a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 8 9Zm4 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 12 9Zm4 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 16 9Z"
        />
      </svg>
      <span class="otp-choice__text">
        <span class="otp-choice__title">Код по SMS</span>
        <span class="otp-choice__caption">{{
          phoneMasked ? `на ${phoneMasked}` : "на номер телефона"
        }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.otp-choice {
  display: grid;
  gap: var(--space-3);
}
.otp-choice__option {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-3) var(--space-4);
  min-height: var(--control-height);
  border: var(--border-thin) solid var(--color-border-default);
  border-radius: var(--radius-md);
  background: var(--color-surface-primary);
  color: var(--color-text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--duration-fast) var(--easing-standard),
    background var(--duration-fast) var(--easing-standard);
}
.otp-choice__option:hover:not(:disabled) {
  border-color: var(--color-border-strong);
  background: var(--color-surface-hover);
}
.otp-choice__option:focus-visible {
  outline: 3px solid var(--color-focus);
  outline-offset: 2px;
}
.otp-choice__option:disabled {
  opacity: 0.6;
  cursor: default;
}
.otp-choice__option :deep(svg) {
  flex: none;
}
.otp-choice__icon {
  width: 22px;
  height: 22px;
}
.otp-choice__text {
  display: grid;
  gap: 2px;
}
.otp-choice__title {
  font-weight: 600;
}
.otp-choice__caption {
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
}
</style>
