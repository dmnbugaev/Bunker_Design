/* global process, Response, console */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// Изолированный каталог данных на процесс тестов (свой, как в
// auth-2fa.test.mjs — каждый *.test.mjs идёт отдельным процессом).
const dataDir = await mkdtemp(join(tmpdir(), "bunker-otp-sms-"));
process.env.ACCOUNT_DATA_DIR = dataDir;
// Константы модуля otp/config читаются при загрузке — фиксируем до импорта.
process.env.OTP_TTL_SECONDS = "300";
process.env.OTP_MAX_SENDS_PER_HOUR = "3";
process.env.OTP_SMS_DAILY_LIMIT = "1000";
process.env.OTP_SECRET = "unit-test-otp-secret";
process.env.MTS_EXOLVE_MIN_BALANCE = "0";

const jiti = createJiti(import.meta.url);
const otpConfig = await jiti.import("../server/services/otp/config.ts");
const exolve = await jiti.import("../server/services/otp/sms/exolve.ts");
const smsStore = await jiti.import(
  "../server/services/otp/sms/sms-otp-store.ts",
);
const channels = await jiti.import("../server/services/otp/channels.ts");
const twoFa = await jiti.import("../server/services/telegram-2fa.ts");
const challenges = await jiti.import(
  "../server/services/auth-challenge-store.ts",
);
const userStore = await jiti.import("../server/services/user-store.ts");
const authCode = await jiti.import("../server/utils/auth-code.ts");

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

// ---- клиент МТС Exolve ----------------------------------------------------

test("sendSms: успех — официальный эндпоинт, Bearer, тело {number,destination,text}", async () => {
  const savedKey = process.env.MTS_EXOLVE_API_KEY;
  const savedSender = process.env.MTS_EXOLVE_SENDER_NAME;
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  const ok = fakeFetch({ message_id: "439166538239448536" });
  const result = await exolve.sendSms(
    "79992223344",
    "Бункер: ваш код подтверждения — 123456",
    ok.fetchImpl,
  );
  assert.deepEqual(result, { ok: true, messageId: "439166538239448536" });
  assert.equal(ok.calls[0].url, "https://api.exolve.ru/messaging/v1/SendSMS");
  assert.equal(ok.calls[0].options.method, "POST");
  assert.equal(ok.calls[0].options.headers.authorization, "Bearer unit-key");
  assert.deepEqual(JSON.parse(ok.calls[0].options.body), {
    number: "BUNKER",
    destination: "79992223344",
    text: "Бункер: ваш код подтверждения — 123456",
  });
  if (savedKey === undefined) delete process.env.MTS_EXOLVE_API_KEY;
  else process.env.MTS_EXOLVE_API_KEY = savedKey;
  if (savedSender === undefined) delete process.env.MTS_EXOLVE_SENDER_NAME;
  else process.env.MTS_EXOLVE_SENDER_NAME = savedSender;
});

test("sendSms: ошибки API классифицируются, сеть не ретраится", async () => {
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  // 401 — невалидный ключ.
  const unauthorized = fakeFetch(
    { error: "authorization token is invalid" },
    { status: 401 },
  );
  assert.equal(
    (await exolve.sendSms("79990000000", "x", unauthorized.fetchImpl)).kind,
    "auth",
  );
  // 400 «номер не принадлежит клиенту» — проблема отправителя.
  const sender = fakeFetch(
    { error: "fail to get number info/number does not belong to the client" },
    { status: 400 },
  );
  assert.equal(
    (await exolve.sendSms("79990000000", "x", sender.fetchImpl)).kind,
    "invalid-sender",
  );
  // Реальный ответ Exolve 404: сообщение вложено в объект error.
  const missingSender = fakeFetch(
    { error: { message: "alpha_name not found" } },
    { status: 404 },
  );
  const missingResult = await exolve.sendSms(
    "79990000000",
    "x",
    missingSender.fetchImpl,
  );
  assert.equal(missingResult.kind, "invalid-sender");
  assert.equal(missingResult.description, "alpha_name not found");
  // 400 «номер получателя не разрешён» (неактивированный аккаунт).
  const permitted = fakeFetch(
    { error: "destination is not permitted for delivery" },
    { status: 400 },
  );
  assert.equal(
    (await exolve.sendSms("79990000000", "x", permitted.fetchImpl)).kind,
    "not-permitted",
  );
  // Прочий 400.
  const bad = fakeFetch({ error: "unknown field" }, { status: 400 });
  assert.equal(
    (await exolve.sendSms("79990000000", "x", bad.fetchImpl)).kind,
    "bad-request",
  );
  // Сетевой сбой/таймаут — ровно один вызов, без авто-ретраев.
  let networkCalls = 0;
  const networkError = async () => {
    networkCalls += 1;
    throw new Error("fetch failed");
  };
  const network = await exolve.sendSms("79990000000", "x", networkError);
  assert.equal(network.ok, false);
  assert.equal(network.kind, "network");
  assert.equal(networkCalls, 1);
  delete process.env.MTS_EXOLVE_API_KEY;
  delete process.env.MTS_EXOLVE_SENDER_NAME;
});

test("sendSms без ключа/имени отправителя — явное not-configured", async () => {
  const ok = fakeFetch({ message_id: "1" });
  const result = await exolve.sendSms("79990000000", "x", ok.fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "not-configured");
  assert.equal(ok.calls.length, 0);
});

test("fetchBalance: баланс+кредитный лимит, кэш 5 минут, ошибка → null", async () => {
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  exolve.resetBalanceCache();
  const ok = fakeFetch({ balance: 10, credit_limit: 90 });
  assert.equal(await exolve.fetchBalance(ok.fetchImpl), 100);
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].url, "https://api.exolve.ru/finance/v1/GetBalance");
  // Кэш: повторный вызов не ходит в сеть (даже с другим fetch).
  const unused = fakeFetch({ balance: 999 });
  assert.equal(await exolve.fetchBalance(unused.fetchImpl), 100);
  assert.equal(unused.calls.length, 0);
  // После сброса кэша ошибка сети не пробрасывается.
  exolve.resetBalanceCache();
  const failing = async () => {
    throw new Error("timeout");
  };
  assert.equal(await exolve.fetchBalance(failing), null);
  exolve.resetBalanceCache();
  delete process.env.MTS_EXOLVE_API_KEY;
  delete process.env.MTS_EXOLVE_SENDER_NAME;
});

test("тексты SMS умещаются в один сегмент (70 UCS-2)", () => {
  for (const purpose of ["login", "reset"]) {
    const sms = channels.smsCodeMessage("123456", purpose);
    assert.ok(sms.length <= 70, `${purpose}: ${sms.length} символов`);
    assert.ok(sms.includes("Никому не сообщайте"));
  }
  assert.match(channels.smsCodeMessage("123456", "login"), /^Бункер: /);
  assert.ok(twoFa.authCodeMessage("123456", "login").includes("5 минут"));
});

// ---- журнал и лимиты SMS ---------------------------------------------------

test("счётчики SMS: окно часа, календарные сутки, статистика", async () => {
  // Середина UTC-дня: ±2 часа никогда не пересекают календарную
  // границу Саратова (UTC+4) — тест не зависит от времени запуска.
  const now = new Date();
  now.setUTCHours(12, 0, 0, 0);
  const nowMs = now.getTime();
  await smsStore.recordSmsSend("79990000001", true, nowMs - 30 * 60_000);
  await smsStore.recordSmsSend("79990000001", false, nowMs - 30 * 60_000);
  await smsStore.recordSmsSend("79990000001", true, nowMs - 2 * 60 * 60_000);
  assert.equal(
    await smsStore.countPhoneSends("79990000001", 60 * 60_000, nowMs),
    2,
  );
  assert.equal(
    await smsStore.countPhoneSends("79990000002", 60 * 60_000, nowMs),
    0,
  );
  const stats = await smsStore.smsSendStats(nowMs);
  assert.equal(stats.day, 3);
  assert.equal(stats.dayOk, 2);
  assert.equal(stats.dayFailed, 1);
});

// ---- каналы доставки --------------------------------------------------------

async function makeUser(overrides = {}) {
  return userStore.createUser({
    phone: "79990000010",
    lastName: "Иванов",
    firstName: "Иван",
    middleName: "",
    dateOfBirth: "1990-05-05",
    telegramChatId: "6939112736",
    ...overrides,
  });
}

test("доступность каналов: Telegram по умолчанию, SMS при номере, рубильник", async () => {
  const savedEnabled = process.env.MTS_EXOLVE_ENABLED;
  // Решение по Bunker: SMS по умолчанию ВЫКЛЮЧЕН до явной настройки
  // (без MTS_EXOLVE_ENABLED=true канал недоступен даже с номером).
  delete process.env.MTS_EXOLVE_ENABLED;
  const defaultOff = await makeUser({ phone: "79990000009" });
  assert.deepEqual(channels.availableChannels(defaultOff), ["telegram"]);
  process.env.MTS_EXOLVE_ENABLED = "true";
  const withChat = await makeUser();
  assert.deepEqual(channels.availableChannels(withChat), ["telegram", "sms"]);
  const noChat = await userStore.createUser({
    phone: "79990000011",
    lastName: "Петров",
    firstName: "Пётр",
    middleName: "",
    dateOfBirth: "1990-05-05",
  });
  // Без чата остаётся только SMS — вход и восстановление работают.
  assert.deepEqual(channels.availableChannels(noChat), ["sms"]);
  // Рубильник MTS_EXOLVE_ENABLED=false прячет SMS отовсюду.
  process.env.MTS_EXOLVE_ENABLED = "false";
  assert.deepEqual(channels.availableChannels(withChat), ["telegram"]);
  assert.deepEqual(channels.availableChannels(noChat), []);
  if (savedEnabled === undefined) delete process.env.MTS_EXOLVE_ENABLED;
  else process.env.MTS_EXOLVE_ENABLED = savedEnabled;
});

test("SMS-канал: silence не тратит лимиты, not-configured не считается отправкой", async () => {
  const savedSilent = process.env.TELEGRAM_SILENT;
  process.env.MTS_EXOLVE_ENABLED = "true";
  const before = await smsStore.smsSendStats();
  const user = await makeUser({ phone: "79990000012" });
  // Тестовый рубильник: доставки нет, журнал не растёт.
  process.env.TELEGRAM_SILENT = "1";
  let result = await channels.smsChannel.deliver(user, "111111", "login");
  assert.deepEqual(result, {
    delivered: false,
    fatal: false,
    silenced: true,
  });
  assert.equal((await smsStore.smsSendStats()).day, before.day);
  // Без ключа: понятное сообщение, к провайдеру не обращались.
  delete process.env.TELEGRAM_SILENT;
  result = await channels.smsChannel.deliver(user, "111111", "login");
  assert.equal(result.delivered, false);
  assert.ok(result.message);
  assert.equal((await smsStore.smsSendStats()).day, before.day);
  if (savedSilent === undefined) delete process.env.TELEGRAM_SILENT;
  else process.env.TELEGRAM_SILENT = savedSilent;
});

test("SMS-канал: часовой лимит номера останавливает отправку до провайдера", async () => {
  delete process.env.TELEGRAM_SILENT;
  process.env.MTS_EXOLVE_ENABLED = "true";
  // Ключ/альфа-имя заданы: дойдя до провайдера, отправка бы ушла —
  // проверяем, что лимит останавливает раньше (fetch не вызывается).
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  const user = await makeUser({ phone: "79990000013" });
  const now = Date.now();
  // OTP_MAX_SENDS_PER_HOUR=3 — третья запись уже исчерпывает лимит.
  await smsStore.recordSmsSend("79990000013", true, now);
  await smsStore.recordSmsSend("79990000013", true, now);
  await smsStore.recordSmsSend("79990000013", true, now);
  let providerCalls = 0;
  const countingFetch = async () => {
    providerCalls += 1;
    throw new Error("must not be called");
  };
  const result = await channels.smsChannel.deliver(
    user,
    "111111",
    "login",
    countingFetch,
  );
  assert.equal(result.delivered, false);
  assert.match(result.message, /Слишком много SMS/);
  assert.equal(providerCalls, 0);
  delete process.env.MTS_EXOLVE_API_KEY;
  delete process.env.MTS_EXOLVE_SENDER_NAME;
});

test("SMS-канал: успешная доставка пишет журнал, код не попадает в лог", async () => {
  delete process.env.TELEGRAM_SILENT;
  process.env.MTS_EXOLVE_ENABLED = "true";
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  const user = await makeUser({ phone: "79990000014" });
  const ok = fakeFetch({ message_id: "msg-1" });
  const result = await channels.smsChannel.deliver(
    user,
    "654321",
    "login",
    ok.fetchImpl,
  );
  assert.equal(result.delivered, true);
  const raw = JSON.parse(await readFile(join(dataDir, "sms-otp.json"), "utf8"));
  const mine = raw.sends.filter((item) => item.phone === "79990000014");
  assert.equal(mine.length, 1);
  assert.equal(mine[0].ok, true);
  // В тексте SMS — код, но в журнал он не попадает.
  const journal = JSON.stringify(raw);
  assert.ok(!journal.includes("654321"));
  delete process.env.MTS_EXOLVE_API_KEY;
  delete process.env.MTS_EXOLVE_SENDER_NAME;
});

// ---- HMAC и OtpService ------------------------------------------------------

test("hashAuthSecret — HMAC: зависит от OTP_SECRET, кода в хранилище нет", async () => {
  const withA = twoFa.hashAuthSecret("123456");
  process.env.OTP_SECRET = "unit-test-otp-secret-other";
  const withB = twoFa.hashAuthSecret("123456");
  assert.notEqual(withA, withB);
  assert.equal(twoFa.verifyAuthSecret("123456", withB), true);
  process.env.OTP_SECRET = "unit-test-otp-secret";
  assert.equal(twoFa.verifyAuthSecret("123456", withA), true);
});

test("issueAuthCode: канал по умолчанию Telegram, SMS — явно; код живёт в HMAC", async () => {
  const savedSilent = process.env.TELEGRAM_SILENT;
  process.env.TELEGRAM_SILENT = "1";
  process.env.AUTH_TEST_FIXED_CODE = "123456";
  process.env.MTS_EXOLVE_ENABLED = "true";
  const user = await makeUser({ phone: "79990000015" });
  // Без явного канала — Telegram (способ по умолчанию).
  const byDefault = await authCode.issueAuthCode("login-code", user, "login");
  assert.equal(byDefault.ok, true);
  assert.equal(byDefault.channel, "telegram");
  assert.equal(byDefault.delivered, false); // silence
  // Явный SMS (другому пользователю: повторная выдача тому же — cooldown):
  // челлендж с каналом sms.
  const smsUser = await makeUser({ phone: "79990000021" });
  const bySms = await authCode.issueAuthCode(
    "login-code",
    smsUser,
    "login",
    "sms",
  );
  assert.equal(bySms.ok, true);
  assert.equal(bySms.channel, "sms");
  const challenge = await challenges.findChallenge(bySms.challengeId);
  assert.equal(challenge.channel, "sms");
  // Фиксированный код проходит проверку, plaintext в файле нет.
  assert.equal(twoFa.verifyAuthSecret("123456", challenge.secretHash), true);
  const raw = await readFile(join(dataDir, "auth-challenges.json"), "utf8");
  assert.ok(!raw.includes("123456"));
  // У пользователя без чата default — SMS.
  const noChat = await userStore.createUser({
    phone: "79990000016",
    lastName: "Сидоров",
    firstName: "Сидор",
    middleName: "",
    dateOfBirth: "1990-05-05",
  });
  const onlySms = await authCode.issueAuthCode("login-code", noChat, "login");
  assert.equal(onlySms.ok, true);
  assert.equal(onlySms.channel, "sms");
  if (savedSilent === undefined) delete process.env.TELEGRAM_SILENT;
  else process.env.TELEGRAM_SILENT = savedSilent;
  delete process.env.AUTH_TEST_FIXED_CODE;
});

test("issueAuthCode: повторный start — cooldown, явный недоступный канал — ошибка", async () => {
  const savedSilent = process.env.TELEGRAM_SILENT;
  process.env.TELEGRAM_SILENT = "1";
  process.env.MTS_EXOLVE_ENABLED = "true";
  const user = await makeUser({ phone: "79990000022" });
  const first = await authCode.issueAuthCode("login-code", user, "login");
  assert.equal(first.ok, true);
  // Повторная выдача того же вида тому же пользователю — cooldown,
  // удаление прежнего челленджа паузу не обнуляет.
  const again = await authCode.issueAuthCode("login-code", user, "login");
  assert.equal(again.ok, false);
  assert.equal(again.reason, "cooldown");
  assert.ok(again.retryAfterMs > 0);
  // Попытка обойти паузу сменой канала — тот же cooldown.
  const switched = await authCode.issueAuthCode(
    "login-code",
    user,
    "login",
    "sms",
  );
  assert.equal(switched.ok, false);
  assert.equal(switched.reason, "cooldown");
  // Другой вид челленджа (reset) паузой входа не затронут.
  const reset = await authCode.issueAuthCode("reset-code", user, "reset");
  assert.equal(reset.ok, true);
  // Явно запрошенный недоступный канал — ошибка, а не молчаливый fallback;
  // челлендж при этом не создаётся.
  process.env.MTS_EXOLVE_ENABLED = "false";
  const other = await makeUser({ phone: "79990000023" });
  const unavailable = await authCode.issueAuthCode(
    "login-code",
    other,
    "login",
    "sms",
  );
  assert.deepEqual(unavailable, { ok: false, reason: "channel-unavailable" });
  assert.deepEqual(
    await challenges.findLiveChallengesByUser(other.id, "login-code"),
    [],
  );
  // resend на недоступный канал — та же ошибка, живой челлендж не тронут.
  process.env.MTS_EXOLVE_ENABLED = "true";
  const target = await makeUser({ phone: "79990000024" });
  const issued = await authCode.issueAuthCode("login-code", target, "login");
  const live = await challenges.findChallenge(issued.challengeId);
  process.env.MTS_EXOLVE_ENABLED = "false";
  const res = await authCode.resendAuthCode(live, target, "login", "sms");
  assert.deepEqual(res, { ok: false, reason: "channel-unavailable" });
  const after = await challenges.findChallenge(issued.challengeId);
  assert.equal(after.id, issued.challengeId);
  if (savedSilent === undefined) delete process.env.TELEGRAM_SILENT;
  else process.env.TELEGRAM_SILENT = savedSilent;
  process.env.MTS_EXOLVE_ENABLED = "true";
});

test("otpSecret: production без секрета — явная ошибка, иначе dev-fallback", () => {
  const savedSecret = process.env.OTP_SECRET;
  const savedLink = process.env.TELEGRAM_LINK_SECRET;
  const savedEnv = process.env.NODE_ENV;
  delete process.env.OTP_SECRET;
  delete process.env.TELEGRAM_LINK_SECRET;
  // Публичный дев-ключ в production недопустим: fail-fast с подсказкой.
  process.env.NODE_ENV = "production";
  assert.throws(() => otpConfig.otpSecret(), /OTP_SECRET/);
  // Dev/test: фиксированный fallback с предупреждением (без исключения).
  process.env.NODE_ENV = "test";
  assert.equal(otpConfig.otpSecret(), "bunker-otp-hmac-dev");
  // TELEGRAM_LINK_SECRET — допустимый fallback и в production.
  process.env.NODE_ENV = "production";
  process.env.TELEGRAM_LINK_SECRET = "link-secret";
  assert.equal(otpConfig.otpSecret(), "otp:link-secret");
  if (savedSecret === undefined) delete process.env.OTP_SECRET;
  else process.env.OTP_SECRET = savedSecret;
  if (savedLink === undefined) delete process.env.TELEGRAM_LINK_SECRET;
  else process.env.TELEGRAM_LINK_SECRET = savedLink;
  if (savedEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedEnv;
});

test("sms-otp логи: kind и маска номера, без сырых данных провайдера и PII", async () => {
  delete process.env.TELEGRAM_SILENT;
  process.env.MTS_EXOLVE_ENABLED = "true";
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  const user = await makeUser({ phone: "79990000019" });
  const warnings = [];
  const infos = [];
  const originalWarn = console.warn;
  const originalInfo = console.info;
  console.warn = (...args) => warnings.push(args.join(" "));
  console.info = (...args) => infos.push(args.join(" "));
  try {
    // Ошибка провайдера: description с полным номером и переводом строки
    // в лог попасть не должны (PII, log injection).
    const bad = fakeFetch(
      { error: "unknown field 79990000019\nINJECTED" },
      { status: 400 },
    );
    const failed = await channels.smsChannel.deliver(
      user,
      "111111",
      "login",
      bad.fetchImpl,
    );
    assert.equal(failed.delivered, false);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes("kind=bad-request"));
    assert.ok(!warnings[0].includes("79990000019"));
    assert.ok(!warnings[0].includes("INJECTED"));
    assert.ok(!warnings[0].includes("\n"));
    // Успех: message_id санитизируется до безопасного идентификатора.
    const okId = fakeFetch({ message_id: "msg-1\n79990000019" });
    const delivered = await channels.smsChannel.deliver(
      user,
      "222222",
      "login",
      okId.fetchImpl,
    );
    assert.equal(delivered.delivered, true);
    assert.equal(infos.length, 1);
    assert.ok(!infos[0].includes("\n"));
    assert.ok(!infos[0].includes("79990000019"));
    assert.ok(infos[0].includes("+7 999 ***-**-19"));
  } finally {
    console.warn = originalWarn;
    console.info = originalInfo;
    delete process.env.MTS_EXOLVE_API_KEY;
    delete process.env.MTS_EXOLVE_SENDER_NAME;
  }
});

test("SMS-лимиты: Promise.all не обходит часовой лимит номера", async () => {
  delete process.env.TELEGRAM_SILENT;
  process.env.MTS_EXOLVE_ENABLED = "true";
  process.env.MTS_EXOLVE_API_KEY = "unit-key";
  process.env.MTS_EXOLVE_SENDER_NAME = "BUNKER";
  const user = await makeUser({ phone: "79990000020" });
  const ok = fakeFetch({ message_id: "m" });
  // OTP_MAX_SENDS_PER_HOUR=3 (env процесса): 6 параллельных отправок —
  // провайдеру уходят ровно 3, остальные отклонены до обращения к API.
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      channels.smsChannel.deliver(user, "333333", "login", ok.fetchImpl),
    ),
  );
  assert.equal(results.filter((r) => r.delivered).length, 3);
  assert.equal(ok.calls.length, 3);
  assert.equal(await smsStore.countPhoneSends("79990000020", 3_600_000), 3);
  for (const rejected of results.filter((r) => !r.delivered))
    assert.match(rejected.message, /Слишком много SMS/);
  delete process.env.MTS_EXOLVE_API_KEY;
  delete process.env.MTS_EXOLVE_SENDER_NAME;
});

test("resendAuthCode: смена канала аннулирует прежний код и переносит лимиты", async () => {
  const savedSilent = process.env.TELEGRAM_SILENT;
  process.env.TELEGRAM_SILENT = "1";
  process.env.MTS_EXOLVE_ENABLED = "true";
  const user = await makeUser({ phone: "79990000017" });
  // Челлендж «минуту назад» с двумя ошибками ввода и одним повтором.
  const oldHash = twoFa.hashAuthSecret("222222");
  const original = await challenges.createCodeChallenge(
    "login-code",
    user.id,
    oldHash,
    {
      channel: "telegram",
      now: Date.now() - 120_000,
      carry: { attempts: 2, resends: 1 },
    },
  );
  // Смена канала: новый id, прежний аннулирован, счётчики перенесены.
  const switched = await authCode.resendAuthCode(
    await challenges.findChallenge(original.id),
    user,
    "login",
    "sms",
  );
  assert.equal(switched.ok, true);
  assert.equal(switched.switched, true);
  assert.equal(switched.channel, "sms");
  assert.notEqual(switched.challengeId, original.id);
  assert.equal(await challenges.findChallenge(original.id), undefined);
  const fresh = await challenges.findChallenge(switched.challengeId);
  assert.equal(fresh.channel, "sms");
  assert.equal(fresh.attempts, 2);
  assert.equal(fresh.resends, 2);
  // Прежний код больше не действует: хеш заменён.
  assert.equal(twoFa.verifyAuthSecret("222222", fresh.secretHash), false);
  // Свежий челлендж: повтор до истечения паузы отклоняется cooldown'ом.
  const cooled = await authCode.resendAuthCode(fresh, user, "login", "sms");
  assert.equal(cooled.ok, false);
  assert.equal(cooled.reason, "cooldown");
  assert.ok(cooled.retryAfterMs > 0);
  if (savedSilent === undefined) delete process.env.TELEGRAM_SILENT;
  else process.env.TELEGRAM_SILENT = savedSilent;
});

test("resendAuthCode: параллельные повторы — одна отправка, вторая отклонена", async () => {
  process.env.TELEGRAM_SILENT = "1";
  process.env.MTS_EXOLVE_ENABLED = "true";
  const user = await makeUser({ phone: "79990000025" });
  // «Остывший» челлендж (отправлен 2 минуты назад), повторов ещё не было.
  const challenge = await challenges.createCodeChallenge(
    "login-code",
    user.id,
    twoFa.hashAuthSecret("101010"),
    { channel: "telegram", now: Date.now() - 120_000 },
  );
  // Два параллельных resend ОДНОГО объекта: проверки cooldown/MAX_RESENDS
  // и замещение кода обязаны быть атомарными — отправку разрешает одна.
  const results = await Promise.all([
    authCode.resendAuthCode(challenge, user, "login"),
    authCode.resendAuthCode(challenge, user, "login"),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  const loser = results.find((r) => !r.ok);
  assert.ok(
    loser.reason === "cooldown" || loser.reason === "resends-exhausted",
    `loser reason: ${loser.reason}`,
  );
  // Лимит не превышен и активен ровно один челлендж (тот, что у победителя).
  const live = await challenges.findLiveChallengesByUser(user.id, "login-code");
  assert.equal(live.length, 1);
  assert.equal(live[0].resends, 1);
  assert.equal(live[0].id, results.find((r) => r.ok).challengeId);
  delete process.env.TELEGRAM_SILENT;
});

test("resendAuthCode: параллельная смена канала — один победитель, сирот нет", async () => {
  process.env.TELEGRAM_SILENT = "1";
  process.env.MTS_EXOLVE_ENABLED = "true";
  const user = await makeUser({ phone: "79990000026" });
  const original = await challenges.createCodeChallenge(
    "login-code",
    user.id,
    twoFa.hashAuthSecret("202020"),
    {
      channel: "telegram",
      now: Date.now() - 120_000,
      carry: { attempts: 1, resends: 1 },
    },
  );
  // Гонка «сменить на SMS» против «повторить в Telegram»: победитель
  // один; доставляется только код челленджа, оставшегося в сторе.
  const results = await Promise.all([
    authCode.resendAuthCode(original, user, "login", "sms"),
    authCode.resendAuthCode(original, user, "login"),
  ]);
  const winners = results.filter((r) => r.ok);
  assert.equal(winners.length, 1);
  const loser = results.find((r) => !r.ok);
  if (winners[0].switched) {
    // Победила смена канала: прежний челлендж аннулирован, проигравший
    // пришёл уже на несуществующий челлендж — «способ недоступен».
    assert.equal(loser.reason, "channel-unavailable");
    assert.equal(await challenges.findChallenge(original.id), undefined);
  } else {
    // Победил повтор в том же канале: проигравший упёрся в cooldown.
    assert.equal(loser.reason, "cooldown");
  }
  const live = await challenges.findLiveChallengesByUser(user.id, "login-code");
  // Никаких челленджей-сирот от проигравшего: активен ровно челлендж
  // победителя, счётчики перенесены и увеличены ровно на один повтор.
  assert.equal(live.length, 1);
  assert.equal(live[0].id, winners[0].challengeId);
  assert.equal(live[0].channel, winners[0].channel);
  assert.equal(live[0].resends, 2);
  assert.equal(live[0].attempts, 1);
  // Если победила смена канала — прежний челлендж аннулирован.
  if (winners[0].switched)
    assert.equal(await challenges.findChallenge(original.id), undefined);
  delete process.env.TELEGRAM_SILENT;
});

test("resendAuthCode: cooldown и исчерпание повторов", async () => {
  process.env.TELEGRAM_SILENT = "1";
  process.env.MTS_EXOLVE_ENABLED = "true";
  const user = await makeUser({ phone: "79990000018" });
  const issued = await authCode.issueAuthCode("login-code", user, "login");
  // Сразу после выдачи — cooldown.
  const hot = await authCode.resendAuthCode(
    await challenges.findChallenge(issued.challengeId),
    user,
    "login",
  );
  assert.equal(hot.ok, false);
  assert.equal(hot.reason, "cooldown");
  // Исчерпание OTP_MAX_RESENDS=3: каждый раунд — «остывший» челлендж
  // (now − 2 минуты) с перенесённым счётчиком resend'ов, как после
  // предыдущей отправки; после трёх повторов — отказ.
  const challengeWith = (resends) =>
    challenges.createCodeChallenge(
      "login-code",
      user.id,
      twoFa.hashAuthSecret(`c${resends}${Date.now()}`),
      {
        channel: "telegram",
        now: Date.now() - 120_000,
        carry: { attempts: 0, resends },
      },
    );
  for (let round = 1; round <= 3; round += 1) {
    const step = await authCode.resendAuthCode(
      await challengeWith(round - 1),
      user,
      "login",
    );
    assert.equal(step.ok, true, `round ${round}`);
    const after = await challenges.findChallenge(step.challengeId);
    assert.equal(after.resends, round);
  }
  const exhausted = await authCode.resendAuthCode(
    await challengeWith(3),
    user,
    "login",
  );
  assert.deepEqual(exhausted, { ok: false, reason: "resends-exhausted" });
  delete process.env.TELEGRAM_SILENT;
});
