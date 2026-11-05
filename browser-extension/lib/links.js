const SITE_HOSTS = new Set(['gangqinpu.com', 'www.gangqinpu.com']);

export function assetUrl(value) {
  const url = new URL(value);
  const host = url.hostname;
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
      !['gangqinpu.com', 'lzjoy.com'].some(domain => host === domain || host.endsWith(`.${domain}`)) ||
      !url.pathname.toLowerCase().endsWith('.ccmz')) {
    throw new Error('播放器中的 CCMZ 地址不受支持。');
  }
  return url.href;
}

export function normalizeSupportedUrl(value) {
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || !SITE_HOSTS.has(url.hostname) ||
        url.username || url.password || url.port) return null;
    if (/^\/cchtml\/\d+\.htm$/i.test(url.pathname)) {
      return `https://www.gangqinpu.com${url.pathname.toLowerCase()}`;
    }
    if (url.pathname === '/sheetplayer/web.html' && url.searchParams.has('url')) {
      const result = new URL('https://www.gangqinpu.com/sheetplayer/web.html');
      result.searchParams.set('url', assetUrl(url.searchParams.get('url')));
      // 同一曲谱的两种显示模式合并为一项，输出格式由用户选择。
      result.searchParams.set('jianpuMode', '0');
      return result.href;
    }
  } catch { /* 输入框允许粘贴任意文字，逐条报告无效项。 */ }
  return null;
}

export function parseLinks(text) {
  const entries = text.split(/\s+/u).filter(Boolean);
  const links = new Set();
  const invalid = [];
  for (const entry of entries) {
    const normalized = normalizeSupportedUrl(entry);
    if (normalized) links.add(normalized);
    else invalid.push(entry);
  }
  return {links: [...links], invalid};
}

export function sanitizeFilename(value) {
  let name = Array.from(String(value).replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_').trim())
    .slice(0, 80).join('').replace(/[. ]+$/g, '');
  if (!name || /^\.+$/.test(name)) name = '未命名曲谱';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  return name;
}
