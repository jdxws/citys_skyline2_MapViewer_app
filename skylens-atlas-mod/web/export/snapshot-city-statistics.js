const ageLabels = [
  ['child', ['儿童', 'Children', '어린이']],
  ['teen', ['青少年', 'Teens', '청소년']],
  ['adult', ['成年人', 'Adults', '성인']],
  ['senior', ['老年人', 'Seniors', '노인']],
]
const educationLabels = [
  ['uneducated', ['未受教育', 'Uneducated', '미교육']],
  ['poorlyEducated', ['低教育', 'Poorly educated', '낮은 교육']],
  ['educated', ['已受教育', 'Educated', '교육받음']],
  ['wellEducated', ['良好教育', 'Well educated', '높은 교육']],
  ['highlyEducated', ['高等教育', 'Highly educated', '고등 교육']],
]

export function renderCityStatistics(statistics, lang) {
  const text = (zh, en, ko) => ({ zh, en, ko })[lang.split('-')[0]] ?? en
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 })
  const percentage = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 })
  const value = amount => Number.isFinite(amount) ? number.format(amount) : '—'
  const root = document.createElement('section')
  root.className = 'skylens-city-statistics'

  function append(parent, tag, content, className) {
    const el = document.createElement(tag)
    el.textContent = content
    if (className) el.className = className
    parent.append(el)
    return el
  }
  function metrics(entries) {
    const grid = append(root, 'dl', '', 'skylens-insights-grid sk-city-metrics')
    for (const [label, content] of entries) {
      const card = append(grid, 'div', '', 'skylens-insights-metric')
      append(card, 'dt', label, 'skylens-insights-label')
      append(card, 'dd', content, 'skylens-insights-value')
    }
  }
  function distribution(label, counts, entries) {
    const measured = entries.filter(([key]) => Number.isFinite(counts?.[key]) && counts[key] >= 0)
    if (!measured.length) return
    const total = measured.reduce((sum, [key]) => sum + counts[key], 0)
    append(root, 'h4', label, 'skylens-insights-section')
    const list = append(root, 'dl', '', 'sk-city-distribution')
    for (const [key, title] of measured) {
      const row = append(list, 'div', '')
      const share = total ? counts[key] / total : 0
      append(row, 'dt', text(...title))
      const display = total ? `${value(counts[key])} · ${percentage.format(share)}` : value(counts[key])
      append(row, 'dd', display)
      const meter = append(row, 'meter', '')
      meter.max = 1
      meter.value = share
      meter.setAttribute('aria-hidden', 'true')
    }
  }

  append(root, 'h3', text('全市原生统计', 'City statistics', '도시 통계'), 'skylens-insights-section')
  if (typeof statistics.gameTime === 'string') {
    append(root, 'p', `${text('游戏时间', 'In-game time', '게임 시간')} ${statistics.gameTime.replace('T', ' ').slice(0, 16)}`,
      'skylens-insights-note')
  }
  const { demographics, finance } = statistics
  if (demographics) {
    const rate = demographics.unemploymentRate
    metrics([
      [text('失业率', 'Unemployment rate', '실업률'), Number.isFinite(rate) ? percentage.format(rate / 100) : '—'],
      [text('可就业居民', 'Workforce', '경제활동 인구'), value(demographics.workforce)],
      [text('就业居民', 'Employed residents', '취업자'), value(demographics.employed)],
    ])
    distribution(text('年龄结构', 'Age distribution', '연령 분포'), demographics.age, ageLabels)
    distribution(text('教育程度', 'Education levels', '교육 수준'), demographics.education, educationLabels)
  }
  if (finance) {
    append(root, 'h4', text('市政财政', 'City finances', '도시 재정'), 'skylens-insights-section')
    const budget = [
      ['monthlyRevenue', ['月收入', 'Monthly revenue', '월 수입']],
      ['monthlyExpenses', ['月支出', 'Monthly expenses', '월 지출']],
      ['monthlyBalance', ['月收支结余', 'Monthly budget balance', '월 재정수지']],
    ].filter(([key]) => Number.isFinite(finance[key]))
    if (budget.length) metrics(budget.map(([key, label]) => [text(...label), value(finance[key])]))
    const history = (Array.isArray(finance.treasuryHistory) ? finance.treasuryHistory : [])
      .filter(point => point && Number.isFinite(point.daysAgo) && point.daysAgo >= 0 && Number.isFinite(point.treasury))
      .sort((a, b) => b.daysAgo - a.daysAgo)
    if (history.length >= 2 && history[0].daysAgo > history.at(-1).daysAgo) {
      const title = text('金库余额趋势', 'Treasury balance over time', '금고 잔액 추이')
      append(root, 'h5', title, 'skylens-insights-section')
      const canvas = append(root, 'canvas', '', 'sk-city-history')
      canvas.width = 720
      canvas.height = 230
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', title)
      drawTreasury(canvas, history, lang)
      append(root, 'p', text(
        `最近 ${value(history[0].daysAgo)} 个游戏日 · 最新余额 ${value(history.at(-1).treasury)}`,
        `Last ${value(history[0].daysAgo)} in-game days · Latest balance ${value(history.at(-1).treasury)}`,
        `최근 게임 내 ${value(history[0].daysAgo)}일 · 최근 잔액 ${value(history.at(-1).treasury)}`), 'skylens-insights-note')
    } else {
      append(root, 'p', text('金库历史采样不足。', 'Treasury history has too few samples.', '금고 잔액 표본이 부족합니다.'),
        'skylens-insights-note')
    }
  }
  return root
}

function drawTreasury(canvas, history, lang) {
  const context = canvas.getContext('2d')
  if (!context) return
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 })
  const values = history.map(point => point.treasury)
  const lowest = Math.min(...values), highest = Math.max(...values)
  const padding = Math.max((highest - lowest) * .12, 1)
  const minimum = lowest - padding, maximum = highest + padding
  const left = 112, right = canvas.width - 24, top = 22, bottom = canvas.height - 22
  const first = history[0].daysAgo, last = history.at(-1).daysAgo

  context.clearRect(0, 0, canvas.width, canvas.height)
  context.font = '600 19px system-ui, sans-serif'
  context.textBaseline = 'middle'
  context.textAlign = 'right'
  for (const fraction of [0, .5, 1]) {
    const y = top + (bottom - top) * fraction
    context.save()
    context.strokeStyle = '#d7e4dc'
    context.lineWidth = 1.5
    if (fraction === .5) context.setLineDash([6, 6])
    context.beginPath()
    context.moveTo(left, y)
    context.lineTo(right, y)
    context.stroke()
    context.restore()
    context.fillStyle = '#536c61'
    context.fillText(compact.format(maximum - (maximum - minimum) * fraction), left - 14, y, left - 18)
  }

  const points = history.map(({ daysAgo, treasury }) => [
    left + (right - left) * (first - daysAgo) / (first - last),
    bottom - (bottom - top) * (treasury - minimum) / (maximum - minimum),
  ])

  const gradient = context.createLinearGradient(0, top, 0, bottom)
  gradient.addColorStop(0, 'rgba(36, 116, 88, 0.22)')
  gradient.addColorStop(1, 'rgba(36, 116, 88, 0.01)')
  context.beginPath()
  context.moveTo(points[0][0], bottom)
  for (const [x, y] of points) context.lineTo(x, y)
  context.lineTo(points.at(-1)[0], bottom)
  context.closePath()
  context.fillStyle = gradient
  context.fill()

  context.beginPath()
  points.forEach(([x, y], index) => {
    if (index === 0) context.moveTo(x, y)
    else context.lineTo(x, y)
  })
  context.strokeStyle = '#1f7053'
  context.lineWidth = 3.5
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.stroke()

  const [endX, endY] = points.at(-1)
  context.beginPath()
  context.arc(endX, endY, 7, 0, Math.PI * 2)
  context.fillStyle = 'rgba(31, 112, 83, 0.2)'
  context.fill()
  context.beginPath()
  context.arc(endX, endY, 4.2, 0, Math.PI * 2)
  context.fillStyle = '#1f7053'
  context.fill()
  context.strokeStyle = '#fffdf9'
  context.lineWidth = 2
  context.stroke()
}
