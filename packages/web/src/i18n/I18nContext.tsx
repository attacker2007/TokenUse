import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { StructuredError } from '@tokenuse/core';
import { translations, type Locale, type TranslationDict } from './translations.js';

const LOCALE_STORAGE_KEY = 'tokenuse.locale';
const CURRENCY_STORAGE_KEY = 'tokenuse.currency';

export type CurrencyCode = 'USD' | 'EUR' | 'GBP' | 'JPY';

export const CURRENCY_RATES: Record<CurrencyCode, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 150,
};

type NestedKeyOf<T> = {
  [K in keyof T & string]: T[K] extends Record<string, unknown>
    ? `${K}.${NestedKeyOf<T[K]>}`
    : K;
}[keyof T & string];

export type TranslationKey = NestedKeyOf<TranslationDict>;

export type TranslateFn = (
  key: string,
  params?: Record<string, string | number>,
) => string;

function resolveKey(dict: TranslationDict, key: string): string | undefined {
  const parts = key.split('.');
  let current: unknown = dict;
  for (const part of parts) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'string' ? current : undefined;
}

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    const val = params[k];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

export function isRtlLocale(locale: Locale): boolean {
  return locale === 'ar';
}

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'es' || saved === 'ar') {
      return saved;
    }
  } catch {
    // ignore storage failures
  }
  return 'en';
}

function detectInitialCurrency(): CurrencyCode {
  try {
    const saved = window.localStorage.getItem(CURRENCY_STORAGE_KEY);
    if (saved === 'USD' || saved === 'EUR' || saved === 'GBP' || saved === 'JPY') {
      return saved;
    }
  } catch {
    // ignore storage failures
  }
  return 'USD';
}

interface I18nContextValue {
  locale: Locale;
  dir: 'ltr' | 'rtl';
  currency: CurrencyCode;
  setLocale: (next: Locale) => void;
  setCurrency: (next: CurrencyCode) => void;
  t: TranslateFn;
  translateError: (err: StructuredError) => string;
  formatNumber: (value: number) => string;
  formatCompactNumber: (value: number) => string;
  formatUsd: (value: number) => string;
  formatPct: (value: number) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  initialLocale,
}: {
  children: React.ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(
    () => initialLocale ?? detectInitialLocale(),
  );
  const [currency, setCurrencyState] = useState<CurrencyCode>(
    () => detectInitialCurrency(),
  );

  const dir: 'ltr' | 'rtl' = isRtlLocale(locale) ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage failures
    }
  }, [locale, dir]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CURRENCY_STORAGE_KEY, currency);
    } catch {
      // ignore storage failures
    }
  }, [currency]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const setCurrency = useCallback((next: CurrencyCode) => {
    setCurrencyState(next);
  }, []);

  const t = useCallback<TranslateFn>(
    (key, params) => {
      const dict = translations[locale];
      const raw = resolveKey(dict, key) ?? resolveKey(translations.en, key) ?? key;
      return interpolate(raw, params);
    },
    [locale],
  );

  const translateError = useCallback(
    (err: StructuredError): string => {
      const dict = translations[locale];
      const errorKey = `errors.${err.code}`;
      const matched = resolveKey(dict, errorKey);
      if (matched) {
        return interpolate(matched, err.params);
      }
      const fallback = resolveKey(dict, 'errors.UNKNOWN') ?? 'Error';
      return interpolate(fallback, err.params);
    },
    [locale],
  );

  const formatNumber = useCallback(
    (value: number) => new Intl.NumberFormat(locale).format(value),
    [locale],
  );

  const formatCompactNumber = useCallback(
    (value: number) =>
      new Intl.NumberFormat(locale, {
        notation: 'compact',
        maximumFractionDigits: 1,
      }).format(value),
    [locale],
  );

  const formatUsd = useCallback(
    (value: number) => {
      const converted = value * CURRENCY_RATES[currency];
      const abs = Math.abs(converted);
      if (currency === 'JPY') {
        const maxDigits = abs > 0 && abs < 1 ? 2 : 0;
        return new Intl.NumberFormat(locale, {
          style: 'currency',
          currency: 'JPY',
          minimumFractionDigits: 0,
          maximumFractionDigits: maxDigits,
        }).format(converted);
      }
      const maxDigits = abs > 0 && abs < 0.01 ? 6 : abs > 0 && abs < 1 ? 4 : 2;
      const minDigits = 2;
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: minDigits,
        maximumFractionDigits: Math.max(minDigits, maxDigits),
      }).format(converted);
    },
    [locale, currency],
  );

  const formatPct = useCallback(
    (value: number) =>
      `${new Intl.NumberFormat(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 2,
      }).format(value)}%`,
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      dir,
      currency,
      setLocale,
      setCurrency,
      t,
      translateError,
      formatNumber,
      formatCompactNumber,
      formatUsd,
      formatPct,
    }),
    [
      locale,
      dir,
      currency,
      setLocale,
      setCurrency,
      t,
      translateError,
      formatNumber,
      formatCompactNumber,
      formatUsd,
      formatPct,
    ],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside I18nProvider');
  }
  return ctx;
}
