'use strict';

const { fail } = require('./errors.js');
const { big, smallInt, encode, decode } = require('./util.js');

const HUGE_STACK = 2147483647;

/**
 * 储存器是世界中实际装货的容器。
 *
 * - 物品普通总线：每格按该物品的堆叠上限；任意种类共用槽位总数。
 * - 物品巨型总线：每格可存到 2^31-1 件，每种物品只能占一格。
 * - 流体仓 / 总成的流体格 / 巨型流体仓：每个储存器就是一个流体格，只装一种流体。
 *   同一机器同一侧的多个流体格通过 exclusiveGroup 禁止同种流体拆到两格。
 *
 * 仓室之间不做隔离；配方和插入通过 World 在所有相容格之间共享可用容量。
 */
class Storage {
  constructor(world, {
    id,
    siteId,
    kind,
    slots,
    capacity,
    itemMode = 'normal',
    stackLimit,
    label = '',
    role = null,
    exclusiveGroup = null,
    lots = [],
  }) {
    this.world = world;
    this.id = id ?? world.nextId('storage');
    this.siteId = siteId;
    if (kind !== 'item' && kind !== 'fluid') fail('bad-storage', '储存器种类只能是 item 或 fluid');
    this.kind = kind;
    this.role = role;
    this.label = String(label);
    this.exclusiveGroup = exclusiveGroup;
    if (kind === 'item') {
      this.slots = smallInt(slots, '物品槽位数', { min: 0 });
      this.capacity = null;
      if (itemMode !== 'normal' && itemMode !== 'huge') fail('bad-storage', '未知物品槽模式');
      this.itemMode = itemMode;
      if (itemMode === 'huge') {
        this.stackLimit = smallInt(stackLimit ?? HUGE_STACK, '巨型物品格容量', { min: 1 });
      } else {
        this.stackLimit = null;
      }
    } else {
      this.slots = null;
      this.capacity = big(capacity, '流体容量', { positive: true });
      this.itemMode = null;
      this.stackLimit = null;
    }
    this.lots = [];
    for (const lot of lots) {
      if (lot.kind !== kind) fail('bad-save', '货批种类与储存器不符');
      this.lots.push({
        id: lot.id,
        kind: lot.kind,
        key: lot.key,
        amount: big(lot.amount, '货批数量', { positive: true }),
        origin: lot.origin ?? 'unknown',
        meta: lot.meta ?? null,
        via: (lot.via ?? []).map((step) => ({ ...step })),
        createdAt: lot.createdAt ?? 0,
      });
    }
    if (kind === 'fluid') {
      const keys = new Set(this.lots.map((lot) => lot.key));
      if (keys.size > 1) fail('bad-save', '一个流体格不能存多种流体');
    }
  }

  stackLimitFor(key) {
    if (this.kind === 'item' && this.itemMode === 'huge') return this.stackLimit;
    return this.world.catalog.stackLimit(key);
  }

  counts(kind = this.kind) {
    const out = new Map();
    for (const lot of this.lots) {
      if (lot.kind !== kind) continue;
      out.set(lot.key, (out.get(lot.key) ?? 0n) + lot.amount);
    }
    return out;
  }

  total(kind = this.kind) {
    let total = 0n;
    for (const lot of this.lots) if (lot.kind === kind) total += lot.amount;
    return total;
  }

  count(key, kind = this.kind) {
    let total = 0n;
    for (const lot of this.lots) if (lot.kind === kind && lot.key === key) total += lot.amount;
    return total;
  }

  countMatching(keys, kind = this.kind) {
    const accepted = new Set(keys);
    let total = 0n;
    for (const lot of this.lots) {
      if (lot.kind === kind && accepted.has(lot.key)) total += lot.amount;
    }
    return total;
  }

  _mergedCounts(extra) {
    const totals = this.counts('item');
    if (extra) {
      for (const [key, amount] of extra) totals.set(key, (totals.get(key) ?? 0n) + amount);
    }
    return totals;
  }

  _slotUsage(totals) {
    if (this.itemMode === 'huge') {
      return [...totals.values()].filter((amount) => amount > 0n).length;
    }
    let used = 0;
    for (const [key, amount] of totals) {
      if (amount === 0n) continue;
      const limit = BigInt(this.stackLimitFor(key));
      used += Number((amount + limit - 1n) / limit);
    }
    return used;
  }

  usedSlots(extra = null) {
    if (this.kind !== 'item') fail('wrong-storage-kind', '流体格没有物品槽位');
    return this._slotUsage(this._mergedCounts(extra));
  }

  freeSlots(extra = null) {
    return this.slots - this.usedSlots(extra);
  }

  canAccept(kind, key, amount, extra = null) {
    if (kind !== this.kind) return false;
    const value = big(amount, '入仓数量');
    if (value === 0n) return true;
    if (kind === 'item') {
      if (!this.world.catalog.hasItem(key)) fail('unknown-item', `资料中没有物品 ${key}`);
      const totals = this._mergedCounts(extra);
      totals.set(key, (totals.get(key) ?? 0n) + value);
      if (this.itemMode === 'huge') {
        if (totals.size > this.slots) return false;
        for (const count of totals.values()) {
          if (count > BigInt(this.stackLimit)) return false;
        }
        return true;
      }
      return this._slotUsage(totals) <= this.slots;
    }
    // 一个流体格只允许一种流体；额外的预留也只能是同一流体。
    const current = this.counts('fluid');
    if (current.size > 0 && !current.has(key)) return false;
    let projected = current.get(key) ?? 0n;
    if (extra) {
      for (const [otherKey, extraAmount] of extra) {
        if (otherKey !== key && extraAmount > 0n) return false;
        if (otherKey === key) projected += extraAmount;
      }
    }
    return projected + value <= this.capacity;
  }

  maxAccept(kind, key, amount, extra = null) {
    if (kind !== this.kind) return 0n;
    const limit = big(amount, '入仓上限');
    if (this.canAccept(kind, key, limit, extra)) return limit;
    let lo = 0n;
    let hi = limit;
    while (lo < hi) {
      const mid = (lo + hi + 1n) / 2n;
      if (this.canAccept(kind, key, mid, extra)) lo = mid;
      else hi = mid - 1n;
    }
    return lo;
  }

  add(kind, key, amount, { origin = 'explicit', meta = null, via = [] } = {}) {
    const value = big(amount, '入仓数量', { positive: true });
    if (!this.canAccept(kind, key, value)) {
      const code = kind === 'fluid' && this.total('fluid') > 0n && this.count(key) === 0n
        ? 'fluid-cell-occupied'
        : 'storage-full';
      fail(code, `${this.label || this.id} 不能放入 ${value} × ${key}`, {
        storage: this.id,
        key,
      });
    }
    const lot = {
      id: this.world.nextId('lot'),
      kind,
      key,
      amount: value,
      origin,
      meta,
      via: via.map((step) => ({ ...step })),
      createdAt: this.world.tick,
    };
    this.lots.push(lot);
    return lot;
  }

  remove(kind, key, amount) {
    if (kind !== this.kind) fail('wrong-storage-kind', '取出的实物种类与储存器不符');
    const want = big(amount, '出仓数量', { positive: true });
    if (this.count(key, kind) < want) {
      fail('missing-material', `${this.label || this.id} 缺少 ${key}，需要 ${want}`, {
        storage: this.id,
        key,
        need: String(want),
      });
    }
    let left = want;
    const removed = [];
    for (let index = 0; index < this.lots.length && left > 0n;) {
      const lot = this.lots[index];
      if (lot.kind !== kind || lot.key !== key) {
        index++;
        continue;
      }
      const take = lot.amount < left ? lot.amount : left;
      removed.push({
        lotId: lot.id,
        kind: lot.kind,
        key: lot.key,
        amount: take,
        origin: lot.origin,
        meta: lot.meta,
        via: (lot.via ?? []).map((step) => ({ ...step })),
      });
      lot.amount -= take;
      left -= take;
      if (lot.amount === 0n) this.lots.splice(index, 1);
      else index++;
    }
    return removed;
  }

  toState() {
    return encode({
      id: this.id,
      siteId: this.siteId,
      kind: this.kind,
      slots: this.slots,
      capacity: this.capacity,
      itemMode: this.itemMode,
      stackLimit: this.stackLimit,
      label: this.label,
      role: this.role,
      exclusiveGroup: this.exclusiveGroup,
      lots: this.lots.map((lot) => ({
        id: lot.id,
        kind: lot.kind,
        key: lot.key,
        amount: lot.amount,
        origin: lot.origin,
        meta: lot.meta,
        via: (lot.via ?? []).map((step) => ({ ...step })),
        createdAt: lot.createdAt,
      })),
    });
  }

  static fromState(world, encoded) {
    const state = decode(encoded);
    return new Storage(world, {
      ...state,
      lots: state.lots.map((lot) => ({ ...lot, amount: big(lot.amount, '货批数量', { positive: true }) })),
    });
  }
}

module.exports = { Storage, HUGE_STACK };
