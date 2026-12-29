'use strict';

const { World } = require('../src/index.js');

const show = (value) => value.toString();

// 一张只有世界自身条件的地块。企业、地权、机器归属与操作授权以后再接入。
const world = new World();
const site = world.addSite({
  name: '铁工场',
  dimension: 'minecraft:overworld',
  machineCapacity: 2,
});

// 首版还没有发电设施；先用一个明确的场景注入代表“已有发电来源送入电网”。
// 世界构造函数默认不注入电量，空电网不能开工。
const seedEnergy = 10000n;
world.injectEnergy(seedEnergy, { source: '示例预置：发电设施尚未接入' });

const bender = world.addMachine(site, 'gtceu:lv_bender');
const assembler = world.addMachine(site, 'gtceu:lv_assembler');
// 单方块电力机有直属输入节点；接世界无线网需要接收器覆盖板。
world.addPart(bender.id, { kind: 'wireless_energy_receiver_cover', tier: 1, amps: 1 });
world.addPart(assembler.id, { kind: 'wireless_energy_receiver_cover', tier: 1, amps: 1 });
const benderInput = world.storages.get(bender.inputStorageIds[0]);
const benderOutput = world.storages.get(bender.outputStorageIds[0]);
const assemblerInput = world.storages.get(assembler.inputStorageIds[0]);
const assemblerOutput = world.storages.get(assembler.outputStorageIds[0]);

world.addItem(benderInput.id, 'minecraft:iron_ingot', 6, { origin: '示例来料' });
world.setCircuitConfig(bender.id, 1); // 卷板：铁锭 → 铁板
world.setCircuitConfig(assembler.id, 6); // 组装：铁板 → 铁门

console.log('开局：%d 台机器，电网 %s EU，时刻 %d', world.machines.size, show(world.grid.energy), world.tick);
for (let batch = 1; batch <= 6; batch++) {
  world.startRecipe(bender.id, 'gtceu:bender/bend_iron_to_plate');
  world.step(56);
  console.log('第 %d 炉卷板完成：铁锭 %s，铁板 %s，时刻 %d', batch,
    show(benderInput.count('minecraft:iron_ingot')), show(benderOutput.count('gtceu:iron_plate')), world.tick);
}

world.transfer({
  from: benderOutput.id,
  to: assemblerInput.id,
  kind: 'item',
  key: 'gtceu:iron_plate',
  amount: 6,
});
world.startRecipe(assembler.id, 'gtceu:assembler/iron_door');
world.step(100);

console.log('成品：铁门 %s 扇，组装机输入仓铁板 %s 块，时刻 %d',
  show(assemblerOutput.count('minecraft:iron_door')), show(assemblerInput.count('gtceu:iron_plate')), world.tick);
console.log('电网：投入 %s EU，消耗 %s EU，剩余 %s EU',
  show(seedEnergy), show(world.grid.totalOut), show(world.grid.energy));
console.log('已完成 %d 批加工，产生 %d 条世界事件。',
  world.stats.recipesCompleted, world.events.length);

const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())));
console.log('读档复核：时刻 %d，铁门 %s 扇，已完成 %d 批。',
  restored.tick,
  show(restored.storages.get(restored.machineView(assembler.id).outputStorageIds[0]).count('minecraft:iron_door')),
  restored.stats.recipesCompleted);
