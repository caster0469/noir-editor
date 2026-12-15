import i18next from 'i18next'
import en from './en.json'
import ja from './ja.json'

export const locale = i18next.createInstance()
export const localized = locale.init({
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  resources: { en: { translation: en }, ja: { translation: ja } }
})
