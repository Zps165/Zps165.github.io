const KEY = 'worklog:v1'
const SCHEMA_VERSION = 2

function nonNegative(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function normalizeMonths(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [ym, entry] of Object.entries(raw)) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) || !entry || typeof entry !== 'object') continue
    const n = Number(entry.performancePct)
    if (!Number.isFinite(n)) continue
    out[ym] = { performancePct: Math.max(0, Math.min(100, Math.round(n * 100) / 100)) }
  }
  return out
}

export function defaultSettings() {
  return {
    schemaVersion: SCHEMA_VERSION,
    monthlySalary: 5000,
    salaryReviewRequired: false,
    rounding: '30',
    multipliers: { ot15: 1.5, ot2: 2, ot3: 3, owed: 1 },
    sickPayRatio: 0.6,
    shifts: [
      { id: 'day', name: '白班', start: '08:00', end: '17:00', breakMinutes: 60, color: 'day' },
      { id: 'night', name: '夜班', start: '20:00', end: '05:00', breakMinutes: 60, color: 'night' },
    ],
    defaultShiftId: 'day',
    weekStart: 1,
    theme: 'system',
    holidayFeedUrl: '',
    autoCheckHoliday: true,
    onboarded: false,
  }
}

export function defaultDB() {
  return {
    settings: defaultSettings(),
    days: {},
    months: {},
    holidays: [],
    feed: null,
    meta: { createdAt: Date.now(), lastExportAt: 0 },
  }
}

export function normalizeDB(db) {
  const d = defaultDB()
  if (!db || typeof db !== 'object') return d
  const rawSettings = db.settings && typeof db.settings === 'object' ? db.settings : {}
  const settings = { ...d.settings, ...rawSettings }
  settings.schemaVersion = SCHEMA_VERSION
  settings.monthlySalary = nonNegative(rawSettings.monthlySalary, d.settings.monthlySalary)
  settings.rounding = ['none', '15', '30', '60'].includes(String(rawSettings.rounding))
    ? String(rawSettings.rounding)
    : d.settings.rounding
  const rawSickRatio = rawSettings.sickPayRatio
  const parsedSickRatio = rawSickRatio === null || rawSickRatio === '' ? NaN : Number(rawSickRatio)
  settings.sickPayRatio = Number.isFinite(parsedSickRatio)
    ? Math.max(0, Math.min(1, parsedSickRatio))
    : d.settings.sickPayRatio
  settings.weekStart = Number(rawSettings.weekStart) === 0 ? 0 : 1
  settings.theme = ['system', 'light', 'dark'].includes(rawSettings.theme)
    ? rawSettings.theme
    : d.settings.theme
  settings.multipliers = { ...d.settings.multipliers, ...(rawSettings.multipliers || {}) }
  for (const key of ['ot15', 'ot2', 'ot3']) {
    settings.multipliers[key] = nonNegative(settings.multipliers[key], d.settings.multipliers[key])
  }

  // v1 的时薪模式没有“月底薪”可继承。按旧时薪折算成等额月薪，保证升级当下数字不跳变，
  // 同时要求用户核对真实月底薪；旧时薪字段从 schema 2 起不再参与任何计算。
  let salaryReviewRequired = rawSettings.salaryReviewRequired === true
  const legacySchema = !rawSettings.schemaVersion || Number(rawSettings.schemaVersion) < 2
  if (legacySchema && Object.keys(rawSettings).length > 0 && rawSettings.rateMode !== 'monthly') {
    const hourly = nonNegative(rawSettings.hourlyRate, 0)
    settings.monthlySalary = Math.round(hourly * 21.75 * 8 * 100) / 100
    salaryReviewRequired = true
  }
  settings.salaryReviewRequired = salaryReviewRequired
  delete settings.rateMode
  delete settings.hourlyRate

  if (!Array.isArray(settings.shifts) || settings.shifts.length === 0) settings.shifts = d.settings.shifts
  settings.shifts = settings.shifts
    .filter((s) => s && s.id && s.name)
    .map((s) => ({
      id: String(s.id),
      name: String(s.name),
      start: s.start || '08:00',
      end: s.end || '17:00',
      breakMinutes: Number(s.breakMinutes) || 0,
      color: s.color === 'night' ? 'night' : s.color === 'day' ? 'day' : 'other',
    }))
  if (settings.shifts.length === 0) settings.shifts = d.settings.shifts
  if (!settings.shifts.some((s) => s.id === settings.defaultShiftId)) {
    settings.defaultShiftId = settings.shifts[0].id
  }
  return {
    settings,
    days: db.days && typeof db.days === 'object' && !Array.isArray(db.days) ? db.days : {},
    months: normalizeMonths(db.months),
    holidays: Array.isArray(db.holidays) ? db.holidays.filter((h) => h && h.date) : [],
    feed: db.feed && Array.isArray(db.feed.holidays) ? db.feed : null,
    meta: { ...d.meta, ...(db.meta && typeof db.meta === 'object' ? db.meta : {}) },
  }
}

export function loadDB() {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return defaultDB()
    return normalizeDB(JSON.parse(raw))
  } catch (err) {
    console.warn('读取本地数据失败，已使用空数据', err)
    return defaultDB()
  }
}

export function saveDB(db) {
  try {
    const payload = {
      settings: db.settings,
      days: db.days,
      months: db.months || {},
      holidays: db.holidays,
      feed: db.feed,
      meta: db.meta,
    }
    localStorage.setItem(KEY, JSON.stringify(payload))
    return true
  } catch (err) {
    console.error('保存失败', err)
    return false
  }
}

export function clearDB() {
  try {
    localStorage.removeItem(KEY)
  } catch (err) {
    console.error(err)
  }
}

export function exportPayload(db) {
  return JSON.stringify(
    {
      app: 'worklog',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings: db.settings,
      days: db.days,
      months: db.months || {},
      holidays: db.holidays,
      feed: db.feed,
      meta: db.meta,
    },
    null,
    2,
  )
}

export function parseImport(text) {
  const data = JSON.parse(String(text).replace(/^\uFEFF/, ''))
  if (!data || typeof data !== 'object') throw new Error('文件内容不是有效的 JSON 对象')
  if (!data.settings || !data.days) throw new Error('缺少 settings 或 days 字段，可能不是工时记备份')
  return normalizeDB(data)
}
