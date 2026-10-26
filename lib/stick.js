// ============================================================
// 到期阈值触达守护（study-coach，自 study-reminder/study-reminder.js 迁入续用）。
//
// 语义不变：宿主声明式调度到点调 checkNow；到期>0 且超出冷却且不在免打扰时段
// → 经注入的 notify 触达；冷却时间戳经注入 state 持久化（plugin_kv 'state'）。
// B4 触达长期化（D3）：每日触达上限（stick_daily_cap，默认 2，0=不设上限可关）
// ——当日记数存注入的 dailyState（plugin_kv 'state'），stick 与缺席回归邀约两路
// 共享同一计数（「少而准的触达才长期」）；缺席回归邀约判定=纯函数 shouldInviteReturn。
// 历史事故防回归：timers 3 参契约 setInterval(key, fn, intervalMs)——曾按 2 参
// 误用致 NaN 间隔 1ms 热循环（2026-09-16 百万级 timer.error），不得回退。
// ============================================================

/** 本地日键（YYYY-MM-DD，宿主本地时区——每日上限的跨日清零判定锚） */
function localDayKeyOf(d) {
  const t = d instanceof Date ? d : new Date()
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

/** 时刻归一（ms）：Date/毫秒数/ISO 字符串三形态兼容（kv 存毫秒数、stats 快照存 ISO 串）；
 *  null/空/不可解析 → NaN（调用方按「从未」处理） */
function toEpochMs(v) {
  if (v instanceof Date) return v.getTime()
  if (v === null || v === undefined || v === '') return NaN
  const s = String(v).trim()
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  const p = Date.parse(s)
  return Number.isFinite(p) ? p : NaN
}

/**
 * 缺席回归邀约判定（D3，纯函数）：曾作答、连续 ≥minAbsentDays 天无作答、且距上次邀约
 * ≥cooldownDays（独立冷却）→ 邀约一次。从未作答不邀约（冷启动按覆盖优先引导，不属缺席）；
 * 中断是常态——判定只回答「该不该温和地邀一次」，绝不恐吓不记账。
 * @param {object} input
 * @param {string|Date|number|null} [input.lastAttemptAt] 最近一次作答时刻（null/非法=从未作答）
 * @param {Date} [input.now] 注入时钟（测试确定性）
 * @param {number|string|Date} [input.lastInviteAt] 上次邀约时刻（0=从未邀约）
 * @param {number} [input.minAbsentDays] 缺席判定天数（D3 拍板=7）
 * @param {number} [input.cooldownDays] 邀约独立冷却天数（D3 拍板=7）
 * @returns {{invite: boolean, absentDays: number}}
 */
function shouldInviteReturn(input = {}) {
  const now = input.now instanceof Date ? input.now : new Date()
  const minAbsentDays = Number(input.minAbsentDays) > 0 ? Number(input.minAbsentDays) : 7
  const cooldownDays = Number(input.cooldownDays) > 0 ? Number(input.cooldownDays) : 7
  const lastMs = toEpochMs(input.lastAttemptAt)
  if (!Number.isFinite(lastMs)) return { invite: false, absentDays: 0 }
  const absentDays = Math.floor((now.getTime() - lastMs) / 86400000)
  if (absentDays < minAbsentDays) return { invite: false, absentDays }
  const invMs = toEpochMs(input.lastInviteAt)
  if (Number.isFinite(invMs) && invMs > 0) {
    const sinceInviteDays = (now.getTime() - invMs) / 86400000
    if (sinceInviteDays < cooldownDays) return { invite: false, absentDays }
  }
  return { invite: true, absentDays }
}

class StickDaemon {
  /**
   * @param {object} opts
   * @param {() => Promise<number>} opts.getDueCount 到期复习题数（stats 资产注入）
   * @param {(dueCount: number) => void} opts.notify 通知触达（注入式——单测可 mock）
   * @param {(msg: string) => void} [opts.log] 检查日志
   * @param {number} [opts.cooldownMs] 提醒冷却（默认 4 小时，防止重复打扰）
   * @param {{load?: () => number|null, save?: (ts: number) => void}} [opts.state]
   *   冷却时间戳持久化（注入式，存 plugin_kv 'state'；缺省纯内存，重启后冷却重置偏保守）
   * @param {() => boolean} [opts.isQuietHour] 免打扰时段判定（命中时自动检查静默，reason='quiet'）
   * @param {number} [opts.dailyCap] 每日触达上限（D3；>0 生效，0/缺省=不设上限「可关」）
   * @param {{load?: () => {date?: string, count?: number}|null, save?: (rec: {date: string, count: number}) => void}} [opts.dailyState]
   *   当日触达计数持久化（注入式，存 plugin_kv 'state'；stick 与缺席邀约共享同一计数）
   */
  constructor({ getDueCount, notify, log, cooldownMs = 4 * 60 * 60 * 1000, state, isQuietHour, dailyCap = 0, dailyState }) {
    this._getDueCount = getDueCount
    this._notify = notify
    this._log = log || (() => {})
    this._cooldownMs = cooldownMs
    this._state = state || null
    this._isQuietHour = isQuietHour || null
    const cap = Number(dailyCap)
    this._dailyCap = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 0
    this._dailyState = dailyState || null
    /** 上次提醒时间戳（冷却判定；0 = 从未提醒） */
    this.lastNotifiedAt = 0
    /** 手动路径置 true：跳过内部通知（托盘执行器统一回执），冷却时间戳照常更新 */
    this.suppressNotify = false
    this._started = false
  }

  /** 启动守护（幂等；注入 state 时恢复上次冷却时间戳）。检查节奏由宿主 schedules 声明驱动。 */
  async start() {
    if (this._started) return
    this._started = true
    try {
      const saved = this._state && this._state.load ? await this._state.load() : null
      if (Number.isFinite(saved) && saved > 0) {
        this.lastNotifiedAt = saved
        this._log(`restored last notified at: ${new Date(saved).toISOString()}`)
      }
    } catch (err) {
      this._log(`cooldown state restore failed (treated as never): ${(err && err.message) || err}`)
    }
    this._log(`stick daemon ready (cooldown ${Math.round(this._cooldownMs / 3600000)}h; daily cap ${this._dailyCap > 0 ? this._dailyCap : 'off'}; cadence owned by host schedules)`)
  }

  /** 停止守护（幂等）；定时器清理已归宿主 schedules（unregisterOwner） */
  stop() {
    this._started = false
  }

  /** 今日（本地日）触达计数（0=跨日已清零/无记录）。stick 与缺席邀约两路共享同一闸。 */
  async todayNotifyCount() {
    if (!this._dailyState || !this._dailyState.load) return 0
    try {
      const rec = await this._dailyState.load()
      if (rec && rec.date === localDayKeyOf(new Date())) return Math.max(0, Number(rec.count) || 0)
    } catch (err) {
      this._log(`daily count load failed (treated as 0): ${(err && err.message) || err}`)
    }
    return 0
  }

  /** 今日触达计数 +1 并持久化（通知成功后调用；持久化失败不回滚触达本身） */
  async bumpTodayNotifyCount() {
    const count = (await this.todayNotifyCount()) + 1
    if (this._dailyState && this._dailyState.save) {
      try {
        await this._dailyState.save({ date: localDayKeyOf(new Date()), count })
      } catch (err) {
        this._log(`daily count persist failed (notification unaffected): ${(err && err.message) || err}`)
      }
    }
    return count
  }

  /**
   * 立即检查一次：到期>0 且超出冷却且不静默且未达每日上限 → 触发通知。
   * @param {object} [opts]
   * @param {boolean} [opts.respectQuiet] 是否受免打扰时段约束（默认 true；托盘手动检查传 false 豁免）
   * @returns {Promise<{due: number, notified: boolean, reason?: string}>}
   */
  async checkNow(opts = {}) {
    const respectQuiet = opts.respectQuiet !== false
    let due = 0
    try {
      due = (await this._getDueCount()) || 0
    } catch (err) {
      this._log(`stick check failed: ${(err && err.message) || err}`)
      return { due: 0, notified: false, reason: 'getDueCount failed' }
    }

    if (due <= 0) {
      this._log('stick check: nothing due')
      return { due: 0, notified: false }
    }

    const sinceLast = Date.now() - this.lastNotifiedAt
    if (this.lastNotifiedAt > 0 && sinceLast < this._cooldownMs) {
      this._log(`stick check: ${due} due but in cooldown (${Math.round(sinceLast / 60000)}min since last)`)
      return { due, notified: false, reason: 'cooldown' }
    }

    if (respectQuiet && this._isQuietHour && this._isQuietHour()) {
      this._log(`stick check: ${due} due but inside quiet hours, staying silent`)
      return { due, notified: false, reason: 'quiet' }
    }

    // D3 每日触达上限：到齐即静默（坚持压倒强度——少而准的触达才长期）
    if (this._dailyCap > 0) {
      const todays = await this.todayNotifyCount()
      if (todays >= this._dailyCap) {
        this._log(`stick check: ${due} due but daily cap reached (${todays}/${this._dailyCap}), staying silent`)
        return { due, notified: false, reason: 'daily-cap' }
      }
    }

    try {
      if (!this.suppressNotify) await this._notify(due)
      this.lastNotifiedAt = Date.now()
      try {
        if (this._state && this._state.save) this._state.save(this.lastNotifiedAt)
      } catch (err) {
        this._log(`cooldown persist failed (notification unaffected): ${(err && err.message) || err}`)
      }
      if (!this.suppressNotify) await this.bumpTodayNotifyCount()
      this._log(`stick notified: ${due} due`)
      return { due, notified: true }
    } catch (err) {
      const msg = String((err && err.message) || err)
      this._log(`stick notify failed: ${msg}`)
      // 权限被收回（用户不想被打扰）：同样写冷却，避免每 30min 空转重试；
      // 重授权入口=设置「授权与用量」幽灵 Chip（ADR-205），授予后下个周期自然恢复
      if (msg.includes('PermissionDenied')) {
        this.lastNotifiedAt = Date.now()
        try { if (this._state && this._state.save) this._state.save(this.lastNotifiedAt) } catch { }
      }
      return { due, notified: false, reason: 'notify failed' }
    }
  }
}

module.exports = { StickDaemon, shouldInviteReturn, localDayKeyOf }
