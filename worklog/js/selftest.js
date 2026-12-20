import { defaultSettings, normalizeDB } from './storage.js'
import {
  calcDay,
  calcMonth,
  calcToRow,
  settle,
  spanMinutes,
  roundHours,
  resolveDayType,
  effectiveRate,
  effectiveSickPayRatio,
  normalizePerformancePct,
} from './calc.js'
import { buildHolidayMap } from './holidays.js'
import { settleDuePlans } from './plans.js'

const lines = []
let passed = 0
let failed = 0

function test(name, fn) {
  try {
    fn()
    passed++
    lines.push(`PASS  ${name}`)
  } catch (err) {
    failed++
    lines.push(`FAIL  ${name}\n      ${err.message}`)
  }
}

function eq(actual, expected, msg = '') {
  if (typeof expected === 'number') {
    if (Math.abs(actual - expected) > 1e-6) {
      throw new Error(`${msg} expected ${expected}, got ${actual}`)
    }
  } else if (actual !== expected) {
    throw new Error(`${msg} expected ${expected}, got ${actual}`)
  }
}

function ok(cond, msg) {
  if (!cond) throw new Error(msg)
}

// 月薪 5000 → 折合时薪 R = 5000 / 21.75 / 8；默认白班设成 10h 用于预估测试。
const settings = defaultSettings()
settings.rounding = 'none'
settings.sickPayRatio = 0.6
settings.shifts[0].start = '08:00'
settings.shifts[0].end = '19:00'
settings.shifts[0].breakMinutes = 60
const R = effectiveRate(settings)
ok(R > 28 && R < 29, '折算时薪应在 28–29 元之间')

const map = buildHolidayMap([], [])

const work = (date, start, end, brk = 60, extra = {}) => ({
  date,
  status: 'work',
  start,
  end,
  breakMinutes: brk,
  updatedAt: 0,
  ...extra,
})

const T = (o) => ({
  ot15: 0,
  ot2: 0,
  ot3: 0,
  absentDays: 0,
  personalDays: 0,
  sickDays: 0,
  annualDays: 0,
  compDays: 0,
  ...o,
})

test('班次跨度：白班 08:00–17:00 = 9h', () => eq(spanMinutes('08:00', '17:00'), 540))
test('班次跨度：夜班 20:00–05:00 跨天 = 9h', () => eq(spanMinutes('20:00', '05:00'), 540))
test('取整：8h12m 取整到 30 分钟 = 8.0h', () => eq(roundHours(8.2, '30'), 8.0))
test('取整：8h18m 取整到 30 分钟 = 8.5h', () => eq(roundHours(8.3, '30'), 8.5))
test('取整：不取整保留 2 位', () => eq(roundHours(8.216, 'none'), 8.22))

test('折算时薪只来自月底薪：5000 ÷ 21.75 ÷ 8', () => eq(R, 5000 / 21.75 / 8))
test('默认设置没有日薪或旧时薪字段', () => {
  const d = defaultSettings()
  ok(!('hourlyRate' in d), '不应有时薪输入字段')
  ok(!('rateMode' in d), '不应有计薪方式字段')
  eq(d.schemaVersion, 2)
})

test('工作日 8h：无加点', () => {
  const c = calcDay(work('2026-11-02', '08:00', '17:00'), '2026-11-02', settings, map)
  eq(c.hours, 8)
  eq(c.ot15, 0)
  eq(c.amount, 0)
})

test('工作日 10h：加点 2h，金额按折算时薪', () => {
  const c = calcDay(work('2026-11-02', '08:00', '19:00'), '2026-11-02', settings, map)
  eq(c.hours, 10)
  eq(c.ot15, 2)
  eq(c.amount, R * 1.5 * 2)
})

test('休息日 7h：2 倍', () => {
  const c = calcDay(work('2026-11-07', '10:00', '18:00'), '2026-11-07', settings, map)
  eq(c.ot2, 7)
  eq(c.amount, R * 2 * 7)
})

test('法定 7h：3 倍', () => {
  const c = calcDay(work('2026-10-01', '09:00', '17:00'), '2026-10-01', settings, map)
  eq(c.ot3, 7)
  eq(c.amount, R * 3 * 7)
})

test('单日金额：绩效 20% 只加成加班费', () => {
  const rec = work('2026-11-02', '08:00', '19:00')
  const a0 = calcDay(rec, '2026-11-02', settings, map, 0)
  const a20 = calcDay(rec, '2026-11-02', settings, map, 20)
  eq(a20.amount, a0.amount * 1.2)
  eq(a0.hours, a20.hours)
  eq(a0.ot15, a20.ot15)
})

test('绩效归一化：负数归零、超过 100 截顶、最多两位小数', () => {
  eq(normalizePerformancePct(-1), 0)
  eq(normalizePerformancePct(150), 100)
  eq(normalizePerformancePct(12.345), 12.35)
  eq(normalizePerformancePct(''), 0)
  eq(normalizePerformancePct('abc'), 0)
})

test('月汇总例 1：2×16h、1.5×2h、3×8h，缺勤 1 天', () => {
  const r = settle(T({ ot2: 16, ot15: 2, ot3: 8, absentDays: 1 }), settings)
  eq(r.offsetHours, 8)
  eq(r.ot2e, 8)
  eq(r.ot15e, 2)
  eq(r.otAfterOffset, 18)
  eq(r.owed, 0)
  eq(r.otPay, R * (2 * 8 + 1.5 * 2 + 3 * 8))
  eq(r.pay, r.otPay)
  ok(!('ledger' in r), '旧工时账应已删除')
})

test('绩效 20%：只乘一次抵扣后的加班费，底薪与抵扣后工时不变', () => {
  const t = T({ ot2: 16, ot15: 2, ot3: 8, absentDays: 1 })
  const a = settle(t, settings, 0)
  const b = settle(t, settings, 20)
  eq(b.otAfterOffset, a.otAfterOffset)
  eq(b.otPay, a.otPay * 1.2)
  eq(b.performancePay, a.otPay * 0.2)
  eq(b.netOtPay, a.otPay * 1.2)
  eq(b.monthlySalary, 5000)
  eq(b.estimatedPay, 5000 + a.otPay * 1.2)
  eq(a.estimatedPay, 5000 + a.otPay)
})

test('缺勤优先扣 2×，再扣 1.5×；剩余为待冲抵', () => {
  const r = settle(T({ ot2: 100, ot15: 30, absentDays: 3 }), settings)
  eq(r.ot2e, 76)
  eq(r.ot15e, 30)
  eq(r.otAfterOffset, 106)
  eq(r.owed, 0)
  eq(r.otPay, R * (2 * 76 + 1.5 * 30))
})

test('缺勤超过可冲抵加班：不产生负加班，未冲完记待冲抵', () => {
  const r = settle(T({ ot2: 10, ot15: 8, absentDays: 3 }), settings)
  eq(r.offsetHours, 24)
  eq(r.ot2e, 0)
  eq(r.ot15e, 0)
  eq(r.otAfterOffset, 0)
  eq(r.owed, 6)
  eq(r.otPay, 0)
  eq(r.netOtPay, 0)
  eq(r.estimatedPay, 5000)
})

test('欠班不侵蚀三薪：3×8h 全额保留，待冲抵 24h', () => {
  const r = settle(T({ ot3: 8, absentDays: 3 }), settings)
  eq(r.ot2e, 0)
  eq(r.ot15e, 0)
  eq(r.owed, 24)
  eq(r.otAfterOffset, 8)
  eq(r.otPay, R * 24)
  eq(r.estimatedPay, 5000 + R * 24)
})

test('调休 1 天：冲减 8h 休息日加班，不扣底薪', () => {
  const r = settle(T({ ot2: 8, compDays: 1 }), settings)
  eq(r.ot2e, 0)
  eq(r.otPay, 0)
  eq(r.otAfterOffset, 0)
  eq(r.owed, 0)
  eq(r.estimatedPay, 5000)
})

test('病假：按 40% 扣款（比例 60%），不冲抵加班；绩效不提高病假扣款', () => {
  const a = settle(T({ ot2: 8, sickDays: 1 }), settings, 0)
  const b = settle(T({ ot2: 8, sickDays: 1 }), settings, 25)
  eq(a.sickPay, R * 8 * 0.4)
  eq(a.pay, R * 16 - a.sickPay)
  eq(b.sickPay, a.sickPay)
  eq(b.otPay, R * 16 * 1.25)
  eq(b.monthlySalary, 5000)
})

test('年假：不扣款、不冲减', () => {
  const r = settle(T({ ot2: 8, annualDays: 1 }), settings)
  eq(r.ot2e, 8)
  eq(r.otAfterOffset, 8)
  eq(r.pay, R * 16)
  eq(r.sickPay, 0)
})

test('节假日判定：2026 除夕 2/16 为法定', () => eq(map.get('2026-02-16').type, 'statutory'))
test('节假日判定：2026 春节 2/20 为休息日 2 倍', () => eq(resolveDayType('2026-02-20', null, map), 'restday'))
test('节假日判定：2026 春节补班 2/14 周六按工作日', () => eq(resolveDayType('2026-02-14', null, map), 'workday'))
test('节假日判定：2026 国庆 10/5 为休息日', () => eq(resolveDayType('2026-10-05', null, map), 'restday'))
test('节假日判定：2027 除夕 2/5 为法定', () => eq(resolveDayType('2027-02-05', null, map), 'statutory'))
test('节假日判定：普通周末为休息日', () => eq(resolveDayType('2026-11-07', null, map), 'restday'))
test('节假日判定：普通周一为工作日', () => eq(resolveDayType('2026-11-02', null, map), 'workday'))

test('手动改日期类型优先于内置', () => {
  const rec = work('2026-10-01', '09:00', '19:00', 60, { dayTypeOverride: 'workday' })
  const c = calcDay(rec, '2026-10-01', settings, map)
  eq(c.ot15, 1)
  eq(c.ot3, 0)
})

test('月汇总：10h 工作日 + 7h 周六 = 加点 2h、加班 7h', () => {
  const days = {
    '2026-11-02': work('2026-11-02', '08:00', '19:00'),
    '2026-11-07': work('2026-11-07', '10:00', '18:00'),
  }
  const m = calcMonth('2026-11', days, settings, map)
  eq(m.totals.ot15, 2)
  eq(m.totals.ot2, 7)
  eq(m.otAfterOffset, 9)
  eq(m.otPay, R * (1.5 * 2 + 2 * 7))
  eq(m.estimatedPay, 5000 + m.otPay)
})

test('空月份（无预估参数）：全部为 0，没有旧工时账', () => {
  const m = calcMonth('2026-12', {}, settings, map)
  eq(m.pay, 0)
  ok(!('ledger' in m), '旧工时账应已删除')
  eq(m.totals.emptyDays, 31)
  eq(m.otAfterOffset, 0)
})

test('排休计划：只结算过去日期，保留备注/类型覆盖', () => {
  const days = {
    '2026-11-01': { date: '2026-11-01', status: 'planned', days: 1, note: '回家', dayTypeOverride: 'workday', updatedAt: 0 },
    '2026-11-08': { date: '2026-11-08', status: 'planned', days: 1, updatedAt: 0 },
    '2026-11-20': { date: '2026-11-20', status: 'planned', days: 1, updatedAt: 0 },
  }
  const changed = settleDuePlans(days, '2026-11-08', 123)
  eq(changed.length, 1)
  eq(changed[0], '2026-11-01')
  eq(days['2026-11-01'].status, 'rest')
  eq(days['2026-11-01'].note, '回家')
  eq(days['2026-11-01'].dayTypeOverride, 'workday')
  eq(days['2026-11-01'].updatedAt, 123)
  eq(days['2026-11-08'].status, 'planned')
  eq(days['2026-11-20'].status, 'planned')
})

test('排休单日：不计工时/金额，不算缺勤', () => {
  const c = calcDay({ date: '2026-11-20', status: 'planned', days: 1, updatedAt: 0 }, '2026-11-20', settings, map)
  eq(c.status, 'planned')
  eq(c.days, 1)
  eq(c.hours, 0)
  eq(c.amount, 0)
  eq(c.absentDays, 0)
})

test('排休进月汇总：plannedDays=1，不计缺勤/工时', () => {
  const days = { '2026-11-20': { date: '2026-11-20', status: 'planned', days: 1, updatedAt: 0 } }
  const m = calcMonth('2026-11', days, settings, map)
  eq(m.totals.plannedDays, 1)
  eq(m.totals.emptyDays, 29)
  eq(m.totals.absentDays, 0)
  eq(m.otAfterOffset, 0)
  eq(m.pay, 0)
})

test('未来预估：只对当前月今天之后、无记录且非排休的日期生效', () => {
  const m = calcMonth('2026-11', {}, settings, map, {
    today: '2026-11-28',
    includeForecast: true,
    performancePct: 0,
  })
  eq(m.totals.projectedWorkDays, 2)
  eq(m.totals.projectedOt15, 2)
  eq(m.totals.projectedOt2, 10)
  eq(m.otAfterOffset, 12)
  eq(m.estimatedPay, 5000 + R * (1.5 * 2 + 2 * 10))
  const nov29 = m.list[28]
  eq(nov29.projected, true)
  eq(nov29.status, 'work')
  eq(nov29.ot2, 10)
  const before = m.list[26]
  eq(before.projected, false)
  eq(before.status, 'empty')
})

test('未来预估：排休工作日按预计缺勤抵扣，不生成上班', () => {
  const days = { '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 } }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  eq(m.totals.projectedWorkDays, 1)
  eq(m.totals.plannedDays, 1)
  eq(m.totals.projectedAbsentDays, 1)
  eq(m.totals.projectedOt2, 10)
  eq(m.totals.projectedOt15, 0)
  eq(m.otAfterOffset, 2)
  eq(m.estimatedPay, 5000 + R * 2 * 2)
  const nov30 = m.list[29]
  eq(nov30.status, 'planned')
  eq(nov30.absentDays, 1)
})

test('未到排休：工作日预计缺勤先冲 2×、再冲 1.5×，不动 3× 和底薪', () => {
  const days = {
    '2026-11-02': work('2026-11-02', '08:00', '19:00'),
    '2026-11-07': work('2026-11-07', '10:00', '18:00'),
    '2026-11-11': work('2026-11-11', '08:00', '19:00', 60, { dayTypeOverride: 'statutory' }),
    '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 },
  }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-29', includeForecast: true })
  eq(m.totals.projectedWorkDays, 0)
  eq(m.totals.projectedAbsentDays, 1)
  eq(m.totals.ot2, 7)
  eq(m.totals.ot15, 2)
  eq(m.ot2e, 0)
  eq(m.ot15e, 1)
  eq(m.otAfterOffset, 11)
  eq(m.owed, 0)
  eq(m.estimatedPay, 5000 + R * (1.5 * 1 + 3 * 10))
})

test('未到排休：整月无加班时只累计待冲抵，不扣底薪', () => {
  const days = { '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 } }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-29', includeForecast: true })
  eq(m.totals.projectedWorkDays, 0)
  eq(m.totals.projectedAbsentDays, 1)
  eq(m.offsetApplied, 0)
  eq(m.owed, 8)
  eq(m.otAfterOffset, 0)
  eq(m.estimatedPay, 5000)
})

test('未来预估：休息日的排休不算缺勤，也不生成预计上班', () => {
  const days = { '2026-11-29': { date: '2026-11-29', status: 'planned', days: 1, updatedAt: 0 } }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  eq(m.totals.plannedDays, 1)
  eq(m.totals.absentDays, 0)
  eq(m.totals.projectedAbsentDays, 0)
  eq(m.totals.projectedWorkDays, 1)
  eq(m.totals.projectedOt15, 2)
  eq(m.otAfterOffset, 2)
  eq(m.estimatedPay, 5000 + R * 1.5 * 2)
})

test('未到排休：今天尚未结算的排休也算预计缺勤', () => {
  const days = { '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 } }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-30', includeForecast: true })
  eq(m.totals.projectedWorkDays, 0)
  eq(m.totals.projectedAbsentDays, 1)
  eq(m.owed, 8)
  eq(m.estimatedPay, 5000)
})

test('排休预计缺勤只在当前月且开启预计时生效', () => {
  const days = {
    '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 },
    '2026-12-01': { date: '2026-12-01', status: 'planned', days: 1, updatedAt: 0 },
  }
  const off = calcMonth('2026-11', days, settings, map, { today: '2026-11-29', includeForecast: false })
  eq(off.totals.plannedDays, 1)
  eq(off.totals.absentDays, 0)
  eq(off.totals.projectedAbsentDays, 0)
  const other = calcMonth('2026-12', days, settings, map, { today: '2026-11-29', includeForecast: true })
  eq(other.totals.plannedDays, 1)
  eq(other.totals.absentDays, 0)
  eq(other.totals.projectedAbsentDays, 0)
})

test('排休克日结算为休息后仍按实际缺勤抵扣，不重复计入预计', () => {
  const days = { '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 } }
  const changed = settleDuePlans(days, '2026-12-01', 1)
  eq(changed[0], '2026-11-30')
  eq(days['2026-11-30'].status, 'rest')
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-30', includeForecast: true })
  eq(m.totals.absentDays, 1)
  eq(m.totals.projectedAbsentDays, 0)
  eq(m.owed, 8)
  eq(m.estimatedPay, 5000)
})

test('未来预估：明确休息记录优先，不被默认班次覆盖', () => {
  const days = {
    '2026-11-29': { date: '2026-11-29', status: 'rest', days: 1, updatedAt: 0 },
    '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 },
  }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  eq(m.totals.projectedWorkDays, 0)
  eq(m.totals.workDays, 0)
  eq(m.otAfterOffset, 0)
  eq(m.estimatedPay, 5000)
})

test('未来预估：明确病假/缺勤作为预计缺勤，不生成上班', () => {
  const days = {
    '2026-11-29': { date: '2026-11-29', status: 'leave', leaveType: 'sick', days: 1, updatedAt: 0 },
    '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 },
  }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  eq(m.totals.projectedWorkDays, 0)
  eq(m.totals.projectedLeaveDays, 1)
  eq(m.totals.sickDays, 1)
  eq(m.estimatedPay, 5000 - R * 8 * 0.4)
})

test('未来预支缺勤与排休：计入预计缺勤并单列待冲抵，不生成负加班', () => {
  const days = {
    '2026-11-29': { date: '2026-11-29', status: 'absent', days: 1, updatedAt: 0 },
    '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 },
  }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  eq(m.totals.projectedAbsentDays, 2)
  eq(m.otAfterOffset, 0)
  eq(m.owed, 16)
  eq(m.estimatedPay, 5000)
})

test('未来明确上班记录优先于默认班次，仍标为预计', () => {
  const days = {
    '2026-11-29': work('2026-11-29', '09:00', '22:00'),
    '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 },
  }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  const c = m.list[28]
  eq(c.projected, true)
  eq(c.hours, 12)
  eq(c.ot2, 12)
  eq(m.totals.projectedWorkDays, 1)
  eq(m.totals.projectedOt2, 12)
})

test('预估总金额：绩效只乘抵扣后加班费，预估天数和计薪工时不变', () => {
  const opts = { today: '2026-11-28', includeForecast: true }
  const a = calcMonth('2026-11', {}, settings, map, { ...opts, performancePct: 0 })
  const b = calcMonth('2026-11', {}, settings, map, { ...opts, performancePct: 20 })
  eq(b.otAfterOffset, a.otAfterOffset)
  eq(b.otPay, a.otPay * 1.2)
  eq(b.estimatedPay, 5000 + a.otPay * 1.2)
})

test('不是当前月，或不开启预估：不会生成未来预计', () => {
  const other = calcMonth('2026-12', {}, settings, map, { today: '2026-11-28', includeForecast: true })
  eq(other.totals.projectedWorkDays, 0)
  const off = calcMonth('2026-11', {}, settings, map, { today: '2026-11-28', includeForecast: false })
  eq(off.totals.projectedWorkDays, 0)
  eq(off.totals.emptyDays, 30)
})

test('CSV：排休行为排休，班次以外的性质与实际状态分列', () => {
  const c = calcDay({ date: '2026-11-20', status: 'planned', days: 1, updatedAt: 0 }, '2026-11-20', settings, map)
  const row = calcToRow(c, settings)
  eq(row.length, 14)
  eq(row[2], '排休')
  eq(row[3], '实际')
  eq(row[11], '')
  eq(row[12], '')
})

test('CSV：预计行标明预计，状态为上班（预计）', () => {
  const m = calcMonth('2026-11', {}, settings, map, { today: '2026-11-28', includeForecast: true, performancePct: 20 })
  const c = m.list[28]
  const row = calcToRow(c, settings)
  eq(row[2], '上班（预计）')
  eq(row[3], '预计')
  eq(row[8], '10.00')
  eq(row[10], '10.00')
  eq(row[12], (R * 1.2 * 20).toFixed(2))
})

test('CSV：当前月排休工作日标为预计，并计入缺勤天数列', () => {
  const days = { '2026-11-30': { date: '2026-11-30', status: 'planned', days: 1, updatedAt: 0 } }
  const m = calcMonth('2026-11', days, settings, map, { today: '2026-11-28', includeForecast: true })
  const row = calcToRow(m.list[29], settings)
  eq(row[2], '排休')
  eq(row[3], '预计')
  eq(row[11], 1)
})

test('数据迁移：旧时薪折算为等额月薪并要求核对，旧字段不再参与计算', () => {
  const migrated = normalizeDB({
    settings: { schemaVersion: 1, rateMode: 'hourly', hourlyRate: 20, rounding: 'none' },
    days: {},
  })
  eq(migrated.settings.schemaVersion, 2)
  eq(migrated.settings.monthlySalary, 3480)
  eq(migrated.settings.salaryReviewRequired, true)
  ok(!('rateMode' in migrated.settings), 'rateMode 不应留在新设置中')
  ok(!('hourlyRate' in migrated.settings), 'hourlyRate 不应留在新设置中')
  eq(effectiveRate(migrated.settings), 20)
})

test('数据迁移：旧月薪原样保留，不要求核对', () => {
  const migrated = normalizeDB({
    settings: { schemaVersion: 1, rateMode: 'monthly', monthlySalary: 6000, hourlyRate: 99 },
    days: {},
  })
  eq(migrated.settings.monthlySalary, 6000)
  eq(migrated.settings.salaryReviewRequired, false)
  eq(effectiveRate(migrated.settings), 6000 / 174)
})

test('设置清洗：缺失或非法病假比例回退 60%，合法的 0 保留', () => {
  eq(normalizeDB({ settings: { schemaVersion: 2 } }).settings.sickPayRatio, 0.6)
  eq(normalizeDB({ settings: { schemaVersion: 2, sickPayRatio: 'abc' } }).settings.sickPayRatio, 0.6)
  eq(normalizeDB({ settings: { schemaVersion: 2, sickPayRatio: 0 } }).settings.sickPayRatio, 0)
  eq(normalizeDB({ settings: { schemaVersion: 2, sickPayRatio: 1.5 } }).settings.sickPayRatio, 1)
})

test('结算函数：直接传入缺省或非法病假比例回退 60%，合法的 0 保留', () => {
  eq(effectiveSickPayRatio({}), 0.6)
  eq(effectiveSickPayRatio({ sickPayRatio: 'abc' }), 0.6)
  eq(effectiveSickPayRatio({ sickPayRatio: '' }), 0.6)
  eq(effectiveSickPayRatio({ sickPayRatio: 1.5 }), 1)
  const t = { sickDays: 1 }
  eq(settle(t, { ...settings, sickPayRatio: undefined }).sickPay, R * 8 * 0.4)
  eq(settle(t, { ...settings, sickPayRatio: 0 }).sickPay, R * 8)
})

test('月度绩效独立保存并清洗：非法月份丢弃、范围限制在 0–100', () => {
  const db = normalizeDB({
    settings: { ...defaultSettings() },
    days: {},
    months: {
      '2026-11': { performancePct: 20 },
      '2026-12': { performancePct: 150 },
      '2027-01': { performancePct: -5 },
      bad: { performancePct: 10 },
    },
  })
  eq(db.months['2026-11'].performancePct, 20)
  eq(db.months['2026-12'].performancePct, 100)
  eq(db.months['2027-01'].performancePct, 0)
  ok(!('bad' in db.months), '非法月份键应丢弃')
})

const result = { passed, failed, lines }
if (typeof document !== 'undefined') {
  const out = document.getElementById('out')
  const head = `结果：${failed === 0 ? 'PASS' : 'FAIL'} · 通过 ${passed} · 失败 ${failed}\n\n`
  out.textContent = head + lines.join('\n')
  out.className = failed === 0 ? 'pass' : 'fail'
  document.title = failed === 0 ? 'PASS' : 'FAIL'
  document.body.dataset.result = failed === 0 ? 'pass' : 'fail'
}
if (typeof window !== 'undefined') window.__selftest = result
if (typeof process !== 'undefined' && process.versions && process.versions.node) {
  console.log(`结果：${failed === 0 ? 'PASS' : 'FAIL'} · 通过 ${passed} · 失败 ${failed}`)
  for (const line of lines.filter((l) => l.startsWith('FAIL'))) console.log(line)
  process.exitCode = failed === 0 ? 0 : 1
}

export { result }
