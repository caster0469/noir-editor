import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Preferences } from '../../../shared/settings'
import { run, updateSettings } from '../features/actions'
import { locale } from '../locales'
import { IconButton } from './IconButton'

export function Settings({
  open,
  preferences,
  onClose
}: {
  open: boolean
  preferences: Preferences
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [current, setCurrent] = useState(preferences)
  const [saved, setSaved] = useState(false)
  const t = locale.t.bind(locale)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      setCurrent(preferences)
      setSaved(false)
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open, preferences])

  const patch = (properties: Partial<Preferences>) => {
    setCurrent((previous) => ({ ...previous, ...properties }))
    setSaved(false)
  }
  const toggles = [
    'fontLigatures',
    'wrap',
    'lineNumbers',
    'minimap',
    'showDotfiles',
    'formatOnSave'
  ] as const
  return (
    <dialog
      ref={dialogRef}
      className="noir-dialog settings-dialog"
      aria-labelledby="settings-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          onClose()
        }
      }}
    >
      <div className="noir-dialog-header">
        <h2 id="settings-dialog-title">{t('settings')}</h2>
        <IconButton label={t('close')} onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const changes = Object.fromEntries(
            Object.entries(current).filter(
              ([key, value]) => preferences[key as keyof Preferences] !== value
            )
          )
          void run(async () => {
            await updateSettings(changes)
            setSaved(true)
          })
        }}
      >
        <div className="settings-grid">
          <label>
            {t('theme')}
            <select
              value={current.theme}
              onChange={(event) =>
                patch({
                  theme: event.target.value === 'light' ? 'light' : 'dark'
                })
              }
            >
              <option value="dark">{t('dark')}</option>
              <option value="light">{t('light')}</option>
            </select>
          </label>
          <label>
            {t('language')}
            <select
              value={current.locale}
              onChange={(event) =>
                patch({ locale: event.target.value === 'ja' ? 'ja' : 'en' })
              }
            >
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </label>
          <label className="full">
            {t('font')}
            <input
              required
              maxLength={80}
              value={current.fontFamily}
              onChange={(event) => patch({ fontFamily: event.target.value })}
            />
          </label>
          <label>
            {t('fontSize')}
            <input
              required
              type="number"
              min={10}
              max={32}
              value={current.fontSize}
              onChange={(event) =>
                patch({ fontSize: event.target.valueAsNumber })
              }
            />
          </label>
          <label>
            {t('lineHeight')}
            <input
              required
              type="number"
              min={1.2}
              max={2.4}
              step="any"
              value={Number.isNaN(current.lineHeight) ? '' : current.lineHeight}
              onChange={(event) =>
                patch({ lineHeight: event.target.valueAsNumber })
              }
            />
          </label>
          <label>
            {t('tabSize')}
            <input
              required
              type="number"
              min={1}
              max={8}
              value={current.tabSize}
              onChange={(event) =>
                patch({ tabSize: event.target.valueAsNumber })
              }
            />
          </label>
          {toggles.map((key) => (
            <label className="full checkbox" key={key}>
              <input
                type="checkbox"
                checked={
                  key === 'minimap'
                    ? (current.minimap ?? true)
                    : current[key]
                }
                onChange={(event) => patch({ [key]: event.target.checked })}
              />
              {t(key === 'showDotfiles' ? 'dotfiles' : key)}
            </label>
          ))}
        </div>
        <div className="form-actions">
          {saved && <span role="status">{t('settingsSaved')}</span>}
          <button type="button" className="button" onClick={onClose}>
            {t('close')}
          </button>
          <button type="submit" className="button button-primary">
            {t('apply')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
