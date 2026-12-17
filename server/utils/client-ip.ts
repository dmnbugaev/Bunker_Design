import { getRequestIP, type H3Event } from "h3";

// Адрес клиента для лимитеров. За nginx socket-IP у всех посетителей один
// (адрес прокси), поэтому ключом лимита он не годится: лимиты сгорают от
// чужих запросов и блокируют весь сайт. nginx дописывает реальный адрес
// клиента последним элементом X-Forwarded-For — берём именно его (не
// первый, который клиент может подделать), с fallback на socket-IP
// для локального запуска без прокси.
export function clientIpFromHeaders(
  headers: Record<string, string | string[] | undefined>,
  socketIp?: string | null,
): string {
  const raw = headers["x-forwarded-for"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value) {
    const parts = value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length) return parts[parts.length - 1]!;
  }
  const real = headers["x-real-ip"];
  const realValue = Array.isArray(real) ? real[0] : real;
  if (realValue) return realValue.trim() || "unknown";
  return socketIp ?? "unknown";
}

export function clientIp(event: H3Event): string {
  const socketIp = getRequestIP(event);
  return clientIpFromHeaders(event.node.req.headers, socketIp);
}
