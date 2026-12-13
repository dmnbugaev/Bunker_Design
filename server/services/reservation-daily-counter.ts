import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolveDataDir } from "../utils/data-dir";

interface DailyCounterFile {
  version: 1;
  days: Record<string, number>;
}

const DATA_DIR = resolveDataDir("RESERVATION_DATA_DIR", "reservations");
const COUNTER_FILE = resolve(DATA_DIR, "daily-counter.json");
const LOCK_FILE = `${COUNTER_FILE}.lock`;

function lockTimeoutMs(): number {
  const configured = Number(process.env.RESERVATION_COUNTER_LOCK_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 10_000;
}

export function saratovDayKey(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Saratov",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

async function readCounter(): Promise<DailyCounterFile | null> {
  try {
    const parsed = JSON.parse(
      await readFile(COUNTER_FILE, "utf8"),
    ) as DailyCounterFile;
    if (parsed.version !== 1 || typeof parsed.days !== "object") {
      throw new Error("Некорректный формат daily-counter.json");
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeCounter(counter: DailyCounterFile): Promise<void> {
  const temp = `${COUNTER_FILE}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(counter), { mode: 0o600 });
  await rename(temp, COUNTER_FILE);
}

async function withLock<T>(run: () => Promise<T>): Promise<T> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  const maxAttempts = Math.max(1, Math.ceil(lockTimeoutMs() / 20));
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      handle = await open(LOCK_FILE, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await delay(20);
    }
  }
  if (!handle) throw new Error("Не удалось заблокировать счётчик заявок");
  try {
    return await run();
  } finally {
    await handle.close();
    await rm(LOCK_FILE, { force: true });
  }
}

async function miniAppDailyHighest(day: string): Promise<number> {
  const explicit = process.env.BUNKER_MINIAPP_RESERVATIONS_FILE?.trim();
  const paths = explicit
    ? [resolve(process.cwd(), explicit)]
    : [
        resolve(
          process.cwd(),
          "../Bunker_MiniApp/server/.data/reservations.json",
        ),
        resolve(
          process.cwd(),
          "../BunkerMiniApp/server/.data/reservations.json",
        ),
      ];
  let highest = 0;
  for (const path of paths) {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const parsed = JSON.parse(raw) as {
      reservations?: Array<{ createdAt: string; dailyIndex?: number }>;
    };
    for (const item of parsed.reservations ?? []) {
      if (saratovDayKey(item.createdAt) === day) {
        highest = Math.max(highest, item.dailyIndex ?? 0);
      }
    }
  }
  return highest;
}

/** Общий с мини-приложением номер внутри саратовского календарного дня. */
export async function allocateReservationDailyIndex(
  createdAt: string,
  initialCount: number,
): Promise<number> {
  const day = saratovDayKey(createdAt);
  if (!day) throw new Error("Некорректная дата создания заявки");
  return withLock(async () => {
    const counter = (await readCounter()) ?? { version: 1, days: {} };
    const stored = counter.days[day];
    const current =
      typeof stored === "number" && Number.isFinite(stored)
        ? stored
        : Math.max(initialCount, await miniAppDailyHighest(day));
    const next = current + 1;
    counter.days[day] = next;
    await writeCounter(counter);
    return next;
  });
}
