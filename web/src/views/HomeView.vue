<script setup>
// 首页：运行状态、当前订阅、流量概览、快速切换节点
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NCard, NEmpty, NFlex, NInput, NModal, NProgress, NTag, NSwitch } from 'naive-ui'
import { api } from '../api.js'
import { store, toast, ask, fmtRate, fmtBytes, fmtRateParts, fmtBytesParts, fmtTime, fmtUptime, tripTotals, resetTrip, delayColor } from '../store.js'
import { useGroupTest, GROUP_TYPES } from '../useGroupTest.js'
import Sparkline from '../components/Sparkline.vue'
import SubFormModal from '../components/SubFormModal.vue'
import UpdateModal from '../components/UpdateModal.vue'
import IpInfoModal from '../components/IpInfoModal.vue'
import UnlockPanel from '../components/UnlockPanel.vue'
import HomeInfoCards from '../components/HomeInfoCards.vue'
import AppIcon from '../components/AppIcon.vue'
import { showIps } from '../ipDisplay.js'
import { ipData, loadIpInfo, ipText, ipPlace as ipTitle, copyIp, probeMode } from '../ipinfo.js'
import {
  HOME_SECTIONS, cardOrder, orderOf, sectionVisible, cardVisible, moveSection, toggleCard, resetLayout,
} from '../homeLayout.js'

const busy = ref('')

const proxies = ref({})
const activeProfile = ref(null) // 当前激活订阅的完整信息（含流量）
const subBusy = ref(false)

const groups = computed(() =>
  Object.values(proxies.value)
    .filter(p => GROUP_TYPES.includes(p.type) && Array.isArray(p.all) && p.all.length && p.name !== 'GLOBAL')
    .map(p => ({ name: p.name, type: p.type, now: p.now || '', all: p.all }))
)

const selectableGroups = computed(() => groups.value.filter(g => g.type === 'Selector'))

const status = computed(() => store.status)
const traffic = computed(() => store.traffic)
// 运行状态：on 运行中 / wait 启动中 / off 已停止（驱动 hero 配色与状态点）
const runState = computed(() =>
  status.value?.running ? 'on' : status.value?.starting ? 'wait' : 'off'
)

// ---- 断网守护（设置-网络里开启）：流量瓦片行展示检测状态，未启用不占位 ----
const watchdog = computed(() => {
  const w = status.value?.watch
  return w?.enabled ? w : null
})
// 状态文案与颜色：待检测（灰）→ 正常（绿）→ 已重启 n/N（橙）→ 达上限（红）。
// 文案保持短促防瓦片内折行，详情走悬浮提示。
const watchView = computed(() => {
  const w = watchdog.value
  if (!w) return { text: '—', color: 'var(--text-dim)' }
  if (!w.last_check) return { text: '待检测', color: 'var(--text-dim)' }
  if (w.last_ok) return { text: '正常', color: 'var(--green)' }
  if (w.limit_hit) return { text: `达上限 ${w.reboots}/${w.max}`, color: 'var(--red)' }
  if (w.reboots > 0) return { text: `已重启 ${w.reboots}/${w.max}`, color: 'var(--orange)' }
  return { text: '检测失败', color: 'var(--orange)' }
})
// 瓦片悬浮提示：检测地址、最近检测结果与自动重启时间
const watchTitle = computed(() => {
  const w = watchdog.value
  if (!w) return ''
  const lines = [
    `检测地址：${w.url || '未配置'}`,
    `每 30 秒检测一次，不通自动重启内核（上限 ${w.max} 次）`,
  ]
  if (w.last_check) {
    lines.push(`最近检测：${fmtTime(w.last_check)}（${w.last_ok ? '正常' : '失败'}）`)
  }
  if (w.last_reboot) lines.push(`最近自动重启：${fmtTime(w.last_reboot)}`)
  return lines.join('\n')
})

// ---- 初始化引导：内核或订阅任一未就位时亮出入口（新手一步步配置；全就绪则不出现） ----
// 手动打开与自动弹出（App.vue）共用 store.wizardOpen；手动模式标记 wizardAuto=false，
// 引导内不显示「不再自动弹出」勾选、也不写关闭标志
const wizardEntry = computed(() =>
  !!status.value && (!status.value.core?.installed || !status.value.profile),
)

function openWizard() {
  store.wizardAuto = false
  store.wizardOpen = true
}

async function loadProxies(silent = true) {
  if (!status.value?.running) { proxies.value = {}; return }
  try {
    const data = await api.get('/api/proxies')
    proxies.value = data.proxies || {}
  } catch (e) {
    if (!silent) toast(e.message, 'error')
  }
}

async function coreAction(action) {
  busy.value = action
  try {
    await api.post('/api/core/' + action)
    toast(action === 'stop' ? '内核已停止' : '内核已启动', 'success')
    await refreshStatus()
    if (action !== 'stop') loadProxies()
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    busy.value = ''
  }
}

async function refreshStatus() {
  try { store.status = await api.get('/api/status') } catch { /* 忽略 */ }
}

// ---- 版本检查更新：插件 tag 与内核版本瓦片右侧的循环图标，点击查最新版，
// ---- 有更新弹窗确认后直接升级（与设置页共用后端接口与升级任务槽位）----

const pluginChecking = ref(false)
const pluginBusy = ref(false) // 插件升级全流程进行中（下载 + 安装 + 等服务重启）
let pluginProgTimer = null // 下载阶段的进度轮询定时器（见 startPluginProg）
// 升级确认弹窗（UpdateModal）状态：{kind, title, latest, current, notes, pkgText}，null=关闭
const updateAsk = ref(null)
// v-model:show 需要可写的 getter/setter：null 即关闭
const updateAskShow = computed({
  get: () => !!updateAsk.value,
  set: (v) => { if (!v) updateAsk.value = null },
})

// 检查插件更新：已是最新给个 toast；有新版本弹窗确认后升级。
// 升级进行中（pluginBusy，含其他页面发起的）图标为纯进度展示：不可再点、悬浮见百分比。
const pluginStageText = ref('') // 升级中的进度文案（直接替换 tag 上的版本号，如「下载中 45%」）
const pluginPercent = ref(0) // 升级中的下载百分比；0=未知（图标保持转圈），安装阶段恒为 100（满弧）

// tag 文本：升级中临时换成进度文案（下载中 xx% / 安装中…），不悬浮也能看到进度；
// 其余时候显示插件版本号
const pluginTagText = computed(() => {
  if (pluginBusy.value && pluginStageText.value) return pluginStageText.value
  return status.value?.plugin_version === 'dev' ? '开发版' : 'v' + status.value.plugin_version
})

// 查询是否有别处发起、本页未跟进的升级任务；有则提示进度并返回 true（调用方终止检查）
async function upgradeTaskBusy(kind) {
  try {
    const p = await api.get('/api/upgrade/progress')
    if (p?.active && p.kind === kind) {
      toast(`升级任务进行中（${p.percent > 0 ? `下载中 ${Math.round(p.percent)}%` : p.message || '处理中'}），可在「设置」页查看与取消`, 'info', 5000)
      return true
    }
  } catch { /* 查询失败按无任务处理 */ }
  return false
}

async function checkPluginUpdate() {
  if (pluginChecking.value || pluginBusy.value) return
  pluginChecking.value = true
  try {
    if (await upgradeTaskBusy('plugin')) return
    const r = await api.get('/api/plugin/latest')
    if (!r.has_update) {
      // latest 是 Release tag 本身（带 v 前缀），不要再拼 v
      toast(r.latest ? `插件已是最新（${r.latest}）` : '插件已是最新', 'success')
      return
    }
    const cur = status.value?.plugin_version
      ? (status.value.plugin_version === 'dev' ? '开发版' : 'v' + status.value.plugin_version)
      : ''
    updateAsk.value = {
      kind: 'plugin',
      title: '插件更新',
      latest: r.latest,
      current: cur,
      notes: r.notes || '',
      pkgText: r.pkg ? `将下载匹配包 ${r.pkg.name}（${r.pkg.format}）；安装完成后服务会自动重启、界面短暂失联` : '安装完成后服务会自动重启、界面短暂失联',
    }
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    pluginChecking.value = false
  }
}

// 把进度快照映射到 tag 展示：下载中显示百分比（迷你进度环 + 「下载中 xx%」）；
// 安装阶段没有新增字节，固定满弧 + 「安装中…」；百分比未知时只更新文案（图标保持转圈）
function applyPluginProg(p) {
  if (p.stage === 'install') {
    pluginPercent.value = 100
    pluginStageText.value = '安装中…'
  } else if (p.percent > 0) {
    pluginPercent.value = Math.round(p.percent)
    pluginStageText.value = `下载中 ${Math.round(p.percent)}%`
  } else {
    pluginStageText.value = p.message || '处理中…'
  }
}

// 下载阶段的进度轮询：/api/plugin/upgrade 要等下载完才返回，期间靠它把百分比
// 实时刷到版本 tag 上；接口返回（下载已结束）即停，安装阶段由下方循环跟进
function startPluginProg() {
  stopPluginProg()
  const tick = async () => {
    try {
      const p = await api.get('/api/upgrade/progress')
      if (p?.active && p.kind === 'plugin') applyPluginProg(p)
    } catch { /* 下轮再试 */ }
  }
  tick()
  pluginProgTimer = setInterval(tick, 600)
}

function stopPluginProg() {
  if (pluginProgTimer) { clearInterval(pluginProgTimer); pluginProgTimer = null }
}

onBeforeUnmount(stopPluginProg)

// 升级插件：下载接口返回即安装包已到路由器，安装与服务重启在后台进行；
// 下载期间轮询升级进度把百分比显示在版本 tag 上，返回后继续轮询读安装结果。
// 安装末尾 postinst 重启服务会带走旧进程（进度随之归零），服务恢复 = 新版本
// 上线，整页刷新加载新界面；stop→start 窗口可能小于轮询间隔、看不到失联，
// 所以「任务消失 + 服务可达」同样判定完成。
async function upgradePlugin() {
  pluginBusy.value = true
  pluginStageText.value = ''
  pluginPercent.value = 0
  startPluginProg()
  try {
    const r = await api.post('/api/plugin/upgrade')
    stopPluginProg()
    if (r.need_restart) {
      // 非 OpenWrt 裸二进制流程：已替换自身，需手动重启
      toast('插件已更新，请手动重启服务生效', 'success', 6000)
      return
    }
    // 接口此刻必然处于安装阶段：立即切换文案，不等下一轮轮询（间隔 2s 的空窗）
    pluginPercent.value = 100
    pluginStageText.value = '安装中…'
    toast('安装包已下载，正在安装，服务将自动重启…', 'success', 6000)
    const deadline = Date.now() + 180000
    let downSeen = false // 见过服务失联（postinst stop 的窗口）
    let sawActive = true // 接口已受理，任务必然进行过（窗口极短时轮询可能错过）
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 2000))
      let p = null
      try { p = await api.get('/api/upgrade/progress') } catch { /* 失联期间下轮再试 */ }
      if (p?.active && p.kind === 'plugin') {
        sawActive = true
        applyPluginProg(p)
      }
      if (p?.stage === 'error') { toast(p.message || '安装失败', 'error', 8000); return }
      if (p?.stage === 'done') { toast('安装完成，但服务未自动重启（可能未开机自启），请手动重启生效', 'success', 8000); return }
      const ended = p && !p.active && sawActive // 任务结束且非终态 = 进程已随安装被替换
      try {
        await api.get('/api/status')
        if (ended || downSeen) {
          toast('服务已重启，正在加载新版本…', 'success')
          setTimeout(() => location.reload(), 1200)
          return
        }
      } catch { downSeen = true }
    }
    toast('等待服务重启超时，请稍后刷新页面确认版本', 'error', 8000)
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    stopPluginProg()
    pluginBusy.value = false
    pluginStageText.value = ''
    pluginPercent.value = 0
  }
}

const coreChecking = ref(false)
const coreUpgrading = ref(false)
const coreStageText = ref('') // 内核升级中的瓦片值替代文案（下载中 xx% / 安装中…）
const corePercent = ref(0) // 升级中的下载百分比；0=未知（图标保持转圈），安装阶段恒为 100（满弧）
let coreProgTimer = null

// 检查内核更新：已是最新给个 toast；有新版本弹升级确认弹窗（含更新日志）后下载安装。
// 升级进行中（coreUpgrading，含其他页面发起的）图标为纯进度展示：点击不动作、
// 悬浮见百分比；中止统一去「设置 → 内核」的升级进度行（或初始化引导内）。
async function checkCoreUpdate() {
  if (coreUpgrading.value || coreChecking.value) return
  coreChecking.value = true
  try {
    if (await upgradeTaskBusy('core')) return
    const r = await api.get('/api/core/latest')
    if (!r.has_update) {
      toast(r.latest ? `内核已是最新（${r.latest}）` : '内核已是最新', 'success')
      return
    }
    const cur = status.value?.core?.version || ''
    updateAsk.value = {
      kind: 'core',
      title: '升级内核',
      latest: r.latest,
      current: cur || '未安装',
      notes: r.notes || '',
      pkgText: '确认后下载并安装，视网络情况可能需要几分钟',
    }
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    coreChecking.value = false
  }
}

// 升级确认弹窗的确认回调：按弹窗记录的类别发起对应升级流程
async function confirmUpdate() {
  const kind = updateAsk.value?.kind
  updateAsk.value = null
  if (kind === 'plugin') await upgradePlugin()
  else if (kind === 'core') await upgradeCore()
}

// 升级内核：升级接口是长任务（完成才返回），期间轮询升级进度把阶段/百分比
// 显示在瓦片值上；下载完成会自动重启运行中的内核
async function upgradeCore() {
  coreUpgrading.value = true
  coreStageText.value = '准备中…'
  startCoreProg()
  try {
    const r = await api.post('/api/core/upgrade')
    toast(`内核已更新到 ${r.version}`, 'success', 5000)
    await refreshStatus()
    loadProxies()
  } catch (e) {
    if (e.message === '已取消') toast('已取消内核升级')
    else toast(e.message, 'error', 6000)
  } finally {
    stopCoreProg()
    coreStageText.value = ''
    corePercent.value = 0
    coreUpgrading.value = false
  }
}

// 轮询升级进度（仅供展示；升级接口自身返回即任务终态，漏轮几次无害）
function startCoreProg() {
  stopCoreProg()
  const tick = async () => {
    try {
      const p = await api.get('/api/upgrade/progress')
      if (p?.active && p.kind === 'core') {
        corePercent.value = p.stage === 'install' ? 100 : Math.round(p.percent)
        coreStageText.value = p.percent > 0
          ? `下载中 ${Math.round(p.percent)}%`
          : (p.message || '处理中…')
      }
    } catch { /* 下轮再试 */ }
  }
  tick()
  coreProgTimer = setInterval(tick, 600)
}

function stopCoreProg() {
  if (coreProgTimer) { clearInterval(coreProgTimer); coreProgTimer = null }
}

onBeforeUnmount(stopCoreProg)

// ---- 当前订阅 ----
async function loadProfiles() {
  try {
    const data = await api.get('/api/profiles')
    const list = data.profiles || []
    activeProfile.value = list.find(p => p.id === data.active) || null
  } catch { /* 忽略 */ }
}

// ---- 添加订阅弹窗（首页原地弹出，不跳转订阅页） ----
const showAdd = ref(false)

async function onSubAdded(p) {
  await loadProfiles()
  await refreshStatus()
  // 机场后加的订阅不会自动启用（首个订阅除外），提示去哪启用
  if (p?.id && activeProfile.value?.id && p.id !== activeProfile.value.id) {
    toast('新订阅未启用，可用首页「切换订阅」或订阅页「启用」', 'info', 5000)
  }
}

async function refreshProfile() {
  if (!activeProfile.value) return
  subBusy.value = true
  try {
    const r = await api.post(`/api/profiles/${activeProfile.value.id}/update`)
    toast('订阅已更新' + (r.restarted ? '，内核已重载' : ''), 'success')
    loadProfiles()
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    subBusy.value = false
  }
}

// 订阅流量：已用/总量（机场未提供 total 时不显示）
const subTraffic = computed(() => {
  const p = activeProfile.value
  if (!p?.total) return null
  const used = (p.upload || 0) + (p.download || 0)
  return { used, total: p.total, percent: Math.min(100, (used / p.total) * 100) }
})

// ---- 订阅链接显隐：纯浏览器本地偏好，默认显示 ----
const showSubUrl = ref(localStorage.getItem('clashv_show_sub_url') !== '0')
watch(showSubUrl, (v) => localStorage.setItem('clashv_show_sub_url', v ? '1' : '0'))

// 复制订阅链接（非 secure 上下文退 execCommand，同 ipinfo.js）
function copySubUrl() {
  const url = activeProfile.value?.url
  if (!url) return
  const done = () => toast('已复制订阅链接', 'success')
  navigator.clipboard?.writeText(url).then(done).catch(() => {
    const ta = document.createElement('textarea')
    ta.value = url
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
    done()
  })
}

// ---- 切换订阅弹窗 ----
const showSwitch = ref(false)
const switchList = ref([])
const switchActive = ref('')
const switchKeyword = ref('')
const switchSelected = ref('')
const switchLoading = ref(false)
const switching = ref(false)

async function openSwitch() {
  showSwitch.value = true
  switchLoading.value = true
  switchKeyword.value = ''
  switchSelected.value = ''
  try {
    const data = await api.get('/api/profiles')
    switchList.value = data.profiles || []
    switchActive.value = data.active || ''
    switchSelected.value = switchActive.value
  } catch (e) {
    showSwitch.value = false
    toast(e.message, 'error')
  } finally {
    switchLoading.value = false
  }
}

// 名称模糊匹配：忽略大小写与空格的子序列匹配（如 hk 命中「香港-01」）
function fuzzyHit(name, kw) {
  const k = (kw || '').toLowerCase().replace(/\s+/g, '')
  if (!k) return true
  let i = 0
  for (const ch of name.toLowerCase()) {
    if (ch === k[i]) i++
    if (i >= k.length) return true
  }
  return false
}

const switchFiltered = computed(() =>
  switchList.value.filter(p => fuzzyHit(p.name, switchKeyword.value))
)

async function confirmSwitch() {
  if (!switchSelected.value || switching.value) return
  switching.value = true
  try {
    const r = await api.post(`/api/profiles/${switchSelected.value}/activate`)
    if (r.error) {
      toast('切换失败：' + r.error, 'error')
    } else {
      toast('订阅已切换' + (r.restarted ? '，内核已重载' : ''), 'success')
      showSwitch.value = false
      loadProfiles()
      refreshStatus()
      loadProxies()
    }
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    switching.value = false
  }
}
const subExpire = computed(() => {
  if (!activeProfile.value?.expire) return ''
  const d = new Date(activeProfile.value.expire * 1000)
  const p2 = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
})

// ---- 运行时配置查看 + 订阅文件编辑 ----
const showConfig = ref(false)
const cfgContent = ref('')
const cfgLoading = ref(false)
// 编辑态加载的是订阅原文件（与查看态的运行时合成配置不同：后者含插件注入的
// 端口/DNS/规则）。保存后该订阅一直用编辑后的文件，重新拉取订阅会覆盖。
const cfgEditing = ref(false)
const cfgEditContent = ref('')
const cfgOriginal = ref('')
const cfgSaving = ref(false)
// 正在编辑的订阅 id：进入编辑态时记下，保存按它落盘——不能用 activeProfile 兜底取，
// 否则编辑 A 期间切换激活订阅到 B，会把 A 的内容写进 B 的订阅文件
const cfgProfileId = ref(null)
// 弹窗全屏态：优先系统级全屏（Fullscreen API 盖满整个浏览器窗口），不可用时回退
// iframe 内 fixed 铺满插件区域；两种形态下查看区/编辑框都占满剩余空间
const cfgFull = ref(false)

// 未保存草稿：编辑内容按订阅 id 存 localStorage（惯例 clashv_ 前缀），切换订阅、
// 关弹窗、刷新页面后重新进入编辑态都能恢复；保存成功或改回原文时清除
const draftKey = id => `clashv_profile_draft_${id}`

/**
 * 读取指定订阅的未保存编辑草稿。
 *
 * @param {number|string} id 订阅 id
 * @returns {string|null} 草稿内容；无草稿或 localStorage 不可用（隐私模式等）时返回 null
 */
function loadDraft(id) {
  try {
    return localStorage.getItem(draftKey(id))
  } catch {
    return null
  }
}

/**
 * 关闭配置弹窗：若正处系统级全屏先退出，再复位弹窗与全屏标记。
 *
 * @returns {void}
 */
function closeCfg() {
  if (document.fullscreenElement === cfgModalEl()) {
    document.exitFullscreen().catch(() => { /* 浏览器自行处理 */ })
  }
  showConfig.value = false
  cfgFull.value = false
}

async function viewConfig() {
  showConfig.value = true
  cfgLoading.value = true
  cfgEditing.value = false
  try {
    const r = await api.get('/api/core/config')
    cfgContent.value = r.content || ''
  } catch (e) {
    showConfig.value = false
    toast(e.message, 'error')
  } finally {
    cfgLoading.value = false
  }
}

async function editProfileContent() {
  const id = activeProfile.value?.id
  if (!id) return
  try {
    const r = await api.get(`/api/profiles/${id}/content`)
    cfgProfileId.value = id
    cfgOriginal.value = r.content || ''
    // 有未保存草稿则恢复（切走再切回、中途关弹窗都不丢），否则用服务器原文
    const draft = loadDraft(id)
    if (draft != null && draft !== cfgOriginal.value) {
      cfgEditContent.value = draft
      toast('已恢复上次未保存的编辑内容', 'info')
    } else {
      cfgEditContent.value = cfgOriginal.value
    }
    cfgEditing.value = true
  } catch (e) {
    toast(e.message, 'error')
  }
}

async function saveProfileContent() {
  const id = cfgProfileId.value
  if (!id || cfgSaving.value) return
  if (cfgEditContent.value === cfgOriginal.value) {
    cfgEditing.value = false
    toast('内容未变化', 'info')
    return
  }
  cfgSaving.value = true
  try {
    await api.put(`/api/profiles/${id}/content`, { content: cfgEditContent.value })
    cfgEditing.value = false
    try { localStorage.removeItem(draftKey(id)) } catch { /* 隐私模式等静默 */ }
    closeCfg()
    toast('订阅文件已保存，重新拉取该订阅会覆盖此修改', 'success', 5000)
    if (await ask('重启内核', '订阅文件已修改，立即重启内核以应用新的订阅内容？')) {
      try {
        await api.post('/api/core/restart')
        toast('内核已重启，新订阅内容已生效', 'success')
        refreshStatus()
        loadProxies()
      } catch (e) {
        toast(e.message, 'error')
      }
    }
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    cfgSaving.value = false
  }
}

// 编辑中内容实时落草稿：改回与原文一致时清掉，避免留下永远弹「已恢复」的幽灵草稿。
// 进入编辑态的首次赋值发生在 cfgEditing 置 true 之前，不会触发本 watch 误写
watch(cfgEditContent, v => {
  if (!cfgEditing.value || !cfgProfileId.value) return
  try {
    if (v === cfgOriginal.value) localStorage.removeItem(draftKey(cfgProfileId.value))
    else localStorage.setItem(draftKey(cfgProfileId.value), v)
  } catch { /* 隐私模式等场景静默 */ }
})

// ---- 弹窗全屏（与日志页同款方案，挂载目标换成弹窗卡片）----
// 优先系统级 Fullscreen API 盖满整个浏览器窗口（LuCI 内嵌时入口页 app.js 的 iframe
// 已放行 allowfullscreen）；不支持/被拒（如 iOS Safari 仅允许 video 全屏）时回退
// iframe 内 fixed 铺满插件区域。卡片在 .n-modal-body-wrapper（fixed inset:0，无
// transform 祖先）内，fixed 包含块即 iframe 视口，可精确铺满
const cfgModalEl = () => document.querySelector('.cfg-modal')

// 系统全屏状态同步：用户按 Esc / 浏览器退出全屏时把 cfgFull 拉回 false；
// fixed 铺满兜底态（无系统全屏事件）不受影响
function onCfgFsChange() {
  cfgFull.value = document.fullscreenElement === cfgModalEl()
}

/**
 * 切换配置弹窗全屏：已全屏则退出；否则请求系统级全屏，失败时回退 fixed 铺满态。
 *
 * @returns {void}
 */
async function toggleCfgFull() {
  if (document.fullscreenElement) {
    try { await document.exitFullscreen() } catch { /* 浏览器自行处理 */ }
    return
  }
  try {
    await cfgModalEl().requestFullscreen()
  } catch {
    cfgFull.value = !cfgFull.value
    // fixed 铺满态从头显示内容：常规态在窄屏可能残留横向滚动位置（卡片从常规布局
    // 切到 fixed 的瞬间浏览器会把旧的滚动偏移记进新容器），不清零内容会整体左移出屏
    if (cfgFull.value) {
      const el = cfgModalEl()
      if (el) { el.scrollLeft = 0; el.scrollTop = 0 }
    }
  }
}

onMounted(() => document.addEventListener('fullscreenchange', onCfgFsChange))
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onCfgFsChange)
  if (document.fullscreenElement === cfgModalEl()) {
    document.exitFullscreen().catch(() => { /* 浏览器自行处理 */ })
  }
})

// ---- 快速切换：分组手风琴，默认全展开、可折叠；节点点击先确认再切换 ----
const folded = ref({}) // 组名 → 是否折叠（缺省 false = 展开）

// 整组测速（与代理页共用：逐节点限并发 + 进度 + 延迟实时回填）
const { testing, testProg, testGroup } = useGroupTest(proxies)

// 组头测速入口：先展开该组，让用户看到延迟逐个回填的过程
async function startGroupTest(g) {
  folded.value[g.name] = false
  await testGroup(g)
}

function delayOf(nodeName) {
  const h = proxies.value[nodeName]?.history
  return Array.isArray(h) && h.length ? h[h.length - 1].delay : 0
}

async function pick(g, node) {
  if (node === currentOf(g)) return // 重复点击当前节点不动作，也就无需确认
  if (!(await ask('切换节点', `确认把「${g.name}」切换到「${node}」？切换后新连接将通过该节点代理`))) return
  try {
    await api.put('/api/proxies/' + encodeURIComponent(g.name), { name: node })
    toast(`「${g.name}」已切换到 ${node}`, 'success')
    loadProxies()
  } catch (e) {
    toast(e.message, 'error')
  }
}

// ---- 流量里程表：显示 内核累计 - 基线，清零即从当前值重新统计 ----
const trip = computed(() => tripTotals())

function onTripReset() {
  resetTrip()
  toast('累计流量已重置，重新开始统计', 'success')
}

// ---- 出站模式 / DNS 快捷切换（瓦片齿轮 → 弹窗） ----
const MODE_LABEL = { rule: '规则', global: '全局', direct: '直连' }
const MODES = [
  { value: 'rule', label: '规则', desc: '按订阅规则分流：国内直连、代理流量按规则匹配（推荐）' },
  { value: 'global', label: '全局', desc: '所有连接都走代理节点，不按规则分流' },
  { value: 'direct', label: '直连', desc: '所有连接都直连，临时完全不经过代理' },
]
const showMode = ref(false)
const modeBusy = ref('')

async function applyMode(mode) {
  if (modeBusy.value || (status.value?.mode || 'rule') === mode) return
  modeBusy.value = mode
  try {
    const r = await api.put('/api/core/mode', { mode })
    if (store.status) store.status = { ...store.status, mode: r.mode }
    toast('出站模式已切换为「' + (MODE_LABEL[r.mode] || r.mode) + '」', 'success')
    showMode.value = false
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    modeBusy.value = ''
  }
}

const showDns = ref(false)
const dnsDraft = ref({ dns: true, dns_mode: 'fake-ip' })
const dnsBusy = ref(false)

function openDns() {
  dnsDraft.value = { dns: !!status.value?.dns, dns_mode: status.value?.dns_mode || 'fake-ip' }
  showDns.value = true
}

// DNS 走完整设置接口：先取全量再改两个字段回写（PUT 是整体替换）
async function applyDns() {
  if (dnsBusy.value) return
  dnsBusy.value = true
  try {
    const s = await api.get('/api/settings')
    s.dns = dnsDraft.value.dns
    s.dns_mode = dnsDraft.value.dns_mode
    const r = await api.put('/api/settings', s)
    toast('DNS 设置已保存' + (r.restarted ? '，内核已重启生效' : ''), 'success')
    showDns.value = false
    refreshStatus()
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    dnsBusy.value = false
  }
}

// ---- TUN 快捷设置（瓦片齿轮 → 弹窗，配置项与设置页 TUN 卡一致） ----
const showTun = ref(false)
const tunDraft = ref({ tun: false, tun_stack: 'mixed' })
const tunBusy = ref(false)

function openTun() {
  tunDraft.value = { tun: !!status.value?.tun, tun_stack: status.value?.tun_stack || 'mixed' }
  showTun.value = true
}

// 与 DNS 同一套路：先取全量再改 tun/tun_stack 回写（PUT 是整体替换）
async function applyTun() {
  if (tunBusy.value) return
  tunBusy.value = true
  try {
    const s = await api.get('/api/settings')
    s.tun = tunDraft.value.tun
    s.tun_stack = tunDraft.value.tun_stack
    const r = await api.put('/api/settings', s)
    toast('TUN 设置已保存' + (r.restarted ? '，内核已重启生效' : ''), 'success')
    showTun.value = false
    refreshStatus()
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    tunBusy.value = false
  }
}

// ---- 混合端口使用说明（瓦片齿轮 → 弹窗） ----
const showPort = ref(false)
// 弹窗示例里的主机地址：直接用打开本页面所用的地址（即路由器 IP）
const locationHost = location.hostname || '<路由器IP>'

const portHelp = computed(() => {
  const h = location.hostname || '<路由器IP>'
  const p = status.value?.mixed_port || 7890
  return [
    { os: 'Windows', steps: `设置 → 网络和 Internet → 代理 → 手动设置代理：地址 ${h}，端口 ${p}，保存即生效` },
    { os: 'macOS', steps: `系统设置 → 网络 → 详细信息 → 代理：开启「网页代理 (HTTP)」和「安全网页代理 (HTTPS)」，地址 ${h} 端口 ${p}` },
    { os: 'iOS / iPadOS', steps: `设置 → Wi-Fi → 当前网络 (i) → 配置代理 → 手动：服务器 ${h}，端口 ${p}` },
    { os: 'Android', steps: `设置 → WLAN → 长按当前网络 → 修改网络 → 高级 → 代理选「手动」：主机 ${h}，端口 ${p}` },
    { os: '浏览器插件', steps: `SwitchyOmega 等代理插件：HTTP 代理填 ${h}:${p}（SOCKS5 亦共用此端口）` },
    { os: '终端（macOS / Linux）', steps: `export https_proxy=http://${h}:${p} http_proxy=http://${h}:${p}` },
  ]
})

// ---- 出口 IP：运行中在版本号旁显示 国内直连 IP / 代理出口 IP，点「更多」弹窗看详情。
// ---- 数据与「IP 信息」卡片共用 ipinfo.js 同一份状态；显示/隐藏偏好存 localStorage（ipDisplay.js） ----
const showIpModal = ref(false)

// 内核启动/停止时拉取或清空；重启（running 抖动）后也会重新拉
watch(
  () => status.value?.running,
  (running) => {
    if (running) loadIpInfo(running)
    else if (probeMode.value === 'openwrt') ipData.value = null
  },
)

// ---- 首页卡片布局：区块顺序 + 显隐（homeLayout.js，localStorage 持久化）。
// ---- 排序靠 .page（flex column）上的 CSS order，无需改模板结构；入口在运行行右侧 ----
const showLayout = ref(false)

// 打开项目 GitHub 仓库（新标签；noopener 断开 opener，防新页反向操控本页）
function openGitHub() {
  window.open('https://github.com/diduweiwu/openwrt-clashv', '_blank', 'noopener')
}

const secStyle = (key) => ({ order: orderOf(key) })
// 弹窗列表按当前顺序展示（上移/下移即与相邻行交换）
const orderedSections = computed(() => cardOrder.value.map(k => HOME_SECTIONS.find(s => s.key === k)))
const INFO_CARDS = [
  { key: 'ip', label: 'IP 信息' },
  { key: 'clash', label: 'Clash 信息' },
  { key: 'sys', label: '系统信息' },
]

// ---- 布局弹窗拖拽排序：行拖动时实时重排 cardOrder（homeLayout 持久化自动跟随）。
// ---- dragIdx 记录当前拖拽行下标，dragenter 到别的行即把它移到目标位置 ----
const dragIdx = ref(-1)

function onDragStart(i, e) {
  dragIdx.value = i
  e.dataTransfer.effectAllowed = 'move'
  // Firefox 需要 setData 才会触发拖拽
  e.dataTransfer.setData('text/plain', String(i))
}

function onDragEnter(i) {
  if (dragIdx.value < 0 || dragIdx.value === i) return
  const arr = [...cardOrder.value]
  const [moved] = arr.splice(dragIdx.value, 1)
  arr.splice(i, 0, moved)
  dragIdx.value = i
  cardOrder.value = arr
}

function onDragEnd() {
  dragIdx.value = -1
}

function resetHomeLayout() {
  resetLayout()
  toast('已恢复默认布局', 'success')
}

// status 晚于挂载到达时，运行起来后补一次代理列表
watch(
  () => store.status?.running,
  (running, prev) => {
    if (running && !prev) loadProxies()
  },
)

onMounted(() => {
  loadProxies()
  loadProfiles()
})

function currentOf(g) {
  const p = proxies.value[g.name]
  return p?.now || '—'
}
</script>

<template>
  <div class="page home-page">
    <!-- 运行状态：大卡片 hero + 右侧圆形控制按钮（启动/停止 + 重启，同高 52px） -->
    <n-card v-if="sectionVisible('status')" :style="secStyle('status')" class="home-card home-status hero-card" :class="runState">
      <div class="hero">
        <div class="hero-info">
          <div class="hero-topline">
            <!-- 当前服务的插件版本；tag 内循环图标点击检查更新，升级中换进度文案/迷你进度环 -->
            <n-tag v-if="status?.plugin_version" size="small" round :bordered="false" type="info" class="plugin-tag" title="插件版本">
              {{ pluginTagText }}
              <button
                class="tag-refresh"
                :class="{ busy: pluginBusy && pluginPercent > 0 }"
                :title="pluginBusy ? (pluginStageText || '插件升级中…') : '检查插件更新'"
                :aria-label="pluginBusy ? (pluginStageText || '插件升级中') : '检查插件更新'"
                :disabled="pluginBusy"
                @click.stop="checkPluginUpdate"
              >
                <n-progress
                  v-if="pluginBusy && pluginPercent > 0"
                  class="tag-prog"
                  type="circle"
                  color="currentColor"
                  :percentage="pluginPercent"
                  :show-indicator="false"
                  :stroke-width="24"
                />
                <AppIcon v-else name="refresh" :size="11" :class="{ spin: pluginChecking || pluginBusy }" />
              </button>
            </n-tag>
            <n-button v-if="wizardEntry" size="tiny" type="primary" secondary class="hero-init-btn" title="逐步下载内核、添加订阅并启动" @click="openWizard">
              <template #icon><AppIcon name="zap" :size="12" /></template>初始化
            </n-button>
            <!-- 模式与运行状态放到顶部一排（手机端缩小，和插件版本/工具钮同一行） -->
            <span class="hero-chip mode">
              <AppIcon name="gear" :size="12" />{{ MODE_LABEL[status?.mode] || '规则' }}模式
            </span>
            <span v-if="status?.running" class="hero-chip state">
              <AppIcon name="clock" :size="12" /><span class="state-prefix">已运行 </span>{{ fmtUptime(status.uptime) }}
            </span>
            <span v-else class="hero-chip state muted">
              <AppIcon name="plug" :size="12" />内核未运行
            </span>
          </div>
          <div class="hero-headline">
            <div class="hero-title-row">
              <div class="hero-title" :class="runState">
                <span class="hero-title-dot"></span>
                <span>{{ status?.running ? '代理正在运行' : status?.starting ? '正在启动内核…' : '代理已停止' }}</span>
              </div>
              <!-- 布局 / GitHub 工具钮跟在代理标题后面 -->
              <div class="hero-title-actions">
                <n-button quaternary size="tiny" class="icon-btn" title="卡片布局：调整顺序与显隐" @click="showLayout = true">
                  <AppIcon name="layers" :size="15" />
                </n-button>
                <n-button quaternary size="tiny" class="icon-btn" title="GitHub 仓库" @click="openGitHub">
                  <AppIcon name="github" :size="15" />
                </n-button>
              </div>
            </div>
            <div v-if="status?.profile" class="hero-sub">
              <span class="hero-chip profile">
                <AppIcon name="file-text" :size="12" />{{ status.profile }}
              </span>
            </div>
          </div>
        </div>
        <!-- 圆形控制按钮：与相邻按钮同高（52px），主按钮随运行态切换启动/停止配色 -->
        <div class="hero-actions">
          <button
            class="ctrl-btn ctrl-main"
            :class="status?.running ? 'is-stop' : 'is-start'"
            :title="status?.running ? '停止内核' : '启动内核'"
            :aria-label="status?.running ? '停止内核' : '启动内核'"
            :disabled="busy === 'restart' || busy === 'start' || busy === 'stop'"
            @click="coreAction(status?.running ? 'stop' : 'start')"
          >
            <span v-if="busy === 'start' || busy === 'stop'" class="ctrl-spin"></span>
            <AppIcon v-else name="power" :size="22" :stroke-width="2" />
          </button>
          <button
            class="ctrl-btn ctrl-restart"
            title="重启内核"
            aria-label="重启内核"
            :disabled="!status?.running || busy !== ''"
            @click="coreAction('restart')"
          >
            <span v-if="busy === 'restart'" class="ctrl-spin"></span>
            <AppIcon v-else name="restart" :size="20" :stroke-width="2.2" />
          </button>
        </div>
      </div>
    </n-card>

    <!-- 当前订阅：名称/链接 + 流量环 + 元信息小卡 -->
    <n-card v-if="sectionVisible('profile')" :style="secStyle('profile')" class="home-card home-profile">
      <div class="sec-head">
        <h3><AppIcon class="sec-ico" name="file-text" :size="16" />当前订阅</h3>
        <div class="sub-actions">
          <n-button size="small" title="拉取当前订阅最新内容" :loading="subBusy" :disabled="!activeProfile" @click="refreshProfile">
            <template #icon><AppIcon name="refresh" :size="13" /></template>更新
          </n-button>
          <n-button v-if="status?.running" size="small" title="查看运行时配置（config.yaml）" @click="viewConfig">
            <template #icon><AppIcon name="file-code" :size="13" /></template>查看
          </n-button>
          <n-button size="small" title="切换订阅" @click="openSwitch">
            <template #icon><AppIcon name="swap" :size="13" /></template>切换
          </n-button>
          <n-button size="small" title="添加订阅" @click="showAdd = true">
            <template #icon><AppIcon name="plus" :size="13" /></template>添加
          </n-button>
        </div>
      </div>
      <n-empty v-if="!status?.profile" description="未设置订阅，请先选择并启用">
        <template #extra>
          <n-button size="small" type="primary" secondary @click="openWizard">
            <template #icon><AppIcon name="zap" :size="13" /></template>初始化
          </n-button>
        </template>
      </n-empty>
      <div v-else class="profile-body">
        <div class="profile-info">
          <div class="profile-name">{{ status.profile }}</div>
          <!-- 订阅链接：可点击复制；显隐开关保留原有「打码但不消失」的遮罩语义 -->
          <div class="url-box">
            <button
              v-if="showSubUrl && activeProfile?.url"
              class="sub-url mono" title="点击复制订阅链接" @click="copySubUrl"
            >{{ activeProfile.url }}</button>
            <span v-else-if="!activeProfile?.url" class="dim">手动节点（无订阅链接）</span>
            <span v-else class="dim">••••••••••••</span>
            <span v-if="activeProfile?.url" class="url-actions">
              <button class="sub-eye" title="复制订阅链接" @click="copySubUrl">
                <AppIcon name="copy" :size="12" />
              </button>
              <button
                class="sub-eye"
                :title="showSubUrl ? '隐藏订阅链接' : '显示订阅链接'"
                @click="showSubUrl = !showSubUrl"
              >
                <AppIcon :name="showSubUrl ? 'eye' : 'eye-off'" :size="12" />
              </button>
            </span>
          </div>
          <div class="meta-grid">
            <div class="meta-tile">
              <span>更新时间</span>
              <b>{{ activeProfile?.updated_at ? fmtTime(activeProfile.updated_at) : '—' }}</b>
            </div>
            <div class="meta-tile">
              <span>配置体积</span>
              <b class="mono">{{ activeProfile?.size ? fmtBytes(activeProfile.size) : '—' }}</b>
            </div>
            <div v-if="subExpire" class="meta-tile">
              <span>到期时间</span>
              <b class="mono">{{ subExpire }}</b>
            </div>
          </div>
        </div>
        <!-- 订阅流量：conic-gradient 圆环（机场未提供 total 时退回文字提示） -->
        <div v-if="subTraffic" class="usage-ring-wrap">
          <div class="usage-ring" :style="{ '--p': subTraffic.percent }">
            <div class="usage-ring-inner">
              <b>{{ Math.round(subTraffic.percent) }}<em>%</em></b>
              <span>已用</span>
            </div>
          </div>
          <span class="usage-text mono">{{ fmtBytes(subTraffic.used) }} / {{ fmtBytes(subTraffic.total) }}</span>
        </div>
        <div v-else class="usage-ring-wrap empty">
          <div class="usage-empty">
            <AppIcon name="activity" :size="18" />
            <span>机场未提供流量信息</span>
          </div>
        </div>
      </div>
    </n-card>

    <!-- 流量：指标瓦片 + 独立图表面板 -->
    <n-card v-if="sectionVisible('traffic')" :style="secStyle('traffic')" class="home-card home-traffic">
      <div class="sec-head">
        <h3><AppIcon class="sec-ico" name="activity" :size="16" />实时信息</h3>
        <n-button
          class="trip-reset" quaternary size="small"
          title="重置里程：丢弃当前累计，从零重新统计" @click="onTripReset"
        >
          <template #icon><AppIcon name="restart" :size="14" /></template>重置
        </n-button>
      </div>
      <!-- 指标做成小卡片瓦片：图标 + 标签在上、数值在下；连接/CPU/内存移至侧栏底部 -->
      <div class="traffic-nums" :class="{ 'has-watchdog': watchdog }">
        <div class="meta-item tint-b">
          <span class="k"><AppIcon name="upload" :size="13" />上传</span>
          <span class="v mono" style="color: var(--green)">{{ fmtRateParts(traffic.up).n }}<em class="v-unit">{{ fmtRateParts(traffic.up).u }}</em></span>
        </div>
        <div class="meta-item tint-a">
          <span class="k"><AppIcon name="download" :size="13" />下载</span>
          <span class="v mono" style="color: var(--accent)">{{ fmtRateParts(traffic.down).n }}<em class="v-unit">{{ fmtRateParts(traffic.down).u }}</em></span>
        </div>
        <div class="meta-item tint-b">
          <span class="k"><AppIcon name="history" :size="13" />累计上传</span>
          <span class="v mono" style="color: var(--green)">{{ fmtBytesParts(trip.up).n }}<em class="v-unit">{{ fmtBytesParts(trip.up).u }}</em></span>
        </div>
        <div class="meta-item tint-a">
          <span class="k"><AppIcon name="history" :size="13" />累计下载</span>
          <span class="v mono" style="color: var(--accent)">{{ fmtBytesParts(trip.down).n }}<em class="v-unit">{{ fmtBytesParts(trip.down).u }}</em></span>
        </div>
        <!-- 断网守护状态瓦片：设置-网络里开启后出现在第五格，未启用不占位 -->
        <div class="meta-item tint-c" v-if="watchdog" :title="watchTitle">
          <span class="k"><AppIcon name="zap" :size="13" />断网守护</span>
          <span class="v" :style="{ color: watchView.color }">{{ watchView.text }}</span>
        </div>
        <!-- 出口 IP 组合瓦片（仅运行中显示）：直连/代理各一行，右上工具区「更多/显隐」
             两钮（检测位置切换是低频设置，收进「更多」详情弹窗底部）；
             显隐开关是遮罩语义——隐藏时瓦片不消失，IP 值打码为星号 -->
        <div v-if="status?.running" class="meta-item tint-c ip-combo">
          <span class="k">
            <AppIcon name="globe" :size="13" />出口 IP
            <button class="ip-more" title="查看更多出口 IP 详情" @click="showIpModal = true">
              <AppIcon name="expand" :size="11" />
            </button>
            <!-- 显隐开关：隐藏=IP 值打码星号（卡片保留），显示=真实 IP -->
            <button
              class="ip-more"
              :title="showIps ? '隐藏出口 IP（打码为星号）' : '显示出口 IP'"
              @click="showIps = !showIps"
            >
              <AppIcon :name="showIps ? 'eye' : 'eye-off'" :size="11" />
            </button>
          </span>
          <span class="ip-row">
            <em>直连</em>
            <button
              class="ip-row-v mono" :disabled="!showIps"
              :title="showIps ? '国内直连出口 IP，点击复制' : '出口 IP 已隐藏'"
              @click="showIps && copyIp(ipData?.direct)"
            >{{ showIps ? ipText(ipData?.direct) : '***.***.***.***' }}</button>
          </span>
          <span class="ip-row">
            <em>代理</em>
            <button
              class="ip-row-v mono" :disabled="!showIps"
              :title="showIps ? (ipTitle(ipData?.proxy) || '代理出口 IP，点击复制') : '出口 IP 已隐藏'"
              @click="showIps && copyIp(ipData?.proxy)"
            >{{ showIps ? ipText(ipData?.proxy) : '***.***.***.***' }}</button>
          </span>
        </div>
      </div>
      <!-- 独立图表面板：浅底圆角，图例与标题常驻；内核未运行时给空态 -->
      <div class="chart-panel">
        <div class="chart-head">
          <span class="chart-title">最近 10 分钟</span>
          <div class="chart-legend">
            <span class="lg up"><i></i>上传</span>
            <span class="lg down"><i></i>下载</span>
          </div>
        </div>
        <Sparkline v-if="status?.running" :series="store.history" :height="170" />
        <n-empty v-else description="内核未运行" style="padding: 34px 0" />
      </div>
    </n-card>

    <!-- 切换节点：分组手风琴，默认全展开；容器限高，超出出现竖向滚动 -->
    <n-card v-if="sectionVisible('nodes')" :style="secStyle('nodes')" class="home-card home-nodes">
      <div class="sec-head">
        <h3><AppIcon class="sec-ico" name="shuffle" :size="16" />切换节点</h3>
        <span class="page-sub">点击节点确认后切换 · 点击分组标题可折叠</span>
      </div>
      <n-empty v-if="!status?.running" description="内核未运行，启动后可切换节点" />
      <n-empty v-else-if="selectableGroups.length === 0" description="订阅中没有可手动选择的代理组" />
      <div v-else class="group-acc">
        <div v-for="g in selectableGroups" :key="g.name" class="grp">
          <!-- 组头拆成并列两元素：折叠热区 + 测速钮（button 内不允许再嵌 button） -->
          <div class="grp-head">
            <button class="grp-fold" @click="folded[g.name] = !folded[g.name]">
              <span class="g-name">{{ g.name }}</span>
              <span class="g-count">{{ g.all.length }} 节点</span>
              <span class="g-now">{{ currentOf(g) }}</span>
              <span class="g-arrow" :class="{ open: !folded[g.name] }">›</span>
            </button>
            <n-button
              class="grp-test" size="small" quaternary
              title="整组测速：逐个测组内节点延迟并刷新"
              :loading="testing === g.name" :disabled="testing !== ''"
              @click="startGroupTest(g)"
            >
              <template #icon><AppIcon name="zap" :size="13" /></template>
              {{ testing === g.name ? `测速中 ${testProg}` : '测速' }}
            </n-button>
          </div>
          <div v-show="!folded[g.name]" class="grp-body">
            <button
              v-for="node in g.all"
              :key="node"
              class="node-card"
              :class="{ on: node === currentOf(g) }"
              @click="pick(g, node)"
            >
              <span class="n-name">{{ node }}</span>
              <span class="n-foot">
                <span class="n-type">{{ proxies[node]?.type || '' }}</span>
                <span class="mono n-delay" :style="{ color: delayColor(delayOf(node)) }">
                  {{ delayOf(node) > 0 ? delayOf(node) + 'ms' : '' }}
                </span>
              </span>
              <span v-if="node === currentOf(g)" class="n-check"><AppIcon name="check" :size="11" :stroke-width="2.6" /></span>
            </button>
          </div>
        </div>
      </div>
    </n-card>

    <!-- 页面末尾：解锁测试独占一行，IP 信息 / Clash 信息 / 系统信息三卡一行（等高，窄屏单列） -->
    <!-- UnlockPanel 是多根组件（卡片+弹窗），Vue 不对多根组件做 attrs 透传，
         order/v-if 必须套在外层 div 上，否则排序样式会静默失效（曾致解锁测试跑到最前） -->
    <div v-if="sectionVisible('unlock')" :style="secStyle('unlock')" class="home-cell home-unlock">
      <UnlockPanel />
    </div>
    <div v-if="sectionVisible('info')" class="home-cell home-grid3 home-info" :style="secStyle('info')">
      <HomeInfoCards
        :core-busy="coreUpgrading" :core-percent="corePercent" :core-stage="coreStageText"
        @check-core="checkCoreUpdate" @open-tun="openTun" @open-dns="openDns"
        @open-mode="showMode = true" @open-port="showPort = true"
      />
    </div>

    <!-- 卡片布局弹窗：上下移调区块顺序 + 开关显隐（homeLayout.js localStorage 持久化） -->
    <n-modal
      preset="card"
      title="首页卡片布局"
      :show="showLayout"
      :style="{ width: '480px', maxWidth: '94vw' }"
      @update:show="showLayout = false"
    >
      <div class="layout-body">
        <template v-for="(s, i) in orderedSections" :key="s.key">
          <div
            class="layout-row"
            :class="{ dragging: dragIdx === i }"
            draggable="true"
            @dragstart="onDragStart(i, $event)"
            @dragenter.prevent="onDragEnter(i)"
            @dragover.prevent
            @dragend="onDragEnd"
          >
            <span class="layout-grip" title="拖拽调整顺序"><AppIcon name="drag" :size="14" /></span>
            <!-- 触屏无 HTML5 拖拽：箭头上下移仅在触屏/窄屏显示，桌面端隐藏 -->
            <span class="layout-ops">
              <button class="layout-btn" :disabled="i === 0" title="上移" @click="moveSection(s.key, -1)">
                <AppIcon name="chevron-up" :size="13" />
              </button>
              <button class="layout-btn" :disabled="i === orderedSections.length - 1" title="下移" @click="moveSection(s.key, 1)">
                <AppIcon name="chevron-down" :size="13" />
              </button>
            </span>
            <span class="layout-label">{{ s.label }}</span>
            <!-- 运行状态卡固定显示：不放开关，提示必显示 -->
            <span v-if="s.key === 'status'" class="layout-fixed">必显示</span>
            <n-switch
              v-else-if="s.key !== 'info'"
              size="small"
              :value="cardVisible(s.key)"
              @update:value="(v) => toggleCard(s.key, v)"
            />
          </div>
          <!-- 信息卡组的三张卡可单独隐藏，小号开关排一行 -->
          <div v-if="s.key === 'info'" class="layout-sub">
            <span v-for="c in INFO_CARDS" :key="c.key" class="layout-sub-item">
              {{ c.label }}
              <n-switch
                size="small"
                :value="cardVisible(c.key)"
                @update:value="(v) => toggleCard(c.key, v)"
              />
            </span>
          </div>
        </template>
        <div class="layout-foot">
          <n-button quaternary size="small" @click="resetHomeLayout">恢复默认</n-button>
          <n-button type="primary" size="small" @click="showLayout = false">
            <template #icon><AppIcon name="check" :size="13" /></template>完成
          </n-button>
        </div>
      </div>
    </n-modal>

    <!-- 添加订阅弹窗（首页原地弹出） -->
    <SubFormModal :open="showAdd" @close="showAdd = false" @added="onSubAdded" />
    <!-- 初始化引导弹窗已上移 App.vue 全局挂载（自动弹出需跨路由可见），首页入口只设 store 状态 -->

    <!-- 切换订阅弹窗 -->
    <n-modal
      preset="card"
      title="切换订阅"
      :show="showSwitch"
      :style="{ width: '620px', maxWidth: '94vw' }"
      @update:show="showSwitch = false"
    >
      <div class="switch-body">
        <n-input v-model:value="switchKeyword" placeholder="按名称搜索订阅，支持关键字模糊匹配…" clearable />
        <!-- 固定高度面板：列表多少条弹窗都不跳动，超出出垂直滚动条 -->
        <div class="switch-panel">
          <n-empty v-if="switchLoading" description="加载中…" style="margin: auto" />
          <n-empty
            v-else-if="!switchFiltered.length"
            :description="switchList.length ? '没有匹配的订阅' : '还没有订阅，请先到「订阅」页添加'"
            style="margin: auto"
          />
          <div v-else class="switch-list">
            <button
              v-for="p in switchFiltered"
              :key="p.id"
              class="switch-row"
              :class="{ sel: switchSelected === p.id }"
              @click="switchSelected = p.id"
            >
              <span class="s-name">{{ p.name }}</span>
              <n-tag v-if="switchActive === p.id" size="small" round :bordered="false" type="primary">当前</n-tag>
            </button>
          </div>
        </div>
        <div class="switch-foot">
          <span class="page-sub">选中后需确认才会切换并重载内核</span>
          <n-button
            type="primary"
            :loading="switching"
            :disabled="!switchSelected || switchSelected === switchActive"
            @click="confirmSwitch"
          >
            <template #icon><AppIcon name="check" :size="14" /></template>切换
          </n-button>
        </div>
      </div>
    </n-modal>

    <!-- 出站模式切换弹窗：点选项立即生效 -->
    <n-modal
      preset="card"
      title="出站模式"
      :show="showMode"
      :style="{ width: '540px', maxWidth: '94vw' }"
      @update:show="showMode = false"
    >
      <div class="mode-body">
        <button
          v-for="m in MODES"
          :key="m.value"
          class="mode-row"
          :class="{ sel: (status?.mode || 'rule') === m.value }"
          :disabled="!!modeBusy"
          @click="applyMode(m.value)"
        >
          <span class="m-name">
            {{ m.label }}
            <n-tag v-if="(status?.mode || 'rule') === m.value" size="small" round :bordered="false" type="primary">当前</n-tag>
            <span v-if="modeBusy === m.value" class="m-busy">切换中…</span>
          </span>
          <span class="m-desc">{{ m.desc }}</span>
        </button>
        <div class="page-sub" style="margin-top:2px">运行中的内核立即生效，选择会记住，重启后仍生效</div>
      </div>
    </n-modal>

    <!-- DNS 设置弹窗：接管开关 + 解析模式 -->
    <n-modal
      preset="card"
      title="DNS 设置"
      :show="showDns"
      :style="{ width: '540px', maxWidth: '94vw' }"
      @update:show="showDns = false"
    >
      <div class="mode-body">
        <div class="dns-row">
          <div class="dns-text">
            <span class="m-name">DNS 接管</span>
            <span class="m-desc">由内核接管局域网 DNS 解析</span>
          </div>
          <n-switch v-model:value="dnsDraft.dns" size="small" />
        </div>
        <button
          class="mode-row"
          :class="{ sel: dnsDraft.dns_mode === 'fake-ip' }"
          :disabled="!dnsDraft.dns || dnsBusy"
          @click="dnsDraft.dns_mode = 'fake-ip'"
        >
          <span class="m-name">fake-ip</span>
          <span class="m-desc">返回假 IP，命中快、兼容性最好（推荐）</span>
        </button>
        <button
          class="mode-row"
          :class="{ sel: dnsDraft.dns_mode === 'redir-host' }"
          :disabled="!dnsDraft.dns || dnsBusy"
          @click="dnsDraft.dns_mode = 'redir-host'"
        >
          <span class="m-name">redir-host</span>
          <span class="m-desc">返回真实 IP，个别不支持假 IP 的设备更稳</span>
        </button>
        <div class="mode-foot">
          <span class="page-sub">保存后内核自动重启生效</span>
          <n-button type="primary" size="small" :loading="dnsBusy" @click="applyDns">保存</n-button>
        </div>
      </div>
    </n-modal>

    <!-- TUN 设置弹窗：接管开关 + 协议栈（与设置页 TUN 卡一致） -->
    <n-modal
      preset="card"
      title="TUN 设置"
      :show="showTun"
      :style="{ width: '540px', maxWidth: '94vw' }"
      @update:show="showTun = false"
    >
      <div class="mode-body">
        <div class="dns-row">
          <div class="dns-text">
            <span class="m-name">TUN 模式</span>
            <span class="m-desc">接管全局流量（含 UDP）；关闭时自动用防火墙接管局域网 TCP</span>
          </div>
          <n-switch v-model:value="tunDraft.tun" size="small" />
        </div>
        <button
          class="mode-row"
          :class="{ sel: tunDraft.tun_stack === 'mixed' }"
          :disabled="!tunDraft.tun || tunBusy"
          @click="tunDraft.tun_stack = 'mixed'"
        >
          <span class="m-name">mixed</span>
          <span class="m-desc">混合协议栈：TCP 走系统栈、UDP 走 gVisor，兼顾性能与兼容（推荐）</span>
        </button>
        <button
          class="mode-row"
          :class="{ sel: tunDraft.tun_stack === 'system' }"
          :disabled="!tunDraft.tun || tunBusy"
          @click="tunDraft.tun_stack = 'system'"
        >
          <span class="m-name">system</span>
          <span class="m-desc">走系统网络栈，性能最好，个别环境兼容性稍弱</span>
        </button>
        <button
          class="mode-row"
          :class="{ sel: tunDraft.tun_stack === 'gvisor' }"
          :disabled="!tunDraft.tun || tunBusy"
          @click="tunDraft.tun_stack = 'gvisor'"
        >
          <span class="m-name">gvisor</span>
          <span class="m-desc">纯用户态实现，兼容性最好，性能略低</span>
        </button>
        <div class="mode-foot">
          <span class="page-sub">保存后内核自动重启生效</span>
          <n-button type="primary" size="small" :loading="tunBusy" @click="applyTun">保存</n-button>
        </div>
      </div>
    </n-modal>

    <!-- 混合端口使用说明 -->
    <n-modal
      preset="card"
      title="混合端口使用说明"
      :show="showPort"
      :style="{ width: '660px', maxWidth: '94vw' }"
      @update:show="showPort = false"
    >
      <div class="help-body">
        <div class="help-endpoint mono">{{ locationHost }}:{{ status?.mixed_port || 7890 }}</div>
        <div class="help-sub">HTTP 与 SOCKS5 共用此端口，任选其一；插件已允许局域网设备连接（allow-lan）。</div>
        <div v-for="s in portHelp" :key="s.os" class="help-sec">
          <div class="h-os">{{ s.os }}</div>
          <div class="h-steps">{{ s.steps }}</div>
        </div>
        <div class="help-note">
          代理连接本身无需任何令牌——「界面访问令牌」只保护本管理页面，与代理无关。
          开启 TUN 或透明代理模式时，局域网设备无需任何配置即自动接管，此端口供手动指定代理的设备使用。
        </div>
      </div>
    </n-modal>

    <!-- 运行时配置查看（编辑态切到订阅原文件），标题行可切全屏 -->
    <n-modal
      preset="card"
      class="cfg-modal"
      :class="{ 'cfg-full': cfgFull }"
      :title="cfgEditing ? '编辑订阅文件' : '运行时配置（config.yaml）'"
      :show="showConfig"
      :style="cfgFull ? undefined : { width: '860px', maxWidth: '94vw' }"
      @update:show="closeCfg"
    >
      <template #header-extra>
        <n-button size="tiny" quaternary :title="cfgFull ? '退出全屏' : '全屏'" @click="toggleCfgFull">
          <template #icon><AppIcon :name="cfgFull ? 'shrink' : 'expand'" :size="14" /></template>
        </n-button>
      </template>
      <template v-if="!cfgEditing">
        <pre v-if="!cfgLoading" class="cfg-view mono">{{ cfgContent }}</pre>
        <n-empty v-else description="加载中…" style="padding: 40px 0" />
        <div class="cfg-foot">
          <span class="page-sub">要改订阅内容？可编辑订阅原文件，保存后重新拉取订阅会覆盖修改</span>
          <n-button size="small" :disabled="cfgLoading || !activeProfile" @click="editProfileContent">
            <template #icon><AppIcon name="edit" :size="13" /></template>编辑
          </n-button>
        </div>
      </template>
      <template v-else>
        <n-input
          v-model:value="cfgEditContent"
          type="textarea"
          class="cfg-edit mono"
          :autosize="cfgFull ? false : { minRows: 20, maxRows: 26 }"
          :resizable="false"
          placeholder="订阅 YAML 内容…"
        />
        <div class="cfg-foot">
          <span class="page-sub">保存后该订阅将使用此文件，重新拉取订阅会覆盖本地修改</span>
          <div class="btn-row">
            <n-button size="small" :disabled="cfgSaving" @click="cfgEditing = false">取消</n-button>
            <n-button type="primary" size="small" :loading="cfgSaving" @click="saveProfileContent">
              <template #icon><AppIcon name="check" :size="13" /></template>保存
            </n-button>
          </div>
        </div>
      </template>
    </n-modal>

    <!-- 出口 IP 详情弹窗（首页「更多」入口） -->
    <IpInfoModal v-model:show="showIpModal" />
    <!-- 升级确认弹窗：新版本徽标 + Release 更新日志（插件/内核检查更新共用） -->
    <UpdateModal
      v-model:show="updateAskShow"
      :title="updateAsk?.title"
      :latest="updateAsk?.latest"
      :current="updateAsk?.current"
      :notes="updateAsk?.notes"
      :pkg-text="updateAsk?.pkgText"
      @confirm="confirmUpdate"
    />
  </div>
</template>

<style scoped>
/* ---- 首页 dashboard：沿用原来的单列纵向排布，每个区块独占一整行，不并排挤压 ---- */
.home-page { gap: 20px; }
.home-card { border-radius: 24px; }
.home-cell { min-width: 0; }
.home-cell > .n-card { height: 100%; }
/* 各内容卡统一使用主题卡片底色（白），不再叠加淡蓝/淡绿渐变，
   保证卡片底色与页面底色、卡片之间的间隙观感统一；层次由卡头容器与内嵌面板体现 */
.home-profile,
.home-nodes {
  background-color: var(--bg-card);
}

/* ---- Hero：渐变主视觉 + 白色文字 + 圆形控制按钮 ---- */
#app .hero-card {
  color: #fff;
  border: none;
  background:
    radial-gradient(circle at 86% 16%, rgba(255, 255, 255, 0.20), transparent 34%),
    radial-gradient(circle at 8% 110%, rgba(255, 255, 255, 0.10), transparent 38%),
    linear-gradient(135deg, #4a5ae6 0%, #6675ff 54%, #8b6bff 100%);
  box-shadow: 0 6px 16px rgba(91, 107, 240, 0.18);
}
#app .hero-card.off {
  background:
    radial-gradient(circle at 86% 16%, rgba(255, 255, 255, 0.12), transparent 34%),
    radial-gradient(circle at 8% 110%, rgba(255, 255, 255, 0.06), transparent 38%),
    linear-gradient(135deg, #2b3352 0%, #3a456e 58%, #4a3d7a 100%);
  box-shadow: 0 6px 16px rgba(32, 38, 66, 0.18);
}
#app .hero-card.wait {
  background:
    radial-gradient(circle at 86% 16%, rgba(255, 255, 255, 0.18), transparent 34%),
    linear-gradient(135deg, #d9822b 0%, #f0a43c 55%, #f6b85c 100%);
  box-shadow: 0 6px 16px rgba(232, 161, 60, 0.18);
}
#app .hero-card:hover {
  border-color: transparent;
  box-shadow: 0 8px 20px rgba(91, 107, 240, 0.24);
}
#app .hero-card.off:hover { box-shadow: 0 8px 20px rgba(32, 38, 66, 0.22); }
#app .hero-card.wait:hover { box-shadow: 0 8px 20px rgba(232, 161, 60, 0.22); }
.hero { display: flex; align-items: center; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
.hero-info { flex: 1; min-width: 0; }
.hero-topline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
/* 状态标识直接放大到标题位置：不再单独显示顶部小胶囊 */
.hero-headline { display: block; }
.hero-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.hero-title-actions { display: flex; align-items: center; gap: 2px; flex: none; }
.hero-title {
  display: flex; align-items: center; gap: 13px;
  font-size: 32px; font-weight: 800; letter-spacing: -0.03em;
  line-height: 1.15; color: #fff;
}
.hero-title-dot {
  width: 16px; height: 16px; border-radius: 50%; flex: none;
  background: #7dffb0;
  box-shadow: 0 0 0 7px rgba(125, 255, 176, 0.16);
}
.hero-title.off .hero-title-dot {
  background: #ff9fa6;
  box-shadow: 0 0 0 7px rgba(255, 159, 166, 0.15);
}
.hero-title.wait .hero-title-dot {
  background: #ffe0a3;
  box-shadow: 0 0 0 7px rgba(255, 224, 163, 0.16);
  animation: hero-dot-blink 1s ease-in-out infinite;
}
.hero-title.on .hero-title-dot { animation: hero-dot-pulse 1.8s ease-in-out infinite; }
@keyframes hero-dot-pulse { 50% { box-shadow: 0 0 0 10px rgba(125, 255, 176, 0.08); } }
@keyframes hero-dot-blink { 50% { opacity: 0.35; } }
.hero-sub { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.hero-chip {
  display: inline-flex; align-items: center; gap: 6px;
  max-width: 100%; padding: 6px 11px;
  border-radius: 999px;
  background: var(--bg-card-2); border: 1px solid var(--border);
  color: var(--text-dim); font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.hero-chip.muted { color: var(--text-dim); }
/* hero 内部的白字/半透明胶囊适配 */
.hero-card .hero-chip {
  background: rgba(255, 255, 255, 0.14);
  border-color: rgba(255, 255, 255, 0.22);
  color: rgba(255, 255, 255, 0.94);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}
.hero-card .hero-chip.muted { color: rgba(255, 255, 255, 0.78); }
.hero-card .icon-btn { color: rgba(255, 255, 255, 0.85); }
.hero-card .icon-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.16); }
/* 版本 tag 与右侧模式/运行胶囊同尺寸：同样的内边距、字号与行高 */
.hero-card :deep(.plugin-tag) {
  --n-color: rgba(255, 255, 255, 0.18) !important;
  --n-text-color: #fff !important;
  height: auto;
  padding: 6px 11px;
  border: 1px solid transparent !important;
  border-radius: 999px;
  background-color: rgba(255, 255, 255, 0.18) !important;
  color: #fff !important;
  font-size: 12px;
  line-height: normal;
}
.hero-card :deep(.plugin-tag .n-tag__content) { color: #fff !important; }
.hero-card :deep(.plugin-tag .tag-refresh) { color: #fff !important; }
/* 初始化入口钮与版本 tag / 模式胶囊同尺寸：tiny 按钮默认 22px 高会明显偏小，
   统一内边距、字号、行高、圆角与半透明白底（padding 比 chip 多 1px 补偿按钮无边框） */
.hero-card :deep(.hero-init-btn) {
  --n-color: rgba(255, 255, 255, 0.18) !important;
  --n-color-hover: rgba(255, 255, 255, 0.28) !important;
  --n-color-pressed: rgba(255, 255, 255, 0.24) !important;
  --n-color-focus: rgba(255, 255, 255, 0.28) !important;
  --n-text-color: #fff !important;
  --n-text-color-hover: #fff !important;
  --n-text-color-pressed: #fff !important;
  --n-text-color-focus: #fff !important;
  --n-border: 1px solid transparent !important;
  --n-border-hover: 1px solid rgba(255, 255, 255, 0.35) !important;
  --n-border-pressed: 1px solid rgba(255, 255, 255, 0.35) !important;
  --n-border-focus: 1px solid rgba(255, 255, 255, 0.35) !important;
  --n-icon-margin: 0 6px 0 0 !important;
  height: auto !important;
  padding: 7px 12px !important;
  border-radius: 999px !important;
  font-size: 12px !important;
  line-height: normal !important;
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}
.hero-actions { display: flex; align-items: center; gap: 12px; flex: none; }
/* 圆形控制按钮：主按钮（启动/停止）与重启按钮同为 52px 高，移动端统一 48px */
.ctrl-btn {
  width: 52px; height: 52px; border-radius: 50%;
  border: 1px solid transparent;
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; font: inherit;
  transition: transform 0.2s cubic-bezier(0.33, 1, 0.68, 1), box-shadow 0.2s, background 0.2s, opacity 0.2s;
}
.ctrl-btn:hover:not(:disabled) { transform: translateY(-2px) scale(1.03); }
.ctrl-btn:active:not(:disabled) { transform: scale(0.96); }
.ctrl-btn:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
.ctrl-btn:disabled { cursor: default; opacity: 0.55; }
.ctrl-main.is-start {
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: #fff;
  box-shadow: 0 12px 24px rgba(91, 107, 240, 0.32);
}
.ctrl-main.is-stop {
  background: linear-gradient(135deg, #f26a6a, #dd4f5f);
  color: #fff;
  box-shadow: 0 12px 24px rgba(224, 85, 85, 0.28);
}
.ctrl-restart { background: var(--bg-card-2); color: var(--text); border-color: var(--border); }
/* hero 内的按钮改为白底/半透明白，和渐变主视觉形成对比 */
.hero-card .ctrl-main.is-start {
  background: #fff; color: var(--accent);
  box-shadow: 0 12px 26px rgba(20, 26, 60, 0.22);
}
.hero-card .ctrl-main.is-stop {
  background: #fff; color: #e05555;
  box-shadow: 0 12px 26px rgba(20, 26, 60, 0.22);
}
.hero-card .ctrl-restart {
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
  border-color: rgba(255, 255, 255, 0.30);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}
.ctrl-spin {
  width: 20px; height: 20px;
  border: 2.5px solid currentColor; border-right-color: transparent;
  border-radius: 50%;
  animation: ctrl-spin 0.8s linear infinite;
}
@keyframes ctrl-spin { to { transform: rotate(360deg); } }
.icon-btn { color: var(--text-dim); }

/* hero 插件版本 tag：内容行内 flex 精确居中，右侧内嵌检查更新小钮 */
.plugin-tag { white-space: nowrap; }
.plugin-tag :deep(.n-tag__content) { display: inline-flex; align-items: center; gap: 6px; }
.tag-refresh {
  display: inline-flex; align-items: center; justify-content: center;
  width: 14px; height: 14px; padding: 0;
  border: none; border-radius: 50%;
  background: transparent; cursor: pointer;
  color: currentColor; opacity: 0.6;
}
.tag-refresh:hover { opacity: 1; color: var(--accent); }
.tag-refresh:disabled { cursor: default; opacity: 0.6; color: currentColor; }
.spin { animation: tile-spin 0.9s linear infinite; }
@keyframes tile-spin { to { transform: rotate(360deg); } }
/* 升级中的迷你圆形进度条：盖掉 naive circle 默认 120px */
.tag-refresh .tag-prog.n-progress.n-progress--circle { width: 13px; height: 13px; display: block; }
.tag-refresh.busy:disabled { opacity: 1; }

/* ---- 当前订阅 ---- */
.sub-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.profile-body { display: flex; align-items: stretch; gap: 22px; }
.profile-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.profile-name { font-size: 20px; font-weight: 800; letter-spacing: -0.01em; line-height: 1.35; word-break: break-all; }
.url-box {
  display: flex; align-items: center; gap: 6px;
  min-width: 0; padding: 8px 10px;
  border-radius: 12px;
  background: var(--bg-card-2); border: 1px solid var(--border);
}
.sub-url {
  flex: 1; min-width: 0; text-align: left;
  background: transparent; border: none; cursor: pointer;
  color: var(--accent); font-size: 12px; padding: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sub-url:hover { text-decoration: underline; }
.url-box > .dim {
  flex: 1; min-width: 0; font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.url-actions { display: inline-flex; gap: 2px; flex: none; }
.sub-eye {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0; flex: none;
  border: none; border-radius: 7px; background: transparent; cursor: pointer;
  color: var(--text-dim); opacity: 0.7;
}
.sub-eye:hover { opacity: 1; color: var(--accent); background: var(--hover); }
.dim { color: var(--text-dim); font-weight: 500; }
.meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(108px, 1fr)); gap: 8px; }
.meta-tile {
  display: flex; flex-direction: column; gap: 4px;
  min-width: 0; padding: 9px 11px;
  border-radius: 12px;
  background: var(--bg-card-2); border: 1px solid var(--border);
}
.meta-tile span { color: var(--text-dim); font-size: 11px; }
.meta-tile b {
  font-size: 12.5px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 流量区随左侧两行内容拉伸，底部与元信息小卡对齐 */
.usage-ring-wrap { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; flex: none; }
.usage-ring {
  width: 108px; height: 108px; border-radius: 50%;
  background: conic-gradient(var(--accent) calc(var(--p) * 1%), rgba(91, 107, 240, 0.14) 0);
  display: grid; place-items: center;
}
.usage-ring-inner {
  width: 82px; height: 82px; border-radius: 50%;
  background: var(--bg-card);
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  line-height: 1.1;
  box-shadow: 0 4px 12px rgba(31, 41, 78, 0.06);
}
.usage-ring-inner b { font-size: 24px; font-weight: 800; }
.usage-ring-inner em { font-style: normal; font-size: 11px; font-weight: 600; margin-left: 1px; }
.usage-ring-inner span { font-size: 10.5px; color: var(--text-dim); margin-top: 3px; }
.usage-text { font-size: 11px; color: var(--text-dim); text-align: center; }
.usage-empty {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  flex: 1; gap: 8px;
  padding: 16px 18px; border-radius: 16px;
  background: var(--bg-card-2); border: 1px dashed var(--border);
  color: var(--text-dim); font-size: 12px;
}
.usage-empty svg { color: var(--accent); }
/* 空态收紧：未配置订阅 / 内核停止时不要留一大片空白 */
.home-profile :deep(.n-empty),
.home-nodes :deep(.n-empty) { padding: 18px 0; }

/* ---- 实时流量 ---- */
/* 指标瓦片保持一排：列数随瓦片数量自适应（停止时 IP 瓦片隐藏也不会留空列） */
.traffic-nums {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 14px;
  margin: 4px 0 16px;
  align-items: stretch;
}
.meta-item {
  display: flex; flex-direction: column; gap: 9px;
  min-width: 0; min-height: 100px;
  padding: 14px 16px;
  border-radius: 17px;
  background: var(--bg-card-2);
  border: 1px solid transparent;
  transition: box-shadow 0.3s cubic-bezier(0.33, 1, 0.68, 1),
    transform 0.3s cubic-bezier(0.33, 1, 0.68, 1),
    border-color 0.3s cubic-bezier(0.33, 1, 0.68, 1);
}
.meta-item.tint-a { background: var(--tile-a); }
.meta-item.tint-b { background: var(--tile-b); }
.meta-item.tint-c { background: var(--tile-c); }
.meta-item.tint-d { background: var(--tile-d); }
.meta-item:hover {
  transform: translateY(-2px);
  border-color: rgba(91, 107, 240, 0.30);
  box-shadow: 0 10px 22px rgba(31, 41, 78, 0.08);
}
.meta-item .k { display: flex; align-items: center; gap: 8px; color: var(--text-dim); font-size: 12.5px; font-weight: 500; }
.meta-item .k > svg {
  width: 14px; height: 14px; padding: 6px; box-sizing: content-box;
  border-radius: 11px; background: rgba(255, 255, 255, 0.72);
}
html[data-theme='dark'] .meta-item .k > svg { background: rgba(255, 255, 255, 0.07); }
.meta-item.tint-a .k > svg { color: var(--accent); }
.meta-item.tint-b .k > svg { color: var(--green); }
.meta-item.tint-c .k > svg { color: var(--orange); }
.meta-item .v { font-size: 28px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.05; white-space: nowrap; }
.meta-item .v-unit { font-style: normal; font-size: 15px; font-weight: 700; margin-left: 2px; opacity: 0.8; }
/* 出口 IP 组合瓦片：桌面端与其他指标同处一行，两行 IP + 右上工具钮 */
.traffic-nums .ip-combo { min-height: 88px; gap: 6px; padding-left: 10px; padding-right: 10px; }
/* 中等桌面：6 块瓦片放不下一排时，让出口 IP 独占下一行，避免只剩它孤零零挂在右侧 */
@media (min-width: 961px) and (max-width: 1165px) {
  .traffic-nums .ip-combo { grid-column: 1 / -1; }
}
.ip-combo .k { white-space: nowrap; }
.ip-more {
  display: inline-flex; align-items: center; justify-content: center;
  width: 20px; height: 20px; padding: 0;
  border: none; border-radius: 6px;
  background: transparent; cursor: pointer;
  color: currentColor; opacity: 0.6;
}
.ip-combo .k .ip-more:first-of-type { margin-left: auto; }
.ip-combo .k .ip-more + .ip-more { margin-left: 2px; }
.ip-more:hover { opacity: 1; color: var(--accent); background: var(--hover); }
.ip-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ip-row em {
  font-style: normal; flex: none;
  color: var(--text-dim); font-size: 11px; font-weight: 500;
}
.ip-row-v {
  flex: 1; min-width: 0; text-align: left;
  background: transparent; border: none; cursor: pointer;
  padding: 0; color: var(--text);
  font-size: 11px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ip-row-v:hover { color: var(--accent); }
.ip-row-v:disabled { color: var(--text-dim); cursor: default; }
.trip-reset { flex: none; margin-left: auto; }
/* 图表面板：浅底圆角，让曲线从指标瓦片中独立出来 */
.chart-panel {
  padding: 12px 14px 8px;
  border-radius: 16px;
  background: var(--bg-card-2);
  border: 1px solid var(--border);
}
.chart-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 2px; }
.chart-title { color: var(--text-dim); font-size: 12px; font-weight: 600; }
.chart-legend { display: flex; align-items: center; gap: 12px; color: var(--text-dim); font-size: 11px; }
.chart-legend .lg { display: inline-flex; align-items: center; gap: 5px; }
.chart-legend i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.chart-legend .up i { background: var(--green); }
.chart-legend .down i { background: var(--accent); }
.chart-panel :deep(.spark-wrap) { margin-top: 4px; }

/* ---- 切换节点 ---- */
.group-acc { display: flex; flex-direction: column; gap: 12px; max-height: 62vh; overflow-y: auto; padding-right: 2px; }
.grp-head {
  display: flex; align-items: center; gap: 8px;
  width: 100%; padding-right: 8px;
  border-radius: 15px;
  background: var(--bg-card-2);
  border: 1px solid var(--border);
  transition: border-color 0.2s, background 0.2s;
}
.grp-head:hover { border-color: rgba(91, 107, 240, 0.28); }
.grp-fold {
  display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0;
  padding: 12px 0 12px 14px;
  background: transparent; border: none; cursor: pointer;
  font: inherit; color: inherit; text-align: left;
}
.grp-test { flex: none; }
.g-name { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.g-count {
  flex: none; color: var(--text-dim); font-size: 11px;
  padding: 3px 8px; border-radius: 999px; background: var(--hover);
}
.g-now {
  flex: none; max-width: 38%;
  color: var(--accent); font-size: 11.5px; font-weight: 600;
  padding: 3px 9px; border-radius: 999px; background: var(--accent-soft);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.g-arrow {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; flex: none;
  border-radius: 50%;
  background: var(--hover);
  color: var(--text-dim); font-size: 16px; line-height: 1;
  transition: transform 0.18s, color 0.18s, background 0.18s;
}
.grp-fold:hover .g-arrow { color: var(--accent); background: var(--accent-soft); }
.g-arrow.open { transform: rotate(90deg); }
.grp-body {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
  padding: 10px 0 4px;
}
.node-card {
  position: relative;
  display: flex; flex-direction: column; gap: 7px;
  min-width: 0; text-align: left;
  padding: 12px 13px;
  border-radius: 15px;
  background: var(--bg-card-2);
  border: 1.5px solid var(--border);
  cursor: pointer; font: inherit; color: inherit;
  transition: border-color 0.2s, background 0.2s, transform 0.2s;
}
.node-card:hover { border-color: var(--accent); transform: translateY(-1px); }
.node-card.on { border-color: var(--accent); background: var(--accent-soft); }
.n-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.node-card.on .n-name { padding-right: 20px; }
.n-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.n-type {
  color: var(--text-dim); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.02em;
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.n-delay {
  flex: none; font-size: 11px; font-weight: 600; white-space: nowrap;
  padding: 2px 7px; border-radius: 999px; background: var(--bg-card);
}
.n-check {
  position: absolute; top: 9px; right: 9px;
  width: 18px; height: 18px; border-radius: 50%;
  background: var(--accent); color: #fff;
  display: inline-flex; align-items: center; justify-content: center;
}

/* ---- 信息卡网格：三卡一行，窄屏单列 ---- */
.home-grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; align-items: stretch; }
.home-grid3 > .n-card { height: 100%; }

/* ---- 卡片布局弹窗 ---- */
.layout-body { display: flex; flex-direction: column; gap: 8px; }
.layout-row {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 12px; border-radius: 13px;
  background: var(--bg-card-2); border: 1px solid var(--border);
  cursor: grab;
}
.layout-row.dragging { opacity: 0.55; border-style: dashed; border-color: var(--accent); }
.layout-grip { display: inline-flex; align-items: center; justify-content: center; color: var(--text-dim); opacity: 0.6; flex: none; cursor: grab; }
.layout-row:hover .layout-grip { opacity: 1; color: var(--accent); }
.layout-ops { display: none; gap: 4px; flex: none; }
@media (hover: none), (max-width: 760px) {
  .layout-grip { display: none; }
  .layout-row { cursor: default; }
  .layout-ops { display: inline-flex; }
}
.layout-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0;
  border: none; border-radius: 7px; background: transparent; cursor: pointer;
  color: var(--text-dim);
}
.layout-btn:hover:not(:disabled) { color: var(--accent); background: var(--hover); }
.layout-btn:disabled { opacity: 0.35; cursor: default; }
.layout-label { flex: 1; min-width: 0; font-size: 13.5px; font-weight: 600; }
.layout-fixed { flex: none; color: var(--text-dim); font-size: 11px; opacity: 0.8; }
.layout-sub { display: grid; grid-template-columns: repeat(3, max-content); justify-content: start; gap: 8px 24px; padding: 2px 12px 2px 46px; }
@media (max-width: 460px) { .layout-sub { grid-template-columns: repeat(2, max-content); } }
.layout-sub-item { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-dim); }
.layout-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 4px; }

/* ---- 切换订阅弹窗 ---- */
.switch-body { display: flex; flex-direction: column; gap: 12px; }
.switch-panel { height: 50vh; min-height: 280px; overflow-y: auto; display: flex; flex-direction: column; }
.switch-list { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
.switch-row {
  display: flex; align-items: center; gap: 10px;
  width: 100%; text-align: left;
  padding: 11px 14px; border-radius: 13px;
  background: var(--bg-card-2);
  border: 1.5px solid transparent;
  cursor: pointer; font: inherit; color: inherit;
}
.switch-row:hover { background: var(--hover); }
.switch-row.sel { border-color: var(--accent); background: var(--accent-soft); }
.s-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 13.5px; }
.switch-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; }

/* ---- 出站模式 / DNS / TUN 弹窗 ---- */
.mode-body { display: flex; flex-direction: column; gap: 8px; }
.mode-row {
  display: flex; flex-direction: column; gap: 3px;
  text-align: left;
  padding: 11px 14px; border-radius: 14px;
  background: var(--bg-card-2);
  border: 1.5px solid var(--border);
  cursor: pointer; font: inherit; color: inherit;
  transition: border-color 0.2s, background 0.2s;
}
.mode-row:hover:not(:disabled) { border-color: rgba(91, 107, 240, 0.35); }
.mode-row:disabled { opacity: 0.55; cursor: default; }
.mode-row.sel { border-color: var(--accent); background: var(--accent-soft); }
.mode-row .m-name { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13.5px; }
.mode-row .m-desc { color: var(--text-dim); font-size: 12px; }
.m-busy { color: var(--text-dim); font-size: 11.5px; font-weight: 400; }
.dns-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 11px 14px; border-radius: 14px;
  background: var(--bg-card-2);
  border: 1.5px solid var(--border);
}
.dns-row .dns-text { display: flex; flex-direction: column; gap: 3px; }
.mode-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 2px; }

/* ---- 混合端口使用说明 ---- */
.help-body { display: flex; flex-direction: column; gap: 10px; }
.help-endpoint {
  align-self: center;
  font-size: 20px; font-weight: 700;
  color: var(--accent); background: var(--accent-soft);
  border-radius: 14px; padding: 10px 18px;
}
.help-sub { color: var(--text-dim); font-size: 12.5px; text-align: center; }
.help-sec { display: flex; flex-direction: column; gap: 4px; background: var(--bg-card-2); border: 1px solid var(--border); border-radius: 13px; padding: 11px 13px; }
.h-os { font-weight: 600; font-size: 13px; }
.h-steps { color: var(--text-dim); font-size: 12.5px; line-height: 1.65; }
.help-note { color: var(--text-dim); font-size: 12px; line-height: 1.7; border-top: 1px dashed var(--border); padding-top: 10px; }

/* ---- 配置查看/编辑弹窗 ---- */
.cfg-view {
  margin: 0; padding: 14px;
  overflow: auto; max-height: 70vh;
  background: var(--bg-card-2);
  border: 1px solid var(--border); border-radius: 13px;
  font-size: 12px; line-height: 1.6;
  white-space: pre; tab-size: 2;
}
.cfg-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; }
.cfg-foot .btn-row { display: flex; gap: 8px; flex: none; }
.cfg-edit :deep(.n-input__textarea-el) { font-size: 12px; line-height: 1.6; tab-size: 2; }
.cfg-full .cfg-view { flex: 1; max-height: none; }
.cfg-full .cfg-foot { flex: none; margin-top: auto; padding-top: 10px; }
.cfg-full .cfg-edit { flex: 1; }
.cfg-edit.n-input { background: var(--bg-card); }
html[data-theme='dark'] .cfg-edit.n-input { background: var(--bg); }

/* ---- 平板 / 手机 ---- */
@media (max-width: 960px) {
  .home-grid3 { grid-template-columns: 1fr; }
  /* 窄屏指标改 2 列，出口 IP 独占整行（与旧版手机端一致） */
  .traffic-nums,
  .traffic-nums.has-watchdog { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .traffic-nums .ip-combo { grid-column: 1 / -1; }
}
@media (max-width: 760px) {
  .hero-headline { display: block; }
  .hero-title { font-size: 24px; }
  .hero-title-dot { width: 14px; height: 14px; }
  .hero-topline { gap: 6px; }
  .hero-chip { font-size: 10.5px; padding: 4px 8px; gap: 4px; }
  .hero-card :deep(.plugin-tag) { font-size: 10.5px; padding: 4px 8px; }
  .hero-card :deep(.plugin-tag .n-tag__content) { gap: 4px; }
  .hero-card :deep(.hero-init-btn) {
    --n-icon-margin: 0 4px 0 0 !important;
    padding: 5px 9px !important;
    font-size: 10.5px !important;
  }
  .hero-chip svg { width: 11px; height: 11px; }
  .hero-chip.profile { display: none; }
  .hero-headline .hero-sub { display: none; }
  .state-prefix { display: none; }
  .hero { gap: 16px; }
  /* 手机端两个圆形操作按钮居中 */
  .hero-actions { width: 100%; justify-content: center; }
  .ctrl-btn { width: 48px; height: 48px; }
  .ctrl-btn svg { width: 21px; height: 21px; }
  .profile-body { flex-direction: column; align-items: stretch; gap: 16px; }
  .usage-ring-wrap { flex-direction: row; justify-content: center; }
  .usage-ring-wrap.empty { justify-content: stretch; }
  .usage-ring { width: 92px; height: 92px; }
  .usage-ring-inner { width: 70px; height: 70px; }
  .usage-ring-inner b { font-size: 21px; }
  .meta-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* 订阅卡四个操作钮：等分占满一行，窄屏不换行 */
  .sub-actions { flex: 1 1 100%; flex-wrap: nowrap; }
  .sub-actions :deep(.n-button) { flex: 1 1 0; min-width: 0; padding: 0 4px; font-size: 12px; }
  .sub-actions :deep(.n-button__content) { gap: 4px; }
  .sub-actions :deep(.n-button__icon) { margin-right: 2px; }
  .traffic-nums { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .meta-item { min-height: 86px; padding: 12px 14px; }
  .meta-item .v { font-size: 22px; }
  .meta-item .v-unit { font-size: 13px; }
  .chart-panel { padding: 10px 10px 6px; }
  .group-acc { max-height: none; overflow: visible; padding-right: 0; }
  .g-now { display: none; }
  .grp-body { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .node-card { padding: 11px 12px; }
}
@media (max-width: 420px) {
  .hero-chip { font-size: 11px; padding: 5px 9px; }
  .grp-body { grid-template-columns: 1fr; }
  .meta-grid { grid-template-columns: 1fr; }
}
</style>

<style>
/* 配置弹窗全屏态的 naive 内层调整：n-modal 是 teleport 渲染，传过去的 class 落在卡片根上
   但不带本组件的 scoped 属性，:deep() 前缀匹配不上，只能放全局；用 cfg-modal/cfg-full
   限定作用范围（类名仅此弹窗使用） */
/* 全屏兜底态（Fullscreen API 不可用/被拒，如 iOS Safari）：fixed 铺满插件 iframe 视口。
   卡片所在 .n-modal-body-wrapper 是 fixed inset:0 且无 transform 祖先，fixed 包含块即
   视口；z-index 需盖过同层的 modal 遮罩。选择器必须带 .n-modal 凑足 (0,3,0)——磨砂模式
   的 html.glass-on .n-card { position: relative } 是 (0,2,0) 且注入在后，同为 (0,2,0)
   会把 fixed 盖回 relative（日志页全屏因 scoped data-v 特异性更高而幸免）。
   系统级全屏态由浏览器 UA 样式强制铺满，不经此规则 */
.n-modal.cfg-modal.cfg-full {
  position: fixed; top: 0; left: 0; right: 0; bottom: 0;
  width: 100vw; height: 100vh; max-width: none;
  z-index: 2100;
}
/* 全屏态内容区转纵向 flex：查看 pre / 编辑框占满剩余空间；
   min-height:0 解除 flex 子项默认不收缩限制，否则长内容会把内容区撑出卡片 */
.cfg-modal.cfg-full .n-card-content { display: flex; flex-direction: column; min-height: 0; }
/* textarea 内部是 n-scrollbar 包裹：content 定高后，height:100% 的输入区才能跟着撑满 */
.cfg-modal.cfg-full .cfg-edit .n-scrollbar-content { height: 100%; }
</style>
