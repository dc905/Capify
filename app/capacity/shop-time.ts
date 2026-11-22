import type { ShopNow } from "./engine";

/**
 * Current date + minutes-since-midnight in the SHOP's timezone.
 *
 * Why this matters: a Montreal bakery's "Saturday" and "22:00 cutoff" are
 * Montreal time, even if our server runs in UTC or the customer is in Paris.
 * (Runs on the server and in the browser; NOT in the Shopify Function,
 * which has no Intl. The Function uses shop.localTime.date instead.)
 */
export function shopNow(timezone: string, at: Date = new Date()): ShopNow {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
  } catch {
    // Unknown timezone string: fall back to UTC rather than crashing.
    return shopNow("UTC", at);
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}
