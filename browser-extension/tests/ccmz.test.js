import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { decodeCcmz } from '../lib/ccmz.js';

function checksum(data) {
  let value = -1;
  for (const byte of data) {
    value ^= byte;
    for (let index = 0; index < 8; index++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return (value ^ -1) >>> 0;
}

// 测试包由 Node 的独立压缩实现生成，不依赖被测 ZIP 解析器。
function archive(entries, method = 8) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, input] of entries) {
    const filename = Buffer.from(name);
    const content = Buffer.from(input);
    const compressed = method === 8 ? deflateRawSync(content) : content;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum(content), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(method, 10);
    directory.writeUInt32LE(checksum(content), 16);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(content.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    locals.push(local, filename, compressed);
    central.push(directory, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function ccmz2(data) {
  return Buffer.concat([Buffer.from([2]), archive([['midi.json', JSON.stringify(data)]]).map(byte => byte ^ 1)]);
}

function parseMidi(input) {
  const bytes = Buffer.from(input);
  assert.equal(bytes.toString('ascii', 0, 4), 'MThd');
  assert.equal(bytes.readUInt32BE(4), 6);
  let offset = 14;
  const tracks = [];
  function variable() {
    let value = 0;
    let byte;
    do { byte = bytes[offset++]; value = value * 128 + (byte & 127); } while (byte & 128);
    return value;
  }
  while (offset < bytes.length) {
    assert.equal(bytes.toString('ascii', offset, offset + 4), 'MTrk');
    const end = offset + 8 + bytes.readUInt32BE(offset + 4);
    offset += 8;
    const events = [];
    let tick = 0;
    while (offset < end) {
      tick += variable();
      const start = offset;
      const status = bytes[offset++];
      if (status === 255) { offset++; const length = variable(); offset += length; }
      else if (status === 240 || status === 247) { const length = variable(); offset += length; }
      else offset += ([12, 13].includes(status >> 4) ? 1 : 2);
      events.push({ tick, event: [...bytes.subarray(start, offset)] });
    }
    assert.equal(offset, end);
    tracks.push(events);
  }
  assert.equal(tracks.length, bytes.readUInt16BE(10));
  return { format: bytes.readUInt16BE(8), division: bytes.readUInt16BE(12), tracks };
}

const minimalMidi = Buffer.from('4d546864000000060000000101e04d54726b0000000400ff2f00', 'hex');

for (const method of [0, 8]) {
  test(`v1 preserves embedded MIDI bytes (ZIP method ${method})`, async () => {
    const input = Buffer.concat([Buffer.from([1]), archive([['score.xml', '<score/>'], ['data.mid', minimalMidi]], method)]);
    assert.deepEqual(await decodeCcmz(input), new Uint8Array(minimalMidi));
  });
}

test('v2 preserves channels, controllers, overlapping notes, exact timing and tempo changes', async () => {
  const inputEvents = [
    { track: 1, tick: 960, event: [0x82, 60, 20] },
    { track: 1, tick: 0, event: [0xc2, 40, 0] },
    { track: 1, tick: 0, event: [0x92, 60, 80] },
    { track: 1, tick: 240, event: [0xb2, 64, 127] },
    { track: 1, tick: 480, event: [0x92, 60, 90] },
    { track: 1, tick: 720, event: [0xe2, 0, 64] },
    { track: 1, tick: 1200, event: [0x82, 60, 0] },
    { track: 1, tick: 1440, event: [0xff, 0x2f, 0] },
  ];
  const result = parseMidi(await decodeCcmz(ccmz2({
    ticksPerBeat: 960,
    tracks: [{ name: '速度' }, { name: '钢琴', channel: 2, program: 40 }],
    tempos: [{ tick: 0, tempo: 500001 }, { tick: 960, tempo: 400000 }],
    beatInfos: [{ tick: 0, beats: 3, beatsUnit: 8 }],
    events: inputEvents,
  })));
  assert.equal(result.format, 1);
  assert.equal(result.division, 960);
  const channelEvents = result.tracks[1].filter(item => item.event[0] < 240);
  assert.deepEqual(channelEvents, inputEvents.filter(item => item.event[0] < 240)
    .sort((a, b) => a.tick - b.tick)
    .map(({ tick, event }) => ({ tick, event: event[0] === 0xc2 ? [0xc2, 40] : event })));
  assert.deepEqual(result.tracks[0].filter(item => item.event[1] === 0x51), [
    { tick: 0, event: [255, 81, 3, 7, 161, 33] },
    { tick: 960, event: [255, 81, 3, 6, 26, 128] },
  ]);
  assert.deepEqual(result.tracks[0].find(item => item.event[1] === 0x58).event, [255, 88, 4, 3, 3, 24, 8]);
  assert.deepEqual(result.tracks[1].at(-1), { tick: 1440, event: [255, 47, 0] });
});

test('v2 keeps original meta and sysex events without duplicating tempo or end markers', async () => {
  const result = parseMidi(await decodeCcmz(ccmz2({
    tracks: [{}],
    tempos: [{ tick: 0, tempo: 500000 }],
    events: [
      { tick: 0, event: [255, 81, 3, 7, 161, 32] },
      { tick: 10, event: [240, 3, 1, 2, 247] },
      { tick: 20, event: [255, 47, 0] },
      { tick: 40, event: [255, 6, 1, 65] },
    ],
  })));
  assert.equal(result.format, 0);
  assert.deepEqual(result.tracks[0], [
    { tick: 0, event: [255, 81, 3, 7, 161, 32] },
    { tick: 10, event: [240, 3, 1, 2, 247] },
    { tick: 40, event: [255, 6, 1, 65] },
    { tick: 40, event: [255, 47, 0] },
  ]);
});

test('reports unsupported versions, missing MIDI, corrupt ZIP and invalid event data', async () => {
  await assert.rejects(decodeCcmz(Buffer.from([3, 0])), /版本 3/);
  await assert.rejects(decodeCcmz(Buffer.from([1, 0])), /ZIP/);
  await assert.rejects(decodeCcmz(Buffer.concat([Buffer.from([1]), archive([['other.txt', 'missing']])])), /data.mid/);
  const corrupt = Buffer.concat([Buffer.from([1]), archive([['data.mid', minimalMidi]], 0)]);
  corrupt[31 + Buffer.byteLength('data.mid') + 2] ^= 1;
  await assert.rejects(decodeCcmz(corrupt), /损坏/);
  await assert.rejects(decodeCcmz(ccmz2({ events: [{ tick: 0, event: [144, 200, 80] }] })), /通道事件/);
  await assert.rejects(decodeCcmz(ccmz2({ events: [{ tick: -1, event: [144, 60, 80] }] })), /事件时间/);
  await assert.rejects(decodeCcmz(ccmz2({ events: [{ tick: 0, event: [255, 81, 3, 1] }] })), /元事件长度/);
});
