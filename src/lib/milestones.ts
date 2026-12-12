// The Tahfeez milestones, shared by Taqdeem (where they are presented) and Achievements
// (where cleared ones are counted).

/** The Tahfeez milestones, in order. A student clears each one by giving Taqdeem to the Principal. */
export const MILESTONES = [
  { key: 'surah_balad', label: 'Surah al-Balad', star: ['Surah', 'al-Balad'] },
  { key: 'surah_inshiqaq', label: 'Surah al-Inshiqaq', star: ['Surah', 'al-Inshiqaq'] },
  { key: 'marhala_1', label: 'Marhala Ula', star: ['Marhala', 'Ula'] },
  { key: 'marhala_2', label: 'Marhala Saniya', star: ['Marhala', 'Saniya'] },
  { key: 'marhala_3', label: 'Marhala Salesa', star: ['Marhala', 'Salesa'] },
  { key: 'marhala_4', label: 'Marhala Rabea', star: ['Marhala', 'Rabea'] },
  { key: 'marhala_5', label: 'Marhala Khamesa', star: ['Marhala', 'Khamesa'] },
  { key: 'marhala_6', label: 'Marhala Sadesa', star: ['Marhala', 'Sadesa'] },
  { key: 'marhala_7', label: 'Marhala Sabea', star: ['Marhala', 'Sabea'] },
  { key: 'hafiz', label: 'Hifz ul Quran', star: ['Huffaz'] },
] as const
export type MilestoneKey = (typeof MILESTONES)[number]['key']
export const MILESTONE_KEYS = new Set<string>(MILESTONES.map((m) => m.key))
export const milestoneLabel = (k: string) => MILESTONES.find((m) => m.key === k)?.label ?? k
