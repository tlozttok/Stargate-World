'use strict';

const { fail } = require('./errors.js');

function smallInt(value, label, { min = Number.MIN_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min) {
    fail('invalid-number', `${label}应为不小于 ${min} 的安全整数`);
  }
  return value;
}

function big(value, label, { positive = false } = {}) {
  if (typeof value === 'boolean') fail('invalid-number', `${label}应为整数`);
  let result;
  try {
    if (typeof value === 'string' && !/^-?\d+$/.test(value.trim())) throw new Error();
    result = BigInt(value);
  } catch {
    fail('invalid-number', `${label}应为整数`);
  }
  if (result < 0n || (positive && result === 0n)) {
    fail('invalid-number', `${label}应为${positive ? '正' : '非负'}整数`);
  }
  return result;
}

function ceilDiv(a, b) {
  return (a + b - 1n) / b;
}

/**
 * 存档中用 {"$bigint":"..."} 标出任意精度整数，避免 JSON 丢精度。
 * 这是存档编码，不是领域对象的方法。
 */
function encode(value) {
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = encode(item);
    }
    return out;
  }
  return value;
}

function decode(value) {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '$bigint' && typeof value.$bigint === 'string') {
      return big(value.$bigint, '存档整数');
    }
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = decode(item);
    return out;
  }
  return value;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

module.exports = { smallInt, big, ceilDiv, encode, decode, clone };
