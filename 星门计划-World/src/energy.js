'use strict';

const { fail } = require('./errors.js');
const { big } = require('./util.js');

/**
 * 无线电网是 World 自带的条件：初始为空、跨维度、无损、无固定容量上限。
 * 这里没有发电机；发电设施以后通过同一个 inject() 入口供电。
 * 任务书「无线电网」：data/snapshot-12110347055781877730/任务书.md:12345-12351。
 */
class EnergyGrid {
  constructor({ id = 'wireless', energy = 0n, totalIn = 0n, totalOut = 0n } = {}) {
    this.id = id;
    this.energy = big(energy, '电网电量');
    this.totalIn = big(totalIn, '电网累计输入');
    this.totalOut = big(totalOut, '电网累计输出');
  }

  inject(amount, source = 'external') {
    const value = big(amount, '注入电量', { positive: true });
    this.energy += value;
    this.totalIn += value;
    return { grid: this.id, source, accepted: value };
  }

  draw(amount) {
    const value = big(amount, '取用电量');
    if (this.energy < value) return false;
    this.energy -= value;
    this.totalOut += value;
    return true;
  }

  canDraw(amount) {
    return this.energy >= big(amount, '取用电量');
  }

  toState() {
    return {
      id: this.id,
      energy: this.energy,
      totalIn: this.totalIn,
      totalOut: this.totalOut,
    };
  }

  static fromState(state) {
    if (!state || state.id !== 'wireless') fail('bad-save', '缺少世界自带无线电网存档');
    return new EnergyGrid(state);
  }
}

module.exports = { EnergyGrid };
