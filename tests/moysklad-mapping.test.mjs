import assert from "node:assert/strict";
import { after, test } from "node:test";
import process from "node:process";
import { URL } from "node:url";
import { createJiti } from "jiti";

// Имена доп. полей читаются модулем при импорте; состав скрытых складов и
// порядок типов цен — при каждом запросе (задаются env под аккаунт Бункера).
process.env.NUXT_MOYSKLAD_TOKEN = "test-token";
process.env.MOYSKLAD_INTERNAL_STORES = "Склад витрины,СКЛАД Славянская пл.";
process.env.MOYSKLAD_INTERNAL_STORE_PREFIXES = "РЦ";
process.env.MOYSKLAD_PRICE_TYPES = "Розничная,Москва";

const { fetchCatalog, fetchStock } = await createJiti(import.meta.url).import(
  "../server/services/moysklad.ts",
);
const originalFetch = globalThis.fetch;
const Response = globalThis.Response;
after(() => {
  globalThis.fetch = originalFetch;
});

const collection = (rows) => ({ meta: { size: rows.length }, rows });
const liquidFolder = { id: "folder-liq", name: "Жидкости" };
const deviceFolder = { id: "folder-devices", name: "Устройства" };
const drinksFolder = { id: "folder-drinks", name: "Напитки" };
const unknownFolder = { id: "folder-unknown", name: "Новая папка" };
const reference = (id) => ({
  meta: {
    href: `https://api.moysklad.ru/api/remap/1.2/entity/productfolder/${id}`,
  },
});
const price = (name, value) => ({ priceType: { name }, value });
const stores = [
  {
    id: "store-1",
    name: "Центральный",
    pathName: "Саратов",
    address: "ул. Примерная, 1",
  },
  { id: "store-2", name: "Энгельсский", pathName: "Энгельс" },
  // Группа pathName вместо записи в store-cities.ts: город берётся из группы
  // (имя используется в тесте остатков как уникальное учётное имя склада).
  { id: "store-3", name: "Склад без группы", pathName: "Саратов" },
  // Явная привязка города по id публикует розничный склад, даже если его
  // учётное имя осталось в старом списке MOYSKLAD_INTERNAL_STORES.
  {
    id: "889ea0c5-a13d-11f1-0a80-0cd1000ff0d1",
    name: "СКЛАД Славянская пл.",
  },
  // Склад Шевченко — розничная точка «Чапаева, 45» (уточнение владельца
  // 16.12.2026): имя и адрес переопределяются, учётное имя скрыто.
  {
    id: "a7cca6e8-baff-11f1-0a80-00d700417a78",
    name: "СКЛАД ШЕВЧЕНКО",
    address: "старый адрес склада",
  },
  // Склад без города — записи в store-cities.ts и группы pathName нет:
  // учётный склад не публикуется и в офферы не попадает.
  { id: "store-4", name: "Склад без города" },
  { id: "rc-1", name: "РЦ Саратов", pathName: "Саратов" },
  { id: "vitrina", name: "Склад витрины", pathName: "Саратов" },
  {
    id: "archived-1",
    name: "Старый склад",
    pathName: "Саратов",
    archived: true,
  },
];
const products = [
  {
    id: "product-1",
    name: "Жидкость тестовая",
    archived: false,
    description: "Вкус мятный.",
    productFolder: reference("folder-liq"),
    salePrices: [price("Розничная", 120000), price("Москва", 140000)],
    attributes: [
      { name: "Показать на сайте", value: true },
      { name: "Название для сайта", value: "  Жидкость Бункер Классическая  " },
    ],
  },
  {
    id: "product-2",
    name: "Скрытая жидкость",
    archived: false,
    productFolder: reference("folder-liq"),
    salePrices: [price("Розничная", 90000)],
    attributes: [{ name: "Показать на сайте", value: false }],
  },
  {
    id: "product-3",
    name: "Жидкость без цены",
    archived: false,
    productFolder: reference("folder-liq"),
    salePrices: [price("Розничная", 0)],
    attributes: [{ name: "Показать на сайте", value: true }],
  },
  {
    id: "product-4",
    name: "Устройство тестовое",
    archived: false,
    description: "Комплект: устройство, кабель.",
    productFolder: reference("folder-devices"),
    salePrices: [price("Розничная", 0), price("Москва", 900000)],
    attributes: [{ name: "Показать на сайте", value: true }],
  },
  {
    id: "product-5",
    name: "Чай китайский",
    archived: false,
    productFolder: reference("folder-drinks"),
    salePrices: [price("Розничная", 1900)],
    attributes: [{ name: "Показать на сайте", value: true }],
  },
  {
    id: "product-6",
    name: "Товар неклассифицированный",
    archived: false,
    productFolder: reference("folder-unknown"),
    salePrices: [price("Розничная", 30000)],
    attributes: [{ name: "Показать на сайте", value: true }],
  },
];
let hasPublishField = true;
globalThis.fetch = async (input) => {
  const path = new URL(String(input)).pathname;
  const rows = path.endsWith("/entity/store")
    ? stores
    : path.endsWith("/entity/productfolder")
      ? [liquidFolder, deviceFolder, drinksFolder, unknownFolder]
      : path.endsWith("/entity/product")
        ? products
        : path.endsWith("/entity/product/metadata/attributes")
          ? [
              ...(hasPublishField
                ? [
                    {
                      id: "visible-field",
                      name: "Показать на сайте",
                      type: "boolean",
                    },
                  ]
                : []),
              {
                id: "site-name-field",
                name: "Название для сайта",
                type: "string",
              },
            ]
          : path.endsWith("/report/stock/bystore")
            ? [
                {
                  meta: {
                    href: "https://api.moysklad.ru/api/remap/1.2/entity/product/product-1",
                  },
                  stockByStore: [
                    {
                      meta: {
                        href: "https://api.moysklad.ru/api/remap/1.2/entity/store/store-1",
                      },
                      stock: 4,
                      reserve: 2,
                    },
                    {
                      meta: {
                        href: "https://api.moysklad.ru/api/remap/1.2/entity/store/store-2",
                      },
                      stock: 1,
                      reserve: 1,
                    },
                    // Ответ без метаданных: уникальное имя склада работает.
                    { name: "Склад без группы", stock: 7 },
                    // Имя вне снимка каталога надёжно игнорируется.
                    { name: "Неизвестный склад", stock: 100 },
                  ],
                },
              ]
            : [];
  return new Response(JSON.stringify(collection(rows)), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

test("publish/site-name fields, price types, city groups and legal policy", async () => {
  const snapshot = await fetchCatalog();
  assert.deepEqual(snapshot.products.map((product) => product.name).sort(), [
    "Жидкость Бункер Классическая",
    "Устройство тестовое",
    "Чай китайский",
  ]);
  const liquid = snapshot.products.find(
    (product) => product.id === "product-1",
  );
  // «Название для сайта» обрезается по краям и заменяет учётное имя.
  assert.equal(liquid.name, "Жидкость Бункер Классическая");
  // Само поле «Название для сайта» не попадает в публичные характеристики.
  assert.equal(
    liquid.attributes.some(
      (attribute) => attribute.name === "Название для сайта",
    ),
    false,
  );
  assert.equal(liquid.legalClass, "REGULATED_NICOTINE");
  assert.equal(liquid.description, "Вкус мятный.");
  // Единица цены единая для всего каталога (особый случай чая за грамм
  // принадлежал ProHook и не переносится).
  assert.equal(liquid.unit, "1 шт");
  // Типы цен из MOYSKLAD_PRICE_TYPES: у товара есть «Розничная» — она и
  // используется для всех магазинов, «Москва» не подмешивается.
  assert.equal(liquid.offers.length, 5);
  assert.ok(liquid.offers.every((offer) => offer.price === 120000));
  const device = snapshot.products.find(
    (product) => product.id === "product-4",
  );
  // «Розничной» нет — берётся следующий тип из списка («Москва»).
  assert.ok(device.offers.every((offer) => offer.price === 900000));
  assert.equal(device.legalClass, "REGULATED_DEVICE");
  const tea = snapshot.products.find((product) => product.id === "product-5");
  assert.equal(tea.unit, "1 шт");
  assert.equal(
    tea.offers.every((offer) => offer.price === 1900),
    true,
  );
  // Города собираются из групп складов (pathName) транслитерацией; склад
  // без города (записи и группы) не публикуется — группы «Магазины» нет.
  assert.deepEqual(snapshot.meta.cities.map((city) => city.id).sort(), [
    "engels",
    "saratov",
  ]);
  assert.equal(
    snapshot.meta.stores.find((store) => store.id === "store-1")?.cityId,
    "saratov",
  );
  assert.equal(
    snapshot.meta.stores.find((store) => store.id === "store-2")?.cityId,
    "engels",
  );
  assert.ok(!snapshot.meta.stores.some((store) => store.id === "store-4"));
  assert.ok(
    snapshot.products.every((product) =>
      product.offers.every((offer) => offer.storeId !== "store-4"),
    ),
  );
  // Служебные склады (env-имена и префиксы) и архивные не публикуются;
  // явно сопоставленный розничный склад «Славянская пл.» публикуется.
  assert.equal(snapshot.meta.stores.length, 5);
  const slavyanskaya = snapshot.meta.stores.find(
    (store) => store.id === "889ea0c5-a13d-11f1-0a80-0cd1000ff0d1",
  );
  assert.equal(slavyanskaya?.name, "Славянская площадь, 2");
  assert.equal(slavyanskaya?.cityId, "saratov");
  assert.equal(slavyanskaya?.address, "Славянская площадь, 2");
  // Склад Шевченко публикуется как точка «Чапаева, 45» (Саратов): имя,
  // адрес и часы из server/data/store-*.ts, а не из учётных данных склада.
  const chapaeva45 = snapshot.meta.stores.find(
    (store) => store.id === "a7cca6e8-baff-11f1-0a80-00d700417a78",
  );
  assert.equal(chapaeva45?.name, "Чапаева, 45");
  assert.equal(chapaeva45?.cityId, "saratov");
  assert.equal(chapaeva45?.address, "ул. Чапаева, 45");
  assert.equal(chapaeva45?.hours, "Ежедневно, 9:00–23:00");
  assert.ok(!snapshot.meta.stores.some((store) => store.name === "РЦ Саратов"));
  assert.ok(
    !snapshot.meta.stores.some((store) => store.name === "Склад витрины"),
  );
  // Адрес берётся из «МойСклад», когда локальное обогащение не заполнено.
  assert.equal(
    snapshot.meta.stores.find((store) => store.id === "store-1")?.address,
    "ул. Примерная, 1",
  );
  // Неклассифицированный корень скрыт вместе с товарами.
  assert.ok(
    !snapshot.meta.categories.some(
      (category) => category.name === "Новая папка",
    ),
  );
  assert.ok(!snapshot.products.some((product) => product.id === "product-6"));
});

test("without the publish field all priced active products are included", async () => {
  hasPublishField = false;
  try {
    const snapshot = await fetchCatalog();
    assert.deepEqual(snapshot.products.map((product) => product.name).sort(), [
      "Жидкость Бункер Классическая",
      "Скрытая жидкость",
      "Устройство тестовое",
      "Чай китайский",
    ]);
  } finally {
    hasPublishField = true;
  }
});

test("price fallback without MOYSKLAD_PRICE_TYPES uses first nonzero type", async () => {
  const saved = process.env.MOYSKLAD_PRICE_TYPES;
  delete process.env.MOYSKLAD_PRICE_TYPES;
  try {
    const snapshot = await fetchCatalog();
    const device = snapshot.products.find(
      (product) => product.id === "product-4",
    );
    // Первый ненулевой тип самого товара — «Москва».
    assert.ok(device.offers.every((offer) => offer.price === 900000));
  } finally {
    if (saved) process.env.MOYSKLAD_PRICE_TYPES = saved;
  }
});

test("stock uses warehouse IDs despite renamed or duplicate accounting names", async () => {
  const snapshot = await fetchCatalog();
  const mockedFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify(
        collection([
          {
            meta: {
              href: "https://api.moysklad.ru/api/remap/1.2/entity/product/product-1",
            },
            stockByStore: [
              {
                meta: {
                  href: "https://api.moysklad.ru/api/remap/1.2/entity/store/store-1?expand=foo",
                },
                name: "Старое имя",
                stock: 7,
                reserve: 2,
              },
              {
                meta: {
                  href: "https://api.moysklad.ru/api/remap/1.2/entity/store/store-2",
                },
                stock: 3,
                reserve: 1,
              },
              // Служебный склад, отсутствующий в снимке: остаток игнорируется.
              {
                meta: {
                  href: "https://api.moysklad.ru/api/remap/1.2/entity/store/rc-1",
                },
                stock: 100,
              },
              { name: "Неуникальное имя", stock: 100 },
            ],
          },
        ]),
      ),
    );
  try {
    const stocked = await fetchStock(snapshot);
    const offers = stocked.products.find(
      (product) => product.id === "product-1",
    ).offers;
    // 7−2=5 → «Много»; 3−1=2 → «В наличии»; без записи → «Нет».
    assert.equal(
      offers.find((offer) => offer.storeId === "store-1").availability,
      "plenty",
    );
    assert.equal(
      offers.find((offer) => offer.storeId === "store-2").availability,
      "available",
    );
    assert.equal(
      offers.find((offer) => offer.storeId === "store-3").availability,
      "unavailable",
    );
    // Точные остатки для проверки запросов на резерв: server-only.
    assert.equal(stocked.stockDetail["product-1"]["store-1"], 5);
    assert.equal(stocked.stockDetail["product-1"]["store-2"], 2);
  } finally {
    globalThis.fetch = mockedFetch;
  }
});

test("stock thresholds and name-only fallback entries", async () => {
  const snapshot = await fetchCatalog();
  const stocked = await fetchStock(snapshot);
  const offers = stocked.products.find(
    (product) => product.id === "product-1",
  ).offers;
  // 4−2=2 → «В наличии»; 1−1=0 → «Нет в наличии»; 7 по имени → «Много».
  assert.equal(
    offers.find((offer) => offer.storeId === "store-1").availability,
    "available",
  );
  assert.equal(
    offers.find((offer) => offer.storeId === "store-2").availability,
    "unavailable",
  );
  assert.equal(
    offers.find((offer) => offer.storeId === "store-3").availability,
    "plenty",
  );
  assert.equal(stocked.stockDetail["product-1"]["store-1"], 2);
  assert.equal(stocked.stockDetail["product-1"]["store-2"], 0);
  assert.equal(stocked.stockDetail["product-1"]["store-3"], 7);
});
