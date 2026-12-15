import { z } from 'zod'

import { defaultSettings } from './constants'

export const preferencesPatchSchema = z.strictObject({
  theme: z.enum(['dark', 'light']).optional(),
  locale: z.enum(['ja', 'en']).optional(),
  fontFamily: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\p{L}\p{N} _-]+$/u)
    .optional(),
  fontSize: z.number().int().min(10).max(32).optional(),
  lineHeight: z.number().min(1.2).max(2.4).optional(),
  fontLigatures: z.boolean().optional(),
  tabSize: z.number().int().min(1).max(8).optional(),
  wrap: z.boolean().optional(),
  lineNumbers: z.boolean().optional(),
  minimap: z.boolean().optional(),
  showDotfiles: z.boolean().optional(),
  formatOnSave: z.boolean().optional(),
  autoSave: z.boolean().optional(),
  restoreSession: z.boolean().optional()
})

export type Preferences = Required<z.infer<typeof preferencesPatchSchema>>
export type Settings = {
  preferences: Preferences
  recent: { path: string; name: string }[]
}

const preferences = preferencesPatchSchema.transform((patch): Preferences => {
  const merged = { ...defaultSettings.preferences }
  Object.assign(
    merged,
    Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined)
    )
  )
  return merged
})

export const settingsSchema = z.strictObject({
  preferences: preferences.default(() => ({ ...defaultSettings.preferences })),
  recent: z
    .array(z.strictObject({ path: z.string().min(1), name: z.string().min(1) }))
    .max(12)
    .default([])
})
