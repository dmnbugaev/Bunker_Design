import { APP_HOST_PUNYCODE } from "~~/shared/seo/site";

/**
 * Навигация после входа/регистрации/восстановления пароля. Аутентификация
 * живёт на субдомене id.бункер-табак.рф: обычные страницы после входа
 * открываем на хосте приложения (web.бункер-табак.рф — apex с миграции
 * 29.11.2026 занят лендингом), полной загрузкой документа, чтобы
 * server-middleware и cookie-домен применились единообразно. На остальных
 * хостах (dev, e2e, 127.0.0.1) — обычная SPA-навигация.
 */
export async function afterAuthNavigate(target: string): Promise<void> {
  const host = window.location.hostname;
  if (
    host === "id.xn----8sbabcv8afu6axg.xn--p1ai" ||
    host === "id.бункер-табак.рф"
  ) {
    window.location.assign(
      `${window.location.protocol}//${APP_HOST_PUNYCODE}${target}`,
    );
    return;
  }
  await navigateTo(target);
}
