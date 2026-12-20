'use strict';

// 极简 NBT 读写，仅覆盖 servers.dat 需要的标签类型
const TAG = {
  END: 0,
  BYTE: 1,
  SHORT: 2,
  INT: 3,
  LONG: 4,
  FLOAT: 5,
  DOUBLE: 6,
  BYTE_ARRAY: 7,
  STRING: 8,
  LIST: 9,
  COMPOUND: 10,
  INT_ARRAY: 11,
  LONG_ARRAY: 12,
};

function readString(buf, offset) {
  const len = buf.readUInt16BE(offset);
  const value = buf.toString('utf8', offset + 2, offset + 2 + len);
  return { value, offset: offset + 2 + len };
}

function readPayload(buf, type, offset) {
  switch (type) {
    case TAG.BYTE:
      return { value: buf.readInt8(offset), offset: offset + 1 };
    case TAG.SHORT:
      return { value: buf.readInt16BE(offset), offset: offset + 2 };
    case TAG.INT:
      return { value: buf.readInt32BE(offset), offset: offset + 4 };
    case TAG.LONG:
      return { value: Number(buf.readBigInt64BE(offset)), offset: offset + 8 };
    case TAG.FLOAT:
      return { value: buf.readFloatBE(offset), offset: offset + 4 };
    case TAG.DOUBLE:
      return { value: buf.readDoubleBE(offset), offset: offset + 8 };
    case TAG.BYTE_ARRAY: {
      const len = buf.readInt32BE(offset);
      return { value: buf.subarray(offset + 4, offset + 4 + len), offset: offset + 4 + len };
    }
    case TAG.STRING: {
      const r = readString(buf, offset);
      return r;
    }
    case TAG.LIST: {
      const itemType = buf.readUInt8(offset);
      const len = buf.readInt32BE(offset + 1);
      let pos = offset + 5;
      const arr = [];
      for (let i = 0; i < len; i += 1) {
        const r = readPayload(buf, itemType, pos);
        arr.push(r.value);
        pos = r.offset;
      }
      return { value: arr, offset: pos };
    }
    case TAG.COMPOUND: {
      const obj = {};
      let pos = offset;
      while (true) {
        const t = buf.readUInt8(pos);
        if (t === TAG.END) {
          pos += 1;
          break;
        }
        const nameRes = readString(buf, pos + 1);
        const valRes = readPayload(buf, t, nameRes.offset);
        obj[nameRes.value] = valRes.value;
        pos = valRes.offset;
      }
      return { value: obj, offset: pos };
    }
    case TAG.INT_ARRAY: {
      const len = buf.readInt32BE(offset);
      const arr = [];
      for (let i = 0; i < len; i += 1) arr.push(buf.readInt32BE(offset + 4 + i * 4));
      return { value: arr, offset: offset + 4 + len * 4 };
    }
    default:
      throw new Error(`不支持的 NBT 类型: ${type}`);
  }
}

function parse(buf) {
  const start = 3; // 跳过 0x0a 0x00 0x00
  const res = readPayload(buf, TAG.COMPOUND, start);
  return res.value;
}

function writeString(value) {
  const buf = Buffer.alloc(2 + Buffer.byteLength(value, 'utf8'));
  buf.writeUInt16BE(Buffer.byteLength(value, 'utf8'), 0);
  buf.write(value, 2, 'utf8');
  return buf;
}

function writePayload(type, value) {
  switch (type) {
    case TAG.BYTE: {
      const b = Buffer.alloc(1);
      b.writeInt8(value || 0, 0);
      return b;
    }
    case TAG.SHORT: {
      const b = Buffer.alloc(2);
      b.writeInt16BE(value || 0, 0);
      return b;
    }
    case TAG.INT: {
      const b = Buffer.alloc(4);
      b.writeInt32BE(value || 0, 0);
      return b;
    }
    case TAG.LONG: {
      const b = Buffer.alloc(8);
      b.writeBigInt64BE(BigInt(value || 0), 0);
      return b;
    }
    case TAG.STRING:
      return writeString(value == null ? '' : String(value));
    case TAG.LIST: {
      const arr = value || [];
      const itemType = arr.length ? (typeof arr[0] === 'string' ? TAG.STRING : TAG.COMPOUND) : TAG.END;
      const head = Buffer.alloc(5);
      head.writeUInt8(itemType, 0);
      head.writeInt32BE(arr.length, 1);
      return Buffer.concat([head, ...arr.map((item) => writePayload(itemType, item))]);
    }
    case TAG.COMPOUND: {
      const parts = [];
      for (const [key, val] of Object.entries(value || {})) {
        let type;
        let payload = val;
        if (val && typeof val === 'object' && !Array.isArray(val) && val.__t !== undefined) {
          type = val.__t;
          payload = val.v;
        } else if (Array.isArray(val)) type = TAG.LIST;
        else if (typeof val === 'number') type = Number.isInteger(val) ? TAG.INT : TAG.DOUBLE;
        else if (val && typeof val === 'object') type = TAG.COMPOUND;
        else type = TAG.STRING;
        parts.push(Buffer.from([type]), writeString(key), writePayload(type, payload));
      }
      parts.push(Buffer.from([TAG.END]));
      return Buffer.concat(parts);
    }
    default:
      return Buffer.alloc(0);
  }
}

function serialize(root) {
  const head = Buffer.from([TAG.COMPOUND, 0, 0]);
  return Buffer.concat([head, writePayload(TAG.COMPOUND, root)]);
}

module.exports = { parse, serialize, TAG };
