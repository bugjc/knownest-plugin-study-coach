// ============================================================
// 学习教练（study-coach，2026-10-26 学习闭环删除式合并）
//
// 管什么：闭环的「决策+触达+节奏」半环——
//   ① 今日最小有效集（决策内核 lib/today-plan 纯函数；取数经 quiz-maker/stats
//      资产 dueQueue/dueBreakdown/streak 节，禁自拼 SQL）；
//   ② 到期阈值触达（lib/stick 守护 + 宿主声明式调度；通知文案 $t{} 语义键，
//      params 宿主解析——代码零 CJK 字符串）；
//   ③ 学习节奏权威（rhythm-config 资产：每日目标/考试冲刺/清偿保险丝，
//      quiz-maker 为消费方）。
// 不管什么：题目调度与判分本身（quiz-maker 域）。
// 出身：复习提醒/晨报管家/复盘/错因分析官四插件删除式合并——晨报（模板报告）
//       与错因独立插件按「未上线，无必要即删除」裁决退役；归因读数已内化
//       quiz-maker 口径库（caliber），本插件零残留。
// 落点：无文件落盘；冷却时间戳存 plugin_kv 'state'（daemon start 恢复/通知后保存）。
// ============================================================

const { StickDaemon, shouldInviteReturn } = require('./lib/stick')
const { computeSprintWindow } = require('./lib/sprint')
const { planToday } = require('./lib/today-plan')

let context = null
let daemon = null

/** 学习统计资产门（口径单一实现铁律）：ctx 学习方法已退役双轨，统一经 quiz-maker/stats
 *  取数；资产缺失（quiz-maker 未激活/未声明）按空降级（页面出引导、催办静默跳过） */
async function studyStats(sections) {
  try {
    return (await context.invokeAsset('quiz-maker/stats', 'getStudyStats', [{ sections }])) || {}
  } catch {
    return {}
  }
}

/** 最薄弱文档 Top1（催办语境附注；stats weakDocs 节单源转发） */
async function weakestDoc() {
  try {
    const rows = (await studyStats(['weakDocs'])).weakDocs || []
    return rows && rows[0] ? rows[0].title : null
  } catch {
    return null
  }
}

/** 今日已答题数（动机触达进度感；stats streak 节） */
async function todayAnswered() {
  try {
    const s = (await studyStats(['streak'])).streak || {}
    return Number(s.answeredToday) || 0
  } catch { return 0 }
}

/** 免打扰时段解析（'HH:MM-HH:MM'，支持跨天如 22:00-08:00）；非法/留空返回 null（全天提醒） */
function buildQuietHoursChecker(values) {
  const m = String(values.quiet_hours || '').trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const start = Number(m[1]) * 60 + Number(m[2])
  const end = Number(m[3]) * 60 + Number(m[4])
  if (start === end) return null
  return () => {
    const d = new Date()
    const cur = d.getHours() * 60 + d.getMinutes()
    return start < end ? cur >= start && cur < end : cur >= start || cur < end
  }
}

/** 每日触达上限解析（D3，stick_daily_cap）：>0 生效；0=不设上限（可关）；非法值回退缺省 2 */
function resolveDailyCap(values) {
  const raw = Number(values && values.stick_daily_cap)
  if (!Number.isFinite(raw)) return 2
  return raw > 0 ? Math.floor(raw) : 0
}

/** 构建触达守护（参数读插件配置，声明缺省已由宿主合并） */
async function buildDaemon() {
  let values = {}
  try { values = (await context.getConfig()) || {} } catch { /* 配置读取失败按声明缺省 */ }
  const intervalMin = Math.max(1, Number(values.stick_interval_minutes) || 30)
  const cooldownH = Math.max(1, Number(values.stick_cooldown_hours) || 4)

  return new StickDaemon({
    getDueCount: async () => {
      // 催办口径：有作答史且已到期且逾期 ≤14 天老化窗（D2 债→雾：超窗入重学清单，出催办）
      // ——stats dueBreakdown 节单源，禁自拼 SQL
      const b = (await studyStats(['dueBreakdown'])).dueBreakdown || {}
      return Number(b.dueWithHistory) || 0
    },
    isQuietHour: buildQuietHoursChecker(values),
    // D3 每日触达上限：当日记数存 plugin_kv 'state'（stick 与缺席回归邀约共享同一计数）
    dailyCap: resolveDailyCap(values),
    dailyState: {
      load: () => context.storage.get('state', 'dailyNotifyCount'),
      save: (rec) => context.storage.set('state', 'dailyNotifyCount', rec),
    },
    notify: async (dueCount) => {
      // 正文附最薄弱 Top1 与今日进度；冲刺窗口内升级为「距考试 N 天」考前语境。
      // 尾注片段走 $t{} 语义键（宿主 notify 通道按 locale 解析，params 插值）
      const sprint = ((await getRhythmConfig()) || {}).sprint || { active: false }
      const weak = await weakestDoc()
      const weakNote = weak ? '$t{study-coach.notify.weakNote}' : ''
      const answered = await todayAnswered()
      const progressNote = answered > 0 ? '$t{study-coach.notify.progressNote}' : ''
      let pendingNote = ''
      let neverPracticed = 0
      try {
        const b = (await studyStats(['dueBreakdown'])).dueBreakdown || {}
        neverPracticed = Number(b.neverPracticed) || 0
        if (neverPracticed > 0) pendingNote = '$t{study-coach.notify.pendingNote}'
      } catch { /* 尾注失败不影响通知 */ }
      if (sprint.active) {
        await context.notify.show({
          title: '$t{study-coach.notify.sprintTitle}',
          body: '$t{study-coach.notify.sprintBody}',
          params: { days: sprint.daysLeft, due: dueCount, weak: weakNote, doc: weak || '', progress: progressNote, n: answered, pending: pendingNote },
          click: { type: 'route', path: '/learn/today' },
        })
        context.log(`sprint stick fired: ${sprint.daysLeft}d to exam, ${dueCount} due`)
        return
      }
      await context.notify.show({
        title: '$t{study-coach.notify.title}',
        body: '$t{study-coach.notify.body}',
        params: { due: dueCount, weak: weakNote, doc: weak || '', progress: progressNote, n: answered, pending: pendingNote },
        click: { type: 'route', path: '/learn/today' },
      })
      context.log(`stick fired: ${dueCount} due`)
    },
    log: (msg) => context.log(msg),
    cooldownMs: cooldownH * 60 * 60 * 1000,
    // 冷却时间戳持久化（plugin_kv 'state'）：重启后冷却期内不重复打扰
    state: {
      load: () => context.storage.get('state', 'lastNotifiedAt'),
      save: (ts) => context.storage.set('state', 'lastNotifiedAt', ts),
    },
  })
}

/** 启动守护（幂等；配置变更即重建）。检查节奏由宿主 schedules 声明驱动（禁自滚定时器） */
async function startDaemon() {
  if (daemon) {
    daemon.stop()
    daemon = null
  }
  let values = {}
  try { values = (await context.getConfig()) || {} } catch { /* 配置读取失败按声明缺省 */ }
  if (values.stick_enabled === false) {
    context.log('stick daemon disabled (plugin config)')
    return
  }
  daemon = await buildDaemon()
  await daemon.start()
}

/** 缺席回归邀约（D3 触达长期化）：连续 ≥7 天无作答（stats streak.lastAttemptAt 判定）且
 *  距上次邀约 ≥7 天（独立冷却，plugin_kv 'state'）→ 一次温和邀约通知。共享 stick 的
 *  每日触达上限与免打扰时段；从未作答不邀约（冷启动按覆盖优先引导，不属缺席）；
 *  中断是常态——文案禁恐吓措辞（$t 语义键，宿主按 locale 解析）。静默路径不写冷却
 *  时间戳（下个检查周期自然重试）。仅自动调度路径触发（托盘手动检查不邀约）。 */
async function maybeInviteAbsence(values) {
  try {
    if (!context) return
    const lastInviteAt = Number((await context.storage.get('state', 'lastAbsenceInviteAt')) || 0)
    const streak = (await studyStats(['streak'])).streak || {}
    const verdict = shouldInviteReturn({ lastAttemptAt: streak.lastAttemptAt, now: new Date(), lastInviteAt })
    if (!verdict.invite) return
    const quiet = buildQuietHoursChecker(values)
    if (quiet && quiet()) {
      context.log('absence invite suppressed (quiet hours)')
      return
    }
    const dailyCap = resolveDailyCap(values)
    if (dailyCap > 0 && daemon && (await daemon.todayNotifyCount()) >= dailyCap) {
      context.log(`absence invite suppressed (daily cap ${dailyCap})`)
      return
    }
    await context.notify.show({
      title: '$t{study-coach.notify.absentTitle}',
      body: '$t{study-coach.notify.absentBody}',
      params: { days: verdict.absentDays },
      click: { type: 'route', path: '/learn/today' },
    })
    await context.storage.set('state', 'lastAbsenceInviteAt', Date.now())
    if (daemon) await daemon.bumpTodayNotifyCount()
    context.log(`absence invite sent: ${verdict.absentDays}d since last attempt`)
  } catch (err) {
    context.log(`absence invite failed: ${(err && err.message) || err}`)
  }
}

/** 学习节奏统一读数（rhythm-config 资产方法，唯一实现）：
 *  daily_goal 权威=本插件配置；冲刺窗口自持判定（lib/sprint）；清偿保险丝经
 *  quiz-maker/stats（dueBreakdown+debtStats 两节）合成。练习/题源雷达经资产门消费 */
async function getRhythmConfig() {
  let values = {}
  try { values = (await context.getConfig()) || {} } catch { /* 配置读取失败按声明缺省 */ }
  const dailyGoal = Math.max(1, Number(values.daily_goal) || 10)
  const sprint = computeSprintWindow(values, new Date())
  // 清偿保险丝：到期(催办口径 ≤14 天) > 近7天日均作答×2 → 先清偿再补题/采集；
  // 重温区（>14 天，relearnDue）不进保险丝——重学=开新轨迹非欠账，不该被容量阈值催债；
  // 日均 <1 视作 1（至少能答 1 题）防零容量死锁；统计失败不阻塞节奏返回（fuse 缺省）
  let backlogFuse
  try {
    const stats = (await studyStats(['dueBreakdown', 'debtStats']))
    const due = Number((stats.dueBreakdown || {}).dueWithHistory) || 0
    const dailyAvg = Number((stats.debtStats || {}).dailyAvg) || 0
    const effectiveDailyAvg = Math.max(dailyAvg, 1)
    const threshold = Math.round(effectiveDailyAvg * 2 * 10) / 10
    backlogFuse = { tripped: due > threshold, dueCount: due, dailyAvg, threshold }
  } catch { /* 资产缺失（quiz-maker 未激活）：fuse 缺省，消费方按无保险丝处理 */ }
  return { dailyGoal, sprint, goalSource: 'study-coach', backlogFuse }
}

/** 今日最小有效集页数据（nav.entry pageToday；统计唯一承载页——STATS_PAGE_ROUTE 落此）。
 *  决策内核 lib/today-plan 纯函数出结构化集，本方法只做取数与文案组装；
 *  stats 资产缺失（练习未启用）出引导，不冒充数据。
 *  B2 债→雾：到期超 14 天老化窗（D2）的部分出催办、入「重学清单」（重温区）——诚实折叠展示
 *  「不是欠账，是等着重新记住」；一键重学=对重温区文档即时出题开练（quiz-maker practiceInstant
 *  行级 capability 动作），作答走正常 recordAttempt 开一条新轨迹，旧作答行零覆写零删除。 */
async function pageToday() {
  const stats = await studyStats(['summary', 'dueQueue', 'dueBreakdown', 'relearnQueue', 'conceptMemory', 'mistakeAttribution', 'streak'])
  const summary = stats.summary || null
  if (!summary || Number(summary.total) === 0) {
    return {
      title: '$t{study-coach.page.today}',
      // 页级 capability 动作（PLUGIN-AUTHORING §7.z v2.3）：跨包门控入口——quiz-maker
      // 未安装/停用时点击出引导弹窗（不触达插件、不伪造成功），就绪则直呼其
      // startBankPractice（到期集组装与缺包显式引导都归题目域权威单源），
      // 返回 ui.start_practice 经 Deck applyActionResult 交意图分发器（路由补位+覆盖守卫）
      action: { label: '$t{study-coach.page.startPractice}', method: 'startBankPractice', capability: 'quiz-maker' },
      cards: [
        { type: 'stats', items: [{ label: '$t{study-coach.page.statsDocs}', value: '$t{study-coach.page.valueZeroDocs}' }] },
        { type: 'markdown', title: '$t{study-coach.page.emptyTitle}', content: '$t{study-coach.page.emptyContent}' },
      ],
    }
  }

  const rhythm = (await getRhythmConfig()) || {}
  const dueQueue = Array.isArray(stats.dueQueue) ? stats.dueQueue : []
  const answered = Number((stats.streak || {}).answeredToday) || 0
  // 错因归因（B5 归因改写策略）：stats mistakeAttribution 节 → 文档维度主导错因映射，
  // 经 today-plan ATTRIBUTION_STRATEGY 表驱动改写排序（断层置顶/生疏提序/粗心忽略）
  const attributionByDoc = new Map(
    (Array.isArray(stats.mistakeAttribution) ? stats.mistakeAttribution : [])
      .map((r) => [String(r.documentId), r.dominant])
  )
  const plan = planToday({
    due: dueQueue.map((q) => ({
      id: q.id, title: q.title, nextReviewAt: q.dueFrom, accuracy: q.accuracy,
      attribution: attributionByDoc.get(String(q.id)) || null,
    })),
    dailyGoal: rhythm.dailyGoal,
    answeredToday: answered,
    now: new Date(),
  })

  const dueWithHistory = Number((stats.dueBreakdown || {}).dueWithHistory) || 0
  const neverPracticed = Number((stats.dueBreakdown || {}).neverPracticed) || 0
  const relearnDue = Number((stats.dueBreakdown || {}).relearnDue) || 0
  const relearnQueue = Array.isArray(stats.relearnQueue) ? stats.relearnQueue : []
  const headItems = [
    { label: '$t{study-coach.page.lblDueToday}', value: '$t{study-coach.page.unitDocs}', params: { n: dueWithHistory } },
    { label: '$t{study-coach.page.lblAnswered}', value: '$t{study-coach.page.unitQuestions}', params: { n: answered } },
    { label: '$t{study-coach.page.lblUsed}', value: '$t{study-coach.page.unitMinutes}', params: { n: plan.usedMinutes } },
  ]
  if (neverPracticed > 0) headItems.push({ label: '$t{study-coach.page.lblNever}', value: '$t{study-coach.page.unitDocs}', params: { n: neverPracticed } })
  // 薄弱概念 Top3（B3 概念级记忆聚合）：头部行，有则显示、无则不渲染——稀疏如实
  const weakConcepts = (Array.isArray(stats.conceptMemory) ? stats.conceptMemory : [])
    .filter((c) => c.weak)
    .slice(0, 3)
  if (weakConcepts.length > 0) {
    headItems.push({
      label: '$t{study-coach.page.lblWeakConcepts}',
      value: weakConcepts.map((c) => `${c.title} ${Number(c.accuracy)}%`).join(' · '),
    })
  }

  // 页级「开始练习」动作已退役（2026-11-20 用户拍板，impeccable 整页重设计批）：开练动线
  // 收敛到行内动作（开始走/白泽出题——goPractice 卡与重学行的 capability 动作仍在），
  // 页头不再放页级 action（右上按钮区清净）

  const cards = [{ type: 'stats', items: headItems }]

  /** 重温区（重学清单，B2 债→雾）：折叠诚实展示 + 一键重学（行级 capability 动作）。
   *  重学=开新轨迹而非清欠账：对重温文档即时出题开练（这轮练习不接入旧调度），答完走
   *  正常 recordAttempt 记账并按新作答推进间隔重复调度——旧作答行零覆写零删除（复利来自轨迹）。
   *  命名纪律（2026-11-03 走查反馈⑧）：本卡与「遗忘之雾」插件无关，弃用旧称"雾区"避免撞名
   *  误归因（用户停用雾插件后此卡仍在，实为 quiz-maker 调度数据），并在卡内标注数据来源。 */
  const appendRelearnCards = () => {
    if (relearnDue <= 0) return
    cards.push({
      type: 'markdown',
      title: '$t{study-coach.page.relearnTitle}', params: { n: relearnDue },
      content: '$t{study-coach.page.relearnContent}',
    })
    if (relearnQueue.length > 0) {
      cards.push({
        type: 'table',
        title: '$t{study-coach.page.relearnTableTitle}',
        columns: [
          { key: 'title', label: '$t{study-coach.page.colDoc}' },
          { key: 'fogDays', label: '$t{study-coach.page.colFogDays}', width: 90 },
          { key: 'accuracyText', label: '$t{study-coach.page.colAccuracy}', width: 90 },
        ],
        rows: relearnQueue.map((q) => ({
          id: q.id,
          title: q.title,
          // 行值=纯数字（单位由列头「搁置天数」承担）：table rows 是用户数据通道，永不进词典
          // 翻译——此处原写 '$t{...}'.replace('{n}', ...) 是死代码（键里没有 {n}），单元格
          // 原样渲染 $t 裸串（2026-11-25 走查 20 处实证，2026-11-27 台账清偿）
          fogDays: String(Number(q.overdueDays) || 0),
          accuracyText: q.accuracy === null || q.accuracy === undefined ? '—' : `${Number(q.accuracy)}%`,
        })),
        rowKeyField: 'id',
        // 一键重学=开新轨迹：行级 capability 动作直呼 quiz-maker practiceInstant（行参数=文档
        // id，标量归一为 { documentId }）——即时出题不作答不入旧调度，答完走正常记账开新轨迹
        rowAction: { label: '$t{study-coach.page.relearnAction}', method: 'practiceInstant', paramKey: 'id', capability: 'quiz-maker' },
      })
    }
  }

  if (plan.items.length === 0) {
    cards.push({
      type: 'markdown',
      title: '$t{study-coach.page.planTitle}',
      content: '$t{study-coach.page.planEmptyContent}',
    })
    appendRelearnCards()
    return { title: '$t{study-coach.page.today}', cards }
  }

  // 理由码→页面话术（B5 归因改写：gap=断层置顶+回源建议；rusty=生疏提序；careless 不标注）
  const lines = plan.items.map((it, i) => {
    let reason
    if (it.reason === 'gap') reason = '$t{study-coach.page.reasonGap}'
    else if (it.reason === 'overdue') reason = '$t{study-coach.page.reasonOverdue}'.replace('{n}', String(it.overdueDays)) // 同上：plan 行文本就地插值
    else reason = '$t{study-coach.page.reasonDue}'
    if (it.attribution === 'rusty') reason += '$t{study-coach.page.suffixRusty}'
    const weak = it.weak && it.attribution !== 'rusty' ? '$t{study-coach.page.suffixWeak}' : ''
    return `${i + 1}. 《${it.title}》— ${reason}${weak}`
  })
  if (plan.carriedCount > 0) {
    lines.push('$t{study-coach.page.carriedNote}'.replace('{n}', String(plan.carriedCount))) // plan 行文本就地插值
  }
  cards.push({
    type: 'markdown',
    title: '$t{study-coach.page.planTitle}',
    content: '$t{study-coach.page.planContent}', params: { goal: rhythm.dailyGoal, count: plan.plannedCount, lines: lines.join(String.fromCharCode(10)) },
  })
  cards.push({
    type: 'markdown',
    title: '$t{study-coach.page.goPracticeTitle}',
    content: '$t{study-coach.page.goPracticeContent}',
  })
  appendRelearnCards()
  return { title: '$t{study-coach.page.today}', cards }
}

/** 侧边栏徽标（催办口径=有作答史且已到期且逾期 ≤14 天老化窗（D2 债→雾，超窗入重温区不催办）；
 *  stats dueBreakdown 节。0 隐藏，>99 显示 99+） */
async function pageDueBadge() {
  try {
    const b = (await studyStats(['dueBreakdown'])).dueBreakdown || {}
    return { count: Math.max(0, Number(b.dueWithHistory) || 0), title: '$t{study-coach.nav.badge-title}' }
  } catch { return { count: 0 } }
}

module.exports = {
  id: 'study-coach',
  version: '0.2.0',

  async activate(ctx) {
    context = ctx
    await startDaemon()
    context.log('study-coach activated (declarative schedule + tray/shortcut manual entry + rhythm-config asset)')
  },

  async deactivate() {
    if (daemon) {
      daemon.stop()
      daemon = null
    }
    context = null
  },

  /** 声明式调度到点回调（plugin.json schedules.due-stick）：开关关闭静默跳过；
   *  免打扰时段/冷却/每日上限在 daemon.checkNow 内生效（自动路径受 quiet 约束）；
   *  到期触达之后顺带缺席回归邀约检查（D3：独立冷却+共享每日上限，自动路径专用） */
  async runScheduledCheck() {
    let values = {}
    try { values = (await context.getConfig()) || {} } catch { /* 配置读取失败按声明缺省 */ }
    if (values.stick_enabled === false) return 'disabled'
    if (!daemon) daemon = await buildDaemon()
    const r = await daemon.checkNow()
    await maybeInviteAbsence(values)
    return r
  },

  /** 配置变更即时重建守护（检查节奏经宿主 schedules.everyConfig 即时生效） */
  async onConfigChange(namespace) {
    if (namespace !== 'config') return
    if (!context) return
    await startDaemon()
  },

  /** 托盘挂载入口（tray.menu method）：立即检查一次（手动豁免免打扰）；回执 message 省略
   *  走内核兜底文案（本地化），到期详情由点击直达「今日」页承接 */
  async checkNowFromTray() {
    try {
      if (!daemon) {
        daemon = await buildDaemon()
      }
      daemon.suppressNotify = true
      let r
      try {
        r = await daemon.checkNow({ respectQuiet: false })
      } finally {
        daemon.suppressNotify = false
      }
      return {
        ok: true,
        click: { type: 'route', path: '/learn/today' },
      }
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) }
    }
  },

  /** rhythm-config 数据资产方法（provides.data 声明）：学习节奏统一读数 */
  getRhythmConfig,

  /** nav.entry 页数据入口：今日最小有效集（统计唯一承载页） */
  pageToday,

  /** nav.entry badge：待复习积压（催办口径） */
  pageDueBadge,
}
