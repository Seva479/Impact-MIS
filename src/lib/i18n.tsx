import React, { createContext, useContext, useEffect, useState } from 'react';

export type AppLang = 'en' | 'mr';

const TRANSLATIONS: Record<string, { en: string; mr: string }> = {
  'nav.super-admin': { en: 'NGO Tenants', mr: 'एनजीओ संस्था' },
  'nav.dashboard': { en: 'MIS Dashboard', mr: 'एमआयएस डॅशबोर्ड' },
  'nav.field-collect': { en: 'Field Collect', mr: 'क्षेत्र डेटा संकलन' },
  'nav.approvals': { en: 'Approvals Queue', mr: 'मंजुरी रांग' },
  'nav.projects': { en: 'Projects & Areas', mr: 'प्रकल्प आणि गावे' },
  'nav.forms': { en: 'Custom Forms', mr: 'कस्टम फॉर्म्स' },
  'nav.finance': { en: 'Finance & Grants', mr: 'अर्थ व अनुदान' },
  'nav.reports': { en: 'Reports & Analytics', mr: 'अहवाल आणि विश्लेषण' },
  'nav.staff': { en: 'Staff & RBAC', mr: 'कर्मचारी व अधिकार' },
  'nav.ngo-profile': { en: 'NGO Profile', mr: 'संस्था प्रोफाइल' },
  'common.signOut': { en: 'Sign Out', mr: 'लॉग आउट' },
  'common.save': { en: 'Save', mr: 'जतन करा' },
  'common.cancel': { en: 'Cancel', mr: 'रद्द करा' },
  'common.exportExcel': { en: 'Export Excel', mr: 'एक्सेल डाउनलोड' },
  'common.exportCsv': { en: 'Export CSV', mr: 'CSV डाउनलोड' },
  'common.printPdf': { en: 'Print / PDF', mr: 'प्रिंट / PDF' },
  'common.downloadDataSheet': { en: 'Download Data Sheet', mr: 'डेटा शीट डाउनलोड' },
  'field.title': { en: 'Field Activity & Mobile Data Collection', mr: 'क्षेत्र उपक्रम व मोबाईल डेटा संकलन' },
  'field.subtitle': {
    en: 'Auto-generated from Admin Targets, Projects & Villages with offline-first IndexedDB auto-sync.',
    mr: 'प्रशासक उद्दिष्टे, प्रकल्प व गावांमधून आपोआप तयार झालेला ऑफलाइन-फर्स्ट फॉर्म.',
  },
  'field.defaultTab': { en: 'Auto-Default Activity Form', mr: 'स्वयंचलित उपक्रम फॉर्म' },
  'field.customTab': { en: 'Custom MIS Forms', mr: 'कस्टम एमआयएस फॉर्म्स' },
  'field.dailyMode': { en: 'Daily Entry Mode', mr: 'दैनिक नोंद मोड' },
  'field.activityMode': { en: 'Activity-Based Entry', mr: 'उपक्रम-आधारित नोंद' },
  'field.submit': { en: 'Submit Activity Record', mr: 'उपक्रम नोंद सबमिट करा' },
  'field.saveOffline': { en: 'Save Offline to Device', mr: 'डिव्हाइसवर ऑफलाइन जतन करा' },
  'finance.title': { en: 'Finance, Grants & Expenditure', mr: 'अर्थ, अनुदान आणि खर्च व्यवस्थापन' },
  'finance.subtitle': {
    en: 'Auto-generated Expenditure Default Form bound to Admin Grants, Budget Heads & Villages.',
    mr: 'प्रशासक अनुदान व बजेट शीर्षांशी थेट जोडलेला स्वयंचलित खर्च नोंद फॉर्म.',
  },
  'finance.tabEntry': { en: 'Expenditure Default Form', mr: 'स्वयंचलित खर्च फॉर्म' },
  'finance.tabGrants': { en: 'Grant Master Config', mr: 'अनुदान मास्टर सेटअप' },
  'finance.tabLedger': { en: 'Ledger & Approvals', mr: 'खर्च नोंदवही व मंजुरी' },
  'forms.title': { en: 'Custom Forms · Auto Dashboard & Report', mr: 'कस्टम फॉर्म्स · स्वयंचलित डॅशबोर्ड व अहवाल' },
  'forms.autoDashboard': { en: 'Auto Dashboard', mr: 'स्वयंचलित डॅशबोर्ड' },
  'forms.autoReport': { en: 'Auto Report', mr: 'स्वयंचलित अहवाल' },
  'reports.title': { en: 'Reports & Analytics Hub', mr: 'केंद्रीय अहवाल आणि विश्लेषण केंद्र' },
  'reports.subtitle': {
    en: 'Unified reports across Projects & Targets, Finance & Grants, and all Custom Forms with AI insights, map view, exports & scheduling.',
    mr: 'प्रकल्प, अर्थ व सर्व कस्टम फॉर्म्सचे एकत्रित अहवाल, नकाशा, एआय विश्लेषण, डाउनलोड व शेड्यूल.',
  },
  'reports.tableView': { en: 'Table', mr: 'तक्ता' },
  'reports.chartView': { en: 'Charts', mr: 'आलेख' },
  'reports.mapView': { en: 'Map', mr: 'नकाशा' },
  'reports.aiSummary': { en: 'Generate AI Analytical Summary', mr: 'एआय विश्लेषणात्मक सारांश तयार करा' },
  'reports.schedule': { en: 'Schedule Email Report', mr: 'ईमेल अहवाल शेड्यूल करा' },
};

interface I18nContextValue {
  lang: AppLang;
  setLang: (l: AppLang) => void;
  t: (key: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  setLang: () => {},
  t: (key, fallback) => TRANSLATIONS[key]?.en ?? fallback ?? key,
});

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<AppLang>(() => {
    try {
      const saved = window.localStorage.getItem('impactmis_lang');
      return saved === 'mr' ? 'mr' : 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('impactmis_lang', lang);
      document.documentElement.lang = lang === 'mr' ? 'mr' : 'en';
    } catch {
      // ignore storage quota
    }
  }, [lang]);

  function setLang(next: AppLang) {
    setLangState(next);
  }

  function t(key: string, fallback?: string): string {
    const entry = TRANSLATIONS[key];
    if (entry) return entry[lang];
    return fallback ?? key;
  }

  return (
    <I18nContext.Provider value={{ lang, setLang, t }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n() {
  return useContext(I18nContext);
}
