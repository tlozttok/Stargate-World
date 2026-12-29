'use strict';

const { World } = require('../src/index.js');

const show = (value) => value.toString();
const world = new World();
const site = world.addSite({ name: '无导线工位', machineCapacity: 2 });
const machine = world.addMachine(site, 'gtceu:lv_macerator');
const box = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'output' });
box.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });
box.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });

// 不经过无线网，也不经过导线；只存“电池箱输出节点 → 机器输入节点”。
world.linkPower(box.nodeId, machine.energyPorts[0].nodeId);
world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
world.step(56);

const output = world.storages.get(machine.outputStorageIds[0]);
console.log('成品：铁粉 %s 份，时刻 %d', show(output.count('gtceu:iron_dust')), world.tick);
console.log('电池电量：%s（需求 2 EU/t 均分到 2 块电池，各放电 56 EU）',
  box.batteries.map((battery) => show(battery.charge)).join(' / '));
console.log('无线电网仍为 %s EU；电池箱输出累计 %s EU。',
  show(world.grid.energy), show(box.stats.outputSupplied));
console.log('逻辑连线 %d 条，无线网输入 0。', world.power.links.size);
