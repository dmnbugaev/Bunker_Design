import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { clientIpFromHeaders } = await jiti.import(
  "../server/utils/client-ip.ts",
);

test("X-Forwarded-For: берётся последний (клиент от nginx), не первый", () => {
  // Первый элемент клиент может подделать; nginx дописывает реальный
  // адрес последним.
  assert.equal(
    clientIpFromHeaders(
      { "x-forwarded-for": "1.2.3.4, 10.0.0.2, 10.0.0.1" },
      "127.0.0.1",
    ),
    "10.0.0.1",
  );
});

test("Одиночный X-Forwarded-For принимается", () => {
  assert.equal(
    clientIpFromHeaders({ "x-forwarded-for": "8.8.8.8" }, "127.0.0.1"),
    "8.8.8.8",
  );
});

test("Без X-Forwarded-For используется socket-IP (локальный запуск)", () => {
  assert.equal(clientIpFromHeaders({}, "192.168.1.10"), "192.168.1.10");
  assert.equal(clientIpFromHeaders({}, null), "unknown");
});

test("Мусор и пробелы в списке отфильтровываются", () => {
  assert.equal(
    clientIpFromHeaders(
      { "x-forwarded-for": "  , 203.0.113.7 , " },
      "127.0.0.1",
    ),
    "203.0.113.7",
  );
});

test("X-Real-IP как запасной заголовок прокси", () => {
  assert.equal(
    clientIpFromHeaders({ "x-real-ip": "198.51.100.2" }, "127.0.0.1"),
    "198.51.100.2",
  );
});
