/**
 * A school's region: which currency it bills in and which clock its day
 * runs on. Stored on Tenant (country, currency, timezone); set from the
 * country the school applied with and changeable in Settings.
 *
 * Currency and time zone validity and a currency's decimal places come from
 * the runtime's own ICU data (Intl), so every ISO 4217 code and IANA zone
 * works, not only the ones listed here.
 */

export interface CountryDefaults {
  name: string;
  currency: string;
  timezone: string;
}

/** Defaults for the countries schools sign up from; anything else is set by hand. */
export const COUNTRIES: Record<string, CountryDefaults> = {
  KE: { name: 'Kenya', currency: 'KES', timezone: 'Africa/Nairobi' },
  UG: { name: 'Uganda', currency: 'UGX', timezone: 'Africa/Kampala' },
  TZ: { name: 'Tanzania', currency: 'TZS', timezone: 'Africa/Dar_es_Salaam' },
  RW: { name: 'Rwanda', currency: 'RWF', timezone: 'Africa/Kigali' },
  BI: { name: 'Burundi', currency: 'BIF', timezone: 'Africa/Bujumbura' },
  SS: { name: 'South Sudan', currency: 'SSP', timezone: 'Africa/Juba' },
  ET: { name: 'Ethiopia', currency: 'ETB', timezone: 'Africa/Addis_Ababa' },
  SO: { name: 'Somalia', currency: 'SOS', timezone: 'Africa/Mogadishu' },
  CD: { name: 'DR Congo', currency: 'CDF', timezone: 'Africa/Kinshasa' },
  ZM: { name: 'Zambia', currency: 'ZMW', timezone: 'Africa/Lusaka' },
  MW: { name: 'Malawi', currency: 'MWK', timezone: 'Africa/Blantyre' },
  ZW: { name: 'Zimbabwe', currency: 'USD', timezone: 'Africa/Harare' },
  MZ: { name: 'Mozambique', currency: 'MZN', timezone: 'Africa/Maputo' },
  ZA: { name: 'South Africa', currency: 'ZAR', timezone: 'Africa/Johannesburg' },
  BW: { name: 'Botswana', currency: 'BWP', timezone: 'Africa/Gaborone' },
  NA: { name: 'Namibia', currency: 'NAD', timezone: 'Africa/Windhoek' },
  NG: { name: 'Nigeria', currency: 'NGN', timezone: 'Africa/Lagos' },
  GH: { name: 'Ghana', currency: 'GHS', timezone: 'Africa/Accra' },
  SL: { name: 'Sierra Leone', currency: 'SLE', timezone: 'Africa/Freetown' },
  LR: { name: 'Liberia', currency: 'LRD', timezone: 'Africa/Monrovia' },
  CM: { name: 'Cameroon', currency: 'XAF', timezone: 'Africa/Douala' },
  EG: { name: 'Egypt', currency: 'EGP', timezone: 'Africa/Cairo' },
  GB: { name: 'United Kingdom', currency: 'GBP', timezone: 'Europe/London' },
  US: { name: 'United States', currency: 'USD', timezone: 'America/New_York' },
  AE: { name: 'United Arab Emirates', currency: 'AED', timezone: 'Asia/Dubai' },
  IN: { name: 'India', currency: 'INR', timezone: 'Asia/Kolkata' },
};

const supported = (key: 'currency' | 'timeZone'): Set<string> => {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  return new Set(intl.supportedValuesOf?.(key) ?? []);
};
const CURRENCIES = supported('currency');
const TIME_ZONES = supported('timeZone');

export function isCurrency(code: string): boolean {
  return CURRENCIES.has(code);
}

export function isTimeZone(zone: string): boolean {
  if (TIME_ZONES.has(zone)) return true;
  // Aliases (e.g. "Africa/Asmera") are valid but not listed.
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** How many decimal places a currency is written with: UGX 0, KES 2, BHD 3. */
export function currencyDecimals(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** "UGX 1,250,000", "KES 12,500.50" (cents only when there are some). */
export function formatAmount(value: number | { toString(): string }, currency: string): string {
  const n = typeof value === 'number' ? value : Number(value.toString());
  const places = currencyDecimals(currency);
  const hasFraction = places > 0 && Math.round(n * 10 ** places) % 10 ** places !== 0;
  return `${currency} ${n.toLocaleString('en-GB', {
    minimumFractionDigits: hasFraction ? places : 0,
    maximumFractionDigits: places,
  })}`;
}

/**
 * The school's calendar date right now, as a UTC-midnight Date (how @db.Date
 * columns are stored). At 01:00 in Kampala it is already tomorrow there while
 * the server's UTC clock still says today.
 */
export function todayIn(timezone: string, now = new Date()): Date {
  let zone = timezone;
  if (!isTimeZone(zone)) zone = 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now); // YYYY-MM-DD
  return new Date(`${parts}T00:00:00Z`);
}
