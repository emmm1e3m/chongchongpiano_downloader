import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLinks, normalizeSupportedUrl, sanitizeFilename, assetUrl} from '../lib/links.js';

test('详情链接去跟踪参数、去重，报告无效链接', () => {
  assert.deepEqual(parseLinks('http://gangqinpu.com/cchtml/1121785.htm?x=1\nhttps://www.gangqinpu.com/cchtml/1121785.htm https://example.com'), {
    links: ['https://www.gangqinpu.com/cchtml/1121785.htm'], invalid: ['https://example.com']
  });
});

test('播放器必须携带站点支持的 CCMZ，两种模式合并', () => {
  const url = 'https://www.gangqinpu.com/sheetplayer/web.html?jianpuMode=1&url=https%3A%2F%2Fs201.lzjoy.com%2Fa.ccmz';
  assert.equal(new URL(normalizeSupportedUrl(url)).searchParams.get('jianpuMode'), '0');
  for (const invalid of ['https://www.gangqinpu.com/', 'https://m.gangqinpu.com/cchtml/1.htm', 'https://www.gangqinpu.com.evil.test/cchtml/1.htm', 'https://name:pass@www.gangqinpu.com/cchtml/1.htm', url.replace('s201.lzjoy.com', 'evil.test')]) {
    assert.equal(normalizeSupportedUrl(invalid), null);
  }
  assert.throws(() => assetUrl('file:///a.ccmz'));
});

test('Windows 下载文件名避免非法字符、保留设备名与超长路径', () => {
  assert.equal(sanitizeFilename('a/b:c?  '), 'a_b_c_');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('...'), '未命名曲谱');
  assert.equal(Array.from(sanitizeFilename('曲'.repeat(200))).length, 80);
});
