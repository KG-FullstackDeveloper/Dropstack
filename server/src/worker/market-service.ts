import { Hono } from "hono";
import { getUsdRates } from "../services/exchangeRates";
import type { WorkerEnvironment } from "./types";

const service = new Hono<WorkerEnvironment>();

service.get("/", async (c) => {
  const request = c.req.raw as Request & { cf?: { country?: string; city?: string } };
  let countryCode = request.cf?.country?.toUpperCase() || "";
  let countryName = countryCode;
  let currency = "USD";
  const ip = c.req.header("cf-connecting-ip") || "";
  if (ip) {
    try {
      const response = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, {
        headers: { Accept: "application/json", "User-Agent": "Zelstack-Global-Market/1.0" },
        signal: AbortSignal.timeout(2500),
      });
      if (response.ok) {
        const data = await response.json() as { country_code?: string; country_name?: string; currency?: string };
        if (data.country_code && /^[A-Z]{2}$/i.test(data.country_code)) countryCode = data.country_code.toUpperCase();
        if (data.country_name) countryName = data.country_name;
        if (data.currency && /^[A-Z]{3}$/i.test(data.currency)) currency = data.currency.toUpperCase();
      }
    } catch {
      // Cloudflare's country code and the USD default remain usable when geolocation is unavailable.
    }
  }
  if (!/^[A-Z]{2}$/.test(countryCode)) countryCode = "US";
  if (!countryName) countryName = new Intl.DisplayNames(["en"], { type: "region" }).of(countryCode) || countryCode;
  return c.json({ success: true, data: { countryCode, countryName, currency, rates: await getUsdRates() } });
});

export default service;
