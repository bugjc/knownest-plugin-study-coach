// 学习节奏·冲刺窗口判定纯函数（study-coach 自 rhythm-config 资产唯一实现迁入。
// 前身：study-reminder/lib/sprint.js（2026-10-14 自宿主 verbatim 迁入）→ 2026-10-26
// 学习教练四合一后由本件承载（唯一实现，旧件随插件删除）。
// 语义冻结：缺省窗口 14 天 / 显式 0=仅考试当天 / 已考完退出 / 非法日期不活跃）
function computeSprintWindow(values, now) {
  const t = now || new Date()
  const m = String((values && values.exam_date) || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return { active: false }
  const exam = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (Number.isNaN(exam.getTime())) return { active: false }
  const examDate = `${m[1]}-${m[2]}-${m[3]}`
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate())
  const daysLeft = Math.round((exam.getTime() - today.getTime()) / 86400000)
  if (daysLeft < 0) return { active: false, daysLeft, examDate } // 已考完：退出冲刺
  const w = Number(values.sprint_days)
  const windowDays = Number.isFinite(w) && w >= 1 ? w : (Number.isFinite(w) ? 1 : 14)
  return { active: daysLeft <= windowDays, daysLeft, examDate }
}

module.exports = { computeSprintWindow }
