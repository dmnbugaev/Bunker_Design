import { test, expect, type Page } from "@playwright/test";

// Подтверждение 18+ сохраняется в cookie на год. Для детерминизма тестов
// выставляем cookie напрямую: на /catalog нет модального гейта (общедоступный
// ассортимент открыт анонимно), а клик по кнопке AgeNotice до гидрации Vue
// теряется. Само подтверждение кнопкой покрыто в legal.spec.
async function waitForHydration(page: Page) {
  // Полный каталог гидратируется дольше load-события: взаимодействия
  // (ввод в фильтры цены) до гидрации затираются v-model.
  await page.waitForFunction(
    () =>
      (
        document.getElementById("__nuxt") as HTMLElement & {
          __vue_app__?: { $nuxt?: { isHydrating: boolean } };
        }
      )?.__vue_app__?.$nuxt?.isHydrating === false,
    undefined,
    { timeout: 10_000 },
  );
}
// options.ageConfirmed = false отключает cookie 18+ — для тестов первой
// сессии: окно возраста (с 19.11.2026) спрашивается на входе до выбора
// магазина, и проставленный cookie его подавлял бы.
async function open(
  page: Page,
  path = "/catalog",
  options: { ageConfirmed?: boolean } = {},
) {
  await page.context().clearCookies({ name: "bunker-age-confirmed" });
  if (options.ageConfirmed ?? true) {
    await page.context().addCookies([
      {
        name: "bunker-age-confirmed",
        value: "true",
        domain: "127.0.0.1",
        path: "/",
      },
    ]);
  }
  await page.goto(path);
  await waitForHydration(page);
}

test.beforeEach(async ({ context }) => {
  await context.addCookies([
    { name: "bunker-store", value: "store-b1", domain: "127.0.0.1", path: "/" },
  ]);
});

test("first visit chooses a real city and store", async ({ page, context }) => {
  await context.clearCookies();
  // Первая сессия без cookie возраста: до пикера магазина сайт сначала
  // спрашивает 18+ (окно на входе, паритет с ProHook).
  await open(page, "/", { ageConfirmed: false });
  // Вход без аккаунта: сначала окно подтверждения возраста (19.11.2026),
  // после него — выбор города и магазина.
  const gate = page.getByRole("dialog", {
    name: "Вам уже исполнилось 18 лет?",
  });
  await expect(gate).toBeVisible();
  await gate.getByRole("button", { name: "Мне 18 лет или больше" }).click();
  // Пикер магазина не открывается поверх нерешённого cookie-баннера:
  // сначала отвечаем на него.
  await page.getByRole("button", { name: "Принять" }).click();
  const picker = page.getByRole("dialog", { name: "Ваш город и магазин" });
  await expect(picker).toBeVisible();
  // Общий счётчик остаётся виден и при городском фильтре: 17 в Саратове
  // не должны выглядеть как 17 точек всей сети.
  const catalogMeta = await (
    await page.request.get("/api/catalog/meta")
  ).json();
  const count = picker.locator(".store-options__count");
  await expect(count).toHaveText(`${catalogMeta.stores.length} точек сети`);
  await picker.getByRole("button", { name: "Саратов", exact: true }).click();
  const saratovCount = catalogMeta.stores.filter(
    (store) => store.cityId === "saratov",
  ).length;
  await expect(count).toHaveText(
    `${catalogMeta.stores.length} точек сети · Саратов: ${saratovCount}`,
  );
  // Города — чипы: клик фильтрует список точек, повторный клик снял бы
  // фильтр и показал все магазины сети.
  await picker.getByRole("button", { name: "Энгельс", exact: true }).click();
  // Магазин применяется сразу при выборе — отдельной кнопки больше нет.
  await picker.getByRole("radio", { name: /Фридриха/ }).check();
  await expect(picker).not.toBeVisible();
  await expect(page.locator(".store-trigger")).toContainText("Энгельс");
  const cookies = await context.cookies();
  expect(cookies.find((cookie) => cookie.name === "bunker-store")?.value).toBe(
    "store-b3",
  );
});

test("filters and sorting use the selected store price", async ({ page }) => {
  await open(page);
  const filters = page.locator(".catalog-sidebar");
  await expect(filters.getByText("Бренд")).toHaveCount(0);
  await expect(filters.getByText("Материал")).toHaveCount(0);
  // «Только в наличии» включён с открытия страницы, и наличие считается по
  // выбранному магазину: строгий магазинный режим показывает то, что лежит
  // в точке (жалоба заказчиков 29.11.2026: «выбираю Сити — показывает
  // наличие со всех точек»). На Рахова, 64/70а — 23 позиции с остатком,
  // всё умещается на одну страницу (лимит выдачи 24).
  await expect(filters.getByLabel("Только в наличии")).toBeChecked();
  await expect(page.locator(".product-card")).toHaveCount(23);
  await open(page);
  await filters.getByLabel("От", { exact: true }).fill("1500");
  await filters.getByLabel("До", { exact: true }).fill("2000");
  // Цена применяется сама после паузы ввода — кнопки «Применить» нет.
  await expect(page.locator(".product-card")).toHaveCount(1);
  await expect(page).toHaveURL(/minPrice=1500/);
  await expect(page.locator(".filter-chips")).toContainText("Цена:");
  await page.getByLabel("Сортировка").selectOption("price-asc");
  await expect(page.locator(".product-card h3").first()).toHaveText(
    "Pod-система Bunker Classic",
  );
  await filters.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect(page.locator(".product-card")).toHaveCount(23);
});

test("store changes availability and city price without losing the product", async ({
  page,
}) => {
  await open(page, "/product/fx-vmate-pro-2");
  const info = page.locator(".product-detail__info");
  await expect(info.locator(".product-price strong")).toContainText(/3\s?490/);
  await expect(info.locator(".availability")).toHaveText("Много в наличии");
  // Аноним без подтверждённой даты рождения не видит изображения: сервер
  // отдаёт пустой images, галерея показывает заглушку 18+.
  await expect(
    page.locator(".product-gallery").getByRole("img", {
      name: "Изображение доступно только совершеннолетним пользователям",
    }),
  ).toBeVisible();
  await expect(page.locator(".gallery-thumbnails")).toHaveCount(0);
  await info.getByRole("button", { name: "Изменить магазин" }).click();
  const picker = page.getByRole("dialog", { name: "Ваш город и магазин" });
  await picker.getByRole("radio", { name: /Танкистов/ }).check();
  await expect(picker).not.toBeVisible();
  // У Танкистов остаток 0, но товар лежит на Рахова и Фридриха: метка
  // называет магазины с наличием вместо обещания «скоро в наличии».
  await expect(info.locator(".availability")).toHaveText(
    "Есть в магазинах: Рахова, 64/70а · Фридриха Энгельса, 4",
  );
  await info.getByRole("button", { name: "Изменить магазин" }).click();
  await picker.getByRole("button", { name: "Энгельс", exact: true }).click();
  await picker.getByRole("radio", { name: /Фридриха/ }).check();
  // Цена Энгельса выше московской… саратовской: 3 590 ₽ против 3 490 ₽.
  await expect(info.locator(".product-price strong")).toContainText(/3\s?590/);
  await expect(info.locator(".availability")).toHaveText("В наличии");
});

test("product page separates compatibility from the description", async ({
  page,
}) => {
  await open(page, "/product/fx-vmate-pro-2");
  const section = page.locator(".product-description");
  await expect(section.locator("p").first()).toHaveText(
    "Компактное устройство со сменными картриджами, регулировкой затяжки и зарядкой Type-C.",
  );
  // Совместимость приходит из МойСклад дописанной в описание — страница
  // показывает её отдельным блоком с новой строки.
  const compat = section.locator(".product-description__compat");
  await expect(compat).toHaveText("Совместимость: картриджи VMATE серии Pro.");
  // Совместимость начинается с новой строки — ниже абзаца описания.
  const paragraph = await section.locator("p").first().boundingBox();
  const compatBox = await compat.boundingBox();
  expect(compatBox.y).toBeGreaterThanOrEqual(paragraph.y + paragraph.height);
});

test("catalog card flips through photos when a product has several", async ({
  page,
}) => {
  await open(page);
  // Фикстура: у молочного улуна три фото — карточка получает стрелки
  // и точки; однофото-товары управляющих элементов не имеют.
  const card = page.locator(".product-card", {
    hasText: "Молочный улун",
  });
  await expect(card).toBeVisible();
  const visual = card.locator(".product-card__visual");
  const front = visual.locator("img.product-image__front");
  await expect(front).toHaveAttribute("src", "/images/fx-tea.webp");
  const dots = card.locator(".product-card__dot");
  await expect(dots).toHaveCount(3);
  await expect(dots.nth(0)).toHaveClass(/product-card__dot--active/);
  // Стрелки проявляются только по hover: вне подсказки мыши прозрачны.
  const next = card.getByRole("button", { name: "Следующее фото товара" });
  await expect(next).toHaveCSS("opacity", "0");
  await visual.hover();
  // Листание зациклено: шаг назад с первого фото показывает последнее.
  await card.getByRole("button", { name: "Предыдущее фото товара" }).click();
  await expect(front).toHaveAttribute("src", "/images/fx-liquid-2.webp");
  await expect(dots.nth(2)).toHaveClass(/product-card__dot--active/);
  // Шаг вперёд с последнего возвращает на первое, дальше — второе.
  await next.click();
  await expect(front).toHaveAttribute("src", "/images/fx-tea.webp");
  await expect(dots.nth(0)).toHaveClass(/product-card__dot--active/);
  await next.click();
  await expect(front).toHaveAttribute("src", "/images/fx-liquid-1.webp");
  await expect(dots.nth(1)).toHaveClass(/product-card__dot--active/);
  // Клик по фото по-прежнему ведёт в карточку товара.
  await visual.locator(".product-card__link").click();
  await expect(page).toHaveURL(/\/product\/fx-tea-oolong/);
});

test("product page gallery flips through photos", async ({ page }) => {
  await open(page, "/product/fx-tea-oolong");
  const gallery = page.locator(".product-gallery");
  const window = gallery.locator(".product-gallery__window");
  const front = window.locator("img.product-image__front");
  await expect(front).toHaveAttribute("src", "/images/fx-tea.webp");
  // Миниатюры — позиция галереи: три, активна первая.
  const thumbs = gallery.locator(".gallery-thumbnails button");
  await expect(thumbs).toHaveCount(3);
  await expect(thumbs.nth(0)).toHaveAttribute("aria-pressed", "true");
  // Стрелки проявляются по hover: вне подсказки мыши прозрачны.
  const next = gallery.getByRole("button", { name: "Следующее фото товара" });
  await expect(next).toHaveCSS("opacity", "0");
  await window.hover();
  await next.click();
  await expect(front).toHaveAttribute("src", "/images/fx-liquid-1.webp");
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "true");
  // Миниатюра — прямой переключатель на третье фото.
  await thumbs.nth(2).click();
  await expect(front).toHaveAttribute("src", "/images/fx-liquid-2.webp");
  await expect(thumbs.nth(2)).toHaveAttribute("aria-pressed", "true");
  // Листание зациклено: два шага назад с последнего — на первое.
  const prev = gallery.getByRole("button", { name: "Предыдущее фото товара" });
  await prev.click();
  await prev.click();
  await expect(front).toHaveAttribute("src", "/images/fx-tea.webp");
  await expect(thumbs.nth(0)).toHaveAttribute("aria-pressed", "true");
});

test("instant filters: availability is on by default, photo filter removed", async ({
  page,
}) => {
  await open(page);
  const sidebar = page.locator(".catalog-sidebar");
  // Фильтр наличия включён с открытия сайта, но это состояние по умолчанию:
  // чипов активных фильтров нет — WB/Ozon подсвечивают только явно
  // применённые фильтры.
  const available = sidebar.getByLabel("Только в наличии");
  await expect(available).toBeChecked();
  await expect(page.locator(".filter-chips")).toHaveCount(0);
  // Фильтра «только с фотографиями» больше нет (убран по решению владельца
  // 10.10.2026) — в сайдбаре единственный чекбокс наличия.
  await expect(sidebar.getByRole("checkbox")).toHaveCount(1);
  await expect(sidebar.getByLabel("Только с фотографией")).toHaveCount(0);
  await available.uncheck();
  await expect(page).toHaveURL(/available=0/);
  // Позиции с нулевым остатком в выбранном магазине возвращаются в выдачу:
  // ассортимент точки — 30 позиций, страница отдаёт 24. Бейдж нулевого
  // остатка получают только позиции с нулём по всей сети — на первой
  // странице это ARQA Premium; проданный б/у Smoant Pasito с его бейджем
  // «Нет в наличии» уезжает в хвост сортировки (вторая страница), а позиции,
  // лежащие в других магазинах, бейджа не получают.
  await expect(page.locator(".product-card")).toHaveCount(24);
  await expect(page.locator(".product-card__soon")).toHaveCount(1);
  await expect(page.locator(".product-card__soon")).toHaveText(
    "Скоро в наличии",
  );
  await expect(page.locator(".filter-chips")).toHaveCount(0);
  await sidebar.getByLabel("Только в наличии").check();
  await expect(page).toHaveURL(/available=1/);
  await expect(page.locator(".product-card")).toHaveCount(23);
  // Явно включённый фильтр получает чип: «В наличии» + «Сбросить всё».
  await expect(page.locator(".filter-chips li")).toHaveCount(2);
  await page
    .locator(".filter-chips")
    .getByRole("button", { name: "В наличии" })
    .click();
  // Снятие чипа выключает фильтр явно (available=0): строгий магазинный
  // режим сохраняется, выдачей становится весь ассортимент точки —
  // включая позиции с нулевым остатком.
  await expect(page).toHaveURL(/available=0/);
  await expect(page.locator(".product-card")).toHaveCount(24);
  await expect(page.locator(".filter-chips")).toHaveCount(0);
});

test("search field in catalog shows live suggestions", async ({ page }) => {
  await open(page);
  // Поле поиска доступно прямо в каталоге, без перехода на /search.
  const field = page.getByLabel("Поиск по каталогу", { exact: true });
  await expect(field).toBeVisible();
  await field.fill("улун");
  const suggest = page.getByRole("listbox", { name: "Подсказки поиска" });
  await expect(suggest.getByRole("option").first()).toContainText("улун", {
    ignoreCase: true,
  });
  // Клик по подсказке ведёт на страницу товара.
  await suggest.getByRole("option").first().click();
  await expect(page).toHaveURL(/\/product\//);
});

test("category descendants, search, missing image and API pagination", async ({
  page,
  request,
}) => {
  await open(page, "/catalog/cat-drinks");
  // Фильтр наличия по умолчанию: все три позиции ветки «Напитки»
  // (включая подкатегорию «Чай») на Рахова, 64/70а в наличии.
  await expect(page.locator(".product-card")).toHaveCount(3);
  // Подкатегории на десктопе живут в дереве сайдбара, а не в отдельной
  // горизонтальной навигации (она осталась для мобильного/планшета).
  await page.locator(".catalog-nav").getByRole("link", { name: "Чай" }).click();
  await expect(
    page.getByRole("heading", { name: "Чай", exact: true }),
  ).toBeVisible();
  await open(page, "/search?q=%D1%83%D0%BB%D1%83%D0%BD");
  await expect(page.locator(".product-card")).toHaveCount(1);
  await open(page, "/product/fx-mook-fwrd");
  // Без подтверждённого 18+ заглушка возраста приоритетнее «нет изображения».
  await expect(
    page.locator(".product-gallery").getByRole("img", {
      name: "Изображение доступно только совершеннолетним пользователям",
    }),
  ).toBeVisible();
  // Полный состав каталога — только с подтверждением 18+; анонимный запрос
  // вернул бы общедоступные 6. Из 32 товаров фикстуры не публикуются два:
  // позиция скрытой служебной папки «Ремонт Клиентов» и товар в корне
  // «Новая папка» без классификации.
  const response = await request.get("/api/products?limit=2&page=2", {
    headers: { cookie: "bunker-age-confirmed=true" },
  });
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({
    // Фикстура выросла до 30 публикуемых позиций (пагинация по 2).
    total: 30,
    page: 2,
    pageCount: 15,
  });
});

test("suggest API matches names and slugs", async ({ request }) => {
  const response = await request.get(
    "/api/products/suggest?q=%D1%83%D0%BB%D1%83%D0%BD",
  );
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  expect(payload.items.length).toBeGreaterThan(0);
  expect(payload.items[0]).toMatchObject({
    name: expect.stringContaining("улун"),
  });
  expect(payload.items[0]).not.toHaveProperty("images");
});

test("page in URL survives the price-filter sync (pagination regression)", async ({
  page,
}) => {
  // Регрессия: вотчер черновика цены реагировал на любую смену query
  // (в том числе ?page=) и через дебаунс эмитил «apply», который стирал
  // page и возвращал пользователя на первую страницу каталога.
  // Обзор сети (allStores=1) — 28 позиций: page=2 существует (4 карточки),
  // и параметр в URL должен пережить синхронизацию черновика цены.
  await open(page, "/catalog?allStores=1&page=2");
  await expect(page.locator(".product-card")).toHaveCount(4);
  await page.waitForTimeout(900);
  await expect(page).toHaveURL(/page=2/);
});

test("scope toggle switches between the store and the whole network", async ({
  page,
}) => {
  // Строгий магазинный режим по умолчанию: точка Рахова, 64/70а — 23
  // позиции с остатком. Переключатель охвата в шапке каталога возвращает
  // обзор всей сети (28 позиций с остатком — две страницы), чип «Вся сеть»
  // снимает обзор обратно к строгому режиму.
  await open(page);
  const scope = page.getByRole("group", { name: "Охват товаров" });
  await expect(scope.getByRole("button", { name: "Магазин" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".product-card")).toHaveCount(23);
  await scope.getByRole("button", { name: "Вся сеть" }).click();
  await expect(page).toHaveURL(/allStores=1/);
  await expect(page.locator(".product-card")).toHaveCount(24);
  await expect(page.locator(".filter-chips")).toContainText("Вся сеть");
  // Чип снимает обзор: возврат к строгому режиму без перезагрузки.
  await page
    .locator(".filter-chips")
    .getByRole("button", { name: "Вся сеть" })
    .click();
  await expect(page).not.toHaveURL(/allStores=1/);
  await expect(page.locator(".product-card")).toHaveCount(23);
  await expect(page.locator(".filter-chips")).toHaveCount(0);
});

test("search respects the selected store and offers the network fallback", async ({
  page,
}) => {
  // Поиск по магазину: «зажигалка» есть в сети, но на Рахова, 64/70а её
  // нет — строгий режим даёт пустой результат и кнопку обзора сети,
  // которая возвращает позицию из другой точки. Сортировка выдачи
  // переезжает в результаты вместе с запросом — поиск не выбрасывает
  // из контекста каталога.
  await open(page, "/catalog");
  await page.getByLabel("Сортировка").selectOption("price-asc");
  const field = page.getByLabel("Поиск по каталогу", { exact: true });
  await field.fill("зажигалка");
  await page.getByRole("button", { name: "Найти" }).click();
  await expect(page).toHaveURL(/\/search\?sort=price-asc&q=/);
  await expect(
    page.getByRole("heading", {
      name: "В магазине Рахова, 64/70а ничего не нашлось",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Показать всю сеть" }).click();
  await expect(page).toHaveURL(/allStores=1/);
  await expect(page.locator(".product-card")).toHaveCount(1);
  await expect(
    page.locator(".product-card").filter({ hasText: "Cricket" }),
  ).toBeVisible();
  // Товар из другой точки честно называет магазин, где он лежит.
  await expect(page.locator(".availability").first()).toContainText(
    "Есть в магазине",
  );
});

test("empty store falls back to the network listing", async ({ page }) => {
  // Точка без остатков (2-я Садовая, 4 в фикстуре пуста): строгий режим
  // показывает пустое состояние с прямой кнопкой обзора сети — товары
  // сети не пропадают, а открываются одним действием.
  await page.context().clearCookies({ name: "bunker-store" });
  await page.context().addCookies([
    {
      name: "bunker-store",
      value: "store-b4",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  await open(page, "/catalog");
  await expect(
    page.getByRole("heading", {
      name: "В магазине 2-я Садовая, 4 ничего не нашлось",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Показать всю сеть" }).click();
  await expect(page).toHaveURL(/allStores=1/);
  await expect(page.locator(".product-card")).toHaveCount(24);
});

test("adjacent API returns category neighbours", async ({ request }) => {
  // Соседи регулируемого товара до подтверждения 18+ не отдаются (403).
  const headers = { cookie: "bunker-age-confirmed=true" };
  const response = await request.get("/api/products/fx-vmate-pro-2/adjacent", {
    headers,
  });
  expect(response.ok()).toBe(true);
  // Порядок ветки «Устройства» — витринный (наличие, затем FNV-хеш id):
  // MOOK FWRD → VooPoo VMATE Pro 2 → Pod-система Bunker Classic.
  const { prev, next } = await response.json();
  expect(prev).toMatchObject({ slug: "fx-mook-fwrd", name: "MOOK FWRD" });
  expect(next).toMatchObject({
    slug: "fx-pod-classic",
    name: "Pod-система Bunker Classic",
  });
  expect((await request.get("/api/products/missing/adjacent")).status()).toBe(
    404,
  );
});

test("product page switches to the neighbouring product", async ({ page }) => {
  await open(page, "/product/fx-vmate-pro-2");
  const nav = page.locator("nav.product-adjacent");
  await expect(nav).toBeVisible();
  // Подпись «Следующий →» скрыта от скринридеров (aria-hidden), поэтому
  // ищем ссылку по тексту, а не по доступному имени. Порядок ветки —
  // витринный (см. тест adjacent API): после VMATE Pro 2 идёт Pod-система.
  const next = nav.getByRole("link").filter({ hasText: "Следующий" });
  await expect(next).toContainText("Pod-система Bunker Classic");
  await next.click();
  await expect(page).toHaveURL(/fx-pod-classic/);
  await expect(
    nav.getByRole("link").filter({ hasText: "Предыдущий" }),
  ).toContainText("VooPoo VMATE Pro 2");
});

test("invalid category, product, store and price range return HTTP errors", async ({
  request,
}) => {
  // 404-статусы проверяем прямым запросом с подтверждением возраста:
  // до подтверждения контент страниц не рендерится и маршрут отвечает
  // 200 с гейтом. Браузерные переходы не используются — WebKit гоняет
  // навигации на страницах ошибок.
  const headers = { cookie: "bunker-age-confirmed=true" };
  for (const path of ["/catalog/missing", "/product/missing"]) {
    expect((await request.get(path, { headers })).status()).toBe(404);
  }
  expect((await request.get("/api/products?storeId=missing")).status()).toBe(
    400,
  );
  expect(
    (await request.get("/api/products?minPrice=200&maxPrice=100")).status(),
  ).toBe(400);
});

test("API failure is retryable", async ({ page }) => {
  await open(page);
  let fail = true;
  await page.route("**/api/products?**", async (route) => {
    if (fail) await route.fulfill({ status: 503, body: "Unavailable" });
    else route.fallback();
  });
  await page.getByLabel("Сортировка").selectOption("newest");
  await expect(
    page.getByRole("heading", { name: "Не удалось загрузить товары" }),
  ).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.locator(".product-card").first()).toBeVisible();
});
