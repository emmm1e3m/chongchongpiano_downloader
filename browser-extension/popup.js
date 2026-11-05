import { parseLinks, normalizeSupportedUrl } from './lib/links.js';

const $ = (id) => document.getElementById(id);
const formatKeys = ['staff', 'numbered', 'midi'];
const labels = {
  queued: '等待中', running: '处理中', done: '已完成', partial: '部分完成',
  failed: '失败', cancelled: '已停止',
};
let state = { running: false, stopping: false, jobs: [] };
let starting = false;
let detectedLinks = [];

function notice(message = '', error = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
  $('notice').hidden = !message;
}

function formats() {
  return Object.fromEntries(formatKeys.map((key) => [key, $(key).checked]));
}

function updateCount() {
  const { links, invalid } = parseLinks($('links').value);
  $('link-count').textContent = `${links.length} 首${invalid.length ? ` · ${invalid.length} 个无效链接` : ''}`;
}

async function saveDraft() {
  try {
    await chrome.storage.local.set({ popupDraft: { version: 2, text: $('links').value, formats: formats() } });
  } catch (error) {
    notice(`无法保存输入：${error.message}`, true);
  }
}

function selectedDetectedLinks() {
  return [...$('detected-list').querySelectorAll('input:checked')].map((input) => input.value);
}

function updateDetectedCount() {
  $('detected-count').textContent = `已选 ${selectedDetectedLinks().length} / ${detectedLinks.length}`;
}

async function detectTabs() {
  const tabs = await chrome.tabs.query({});
  const unique = new Map();
  for (const tab of tabs) {
    const url = normalizeSupportedUrl(tab.url || '');
    if (url && !unique.has(url)) unique.set(url, { url, title: tab.title || '' });
  }
  detectedLinks = [...unique.values()];
  $('detected').hidden = !detectedLinks.length;
  const fragment = document.createDocumentFragment();
  for (const { url, title } of detectedLinks) {
    const label = document.createElement('label');
    label.className = 'detected-option';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = url;
    const copy = document.createElement('span');
    copy.className = 'detected-copy';
    const heading = document.createElement('span');
    heading.className = 'detected-title';
    heading.textContent = title || new URL(url).pathname.split('/').pop();
    heading.title = heading.textContent;
    const address = document.createElement('span');
    address.className = 'detected-url';
    address.textContent = url;
    copy.append(heading, address);
    label.append(checkbox, copy);
    fragment.append(label);
  }
  $('detected-list').replaceChildren(fragment);
  updateDetectedCount();
}

function updateButtons() {
  $('start').disabled = state.running || starting;
  $('start').textContent = starting ? '正在创建任务…' : state.running ? '正在下载…' : '开始下载';
  $('stop').hidden = !state.running;
  $('stop').disabled = state.stopping;
  $('stop').textContent = state.stopping ? '正在停止…' : '停止任务';
}

function render(nextState) {
  state = nextState || { running: false, stopping: false, jobs: [] };
  updateButtons();
  const jobs = state.jobs || [];
  $('tasks').hidden = !jobs.length;
  const settled = jobs.filter((job) => !['queued', 'running'].includes(job.status)).length;
  $('task-summary').textContent = `${settled} / ${jobs.length}${state.stopping ? ' · 正在停止' : ''}`;
  $('progress').max = Math.max(1, jobs.length);
  $('progress').value = settled;
  const fragment = document.createDocumentFragment();

  for (const [index, job] of jobs.entries()) {
    const item = document.createElement('li');
    item.className = 'job';
    const heading = document.createElement('div');
    heading.className = 'job-heading';
    const title = document.createElement('a');
    title.className = 'job-title';
    title.textContent = job.title || `曲谱 ${index + 1} · ${new URL(job.url).pathname.split('/').pop()}`;
    title.href = job.url;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
    title.title = job.url;
    const status = document.createElement('span');
    status.className = `job-state ${job.status}`;
    status.textContent = labels[job.status] || job.status;
    heading.append(title, status);
    item.append(heading);
    if (job.message) {
      const message = document.createElement('p');
      message.className = 'job-message';
      message.textContent = job.message;
      item.append(message);
    }
    if (job.outputs?.length) {
      const details = document.createElement('details');
      details.open = job.outputs.some((output) => output.status === 'failed');
      const summary = document.createElement('summary');
      summary.textContent = '文件结果';
      const outputs = document.createElement('ul');
      for (const output of job.outputs) {
        const entry = document.createElement('li');
        entry.classList.toggle('output-failed', output.status === 'failed');
        entry.textContent = `${output.label}：${output.status === 'done' ? '已保存' : output.error || '失败'}`;
        outputs.append(entry);
      }
      details.append(summary, outputs);
      item.append(details);
    }
    fragment.append(item);
  }
  $('job-list').replaceChildren(fragment);
}

$('links').addEventListener('input', () => {
  updateCount();
  notice();
  void saveDraft();
});
for (const key of formatKeys) $(key).addEventListener('change', () => void saveDraft());
$('detected-list').addEventListener('change', updateDetectedCount);

$('start').addEventListener('click', async () => {
  const { links: manualLinks, invalid } = parseLinks($('links').value);
  const links = [...new Set([...selectedDetectedLinks(), ...manualLinks])];
  if (invalid.length) {
    notice(`请检查 ${invalid.length} 个无效链接。支持 gangqinpu.com 的电脑版曲谱页和曲谱播放器，每行一个链接。`, true);
    $('links').focus();
    return;
  }
  if (!links.length) {
    notice(detectedLinks.length ? '请勾选要下载的曲谱，或手动输入链接。' : '请先输入曲谱链接。', true);
    return;
  }
  const selected = formats();
  if (!Object.values(selected).some(Boolean)) {
    notice('请至少选择一种保存格式。', true);
    $('staff').focus();
    return;
  }
  starting = true;
  updateButtons();
  notice();
  try {
    await saveDraft();
    const response = await chrome.runtime.sendMessage({ type: 'START', links, formats: selected });
    if (!response?.ok) throw new Error(response?.error || '任务创建失败，请重新打开插件后重试。');
    const current = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (current?.ok) render(current.state);
  } catch (error) {
    notice(error.message, true);
  } finally {
    starting = false;
    updateButtons();
  }
});

$('stop').addEventListener('click', async () => {
  $('stop').disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'STOP' });
    if (!response?.ok) throw new Error(response?.error || '停止失败，请重试。');
  } catch (error) {
    notice(error.message, true);
    updateButtons();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.taskState) render(changes.taskState.newValue);
});

async function initialize() {
  try {
    const saved = await chrome.storage.local.get(['popupDraft', 'taskState']);
    if (saved.popupDraft) {
      $('links').value = saved.popupDraft.text || '';
      for (const key of formatKeys) $(key).checked = saved.popupDraft.formats?.[key] ?? true;
    }
    await detectTabs();
    // 旧版“获取已打开的曲谱”曾将标签页链接写进输入框；迁移时交给勾选列表管理。
    if (saved.popupDraft && saved.popupDraft.version !== 2 && detectedLinks.length) {
      const opened = new Set(detectedLinks.map((item) => item.url));
      const entries = $('links').value.split(/\s+/u).filter(Boolean);
      $('links').value = entries.filter((entry) => !opened.has(normalizeSupportedUrl(entry))).join('\n');
      if ($('links').value !== saved.popupDraft.text) await saveDraft();
    }
    if (detectedLinks.length && !$('links').value.trim()) $('manual').open = false;
    updateCount();
    if (saved.taskState) render(saved.taskState);
    const response = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (!response?.ok) throw new Error(response?.error || '无法读取下载任务。');
    render(response.state);
  } catch (error) {
    notice(error.message, true);
    updateButtons();
  }
}

void initialize();
