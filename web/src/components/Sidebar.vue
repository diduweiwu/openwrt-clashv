<script setup>
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NDropdown, NTooltip } from 'naive-ui'
import { themeMode, resolvedTheme, applyTheme } from '../theme.js'
import { menuMode } from '../menuMode.js'
import { store } from '../store.js'
import AppIcon from './AppIcon.vue'

const route = useRoute()
const router = useRouter()

// ---- 侧栏折叠：收起后只留图标导航与 logo 小图，状态记忆在 localStorage ----
const COLLAPSE_KEY = 'clashv_sidebar_collapsed'
const collapsed = ref(localStorage.getItem(COLLAPSE_KEY) === '1')

function toggleCollapsed() {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0')
}

// ---- 内存细分：默认显示「内核 + 插件」合并值，悬浮看各项与系统总内存 ----
const mem = computed(() => store.status?.memory || null)
const memMerged = computed(() => {
  if (mem.value) return mem.value.core_mb + mem.value.plugin_mb
  // 旧后端兼容：traffic 里的内核 RSS
  return store.status?.running && store.traffic.memory_mb ? store.traffic.memory_mb : 0
})
const memMainText = computed(() => (memMerged.value ? memMerged.value.toFixed(1) + ' MB' : '—'))
const memUsedPercent = computed(() => {
  if (!mem.value || !mem.value.total_mb) return null
  return ((memMerged.value / mem.value.total_mb) * 100).toFixed(1)
})

// extra=true 的页面在移动端收进「更多」面板，底部只保留 4 个高频入口 + 更多
const navs = [
  { to: '/', label: '首页', icon: 'home' },
  { to: '/proxies', label: '代理', icon: 'proxy' },
  { to: '/rules', label: '规则', icon: 'rules' },
  { to: '/connections', label: '连接', icon: 'conns', extra: true },
  { to: '/profiles', label: '订阅', icon: 'profiles' },
  { to: '/logs', label: '日志', icon: 'logs', extra: true },
  { to: '/settings', label: '设置', icon: 'settings', extra: true },
]

const isExtraActive = computed(() => navs.some(n => n.extra && route.path === n.to))

// ---- 主题下拉 ----
const themeOptions = [
  { label: '☾ 深色', key: 'dark' },
  { label: '☀ 浅色', key: 'light' },
  { label: '◐ 跟随系统', key: 'system' },
]

// 触发按钮上显示当前实际配色：跟随系统时展示解析结果（窄侧栏用短文案）
const themeLabel = computed(() => {
  if (collapsed.value) return '◐'
  if (themeMode.value === 'system') {
    return `◐ 系统 · ${resolvedTheme.value === 'dark' ? '深色' : '浅色'}`
  }
  return themeOptions.find(o => o.key === themeMode.value).label
})

function pickTheme(v) {
  themeMode.value = v
  applyTheme()
}

// ---- 移动端「更多」下拉：低频页面 + 主题切换（桌面端这些入口在侧栏本体/底部） ----
const moreOptions = computed(() => {
  const pages = navs
    .filter(n => n.extra)
    .map(n => ({
      label: (route.path === n.to ? '✓ ' : '') + n.label,
      key: 'nav:' + n.to,
    }))
  return [
    { type: 'group', label: '更多页面', key: 'g-pages', children: pages },
    {
      type: 'group',
      label: '主题',
      key: 'g-theme',
      children: themeOptions.map(o => ({
        ...o,
        label: (themeMode.value === o.key ? '✓ ' : '') + o.label,
      })),
    },
  ]
})

function onMoreSelect(key) {
  if (key.startsWith('nav:')) {
    router.push(key.slice(4))
    return
  }
  if (key === 'dark' || key === 'light' || key === 'system') pickTheme(key)
}
</script>

<template>
  <!-- 顶部横向模式（桌面端）：不应用折叠态（横条无折叠语义，避免侧栏模式残留的 localStorage 折叠状态串扰） -->
  <aside class="sidebar" :class="{ collapsed: collapsed && menuMode !== 'top', 'top-bar': menuMode === 'top' }">
    <div class="logo">
      <!-- logo 徽标：运行状态标识——运行中绿底白猫呼吸、启动中橙底快闪、停止时主题色淡底；
           移动端底部导航隐藏 logo，改由首页图标右上角的状态点承担 -->
      <div
        class="logo-badge"
        :class="{ on: store.status?.running, wait: !store.status?.running && store.status?.starting }"
        :title="store.status?.running ? '运行中' : store.status?.starting ? '启动中…' : '已停止'"
      >
        <svg viewBox="0 0 48 48" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path stroke-linejoin="round" d="M27.19,42.5a89.0444,89.0444,0,0,1-14.6813-1.5725S13.94,12.3721,17.9209,5.5357c-.13-.297,2.9919,1.2125,4.4218,6.2665a25.5569,25.5569,0,0,1,4.8471-.47"/>
          <ellipse cx="21.2404" cy="20.3089" rx="1.6708" ry="2.1301"/>
          <path stroke-linejoin="round" d="M27.19,42.5a89.0444,89.0444,0,0,0,14.6813-1.5725S40.44,12.3721,36.4583,5.5357c.03-.2006-3.59,1.7549-4.4218,6.2665a25.5582,25.5582,0,0,0-4.8471-.47"/>
          <ellipse cx="33.1398" cy="20.3089" rx="1.6708" ry="2.1301"/>
          <path stroke-miterlimit="5.7143" d="M12.5083,40.927C10.5777,40.6,7.56,40.6178,6.4685,37.44c-1.0674-3.107.4377-6.6708,3.7411-7.0453"/>
          <path stroke-miterlimit="5.7143" d="M25.4634,26.3872a1.4666,1.4666,0,0,0,1.4726-1.4725"/>
          <path stroke-miterlimit="5.7143" d="M28.4091,26.3872a1.4666,1.4666,0,0,1-1.4726-1.4725"/>
        </svg>
      </div>
      <span class="logo-text">ClashV</span>
    </div>

    <nav>
      <router-link
        v-for="n in navs" :key="n.to" :to="n.to"
        class="nav-item" :class="{ 'nav-extra': n.extra }"
        active-class="active" :title="collapsed ? n.label : null"
      >
        <span class="nav-ico">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <template v-if="n.icon === 'home'">
              <path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" />
            </template>
            <template v-else-if="n.icon === 'proxy'">
              <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
              <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
            </template>
            <template v-else-if="n.icon === 'rules'">
              <path d="M12 3.5 18.5 6v5.2c0 4.3-2.8 7.2-6.5 8.8-3.7-1.6-6.5-4.5-6.5-8.8V6L12 3.5Z" />
              <path d="m9.2 11.8 2 2 3.6-4" />
            </template>
            <template v-else-if="n.icon === 'conns'">
              <path d="M3 12h4l2.5-6.5 4.5 13L16.5 12H21" />
            </template>
            <template v-else-if="n.icon === 'profiles'">
              <path d="M14 3.5H7a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7.5Z" />
              <path d="M14 3.5v4h4" /><path d="M9 12.5h6" /><path d="M9 16h6" />
            </template>
            <template v-else-if="n.icon === 'logs'">
              <!-- 日志：多行长短不一的横线（文本行样式），与订阅的文件图标区分开 -->
              <path d="M4 5.5h16" /><path d="M4 10h16" /><path d="M4 14.5h11" /><path d="M4 19h6" />
            </template>
            <template v-else-if="n.icon === 'settings'">
              <!-- 齿轮：lucide settings 外形（齿轮轮廓 + 中孔），避免误认成太阳 -->
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </template>
          </svg>
          <!-- 首页图标右上角的状态点（移动端底部导航替代 logo 徽标的状态指示） -->
          <span
            v-if="n.icon === 'home'"
            class="nav-status"
            :class="{ on: store.status?.running, wait: !store.status?.running && store.status?.starting }"
          ></span>
        </span>
        <span class="nav-label">{{ n.label }}</span>
      </router-link>

      <!-- 移动端「更多」：低频页面 + 主题切换（桌面端隐藏，页面在侧栏本体、主题在侧栏底部） -->
      <n-dropdown trigger="click" placement="top-end" :options="moreOptions" @select="onMoreSelect">
        <button class="nav-item more-btn" :class="{ active: isExtraActive }" title="更多">
          <span class="nav-ico">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" stroke="none">
              <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
            </svg>
          </span>
          <span class="nav-label">更多</span>
        </button>
      </n-dropdown>
    </nav>

    <div class="bottom">
      <!-- 连接/CPU/内存迷你卡：数据来自全局每秒流量与 5s 状态轮询 -->
      <div class="side-stats">
        <div class="ss">
          <span class="ss-k"><AppIcon name="cpu" :size="11" />CPU</span>
          <span class="ss-v mono">{{ store.status?.running && store.status?.cpu != null ? Math.round(store.status.cpu) + '%' : '—' }}</span>
        </div>
        <n-tooltip trigger="hover" placement="top-start" :style="{ maxWidth: '280px' }">
          <template #trigger>
            <div class="ss">
              <span class="ss-k"><AppIcon name="database" :size="11" />内存</span>
              <span class="ss-v mono">{{ memMainText }}</span>
            </div>
          </template>
          <div class="mem-tip mono">
            <div>内核 <b>{{ mem?.core_mb ? mem.core_mb.toFixed(1) + ' MB' : '—' }}</b></div>
            <div>插件 <b>{{ mem?.plugin_mb ? mem.plugin_mb.toFixed(1) + ' MB' : '—' }}</b></div>
            <div v-if="mem?.total_mb">总内存 <b>{{ mem.total_mb.toFixed(0) }} MB</b><template v-if="memUsedPercent">（占用 {{ memUsedPercent }}%）</template></div>
            <div v-else class="dim">当前环境不提供总内存信息</div>
          </div>
        </n-tooltip>
        <div class="ss">
          <span class="ss-k"><AppIcon name="link" :size="11" />连接</span>
          <span class="ss-v mono">{{ store.status?.running ? store.traffic.connections : '—' }}</span>
        </div>
      </div>
      <n-dropdown trigger="click" placement="top-start" :options="themeOptions" @select="pickTheme">
        <n-button quaternary size="small" class="theme-btn">{{ themeLabel }}</n-button>
      </n-dropdown>
      <!-- 折叠开关：收起后仅剩箭头图标（文字条件渲染，避免残留图标边距导致不居中），logo 区只留小图 -->
      <n-button quaternary size="small" class="collapse-btn" :title="collapsed ? '展开菜单' : '收起菜单'" @click="toggleCollapsed">
        <template #icon>
          <AppIcon :name="collapsed ? 'chevron-right' : 'chevron-left'" :size="14" />
        </template>
        <span v-if="!collapsed" class="ct-text">收起菜单</span>
      </n-button>
    </div>
  </aside>
</template>

<style scoped>
/* 桌面侧栏：与右侧卡片同语言的圆角面板 */
.sidebar {
  width: 176px;
  flex: none;
  background: var(--bg-card);
  background-image: linear-gradient(180deg, rgba(91, 107, 240, 0.06), transparent 38%);
  border: 1px solid var(--border);
  border-radius: 22px;
  margin: 10px 0 10px 10px;
  display: flex;
  flex-direction: column;
  padding: 18px 14px;
  gap: 22px;
  transition: width 0.18s ease;
  box-shadow: var(--shadow);
}
html[data-theme='dark'] .sidebar {
  background-image: linear-gradient(180deg, rgba(116, 130, 255, 0.08), transparent 38%);
}
.logo {
  display: flex; align-items: center; gap: 10px;
  font-size: 18px; font-weight: 800; color: var(--text);
  padding: 0 6px;
  letter-spacing: -0.02em;
}
/* logo 徽标：停止时主题色淡底、运行绿底呼吸、启动橙底快闪 */
.logo-badge {
  width: 38px; height: 38px; flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 13px;
  color: #fff;
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  box-shadow: 0 8px 18px rgba(91, 107, 240, 0.28);
  transition: background 0.25s, color 0.25s, box-shadow 0.25s;
}
.logo-badge.on {
  --glow: rgba(63, 185, 111, 0.35);
  background: linear-gradient(135deg, #45c97d, #2fa960);
  color: #fff;
  animation: logo-pulse 1.8s ease-in-out infinite;
}
.logo-badge.wait {
  --glow: rgba(232, 161, 60, 0.35);
  background: linear-gradient(135deg, #f0b35e, #dc9230);
  color: #fff;
  animation: logo-pulse 1s ease-in-out infinite;
}
@keyframes logo-pulse { 50% { box-shadow: 0 0 0 5px var(--glow); opacity: 0.85; } }
.logo-badge svg { transform: translate(0, -1px); }

nav { display: flex; flex-direction: column; gap: 5px; flex: 1; min-height: 0; }
.nav-item {
  position: relative;
  display: flex; align-items: center; gap: 12px;
  padding: 11px 14px;
  border-radius: 14px;
  color: var(--text-dim);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: background 0.18s, color 0.18s, box-shadow 0.18s;
}
.nav-ico { position: relative; display: inline-flex; flex: none; }
.nav-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-item:hover { background: var(--hover); color: var(--text); }
.nav-item.active {
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: #fff;
  box-shadow: 0 8px 18px rgba(91, 107, 240, 0.28);
}
/* 首页图标右上角状态点：运行绿、启动橙闪、停止灰 */
.nav-status {
  position: absolute; top: -2px; right: -3px;
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--text-dim);
  border: 1.5px solid var(--bg-card);
  box-sizing: content-box;
}
.nav-status.on { background: var(--green); }
.nav-status.wait { background: var(--orange); animation: nav-blink 1s ease-in-out infinite; }
.nav-item.active .nav-status { border-color: var(--accent); }
@keyframes nav-blink { 50% { opacity: 0.35; } }
/* 「更多」下拉触发钮：仅移动端显示，样式与导航项一致 */
.more-btn {
  display: none;
  background: none;
  border: none;
  font: inherit;
  cursor: pointer;
  flex: none;
  text-align: left;
}
.bottom { display: flex; flex-direction: column; gap: 8px; }
/* CPU / 内存 / 连接：保持原版每项独占一行的排布，不挤成三列 */
.side-stats {
  display: flex; flex-direction: column; gap: 6px;
  padding-top: 14px;
  border-top: 1px dashed var(--border);
}
.ss {
  display: flex; align-items: center; justify-content: space-between;
  background: var(--bg-card-2);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 7px 10px;
  min-width: 0;
}
.ss-k { display: flex; align-items: center; gap: 5px; color: var(--text-dim); font-size: 11px; white-space: nowrap; }
.ss-v { color: var(--text); font-size: 11.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 内存悬浮细分 */
.mem-tip { font-size: 12px; line-height: 2; }
.mem-tip b { font-weight: 600; margin-left: 6px; }
.mem-tip .dim { opacity: 0.65; font-weight: 400; }
.theme-btn {
  width: 100%;
  justify-content: flex-start;
  padding-left: 12px;
  color: var(--text-dim);
  font-size: 12px;
  white-space: nowrap;
  border-radius: 12px;
}
.collapse-btn {
  width: 100%;
  justify-content: flex-start;
  padding-left: 12px;
  color: var(--text-dim);
  font-size: 12px;
  white-space: nowrap;
  border-radius: 12px;
}
.collapse-btn:hover { color: var(--text); }

/* ---- 收起态（仅桌面端）：只留图标导航 + logo 小图，底部缩成图标钮 ---- */
@media (min-width: 761px) {
  .sidebar.collapsed {
    width: 68px;
    padding-left: 12px;
    padding-right: 12px;
  }
  .sidebar.collapsed .logo { justify-content: center; padding: 0; }
  .sidebar.collapsed .logo-text { display: none; }
  .sidebar.collapsed .nav-item { justify-content: center; gap: 0; padding: 11px 0; }
  .sidebar.collapsed .nav-label { display: none; }
  .sidebar.collapsed .side-stats { display: none; }
  .sidebar.collapsed .theme-btn,
  .sidebar.collapsed .collapse-btn { justify-content: center; padding: 0; }
}

/* ---- 顶部横向菜单（仅桌面端，>760px）：设置「菜单模式=顶部横向」时生效 ---- */
@media (min-width: 761px) {
  .sidebar.top-bar {
    width: auto;
    flex-direction: row;
    align-items: center;
    gap: 14px;
    padding: 8px 12px 8px 14px;
    margin: 10px 12px 0;
  }
  .sidebar.top-bar .logo { padding: 0 2px; }
  .sidebar.top-bar nav {
    flex-direction: row;
    flex: 1;
    justify-content: flex-start;
    gap: 4px;
    min-width: 0;
  }
  .sidebar.top-bar .nav-item { padding: 10px 16px; }
  .sidebar.top-bar .more-btn { display: none; }
  .sidebar.top-bar .side-stats,
  .sidebar.top-bar .collapse-btn { display: none; }
  .sidebar.top-bar .bottom {
    flex-direction: row;
    align-items: center;
    flex: none;
  }
  .sidebar.top-bar .theme-btn { width: auto; justify-content: center; }
}
/* 中等宽度桌面：顶部横条收紧间距，避免 7 个菜单 + 主题钮溢出 */
@media (min-width: 761px) and (max-width: 1080px) {
  .sidebar.top-bar { gap: 8px; padding: 8px 10px; }
  .sidebar.top-bar .logo { font-size: 16px; gap: 6px; }
  .sidebar.top-bar .nav-item { padding: 9px 10px; font-size: 13px; gap: 8px; }
  .sidebar.top-bar .theme-btn { font-size: 11px; padding-left: 8px; padding-right: 8px; }
}

/* ---- 手机：底部悬浮导航（4 个高频页面 + 更多），拇指可达、热区 ≥ 48px ---- */
@media (max-width: 760px) {
  .sidebar {
    position: fixed;
    left: 10px;
    right: 10px;
    bottom: calc(10px + env(safe-area-inset-bottom, 0px));
    width: auto;
    margin: 0;
    padding: 8px 10px;
    flex-direction: row;
    align-items: center;
    border-radius: 22px;
    z-index: 60;
    box-shadow: 0 14px 36px rgba(20, 26, 50, 0.20);
    background: var(--bg-card);
    -webkit-backdrop-filter: blur(16px) saturate(1.2);
    backdrop-filter: blur(16px) saturate(1.2);
  }
  .logo, .bottom { display: none; }
  nav {
    flex-direction: row;
    flex: 1;
    gap: 4px;
    min-height: 0;
  }
  .nav-item {
    flex: 1 1 0;
    min-width: 0;
    height: 54px;
    padding: 0;
    flex-direction: column;
    justify-content: center;
    gap: 4px;
    border-radius: 16px;
    font-size: 10.5px;
  }
  .nav-item.active {
    background: var(--accent-soft);
    color: var(--accent);
    box-shadow: none;
  }
  .nav-item.active .nav-status { border-color: var(--accent-soft); }
  .nav-extra { display: none; }
  .more-btn { display: flex; }
}
@media (max-width: 360px) {
  .nav-label { font-size: 10px; }
  .nav-item { height: 50px; gap: 3px; }
}
</style>
