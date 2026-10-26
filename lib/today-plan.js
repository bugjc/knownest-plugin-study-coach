// ============================================================
// 今日最小有效集·决策内核 v1（长期学习主义：预算优先，不是把到期清零）
//
// 管什么：给定到期队列与学习者节奏约束，产出一个「今天做这么多就够」的
//         有序最小集——每项带机器可解释的入选理由码（页面/通知层再按
//         locale 取词渲染，本模块只出结构化事实，绝不拼用户文案）。
// 红线：确定性纯函数——同输入必同输出（排序 tie-break 锁 id 字典序）；
//       禁 LLM 参与决策；禁在内核层拼任何 locale 文案。
// B5 归因改写策略：排序输入增加错因三分类（gap/rusty/careless，来自 quiz-maker
//       caliber getMistakeAttribution 文档维度主导错因），经 ATTRIBUTION_STRATEGY
//       表驱动改写排序——知识断层置顶+回源建议、生疏提序、粗心忽略不提序。
// 不管什么：取数（stats 资产）、判分、调度推进（quiz-maker 域）。
// ============================================================

/** 单题预估用时（分钟）：判分链路的经验中位；调用方可按题覆盖 */
const EST_MINUTES_PER_ITEM = 1.5

/**
 * 归因→排序策略表（B5，表驱动确定性）：rank 越小越靠前。
 * - gap（知识断层）：置顶（rank 0），reason 码改写为 'gap'，附结构化建议 advice='revisit-source'
 *   （「回源文档」由消费方按 locale 取词渲染）；
 * - rusty（生疏）：提序（rank 1，先于无归因/粗心）——间隔走到头记忆衰减，缩短排入；
 * - careless（粗心）：不提序（rank 2，与无归因同档）——冲动作答不是薄弱信号，忽略。
 */
const ATTRIBUTION_STRATEGY = {
  gap: { rank: 0, reason: 'gap', advice: 'revisit-source' },
  rusty: { rank: 1 },
  careless: { rank: 2 },
}

/** 无归因（或非法归因值）档位：与 careless 同档——不置顶不提序，按既有逾期/薄弱序 */
const UNATTRIBUTED_RANK = 2

/** 预算缺省口径：剩余目标量 × 单题预估（「今天还差几题」折算成时间，不追问用户） */
function defaultBudgetMinutes(dailyGoal, answeredToday) {
  const remaining = Math.max(0, (Math.max(1, dailyGoal) - Math.max(0, answeredToday)))
  return Math.round(remaining * EST_MINUTES_PER_ITEM * 10) / 10
}

/** 到期天数（已过期为正数；今天到期=0；非法时刻按 0） */
function overdueDaysOf(nextReviewAt, now) {
  const t = new Date(nextReviewAt).getTime()
  if (!Number.isFinite(t)) return 0
  return Math.max(0, Math.floor((now.getTime() - t) / 86400000))
}

/** 确定性排序：归因档升序（gap 置顶 → rusty 提序 → 无归因/careless）→ 逾期天数降序 →
 *  正确率升序（null 视作最薄弱）→ id 字典序 tie-break */
function compareItems(a, b) {
  const ra = (ATTRIBUTION_STRATEGY[a.attribution] || {}).rank ?? UNATTRIBUTED_RANK
  const rb = (ATTRIBUTION_STRATEGY[b.attribution] || {}).rank ?? UNATTRIBUTED_RANK
  if (ra !== rb) return ra - rb
  if (b.overdueDays !== a.overdueDays) return b.overdueDays - a.overdueDays
  const aa = a.accuracy === null || a.accuracy === undefined ? -1 : a.accuracy
  const bb = b.accuracy === null || b.accuracy === undefined ? -1 : b.accuracy
  if (aa !== bb) return aa - bb
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * 今日最小有效集（决策内核 v1 + B5 归因改写）。
 * @param {object} input
 * @param {Array<{id:string,title?:string,nextReviewAt?:string,accuracy?:number|null,
 *                attribution?:'gap'|'rusty'|'careless'|null,estMinutes?:number}>} [input.due]
 * @param {number} [input.dailyGoal] 每日目标题数（rhythm-config 权威）
 * @param {number} [input.answeredToday] 今日已答题数（stats streak 节）
 * @param {number} [input.budgetMinutes] 时间预算（分钟）；缺省=剩余目标折算
 * @param {Date} [input.now] 注入时钟（测试确定性）
 * @returns {{budgetMinutes:number,usedMinutes:number,plannedCount:number,carriedCount:number,
 *            items:Array<{id,title,overdueDays,accuracy,estMinutes,weak,attribution,reason,advice}>}}
 *   reason 码：'gap'（知识断层，置顶）/ 'overdue'（已逾期 ≥1 天）/ 'due-today'（今日到期）；
 *   weak=正确率<60 或无作答；advice='revisit-source' 仅 gap 项携带（回源文档建议码）。
 */
function planToday(input = {}) {
  const now = input.now instanceof Date ? input.now : new Date()
  const due = Array.isArray(input.due) ? input.due : []
  const dailyGoal = Math.max(1, Number(input.dailyGoal) || 10)
  const answeredToday = Math.max(0, Number(input.answeredToday) || 0)
  const budgetMinutes = Number.isFinite(input.budgetMinutes) && input.budgetMinutes > 0
    ? input.budgetMinutes
    : defaultBudgetMinutes(dailyGoal, answeredToday)

  const ranked = due.map((q) => {
    const overdueDays = overdueDaysOf(q.nextReviewAt, now)
    const accuracy = q.accuracy === null || q.accuracy === undefined ? null : Number(q.accuracy)
    const estMinutes = Math.round((Number(q.estMinutes) > 0 ? Number(q.estMinutes) : EST_MINUTES_PER_ITEM) * 10) / 10
    const strat = ATTRIBUTION_STRATEGY[q.attribution] || null
    return {
      id: String(q.id || ''),
      title: String(q.title || q.id || ''),
      overdueDays,
      accuracy,
      estMinutes,
      weak: accuracy === null || accuracy < 60,
      attribution: strat ? q.attribution : null,
      reason: strat && strat.reason ? strat.reason : (overdueDays >= 1 ? 'overdue' : 'due-today'),
      advice: (strat && strat.advice) || null,
    }
  }).sort(compareItems)

  let used = 0
  let carried = 0
  const items = []
  for (const it of ranked) {
    if (used + it.estMinutes <= budgetMinutes + 1e-9) {
      items.push(it)
      used = Math.round((used + it.estMinutes) * 10) / 10
    } else {
      carried += 1
    }
  }
  return {
    budgetMinutes,
    usedMinutes: used,
    plannedCount: items.length,
    carriedCount: carried,
    items,
  }
}

module.exports = { planToday, defaultBudgetMinutes, EST_MINUTES_PER_ITEM, ATTRIBUTION_STRATEGY, UNATTRIBUTED_RANK }
