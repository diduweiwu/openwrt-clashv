<script setup>
// 代理页：全部代理组 + 节点卡片，点击切换、整组测速
import { computed, onMounted, ref, watch } from 'vue'
import { NButton, NCard, NEmpty, NTag } from 'naive-ui'
import { api } from '../api.js'
import { store, toast, delayColor, ask } from '../store.js'
import { useGroupTest, GROUP_TYPES } from '../useGroupTest.js'
import AppIcon from '../components/AppIcon.vue'

const proxies = ref({})
const loading = ref(true)
const switching = ref('') // 正在切换的 节点@组
// 整组测速（与首页切换节点共用：逐节点限并发 + 进度 + 延迟回填）
const { testing, testProg, testGroup } = useGroupTest(proxies)

const groups = computed(() =>
  Object.values(proxies.value)
    .filter(p => GROUP_TYPES.includes(p.type) && Array.isArray(p.all) && p.all.length && p.name !== 'GLOBAL')
)

function delayOf(nodeName) {
  const p = proxies.value[nodeName]
  const h = p?.history
  if (Array.isArray(h) && h.length) return h[h.length - 1].delay
  return 0
}

async function load() {
  loading.value = true
  try {
    if (!store.status?.running) { proxies.value = {}; return }
    const data = await api.get('/api/proxies')
    proxies.value = data.proxies || {}
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    loading.value = false
  }
}

async function select(groupName, nodeName) {
  const p = proxies.value[groupName]
  if (p && p.type !== 'Selector') {
    toast('该分组为自动选择，无法手动切换', 'info')
    return
  }
  if (p?.now === nodeName) return // 重复点击当前节点不动作
  // 与首页切换节点一致：先确认再切换，防误触
  if (!(await ask('切换节点', `确认把「${groupName}」切换到「${nodeName}」？切换后新连接将通过该节点代理`))) return
  switching.value = groupName + '@' + nodeName
  try {
    await api.put('/api/proxies/' + encodeURIComponent(groupName), { name: nodeName })
    if (proxies.value[groupName]) proxies.value[groupName].now = nodeName
    toast(`已切换到 ${nodeName}`, 'success')
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    switching.value = ''
  }
}

// status 晚于挂载到达时，运行起来后自动加载一次
watch(
  () => store.status?.running,
  (running, prev) => {
    if (running && !prev && proxies.value && Object.keys(proxies.value).length === 0) load()
  },
)

onMounted(load)
</script>

<template>
  <div class="page">
    <n-card>
      <div class="head-row">
        <div class="title-line">
          <h2 class="page-title">代理</h2>
          <span class="sub-note">点击节点切换 · {{ groups.length }} 个代理组</span>
        </div>
        <n-button :loading="loading" @click="load">
          <template #icon><AppIcon name="refresh" :size="15" /></template>
          刷新
        </n-button>
      </div>
    </n-card>

    <n-card v-if="!store.status?.running" class="pad">
      <n-empty description="内核未运行，启动后此处显示代理列表" />
    </n-card>
    <n-card v-else-if="loading" class="pad">
      <n-empty description="加载中…" />
    </n-card>
    <n-card v-else-if="groups.length === 0" class="pad">
      <n-empty description="订阅中没有代理组" />
    </n-card>

    <n-card v-for="g in groups" :key="g.name">
      <div class="g-head">
        <div class="g-title">
          <h3>{{ g.name }}</h3>
          <n-tag size="small" :bordered="false">{{ g.type }}</n-tag>
          <span v-if="g.now" class="page-sub">当前 {{ g.now }}</span>
        </div>
        <n-button size="small" :loading="testing === g.name" :disabled="testing !== ''" @click="testGroup(g)">
          <template #icon><AppIcon name="zap" :size="13" /></template>
          {{ testing === g.name ? `测速中 ${testProg}` : '整组测速' }}
        </n-button>
      </div>
      <div class="nodes">
        <button
          v-for="node in g.all"
          :key="g.name + node"
          class="node-card"
          :class="{ current: node === g.now }"
          @click="select(g.name, node)"
        >
          <span class="n-name">{{ node }}</span>
          <span class="n-foot">
            <span class="n-type">{{ proxies[node]?.type || '' }}</span>
            <span class="mono n-delay" :style="{ color: delayColor(delayOf(node)) }">
              {{ delayOf(node) > 0 ? delayOf(node) + 'ms' : switching === g.name + '@' + node ? '切换中…' : '' }}
            </span>
          </span>
          <span v-if="node === g.now" class="n-check"><AppIcon name="check" :size="11" :stroke-width="2.6" /></span>
        </button>
      </div>
    </n-card>
  </div>
</template>

<style scoped>
.head-row { display: flex; align-items: flex-start; justify-content: space-between; }
/* 说明文案：标题右侧同行小字副标题（与其他列表页统一） */
.title-line { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.sub-note { font-size: 11.5px; color: var(--text-dim); }
.pad :deep(.n-empty) { padding: 34px 0; }
.g-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 13px; flex-wrap: wrap; }
.g-title { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; min-width: 0; }
.g-title h3 { font-size: 15px; max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nodes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(158px, 1fr));
  gap: 10px;
}
.node-card {
  position: relative;
  display: flex; flex-direction: column; gap: 7px;
  text-align: left;
  padding: 12px 13px;
  border-radius: 15px;
  background: var(--bg-card-2);
  border: 1.5px solid var(--border);
  min-width: 0;
  cursor: pointer; font: inherit; color: inherit;
  transition: border-color 0.2s, background 0.2s, transform 0.2s;
}
.node-card:hover { border-color: var(--accent); transform: translateY(-1px); }
.node-card.current {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.node-card.current .n-name { padding-right: 20px; }
.n-name {
  font-size: 13px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.n-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.n-type {
  color: var(--text-dim); font-size: 10.5px; text-transform: uppercase;
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.n-delay {
  font-size: 11px; font-weight: 600; white-space: nowrap; flex: none;
  padding: 2px 7px; border-radius: 999px; background: var(--bg-card);
}
.n-check {
  position: absolute; top: 9px; right: 9px;
  width: 18px; height: 18px; border-radius: 50%;
  background: var(--accent); color: #fff;
  display: inline-flex; align-items: center; justify-content: center;
}
</style>
