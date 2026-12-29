'use strict';

const { fail } = require('./errors.js');

function abs(value) {
  return value < 0n ? -value : value;
}

function gcd(a, b) {
  a = abs(a);
  b = abs(b);
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/**
 * 精确的非负有理数，用于电力分流和电池荷电。
 * 4A 分给 3 个有需求的节点时，每节点 4/3 A；不因浮点或取整丢掉差额。
 */
class Rational {
  constructor(numerator = 0n, denominator = 1n) {
    const n = typeof numerator === 'bigint' ? numerator : BigInt(numerator);
    const d = typeof denominator === 'bigint' ? denominator : BigInt(denominator);
    if (d === 0n) fail('rational-zero', '有理数分母不能为 0');
    if (n < 0n) fail('rational-negative', '电力与电量不能为负');
    if (n === 0n) {
      this.n = 0n;
      this.d = 1n;
      return;
    }
    const g = gcd(n, d);
    this.n = n / g;
    this.d = d / g;
    if (this.d < 0n) {
      this.n = -this.n;
      this.d = -this.d;
    }
  }

  static of(value) {
    if (value instanceof Rational) return value;
    if (typeof value === 'bigint') return new Rational(value, 1n);
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 0) fail('rational-value', '无效的有理数值');
      if (Number.isInteger(value)) return new Rational(BigInt(value), 1n);
      const text = String(value);
      const [whole, fraction = ''] = text.split('.');
      const denominator = 10n ** BigInt(fraction.length);
      return new Rational(BigInt(whole + fraction), denominator);
    }
    if (typeof value === 'string') {
      const text = value.trim();
      if (/^\d+$/.test(text)) return new Rational(BigInt(text), 1n);
      if (/^\d+\/\d+$/.test(text)) {
        const [n, d] = text.split('/');
        return new Rational(BigInt(n), BigInt(d));
      }
      fail('rational-value', `无法解析有理数 ${value}`);
    }
    fail('rational-value', '无效的有理数值');
  }

  add(other) {
    const value = Rational.of(other);
    return new Rational(this.n * value.d + value.n * this.d, this.d * value.d);
  }

  sub(other) {
    const value = Rational.of(other);
    if (this.n * value.d < value.n * this.d) fail('rational-negative', '有理数不能减成负数');
    return new Rational(this.n * value.d - value.n * this.d, this.d * value.d);
  }

  mul(other) {
    const value = typeof other === 'bigint' || typeof other === 'number' || typeof other === 'string'
      ? Rational.of(other)
      : Rational.of(other);
    return new Rational(this.n * value.n, this.d * value.d);
  }

  div(other) {
    const value = Rational.of(other);
    if (value.n === 0n) fail('rational-zero', '不能除以 0');
    return new Rational(this.n * value.d, this.d * value.n);
  }

  cmp(other) {
    const value = Rational.of(other);
    const left = this.n * value.d;
    const right = value.n * this.d;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  eq(other) {
    return this.cmp(other) === 0;
  }

  lt(other) {
    return this.cmp(other) < 0;
  }

  lte(other) {
    return this.cmp(other) <= 0;
  }

  gt(other) {
    return this.cmp(other) > 0;
  }

  gte(other) {
    return this.cmp(other) >= 0;
  }

  min(other) {
    return this.lte(other) ? this : Rational.of(other);
  }

  max(other) {
    return this.gte(other) ? this : Rational.of(other);
  }

  get zero() {
    return this.n === 0n;
  }

  get positive() {
    return this.n > 0n;
  }

  /** 只用于明确需要把不足 1 的尾数舍去的边界；舍去部分仍留在原处。 */
  floor(unit = 1n) {
    const scale = BigInt(unit);
    return (this.n / this.d / scale) * scale;
  }

  /** 向上取整到 unit。 */
  ceil(unit = 1n) {
    const scale = BigInt(unit);
    const num = (this.n + this.d - 1n) / this.d;
    return ((num + scale - 1n) / scale) * scale;
  }

  toNumber() {
    return Number(this.n) / Number(this.d);
  }

  toString() {
    return this.d === 1n ? this.n.toString() : `${this.n.toString()}/${this.d.toString()}`;
  }

  toState() {
    return { numerator: this.n.toString(), denominator: this.d.toString() };
  }

  static fromState(state) {
    if (!state || typeof state !== 'object') fail('bad-save', '缺少有理数存档');
    return new Rational(BigInt(state.numerator), BigInt(state.denominator));
  }
}

module.exports = { Rational };
