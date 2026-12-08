import React, { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './firebase';
import { loadUserLanguagePreference, saveUserLanguagePreference } from './firestoreService';

import en from '../locales/en.json';
import hi from '../locales/hi.json';
import mr from '../locales/mr.json';
import bn from '../locales/bn.json';
import te from '../locales/te.json';
import ta from '../locales/ta.json';
import gu from '../locales/gu.json';
import kn from '../locales/kn.json';
import ml from '../locales/ml.json';
import orLocale from '../locales/or.json';
import pa from '../locales/pa.json';
import asLocale from '../locales/as.json';
import ur from '../locales/ur.json';

export type AppLang =
  | 'en'
  | 'hi'
  | 'mr'
  | 'bn'
  | 'te'
  | 'ta'
  | 'gu'
  | 'kn'
  | 'ml'
  | 'or'
  | 'pa'
  | 'as'
  | 'ur';

export interface LanguageOption {
  code: AppLang;
  name: string;
  nativeName: string;
  dir?: 'ltr' | 'rtl';
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'en', name: 'English', nativeName: 'English', dir: 'ltr' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', dir: 'ltr' },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी', dir: 'ltr' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', dir: 'ltr' },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు', dir: 'ltr' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்', dir: 'ltr' },
  { code: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી', dir: 'ltr' },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ', dir: 'ltr' },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം', dir: 'ltr' },
  { code: 'or', name: 'Odia', nativeName: 'ଓଡ଼ିଆ', dir: 'ltr' },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', dir: 'ltr' },
  { code: 'as', name: 'Assamese', nativeName: 'অসমীয়া', dir: 'ltr' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو', dir: 'rtl' },
];

const LOCALE_MAP: Record<AppLang, Record<string, string>> = {
  en,
  hi,
  mr,
  bn,
  te,
  ta,
  gu,
  kn,
  ml,
  or: orLocale,
  pa,
  as: asLocale,
  ur,
};

const VALID_CODES = new Set<string>(SUPPORTED_LANGUAGES.map((l) => l.code));
const LANG_STORAGE_KEY = 'impactmis_lang';

function isValidLang(value: string | null | undefined): value is AppLang {
  return Boolean(value && VALID_CODES.has(value));
}

interface I18nContextValue {
  lang: AppLang;
  setLang: (l: AppLang) => void;
  t: (key: string, fallback?: string) => string;
  languages: LanguageOption[];
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  setLang: () => {},
  t: (key, fallback) => LOCALE_MAP.en[key] ?? fallback ?? key,
  languages: SUPPORTED_LANGUAGES,
});

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<AppLang>(() => {
    try {
      const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
      return isValidLang(saved) ? saved : 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
      document.documentElement.lang = lang;
      const meta = SUPPORTED_LANGUAGES.find((l) => l.code === lang);
      document.documentElement.dir = meta?.dir === 'rtl' ? 'rtl' : 'ltr';
    } catch {
      // ignore storage quota
    }
  }, [lang]);

  // Sync user preference from Firestore when signed in
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (!fbUser?.uid) return;
      void loadUserLanguagePreference().then((remoteLang) => {
        if (isValidLang(remoteLang)) {
          setLangState(remoteLang);
        }
      });
    });
    return () => unsub();
  }, []);

  function setLang(next: AppLang) {
    if (!isValidLang(next)) return;
    setLangState(next);
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    void saveUserLanguagePreference(next);
  }

  function t(key: string, fallback?: string): string {
    const activeDict = LOCALE_MAP[lang];
    if (activeDict && activeDict[key]) return activeDict[key];
    if (LOCALE_MAP.en[key]) return LOCALE_MAP.en[key];
    return fallback ?? key;
  }

  return (
    <I18nContext.Provider value={{ lang, setLang, t, languages: SUPPORTED_LANGUAGES }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n() {
  return useContext(I18nContext);
}

export function useLanguage() {
  return useContext(I18nContext);
}
