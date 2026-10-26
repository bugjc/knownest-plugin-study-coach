// ============================================================
// 到期阈值触达守护（study-coach，自 study-reminder/study-reminder.js 迁入续用）。
//
// 语义不变：宿主声明式调度到点调 checkNow；到期>0 且超出冷却且不在免打扰时段
// → 经注入的 notify 触达；冷却时间戳经注入 state 持久化（plugin_kv 'state'）。
// 历史事故防回归：timers 3 参契约 setInterval(key, fn, intervalMs)——曾按 2 参
// 误用致 NaN 间隔 1ms 热循环（2026-09-16 百万级 timer.error），不得回退。
// ============================================================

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
   */
  constructor({ getDueCount, notify, log, cooldownMs = 4 * 60 * 60 * 1000, state, isQuietHour }) {
    this._getDueCount = getDueCount
    this._notify = notify
    this._log = log || (() => {})
    this._cooldownMs = cooldownMs
    this._state = state || null
    this._isQuietHour = isQuietHour || null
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
    this._log(`stick daemon ready (cooldown ${Math.round(this._cooldownMs / 3600000)}h; cadence owned by host schedules)`)
  }

  /** 停止守护（幂等）；定时器清理已归宿主 schedules（unregisterOwner） */
  stop() {
    this._started = false
  }

  /**
   * 立即检查一次：到期>0 且超出冷却且不静默 → 触发通知。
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

    try {
      if (!this.suppressNotify) await this._notify(due)
      this.lastNotifiedAt = Date.now()
      try {
        if (this._state && this._state.save) this._state.save(this.lastNotifiedAt)
      } catch (err) {
        this._log(`cooldown persist failed (notification unaffected): ${(err && err.message) || err}`)
      }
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

module.exports = { StickDaemon }
