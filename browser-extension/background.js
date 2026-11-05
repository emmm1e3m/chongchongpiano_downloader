import {normalizeSupportedUrl, assetUrl, sanitizeFilename} from './lib/links.js';
import {decodeCcmz} from './lib/ccmz.js';

let state = {running: false, stopping: false, jobs: []};
let controller;
const ready = (async () => {
  const saved = await chrome.storage.local.get('taskState');
  if (saved.taskState) state = saved.taskState;
  // 浏览器退出或扩展重载后，明确标记中断，不自动重复下载。
  if (state.running) {
    state.running = false;
    state.stopping = false;
    for (const job of state.jobs) {
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'cancelled';
        job.message = '任务已中断，可重新开始下载。';
      }
    }
    await save();
  }
})();

async function save() {
  await chrome.storage.local.set({taskState: structuredClone(state)});
}

function checkStop() {
  controller.signal.throwIfAborted();
}

async function pause(ms) {
  checkStop();
  await new Promise(resolve => setTimeout(resolve, ms));
  checkStop();
}

function command(tabId, method, params = {}) {
  checkStop();
  return chrome.debugger.sendCommand({tabId}, method, params);
}

async function evaluate(tabId, expression) {
  const reply = await command(tabId, 'Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true
  });
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text || '页面脚本执行失败。');
  return reply.result.value;
}

async function poll(tabId, expression, error, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const result = await evaluate(tabId, expression);
      if (result) return result;
    } catch (err) {
      checkStop();
      // 页面切换时旧的执行上下文会暂时失效。
      if (!/context|navigat/i.test(err.message)) throw err;
    }
    await pause(500);
  }
  throw new Error(error);
}

async function navigate(tabId, url) {
  const reply = await command(tabId, 'Page.navigate', {
    url, referrer: 'https://www.gangqinpu.com/'
  });
  if (reply.errorText) throw new Error(`页面打开失败：${reply.errorText}`);
  await poll(tabId,
    `location.href === ${JSON.stringify(url)} && document.readyState !== 'loading'`,
    '页面加载超时，请检查网络或登录状态。');
}

async function readyScore(tabId) {
  await command(tabId, 'Emulation.setDeviceMetricsOverride', {
    width: 794, height: 1123, deviceScaleFactor: 1, mobile: false
  });
  const title = await poll(tabId, `(() => {
    const title = document.querySelector('svg text[text-anchor="middle"]');
    return title?.textContent?.trim() || null;
  })()`, '未能加载曲谱：播放器没有生成乐谱内容。');
  await evaluate(tabId, `(async () => {
    const style = document.createElement('style');
    style.textContent = '.print{display:none!important} @page{size:A4;margin:0}';
    document.head.append(style);
    await document.fonts.ready;
  })()`);
  // 等待整个 SVG 排版稳定，避免标题先出现而后续谱页尚未渲染。
  let previous = '';
  let stable = 0;
  for (let attempt = 0; attempt < 80; attempt++) {
    const layout = await evaluate(tabId, `JSON.stringify([
      document.querySelectorAll('svg').length,
      [...document.querySelectorAll('svg')].map(s => [s.childElementCount, s.getBoundingClientRect().height, s.textContent.length]),
      document.documentElement.scrollHeight,
      [...document.images].every(i => i.complete)
    ])`);
    stable = layout === previous ? stable + 1 : 0;
    if (stable >= 4 && JSON.parse(layout)[3]) return title;
    previous = layout;
    await pause(500);
  }
  throw new Error('曲谱排版未完成，请稍后重试。');
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}

async function download(data, mime, filename) {
  checkStop();
  const id = await chrome.downloads.download({
    url: `data:${mime};base64,${data}`, filename,
    conflictAction: 'uniquify', saveAs: false
  });
  try {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      checkStop();
      const [item] = await chrome.downloads.search({id});
      if (!item) throw new Error('下载记录已被移除。');
      if (item.state === 'complete') return;
      if (item.state === 'interrupted') throw new Error(`下载中断：${item.error || '请查看浏览器下载列表'}`);
      await pause(300);
    }
    throw new Error('文件保存超时，请查看浏览器下载列表。');
  } catch (error) {
    await chrome.downloads.cancel(id).catch(() => {});
    throw error;
  }
}

async function processJob(job, formats) {
  const tab = await chrome.tabs.create({url: 'about:blank', active: false});
  let attached = false;
  try {
    await chrome.debugger.attach({tabId: tab.id}, '1.3');
    attached = true;
    await command(tab.id, 'Page.enable');
    let player = job.url;
    if (new URL(player).pathname !== '/sheetplayer/web.html') {
      await navigate(tab.id, job.url);
      player = await poll(tab.id, `document.querySelector('iframe#ai-score')?.src || null`,
        '此页面没有受支持的曲谱播放器。', 20000);
      job.title = await evaluate(tab.id, `document.querySelector('h1')?.textContent?.trim() || document.title`);
    }
    player = normalizeSupportedUrl(player);
    if (!player || new URL(player).pathname !== '/sheetplayer/web.html') {
      throw new Error('未找到有效的 CCMZ 播放器地址。');
    }
    const playerUrl = new URL(player);
    const ccmz = assetUrl(playerUrl.searchParams.get('url'));
    let base = sanitizeFilename(job.title || new URL(ccmz).pathname.split('/').pop().replace(/\.ccmz$/i, ''));
    for (const [key, label, mode] of [['staff', '五线谱 PDF', '0'], ['numbered', '简谱 PDF', '1'], ['midi', 'MIDI']]) {
      if (!formats[key]) continue;
      checkStop();
      job.message = `正在导出${label}…`;
      await save();
      try {
        if (key === 'midi') {
          const response = await fetch(ccmz, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])});
          if (!response.ok) throw new Error(`CCMZ 下载失败（HTTP ${response.status}）。`);
          const midi = await decodeCcmz(new Uint8Array(await response.arrayBuffer()));
          await download(toBase64(midi), 'audio/midi', `虫虫曲谱/${base}/${base}.mid`);
        } else {
          playerUrl.searchParams.set('jianpuMode', mode);
          await navigate(tab.id, playerUrl.href);
          job.title = await readyScore(tab.id);
          base = sanitizeFilename(job.title);
          const pdf = await command(tab.id, 'Page.printToPDF', {
            paperWidth: 8.27, paperHeight: 11.69,
            marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
            printBackground: true, landscape: false, displayHeaderFooter: false,
            preferCSSPageSize: true
          });
          await download(pdf.data, 'application/pdf', `虫虫曲谱/${base}/${base}-${mode === '0' ? '五线谱' : '简谱'}.pdf`);
        }
        job.outputs.push({label, status: 'done'});
      } catch (error) {
        checkStop();
        job.outputs.push({label, status: 'failed', error: error.message});
      }
      await save();
    }
    const completed = job.outputs.filter(output => output.status === 'done').length;
    job.status = completed === job.outputs.length ? 'done' : completed ? 'partial' : 'failed';
    job.message = job.status === 'done' ? '已保存到下载文件夹。' : job.outputs
      .filter(output => output.status === 'failed').map(output => `${output.label}：${output.error}`).join('；');
  } finally {
    if (attached) await chrome.debugger.detach({tabId: tab.id}).catch(() => {});
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function run(formats) {
  try {
    for (const job of state.jobs) {
      checkStop();
      job.status = 'running';
      job.message = '正在读取曲谱…';
      await save();
      try {
        await processJob(job, formats);
      } catch (error) {
        job.status = controller.signal.aborted ? 'cancelled' : 'failed';
        job.message = controller.signal.aborted ? '已停止；已下载的文件保留。' : error.message;
      }
      await save();
    }
  } catch (error) {
    if (!controller.signal.aborted) console.error(error);
  } finally {
    for (const job of state.jobs) {
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'cancelled';
        job.message = '已停止。';
      }
    }
    state.running = false;
    state.stopping = false;
    await save();
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  (async () => {
    await ready;
    if (message.type === 'GET_STATE') return {ok: true, state};
    if (message.type === 'STOP') {
      if (state.running) {
        state.stopping = true;
        controller.abort(new DOMException('已停止', 'AbortError'));
        await save();
      }
      return {ok: true};
    }
    if (message.type !== 'START') throw new Error('未知操作。');
    if (state.running) throw new Error('已有任务正在运行。');
    const links = message.links?.map(normalizeSupportedUrl);
    if (!links?.length || links.some(link => !link)) throw new Error('请输入受支持的曲谱链接。');
    const formats = Object.fromEntries(['staff', 'numbered', 'midi'].map(key => [key, message.formats?.[key] === true]));
    if (!Object.values(formats).some(Boolean)) throw new Error('请至少选择一种格式。');
    controller = new AbortController();
    state = {running: true, stopping: false, jobs: [...new Set(links)].map(url => ({
      url, title: '', status: 'queued', message: '等待下载', outputs: []
    }))};
    await save();
    void run(formats);
    return {ok: true};
  })().then(reply, error => reply({ok: false, error: error.message}));
  return true;
});
