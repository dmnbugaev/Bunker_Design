<script setup lang="ts">
// Напоминание о двухфакторной аутентификации при каждом заходе (решение
// владельца 30.11.2026): показывается вошедшим пользователям с паролем,
// у которых ещё не привязан Telegram. Закрытие — только до следующей
// загрузки страницы: «Не сейчас» не запоминается, окно вернётся при
// следующем заходе. После привязки исчезает навсегда. Окно НЕмодальное
// (плавающая карточка в углу): страница остаётся кликабельной — напоминание
// не должно мешать работе с сайтом.
const { user } = useSessionUser();
const dismissed = ref(false);
const needsPrompt = computed(
  () =>
    !!user.value &&
    user.value.hasPassword &&
    !user.value.telegram2fa.linked &&
    !dismissed.value,
);
</script>

<template>
  <UiDialog
    :model-value="needsPrompt"
    title="Подключите Telegram"
    modeless
    :autofocus-close="false"
    @update:model-value="dismissed = true"
  >
    <div class="twofa-prompt">
      <p class="twofa-prompt__text">
        Коды входа и восстановления пароля будут приходить в чат
        <strong>@bunker_app_bot</strong>. Пока чат не привязан, аккаунт защищён
        только паролем.
      </p>
      <div class="twofa-prompt__actions">
        <NuxtLink to="/account#security" class="button button--primary"
          >Подключить</NuxtLink
        >
        <UiButton variant="quiet" @click="dismissed = true">Не сейчас</UiButton>
      </div>
    </div>
  </UiDialog>
</template>

<style scoped>
.twofa-prompt {
  display: grid;
  gap: var(--space-5);
  padding: var(--space-4) var(--space-5) var(--space-5);
}
.twofa-prompt__text {
  margin: 0;
  max-width: none;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-secondary);
}
.twofa-prompt__text strong {
  color: var(--color-text-primary);
}
/* Ряд действий, а не башня из двух полноширинных кнопок: «Подключить» —
   акцент, «Не сейчас» — тихий уход. */
.twofa-prompt__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
}
.twofa-prompt__actions .button {
  margin: 0;
}
@media (max-width: 26rem) {
  .twofa-prompt__actions .button {
    flex: 1 1 auto;
  }
}
</style>
