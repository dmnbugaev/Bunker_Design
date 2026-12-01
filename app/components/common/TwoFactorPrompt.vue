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
    title="Подключите вход через Telegram"
    modeless
    @update:model-value="dismissed = true"
  >
    <div class="twofa-prompt">
      <p>
        Привяжите Telegram — коды входа и восстановления пароля будут приходить
        в чат бота <strong>@bunker_app_bot</strong>. Пока чат не привязан,
        аккаунт защищён только паролем.
      </p>
      <div class="twofa-prompt__actions">
        <NuxtLink to="/account#security" class="button">Подключить</NuxtLink>
        <UiButton variant="secondary" @click="dismissed = true"
          >Не сейчас</UiButton
        >
      </div>
    </div>
  </UiDialog>
</template>

<style scoped>
.twofa-prompt {
  display: grid;
  gap: var(--space-5);
}
.twofa-prompt p {
  margin: 0;
  color: var(--color-text-secondary);
}
.twofa-prompt__actions {
  display: grid;
  gap: var(--space-3);
}
</style>
