'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Game, Catalog, WorldError } = require('../src/index.js');

const catalog = Catalog.loadDefault();

function expectError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof WorldError, `应为 WorldError，实际为 ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

let sequence = 0;
function call(game, token, type, payload = {}, economicPersonId = null, requestId = `req-${++sequence}`) {
  const request = { requestId, type, payload };
  if (economicPersonId) request.economicPersonId = economicPersonId;
  return game.execute(token, request);
}

function login(game, name) {
  const operator = game.registerOperator({ name, password: 'pass1234' });
  const session = game.loginOperator({ name, password: 'pass1234' });
  return { operator, token: session.token };
}

function bootstrap(name = '测试操作者', company = `${name}的公司`) {
  const game = new Game({ catalog });
  const { operator, token } = login(game, name);
  const created = call(game, token, 'economic_person.register', { name: `${name}的经济人` });
  assert.equal(created.status, 'applied');
  const epId = created.data.economicPerson.id;
  const registered = call(game, token, 'company.register', { name: company }, epId);
  assert.equal(registered.status, 'applied');
  return {
    game,
    token,
    operator,
    epId,
    apiKey: created.data.apiKey,
    companyId: registered.data.company.id,
    starter: registered.data.starter,
  };
}

function viewOf(ctx) {
  return ctx.game.view(ctx.token, { economicPersonId: ctx.epId, companyId: ctx.companyId });
}

function deploy(ctx, itemId, siteId = ctx.starter.siteId, storageId = ctx.starter.boxId) {
  const result = call(ctx.game, ctx.token, 'equipment.deploy', { siteId, storageId, itemId }, ctx.epId);
  assert.equal(result.status, 'applied', JSON.stringify(result.error));
  return result.data.deployed;
}

test('新局空白但有 25 块 16×16 地皮；注册公司才送一块地皮和启动箱，没有摆好的机器', () => {
  const game = new Game({ catalog });
  const { operator, token } = login(game, '甲');
  assert.equal(operator.id, 'operator-1');
  let view = game.view(token);
  assert.equal(view.operator.name, '甲');
  assert.equal(view.economicPersons.length, 0);
  assert.equal(view.companies.length, 0);
  assert.equal(view.sites.length, 0);
  assert.equal(view.machines.length, 0);
  assert.equal(view.storages.length, 0);
  assert.equal(view.plots.length, 25);
  assert.equal(new Set(view.plots.map((plot) => `${plot.x},${plot.z}`)).size, 25);
  assert.ok(view.plots.every((plot) => plot.size === 16 && plot.ownerCompanyId === null));
  const noPerson = call(game, token, 'company.register', { name: '空壳公司' });
  assert.equal(noPerson.status, 'rejected');
  assert.equal(noPerson.error.code, 'no-economic-person');
  expectError(() => game.registerOperator({ name: '甲', password: 'pass1234' }), 'operator-exists');
  expectError(() => game.loginOperator({ name: '甲', password: 'wrong' }), 'bad-credentials');

  const ep = call(game, token, 'economic_person.register', { name: '甲的经济人' }).data.economicPerson.id;
  const registered = call(game, token, 'company.register', { name: '甲的公司' }, ep);
  assert.equal(registered.status, 'applied');
  assert.ok(registered.data.starter.boxId);
  view = game.view(token, { economicPersonId: ep, companyId: registered.data.company.id });
  assert.equal(view.sites.length, 1);
  assert.equal(view.sites[0].plotX, 0);
  assert.equal(view.sites[0].plotZ, 0);
  assert.equal(view.storages.length, 1);
  assert.match(view.storages[0].label, /启动箱/);
  assert.equal(view.machines.length, 0);
  assert.equal(view.power.batteryBoxes.length, 0);
  assert.equal(view.cash, '10000');
  const items = Object.fromEntries(view.storages[0].contents.map((entry) => [entry.key, entry.amount]));
  assert.equal(items['minecraft:iron_ingot'], '64');
  assert.equal(items['minecraft:oak_log'], '16');
  assert.equal(items['gtceu:lv_bender'], '1');
  assert.equal(items['gtceu:lv_battery_buffer_4x'], '4');
  assert.equal(items['gtceu:large_assembler'], '1');
  const claimedPlot = view.plots.find((plot) => plot.id === view.sites[0].id);
  assert.equal(claimedPlot.ownerCompanyId, registered.data.company.id);
});

test('自然操作者只负责代表：无授权不能行动；经济人可被多个操作者代表也可自己认证', () => {
  const game = new Game({ catalog });
  const { operator: alice, token: a } = login(game, '甲');
  const { operator: bob, token: b } = login(game, '乙');
  const created = call(game, a, 'economic_person.register', { name: '共同经济人' });
  assert.equal(created.status, 'applied');
  const ep = created.data.economicPerson.id;
  assert.ok(created.data.apiKey.length >= 20);
  assert.equal(game.identity.activeAuthority(alice.id, ep).status, 'active');
  assert.equal(game.identity.activeAuthority(bob.id, ep), undefined);
  expectError(() => game.view(b, { economicPersonId: ep }), 'no-authority');
  const denied = call(game, b, 'company.register', { name: '越权公司' }, ep);
  assert.equal(denied.status, 'rejected');
  assert.equal(denied.error.code, 'no-authority');

  const company = call(game, a, 'company.register', { name: '合法公司' }, ep);
  assert.equal(company.status, 'applied');
  const view = game.view(a, { economicPersonId: ep });
  assert.equal(view.companies.length, 1);
  assert.equal(view.sites.length, 1);
  const grant = call(game, a, 'authority.grant', { targetOperatorId: bob.id, economicPersonId: ep });
  assert.equal(grant.status, 'applied');
  assert.equal(game.view(b, { economicPersonId: ep }).sites.length, 1);

  const direct = game.loginEconomicPerson({ economicPersonId: ep, apiKey: created.data.apiKey });
  const directView = game.view(direct.token);
  assert.equal(directView.authType, 'economic_person');
  assert.equal(directView.operator, null);
  assert.equal(directView.companies.length, 1);
  const timeDenied = call(game, direct.token, 'time.advance', { ticks: 1 });
  assert.equal(timeDenied.status, 'rejected');
  assert.equal(timeDenied.error.code, 'operator-required');
  expectError(() => game.loginEconomicPerson({ economicPersonId: ep, apiKey: 'bad-key' }), 'bad-credentials');
});

test('公司资产隔离与地皮：取得第二块地皮后归同一公司；其他经济人不能操作', () => {
  const ctx = bootstrap('资产人');
  let view = viewOf(ctx);
  const home = view.sites[0];
  const adjacent = view.plots.find((plot) => plot.x === 1 && plot.z === 0);

  const otherPerson = call(ctx.game, ctx.token, 'economic_person.register', { name: '另一个经济人' });
  const otherEp = otherPerson.data.economicPerson.id;
  const foreign = call(ctx.game, ctx.token, 'plot.claim', { siteId: adjacent.id, companyId: ctx.companyId }, otherEp);
  assert.equal(foreign.status, 'rejected');
  assert.equal(foreign.error.code, 'no-company-control');
  const claim = call(ctx.game, ctx.token, 'plot.claim', { siteId: adjacent.id, companyId: ctx.companyId }, ctx.epId);
  assert.equal(claim.status, 'applied');
  view = viewOf(ctx);
  assert.equal(view.sites.length, 2);
  assert.equal(view.plots.find((plot) => plot.id === adjacent.id).ownerCompanyId, ctx.companyId);
  // 邻块地上可以部署自己的设备；其他经济人没有公司，不能动这里的资产。
  const deployed = deploy(ctx, 'gtceu:lv_macerator', adjacent.id);
  assert.equal(deployed.kind, 'machine');

  const otherCompany = call(ctx.game, ctx.token, 'company.register', { name: '其他公司' }, otherEp);
  assert.equal(otherCompany.status, 'applied');
  const otherCtx = { ...ctx, epId: otherEp, companyId: otherCompany.data.company.id };
  const denied = call(ctx.game, ctx.token, 'storage.transfer', {
    from: ctx.starter.boxId, to: otherCompany.data.starter.boxId, kind: 'item', key: 'minecraft:iron_ingot', amount: 1,
  }, otherEp);
  assert.equal(denied.status, 'rejected');
  assert.equal(denied.error.code, 'no-company-control');
  assert.notEqual(otherCtx.companyId, ctx.companyId);
});

test('启动箱里的设备套件可部署为小机器、大机器和满电电池箱；部署后减少物品', () => {
  const ctx = bootstrap('部署人');
  let view = viewOf(ctx);
  const box = view.storages.find((entry) => entry.id === ctx.starter.boxId);
  const before = Object.fromEntries(box.contents.map((entry) => [entry.key, BigInt(entry.amount)]));
  const bender = deploy(ctx, 'gtceu:lv_bender');
  const large = deploy(ctx, 'gtceu:large_assembler');
  const batteryBox = deploy(ctx, 'gtceu:lv_battery_buffer_4x');
  assert.equal(bender.kind, 'machine');
  assert.equal(large.kind, 'machine');
  assert.equal(batteryBox.kind, 'battery_box');
  view = viewOf(ctx);
  assert.equal(view.machines.length, 2);
  const benderNow = view.machines.find((machine) => machine.id === bender.id);
  const largeNow = view.machines.find((machine) => machine.id === large.id);
  assert.equal(benderNow.kind, 'singleblock');
  assert.equal(largeNow.kind, 'multiblock');
  assert.equal(largeNow.maintenance.hasHatch, true);
  assert.equal(largeNow.inputStorages.length, 1);
  assert.equal(largeNow.outputStorages.length, 1);
  assert.equal(largeNow.ports.length, 1);
  assert.equal(benderNow.inputStorages[0].facilityKind, 'singleblock');
  assert.equal(benderNow.inputStorages[0].facilityId, bender.id);
  assert.equal(benderNow.inputStorages[0].compartment, '内置物品输入格');
  assert.equal(benderNow.outputStorages[0].compartment, '内置物品输出格');
  assert.equal(benderNow.inputStorages[0].nodes.input, `${benderNow.inputStorages[0].id}:in`);
  assert.equal(benderNow.inputStorages[0].nodes.output, null);
  assert.equal(largeNow.inputStorages[0].compartment, 'LV输入总线 #1');
  assert.equal(largeNow.outputStorages[0].compartment, 'LV输出总线 #1');
  assert.ok(largeNow.parts.some((part) => part.label === 'LV输入总线 #1' && part.storageIds.length === 1));
  assert.ok(largeNow.parts.some((part) => part.label === 'LV输出总线 #1'));
  assert.ok(view.logisticsNodes.some((node) => node.id === `${benderNow.inputStorages[0].id}:in`
    && node.facilityId === bender.id && node.facilityKind === 'singleblock' && node.direction === 'input'));
  assert.ok(view.logisticsNodes.some((node) => node.id === `${largeNow.outputStorages[0].id}:out`
    && node.facilityId === large.id && node.facilityKind === 'multiblock' && node.direction === 'output'));
  assert.equal(view.power.batteryBoxes.length, 1);
  assert.equal(view.power.batteryBoxes[0].batteries.length, 4);
  assert.ok(view.power.batteryBoxes[0].batteries.every((battery) => battery.charge === battery.capacity));
  const boxNow = view.storages.find((entry) => entry.id === ctx.starter.boxId);
  const after = Object.fromEntries(boxNow.contents.map((entry) => [entry.key, BigInt(entry.amount)]));
  assert.equal(after['gtceu:lv_bender'] ?? 0n, before['gtceu:lv_bender'] - 1n);
  assert.equal(after['gtceu:large_assembler'] ?? 0n, before['gtceu:large_assembler'] - 1n);
  assert.equal(after['gtceu:lv_battery_buffer_4x'] ?? 0n, before['gtceu:lv_battery_buffer_4x'] - 1n);
  const plot = view.plots.find((entry) => entry.id === ctx.starter.siteId);
  assert.equal(plot.counts.boxes, 1);
  assert.equal(plot.counts.smallMachines, 1);
  assert.equal(plot.counts.largeMachines, 1);
  assert.equal(plot.counts.energyDevices, 1);
});

test('地皮视图以设施为归属：节点对应真实储存格；失败部署不消耗套件也不留幽灵节点', () => {
  const ctx = bootstrap('节点人');
  let view = viewOf(ctx);
  const box = view.storages.find((entry) => entry.id === ctx.starter.boxId);
  assert.equal(box.facilityKind, 'container');
  assert.equal(box.facilityId, box.id);
  assert.equal(box.compartment, box.label);
  assert.match(box.locationLabel, /^地皮 \(0, 0\)/);
  assert.deepEqual(box.nodes, { input: `${box.id}:in`, output: `${box.id}:out` });
  assert.equal(view.logisticsNodes.length, 2);
  assert.deepEqual(view.logisticsNodes.map((node) => node.direction).sort(), ['input', 'output']);

  const bender = deploy(ctx, 'gtceu:lv_bender');
  view = viewOf(ctx);
  const nodesBefore = view.logisticsNodes.length;
  const assemblerBefore = view.storages.find((entry) => entry.id === ctx.starter.boxId)
    .contents.find((entry) => entry.key === 'gtceu:lv_assembler').amount;
  const site = ctx.game.world.sites.get(ctx.starter.siteId);
  site.machineCapacity = site.machineIds.length;
  const rejected = call(ctx.game, ctx.token, 'equipment.deploy', {
    siteId: ctx.starter.siteId, storageId: ctx.starter.boxId, itemId: 'gtceu:lv_assembler',
  }, ctx.epId);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.error.code, 'site-full');
  view = viewOf(ctx);
  assert.equal(view.machines.length, 1);
  assert.equal(view.machines[0].id, bender.id);
  assert.equal(view.storages.find((entry) => entry.id === ctx.starter.boxId)
    .contents.find((entry) => entry.key === 'gtceu:lv_assembler').amount, assemblerBefore);
  assert.equal(view.logisticsNodes.length, nodesBefore);
  assert.equal(ctx.game.world.logisticsNodes.size, view.logisticsNodes.length);
  assert.ok(!view.logisticsNodes.some((node) => node.facilityKind === 'multiblock'));
});

test('仓储的管道连接：输出→输入，按地皮距离收费，逐刻自动送料并让生产链启动', () => {
  const ctx = bootstrap('管道人');
  const bender = deploy(ctx, 'gtceu:lv_bender');
  const assembler = deploy(ctx, 'gtceu:lv_assembler');
  const boxA = deploy(ctx, 'gtceu:lv_battery_buffer_4x');
  const boxB = deploy(ctx, 'gtceu:lv_battery_buffer_4x');
  let view = viewOf(ctx);
  const benderNow = view.machines.find((machine) => machine.id === bender.id);
  const assemblerNow = view.machines.find((machine) => machine.id === assembler.id);
  const powerA = view.power.batteryBoxes.find((entry) => entry.id === boxA.id);
  const powerB = view.power.batteryBoxes.find((entry) => entry.id === boxB.id);
  assert.equal(call(ctx.game, ctx.token, 'power.link', {
    fromNodeId: powerA.nodeId, toNodeId: benderNow.ports[0].nodeId,
  }, ctx.epId).status, 'applied');
  assert.equal(call(ctx.game, ctx.token, 'power.link', {
    fromNodeId: powerB.nodeId, toNodeId: assemblerNow.ports[0].nodeId,
  }, ctx.epId).status, 'applied');

  const pipe1 = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: ctx.starter.boxId,
    toStorageId: benderNow.inputStorages[0].id,
  }, ctx.epId);
  assert.equal(pipe1.status, 'applied');
  assert.equal(pipe1.data.pipe.cost, '140'); // 100 + 40 + 60×0
  assert.equal(pipe1.data.pipe.fromNodeId, `${ctx.starter.boxId}:out`);
  assert.equal(pipe1.data.pipe.toNodeId, `${benderNow.inputStorages[0].id}:in`);
  assert.equal(pipe1.data.cash, '9860');
  const pipe2 = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: benderNow.outputStorages[0].id,
    toStorageId: assemblerNow.inputStorages[0].id,
  }, ctx.epId);
  assert.equal(pipe2.status, 'applied');
  assert.equal(pipe2.data.pipe.cost, '140');
  // 同一个输出端不能接两条管道，同一个输入端也不能。
  const blockedOutput = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: ctx.starter.boxId,
    toStorageId: assemblerNow.inputStorages[0].id,
  }, ctx.epId);
  assert.equal(blockedOutput.status, 'rejected');
  assert.equal(blockedOutput.error.code, 'pipe-output-occupied');
  const blockedInput = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: assemblerNow.outputStorages[0].id,
    toStorageId: assemblerNow.inputStorages[0].id,
  }, ctx.epId);
  assert.equal(blockedInput.status, 'rejected');
  assert.equal(blockedInput.error.code, 'pipe-input-occupied');

  // 第一刻：仓库的 64 铁锭沿第一条管道送入卷板机共享输入。
  call(ctx.game, ctx.token, 'time.advance', { ticks: 1 });
  view = viewOf(ctx);
  assert.equal(view.pipes.length, 2);
  assert.equal(view.storages.find((entry) => entry.id === ctx.starter.boxId).contents.some((entry) => entry.key === 'minecraft:iron_ingot'), false);
  assert.equal(view.machines.find((machine) => machine.id === bender.id).inputStorages[0].contents.find((entry) => entry.key === 'minecraft:iron_ingot').amount, '64');
  assert.equal(call(ctx.game, ctx.token, 'machine.configure_circuit', { machineId: bender.id, configuration: 1 }, ctx.epId).status, 'applied');
  for (let batch = 0; batch < 6; batch++) {
    const started = call(ctx.game, ctx.token, 'machine.start_recipe', {
      machineId: bender.id, recipeId: 'gtceu:bender/bend_iron_to_plate',
    }, ctx.epId);
    assert.equal(started.status, 'applied', JSON.stringify(started.error));
    call(ctx.game, ctx.token, 'time.advance', { ticks: 56 });
    call(ctx.game, ctx.token, 'time.advance', { ticks: 1 }); // 第二条管道把铁板送到组装机输入
  }
  view = viewOf(ctx);
  const assemblerAfter = view.machines.find((machine) => machine.id === assembler.id);
  assert.equal(assemblerAfter.inputStorages[0].contents.find((entry) => entry.key === 'gtceu:iron_plate').amount, '6');
  assert.equal(view.machines.find((machine) => machine.id === bender.id).inputStorages[0].contents.find((entry) => entry.key === 'minecraft:iron_ingot').amount, '58');
  assert.equal(call(ctx.game, ctx.token, 'machine.configure_circuit', { machineId: assembler.id, configuration: 6 }, ctx.epId).status, 'applied');
  const startDoor = call(ctx.game, ctx.token, 'machine.start_recipe', {
    machineId: assembler.id, recipeId: 'gtceu:assembler/iron_door',
  }, ctx.epId);
  assert.equal(startDoor.status, 'applied');
  call(ctx.game, ctx.token, 'time.advance', { ticks: 100 });
  view = viewOf(ctx);
  assert.equal(view.machines.find((machine) => machine.id === assembler.id).outputStorages[0].contents.find((entry) => entry.key === 'minecraft:iron_door').amount, '3');
  assert.equal(view.cash, '9720');
  const last = [...ctx.game.commandLog].reverse().find((entry) => entry.economicPersonId);
  assert.equal(last.operatorId, 'operator-1');
  assert.equal(last.economicPersonId, ctx.epId);
});

test('跨地皮管道成本随格距离增加；拆除不退款；公司余额不足时拒绝建管', () => {
  const ctx = bootstrap('距离人');
  let view = viewOf(ctx);
  const diagonal = view.plots.find((plot) => plot.x === 1 && plot.z === 1);
  assert.equal(call(ctx.game, ctx.token, 'plot.claim', { siteId: diagonal.id, companyId: ctx.companyId }, ctx.epId).status, 'applied');
  const macerator = deploy(ctx, 'gtceu:lv_macerator', diagonal.id);
  view = viewOf(ctx);
  const machine = view.machines.find((entry) => entry.id === macerator.id);
  const quote = ctx.game.world.pipeQuote(machine.outputStorages[0].id, ctx.starter.boxId);
  assert.equal(quote.boundaries, 2);
  assert.equal(quote.cost, 260n); // 100 + 40 + 60×2
  const built = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: machine.outputStorages[0].id,
    toStorageId: ctx.starter.boxId,
  }, ctx.epId);
  assert.equal(built.status, 'applied');
  assert.equal(built.data.pipe.boundaries, 2);
  assert.equal(built.data.pipe.cost, '260');
  assert.equal(built.data.cash, '9740');
  const removed = call(ctx.game, ctx.token, 'pipe.remove', { pipeId: built.data.pipe.id }, ctx.epId);
  assert.equal(removed.status, 'applied');
  assert.equal(viewOf(ctx).cash, '9740'); // 不退款

  // 把余额压到不足以修一条 2 格距离的管道：扣款拒绝、不建管。
  ctx.game.accounts.set(ctx.companyId, 100n);
  const denied = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: machine.inputStorages[0].id,
    toStorageId: ctx.starter.boxId,
  }, ctx.epId);
  // 输入仓不能做起点，先验证端点规则；换成输出→输入的另一条合法路由：
  assert.equal(denied.status, 'rejected');
  assert.equal(denied.error.code, 'bad-pipe-endpoint');
  const second = deploy(ctx, 'gtceu:lv_bender', diagonal.id);
  view = viewOf(ctx);
  const secondMachine = view.machines.find((entry) => entry.id === second.id);
  const expensive = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: secondMachine.outputStorages[0].id,
    toStorageId: ctx.starter.boxId,
  }, ctx.epId);
  assert.equal(expensive.status, 'rejected');
  assert.equal(expensive.error.code, 'insufficient-funds');
  assert.equal(viewOf(ctx).cash, '100');
});

test('存档恢复身份、公司、地皮、启动箱、设备、电力、管道、余额与幂等记录', () => {
  const ctx = bootstrap('存档人');
  const bender = deploy(ctx, 'gtceu:lv_bender');
  const box = deploy(ctx, 'gtceu:lv_battery_buffer_4x');
  let view = viewOf(ctx);
  const power = view.power.batteryBoxes.find((entry) => entry.id === box.id);
  const benderView = view.machines.find((entry) => entry.id === bender.id);
  call(ctx.game, ctx.token, 'power.link', { fromNodeId: power.nodeId, toNodeId: benderView.ports[0].nodeId }, ctx.epId);
  call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: ctx.starter.boxId,
    toStorageId: view.machines.find((entry) => entry.id === bender.id).inputStorages[0].id,
  }, ctx.epId);
  const first = call(ctx.game, ctx.token, 'time.advance', { ticks: 3 }, null, 'fixed-request-id');
  assert.equal(first.tick, 3);
  const snapshot = JSON.parse(JSON.stringify(ctx.game.snapshot()));
  const restored = Game.restore(snapshot, catalog);
  const loginBack = restored.loginOperator({ name: '存档人', password: 'pass1234' });
  const restoredView = restored.view(loginBack.token, { economicPersonId: ctx.epId, companyId: ctx.companyId });
  assert.equal(restoredView.tick, 3);
  assert.equal(restoredView.plots.length, 25);
  assert.equal(restoredView.sites.length, 1);
  assert.equal(restoredView.machines.length, 1);
  assert.equal(restoredView.pipes.length, 1);
  assert.equal(restoredView.cash, '9860');
  assert.equal(restoredView.machines[0].inputStorages[0].contents.find((entry) => entry.key === 'minecraft:iron_ingot').amount, '64');
  const repeated = call(restored, loginBack.token, 'time.advance', { ticks: 3 }, null, 'fixed-request-id');
  assert.equal(repeated.tick, 3);
  assert.equal(restored.world.tick, 3);
  expectError(() => restored.view(ctx.token), 'unauthenticated');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stargate-world-test-'));
  const file = path.join(directory, 'save.json');
  try {
    ctx.game.saveToFile(file);
    const fromFile = Game.fromFile(file, catalog);
    assert.equal(fromFile.world.tick, 3);
    assert.equal(fromFile.accounts.get(ctx.companyId), 9860n);
    assert.equal(fromFile.world.pipes.size, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('上一版存档（Game schema 2 / World schema 3）可继续载入并补齐物流节点', () => {
  const ctx = bootstrap('迁移人');
  const bender = deploy(ctx, 'gtceu:lv_bender');
  let view = viewOf(ctx);
  const machine = view.machines.find((entry) => entry.id === bender.id);
  const built = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: ctx.starter.boxId,
    toStorageId: machine.inputStorages[0].id,
  }, ctx.epId);
  assert.equal(built.status, 'applied');
  const snapshot = JSON.parse(JSON.stringify(ctx.game.snapshot()));
  snapshot.schema = 2;
  snapshot.world.schema = 3;
  for (const pipe of snapshot.world.pipes) {
    delete pipe.fromNodeId;
    delete pipe.toNodeId;
  }
  const inputId = machine.inputStorages[0].id;
  const outputId = machine.outputStorages[0].id;
  snapshot.world.storages.find((entry) => entry.id === inputId).label = '内置输入格';
  snapshot.world.storages.find((entry) => entry.id === outputId).label = '内置输出格';
  const restored = Game.restore(snapshot, catalog);
  const loginBack = restored.loginOperator({ name: '迁移人', password: 'pass1234' });
  const restoredView = restored.view(loginBack.token, { economicPersonId: ctx.epId, companyId: ctx.companyId });
  assert.equal(restored.snapshot().schema, 3);
  assert.equal(restored.world.snapshot().schema, 4);
  assert.equal(restored.world.pipes.size, 1);
  assert.equal(restoredView.pipes[0].fromNodeId, `${ctx.starter.boxId}:out`);
  assert.equal(restoredView.pipes[0].toNodeId, `${inputId}:in`);
  const restoredMachine = restoredView.machines.find((entry) => entry.id === bender.id);
  assert.equal(restoredMachine.inputStorages[0].label, '内置物品输入格');
  assert.equal(restoredMachine.inputStorages[0].compartment, '内置物品输入格');
  assert.equal(restoredMachine.outputStorages[0].compartment, '内置物品输出格');
  assert.ok(restoredView.logisticsNodes.some((node) => node.id === `${inputId}:in` && node.direction === 'input'));
  assert.equal(restoredView.logisticsNodes.some((node) => node.id === `${inputId}:out`), false);
  assert.equal(restoredView.cash, '9860');
});

test('管道过滤命令：视图与逐刻输送生效、无权限拒绝、非法规则拒绝、存档保留过滤', () => {
  const ctx = bootstrap('过滤人');
  const target = ctx.game.world.addContainer(ctx.starter.siteId, { kind: 'item', slots: 27, label: '过滤测试箱' });
  const target2 = ctx.game.world.addContainer(ctx.starter.siteId, { kind: 'item', slots: 27, label: '过滤测试箱2' });
  const built = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: ctx.starter.boxId,
    toStorageId: target.id,
  }, ctx.epId);
  assert.equal(built.status, 'applied');
  const pipe1 = built.data.pipe;
  assert.deepEqual(pipe1.filter, { mode: 'all', keys: [] });

  let result = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: pipe1.id, mode: 'blacklist', keys: ['minecraft:oak_log'],
  }, ctx.epId);
  assert.equal(result.status, 'applied');
  assert.deepEqual(result.data.pipe.filter, { mode: 'blacklist', keys: ['minecraft:oak_log'] });
  call(ctx.game, ctx.token, 'time.advance', { ticks: 1 });
  let view = viewOf(ctx);
  let sourceNow = view.storages.find((entry) => entry.id === ctx.starter.boxId);
  let targetNow = view.storages.find((entry) => entry.id === target.id);
  assert.equal(targetNow.contents.find((entry) => entry.key === 'minecraft:iron_ingot').amount, '64');
  assert.equal(targetNow.contents.some((entry) => entry.key === 'minecraft:oak_log'), false);
  assert.equal(sourceNow.contents.find((entry) => entry.key === 'minecraft:oak_log').amount, '16');
  assert.equal(sourceNow.contents.some((entry) => entry.key === 'minecraft:iron_ingot'), false);
  assert.equal(view.pipes.find((pipe) => pipe.id === pipe1.id).filter.mode, 'blacklist');

  // 第二段管道使用白名单只运组装机套件；随后空白名单拦截，最后解除过滤。
  const built2 = call(ctx.game, ctx.token, 'pipe.build', {
    fromStorageId: target.id, toStorageId: target2.id,
  }, ctx.epId);
  assert.equal(built2.status, 'applied');
  const pipe2 = built2.data.pipe;
  result = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: pipe2.id, mode: 'whitelist', keys: ['gtceu:lv_assembler'],
  }, ctx.epId);
  assert.equal(result.status, 'applied');
  call(ctx.game, ctx.token, 'time.advance', { ticks: 1 });
  view = viewOf(ctx);
  let target2Now = view.storages.find((entry) => entry.id === target2.id);
  assert.equal(target2Now.contents.find((entry) => entry.key === 'gtceu:lv_assembler').amount, '1');
  assert.equal(target2Now.contents.some((entry) => entry.key === 'minecraft:iron_ingot'), false);

  result = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: pipe2.id, mode: 'whitelist', keys: [],
  }, ctx.epId);
  assert.equal(result.status, 'applied');
  call(ctx.game, ctx.token, 'time.advance', { ticks: 1 });
  view = viewOf(ctx);
  target2Now = view.storages.find((entry) => entry.id === target2.id);
  assert.equal(target2Now.contents.some((entry) => entry.key === 'minecraft:iron_ingot'), false);
  assert.equal(view.storages.find((entry) => entry.id === target.id).contents.some((entry) => entry.key === 'minecraft:iron_ingot'), true);

  result = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: pipe2.id, mode: 'all', keys: ['ignored:key'],
  }, ctx.epId);
  assert.equal(result.status, 'applied');
  assert.deepEqual(result.data.pipe.filter, { mode: 'all', keys: [] });
  call(ctx.game, ctx.token, 'time.advance', { ticks: 1 });
  view = viewOf(ctx);
  target2Now = view.storages.find((entry) => entry.id === target2.id);
  assert.equal(target2Now.contents.find((entry) => entry.key === 'minecraft:iron_ingot').amount, '64');
  assert.equal(view.storages.find((entry) => entry.id === target.id).contents.length, 0);

  // 另一个经济人不能修改不属于其公司的管道过滤。
  const other = login(ctx.game, '过滤路人');
  const otherEcon = call(ctx.game, other.token, 'economic_person.register', { name: '过滤路人经济人' });
  assert.equal(otherEcon.status, 'applied');
  const denied = call(ctx.game, other.token, 'pipe.set_filter', {
    pipeId: pipe1.id, mode: 'all', keys: [],
  }, otherEcon.data.economicPerson.id);
  assert.equal(denied.status, 'rejected');
  assert.equal(viewOf(ctx).pipes.find((pipe) => pipe.id === pipe1.id).filter.mode, 'blacklist');

  // 非法过滤规则/未知管道在命令层被拒绝，原过滤不变。
  const badMode = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: pipe1.id, mode: 'fuzzy', keys: [],
  }, ctx.epId);
  assert.equal(badMode.status, 'rejected');
  assert.equal(badMode.error.code, 'bad-pipe-filter');
  const badKeys = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: pipe1.id, mode: 'blacklist', keys: 'minecraft:iron_ingot',
  }, ctx.epId);
  assert.equal(badKeys.status, 'rejected');
  assert.equal(badKeys.error.code, 'bad-pipe-filter');
  const missingPipe = call(ctx.game, ctx.token, 'pipe.set_filter', {
    pipeId: 'pipe-999', mode: 'all',
  }, ctx.epId);
  assert.equal(missingPipe.status, 'rejected');
  assert.equal(missingPipe.error.code, 'unknown-pipe');

  // 存档恢复后过滤规则仍在。
  const restored = Game.restore(JSON.parse(JSON.stringify(ctx.game.snapshot())), catalog);
  const loginBack = restored.loginOperator({ name: '过滤人', password: 'pass1234' });
  const restoredView = restored.view(loginBack.token, { economicPersonId: ctx.epId, companyId: ctx.companyId });
  assert.deepEqual(restoredView.pipes.find((pipe) => pipe.id === pipe1.id).filter, { mode: 'blacklist', keys: ['minecraft:oak_log'] });
  assert.deepEqual(restoredView.pipes.find((pipe) => pipe.id === pipe2.id).filter, { mode: 'all', keys: [] });
});
