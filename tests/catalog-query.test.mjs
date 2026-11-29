import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { parseCatalogQuery } = await jiti.import(
  "../shared/utils/catalog-query.ts",
);
const { offeredAtStore, stockedInStore } = await jiti.import(
  "../shared/utils/product.ts",
);

// Строгий магазинный режим (жалоба заказчиков 29.11.2026): выбранный
// магазин по умолчанию отсекает товары других точек; allStores=1 возвращает
// обзорный режим сети. Параметр должен пробиваться из URL в запрос.
test("парсер запроса: allStores читается как явный флаг обзора сети", () => {
  assert.equal(parseCatalogQuery({}).allStores, false);
  assert.equal(parseCatalogQuery({ allStores: "1" }).allStores, true);
  // Мусорные значения не включают обзорный режим — только явная «1».
  assert.equal(parseCatalogQuery({ allStores: "yes" }).allStores, false);
  assert.equal(parseCatalogQuery({ allStores: "0" }).allStores, false);
});

test("хелперы остатка: stockedInStore отличает живой остаток от нулевого", () => {
  const stocked = { storeId: "b1", price: 100, availability: "available" };
  const empty = { storeId: "b1", price: 100, availability: "unavailable" };
  const elsewhere = { storeId: "b2", price: 100, availability: "plenty" };
  const p = { id: "p", offers: [stocked, elsewhere] };
  const zero = { id: "z", offers: [empty] };
  const bare = { id: "x", offers: [] };
  assert.equal(stockedInStore(p, "b1"), true);
  assert.equal(stockedInStore(p, "b2"), true);
  assert.equal(stockedInStore(zero, "b1"), false);
  assert.equal(stockedInStore(bare, "b1"), false);
  // Представленность шире остатка: нулевой оффер тоже считается.
  assert.equal(offeredAtStore(zero, "b1"), true);
  assert.equal(offeredAtStore(bare, "b1"), false);
});
