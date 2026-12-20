import { daysInMonth, isWeekend, pad2 } from './date.js'

export const STANDARD_MONTH_DAYS = 21.75
export const STANDARD_DAY_HOURS = 8

/** 月薪是唯一薪资基准；时薪只作为内部折算值。 */
export function effectiveRate(settings) {
  return (Number(settings.monthlySalary) || 0) / STANDARD_MONTH_DAYS / STANDARD_DAY_HOURS
}

/** 病假工资比例；直接调用计算函数时也回退到界面声明的默认 60%。 */
export function effectiveSickPayRatio(settings) {
  const raw = settings && settings.sickPayRatio
  if (raw === undefined || raw === null || raw === '') return 0.6
  const value = Number(raw)
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.6
}

/** 月度绩效以百分数传入，限制在 0–100，最多保留两位小数。 */
export function normalizePerformancePct(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100))
}

export function performanceFactor(performancePct) {
  return 1 + normalizePerformancePct(performancePct) / 100
}

export function toMinutes(t) {
  if (!t || typeof t !== 'string') return NaN
  const [h, m] = t.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return NaN
  return h * 60 + m
}

/** 班次跨度（分钟），结束 <= 开始 视为跨天；相等视为 24 小时 */
export function spanMinutes(start, end) {
  const a = toMinutes(start)
  const b = toMinutes(end)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return b > a ? b - a : b + 1440 - a
}

export function roundHours(h, mode) {
  if (mode === 'none') return Math.round(h * 100) / 100
  const step = Number(mode) / 60
  if (!step) return h
  return Math.round(h / step) * step
}

export function resolveDayType(date, rec, holidayMap) {
  if (rec && rec.dayTypeOverride) return rec.dayTypeOverride
  const h = holidayMap && holidayMap.get(date)
  if (h) {
    if (h.type === 'makeup') return 'workday'
    if (h.type === 'rest') return 'restday'
    if (h.type === 'statutory') return 'statutory'
  }
  return isWeekend(date) ? 'restday' : 'workday'
}

export function dayTypeLabel(type) {
  return type === 'workday' ? '工作日' : type === 'restday' ? '休息日' : '法定节假日'
}

export const LEAVE_LABEL = {
  annual: '年假',
  sick: '病假',
  personal: '事假',
  comp: '调休',
}

export const LEAVE_FIELD = {
  annual: 'annualDays',
  sick: 'sickDays',
  personal: 'personalDays',
  comp: 'compDays',
}

export const DAY_TYPE_LABEL = {
  workday: '工作日',
  restday: '休息日',
  statutory: '法定节假日',
}

function defaultShiftFor(settings) {
  return (
    settings.shifts.find((s) => s.id === settings.defaultShiftId) ||
    settings.shifts[0]
  )
}

function hoursForRecord(rec, settings) {
  const shift =
    settings.shifts.find((s) => s.id === rec.shiftId) || defaultShiftFor(settings)
  const start = rec.start || (shift ? shift.start : '08:00')
  const end = rec.end || (shift ? shift.end : '17:00')
  const brk = rec.breakMinutes != null ? Number(rec.breakMinutes) : shift ? Number(shift.breakMinutes) : 0
  const span = spanMinutes(start, end)
  const raw = Math.max(0, span - Math.max(0, brk)) / 60
  return { span, raw, hours: roundHours(raw, settings.rounding), start, end, brk, shift }
}

/**
 * 单日计算，只产出桶（不含缺勤抵扣）。
 * performancePct 仅用于当日展示金额；月度结算会先汇总再统一乘绩效。
 */
export function calcDay(rec, date, settings, holidayMap, performancePct = 0) {
  const dayType = resolveDayType(date, rec, holidayMap)
  const status = rec ? rec.status : 'empty'
  const base = {
    date,
    dayType,
    status,
    leaveType: rec ? rec.leaveType : undefined,
    projected: false,
    shiftName: '',
    start: '',
    end: '',
    breakMinutes: 0,
    spanMinutes: 0,
    rawHours: 0,
    hours: 0,
    overtimeHours: 0,
    ot15: 0,
    ot2: 0,
    ot3: 0,
    days: 0,
    absentDays: 0,
    personalDays: 0,
    sickDays: 0,
    annualDays: 0,
    compDays: 0,
    amount: 0,
    note: rec ? rec.note || '' : '',
  }

  if (!rec || status === 'empty') return base

  if (status === 'planned') {
    return { ...base, status: 'planned', days: Number(rec.days) || 1 }
  }

  if (status === 'rest') {
    // 工作日休息 = 缺勤；休息日 / 法定节假日休息 = 正常休息
    if (dayType === 'workday') {
      const d = Number(rec.days) || 1
      return { ...base, days: d, absentDays: d }
    }
    return base
  }

  if (status === 'absent') {
    const d = Number(rec.days) || 1
    return { ...base, days: d, absentDays: d }
  }

  if (status === 'leave') {
    const d = Number(rec.days) || 1
    const t = rec.leaveType || 'personal'
    const field = LEAVE_FIELD[t] || 'personalDays'
    return { ...base, leaveType: t, days: d, [field]: d }
  }

  // status === 'work'
  const { span, raw, hours, start, end, brk, shift } = hoursForRecord(rec, settings)
  let ot15 = 0
  let ot2 = 0
  let ot3 = 0
  if (dayType === 'workday') ot15 = Math.max(0, hours - STANDARD_DAY_HOURS)
  else if (dayType === 'restday') ot2 = hours
  else ot3 = hours

  const overtimeHours = ot15 + ot2 + ot3
  const amount = dayAmount({ dayType, status: 'work', hours, ot15, ot2, ot3 }, settings, performancePct)

  return {
    ...base,
    status: 'work',
    shiftName: shift ? shift.name : '',
    start,
    end,
    breakMinutes: brk,
    spanMinutes: span,
    rawHours: raw,
    hours,
    overtimeHours,
    ot15,
    ot2,
    ot3,
    amount,
  }
}

/** 当日加班费（含绩效），不含月度缺勤抵扣和病假扣款。 */
export function dayAmount(calc, settings, performancePct = 0) {
  if (!calc || calc.status !== 'work') return 0
  const r = effectiveRate(settings)
  const m = settings.multipliers
  const original = r * (m.ot15 * calc.ot15 + m.ot2 * calc.ot2 + m.ot3 * calc.ot3)
  return original * performanceFactor(performancePct)
}

/** 无记录的未来日期使用的临时默认班次记录；不保存到 days。 */
function projectedWorkRecord(date, settings) {
  const shift = defaultShiftFor(settings)
  return {
    date,
    status: 'work',
    shiftId: shift ? shift.id : undefined,
    start: shift ? shift.start : '08:00',
    end: shift ? shift.end : '17:00',
    breakMinutes: shift ? shift.breakMinutes : 0,
    days: 1,
  }
}

/**
 * 月度汇总。
 * 缺勤/事假/调休的小时数按顺序冲减：休息日加班(2×) → 加点(1.5×) → 欠班；
 * 法定加班(3×) 永不参与抵扣。
 *
 * options.today + options.includeForecast 都提供时，才只对当前月今天之后的无记录日期
 * 按默认班次做预估。尚未到期的排休也属于预计：工作日的排休按缺勤参与抵扣，
 * 休息日/法定节假日的排休仍只是正常休息。预估不会写入原始记录，也不与真实记录
 * 混为同一口径。
 */
export function calcMonth(ym, dayRecords, settings, holidayMap, options = {}) {
  const n = daysInMonth(ym)
  const records = dayRecords || {}
  const performancePct = normalizePerformancePct(options.performancePct)
  const today =
    typeof options.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.today)
      ? options.today
      : ''
  const forecastMonth = options.includeForecast === true && today.slice(0, 7) === ym
  const list = []
  const totals = {
    workDays: 0,
    projectedWorkDays: 0,
    restDays: 0,
    plannedDays: 0,
    emptyDays: 0,
    leaveDays: 0,
    projectedLeaveDays: 0,
    absentDays: 0,
    projectedAbsentDays: 0,
    personalDays: 0,
    sickDays: 0,
    annualDays: 0,
    compDays: 0,
    hours: 0,
    projectedHours: 0,
    ot15: 0,
    ot2: 0,
    ot3: 0,
    projectedOt15: 0,
    projectedOt2: 0,
    projectedOt3: 0,
    workdayCount: 0,
    restdayCount: 0,
    statutoryCount: 0,
    statutoryWorkDays: 0,
  }

  for (let i = 1; i <= n; i++) {
    const date = `${ym}-${pad2(i)}`
    const stored = records[date]
    const isFuture = forecastMonth && date > today
    const rec = stored || (isFuture ? projectedWorkRecord(date, settings) : null)
    const c = calcDay(rec, date, settings, holidayMap, performancePct)
    if (isFuture) c.projected = true
    list.push(c)

    if (c.dayType === 'workday') totals.workdayCount++
    else if (c.dayType === 'restday') totals.restdayCount++
    else totals.statutoryCount++

    if (c.status === 'work') {
      totals.workDays++
      totals.hours += c.hours
      totals.ot15 += c.ot15
      totals.ot2 += c.ot2
      totals.ot3 += c.ot3
      if (c.dayType === 'statutory') totals.statutoryWorkDays++
      if (c.projected) {
        totals.projectedWorkDays++
        totals.projectedHours += c.hours
        totals.projectedOt15 += c.ot15
        totals.projectedOt2 += c.ot2
        totals.projectedOt3 += c.ot3
      }
    } else if (c.status === 'rest') {
      if (c.absentDays > 0) {
        totals.absentDays += c.absentDays
        if (c.projected) totals.projectedAbsentDays += c.absentDays
      } else {
        totals.restDays++
      }
    } else if (c.status === 'planned') {
      totals.plannedDays += c.days
      if (forecastMonth && c.dayType === 'workday') {
        // 排休尚未在原始记录里结算成休息；计算本月预计薪资时先按工作日出勤缺口处理。
        c.absentDays = c.days
        c.projected = true
        totals.absentDays += c.days
        totals.projectedAbsentDays += c.days
      }
    } else if (c.status === 'empty') {
      totals.emptyDays++
    } else if (c.status === 'absent') {
      totals.absentDays += c.absentDays
      if (c.projected) totals.projectedAbsentDays += c.absentDays
    } else if (c.status === 'leave') {
      totals.leaveDays += c.days
      if (c.projected) totals.projectedLeaveDays += c.days
      totals.personalDays += c.personalDays
      totals.sickDays += c.sickDays
      totals.annualDays += c.annualDays
      totals.compDays += c.compDays
    }
  }

  const settled = settle(totals, settings, performancePct)

  return {
    ym,
    list,
    totals,
    ...settled,
  }
}

/**
 * 月度结算：把桶汇总成抵缺勤后加班、加班费与应发估算。
 * 绩效只对抵扣后的加班费整体乘一次；待冲抵小时不形成负数，也不侵蚀 3× 或底薪。
 */
export function settle(totals, settings, performancePct = 0) {
  const rate = effectiveRate(settings)
  const m = settings.multipliers
  const pct = normalizePerformancePct(performancePct)
  const monthSalary = Number(settings.monthlySalary) || 0

  const ot15 = Number(totals.ot15) || 0
  const ot2 = Number(totals.ot2) || 0
  const ot3 = Number(totals.ot3) || 0
  const offsetDays =
    (Number(totals.absentDays) || 0) +
    (Number(totals.personalDays) || 0) +
    (Number(totals.compDays) || 0)
  const offsetHours = STANDARD_DAY_HOURS * offsetDays

  const offset2 = Math.min(ot2, offsetHours)
  const after2 = offsetHours - offset2
  const offset15 = Math.min(ot15, after2)
  const offsetApplied = offset2 + offset15
  const owed = Math.max(0, after2 - offset15)

  const ot2e = ot2 - offset2
  const ot15e = ot15 - offset15
  const otTotal = ot15 + ot2 + ot3
  const otAfterOffset = ot15e + ot2e + ot3

  const originalOtPay = rate * (m.ot2 * ot2e + m.ot15 * ot15e + m.ot3 * ot3)
  const performancePay = originalOtPay * (pct / 100)
  const otPay = originalOtPay + performancePay
  const sickPay =
    rate *
    STANDARD_DAY_HOURS *
    (Number(totals.sickDays) || 0) *
    (1 - effectiveSickPayRatio(settings))
  const netOtPay = otPay - sickPay
  const estimatedPay = monthSalary + netOtPay

  return {
    rate,
    performancePct: pct,
    performanceFactor: performanceFactor(pct),
    offsetDays,
    offsetHours,
    offsetApplied,
    ot2e,
    ot15e,
    owed,
    otTotal,
    otAfterOffset,
    originalOtPay,
    performancePay,
    otPay,
    sickPay,
    netOtPay,
    pay: netOtPay,
    monthlySalary: monthSalary,
    estimatedPay,
  }
}

/** 导出 CSV 用：把单日结果转成一行 */
export function calcToRow(c, settings) {
  const leave = c.status === 'leave' ? LEAVE_LABEL[c.leaveType] || '请假' : ''
  const statusText =
    c.status === 'work'
      ? c.projected
        ? '上班（预计）'
        : '上班'
      : c.status === 'rest'
        ? c.absentDays > 0
          ? '缺勤'
          : '休息'
        : c.status === 'absent'
          ? '缺勤'
          : c.status === 'leave'
            ? leave
            : c.status === 'planned'
              ? '排休'
              : '未填'
  return [
    c.date,
    dayTypeLabel(c.dayType),
    statusText,
    c.projected ? '预计' : '实际',
    c.shiftName || '',
    c.start || '',
    c.end || '',
    c.status === 'work' ? c.breakMinutes : '',
    c.status === 'work' ? c.hours.toFixed(2) : '',
    c.ot15 ? c.ot15.toFixed(2) : '',
    c.ot2 + c.ot3 ? (c.ot2 + c.ot3).toFixed(2) : '',
    c.status === 'absent' ||
    c.status === 'leave' ||
    ((c.status === 'rest' || c.status === 'planned') && c.absentDays > 0)
      ? c.days
      : '',
    c.amount ? c.amount.toFixed(2) : '',
    (c.note || '').replace(/[\r\n,]/g, ' '),
  ]
}
