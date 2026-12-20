import {
  state,
  setYm,
  getHolidayMap,
  getPerformancePct,
  setPerformancePct,
  toast,
} from '../store.js'
import { addMonths, monthLabel, todayStr, weekdayCN } from '../date.js'
import { calcMonth, calcToRow } from '../calc.js'
import { esc, fmtDays, fmtH, fmtMoney, fmtCurrency, download } from './dom.js'

function csvOf(summary, settings) {
  const header = [
    '日期',
    '星期',
    '日期类型',
    '状态',
    '数据性质',
    '班次',
    '开始',
    '结束',
    '休息(分)',
    '计薪(h)',
    '加点(h)',
    '加班(h)',
    '缺勤/请假(天)',
    '当日加班费(元)',
    '备注',
  ]
  const rows = summary.list
    .filter((c) => c.status !== 'empty')
    .map((c) => {
      const r = calcToRow(c, settings)
      return [r[0], weekdayCN(c.date), ...r.slice(1)]
    })
  const body = [header, ...rows]
    .map((r) => r.map((cell) => `"${String(cell == null ? '' : cell).replace(/"/g, '""')}"`).join(','))
    .join('\r\n')
  return '\ufeff' + body
}

function projectPart(value, projected, unit = '天') {
  if (!projected) return ''
  return ` · 含预计 ${fmtDays(projected)} ${unit}`
}

export function renderStats(root) {
  const ym = state.ym
  const settings = state.settings
  const map = getHolidayMap()
  const today = todayStr()
  const performancePct = getPerformancePct(ym)
  const s = calcMonth(ym, state.days, settings, map, {
    today,
    includeForecast: true,
    performancePct,
  })
  const t = s.totals
  // 未来明确记录的请假/缺勤也会影响预计金额，不能只看预计出勤天数。
  const hasForecast =
    t.projectedWorkDays > 0 || t.projectedLeaveDays > 0 || t.projectedAbsentDays > 0

  const byType = {
    restday: { days: 0, hours: 0 },
    statutory: { days: 0, hours: 0 },
  }
  for (const c of s.list) {
    if (c.status === 'work' && c.dayType !== 'workday') {
      byType[c.dayType].days++
      byType[c.dayType].hours += c.hours
    }
  }
  const ot15Days = s.list.filter((c) => c.status === 'work' && c.ot15 > 0).length

  const maxOt = Math.max(1, ...s.list.map((c) => (c.status === 'work' ? c.overtimeHours : 0)))
  const bars = s.list
    .map((c) => {
      const h = c.status === 'work' ? c.overtimeHours : 0
      const pct = h > 0 ? Math.max(6, Math.min(100, (h / maxOt) * 100)) : 2
      const cls = c.dayType === 'restday' ? 'rest' : c.dayType === 'statutory' ? 'statutory' : ''
      const projected = c.projected ? 'projected' : ''
      const label = `${c.date} ${h > 0 ? `加班 ${fmtH(h)} 小时` : '无加班'}${c.projected ? '，预计' : ''}`
      return `<div class="bar ${cls} ${projected} ${h > 0 ? '' : 'zero'}" style="height:${pct}%" role="img" aria-label="${esc(label)}" title="${esc(label)}"></div>`
    })
    .join('')

  const leaveParts = []
  if (t.annualDays) leaveParts.push(`年假 ${fmtDays(t.annualDays)} 天`)
  if (t.sickDays) leaveParts.push(`病假 ${fmtDays(t.sickDays)} 天`)
  if (t.personalDays) leaveParts.push(`事假 ${fmtDays(t.personalDays)} 天`)
  if (t.compDays) leaveParts.push(`调休 ${fmtDays(t.compDays)} 天`)

  const m = settings.multipliers
  const factor = s.performanceFactor
  const ringParts = [
    {
      cls: 'ot3',
      label: '3× 法定',
      hours: t.ot3,
      pay: s.rate * m.ot3 * t.ot3 * factor,
      days: byType.statutory.days,
    },
    {
      cls: 'ot2',
      label: '2× 休息日',
      hours: s.ot2e,
      pay: s.rate * m.ot2 * s.ot2e * factor,
      days: byType.restday.days,
    },
    {
      cls: 'ot15',
      label: '1.5× 加点',
      hours: s.ot15e,
      pay: s.rate * m.ot15 * s.ot15e * factor,
      days: ot15Days,
    },
  ]
  const ringTotal = s.otAfterOffset
  const p3 = ringTotal > 0 ? (t.ot3 / ringTotal) * 100 : 0
  const p2 = ringTotal > 0 ? (s.ot2e / ringTotal) * 100 : 0
  const ringA = p3
  const ringB = p3 + p2
  const ringEmpty = ringTotal <= 0
  const actualWorkDays = t.workDays - t.projectedWorkDays
  const factorText = Number.isInteger(factor) ? String(factor) : factor.toFixed(3).replace(/0+$/, '')

  root.innerHTML = `
    <div class="page-head">
      <button class="icon-btn plain" type="button" data-nav="-1" aria-label="上个月">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <div class="page-heading">
        <div class="page-title">${monthLabel(ym)}</div>
        <div class="page-sub">薪资与加班明细</div>
      </div>
      <div class="page-actions">
        <button class="today-chip" type="button" data-today>今天</button>
        <button class="icon-btn plain" type="button" data-nav="1" aria-label="下个月">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
    </div>

    <section class="hero">
      <div class="hero-top">
        <div>
          <div class="label">${hasForecast ? '本月预计应发' : '本月应发估算'}</div>
          <div class="big">${fmtCurrency(s.estimatedPay)}</div>
        </div>
        ${hasForecast ? `<span class="estimate-tag">含预计 ${fmtDays(t.projectedWorkDays + t.projectedLeaveDays + t.projectedAbsentDays)} 天</span>` : ''}
      </div>
      <div class="hero-parts">
        <span>底薪 <b>¥${fmtMoney(s.monthlySalary)}</b></span>
        <i aria-hidden="true">+</i>
        <span>加班费 <b>¥${fmtMoney(s.otPay)}</b></span>
        ${s.sickPay > 0 ? `<i aria-hidden="true">−</i><span>病假 <b>¥${fmtMoney(s.sickPay)}</b></span>` : ''}
      </div>
      <div class="perf-control">
        <label for="perfInput">当月绩效</label>
        <div class="perf-input">
          <input id="perfInput" type="number" min="0" max="100" step="1" inputmode="decimal" value="${performancePct}" aria-label="当月绩效百分比" />
          <span>%</span>
        </div>
        <span class="perf-help">只加成加班费 · ×${factorText}</span>
      </div>
      <div class="sub">折算时薪 ¥${fmtMoney(s.rate)} / 小时 · 底薪不变，绩效和预估值都不是到手工资</div>
    </section>

    <div class="card ring-card">
      <div class="ring-head">
        <span class="t">计薪加班构成</span>
        <span class="s">${fmtH(ringTotal)} h · ¥${fmtMoney(s.otPay)}</span>
      </div>
      <div class="ring-wrap">
        <div class="ring ${ringEmpty ? 'empty' : ''}" style="--a:${ringA}%;--b:${ringB}%" role="img" aria-label="计薪加班 ${fmtH(ringTotal)} 小时，其中法定 3 倍 ${fmtH(t.ot3)} 小时、休息日 2 倍 ${fmtH(s.ot2e)} 小时、加点 1.5 倍 ${fmtH(s.ot15e)} 小时">
          <div class="ring-hole">
            <b>${fmtH(ringTotal)}</b>
            <span>小时</span>
          </div>
        </div>
        <div class="ring-legend">
          ${ringParts
            .map(
              (p) => `<div class="rl-row ${p.hours > 0 ? '' : 'zero'}">
              <i class="rl-dot ${p.cls}"></i>
              <span class="rl-label">${p.label}</span>
              <span class="rl-h">${fmtH(p.hours)}h</span>
              <span class="rl-pay">¥${fmtMoney(p.pay)}</span>
            </div>`,
            )
            .join('')}
        </div>
      </div>
      <div class="hint ring-hint">${hasForecast ? '金额含预计记录。' : ''}2× 与 1.5× 已按缺勤、事假、调休抵扣后的计薪工时计算；3× 不参与抵扣。${performancePct > 0 ? `已乘绩效系数 ×${factorText}。` : ''}</div>
    </div>

    <div class="card formula-card">
      <div class="formula-line">
        <span>抵缺勤后加班 =</span>
        <b>${fmtH(s.ot15e)}</b><span>1.5×</span>
        <span class="op">+</span>
        <b>${fmtH(s.ot2e)}</b><span>2×</span>
        <span class="op">+</span>
        <b>${fmtH(t.ot3)}</b><span>3×</span>
      </div>
      <div class="formula-total">= <b>${fmtH(s.otAfterOffset)} h</b></div>
      <div class="hint">已冲抵 ${fmtH(s.offsetApplied)} h；${s.owed > 0 ? `还有 ${fmtH(s.owed)} h 待冲抵。` : '没有待冲抵。'} 冲抵顺序为 2× → 1.5×，3× 法定不抵扣。${hasForecast ? ` 含预计加班 ${fmtH(t.projectedOt15 + t.projectedOt2 + t.projectedOt3)} h 的原始工时。` : ''}</div>
    </div>

    <div class="card">
      <div class="rows">
        <div class="row"><span class="l">出勤</span><span class="r">${fmtDays(actualWorkDays)} 天${projectPart(t.projectedWorkDays, t.projectedWorkDays)}</span></div>
        <div class="row"><span class="l">缺勤</span><span class="r">${fmtDays(t.absentDays - t.projectedAbsentDays)} 天${projectPart(t.projectedAbsentDays, t.projectedAbsentDays)}</span></div>
        <div class="row"><span class="l">加班（2×）</span><span class="r">${byType.restday.days} 天 · 原 ${fmtH(t.ot2)}h · 计薪 ${fmtH(s.ot2e)}h</span></div>
        <div class="row"><span class="l">加班（3×）</span><span class="r">${byType.statutory.days} 天 · 计薪 ${fmtH(t.ot3)}h</span></div>
        <div class="row"><span class="l">加点（1.5×）</span><span class="r">${ot15Days} 天 · 原 ${fmtH(t.ot15)}h · 计薪 ${fmtH(s.ot15e)}h</span></div>
        <div class="row"><span class="l">抵缺勤后加班</span><span class="r">${fmtH(s.otAfterOffset)} h</span></div>
        ${s.owed > 0 ? `<div class="row"><span class="l">待冲抵</span><span class="r">${fmtH(s.owed)} h</span></div>` : ''}
        <div class="row"><span class="l">请假</span><span class="r">${fmtDays(t.leaveDays - t.projectedLeaveDays)} 天${projectPart(t.projectedLeaveDays, t.projectedLeaveDays)}${leaveParts.length ? ' · ' + leaveParts.join(' / ') : ''}</span></div>
        <div class="row"><span class="l">绩效加成</span><span class="r">${performancePct > 0 ? `+¥${fmtMoney(s.performancePay)}` : '绩效 0%'}</span></div>
        ${s.sickPay > 0 ? `<div class="row"><span class="l">病假扣款</span><span class="r" style="color:var(--absent)">-¥${fmtMoney(s.sickPay)}</span></div>` : ''}
        ${t.plannedDays > 0 ? `<div class="row"><span class="l">排休</span><span class="r">${fmtDays(t.plannedDays)} 天（不计薪）</span></div>` : ''}
        <div class="row"><span class="l">未填（今天及以前）</span><span class="r">${t.emptyDays} 天</span></div>
      </div>
    </div>

    <div class="card">
      <div class="summary-top chart-head">
        <span class="t">每日加班（加班 + 加点）</span>
        <span class="s">最高 ${fmtH(Math.max(0, ...s.list.map((c) => (c.status === 'work' ? c.overtimeHours : 0))))}h</span>
      </div>
      <div class="chart" role="group" aria-label="本月每日加班时长">${bars}</div>
      <div class="chart-legend">
        <span><i class="lg-dot day"></i>工作日</span>
        <span><i class="lg-dot rest"></i>休息日</span>
        <span><i class="lg-dot statutory"></i>法定</span>
        <span><i class="lg-stripe"></i>预计</span>
      </div>
    </div>

    <div class="export-wrap">
      <button class="btn block" type="button" data-export>导出本月 CSV</button>
      <div class="hint export-hint">CSV 含预计行；当日加班费已含绩效，不含月度抵扣和病假扣款。</div>
    </div>
  `

  root.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => setYm(addMonths(state.ym, Number(btn.dataset.nav))))
  })
  const todayBtn = root.querySelector('[data-today]')
  if (todayBtn) todayBtn.addEventListener('click', () => setYm(today.slice(0, 7)))

  const perfInput = root.querySelector('#perfInput')
  if (perfInput) {
    perfInput.addEventListener('change', () => {
      const next = perfInput.value === '' ? 0 : Number(perfInput.value)
      if (!Number.isFinite(next)) {
        toast('绩效请输入 0–100 的数字')
        perfInput.value = String(performancePct)
        return
      }
      const clamped = Math.max(0, Math.min(100, next))
      if (clamped !== next) toast('绩效已限制在 0%–100%')
      setPerformancePct(ym, clamped)
    })
  }

  const exportBtn = root.querySelector('[data-export]')
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      download(`工时记-${ym}.csv`, csvOf(s, settings), 'text/csv')
    })
  }
}
