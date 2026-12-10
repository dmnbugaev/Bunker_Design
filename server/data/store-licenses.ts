import type { StoreLicense } from "../../shared/types/store";

/**
 * Реквизиты лицензий на розничную продажу табачной и никотинсодержащей
 * продукции по торговым объектам (186-ФЗ от 26.06.2026).
 * Ключ — id склада МойСклад (см. server/data/store-addresses.ts).
 */
export const storeLicenses: Readonly<Record<string, StoreLicense>> = {
  "d1cbbf67-353f-11f0-0a80-03f60003d8ef": {
    number: "Л138-01576-64/08622600",
    issuedOn: "03.12.2026",
    validUntil: "03.12.2027",
    authority: "Министерством экономического развития Саратовской области",
  },
  "18c8a0df-5281-11f0-0a80-01b70022a80b": {
    number: "Л138-01576-64/08366559",
    issuedOn: "23.11.2026",
    validUntil: "23.11.2028",
    authority: "Министерством экономического развития Саратовской области",
  },
};
