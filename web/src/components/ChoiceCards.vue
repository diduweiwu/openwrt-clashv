<script setup>
// 卡片式单选组：用于选项只有 2~3 个的配置项，替代下拉框
defineProps({
  modelValue: { type: [String, Number], default: '' },
  options: { type: Array, default: () => [] }, // [{ value, label, desc? }]
})
const emit = defineEmits(['update:modelValue'])
</script>

<template>
  <div class="choice-cards" role="radiogroup">
    <label
      v-for="opt in options"
      :key="opt.value"
      class="choice-card"
      :class="{ active: modelValue === opt.value }"
    >
      <input
        type="radio"
        class="choice-input"
        :value="opt.value"
        :checked="modelValue === opt.value"
        @change="emit('update:modelValue', opt.value)"
      />
      <span class="choice-radio" aria-hidden="true"></span>
      <span class="choice-body">
        <span class="choice-label">{{ opt.label }}</span>
        <span v-if="opt.desc" class="choice-desc">{{ opt.desc }}</span>
      </span>
    </label>
  </div>
</template>

<style scoped>
.choice-cards {
  display: flex; flex-wrap: wrap; gap: 10px;
  flex: 1; min-width: 0;
}
.choice-card {
  position: relative;
  flex: 1 1 150px;
  min-width: 0;
  display: flex; align-items: flex-start; gap: 10px;
  padding: 12px 14px;
  border-radius: 14px;
  border: 1.5px solid var(--border);
  background: var(--bg-card-2);
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s, transform 0.2s, box-shadow 0.2s;
}
.choice-card:hover {
  border-color: rgba(91, 107, 240, 0.45);
  transform: translateY(-1px);
}
.choice-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: 0 6px 16px rgba(91, 107, 240, 0.12);
}
.choice-input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}
.choice-radio {
  width: 18px; height: 18px; flex: none; margin-top: 1px;
  border-radius: 50%;
  border: 2px solid var(--border);
  background: var(--bg-card);
  display: grid; place-items: center;
  transition: border-color 0.2s;
}
.choice-card.active .choice-radio { border-color: var(--accent); }
.choice-card.active .choice-radio::after {
  content: "";
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--accent);
}
.choice-input:focus-visible + .choice-radio {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.choice-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.choice-label { font-size: 13.5px; font-weight: 600; color: var(--text); }
.choice-desc { font-size: 11.5px; color: var(--text-dim); line-height: 1.45; }
</style>
