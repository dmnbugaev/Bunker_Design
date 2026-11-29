<script setup lang="ts">
const confirmed = defineModel<boolean>({ required: true });
const open = computed(() => !confirmed.value);
const declined = ref(false);
</script>

<template>
  <UiDialog
    class="age-gate"
    :model-value="open"
    title="Вам уже исполнилось 18 лет?"
    :dismissible="false"
  >
    <div class="age-gate__panel">
      <p
        class="age-gate__numeral"
        :class="{ 'age-gate__numeral--declined': declined }"
        aria-hidden="true"
      >
        18+
      </p>
      <p class="age-gate__lead" :role="declined ? 'status' : undefined">
        <template v-if="declined">
          Доступ к сайту разрешён только посетителям от 18 лет.
        </template>
        <template v-else>
          Для продолжения подтвердите, что вам 18 лет или больше.
        </template>
      </p>
      <div class="age-gate__actions">
        <template v-if="!declined">
          <UiButton size="large" @click="confirmed = true">
            Мне 18 лет или больше
          </UiButton>
          <UiButton variant="quiet" @click="declined = true">
            Мне нет 18 лет
          </UiButton>
        </template>
        <UiButton v-else variant="secondary" @click="declined = false">
          Вернуться к подтверждению
        </UiButton>
      </div>
      <p class="age-gate__foot">
        Подтверждение сохраняется в этом браузере на год
      </p>
    </div>
  </UiDialog>
</template>
