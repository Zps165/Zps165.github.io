import { state, setYm, getHolidayMap, getPerformancePct, setTab } from '../store.js'
import { addMonths, monthGrid, monthLabel, todayStr, WEEK_CN } from '../date.js'
import { calcMonth, LEAVE_LABEL } from '../calc.js'
import { esc, fmtDays, fmtH, fmtCurrency } from './dom.js'
import { openDaySheet } from './day-sheet.js'

function holidayKind(h) {
  if (!h) return ''
  if (h.type === 'statutory') return '法'
  if (h.type === 'rest') return '休'
  if (h.type === 'makeup') return '补'
  return ''
}

function cellHtml(date, inMonth, summary, map, today) {
  const dayNum = Number(date.slice(8))
  const calc = inMonth ? summary.list[dayNum - 1] : null
  const h = map.get(date)
  const cls = ['cell']
  if (!inMonth) cls.push('out')
  if (date === today) cls.push('today')

  let main = ''
  let mainCls = ''
  let sub = ''
  let aria = date
  const kind = holidayKind(h)

  if (calc) {
    cls.push(`is-${calc.status}`)

    if (calc.status === 'work') {
      const ot = calc.overtimeHours || 0
      if (ot > 0) {
        main = `+${fmtH(ot)}h`
        mainCls = `is-ot ${calc.ot3 > 0 ? 'is-ot3' : calc.ot2 > 0 ? 'is-ot2' : 'is-ot15'}`
      }
      aria += `，${calc.shiftName || '班次'}，上班 ${fmtH(calc.hours)} 小时，加班 ${fmtH(ot)} 小时${calc.projected ? '，预计' : ''}`
    } else if (calc.status === 'planned') {
      main = '排'
      mainCls = 'is-planned'
      aria +=
        calc.dayType === 'workday' && calc.absentDays > 0
          ? '，排休，预计按缺勤抵扣'
          : '，排休，正常休息'
    } else if (calc.status === 'leave') {
      const short = { annual: '年', sick: '病', personal: '事', comp: '调' }[calc.leaveType] || '假'
      main = short
      mainCls = 'is-leave'
      sub = Number(calc.days) === 1 ? '' : `${fmtDays(calc.days)}天`
      aria += `，${LEAVE_LABEL[calc.leaveType] || '请假'} ${fmtDays(calc.days)} 天`
    } else if (calc.status === 'rest' || calc.status === 'absent') {
      const absent = calc.status === 'absent' || calc.absentDays > 0
      main = absent ? '缺' : '休'
      mainCls = absent ? 'is-absent' : 'is-rest'
      sub = absent && Number(calc.days) !== 1 ? `${fmtDays(calc.days)}天` : ''
      aria += absent ? `，缺勤 ${fmtDays(calc.days || 1)} 天` : '，休息'
    } else {
      aria += '，未填'
    }
    if (calc.projected && calc.status !== 'planned') aria += '，预计'
  }

  return `<button class="${cls.join(' ')}" type="button" data-date="${date}" ${inMonth ? '' : 'tabindex="-1"'} aria-label="${esc(aria)}">
    <span class="cell-top"><span class="dnum">${dayNum}</span>${kind ? `<span class="cell-kind kind-${h.type}" aria-hidden="true">${kind}</span>` : ''}</span>
    ${main ? `<span class="cell-main ${mainCls}" aria-hidden="true">${main}</span>` : ''}
    ${sub ? `<span class="cell-sub" aria-hidden="true">${esc(sub)}</span>` : ''}
  </button>`
}

function summaryItem(label, value, note = '') {
  return `<div class="si"><span class="k">${label}</span><span class="v">${value}</span>${
    note ? `<small>${note}</small>` : ''
  }</div>`
}

export function renderCalendar(root) {
  const ym = state.ym
  const settings = state.settings
  const map = getHolidayMap()
  const today = todayStr()
  const performancePct = getPerformancePct(ym)
  const summary = calcMonth(ym, state.days, settings, map, {
    today,
    includeForecast: true,
    performancePct,
  })
  const grid = monthGrid(ym, settings.weekStart)
  const prefix = ym + '-'
  const weekStart = settings.weekStart
  const heads = Array.from({ length: 7 }, (_, i) => WEEK_CN[(i + weekStart) % 7])
  const hasAny = Object.keys(state.days).some((d) => d.startsWith(prefix))
  const t = summary.totals
  const forecastWorkDays = t.projectedWorkDays
  // 未来明确记录的请假/缺勤同样会影响预计金额，不能只看预计出勤天数。
  const hasForecast =
    forecastWorkDays > 0 || t.projectedLeaveDays > 0 || t.projectedAbsentDays > 0
  const actualWorkDays = t.workDays - forecastWorkDays
  const actualAbsentDays = t.absentDays - t.projectedAbsentDays
  const actualLeaveDays = t.leaveDays - t.projectedLeaveDays

  root.innerHTML = `
    <div class="home-head">
      <div class="brand">工时记</div>
      <div class="month-nav">
        <button class="icon-btn plain" type="button" data-nav="-1" aria-label="上个月">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
        </button>
        <h1 class="month-title">${monthLabel(ym)}</h1>
        <button class="icon-btn plain" type="button" data-nav="1" aria-label="下个月">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <button class="today-chip" type="button" data-today>今天</button>
      </div>
    </div>

    <section class="pay-card ${hasForecast ? 'has-forecast' : ''}">
      <div class="pay-main">
        <span class="glance-label">本月应发估算 ${hasForecast ? '<span class="estimate-tag">含预计</span>' : ''}</span>
        <span class="pay-amount">${fmtCurrency(summary.estimatedPay)}</span>
      </div>
      <button class="glance-link" type="button" data-stats>看明细 <span aria-hidden="true">›</span></button>
    </section>

    <div class="cal-card">
      <div class="cal-head">
        ${heads.map((h, i) => `<span class="${(i + weekStart) % 7 === 0 || (i + weekStart) % 7 === 6 ? 'we' : ''}">${h}</span>`).join('')}
      </div>
      <div class="cal-grid">
        ${grid.map((d) => cellHtml(d, d.startsWith(prefix), summary, map, today)).join('')}
      </div>
    </div>

    ${
      hasAny || hasForecast
        ? `<section class="summary">
      <div class="summary-top">
        <div class="t">本月汇总</div>
      </div>

      <div class="summary-grid">
        ${summaryItem('出勤', `${fmtDays(actualWorkDays)} 天`, forecastWorkDays > 0 ? `含预计 ${fmtDays(forecastWorkDays)} 天` : '')}
        ${summaryItem('缺勤', `${fmtDays(actualAbsentDays)} 天`, t.projectedAbsentDays > 0 ? `含预计 ${fmtDays(t.projectedAbsentDays)} 天` : '')}
        ${summaryItem('请假', `${fmtDays(actualLeaveDays)} 天`, t.projectedLeaveDays > 0 ? `含预计 ${fmtDays(t.projectedLeaveDays)} 天` : '')}
        ${summaryItem('抵扣后加班', `${fmtH(summary.otAfterOffset)} h`)}
      </div>
    </section>`
        : ''
    }
  `

  root.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => setYm(addMonths(state.ym, Number(btn.dataset.nav))))
  })
  const todayBtn = root.querySelector('[data-today]')
  if (todayBtn) todayBtn.addEventListener('click', () => setYm(today.slice(0, 7)))
  root.querySelectorAll('[data-stats]').forEach((btn) => {
    btn.addEventListener('click', () => setTab('stats'))
  })

  root.querySelectorAll('.cell[data-date]').forEach((btn) => {
    const date = btn.dataset.date
    if (!date.startsWith(prefix)) return
    btn.addEventListener('click', () => openDaySheet(date))
  })
}
