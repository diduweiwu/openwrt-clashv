import { computed, reactive } from 'vue'
import { createDiscreteApi, darkTheme } from 'naive-ui'
import { resolvedTheme } from './theme.js'

// 全局共享状态（规模小，不引入 pinia）
export const store = reactive({
  status: null,        // /api/status 结果
  traffic: { up: 0, down: 0, up_total: 0, down_total: 0, connections: 0, memory_mb: 0 },
  history: [],         // 最近 1 小时 {up, down, t}，1 秒一采样（上限 3700 点）；首屏由后端历史灌入
  wizardOpen: false,   // 初始化引导弹窗打开中：App.vue 的「未检测到内核」自动询问避让，避免两处同时引导下载
  wizardAuto: false,   // 本次引导是否自动弹出：自动模式显示「不再自动弹出」勾选，手动入口打开时不显示
})

// ---- 初始化引导「不再自动弹出」标志（localStorage）----
// 只约束自动弹出：用户勾选并关闭引导后写标志，此后打开页面不再自动弹；
// 首页手动入口不受影响，随时可用。
export const SETUP_DISMISS_KEY = 'clashv_setup_dismissed'

// 是否已被用户永久关闭自动引导。localStorage 不可用（隐私模式等）时视为未关闭。
export function setupDismissed() {
  try { return localStorage.getItem(SETUP_DISMISS_KEY) === '1' } catch { return false }
}

// 永久关闭自动引导（勾选「不再自动弹出」后关闭弹窗时调用）。
export function dismissSetup() {
  try { localStorage.setItem(SETUP_DISMISS_KEY, '1') } catch { /* 忽略 */ }
}

// ---- Naive UI 主题（跟随 resolvedTheme，App 与离散 API 共用同一份） ----
export const naiveTheme = computed(() => (resolvedTheme.value === 'dark' ? darkTheme : null))

export const naiveOverrides = computed(() => {
  const dark = resolvedTheme.value === 'dark'
  return {
    common: {
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif",
      borderRadius: '12px',
      borderRadiusSmall: '10px',
      primaryColor: '#5b6bf0',
      primaryColorHover: '#6f7cf2',
      primaryColorPressed: '#4a59d6',
      primaryColorSuppl: '#5b6bf0',
      successColor: '#3fb96f',
      successColorHover: '#55c47f',
      successColorPressed: '#35a55f',
      successColorSuppl: '#3fb96f',
      warningColor: '#e8a13c',
      warningColorHover: '#ecb35e',
      warningColorPressed: '#d18f2f',
      warningColorSuppl: '#e8a13c',
      errorColor: '#e05555',
      errorColorHover: '#e66e6e',
      errorColorPressed: '#cd4545',
      errorColorSuppl: '#e05555',
      bodyColor: dark ? '#12141a' : '#f2f4f9',
      cardColor: dark ? '#1b1f2a' : '#ffffff',
      popoverColor: dark ? '#232837' : '#ffffff',
      inputColor: dark ? '#232837' : '#ffffff',
      actionColor: dark ? '#232837' : '#f6f7fb',
      modalColor: dark ? '#1b1f2a' : '#ffffff',
      // 描边/分隔线与 style.css 的 --border 保持一致
      borderColor: dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(24, 31, 52, 0.09)',
      dividerColor: dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(24, 31, 52, 0.09)',
    },
    Card: { borderRadius: '20px', paddingMedium: '20px 22px' },
    // 按钮统一胶囊化（参考图的 pill 按钮）；圆形按钮（circle）仍由 naive 自身 50% 圆角覆盖
    Button: {
      borderRadiusTiny: '999px',
      borderRadiusSmall: '999px',
      borderRadiusMedium: '999px',
      borderRadiusLarge: '999px',
    },
    Modal: { boxShadow: '0 24px 60px rgba(20, 26, 50, 0.22)' },
    // segment 型 tab 的选中底色默认与输入框同色，深色下几乎看不见 → 用主题色胶囊
    ...(dark
      ? { Tabs: { tabColorSegment: '#5b6bf0', tabTextColorActiveSegment: '#ffffff' } }
      : {}),
  }
})

// 离散 API：toast/confirm 在任意模块可用，不依赖组件挂载；主题与 App 同步
const { message, dialog } = createDiscreteApi(['message', 'dialog'], {
  configProviderProps: computed(() => ({ theme: naiveTheme.value, themeOverrides: naiveOverrides.value })),
})

// 与旧版手写 toast 同签名的封装，视图层无需改动
export function toast(messageText, type = 'info', ms = 3200) {
  message[type](messageText, {
    duration: ms,
    closable: type === 'error' || type === 'warning',
  })
}

// 替代 window.confirm 的确认弹窗，返回 Promise<boolean>
export function ask(title, content) {
  return new Promise((resolve) => {
    let done = false
    const settle = (v) => { if (!done) { done = true; resolve(v) } }
    dialog.warning({
      title,
      content,
      positiveText: '确认',
      negativeText: '取消',
      onPositiveClick: () => settle(true),
      onNegativeClick: () => settle(false),
      onClose: () => settle(false),
      onMaskClick: () => settle(false),
      onEsc: () => settle(false),
    })
  })
}

export function pushTraffic(t) {
  // 内核重启会把内核侧累计清零：总量小于基线时自动把基线挪到新起点
  if ((t.up_total || 0) < tripBase.up) tripBase.up = t.up_total || 0
  if ((t.down_total || 0) < tripBase.down) tripBase.down = t.down_total || 0
  store.traffic = t
  // t：后端采样时刻毫秒时间戳（/api/traffic 自带），曲线 X 轴定位与去重都按它；
  // 旧后端无 t 时退回本地时钟兜底。历史恢复（seedHistory）与活采样同源同刻，
  // 按时刻去重避免同一秒的点重复入列。
  const ts = Number(t.t) > 0 ? Number(t.t) : Date.now()
  const last = store.history[store.history.length - 1]
  if (last && ts <= last.t) return
  // 1 秒一采样，缓冲上限略大于 1 小时（3700 点），与后端历史保留窗口一致
  store.history.push({ up: t.up, down: t.down, t: ts })
  if (store.history.length > 3700) store.history.splice(0, store.history.length - 3700)
}

// 用后端流量历史（GET /api/traffic/history，最近 1 小时）一次性填充曲线缓冲。
// 后端采样持续进行、与页面是否打开无关，历史按采样时刻升序返回；直接替换本地
// 缓冲即可，随后的活采样由 pushTraffic 按时刻去重无缝衔接（重复秒自动跳过）。
// f: {t:[毫秒时间戳], u:[上传B/s], d:[下载B/s]} 三个平行数组，按下标对齐
export function seedHistory(f) {
  if (!f || !Array.isArray(f.t) || !f.t.length) return
  const pts = []
  for (let i = 0; i < f.t.length; i++) {
    pts.push({ up: f.u[i] || 0, down: f.d[i] || 0, t: f.t[i] })
  }
  store.history = pts
}

// ---- 流量里程表：显示值 = 内核累计 - 基线，清零即把基线挪到当前累计 ----
const tripBase = reactive({ up: 0, down: 0 })

export function tripTotals() {
  return {
    up: (store.traffic.up_total || 0) - tripBase.up,
    down: (store.traffic.down_total || 0) - tripBase.down,
  }
}

export function resetTrip() {
  tripBase.up = store.traffic.up_total || 0
  tripBase.down = store.traffic.down_total || 0
}

// ---- 展示格式化 ----

export function fmtRate(bps) {
  return fmtBytes(bps) + '/s'
}

export function fmtBytes(n) {
  if (n == null || isNaN(n)) return '0 B'
  n = Number(n)
  if (n < 1024) return n.toFixed(0) + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let u = -1
  do { n /= 1024; u++ } while (n >= 1024 && u < units.length - 1)
  return n.toFixed(n >= 100 ? 0 : 1) + ' ' + units[u]
}

/**
 * 拆分字节数的数值与单位两段：瓦片里数值用大字、单位用小一号字渲染。
 * 复用 fmtBytes 的规则（含 null/NaN 保护），只是把「数值 单位」按空格切开。
 * @param {number|null} n 字节数
 * @returns {{n: string, u: string}} n=数值段（如 "13.1"），u=单位段（如 "MB"）
 * @example fmtBytesParts(13.1 * 1024 * 1024) // → { n: '13.1', u: 'MB' }
 */
export function fmtBytesParts(n) {
  const s = fmtBytes(n)
  const i = s.lastIndexOf(' ')
  return i < 0 ? { n: s, u: '' } : { n: s.slice(0, i), u: s.slice(i + 1) }
}

/**
 * 拆分速率的数值与单位两段：规则同 fmtRate（fmtBytes + '/s'），单位段带 /s 后缀。
 * @param {number|null} bps 每秒字节数
 * @returns {{n: string, u: string}} n=数值段（如 "1.8"），u=单位段（如 "KB/s"）
 * @example fmtRateParts(1.8 * 1024) // → { n: '1.8', u: 'KB/s' }
 */
export function fmtRateParts(bps) {
  const { n, u } = fmtBytesParts(bps)
  return { n, u: u ? u + '/s' : 'B/s' }
}

export function fmtUptime(sec) {
  sec = Number(sec) || 0
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (d > 0) return `${d}天${h}小时`
  if (h > 0) return `${h}小时${m}分`
  if (m > 0) return `${m}分${s}秒`
  return `${s}秒`
}

export function fmtTime(unix) {
  if (!unix) return '—'
  return new Date(unix * 1000).toLocaleString('zh-CN', { hour12: false })
}

export function delayColor(ms) {
  if (!ms || ms <= 0) return 'var(--text-dim)'
  if (ms < 200) return 'var(--green)'
  if (ms < 500) return 'var(--orange)'
  return 'var(--red)'
}
