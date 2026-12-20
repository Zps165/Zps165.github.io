import { state, setYm, getHolidayMap, getPerformancePct, setTab } from '../store.js'
import { addMonths, monthGrid, monthLabel, todayStr, WEEK_CN } from '../date.js'
import { calcMonth, LEAVE_LABEL } from '../calc.js'
import { esc, fmtDays, fmtH, fmtMoney, fmtCurrency } from './dom.js'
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
    if (calc.projected) cls.push('is-projected')

    if (calc.status === 'work') {
      const ot = calc.overtimeHours || 0
      main = ot > 0 ? `+${fmtH(ot)}h` : '0h'
      mainCls =
        ot > 0
          ? `is-ot ${calc.ot3 > 0 ? 'is-ot3' : calc.ot2 > 0 ? 'is-ot2' : 'is-ot15'}`
          : 'is-zero'
      const shiftMark = calc.shiftName ? calc.shiftName.slice(0, 1) : '班'
      sub = `${shiftMark}${calc.projected ? ' · 预' : ''}`
      aria += `，${calc.shiftName || '班次'}，上班 ${fmtH(calc.hours)} 小时，加班 ${fmtH(ot)} 小时${calc.projected ? '，预计' : ''}`
    } else if (calc.status === 'planned') {
      main = '排'
      mainCls = 'is-planned'
      sub = '排休'
      aria += '，排休，不计薪'
    } else if (calc.status === 'leave') {
      const short = { annual: '年', sick: '病', personal: '事', comp: '调' }[calc.leaveType] || '假'
      main = short
      mainCls = 'is-leave'
      sub = `${fmtDays(calc.days)}天`
      aria += `，${LEAVE_LABEL[calc.leaveType] || '请假'} ${fmtDays(calc.days)} 天`
    } else if (calc.status === 'rest' || calc.status === 'absent') {
      const absent = calc.status === 'absent' || calc.absentDays > 0
      main = absent ? '缺' : '休'
      mainCls = absent ? 'is-absent' : 'is-rest'
      sub = absent && Number(calc.days) % 1 !== 0 ? `${fmtDays(calc.days)}天` : ''
      aria += absent ? `，缺勤 ${fmtDays(calc.days || 1)} 天` : '，休息'
    } else {
      aria += '，未填'
    }
    if (calc.projected && calc.status !== 'planned') aria += '，预计'
  }

  return `<button class="${cls.join(' ')}" type="button" data-date="${date}" ${inMonth ? '' : 'tabindex="-1"'} aria-label="${esc(aria)}">
    <span class="cell-top"><span class="dnum">${dayNum}</span>${kind ? `<span class="cell-kind kind-${h.type}" aria-hidden="true">${kind}</span>` : ''}</span>
    ${main ? `<span class="cell-main ${mainCls}" aria-hidden="true">${main}</span>` : '<span class="cell-main"></span>'}
    <span class="cell-sub" aria-hidden="true">${esc(sub)}</span>
  </button>`
}

function legendHtml() {
  return `<div class="legend cal-legend" aria-label="日历图例">
    <span><b class="legend-hours">+2.0h</b> 加班时长</span>
    <span><i class="legend-dash"></i> 预计</span>
    <span><b class="legend-kind">法</b> 日期角标</span>
    <span>淡字为班次</span>
  </div>`
}

function smallCount(label, value, projected, unit = '天') {
  return `<div class="si"><span class="k">${label}</span><span class="v">${fmtDays(value)} ${unit}</span>${
    projected > 0 ? `<small>含预计 ${fmtDays(projected)} ${unit}</small>` : '<small>已记录</small>'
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
        <div class="pay-parts">
          <span>底薪 <b>¥${fmtMoney(summary.monthlySalary)}</b></span>
          <i aria-hidden="true">+</i>
          <span>加班费 <b>¥${fmtMoney(summary.otPay)}</b></span>
          ${summary.sickPay > 0 ? `<i aria-hidden="true">−</i><span>病假 <b>¥${fmtMoney(summary.sickPay)}</b></span>` : ''}
        </div>
      </div>
      <button class="glance-link" type="button" data-stats>看明细 <span aria-hidden="true">›</span></button>
    </section>
    <div class="month-meta">
      <span>已出勤 ${fmtDays(actualWorkDays)} 天</span>
      ${hasForecast ? `<span class="meta-forecast">预计 ${fmtDays(forecastWorkDays + t.projectedLeaveDays + t.projectedAbsentDays)} 天</span>` : ''}
      <span>绩效 ${fmtDays(summary.performancePct)}%</span>
    </div>

    <div class="cal-card">
      <div class="cal-head">
        ${heads.map((h, i) => `<span class="${(i + weekStart) % 7 === 0 || (i + weekStart) % 7 === 6 ? 'we' : ''}">${h}</span>`).join('')}
      </div>
      <div class="cal-grid">
        ${grid.map((d) => cellHtml(d, d.startsWith(prefix), summary, map, today)).join('')}
      </div>
      ${hasAny ? '' : `<div class="hint cal-empty">${hasForecast ? '还没有已记录日期；虚线格是按默认班次的预计。' : '本月还没有记录，点任意日期开始'}</div>`}
      ${legendHtml()}
    </div>

    <section class="summary">
      <div class="summary-top">
        <div>
          <div class="t">本月汇总</div>
          <div class="s">${monthLabel(ym)}${hasForecast ? ` · 含预计 ${fmtDays(forecastWorkDays + t.projectedLeaveDays + t.projectedAbsentDays)} 天` : ''}</div>
        </div>
      </div>

      <div class="offset-card">
        <span class="offset-k">抵缺勤后加班</span>
        <span class="offset-v">${fmtH(summary.otAfterOffset)}<small> h</small></span>
        <span class="offset-note">缺勤、事假、调休已抵扣；3× 法定不参与抵扣</span>
      </div>

      <div class="summary-grid">
        ${smallCount('出勤', actualWorkDays, forecastWorkDays)}
        ${smallCount('缺勤', actualAbsentDays, t.projectedAbsentDays)}
        ${smallCount('请假', actualLeaveDays, t.projectedLeaveDays)}
      </div>

      <details class="calc-details">
        <summary>计算口径</summary>
        <div class="hint">
          缺勤、事假、调休按 8h/天，先冲减 2× 加班，再冲减 1.5× 加点；3× 法定不参与抵扣。
          ${summary.owed > 0 ? `本月冲完后还有 ${fmtH(summary.owed)}h 待冲抵，不产生负加班，也不直接扣底薪。` : ''}
          绩效 ${fmtDays(summary.performancePct)}% 只加成加班费，不减底薪。应发估算未扣社保、个税。
        </div>
      </details>
      ${t.plannedDays > 0 ? `<div class="hint summary-foot">本月排休 ${fmtDays(t.plannedDays)} 天，不计薪，也不计入预计。</div>` : ''}
    </section>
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
