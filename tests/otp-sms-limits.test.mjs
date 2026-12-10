/* global process, Response */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// Отдельный процесс/файл: константы otp/config читаются при загрузке —
// здесь фиксируем МАЛЫЙ суточный лимит и большой часовой, чтобы гонки
// проверяли именно глобальный суточный потолок сайта.
const dataDir = await mkdtemp(join(tmpdir(), "bunker-otp-limits-"));
process.env.ACCOUNT_DATA_DIR = dataDir;
process.env.OTP_TTL_SECONDS = "300";
process.env.OTP_MAX_SENDS_PER_HOUR = "100";
process.env.OTP_SMS_DAILY_LIMIT = "2";
process.env.OTP_SECRET = "unit-test-otp-secret";
process.env.MTS_EXOLVE_MIN_BALANCE = "0";

const jiti = createJiti(import.meta.url);
const smsStore = await jiti.import(
  "../server/services/otp/sms/sms-otp-store.ts",
);
const channels = await jiti.import("../server/services/otp/channels.ts");
const userStore = await jiti.import("../server/services/user-store.ts");

function fakeFetch(body, init = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, calls };
}

async function makeUser(phone) {
  return userStore.createUser({
    phone,
    lastName: "Иванов",
    firstName: "Иван",
    middleName: "",
    dateOfBirth: "1990-05-05",
    telegramChatId: "6939112736",
  });
}

test("глобальный суточный лимит: параллельные отправки с разных номеров не обходят потолок", async () => {
  delete process.env.TELEGRAM_SILENT;
  process.env.MTS_EXOLVE_ENABLED = "true";
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  const ok = fakeFetch({ message_id: "m" });
  // OTP_SMS_DAILY_LIMIT=2: пять параллельных отправок с разных номеров —
  // провайдеру уходят ровно 2, остальные отклонены суточным лимитом.
  const users = await Promise.all([
    makeUser("79990000031"),
    makeUser("79990000032"),
    makeUser("79990000033"),
    makeUser("79990000034"),
    makeUser("79990000035"),
  ]);
  const results = await Promise.all(
    users.map((user) =>
      channels.smsChannel.deliver(user, "444444", "login", ok.fetchImpl),
    ),
  );
  assert.equal(results.filter((r) => r.delivered).length, 2);
  assert.equal(ok.calls.length, 2);
  for (const rejected of results.filter((r) => !r.delivered))
    assert.match(rejected.message, /Суточный лимит SMS/);
  const stats = await smsStore.smsSendStats();
  assert.equal(stats.day, 2);
  delete process.env.MTS_EXOLVE_API_KEY;
  delete process.env.MTS_EXOLVE_SENDER_NAME;
});

test("recordSmsSend: параллельная запись не теряет записи", async () => {
  const now = Date.now();
  const phone = "79990000036";
  await Promise.all(
    Array.from({ length: 25 }, (_, index) =>
      smsStore.recordSmsSend(phone, true, now - index * 1000),
    ),
  );
  assert.equal(await smsStore.countPhoneSends(phone, 3_600_000, now), 25);
});
