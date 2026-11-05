const MAX_ENTRY_SIZE = 64 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function join(parts) {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function readZipEntry(bytes, filename) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const lower = Math.max(0, end - 65535);
  while (end >= lower) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
    end--;
  }
  if (end < lower) throw new Error('CCMZ 中的 ZIP 目录不完整');
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('不支持分卷 ZIP');
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('CCMZ 的 ZIP 目录无效');
    const nameLength = view.getUint16(offset + 28, true);
    const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (next > end) throw new Error('CCMZ 的 ZIP 文件名不完整');
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    if (name === filename) {
      if (view.getUint16(offset + 8, true) & 1) throw new Error('不支持加密 ZIP');
      const method = view.getUint16(offset + 10, true);
      const expectedCrc = view.getUint32(offset + 16, true);
      const compressedSize = view.getUint32(offset + 20, true);
      const size = view.getUint32(offset + 24, true);
      const local = view.getUint32(offset + 42, true);
      if (size > MAX_ENTRY_SIZE || compressedSize > MAX_ENTRY_SIZE) throw new Error('CCMZ 中的 MIDI 数据过大');
      if (local + 30 > offset || view.getUint32(local, true) !== 0x04034b50) throw new Error('CCMZ 的 ZIP 数据头无效');
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + compressedSize > offset) throw new Error('CCMZ 中的 ZIP 数据不完整');
      const compressed = bytes.subarray(start, start + compressedSize);
      let output;
      if (method === 0) output = compressed.slice();
      else if (method === 8) {
        const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        const parts = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > size || total > MAX_ENTRY_SIZE) throw new Error('CCMZ 解压后的数据长度异常');
            parts.push(value);
          }
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        }
        output = join(parts);
      } else throw new Error(`不支持 ZIP 压缩方式 ${method}`);
      if (output.length !== size || crc32(output) !== expectedCrc) throw new Error('CCMZ 中的 MIDI 数据已损坏');
      return output;
    }
    offset = next;
  }
  throw new Error(`CCMZ 中未找到 ${filename}`);
}

function integer(value, max, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error(`${label} 无效`);
  return value;
}

function variableLength(value) {
  integer(value, 0x0fffffff, 'MIDI 时间或长度');
  const result = [value & 0x7f];
  while ((value = Math.floor(value / 128))) result.unshift((value & 0x7f) | 0x80);
  return Uint8Array.from(result);
}

function meta(type, data) {
  return join([Uint8Array.of(0xff, type), variableLength(data.length), data]);
}

function checkedEvent(event) {
  if (!Array.isArray(event) || !event.length || event.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error('MIDI 事件字节无效');
  const status = event[0];
  if (status >= 0x80 && status <= 0xef) {
    const expected = (status >> 4 === 0xc || status >> 4 === 0xd) ? 2 : 3;
    // 播放器把单数据字节的事件也存成三字节，末尾补零不属于标准 MIDI。
    if (expected === 2 && event.length === 3 && event[2] === 0) event = event.slice(0, 2);
    if (event.length !== expected || event.slice(1).some(byte => byte > 127)) throw new Error('MIDI 通道事件无效');
  } else if (status === 0xff || status === 0xf0 || status === 0xf7) {
    let position = status === 0xff ? 2 : 1;
    if (status === 0xff && (event.length < 3 || event[1] > 127)) throw new Error('MIDI 元事件无效');
    let size = 0;
    let complete = false;
    for (let count = 0; count < 4 && position < event.length; count++) {
      const byte = event[position++];
      size = size * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) { complete = true; break; }
    }
    if (!complete || position + size !== event.length) throw new Error('MIDI 元事件长度无效');
  } else throw new Error('MIDI 事件缺少有效状态字节');
  return Uint8Array.from(event);
}

function chunk(type, data) {
  const header = new Uint8Array(8);
  header.set(encoder.encode(type));
  new DataView(header.buffer).setUint32(4, data.length);
  return join([header, data]);
}

// 保留原始事件的通道、控制器、变速及音符时序，避免重新配对音符造成信息丢失。
function midiFromJson(data) {
  if (!data || typeof data !== 'object') throw new Error('midi.json 格式无效');
  const descriptions = data.tracks ?? [];
  const events = data.events ?? [];
  const tempos = data.tempos ?? [];
  if (!Array.isArray(descriptions) || !Array.isArray(events) || !Array.isArray(tempos)) throw new Error('midi.json 的轨道或事件格式无效');
  if (!descriptions.length && !events.length) throw new Error('midi.json 中没有轨道或事件');
  let trackCount = Math.max(1, descriptions.length);
  for (const event of events) trackCount = Math.max(trackCount, integer(event.track ?? 0, 65534, 'MIDI 轨道编号') + 1);
  integer(trackCount, 65535, 'MIDI 轨道数量');
  const tracks = Array.from({ length: trackCount }, () => []);
  let order = 0;
  for (const event of events) {
    const bytes = checkedEvent(event.event);
    const tick = integer(event.tick, 0x0fffffff, 'MIDI 事件时间');
    tracks[event.track ?? 0].push({ tick, order: order++, bytes });
  }
  for (let index = 0; index < descriptions.length; index++) {
    const description = descriptions[index];
    if (description.name && !tracks[index].some(event => event.tick === 0 && event.bytes[0] === 0xff && event.bytes[1] === 3)) {
      tracks[index].unshift({ tick: 0, order: -2, bytes: meta(3, encoder.encode(String(description.name))) });
    }
    if (description.program != null) {
      const channel = integer(description.channel ?? 0, 15, 'MIDI 通道');
      const program = integer(description.program, 127, 'MIDI 乐器');
      if (!tracks[index].some(event => event.tick === 0 && event.bytes[0] === (0xc0 | channel))) {
        tracks[index].unshift({ tick: 0, order: -1, bytes: Uint8Array.of(0xc0 | channel, program) });
      }
    }
  }
  // tempos 是独立的速度表；已有相同时间的原始速度事件时优先保留原始事件。
  const tempoTicks = new Set(tracks.flatMap(track => track.filter(event => event.bytes[0] === 0xff && event.bytes[1] === 0x51).map(event => event.tick)));
  for (const tempo of tempos) {
    const tick = integer(tempo.tick ?? 0, 0x0fffffff, 'MIDI 速度时间');
    const value = integer(tempo.tempo, 0xffffff, 'MIDI 速度');
    if (!value) throw new Error('MIDI 速度不能为零');
    if (!tempoTicks.has(tick)) {
      tracks[0].push({ tick, order: order++, bytes: meta(0x51, Uint8Array.of(value >> 16, (value >> 8) & 255, value & 255)) });
      tempoTicks.add(tick);
    }
  }
  if (data.beatInfos != null && !Array.isArray(data.beatInfos)) throw new Error('MIDI 拍号格式无效');
  const signatureTicks = new Set(tracks.flatMap(track => track.filter(event => event.bytes[0] === 0xff && event.bytes[1] === 0x58).map(event => event.tick)));
  for (const signature of data.beatInfos ?? []) {
    const tick = integer(signature.tick, 0x0fffffff, 'MIDI 拍号时间');
    const numerator = integer(signature.beats, 255, 'MIDI 拍号分子');
    const denominator = integer(signature.beatsUnit, 128, 'MIDI 拍号分母');
    if (!numerator || !denominator || (denominator & (denominator - 1))) throw new Error('MIDI 拍号无效');
    if (!signatureTicks.has(tick)) {
      tracks[0].push({ tick, order: order++, bytes: meta(0x58, Uint8Array.of(numerator, Math.log2(denominator), 24, 8)) });
      signatureTicks.add(tick);
    }
  }
  const division = integer(data.ticksPerBeat ?? 480, 0x7fff, 'MIDI 每拍 tick 数');
  if (!division) throw new Error('MIDI 每拍 tick 数不能为零');
  const header = new Uint8Array(6);
  const view = new DataView(header.buffer);
  view.setUint16(0, trackCount > 1 ? 1 : 0);
  view.setUint16(2, trackCount);
  view.setUint16(4, division);
  return join([chunk('MThd', header), ...tracks.map(track => {
    track.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const parts = [];
    let previousTick = 0;
    // 统一在轨道最后写结束标记，保留原标记指定的尾部静音。
    const endTick = track.at(-1)?.tick ?? 0;
    for (const event of track) {
      if (event.bytes[0] === 0xff && event.bytes[1] === 0x2f) continue;
      parts.push(variableLength(event.tick - previousTick), event.bytes);
      previousTick = event.tick;
    }
    parts.push(variableLength(endTick - previousTick), Uint8Array.of(0xff, 0x2f, 0));
    return chunk('MTrk', join(parts));
  })]);
}

export async function decodeCcmz(input) {
  const bytes = input instanceof Uint8Array ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  if (bytes.length < 2) throw new Error('CCMZ 文件为空或不完整');
  const version = bytes[0];
  if (version === 1) {
    const midi = await readZipEntry(bytes.subarray(1), 'data.mid');
    if (decoder.decode(midi.subarray(0, 4)) !== 'MThd') throw new Error('data.mid 缺少 MIDI 文件头');
    return midi;
  }
  if (version === 2) {
    const decoded = bytes.slice(1);
    for (let index = 0; index < decoded.length; index++) decoded[index] ^= 1;
    const json = await readZipEntry(decoded, 'midi.json');
    return midiFromJson(JSON.parse(decoder.decode(json)));
  }
  throw new Error(`不支持 CCMZ 版本 ${version}`);
}
