'use strict';

const { fail } = require('./errors.js');
const { big, smallInt } = require('./util.js');

const TICKS_PER_SECOND = 20;

// 首轮仓室容量只录入有本地资料依据的 LV–IV 档位；更高档必须显式提供容量。
const BUS_SLOTS_BY_TIER = Object.freeze({ 1: 4, 2: 9, 3: 16, 4: 25, 5: 36 });
const FLUID_HATCH_CAPACITY_BY_TIER = Object.freeze({
  1: 16000n,
  2: 32000n,
  3: 64000n,
  4: 128000n,
  5: 256000n,
});
const PARALLEL_LIMIT_BY_TIER = Object.freeze({
  5: 64,
  6: 256,
  7: 1024,
  8: 4096,
  9: 16384,
  10: 65536,
  11: 262144,
  12: 1048576,
  13: 4194304,
  14: 16777216,
});

const MAINTENANCE_PROBLEMS = Object.freeze([
  'wrench',
  'screwdriver',
  'soft_mallet',
  'hammer',
  'soldering_iron',
  'crowbar',
]);

// 原型阶段的暂定管道价格（币/单位）；标准为：初始成本 + 同一地皮内的固定成本 + 每跨一块地皮增加。
const PIPE_PRICING = Object.freeze({
  initial: 100n,
  withinPlot: 40n,
  perBoundary: 60n,
});

/**
 * 超频倍率目前分三种口径；默认机器不会自动选择档位。
 *
 * - lossy：任务书 12319 所述常规规则。每档时长 ÷2、EU/t ×4、总能耗 ×2。
 * - lossless：任务书 12323 所述无损超频。每档时长 ÷4、EU/t ×4、总能耗不变。
 * - 实际机型的无损/特殊归属、1toc 与跨配方并行尚未从运行时代码核实。
 *   本函数只负责显式给出档位后的算术，不声称覆盖这些机型特例。
 */
function overclockTerms({ duration, euPerTick, recipeTier, maxTier, lossless = false, ocTier }) {
  const ticks = smallInt(duration, '配方时长', { min: 1 });
  const power = big(euPerTick, '配方 EU/t');
  const recipe = smallInt(recipeTier, '配方电压等级', { min: 0 });
  const max = smallInt(maxTier, '机器最高电压等级', { min: 0 });
  const oc = smallInt(ocTier ?? 0, '超频档位', { min: 0 });
  if (oc > Math.max(0, max - recipe)) {
    fail('overclock-too-high', `能源等级只允许超频到 ${max} 级，不能选择 ${oc} 档`);
  }
  const powerFactor = 4n ** BigInt(oc);
  const speedFactor = (lossless ? 4n : 2n) ** BigInt(oc);
  const rawTicks = BigInt(ticks) / speedFactor;
  const subTick = BigInt(ticks) < speedFactor;
  return {
    overclockTier: oc,
    profile: lossless ? 'lossless' : 'lossy',
    duration: Number(rawTicks < 1n ? 1n : rawTicks),
    euPerTick: power * powerFactor,
    subTick,
  };
}

/**
 * 维护故障对能耗的影响目前按发起人的实机回忆暂定：每个问题 +10%，六个问题停机。
 * 只作用于按配方算出的需求功率；待实机复核后替换。
 */
function maintenancePowerDemand(basePower, problems = []) {
  const issues = Array.isArray(problems) ? problems.length : Number(problems);
  if (!Number.isSafeInteger(issues) || issues < 0) fail('invalid-maintenance', '维护问题数量无效');
  if (issues >= MAINTENANCE_PROBLEMS.length) {
    fail('maintenance-critical', '维护仓存在全部六项问题，机器不能开工');
  }
  const base = big(basePower, '基础用电');
  return (base * BigInt(10 + issues) + 9n) / 10n;
}

function validatePartKind(kind) {
  const known = [
    'item_input_bus',
    'item_output_bus',
    'fluid_input_hatch',
    'fluid_output_hatch',
    'dual_input_hatch',
    'dual_output_hatch',
    'energy_input_hatch',
    'wireless_energy_input_hatch',
    'wireless_energy_receiver_cover',
    'maintenance_hatch',
    'parallel_control',
  ];
  if (!known.includes(kind)) fail('unknown-part', `未知仓室或部件类型：${kind}`);
  return kind;
}

module.exports = {
  TICKS_PER_SECOND,
  BUS_SLOTS_BY_TIER,
  FLUID_HATCH_CAPACITY_BY_TIER,
  PARALLEL_LIMIT_BY_TIER,
  MAINTENANCE_PROBLEMS,
  PIPE_PRICING,
  overclockTerms,
  maintenancePowerDemand,
  validatePartKind,
};
