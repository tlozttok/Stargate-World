'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  World,
  Catalog,
  WorldError,
  Rational,
  overclockTerms,
  maintenancePowerDemand,
  MAINTENANCE_PROBLEMS,
  PIPE_PRICING,
} = require('../src/index.js');

const catalog = Catalog.loadDefault();
const FEES = { handcraftFee: 5n, repairBaseFee: 20n, repairPerProblemFee: 3n };

function expectError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof WorldError, `应为 WorldError，实际为 ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function makeWorld(extra = {}) {
  return new World({ catalog, ...extra });
}

function itemStorage(machine, role, index = 0) {
  const id = machine.storageIds(role, 'item')[index];
  return machine.world.storages.get(id);
}

function fluidStorages(machine, role) {
  return machine.storageIds(role, 'fluid').map((id) => machine.world.storages.get(id));
}

function itemTotal(machine, role, key) {
  return machine.storageIds(role, 'item')
    .reduce((total, id) => total + machine.world.storages.get(id).count(key), 0n);
}

function addGridPower(world, machine, amps = 1) {
  if (machine.kind === 'singleblock') {
    return world.addPart(machine.id, {
      kind: 'wireless_energy_receiver_cover',
      tier: machine.tier,
      amps,
    });
  }
  return world.addPart(machine.id, {
    kind: 'wireless_energy_input_hatch',
    tier: machine.tier || 1,
    amps: amps === 1 ? 2 : amps,
  });
}

function addAssemblerServices(world, machine, { wireless = true } = {}) {
  world.addPart(machine.id, { kind: 'item_input_bus', tier: 1 });
  world.addPart(machine.id, { kind: 'item_output_bus', tier: 1 });
  world.addPart(machine.id, { kind: 'maintenance_hatch' });
  if (wireless) world.addPart(machine.id, { kind: 'wireless_energy_input_hatch', tier: 1, amps: 2 });
}

function eventTypes(world) {
  return world.events.map((event) => event.type);
}

test('世界自带空无线电网；地皮容量也限制电池箱，单方块无仓室但有直接输入节点', () => {
  const world = makeWorld();
  assert.equal(world.tick, 0);
  assert.equal(world.grid.energy, 0n);
  assert.equal(world.machines.size, 0);
  assert.equal(world.power.nodes.size, 0);
  const seeded = new World({ catalog, initialEnergy: 500n });
  assert.equal(seeded.grid.energy, 500n);
  assert.equal(seeded.grid.totalIn, 500n);
  assert.equal(seeded.stats.energyInjected, 500n);

  const site = world.addSite({ name: '铁工地块', machineCapacity: 1 });
  assert.equal(world.sites.get(site).dimension, 'minecraft:overworld');
  const macerator = world.addMachine(site, 'gtceu:lv_macerator');
  assert.equal(macerator.kind, 'singleblock');
  assert.equal(macerator.energyPorts[0].kind, 'direct');
  assert.equal(macerator.maxEnergyInput, 64n);
  expectError(() => world.addMachine(site, 'gtceu:lv_bender'), 'site-full');
  expectError(
    () => world.addPart(macerator.id, { kind: 'energy_input_hatch', tier: 1 }),
    'singleblock-no-hatches',
  );
  world.addPart(macerator.id, { kind: 'wireless_energy_receiver_cover', tier: 1, amps: 1 });
  assert.equal(macerator.maxEnergyInput, 96n);
  assert.equal(macerator.wirelessCapacity, 32n);
  expectError(
    () => world.addBatteryBox(site, { tier: 1, slots: 4 }),
    'site-full',
  );
});

test('真实配方：LV 研磨机 56 刻把铁锭磨成铁粉（无线接收器接电网）', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  addGridPower(world, machine);
  world.injectEnergy(200, { source: 'test-generator' });
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 2, { origin: 'test-source' });
  const process = world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
  assert.equal(process.duration, 56);
  assert.equal(process.euPerTick, 2n);
  assert.equal(itemTotal(machine, 'input', 'minecraft:iron_ingot'), 1n);
  world.step(55);
  assert.equal(machine.process.progress, 55);
  assert.equal(itemTotal(machine, 'output', 'gtceu:iron_dust'), 0n);
  world.step(1);
  assert.equal(machine.status, 'idle');
  assert.equal(machine.process, null);
  assert.equal(itemTotal(machine, 'output', 'gtceu:iron_dust'), 1n);
  assert.equal(world.grid.energy, 88n);
  assert.equal(world.stats.energyDrawn, 112n);
  const produced = itemStorage(machine, 'output').lots[0];
  assert.match(produced.origin, /^process:/);
  assert.equal(produced.meta.recipeId, 'gtceu:macerator/macerate_iron_ingot');
});

test('真实配方链：6 铁锭 → 6 铁板 → 3 铁门', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const bender = world.addMachine(site, 'gtceu:lv_bender');
  const assembler = world.addMachine(site, 'gtceu:lv_assembler');
  addGridPower(world, bender);
  addGridPower(world, assembler);
  world.injectEnergy(10000, { source: 'test-generator' });
  world.insertItem(bender.id, 'input', 'minecraft:iron_ingot', 6);
  world.setCircuitConfig(bender.id, 1);
  world.setCircuitConfig(assembler.id, 6);
  for (let index = 0; index < 6; index++) {
    world.startRecipe(bender.id, 'gtceu:bender/bend_iron_to_plate');
    world.step(56);
  }
  assert.equal(itemTotal(bender, 'output', 'gtceu:iron_plate'), 6n);
  assert.equal(itemTotal(bender, 'input', 'minecraft:iron_ingot'), 0n);
  world.transfer({
    from: itemStorage(bender, 'output').id,
    to: itemStorage(assembler, 'input').id,
    kind: 'item',
    key: 'gtceu:iron_plate',
    amount: 6,
  });
  world.startRecipe(assembler.id, 'gtceu:assembler/iron_door');
  world.step(100);
  assert.equal(itemTotal(assembler, 'output', 'minecraft:iron_door'), 3n);
  assert.equal(itemTotal(assembler, 'input', 'gtceu:iron_plate'), 0n);
  assert.equal(world.grid.totalOut, 9664n);
  assert.equal(world.grid.energy, 336n);
  assert.equal(world.stats.recipesCompleted, 7);
});

test('电路只是配置输入，不对应消耗实体；不满足时不扣料', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const assembler = world.addMachine(site, 'gtceu:lv_assembler');
  addGridPower(world, assembler);
  world.injectEnergy(10000);
  world.insertItem(assembler.id, 'input', 'gtceu:iron_plate', 6);
  expectError(
    () => world.startRecipe(assembler.id, 'gtceu:assembler/iron_door'),
    'circuit-mismatch',
  );
  assert.equal(itemTotal(assembler, 'input', 'gtceu:iron_plate'), 6n);
  assert.equal(assembler.process, null);
  world.setCircuitConfig(assembler.id, 6);
  world.startRecipe(assembler.id, 'gtceu:assembler/iron_door');
  world.step(100);
  assert.equal(itemTotal(assembler, 'output', 'minecraft:iron_door'), 3n);
});

test('纯无线机器电网为空时不能启动；失败后输入仍在机器里', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  addGridPower(world, machine);
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
  expectError(
    () => world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot'),
    'energy-insufficient',
  );
  assert.equal(itemTotal(machine, 'input', 'minecraft:iron_ingot'), 1n);
  assert.equal(machine.process, null);
  expectError(
    () => world.startRecipe(machine.id, 'gtceu:assembler/iron_door'),
    'wrong-recipe-type',
  );

  // 只带直属节点、未接任何电池/变压器的机器即使无线网有钱也不能取用。
  const directWorld = makeWorld();
  const directSite = directWorld.addSite({ machineCapacity: 1 });
  const directMachine = directWorld.addMachine(directSite, 'gtceu:lv_macerator');
  directWorld.injectEnergy(1000);
  directWorld.insertItem(directMachine.id, 'input', 'minecraft:iron_ingot', 1);
  expectError(
    () => directWorld.startRecipe(directMachine.id, 'gtceu:macerator/macerate_iron_ingot'),
    'energy-insufficient',
  );
  assert.equal(itemTotal(directMachine, 'input', 'minecraft:iron_ingot'), 1n);
});

test('加工中断电：进度每刻退 2，退到 0 等电；不退料，来电继续', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  addGridPower(world, machine);
  world.injectEnergy(40); // 只够 20 刻，每刻 2 EU
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
  world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(20);
  assert.equal(machine.process.progress, 20);
  assert.equal(world.grid.energy, 0n);
  world.step(10);
  assert.equal(machine.process.progress, 0);
  assert.equal(machine.status, 'low-power');
  assert.equal(itemTotal(machine, 'input', 'minecraft:iron_ingot'), 0n);
  assert.equal(itemTotal(machine, 'output', 'gtceu:iron_dust'), 0n);
  world.step(5);
  assert.equal(machine.process.progress, 0);
  world.injectEnergy(112);
  world.step(55);
  assert.equal(machine.process.progress, 55);
  assert.equal(machine.status, 'working');
  world.step(1);
  assert.equal(machine.process, null);
  assert.equal(itemTotal(machine, 'output', 'gtceu:iron_dust'), 1n);
  assert.ok(eventTypes(world).includes('powerInsufficient'));
  assert.ok(eventTypes(world).includes('progressDrained'));
  assert.ok(eventTypes(world).includes('powerRestored'));
  assert.equal(world.stats.lowPowerTicks, 15);
});

test('搬运按货批保留来源；目标容量不足时不动来源', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const first = world.addMachine(site, 'gtceu:lv_macerator');
  const second = world.addMachine(site, 'gtceu:lv_macerator');
  const originalLot = world.addItem(itemStorage(first, 'output').id, 'gtceu:iron_dust', 64, { origin: 'mine-a' });
  world.transfer({
    from: itemStorage(first, 'output').id,
    to: itemStorage(second, 'output').id,
    kind: 'item',
    key: 'gtceu:iron_dust',
    amount: 40,
  });
  assert.equal(itemStorage(first, 'output').count('gtceu:iron_dust'), 24n);
  assert.equal(itemStorage(second, 'output').count('gtceu:iron_dust'), 40n);
  const lot = itemStorage(second, 'output').lots[0];
  assert.equal(lot.origin, 'mine-a');
  assert.equal(lot.via.length, 1);
  assert.equal(lot.via[0].storage, itemStorage(first, 'output').id);
  assert.equal(lot.via[0].lotId, originalLot.id);
  const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())), catalog);
  const restoredLot = restored.storages.get(itemStorage(second, 'output').id).lots[0];
  assert.equal(restoredLot.origin, 'mine-a');
  assert.equal(restoredLot.via[0].lotId, originalLot.id);
  expectError(
    () => world.transfer({
      from: itemStorage(first, 'output').id,
      to: itemStorage(second, 'output').id,
      kind: 'item',
      key: 'gtceu:iron_dust',
      amount: 30,
    }),
    'storage-full',
  );
  assert.equal(itemStorage(first, 'output').count('gtceu:iron_dust'), 24n);
});

test('输出仓放不下时，机器停在本批完成处等待，不丢产物', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const first = world.addMachine(site, 'gtceu:lv_macerator');
  const second = world.addMachine(site, 'gtceu:lv_macerator');
  addGridPower(world, first);
  world.injectEnergy(2000);
  world.insertItem(first.id, 'input', 'minecraft:iron_ingot', 2);
  world.startRecipe(first.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(5);
  world.addItem(itemStorage(first, 'output').id, 'gtceu:iron_dust', 64, { origin: 'pre-filled' });
  world.step(50);
  assert.equal(first.status, 'working');
  world.step(1);
  assert.equal(first.status, 'output-blocked');
  assert.equal(first.process.progress, 56);
  assert.ok(eventTypes(world).includes('outputBlocked'));
  assert.equal(itemStorage(first, 'output').count('gtceu:iron_dust'), 64n);
  world.transfer({
    from: itemStorage(first, 'output').id,
    to: itemStorage(second, 'output').id,
    kind: 'item',
    key: 'gtceu:iron_dust',
    amount: 1,
  });
  world.step(1);
  assert.equal(first.process, null);
  assert.equal(itemStorage(first, 'output').count('gtceu:iron_dust'), 64n);
  assert.equal(itemStorage(second, 'output').count('gtceu:iron_dust'), 1n);
});

test('同机多条物品输入总线共享槽位；配方可跨总线凑齐原料', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  const buses = [0, 1].map(() => world.addPart(machine.id, { kind: 'item_input_bus', tier: 1 }));
  // 两条 LV 输入总线各 4 格，合计 8 格 = 512 个铁锭。
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 512, { origin: 'supply-a' });
  assert.equal(world.storages.get(buses[0].itemStorageId).count('minecraft:iron_ingot'), 256n);
  assert.equal(world.storages.get(buses[1].itemStorageId).count('minecraft:iron_ingot'), 256n);
  expectError(
    () => world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1),
    'storage-full',
  );
  assert.equal(itemTotal(machine, 'input', 'minecraft:iron_ingot'), 512n);

  // 另一台验证配方：4 块铁板在第一条总线、2 块在第二条，仍能凑出 6 块。
  const otherSite = world.addSite({ machineCapacity: 1 });
  const assembler = world.addMachine(otherSite, 'gtceu:large_assembler');
  addAssemblerServices(world, assembler);
  const first = { itemStorageId: assembler.storageIds('input', 'item')[0] };
  const second = world.addPart(assembler.id, { kind: 'item_input_bus', tier: 1 });
  world.addItem(first.itemStorageId, 'gtceu:iron_plate', 4);
  world.addItem(second.itemStorageId, 'gtceu:iron_plate', 2);
  world.setCircuitConfig(assembler.id, 6);
  world.injectEnergy(2000);
  world.startRecipe(assembler.id, 'gtceu:assembler/iron_door');
  world.step(100);
  assert.equal(itemTotal(assembler, 'output', 'minecraft:iron_door'), 3n);
  assert.equal(itemTotal(assembler, 'input', 'gtceu:iron_plate'), 0n);
});

test('总成含物品格与多个独立流体格；同种流体不可拆到第二格', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  const dual = world.addPart(machine.id, { kind: 'dual_input_hatch', tier: 1 });
  const dual2 = world.addPart(machine.id, { kind: 'dual_input_hatch', tier: 1 });
  assert.equal(dual.storageIds.length, 3); // 4 物品格 + 2 流体格
  assert.equal(dual.itemStorageId != null, true);
  assert.equal(dual.fluidStorageIds.length, 2);
  assert.equal(machine.storageIds('input', 'fluid').length, 4);
  assert.equal(world.storages.get(dual.fluidStorageIds[0]).capacity, 32000n);

  world.insertFluid(machine.id, 'input', 'gtceu:tin', 20000);
  const tinCell = fluidStorages(machine, 'input').find((cell) => cell.count('gtceu:tin') > 0n);
  assert.ok(tinCell);
  expectError(
    () => world.insertFluid(machine.id, 'input', 'gtceu:tin', 20000),
    'fluid-cell-full',
  );
  world.insertFluid(machine.id, 'input', 'gtceu:tin', 12000);
  assert.equal(tinCell.count('gtceu:tin'), 32000n);
  world.insertFluid(machine.id, 'input', 'minecraft:water', 5000);
  const waterCell = fluidStorages(machine, 'input').find((cell) => cell.count('minecraft:water') > 0n);
  assert.ok(waterCell && waterCell.id !== tinCell.id);
  const emptyCell = fluidStorages(machine, 'input').find((cell) => cell.total() === 0n);
  expectError(
    () => world.addFluid(emptyCell.id, 'gtceu:tin', 1),
    'fluid-cell-conflict',
  );
  expectError(() => world.removePart(machine.id, dual.id), 'storage-not-empty');
  assert.equal(world.storages.has(dual2.storageIds[0]), true);
});

test('普通仓单格单种；巨型仓多格大容量；巨型总成的物品格每格一种且数量极大', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  const hatch = world.addPart(machine.id, { kind: 'fluid_input_hatch', tier: 2 });
  assert.equal(hatch.fluidStorageIds.length, 1);
  assert.equal(world.storages.get(hatch.fluidStorageIds[0]).capacity, 32000n);
  const hugeHatch = world.addPart(machine.id, { kind: 'fluid_input_hatch', variant: 'huge', tier: 2 });
  assert.equal(hugeHatch.fluidStorageIds.length, 2);
  assert.equal(world.storages.get(hugeHatch.fluidStorageIds[0]).capacity, 2147483647n);
  world.addFluid(hugeHatch.fluidStorageIds[0], 'gtceu:tin', 2147483647);
  expectError(
    () => world.insertFluid(machine.id, 'input', 'gtceu:tin', 1),
    'fluid-cell-full',
  );

  const heavy = world.addMachine(site, 'gtceu:large_assembler');
  const huge = world.addPart(heavy.id, { kind: 'dual_input_hatch', variant: 'huge', tier: 1 });
  assert.equal(huge.fluidStorageIds.length, 1);
  assert.equal(huge.storageIds.length, 2); // 一个 3 物品格的物品储存器 + 一个流体格
  assert.equal(world.storages.get(huge.itemStorageId).slots, 3);
  const item = world.storages.get(huge.itemStorageId);
  assert.equal(item.itemMode, 'huge');
  assert.equal(item.slots, 3);
  for (const key of ['minecraft:iron_ingot', 'minecraft:oak_log', 'minecraft:acacia_log']) {
    world.insertItem(heavy.id, 'input', key, 2147483647);
  }
  expectError(
    () => world.insertItem(heavy.id, 'input', 'minecraft:iron_door', 1),
    'storage-full',
  );
});

test('流体入口会选择容量足够的目标空格，不因第一个空格装不下而误拒绝', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  const small = world.addPart(machine.id, { kind: 'fluid_input_hatch', tier: 1 });
  const huge = world.addPart(machine.id, { kind: 'fluid_input_hatch', variant: 'huge', tier: 1 });
  world.insertFluid(machine.id, 'input', 'gtceu:tin', 20000);
  assert.equal(world.storages.get(small.fluidStorageIds[0]).total('fluid'), 0n);
  assert.equal(world.storages.get(huge.fluidStorageIds[0]).count('gtceu:tin'), 20000n);
});

test('大型机由主机与显式仓室组成；无线能源仓按等级与安培限制输入', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  assert.equal(machine.kind, 'multiblock');
  assert.equal(machine.inputStorageIds.length, 0);
  assert.equal(machine.maxEnergyInput, 0n);
  const energy = world.addPart(machine.id, { kind: 'wireless_energy_input_hatch', tier: 1, amps: 2 });
  const inputBus = world.addPart(machine.id, { kind: 'item_input_bus', tier: 1 });
  const outputBus = world.addPart(machine.id, { kind: 'item_output_bus', tier: 1 });
  const maintenance = world.addPart(machine.id, { kind: 'maintenance_hatch' });
  const parallel = world.addPart(machine.id, { kind: 'parallel_control', tier: 5 });
  assert.equal(machine.maxEnergyInput, 64n);
  assert.equal(world.storages.get(inputBus.itemStorageId).slots, 4);
  assert.equal(world.storages.get(outputBus.itemStorageId).slots, 4);
  assert.equal(machine.parallelLimit, 64);
  assert.equal(machine.maintenance.hatchId, maintenance.id);
  assert.equal(machine.parts.length, 5);
  const largerParallel = world.addPart(machine.id, { kind: 'parallel_control', tier: 6 });
  assert.equal(machine.parallelLimit, 256);
  world.removePart(machine.id, largerParallel.id);
  assert.equal(machine.parallelLimit, 64);
  const extra = world.addPart(machine.id, { kind: 'item_input_bus', tier: 2 });
  expectError(() => world.addMachine(site, 'gtceu:lv_macerator'), 'site-full');
  world.removePart(machine.id, extra.id);
  assert.equal(machine.parts.length, 5);
  assert.equal(world.storages.has(extra.itemStorageId), false);
  assert.equal(energy.maxInput, 64n);
});

test('跨维度共用同一张无线电网；地点保留 Minecraft 维度标识', () => {
  const world = makeWorld();
  const overworld = world.addSite({ name: '主世界', dimension: 'minecraft:overworld', machineCapacity: 1 });
  const moon = world.addSite({ name: '月球', dimension: 'ad_astra:moon', machineCapacity: 1 });
  const surface = world.addMachine(overworld, 'gtceu:lv_macerator');
  const lunar = world.addMachine(moon, 'gtceu:lv_macerator');
  addGridPower(world, surface);
  addGridPower(world, lunar);
  world.injectEnergy(112, { source: 'overworld-test-source' });
  world.insertItem(lunar.id, 'input', 'minecraft:iron_ingot', 1);
  world.startRecipe(lunar.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(56);
  assert.equal(itemTotal(lunar, 'output', 'gtceu:iron_dust'), 1n);
  assert.equal(itemTotal(surface, 'output', 'gtceu:iron_dust'), 0n);
  assert.equal(world.grid.energy, 0n);
  assert.equal(world.sites.get(moon).dimension, 'ad_astra:moon');
});

test('大型机维护仓：暂按每个问题 +10% 能耗、六项停机建模', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  addAssemblerServices(world, machine);
  world.insertItem(machine.id, 'input', 'gtceu:iron_plate', 12);
  world.setCircuitConfig(machine.id, 6);
  world.injectEnergy(3000);
  world.setMaintenanceProblems(machine.id, ['wrench']);
  world.startRecipe(machine.id, 'gtceu:assembler/iron_door');
  assert.equal(machine.process.euPerTick, 16n);
  world.step(100);
  assert.equal(world.grid.energy, 1200n);
  assert.equal(itemTotal(machine, 'output', 'minecraft:iron_door'), 3n);

  world.setMaintenanceProblems(machine.id, []);
  world.startRecipe(machine.id, 'gtceu:assembler/iron_door');
  world.step(1);
  assert.equal(machine.process.progress, 1);
  world.setMaintenanceProblems(machine.id, [...MAINTENANCE_PROBLEMS]);
  world.step(1);
  assert.equal(machine.status, 'maintenance-critical');
  assert.equal(machine.process.progress, 1);
  assert.equal(world.grid.energy, 1184n);
  expectError(
    () => world.startRecipe(machine.id, 'gtceu:assembler/iron_door'),
    'machine-busy',
  );
  world.setMaintenanceProblems(machine.id, MAINTENANCE_PROBLEMS.slice(0, 5));
  world.step(1);
  assert.equal(machine.process.progress, 2);
  assert.equal(world.grid.energy, 1160n);
});

test('输出堵塞完成点叠加六项维护故障时先停机，修复后才交付', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  addAssemblerServices(world, machine);
  world.setCircuitConfig(machine.id, 6);
  world.insertItem(machine.id, 'input', 'gtceu:iron_plate', 6);
  world.injectEnergy(3000);
  world.startRecipe(machine.id, 'gtceu:assembler/iron_door');
  world.step(90);
  world.addItem(itemStorage(machine, 'output').id, 'minecraft:iron_door', 256, { origin: 'pre-filled' });
  world.step(10);
  assert.equal(machine.status, 'output-blocked');
  assert.equal(machine.process.progress, 100);
  assert.equal(itemTotal(machine, 'output', 'minecraft:iron_door'), 256n);
  world.transfer({
    from: itemStorage(machine, 'output').id,
    to: itemStorage(machine, 'input').id,
    kind: 'item',
    key: 'minecraft:iron_door',
    amount: 64,
  });
  world.setMaintenanceProblems(machine.id, [...MAINTENANCE_PROBLEMS]);
  world.step(1);
  assert.equal(machine.status, 'maintenance-critical');
  assert.equal(machine.process.progress, 100);
  assert.equal(itemTotal(machine, 'output', 'minecraft:iron_door'), 192n);
  world.setMaintenanceProblems(machine.id, MAINTENANCE_PROBLEMS.slice(0, 5));
  world.step(1);
  assert.equal(machine.process, null);
  assert.equal(machine.status, 'idle');
  assert.equal(itemTotal(machine, 'output', 'minecraft:iron_door'), 195n);
  assert.equal(world.grid.energy, 1400n);
});

test('超频与维护的纯规则保留口径和待复核边界', () => {
  assert.deepEqual(
    overclockTerms({ duration: 100, euPerTick: 16n, recipeTier: 1, maxTier: 3 }),
    { overclockTier: 0, profile: 'lossy', duration: 100, euPerTick: 16n, subTick: false },
  );
  assert.deepEqual(
    overclockTerms({ duration: 100, euPerTick: 16n, recipeTier: 1, maxTier: 2, ocTier: 1 }),
    { overclockTier: 1, profile: 'lossy', duration: 50, euPerTick: 64n, subTick: false },
  );
  assert.deepEqual(
    overclockTerms({
      duration: 100, euPerTick: 16n, recipeTier: 1, maxTier: 2, lossless: true, ocTier: 1,
    }),
    { overclockTier: 1, profile: 'lossless', duration: 25, euPerTick: 64n, subTick: false },
  );
  const subTick = overclockTerms({
    duration: 3, euPerTick: 16n, recipeTier: 1, maxTier: 2, lossless: true, ocTier: 1,
  });
  assert.equal(subTick.subTick, true);
  assert.equal(subTick.euPerTick, 64n);
  expectError(
    () => overclockTerms({ duration: 100, euPerTick: 16n, recipeTier: 1, maxTier: 1, ocTier: 1 }),
    'overclock-too-high',
  );
  assert.equal(maintenancePowerDemand(16n, ['wrench']), 18n);
  expectError(
    () => maintenancePowerDemand(16n, [...MAINTENANCE_PROBLEMS]),
    'maintenance-critical',
  );
});

test('中途存档恢复后，世界时刻、电网、机器进度与货批均接续', () => {
  const world = makeWorld();
  const site = world.addSite({ name: '存档测试', machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  addGridPower(world, machine);
  world.injectEnergy(200);
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 2);
  world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(10);
  assert.equal(machine.process.progress, 10);
  assert.equal(typeof world.events.find((event) => event.type === 'energyInjected').amount, 'bigint');
  const saved = JSON.parse(JSON.stringify(world.snapshot()));
  const restored = World.restore(saved, catalog);
  assert.equal(restored.tick, 10);
  assert.equal(restored.grid.energy, 180n);
  const restoredMachine = restored.machineView(machine.id);
  assert.equal(restoredMachine.process.progress, 10);
  assert.equal(restoredMachine.status, 'working');
  assert.equal(typeof restored.events.find((event) => event.type === 'energyInjected').amount, 'bigint');
  restored.step(46);
  assert.equal(restoredMachine.process, null);
  assert.equal(itemTotal(restoredMachine, 'output', 'gtceu:iron_dust'), 1n);
  assert.equal(restored.grid.energy, 88n);
  assert.equal(restored.stats.recipesCompleted, 1);
  restored.injectEnergy(1);
  assert.equal(typeof restored.events.at(-1).amount, 'bigint');
  world.step(46);
  assert.equal(world.stats.recipesCompleted, 1);
  assert.equal(world.grid.energy, 88n);
});

test('电池箱：同等级不同容量可混装；输出由电池平均分摊并逐块放电', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  const box = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'output' });
  box.addBattery('gtceu:lv_sodium_battery', { charge: 'full' }); // 80,000
  box.addBattery('gtceu:lv_cadmium_battery', { charge: 'full' }); // 100,000
  box.addBattery('gtceu:lv_lithium_battery', { charge: 'full' }); // 120,000
  box.addBattery('gtceu:lv_cadmium_battery', { charge: 'full' });
  expectError(() => box.addBattery('gtceu:mv_sodium_battery', { charge: 'full' }), 'battery-tier-mismatch');
  expectError(() => box.addBattery('gtceu:lv_lithium_battery', { charge: 'full' }), 'battery-box-full');
  const link = world.linkPower(box.nodeId, machine.energyPorts[0].nodeId);
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
  world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(1);
  assert.equal(machine.process.progress, 1);
  assert.deepEqual(box.batteries.map((battery) => battery.charge.toString()), [
    '159999/2', '199999/2', '239999/2', '199999/2',
  ]);
  expectError(() => box.setMode('input'), 'power-node-linked');
  world.removePowerLink(link.id);
  box.setMode('input');
  assert.equal(box.mode, 'input');
});

test('电池箱输出一直按所有电池均分，直到这一批完成', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  const box = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'output' });
  for (let index = 0; index < 4; index++) box.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });
  world.linkPower(box.nodeId, machine.energyPorts[0].nodeId);
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
  world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(56);
  assert.equal(machine.process, null);
  assert.equal(itemTotal(machine, 'output', 'gtceu:iron_dust'), 1n);
  assert.ok(box.batteries.every((battery) => battery.charge.eq(119972n)));
  assert.equal(box.stats.outputSupplied.toString(), '112');
  assert.equal(world.grid.energy, 0n);
});

test('无导线电池供电可在中途存档恢复后继续，电池电量与连线保持', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  const box = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'output' });
  for (let index = 0; index < 4; index++) box.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });
  world.linkPower(box.nodeId, machine.energyPorts[0].nodeId);
  world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
  world.startRecipe(machine.id, 'gtceu:macerator/macerate_iron_ingot');
  world.step(10);
  assert.ok(box.batteries.every((battery) => battery.charge.eq(119995n)));
  const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())), catalog);
  assert.equal(restored.tick, 10);
  assert.equal(restored.power.links.size, 1);
  assert.equal(restored.power.nodes.size, 2);
  const restoredBox = restored.power.getBatteryBox(box.id);
  assert.ok(restoredBox.batteries.every((battery) => battery.charge.eq(119995n)));
  const restoredMachine = restored.machineView(machine.id);
  assert.equal(restoredMachine.process.progress, 10);
  restored.step(46);
  assert.equal(restoredMachine.process, null);
  assert.equal(itemTotal(restoredMachine, 'output', 'gtceu:iron_dust'), 1n);
  assert.ok(restoredBox.batteries.every((battery) => battery.charge.eq(119972n)));
});

test('电池箱充电均分且每块电池上限 2A；未装电池的槽位不贡献电流', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const source = world.addBatteryBox(site, { tier: 1, slots: 8, mode: 'output' });
  for (let index = 0; index < 8; index++) source.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });
  const target = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'input' });
  target.addBattery('gtceu:lv_lithium_battery', { charge: 'empty' });
  world.linkPower(source.nodeId, target.nodeId);
  world.step(1);
  assert.ok(source.batteries.every((battery) => battery.charge.eq(119992n)));
  assert.equal(target.batteries[0].charge.toString(), '64'); // 2A × 32 EU/t，只有一块电池
  assert.equal(target.stats.inputAccepted.toString(), '64');

  // 反向切到输出需先拆线；重新接线后再验证多块充电均分。
  const link = world.power.nodes.get(source.nodeId).linkId;
  world.removePowerLink(link);
  target.setMode('output');
  assert.equal(target.mode, 'output');
});

test('电池箱四槽满装充电时分摊到所有电池，每块电池可以达到 2A', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 2 });
  const source = world.addBatteryBox(site, { tier: 1, slots: 8, mode: 'output' });
  for (let index = 0; index < 8; index++) source.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });
  const target = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'input' });
  for (let index = 0; index < 4; index++) target.addBattery('gtceu:lv_lithium_battery', { charge: 'empty' });
  world.linkPower(source.nodeId, target.nodeId);
  world.step(1);
  assert.ok(target.batteries.every((battery) => battery.charge.eq(64n)));
  assert.ok(source.batteries.every((battery) => battery.charge.eq(119968n)));
  assert.equal(target.stats.inputAccepted.toString(), '256');
});

test('变压器降压：1 高压 + 5 低压节点，4A↔1A，仅对有需求节点均分', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 5 });
  const box = world.addBatteryBox(site, { tier: 2, slots: 4, mode: 'output' });
  box.addBattery('gtceu:mv_sodium_battery', { charge: 60n });
  const transformer = world.addTransformer(site, {
    definitionId: 'gtceu:lv_transformer_1a',
    mode: 'stepDown',
  });
  assert.equal(transformer.highAmps, 1);
  assert.equal(transformer.lowAmps, 4);
  assert.equal(transformer.nodeIds.lows.length, 5);
  world.linkPower(box.nodeId, transformer.nodeIds.high);
  const machines = [];
  for (let index = 0; index < 3; index++) {
    const machine = world.addMachine(site, 'gtceu:lv_bender');
    world.insertItem(machine.id, 'input', 'minecraft:iron_ingot', 1);
    world.setCircuitConfig(machine.id, 1);
    world.linkPower(transformer.nodeIds.lows[index], machine.energyPorts[0].nodeId);
    world.startRecipe(machine.id, 'gtceu:bender/bend_iron_to_plate');
    machines.push(machine);
  }
  world.step(1);
  // 高压侧 60 EU/t 可转换；3 个有需求低压节点各 20 EU/t，低于其 24 EU/t 需求。
  assert.ok(machines.every((machine) => machine.energyBuffer.eq(20n)));
  assert.ok(machines.every((machine) => machine.process.progress === 0));
  assert.ok(machines.every((machine) => machine.status === 'low-power'));
  assert.equal(box.batteries[0].charge.toString(), '0');
  assert.equal(transformer.stats.converted.toString(), '60');
  expectError(
    () => world.linkPower(transformer.nodeIds.lows[1], machines[0].energyPorts[0].nodeId),
    'power-node-occupied',
  );
  expectError(
    () => world.linkPower(box.nodeId, transformer.nodeIds.lows[4]),
    'power-node-occupied',
  );
  expectError(() => transformer.setMode('stepUp'), 'power-node-linked');
});

test('变压器升压：低压 4A 合成高压 1A，并充入高压电池箱', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 4 });
  const sources = [];
  for (let index = 0; index < 2; index++) {
    const source = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'output' });
    for (let battery = 0; battery < 4; battery++) {
      source.addBattery('gtceu:lv_lithium_battery', { charge: 'full' });
    }
    sources.push(source);
  }
  const transformer = world.addTransformer(site, {
    definitionId: 'gtceu:lv_transformer_1a',
    mode: 'stepUp',
  });
  const target = world.addBatteryBox(site, { tier: 2, slots: 4, mode: 'input' });
  target.addBattery('gtceu:mv_sodium_battery', { charge: 'empty' });
  world.linkPower(sources[0].nodeId, transformer.nodeIds.lows[0]);
  world.linkPower(sources[1].nodeId, transformer.nodeIds.lows[1]);
  world.linkPower(transformer.nodeIds.high, target.nodeId);
  world.step(1);
  assert.ok(sources.every((source) => source.batteries.every((battery) => battery.charge.eq(119984n))));
  assert.equal(target.batteries[0].charge.toString(), '128'); // 1A × 128 EU/t
  assert.equal(transformer.stats.converted.toString(), '128');
});

test('无导线连接要求输出对输入、同电压、一节点一线；非法连接不改状态', () => {
  const world = makeWorld();
  const site = world.addSite({ machineCapacity: 3 });
  const a = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'output' });
  const b = world.addBatteryBox(site, { tier: 1, slots: 4, mode: 'input' });
  const c = world.addBatteryBox(site, { tier: 2, slots: 4, mode: 'input' });
  expectError(() => world.linkPower(b.nodeId, a.nodeId), 'power-direction');
  assert.equal(world.power.links.size, 0);
  const link = world.linkPower(a.nodeId, b.nodeId);
  assert.equal(world.power.links.size, 1);
  expectError(() => world.linkPower(a.nodeId, c.nodeId), 'power-node-occupied');
  world.removePowerLink(link.id);
  expectError(() => world.linkPower(a.nodeId, c.nodeId), 'voltage-mismatch');
  // 输入盒翻成输出模式后，才可以作为起点连接。
  b.setMode('output');
  expectError(() => world.linkPower(a.nodeId, b.nodeId), 'power-direction');
  // 无导线直连只能发生在同一地点内。
  const otherSite = world.addSite({ machineCapacity: 1 });
  const farMachine = world.addMachine(otherSite, 'gtceu:lv_macerator');
  expectError(() => world.linkPower(a.nodeId, farMachine.energyPorts[0].nodeId), 'power-site-mismatch');
  assert.equal(world.power.nodes.get(a.nodeId).linkId, null);
  assert.equal(world.power.nodes.get(farMachine.energyPorts[0].nodeId).linkId, null);
  assert.equal(world.power.links.size, 0);
});

test('中央手工合成：每刻一件、排队；工具已由输入移除', () => {
  const world = makeWorld({ laborFees: FEES });
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:lv_macerator');
  const source = itemStorage(machine, 'input');
  const destination = itemStorage(machine, 'output');
  world.addItem(source.id, 'minecraft:oak_log', 2);
  const first = world.queueHandcraft('minecraft:oak_planks', { from: source.id, to: destination.id });
  const second = world.queueHandcraft('minecraft:oak_planks', { from: source.id, to: destination.id });
  assert.equal(world.labor.craftQueue.length, 2);
  world.step(1);
  assert.equal(first.status, 'done');
  assert.equal(second.status, 'queued');
  assert.equal(source.count('minecraft:oak_log'), 1n);
  assert.equal(destination.count('minecraft:oak_planks'), 4n);
  assert.equal(first.fee, 5n);
  assert.equal(world.labor.stats.craftsDone, 1);
  // 存档时队列里还有一张单，恢复后仍按原顺序执行。
  const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())), catalog);
  assert.equal(restored.labor.craftQueue.length, 1);
  restored.step(1);
  assert.equal(restored.labor.stats.craftsDone, 2);
  assert.equal(restored.labor.stats.feesDue, 10n);
  assert.equal(restored.storages.get(destination.id).count('minecraft:oak_planks'), 8n);

  const toolWorld = makeWorld({ laborFees: FEES });
  const toolSite = toolWorld.addSite({ machineCapacity: 1 });
  const assembler = toolWorld.addMachine(toolSite, 'gtceu:large_assembler');
  toolWorld.addPart(assembler.id, { kind: 'item_input_bus', tier: 1 });
  toolWorld.addPart(assembler.id, { kind: 'item_output_bus', tier: 1 });
  const from = itemStorage(assembler, 'input');
  const to = itemStorage(assembler, 'output');
  toolWorld.addItem(from.id, 'minecraft:acacia_log', 1);
  const recipe = catalog.handcraft('gtceu:shaped/acacia_planks_saw');
  assert.deepEqual(recipe.strippedTools, ['forge:tools/saws']);
  assert.ok(!toolWorld.catalog.handcraft(recipe.id).inputs.some((input) => input.matchIds.some((id) => id.includes('saw'))));
  const job = toolWorld.queueHandcraft(recipe.id, { from: from.id, to: to.id });
  toolWorld.step(1);
  assert.equal(job.status, 'done');
  assert.equal(to.count('minecraft:acacia_planks'), 6n);
  const event = toolWorld.events.find((entry) => entry.type === 'handcraftCompleted');
  assert.deepEqual(event.strippedTools, ['forge:tools/saws']);
});

test('手工与维修各占每刻一次；一次维修修完该机全部问题，问题越多费用越高', () => {
  const world = makeWorld({ laborFees: FEES });
  const site = world.addSite({ machineCapacity: 1 });
  const machine = world.addMachine(site, 'gtceu:large_assembler');
  world.addPart(machine.id, { kind: 'item_input_bus', tier: 1 });
  world.addPart(machine.id, { kind: 'item_output_bus', tier: 1 });
  world.addPart(machine.id, { kind: 'maintenance_hatch' });
  const source = itemStorage(machine, 'input');
  const destination = itemStorage(machine, 'output');
  world.addItem(source.id, 'minecraft:oak_log', 1);
  world.setMaintenanceProblems(machine.id, ['wrench', 'hammer']);
  const craft = world.queueHandcraft('minecraft:oak_planks', { from: source.id, to: destination.id });
  const repair = world.queueRepair(machine.id);
  expectError(() => world.queueRepair(machine.id), 'repair-already-queued');
  world.step(1);
  assert.equal(craft.status, 'done');
  assert.equal(repair.status, 'done');
  assert.deepEqual(machine.maintenance.problems, []);
  assert.equal(craft.fee, 5n);
  assert.equal(repair.fee, 26n); // 20 + 2 × 3
  assert.equal(world.labor.stats.craftsDone, 1);
  assert.equal(world.labor.stats.repairsDone, 1);
  assert.equal(world.labor.stats.feesDue, 31n);
  assert.ok(eventTypes(world).includes('maintenanceRepaired'));
  expectError(() => world.queueRepair(machine.id), 'no-maintenance-problems');

  world.setMaintenanceProblems(machine.id, ['hammer']);
  const cheaper = world.queueRepair(machine.id);
  world.step(1);
  assert.equal(cheaper.fee, 23n);
  assert.equal(world.labor.stats.feesDue, 54n);
  const before = { ...world.labor.fees };
  expectError(
    () => world.labor.setFees({ handcraftFee: 99n, repairBaseFee: -1n }),
    'invalid-number',
  );
  assert.deepEqual(world.labor.fees, before);
});

test('管道：地皮距离计算成本，逐刻把物品和流体送到输入端并保留货批来源', () => {
  const world = makeWorld();
  const siteA = world.addSite({ name: 'A', machineCapacity: 1, plotX: 0, plotZ: 0 });
  const siteB = world.addSite({ name: 'B', machineCapacity: 1, plotX: 2, plotZ: 1 });
  assert.equal(world.sites.get(siteA).plotSize, 16);
  const source = world.addContainer(siteA, { kind: 'item', slots: 4, label: '物品箱 A' });
  const target = world.addContainer(siteB, { kind: 'item', slots: 4, label: '物品箱 B' });
  const fluidSource = world.addContainer(siteA, { kind: 'fluid', capacity: 16000n, label: '流体罐 A' });
  const fluidTarget = world.addContainer(siteB, { kind: 'fluid', capacity: 16000n, label: '流体罐 B' });
  const lot = world.addItem(source.id, 'minecraft:iron_ingot', 10, { origin: '初始来料' });
  world.addFluid(fluidSource.id, 'gtceu:tin', 500n);
  const quote = world.pipeQuote(source.id, target.id);
  // 100 初始 + 40 同地皮 + 60 × (|2-0|+|1-0|) = 320
  assert.equal(PIPE_PRICING.initial, 100n);
  assert.equal(quote.boundaries, 3);
  assert.equal(quote.cost, 320n);
  const itemPipe = world.addPipe(source.id, target.id);
  const fluidPipe = world.addPipe(fluidSource.id, fluidTarget.id);
  assert.equal(itemPipe.cost, 320n);
  assert.equal(world.pipes.size, 2);
  world.step(1);
  assert.equal(source.total('item'), 0n);
  assert.equal(target.count('minecraft:iron_ingot'), 10n);
  const arrived = target.lots[0];
  assert.equal(arrived.origin, '初始来料');
  assert.equal(arrived.via[0].lotId, lot.id);
  assert.equal(arrived.via[0].storage, source.id);
  assert.equal(fluidSource.total('fluid'), 0n);
  assert.equal(fluidTarget.count('gtceu:tin'), 500n);
  // 目标装满后管道不丢货；来源剩余留在来源处。
  const big = world.addContainer(siteA, { kind: 'item', slots: 2, label: '大堆来源' });
  const small = world.addContainer(siteB, { kind: 'item', slots: 1, label: '小仓' });
  world.addItem(big.id, 'minecraft:iron_door', 64);
  world.addItem(big.id, 'minecraft:oak_log', 16);
  world.addPipe(big.id, small.id);
  world.step(1);
  assert.equal(small.count('minecraft:iron_door'), 64n);
  assert.equal(small.count('minecraft:oak_log'), 0n);
  assert.equal(big.count('minecraft:oak_log'), 16n);
  const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())), catalog);
  assert.equal(restored.pipes.size, 3);
  assert.equal(restored.storages.get(small.id).count('minecraft:iron_door'), 64n);
});

test('管道端点：只允许输出到输入、同物态同维度；一端一管且不能成环', () => {
  const world = makeWorld();
  const site = world.addSite({ name: '同地皮', machineCapacity: 0, plotX: 0, plotZ: 0 });
  const a = world.addContainer(site, { kind: 'item', slots: 4, label: 'A' });
  const b = world.addContainer(site, { kind: 'item', slots: 4, label: 'B' });
  const c = world.addContainer(site, { kind: 'item', slots: 4, label: 'C' });
  const tank = world.addContainer(site, { kind: 'fluid', capacity: 16000n, label: '流体罐' });
  expectError(() => world.addPipe(a.id, tank.id), 'pipe-kind-mismatch');
  expectError(() => world.addPipe(a.id, a.id), 'bad-pipe');
  const ab = world.addPipe(a.id, b.id);
  assert.equal(ab.boundaries, 0);
  assert.equal(ab.cost, PIPE_PRICING.initial + PIPE_PRICING.withinPlot);
  expectError(() => world.addPipe(a.id, c.id), 'pipe-output-occupied');
  expectError(() => world.addPipe(c.id, b.id), 'pipe-input-occupied');
  expectError(() => world.addPipe(b.id, a.id), 'pipe-cycle');
  const input = world.addContainer(site, { kind: 'item', slots: 4, label: '只输入', role: 'input' });
  const output = world.addContainer(site, { kind: 'item', slots: 4, label: '只输出', role: 'output' });
  expectError(() => world.addPipe(input.id, c.id), 'bad-pipe-endpoint');
  expectError(() => world.addPipe(c.id, output.id), 'bad-pipe-endpoint');
  const otherDimension = world.addSite({ name: '下界', dimension: 'minecraft:the_nether', machineCapacity: 0, plotX: 0, plotZ: 0 });
  const otherContainer = world.addContainer(otherDimension, { kind: 'item', slots: 2, label: '下界箱' });
  expectError(() => world.addPipe(c.id, otherContainer.id), 'pipe-dimension-mismatch');
  const noPlot = world.addSite({ name: '无坐标', machineCapacity: 0 });
  const untracked = world.addContainer(noPlot, { kind: 'item', slots: 4, label: '无地皮箱' });
  expectError(() => world.addPipe(c.id, untracked.id), 'plot-required');
});

test('物流节点来自真实储存格：容器双向、输入/输出仓单向；失败的机器组装回滚节点', () => {
  const world = makeWorld();
  const site = world.addSite({ name: '节点地皮', machineCapacity: 2, plotX: 0, plotZ: 0 });
  const box = world.addContainer(site, { kind: 'item', slots: 4, label: '节点箱' });
  assert.deepEqual([...world.logisticsNodes.values()].map((node) => node.id).sort(),
    [`${box.id}:in`, `${box.id}:out`]);
  assert.equal(world.logisticsNodeFor(box.id, 'output').direction, 'output');
  assert.equal(world.logisticsNodeFor(box.id, 'input').direction, 'input');
  const before = {
    storages: world.storages.size,
    nodes: world.logisticsNodes.size,
    powerNodes: world.power.nodes.size,
  };
  // 第一个仓室已创建储存器；第二个仓室非法导致整台大型机回滚，不能留下幽灵节点或储存器。
  expectError(
    () => world.addMachine(site, 'gtceu:large_assembler', {
      parts: [{ kind: 'item_input_bus', tier: 1 }, { kind: 'parallel_control', tier: 99 }],
    }),
    'bad-part',
  );
  assert.equal(world.storages.size, before.storages);
  assert.equal(world.logisticsNodes.size, before.nodes);
  assert.equal(world.power.nodes.size, before.powerNodes);
  assert.equal(world.sites.get(site).machineIds.length, 0);

  const machine = world.addMachine(site, 'gtceu:large_assembler', {
    parts: [{ kind: 'item_input_bus', tier: 1 }, { kind: 'item_output_bus', tier: 1 }],
  });
  const input = world.storages.get(machine.inputStorageIds[0]);
  const output = world.storages.get(machine.outputStorageIds[0]);
  assert.ok(world.logisticsNodes.has(`${input.id}:in`));
  assert.equal(world.logisticsNodes.has(`${input.id}:out`), false);
  assert.ok(world.logisticsNodes.has(`${output.id}:out`));
  assert.equal(world.logisticsNodes.has(`${output.id}:in`), false);
  expectError(() => world.logisticsNodeFor(input.id, 'output'), 'no-logistics-node');
  const linked = world.addPipe(box.id, input.id);
  assert.equal(linked.toNodeId, `${input.id}:in`);
  const inputPart = machine.parts.find((part) => part.kind === 'item_input_bus');
  world.removePart(machine.id, inputPart.id);
  assert.equal(world.pipes.size, 0);
  assert.equal(world.storages.has(input.id), false);
  assert.equal(world.logisticsNodes.has(`${input.id}:in`), false);
  assert.ok(world.logisticsNodes.has(`${output.id}:out`));
  const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())), catalog);
  assert.equal(restored.logisticsNodes.size, world.logisticsNodes.size);
  assert.ok(restored.logisticsNodes.has(`${output.id}:out`));
  assert.equal(restored.pipes.size, 0);
});

test('管道黑白名单过滤：黑名单拦截、白名单只放行；空名单、流体、校验与存档恢复', () => {
  const world = makeWorld();
  const site = world.addSite({ name: '过滤地皮', machineCapacity: 0, plotX: 0, plotZ: 0 });
  const source = world.addContainer(site, { kind: 'item', slots: 8, label: '过滤源' });
  const target = world.addContainer(site, { kind: 'item', slots: 8, label: '过滤目标' });
  world.addItem(source.id, 'minecraft:iron_ingot', 10);
  world.addItem(source.id, 'minecraft:oak_log', 5);
  world.addItem(source.id, 'gtceu:iron_plate', 3);
  const pipe = world.addPipe(source.id, target.id);
  assert.deepEqual(pipe.filter, { mode: 'all', keys: [] });
  assert.equal(world.pipeAllows(pipe, 'minecraft:iron_ingot'), true);

  // 黑名单拦截橡木原木，其他物品照常通过。
  world.setPipeFilter(pipe.id, { mode: 'blacklist', keys: ['minecraft:oak_log', ' minecraft:oak_log '] });
  assert.deepEqual(world.pipes.get(pipe.id).filter, { mode: 'blacklist', keys: ['minecraft:oak_log'] });
  assert.equal(world.pipeAllows(pipe, 'minecraft:oak_log'), false);
  assert.equal(world.pipeAllows(pipe, 'minecraft:iron_ingot'), true);
  world.step(1);
  assert.equal(target.count('minecraft:iron_ingot'), 10n);
  assert.equal(target.count('gtceu:iron_plate'), 3n);
  assert.equal(target.count('minecraft:oak_log'), 0n);
  assert.equal(source.count('minecraft:oak_log'), 5n);
  assert.equal(source.total('item'), 5n);

  // 改成只放行铁锭的白名单：只剩橡木原木的来源不能送出任何东西。
  world.setPipeFilter(pipe.id, { mode: 'whitelist', keys: ['minecraft:iron_ingot'] });
  world.step(1);
  assert.equal(source.count('minecraft:oak_log'), 5n);
  assert.equal(target.count('minecraft:oak_log'), 0n);
  // 改成只放行橡木原木的白名单：剩余原木通过。
  world.setPipeFilter(pipe.id, { mode: 'whitelist', keys: ['minecraft:oak_log'] });
  world.step(1);
  assert.equal(source.count('minecraft:oak_log'), 0n);
  assert.equal(target.count('minecraft:oak_log'), 5n);
  // 不限制模式清空名单；off 是 all 的别名。
  world.setPipeFilter(pipe.id, { mode: 'off', keys: ['minecraft:iron_ingot'] });
  assert.deepEqual(world.pipes.get(pipe.id).filter, { mode: 'all', keys: [] });

  // 空白名单拦截全部；空黑名单放行全部。
  const a = world.addContainer(site, { kind: 'item', slots: 4, label: '空名单源' });
  const b = world.addContainer(site, { kind: 'item', slots: 4, label: '空名单目标' });
  world.addItem(a.id, 'minecraft:iron_ingot', 7);
  const emptyPipe = world.addPipe(a.id, b.id);
  world.setPipeFilter(emptyPipe.id, { mode: 'whitelist', keys: [] });
  world.step(1);
  assert.equal(a.count('minecraft:iron_ingot'), 7n);
  assert.equal(b.total('item'), 0n);
  world.setPipeFilter(emptyPipe.id, { mode: 'blacklist', keys: [] });
  world.step(1);
  assert.equal(a.total('item'), 0n);
  assert.equal(b.count('minecraft:iron_ingot'), 7n);

  // 流体管道同样按 key 过滤，且被拦截时留在来源。
  const fluidSource = world.addContainer(site, { kind: 'fluid', capacity: 16000n, label: '流体过滤源' });
  const fluidTarget = world.addContainer(site, { kind: 'fluid', capacity: 16000n, label: '流体过滤目标' });
  world.addFluid(fluidSource.id, 'gtceu:tin', 500n);
  const fluidPipe = world.addPipe(fluidSource.id, fluidTarget.id);
  world.setPipeFilter(fluidPipe.id, { mode: 'blacklist', keys: ['gtceu:tin'] });
  world.step(1);
  assert.equal(fluidSource.count('gtceu:tin'), 500n);
  assert.equal(fluidTarget.count('gtceu:tin'), 0n);
  world.setPipeFilter(fluidPipe.id, { mode: 'whitelist', keys: ['gtceu:tin'] });
  world.step(1);
  assert.equal(fluidSource.count('gtceu:tin'), 0n);
  assert.equal(fluidTarget.count('gtceu:tin'), 500n);

  // 校验：未知管道、非法模式、非数组名单、空白项。
  expectError(() => world.setPipeFilter('pipe-999', { mode: 'all' }), 'unknown-pipe');
  expectError(() => world.setPipeFilter(pipe.id, { mode: 'fuzzy', keys: [] }), 'bad-pipe-filter');
  expectError(() => world.setPipeFilter(pipe.id, { mode: 'blacklist', keys: 'minecraft:iron_ingot' }), 'bad-pipe-filter');
  expectError(() => world.setPipeFilter(pipe.id, { mode: 'blacklist', keys: ['   '] }), 'bad-pipe-filter');

  // 存档保留过滤；缺过滤字段的旧管道按“不限制”恢复。
  world.setPipeFilter(pipe.id, { mode: 'blacklist', keys: ['minecraft:oak_log'] });
  const restored = World.restore(JSON.parse(JSON.stringify(world.snapshot())), catalog);
  assert.deepEqual(restored.pipes.get(pipe.id).filter, { mode: 'blacklist', keys: ['minecraft:oak_log'] });
  const legacySnapshot = JSON.parse(JSON.stringify(world.snapshot()));
  delete legacySnapshot.pipes[0].filter;
  const legacyRestored = World.restore(legacySnapshot, catalog);
  assert.deepEqual(legacyRestored.pipes.get(pipe.id).filter, { mode: 'all', keys: [] });
});
