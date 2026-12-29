'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { World } = require('./world.js');
const { Catalog } = require('./catalog.js');
const { IdentityRegistry } = require('./identity.js');
const { WorldError, fail } = require('./errors.js');
const { big, smallInt } = require('./util.js');

const GAME_SCHEMA = 3;
// 上一版（地皮/管道与启动箱已有、显式物流节点之前）的存档可继续载入。
const COMPATIBLE_GAME_SCHEMAS = new Set([2, GAME_SCHEMA]);
const PLOT_GRID = 5;
const PLOT_SIZE = 16;
const PLOT_MACHINE_CAPACITY = 64;
const STARTER_BOX_SLOTS = 27;
const COMPANY_START_CASH = 10000n;
const STARTER_ITEMS = [
  ['minecraft:iron_ingot', 64],
  ['minecraft:oak_log', 16],
  ['minecraft:acacia_log', 16],
  ['gtceu:lv_macerator', 1],
  ['gtceu:lv_bender', 1],
  ['gtceu:lv_assembler', 1],
  ['gtceu:lv_battery_buffer_4x', 4],
  ['gtceu:large_assembler', 1],
];
const LARGE_ASSEMBLER_KIT_PARTS = [
  { kind: 'item_input_bus', tier: 1 },
  { kind: 'item_output_bus', tier: 1 },
  { kind: 'energy_input_hatch', tier: 1, amps: 2 },
  { kind: 'maintenance_hatch' },
];
const PART_KIND_NAMES = {
  energy_input_hatch: '能源输入仓',
  wireless_energy_input_hatch: '无线能源输入仓',
  maintenance_hatch: '维护仓',
  parallel_control: '并行控制仓',
  wireless_energy_receiver_cover: '无线能源接收器',
};
const ECONOMIC_COMMANDS = new Set([
  'company.register',
  'storage.transfer',
  'machine.insert_item',
  'machine.insert_fluid',
  'machine.configure_circuit',
  'machine.set_overclock',
  'machine.start_recipe',
  'power.link',
  'power.unlink',
  'power.set_battery_mode',
  'power.set_transformer_mode',
  'labor.queue_handcraft',
  'labor.queue_repair',
  'plot.claim',
  'equipment.deploy',
  'pipe.build',
  'pipe.remove',
  'pipe.set_filter',
]);

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function jsonValue(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(jsonValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = jsonValue(item);
    return out;
  }
  return value;
}

/**
 * 单人直玩的会话与命令边界。
 *
 * World 仍是唯一模拟内核；Game 管理身份、公司归属、命令鉴权与只读投影。
 * UI 和未来 AI 都只通过 execute() 改变世界，不能直接调用 World 的写方法。
 */
class Game {
  constructor({
    catalog = Catalog.loadDefault(),
    world,
    identity,
    siteOwners,
    commands = [],
    accounts = [],
  } = {}) {
    this.catalog = catalog;
    this.world = world ?? new World({ catalog });
    this.identity = identity ?? new IdentityRegistry();
    this.siteOwners = new Map(siteOwners ?? []);
    this.sessions = new Map();
    this.commandLog = [];
    this.requestResults = new Map();
    this.accounts = new Map(accounts.map(([id, cash]) => [id, BigInt(cash)]));
    for (const entry of commands) {
      this.commandLog.push(clone(entry));
      this.requestResults.set(entry.requestId, clone(entry.result));
    }
    this._ensurePlotGrid();
  }

  _ensurePlotGrid() {
    if ([...this.world.sites.values()].some((site) => site.plotX !== null && site.plotX !== undefined)) return;
    for (let z = 0; z < PLOT_GRID; z++) {
      for (let x = 0; x < PLOT_GRID; x++) {
        this.world.addSite({
          name: `地皮 (${x}, ${z})`,
          dimension: 'minecraft:overworld',
          machineCapacity: PLOT_MACHINE_CAPACITY,
          plotX: x,
          plotZ: z,
          plotSize: PLOT_SIZE,
        });
      }
    }
  }

  _freePlot() {
    return [...this.world.sites.values()]
      .filter((site) => site.plotX != null && !this.siteOwners.has(site.id))
      .sort((a, b) => (a.plotZ - b.plotZ) || (a.plotX - b.plotX))[0] ?? null;
  }

  _prepareCompanyStart(companyId) {
    const plot = this._freePlot();
    if (!plot) fail('no-free-plot', '世界暂时没有空闲地皮，先不能给新公司发放启动箱');
    this.siteOwners.set(plot.id, companyId);
    this.accounts.set(companyId, COMPANY_START_CASH);
    const box = this.world.addContainer(plot.id, {
      kind: 'item', slots: STARTER_BOX_SLOTS, label: '公司启动箱 · 27 格',
    });
    for (const [itemId, count] of STARTER_ITEMS) {
      this.world.addItem(box.id, itemId, count, { origin: '公司注册赠送的启动物资' });
    }
    this.world._log('starterBoxGranted', { company: companyId, site: plot.id, box: box.id });
    return { siteId: plot.id, boxId: box.id };
  }

  /* ---------------- sessions and registration ---------------- */

  _newSession(principalType, principalId) {
    const token = crypto.randomBytes(24).toString('hex');
    this.sessions.set(token, { principalType, principalId, createdAt: this.world.tick });
    return token;
  }

  _session(token) {
    if (typeof token !== 'string' || !this.sessions.has(token)) {
      fail('unauthenticated', '请先登录自然操作者');
    }
    return this.sessions.get(token);
  }

  logout(token) {
    this.sessions.delete(token);
  }

  registerOperator({ name, password }) {
    const id = this.world.nextId('operator');
    const operator = this.identity.registerOperator({ id, name, password, now: this.world.tick });
    this.world._log('operatorRegistered', { operator: id });
    return this.identity.publicOperator(operator);
  }

  loginOperator({ name, password }) {
    const operator = this.identity.authenticateOperator(name, password);
    const token = this._newSession('operator', operator.id);
    return { token, principalType: 'operator', operator: this.identity.publicOperator(operator) };
  }

  loginEconomicPerson({ economicPersonId, apiKey }) {
    const person = this.identity.authenticateEconomicPerson(economicPersonId, apiKey);
    const token = this._newSession('economic_person', person.id);
    return { token, principalType: 'economic_person', economicPerson: this.identity.publicEconomicPerson(person) };
  }

  _registerEconomicPerson(operatorId, name) {
    const id = this.world.nextId('eperson');
    const authorityId = this.world.nextId('authority');
    const { economicPerson, apiKey } = this.identity.registerEconomicPerson({
      id, authorityId, name, operatorId, now: this.world.tick,
    });
    this.world._log('economicPersonRegistered', { economicPerson: id, registeredBy: operatorId });
    this.world._log('authorityGranted', { authority: authorityId, operator: operatorId, economicPerson: id });
    return {
      economicPerson: this.identity.publicEconomicPerson(economicPerson),
      apiKey,
      authorityId,
    };
  }

  /* ---------------- unified command entry ---------------- */

  execute(token, request) {
    const session = this._session(token);
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      fail('bad-command', '命令必须是一个对象');
    }
    const requestId = request.requestId;
    if (typeof requestId !== 'string' || !requestId || requestId.length > 160) {
      fail('bad-command', 'requestId 应为 1 至 160 个字符');
    }
    if (this.requestResults.has(requestId)) return clone(this.requestResults.get(requestId));
    if (typeof request.type !== 'string' || !request.type) fail('bad-command', '缺少命令 type');
    const payload = request.payload ?? {};
    if (typeof payload !== 'object' || Array.isArray(payload)) fail('bad-command', 'payload 应为对象');
    const operatorId = session.principalType === 'operator' ? session.principalId : null;
    let actingEconomicPersonId = null;
    let response;
    try {
      if (session.principalType === 'economic_person') {
        if (request.economicPersonId && request.economicPersonId !== session.principalId) {
          fail('no-authority', '该经济人会话不能代表另一个经济人');
        }
        actingEconomicPersonId = session.principalId;
      } else if (request.economicPersonId) {
        if (!this.identity.activeAuthority(operatorId, request.economicPersonId)) {
          fail('no-authority', '当前自然操作者未获授权代表该经济人');
        }
        actingEconomicPersonId = request.economicPersonId;
      }
      const data = this._dispatch({
        session, operatorId, actingEconomicPersonId, type: request.type, payload, requestId,
      });
      response = {
        requestId,
        status: 'applied',
        tick: this.world.tick,
        data: data ?? {},
      };
    } catch (error) {
      if (!(error instanceof WorldError)) throw error;
      response = {
        requestId,
        status: 'rejected',
        tick: this.world.tick,
        error: { code: error.code, message: error.message },
      };
    }
    const entry = {
      seq: this.commandLog.length + 1,
      requestId,
      type: request.type,
      operatorId,
      authenticatedEconomicPersonId: session.principalType === 'economic_person' ? session.principalId : null,
      economicPersonId: actingEconomicPersonId,
      admin: request.type.startsWith('dev.'),
      submittedAt: this.world.tick,
      result: clone(response),
    };
    this.commandLog.push(entry);
    this.requestResults.set(requestId, clone(response));
    return response;
  }

  _requireOperator(session) {
    if (session.principalType !== 'operator') {
      fail('operator-required', '这条命令要求已登录的自然操作者');
    }
  }

  _requirePerson(actingEconomicPersonId) {
    if (!actingEconomicPersonId) {
      fail('no-economic-person', '经济行为需要指定并以已登记的经济人名义作出');
    }
    return this.identity.economicPerson(actingEconomicPersonId);
  }

  _companyOfSite(siteId) {
    const companyId = this.siteOwners.get(siteId);
    if (!companyId) fail('unowned-asset', '该资产尚无所属公司');
    return companyId;
  }

  _requireSiteControl(actingEconomicPersonId, siteId) {
    this._requirePerson(actingEconomicPersonId);
    const companyId = this._companyOfSite(siteId);
    this._requireCompanyControl(actingEconomicPersonId, companyId);
    return companyId;
  }

  _requireCompanyControl(actingEconomicPersonId, companyId) {
    this._requirePerson(actingEconomicPersonId);
    this.identity.company(companyId);
    if (!this.identity.controlsCompany(actingEconomicPersonId, companyId)) {
      fail('no-company-control', '当前经济人不控制这家公司，不能动用其资产');
    }
  }

  _requireStorageControl(actingEconomicPersonId, storageId) {
    const storage = this.world.storages.get(storageId);
    if (!storage) fail('unknown-storage', `没有储存器 ${storageId}`);
    const companyId = this._requireSiteControl(actingEconomicPersonId, storage.siteId);
    return { storage, companyId };
  }

  _requireMachineControl(actingEconomicPersonId, machineId) {
    const machine = this.world.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    const companyId = this._requireSiteControl(actingEconomicPersonId, machine.siteId);
    return { machine, companyId };
  }

  _requireNodeControl(actingEconomicPersonId, nodeId) {
    const node = this.world.power.getNode(nodeId);
    let siteId;
    if (node.ownerType === 'machine') {
      siteId = this.world.machines.get(node.ownerId)?.siteId;
    } else if (node.ownerType === 'battery_box') {
      siteId = this.world.power.getBatteryBox(node.ownerId).siteId;
    } else if (node.ownerType === 'transformer') {
      siteId = this.world.power.getTransformer(node.ownerId).siteId;
    }
    if (!siteId) fail('unowned-asset', '电力节点无所属地点');
    const companyId = this._requireSiteControl(actingEconomicPersonId, siteId);
    return { node, companyId, siteId };
  }

  _requirePowerDeviceControl(actingEconomicPersonId, device) {
    const companyId = this._requireSiteControl(actingEconomicPersonId, device.siteId);
    return { device, companyId };
  }

  _plainProcess(machine) {
    const process = machine.process;
    if (!process) return null;
    return {
      id: process.id,
      recipeId: process.recipeId,
      progress: process.progress,
      duration: process.duration,
      euPerTick: process.euPerTick.toString(),
      parallel: process.parallel,
      overclockTier: process.overclockTier,
    };
  }

  _dispatch({ session, operatorId, actingEconomicPersonId, type, payload, requestId }) {
    switch (type) {
      case 'economic_person.register': {
        this._requireOperator(session);
        if (actingEconomicPersonId) fail('bad-command', '登记经济人不应以其他经济人的名义进行');
        return this._registerEconomicPerson(operatorId, payload.name);
      }
      case 'authority.grant': {
        this._requireOperator(session);
        const targetOperator = this.identity.operator(payload.targetOperatorId);
        if (!targetOperator || targetOperator.status !== 'active') fail('unknown-operator', '目标操作者不可用');
        if (!this.identity.activeAuthority(operatorId, payload.economicPersonId)) {
          fail('no-authority', '当前操作者无权代表该经济人，不能授权他人');
        }
        const authorityId = this.world.nextId('authority');
        const record = this.identity.authorizeOperator({
          id: authorityId,
          operatorId: targetOperator.id,
          economicPersonId: payload.economicPersonId,
          grantedBy: operatorId,
          scopes: payload.scopes ?? ['*'],
          now: this.world.tick,
        });
        this.world._log('authorityGranted', {
          authority: authorityId, operator: targetOperator.id, economicPerson: payload.economicPersonId,
        });
        return { authority: { ...record, scopes: [...record.scopes] } };
      }
      case 'company.register': {
        this._requirePerson(actingEconomicPersonId);
        if (!this._freePlot()) fail('no-free-plot', '世界暂时没有空闲地皮可供新公司领取启动箱');
        const id = this.world.nextId('company');
        const company = this.identity.registerCompany({
          id, name: payload.name, economicPersonId: actingEconomicPersonId, now: this.world.tick,
        });
        const starter = this._prepareCompanyStart(id);
        this.world._log('companyRegistered', { company: id, by: actingEconomicPersonId });
        return { company: this.identity.publicCompany(company), starter };
      }
      case 'time.advance': {
        this._requireOperator(session);
        const ticks = smallInt(payload.ticks ?? 1, '推进刻数', { min: 0 });
        if (ticks > 1000000) fail('bad-command', '单次推进刻数过大');
        this.world.step(ticks);
        return { tick: this.world.tick };
      }
      case 'storage.transfer': {
        this._requirePerson(actingEconomicPersonId);
        const source = this._requireStorageControl(actingEconomicPersonId, payload.from);
        const target = this._requireStorageControl(actingEconomicPersonId, payload.to);
        if (source.companyId !== target.companyId) {
          fail('cross-company-transfer', '首版不支持公司之间的直接搬运；需要公司间交易/合同');
        }
        const result = this.world.transfer({
          from: payload.from, to: payload.to, kind: payload.kind, key: payload.key, amount: payload.amount,
        });
        return { lots: [...result.lots], amount: result.amount.toString() };
      }
      case 'machine.insert_item': {
        this._requirePerson(actingEconomicPersonId);
        const { machine } = this._requireMachineControl(actingEconomicPersonId, payload.machineId);
        const lots = this.world.insertItem(machine.id, payload.role ?? 'input', payload.itemId, payload.amount);
        return { lots: lots.map((lot) => lot.id) };
      }
      case 'machine.insert_fluid': {
        this._requirePerson(actingEconomicPersonId);
        const { machine } = this._requireMachineControl(actingEconomicPersonId, payload.machineId);
        const lot = this.world.insertFluid(machine.id, payload.role ?? 'input', payload.fluidId, payload.amount);
        return { lot: lot.id };
      }
      case 'machine.configure_circuit': {
        this._requirePerson(actingEconomicPersonId);
        const { machine } = this._requireMachineControl(actingEconomicPersonId, payload.machineId);
        const value = this.world.setCircuitConfig(machine.id, payload.configuration ?? null);
        return { configuration: value };
      }
      case 'machine.set_overclock': {
        this._requirePerson(actingEconomicPersonId);
        const { machine } = this._requireMachineControl(actingEconomicPersonId, payload.machineId);
        return { tier: this.world.setOverclockTier(machine.id, payload.tier) };
      }
      case 'machine.start_recipe': {
        this._requirePerson(actingEconomicPersonId);
        const { machine } = this._requireMachineControl(actingEconomicPersonId, payload.machineId);
        const process = this.world.startRecipe(machine.id, payload.recipeId, {
          parallel: payload.parallel,
          overclockTier: payload.overclockTier,
        });
        return { machineId: machine.id, process: this._plainProcess(machine) };
      }
      case 'power.link': {
        this._requirePerson(actingEconomicPersonId);
        const from = this._requireNodeControl(actingEconomicPersonId, payload.fromNodeId);
        const to = this._requireNodeControl(actingEconomicPersonId, payload.toNodeId);
        if (from.companyId !== to.companyId) {
          fail('cross-company-link', '首版不允许公司之间的直接电力连接');
        }
        const link = this.world.linkPower(payload.fromNodeId, payload.toNodeId);
        return { link: { ...link } };
      }
      case 'power.unlink': {
        this._requirePerson(actingEconomicPersonId);
        const link = this.world.power.links.get(payload.linkId);
        if (!link) fail('unknown-power-link', `没有连接 ${payload.linkId}`);
        this._requireNodeControl(actingEconomicPersonId, link.from);
        this.world.removePowerLink(payload.linkId);
        return { linkId: payload.linkId };
      }
      case 'power.set_battery_mode': {
        this._requirePerson(actingEconomicPersonId);
        const { device } = this._requirePowerDeviceControl(
          actingEconomicPersonId,
          this.world.power.getBatteryBox(payload.boxId),
        );
        return { boxId: device.id, mode: this.world.power.setBatteryBoxMode(device.id, payload.mode) };
      }
      case 'power.set_transformer_mode': {
        this._requirePerson(actingEconomicPersonId);
        const { device } = this._requirePowerDeviceControl(
          actingEconomicPersonId,
          this.world.power.getTransformer(payload.transformerId),
        );
        return {
          transformerId: device.id,
          mode: this.world.power.setTransformerMode(device.id, payload.mode),
        };
      }
      case 'labor.queue_handcraft': {
        this._requirePerson(actingEconomicPersonId);
        const source = this._requireStorageControl(actingEconomicPersonId, payload.from);
        const target = this._requireStorageControl(actingEconomicPersonId, payload.to);
        if (source.companyId !== target.companyId) {
          fail('cross-company-transfer', '手工订单的来源和目标必须属于同一家公司');
        }
        const job = this.world.queueHandcraft(payload.recipeId, { from: payload.from, to: payload.to });
        return { job: this._jobView(job) };
      }
      case 'labor.queue_repair': {
        this._requirePerson(actingEconomicPersonId);
        this._requireMachineControl(actingEconomicPersonId, payload.machineId);
        const job = this.world.queueRepair(payload.machineId);
        return { job: this._jobView(job) };
      }
      case 'plot.claim': {
        this._requirePerson(actingEconomicPersonId);
        this._requireCompanyControl(actingEconomicPersonId, payload.companyId);
        const site = this.world.sites.get(payload.siteId);
        if (!site || site.plotX == null || site.plotZ == null) fail('unknown-plot', `没有地皮 ${payload.siteId}`);
        if (this.siteOwners.has(site.id)) fail('plot-occupied', '这块地皮已经有所属公司');
        this.siteOwners.set(site.id, payload.companyId);
        this.world._log('plotClaimed', { site: site.id, company: payload.companyId });
        return { siteId: site.id, companyId: payload.companyId };
      }
      case 'equipment.deploy': {
        this._requirePerson(actingEconomicPersonId);
        const siteCompany = this._requireSiteControl(actingEconomicPersonId, payload.siteId);
        const storageAccess = this._requireStorageControl(actingEconomicPersonId, payload.storageId);
        if (siteCompany !== storageAccess.companyId) {
          fail('cross-company-transfer', '只能使用同一家公司的储存器和地皮');
        }
        return this._deployEquipment(payload.siteId, payload.storageId, payload.itemId);
      }
      case 'pipe.build': {
        this._requirePerson(actingEconomicPersonId);
        const source = this._requireStorageControl(actingEconomicPersonId, payload.fromStorageId);
        const target = this._requireStorageControl(actingEconomicPersonId, payload.toStorageId);
        if (source.companyId !== target.companyId) {
          fail('cross-company-pipe', '管道两端必须属于同一家公司');
        }
        const quote = this.world.pipeQuote(payload.fromStorageId, payload.toStorageId);
        const cash = this.accounts.get(source.companyId) ?? 0n;
        if (cash < quote.cost) {
          fail('insufficient-funds', `管道需要 ${quote.cost} 币，公司账面只有 ${cash} 币`);
        }
        const pipe = this.world.addPipe(payload.fromStorageId, payload.toStorageId);
        this.accounts.set(source.companyId, cash - quote.cost);
        this.world._log('companyCharged', {
          company: source.companyId, amount: pipe.cost, reason: '管道建设', ref: pipe.id,
        });
        return { pipe: this._pipeView(pipe), cash: (cash - pipe.cost).toString() };
      }
      case 'pipe.remove': {
        this._requirePerson(actingEconomicPersonId);
        const pipe = this.world.pipes.get(payload.pipeId);
        if (!pipe) fail('unknown-pipe', `没有管道 ${payload.pipeId}`);
        this._requireStorageControl(actingEconomicPersonId, pipe.fromStorageId);
        this.world.removePipe(pipe.id);
        return { pipeId: pipe.id };
      }
      case 'pipe.set_filter': {
        this._requirePerson(actingEconomicPersonId);
        const pipe = this.world.pipes.get(payload.pipeId);
        if (!pipe) fail('unknown-pipe', `没有管道 ${payload.pipeId}`);
        this._requireStorageControl(actingEconomicPersonId, pipe.fromStorageId);
        const updated = this.world.setPipeFilter(pipe.id, {
          mode: payload.mode,
          keys: payload.keys,
        });
        return { pipe: this._pipeView(updated) };
      }
      default:
        fail('unknown-command', `未知命令 ${type}`);
    }
  }

  /* ---------------- projection ---------------- */

  _publicState(operatorId) {
    const econs = this.identity.authorizedEconomicPersons(operatorId);
    return econs.map((entry) => this.identity.publicEconomicPerson(entry));
  }

  _jobView(job) {
    const out = { ...job };
    if (out.fee !== undefined) out.fee = out.fee.toString();
    return out;
  }

  view(token, { economicPersonId = null, companyId = null } = {}) {
    const session = this._session(token);
    let authorized;
    if (session.principalType === 'operator') {
      authorized = this._publicState(session.principalId);
    } else {
      authorized = [this.identity.publicEconomicPerson(this.identity.economicPerson(session.principalId))];
    }
    let acting = null;
    if (session.principalType === 'economic_person') {
      acting = authorized[0];
      if (economicPersonId && economicPersonId !== acting.id) fail('no-authority', '不能代表其他经济人');
    } else if (economicPersonId) {
      acting = authorized.find((entry) => entry.id === economicPersonId);
      if (!acting) fail('no-authority', '当前自然操作者未获授权代表该经济人');
    } else {
      acting = authorized[0] ?? null;
    }
    const companies = acting
      ? this.identity.companiesFor(acting.id).map((entry) => this.identity.publicCompany(entry))
      : [];
    let company = null;
    if (companyId) {
      company = companies.find((entry) => entry.id === companyId);
      if (!company) fail('company-not-controlled', '当前经济人不控制这家公司');
    } else {
      company = companies[0] ?? null;
    }

    const result = {
      authType: session.principalType,
      operator: session.principalType === 'operator'
        ? this.identity.publicOperator(this.identity.operator(session.principalId))
        : null,
      economicPersons: authorized,
      companies,
      context: { economicPersonId: acting?.id ?? null, companyId: company?.id ?? null },
      tick: this.world.tick,
      gridEnergy: this.world.grid.energy.toString(),
      recipes: Object.values(this.catalog.recipes).map((entry) => this._recipeSummary(entry)),
      handcrafts: Object.values(this.catalog.handcrafts).map((entry) => this._handcraftSummary(entry)),
      recentCommands: this.commandLog.slice(-12).map((entry) => {
        const askedPerson = entry.economicPersonId
          ? this.identity.economicPersons.get(entry.economicPersonId)?.name ?? entry.economicPersonId
          : null;
        return {
          seq: entry.seq,
          tick: entry.submittedAt,
          type: entry.type,
          status: entry.result.status,
          admin: entry.admin,
          by: askedPerson,
          error: entry.result.error ?? null,
        };
      }),
      plots: [],
      pipes: [],
      logisticsNodes: [],
      cash: null,
      pipeCosts: {
        initial: this.world.pipeCosts.initial.toString(),
        withinPlot: this.world.pipeCosts.withinPlot.toString(),
        perBoundary: this.world.pipeCosts.perBoundary.toString(),
      },
      deployableEquipment: Object.fromEntries(
        this._starterEquipmentKinds().map((spec) => [spec.itemId, spec]),
      ),
      sites: [],
      machines: [],
      storages: [],
      power: { nodes: [], links: [], batteryBoxes: [], transformers: [] },
      labor: {
        craftQueue: [],
        repairQueue: [],
        stats: {
          craftsDone: 0,
          repairsDone: 0,
          failedCrafts: 0,
          feesDue: this.world.labor.stats.feesDue.toString(),
        },
        fees: {
          handcraftFee: this.world.labor.fees.handcraftFee.toString(),
          repairBaseFee: this.world.labor.fees.repairBaseFee.toString(),
          repairPerProblemFee: this.world.labor.fees.repairPerProblemFee.toString(),
        },
        recentEvents: [],
      },
    };
    this._fillPlots(result);
    if (company) this._fillCompanyView(result, company.id);
    return jsonValue(result);
  }

  _fillPlots(result) {
    result.plots = [...this.world.sites.values()]
      .filter((site) => site.plotX != null && site.plotZ != null)
      .map((site) => {
        const ownerCompanyId = this.siteOwners.get(site.id) ?? null;
        const owner = ownerCompanyId ? this.identity.companies.get(ownerCompanyId) : null;
        const machines = [...this.world.machines.values()].filter((machine) => machine.siteId === site.id);
        const storages = [...this.world.storages.values()].filter((storage) => storage.siteId === site.id);
        const boxes = [...this.world.power.batteryBoxes.values()].filter((box) => box.siteId === site.id);
        const transformers = [...this.world.power.transformers.values()]
          .filter((transformer) => transformer.siteId === site.id);
        return {
          id: site.id,
          name: site.name,
          x: site.plotX,
          z: site.plotZ,
          size: site.plotSize,
          dimension: site.dimension,
          ownerCompanyId,
          ownerName: owner?.name ?? null,
          machineCapacity: site.machineCapacity,
          usedCapacity: site.machineIds.length,
          counts: {
            boxes: storages.filter((storage) => storage.role === 'container').length,
            largeMachines: machines.filter((machine) => machine.kind === 'multiblock').length,
            smallMachines: machines.filter((machine) => machine.kind === 'singleblock').length,
            energyDevices: boxes.length + transformers.length,
            storages: storages.length,
          },
        };
      })
      .sort((a, b) => (a.z - b.z) || (a.x - b.x));
  }

  _fillCompanyView(result, companyId) {
    const siteIds = new Set(
      [...this.siteOwners.entries()].filter(([, owner]) => owner === companyId).map(([id]) => id),
    );
    const sites = [...this.world.sites.values()].filter((site) => siteIds.has(site.id));
    const machines = [...this.world.machines.values()].filter((machine) => siteIds.has(machine.siteId));
    const boxes = [...this.world.power.batteryBoxes.values()].filter((box) => siteIds.has(box.siteId));
    const transformers = [...this.world.power.transformers.values()]
      .filter((transformer) => siteIds.has(transformer.siteId));
    const storages = [...this.world.storages.values()].filter((storage) => siteIds.has(storage.siteId));
    const visibleOwners = new Set([
      ...machines.map((machine) => `machine:${machine.id}`),
      ...boxes.map((box) => `battery_box:${box.id}`),
      ...transformers.map((transformer) => `transformer:${transformer.id}`),
    ]);
    const nodes = [...this.world.power.nodes.values()]
      .filter((node) => visibleOwners.has(`${node.ownerType}:${node.ownerId}`));
    const nodeIds = new Set(nodes.map((node) => node.id));
    const nodeLabels = new Map();
    for (const node of nodes) nodeLabels.set(node.id, this._nodeLabel(node));
    result.cash = (this.accounts.get(companyId) ?? 0n).toString();
    result.sites = sites.map((site) => ({
      id: site.id,
      name: site.name,
      dimension: site.dimension,
      plotX: site.plotX,
      plotZ: site.plotZ,
      plotSize: site.plotSize,
      machineCapacity: site.machineCapacity,
      usedCapacity: site.machineIds.length,
      companyId,
    }));
    const partLabelMaps = this._partLabelMaps(machines);
    const storageMeta = this._storageMeta(machines, partLabelMaps);
    result.storages = storages.map((storage) => this._storageView(storage, companyId, storageMeta.get(storage.id) ?? null));
    result.machines = machines.map((machine) => this._machineView(
      machine, result.storages, partLabelMaps.get(machine.id) ?? new Map(),
    ));
    result.power.nodes = nodes.map((node) => {
      const device = this.world.power.getDevice(node);
      return {
        id: node.id,
        ownerType: node.ownerType,
        ownerId: node.ownerId,
        nodeKey: node.nodeKey,
        label: nodeLabels.get(node.id),
        tier: node.tier,
        tierName: this.catalog.tiers[node.tier] ?? String(node.tier),
        siteId: device.siteId,
        direction: this.world.power.direction(node),
        linkId: node.linkId,
      };
    });
    result.power.links = [...this.world.power.links.values()]
      .filter((link) => nodeIds.has(link.from) && nodeIds.has(link.to))
      .map((link) => ({
        id: link.id,
        from: { id: link.from, label: nodeLabels.get(link.from) },
        to: { id: link.to, label: nodeLabels.get(link.to) },
      }));
    result.power.batteryBoxes = boxes.map((box) => ({
      id: box.id,
      name: box.definition.name,
      tier: box.tier,
      mode: box.mode,
      nodeId: box.nodeId,
      slots: box.slots,
      siteId: box.siteId,
      batteries: box.batteries.map((battery) => ({
        id: battery.id,
        type: battery.type,
        name: this.catalog.battery(battery.type).name,
        tier: battery.tier,
        capacity: battery.capacity.toString(),
        charge: battery.charge.toString(),
      })),
      availableOutput: box.availableOutput().toString(),
      chargingRequest: box.chargingRequest().toString(),
    }));
    result.power.transformers = transformers.map((transformer) => ({
      id: transformer.id,
      name: transformer.definition.name,
      lowTier: transformer.lowTier,
      highTier: transformer.highTier,
      highAmps: transformer.highAmps,
      lowAmps: transformer.lowAmps,
      mode: transformer.mode,
      siteId: transformer.siteId,
      nodeIds: { high: transformer.nodeIds.high, lows: [...transformer.nodeIds.lows] },
    }));
    result.pipes = [...this.world.pipes.values()]
      .filter((pipe) => {
        const from = this.world.storages.get(pipe.fromStorageId);
        const to = this.world.storages.get(pipe.toStorageId);
        return from && to && siteIds.has(from.siteId) && siteIds.has(to.siteId);
      })
      .map((pipe) => this._pipeView(pipe));
    const pipeByNode = new Map();
    for (const pipe of this.world.pipes.values()) {
      pipeByNode.set(pipe.fromNodeId ?? `${pipe.fromStorageId}:out`, pipe.id);
      pipeByNode.set(pipe.toNodeId ?? `${pipe.toStorageId}:in`, pipe.id);
    }
    const storageViews = new Map(result.storages.map((storage) => [storage.id, storage]));
    result.logisticsNodes = [...this.world.logisticsNodes.values()]
      .filter((node) => siteIds.has(node.siteId))
      .map((node) => {
        const storage = storageViews.get(node.storageId);
        const site = this.world.sites.get(node.siteId);
        return {
          id: node.id,
          label: `${storage?.facilityLabel ?? node.storageId} · ${storage?.compartment ?? node.storageId} · ${node.direction === 'input' ? '输入节点' : '输出节点'}`,
          storageId: node.storageId,
          siteId: node.siteId,
          plotX: site?.plotX ?? null,
          plotZ: site?.plotZ ?? null,
          kind: node.kind,
          direction: node.direction,
          facilityId: storage?.facilityId ?? node.storageId,
          facilityName: storage?.facilityName ?? node.storageId,
          facilityKind: storage?.facilityKind ?? 'container',
          compartment: storage?.compartment ?? node.storageId,
          occupiedPipeId: pipeByNode.get(node.id) ?? null,
        };
      });
    const visibleJob = (job) => {
      if (job.type === 'craft') {
        return this.siteOwners.get(this.world.storages.get(job.from)?.siteId) === companyId;
      }
      return this.siteOwners.get(this.world.machines.get(job.machineId)?.siteId) === companyId;
    };
    result.labor = {
      craftQueue: this.world.labor.craftQueue.filter(visibleJob).map((job) => this._jobView(job)),
      repairQueue: this.world.labor.repairQueue.filter(visibleJob).map((job) => this._jobView(job)),
      stats: {
        craftsDone: this.world.labor.stats.craftsDone,
        repairsDone: this.world.labor.stats.repairsDone,
        failedCrafts: this.world.labor.stats.failedCrafts,
        feesDue: this.world.labor.stats.feesDue.toString(),
      },
      fees: {
        handcraftFee: this.world.labor.fees.handcraftFee.toString(),
        repairBaseFee: this.world.labor.fees.repairBaseFee.toString(),
        repairPerProblemFee: this.world.labor.fees.repairPerProblemFee.toString(),
      },
      recentEvents: this.world.events
        .filter((event) => /^(handcraft|repair|maintenanceRepaired|laborFees)/.test(event.type))
        .slice(-12)
        .map((event) => jsonValue(event)),
    };
  }

  _nodeLabel(node) {
    if (node.ownerType === 'machine') {
      const machine = this.world.machines.get(node.ownerId);
      const port = machine?.energyPorts.find((entry) => entry.nodeId === node.id);
      const role = port?.partId == null ? '内置输入' : '能源仓输入';
      return `${machine?.definition.name ?? node.ownerId}#${node.ownerId} · ${role}（${this.catalog.tiers[node.tier]}）`;
    }
    if (node.ownerType === 'battery_box') {
      const box = this.world.power.batteryBoxes.get(node.ownerId);
      return `${box?.definition.name ?? node.ownerId}#${node.ownerId} · 节点（${this.catalog.tiers[node.tier]}）`;
    }
    const transformer = this.world.power.transformers.get(node.ownerId);
    return `${transformer?.definition.name ?? node.ownerId}#${node.ownerId} · ${node.nodeKey}（${this.catalog.tiers[node.tier]}）`;
  }

  _partLabelMaps(machines) {
    const out = new Map();
    for (const machine of machines) {
      const labels = new Map();
      const ordinals = new Map();
      for (const part of machine.parts ?? []) {
        const shape = part.itemId ? this.catalog.storagePartsById.get(part.itemId) : null;
        const name = shape?.name ?? PART_KIND_NAMES[part.kind] ?? part.kind;
        const ordinal = (ordinals.get(name) ?? 0) + 1;
        ordinals.set(name, ordinal);
        labels.set(part.id, {
          name,
          ordinal,
          label: `${name} #${ordinal}`,
          tier: part.tier ?? null,
          variant: part.variant ?? null,
        });
      }
      out.set(machine.id, labels);
    }
    return out;
  }

  _storageMeta(machines, partLabelMaps) {
    const byStorage = new Map();
    for (const machine of machines) {
      const labels = partLabelMaps.get(machine.id) ?? new Map();
      const covered = new Set();
      for (const part of machine.parts ?? []) {
        const info = labels.get(part.id);
        const storageIds = part.storageIds ?? [];
        for (const storageId of storageIds) {
          if (covered.has(storageId)) continue;
          covered.add(storageId);
          const storage = this.world.storages.get(storageId);
          if (!storage) continue;
          let compartment = info?.label ?? PART_KIND_NAMES[part.kind] ?? part.kind;
          const cellCount = (part.fluidStorageIds?.length ?? 0) + (part.itemStorageId ? 1 : 0);
          if (storageIds.length > 1 || cellCount > 1) {
            if (storage.kind === 'item') {
              compartment += ' · 物品格';
            } else {
              const index = (part.fluidStorageIds ?? []).indexOf(storageId);
              compartment += (part.fluidStorageIds?.length ?? 0) > 1 ? ` · 流体格 ${index + 1}` : ' · 流体格';
            }
          }
          byStorage.set(storageId, {
            facilityKind: machine.kind,
            facilityId: machine.id,
            facilityName: machine.definition.name,
            facilityLabel: `${machine.definition.name} ${machine.id}`,
            partId: part.id,
            partLabel: info?.label ?? null,
            compartment,
          });
        }
      }
      for (const storageId of [...machine.inputStorageIds, ...machine.outputStorageIds]) {
        if (covered.has(storageId)) continue;
        const storage = this.world.storages.get(storageId);
        if (!storage) continue;
        let compartment;
        if (storage.kind === 'item') {
          compartment = storage.role === 'input' ? '内置物品输入格' : '内置物品输出格';
        } else {
          compartment = storage.role === 'input' ? '内置流体输入格' : '内置流体输出格';
        }
        byStorage.set(storageId, {
          facilityKind: machine.kind,
          facilityId: machine.id,
          facilityName: machine.definition.name,
          facilityLabel: `${machine.definition.name} ${machine.id}`,
          partId: null,
          partLabel: null,
          compartment,
        });
      }
    }
    for (const storage of this.world.storages.values()) {
      if (byStorage.has(storage.id)) continue;
      byStorage.set(storage.id, {
        facilityKind: 'container',
        facilityId: storage.id,
        facilityName: storage.label,
        facilityLabel: `${storage.label} ${storage.id}`,
        partId: null,
        partLabel: null,
        compartment: storage.label,
      });
    }
    return byStorage;
  }

  _storageView(storage, companyId, meta = null) {
    const site = this.world.sites.get(storage.siteId);
    const facility = meta ?? {
      facilityKind: 'container',
      facilityId: storage.id,
      facilityName: storage.label,
      facilityLabel: `${storage.label} ${storage.id}`,
      partId: null,
      partLabel: null,
      compartment: storage.label,
    };
    const plotX = site?.plotX ?? null;
    const plotZ = site?.plotZ ?? null;
    return {
      id: storage.id,
      label: storage.label,
      role: storage.role,
      kind: storage.kind,
      siteId: storage.siteId,
      siteName: site?.name ?? null,
      plotX,
      plotZ,
      plotSize: site?.plotSize ?? null,
      companyId,
      facilityKind: facility.facilityKind,
      facilityId: facility.facilityId,
      facilityName: facility.facilityName,
      facilityLabel: facility.facilityLabel,
      partId: facility.partId,
      partLabel: facility.partLabel,
      compartment: facility.compartment,
      locationLabel: plotX == null
        ? `${facility.facilityLabel} · ${facility.compartment}`
        : `地皮 (${plotX}, ${plotZ}) · ${facility.facilityLabel} · ${facility.compartment}`,
      slots: storage.slots,
      capacity: storage.capacity?.toString() ?? null,
      itemMode: storage.itemMode,
      usedSlots: storage.kind === 'item' ? storage.usedSlots() : null,
      freeSlots: storage.kind === 'item' ? storage.freeSlots() : null,
      freeCapacity: storage.kind === 'fluid' ? (storage.capacity - storage.total('fluid')).toString() : null,
      nodes: {
        input: this.world.logisticsNodes.has(`${storage.id}:in`) ? `${storage.id}:in` : null,
        output: this.world.logisticsNodes.has(`${storage.id}:out`) ? `${storage.id}:out` : null,
      },
      contents: [...storage.lots.reduce((map, lot) => {
        map.set(lot.key, (map.get(lot.key) ?? 0n) + lot.amount);
        return map;
      }, new Map())].map(([key, amount]) => ({
        key,
        name: storage.kind === 'item' ? this.catalog.itemName(key) : key,
        amount: amount.toString(),
      })),
    };
  }

  _machineView(machine, storageViews, partLabels = new Map()) {
    const ownStorage = (id) => storageViews.find((entry) => entry.id === id);
    return {
      id: machine.id,
      name: machine.definition.name,
      definitionId: machine.definitionId,
      kind: machine.kind,
      types: [...machine.types],
      siteId: machine.siteId,
      status: machine.status,
      statusReason: machine.statusReason,
      tier: machine.tier,
      circuitConfig: machine.circuitConfig,
      overclockTier: machine.overclockTier,
      parallelLimit: machine.parallelLimit,
      energyBuffer: machine.energyBuffer.toString(),
      maxEnergyInput: machine.maxEnergyInput.toString(),
      wirelessCapacity: machine.wirelessCapacity.toString(),
      maintenance: {
        hasHatch: machine.maintenance.hatchId != null,
        automatic: machine.maintenance.automatic,
        problems: [...machine.maintenance.problems],
      },
      parts: machine.parts.map((part) => {
        const info = partLabels.get(part.id);
        return {
          id: part.id,
          kind: part.kind,
          label: info?.label ?? PART_KIND_NAMES[part.kind] ?? part.kind,
          tier: part.tier ?? null,
          variant: part.variant ?? null,
          itemId: part.itemId ?? null,
          storageIds: [...(part.storageIds ?? [])],
          itemStorageId: part.itemStorageId ?? null,
          fluidStorageIds: [...(part.fluidStorageIds ?? [])],
          nodeId: part.nodeId ?? null,
          amps: part.amps ?? null,
          maxInput: part.maxInput !== undefined ? part.maxInput.toString() : null,
        };
      }),
      process: this._plainProcess(machine),
      inputStorages: machine.inputStorageIds.map(ownStorage).filter(Boolean),
      outputStorages: machine.outputStorageIds.map(ownStorage).filter(Boolean),
      ports: machine.energyPorts.map((port) => {
        const node = this.world.power.nodes.get(port.nodeId);
        return {
          nodeId: port.nodeId ?? null,
          kind: port.kind,
          tier: port.tier,
          amps: port.amps,
          maxInput: port.maxInput.toString(),
          linkId: node?.linkId ?? null,
        };
      }),
    };
  }

  _recipeSummary(recipe) {
    const part = (entry) => {
      if (entry.kind === 'circuit') return `编程电路 ${entry.configuration}`;
      const key = entry.kind === 'item'
        ? entry.matchIds?.map((id) => this.catalog.itemName(id)).join(' / ')
        : entry.key ?? '';
      const count = entry.count ?? entry.amount;
      return `${key} ×${count}`;
    };
    return {
      id: recipe.id,
      type: recipe.type,
      typeName: recipe.type,
      duration: recipe.duration,
      euPerTick: recipe.euPerTick.toString(),
      inputs: recipe.inputs.map(part),
      outputs: recipe.outputs.map(part),
      issues: [...recipe.issues],
    };
  }

  _handcraftSummary(recipe) {
    return {
      id: recipe.id,
      inputs: recipe.inputs.map((entry) => ({
        text: `${entry.matchIds.map((id) => this.catalog.itemName(id)).join(' / ')} ×${entry.count}`,
      })),
      outputs: recipe.outputs.map((entry) => ({
        text: `${this.catalog.itemName(entry.key)} ×${entry.count}`,
      })),
      strippedTools: [...recipe.strippedTools],
    };
  }

  /* ---------------- plots, starter equipment and pipes ---------------- */

  _deployable(itemId) {
    const machine = this.catalog.machineDefs[itemId];
    if (machine && !machine.multiblock) {
      return { kind: 'machine', category: '小机器（方块）', name: machine.name };
    }
    if (itemId === 'gtceu:large_assembler') {
      return { kind: 'machine', category: '大机器', name: '大型组装机（启动整备套件）' };
    }
    const buffer = this.catalog.batteryBuffersById.get(itemId);
    if (buffer) {
      return {
        kind: 'battery_box',
        category: '电池箱（启动套件）',
        name: `${buffer.name}（含满电套件电池）`,
      };
    }
    return null;
  }

  _starterEquipmentKinds() {
    const out = [];
    for (const itemId of this.catalog.machineDefs ? Object.keys(this.catalog.machineDefs) : []) {
      if (!this.catalog.hasItem(itemId)) continue;
      const spec = this._deployable(itemId);
      if (spec) out.push({ itemId, ...spec });
    }
    for (const itemId of this.catalog.batteryBuffersById.keys()) {
      if (!this.catalog.hasItem(itemId)) continue;
      // 只把启动套件里出现的 LV4x 当作可部署电池箱；其它等级以后按建造流程接。
      if (itemId !== 'gtceu:lv_battery_buffer_4x') continue;
      const spec = this._deployable(itemId);
      if (spec) out.push({ itemId, ...spec });
    }
    return out;
  }

  _deployEquipment(siteId, storageId, itemId) {
    const storage = this.world.storages.get(storageId);
    if (!storage || storage.kind !== 'item') fail('wrong-storage-kind', '设备必须从物品储存器中取出部署');
    if (storage.count(itemId, 'item') < 1n) fail('missing-material', `仓库里没有可部署的 ${itemId}`);
    const spec = this._deployable(itemId);
    if (!spec) fail('equipment-not-deployable', `${itemId} 不是可部署的设备`);
    // 先消耗套件物品；任何生成步骤失败都返还这一件，避免复制或丢失。
    storage.remove('item', itemId, 1);
    let created;
    try {
      if (spec.kind === 'machine') {
        const isLargeKit = itemId === 'gtceu:large_assembler';
        const machine = this.world.addMachine(siteId, itemId, isLargeKit ? { parts: LARGE_ASSEMBLER_KIT_PARTS } : {});
        created = { kind: 'machine', category: spec.category, id: machine.id, itemId };
      } else {
        const buffer = this.catalog.batteryBuffer(itemId);
        const batteryDef = [...this.catalog.batteriesById.values()].find((entry) => entry.tier === buffer.tier);
        if (!batteryDef) fail('no-battery-for-box', `没有适配 ${buffer.tier} 级电池箱的电池`);
        const box = this.world.addBatteryBox(siteId, { definitionId: itemId, mode: 'output' });
        for (let index = 0; index < buffer.slots; index++) {
          box.addBattery(batteryDef.id, { charge: 'full' });
        }
        created = {
          kind: 'battery_box', category: spec.category, id: box.id, itemId, batteryType: batteryDef.id,
        };
      }
    } catch (error) {
      this.world.addItem(storageId, itemId, 1, { origin: '设备部署失败返还' });
      throw error;
    }
    this.world._log('equipmentDeployed', { itemId, storage: storageId, site: siteId, object: created.id, kind: created.kind });
    return { deployed: created };
  }

  _pipeView(pipe) {
    const source = this.world.storages.get(pipe.fromStorageId);
    const target = this.world.storages.get(pipe.toStorageId);
    return {
      id: pipe.id,
      kind: pipe.kind,
      fromNodeId: pipe.fromNodeId ?? `${pipe.fromStorageId}:out`,
      toNodeId: pipe.toNodeId ?? `${pipe.toStorageId}:in`,
      fromStorageId: pipe.fromStorageId,
      toStorageId: pipe.toStorageId,
      fromLabel: `${this.world.sites.get(source?.siteId)?.name ?? ''} · ${source?.label ?? pipe.fromStorageId}`,
      toLabel: `${this.world.sites.get(target?.siteId)?.name ?? ''} · ${target?.label ?? pipe.toStorageId}`,
      fromPlot: [pipe.fromPlotX, pipe.fromPlotZ],
      toPlot: [pipe.toPlotX, pipe.toPlotZ],
      boundaries: pipe.boundaries,
      cost: pipe.cost.toString(),
      initialCost: pipe.initialCost.toString(),
      withinPlotCost: pipe.withinPlotCost.toString(),
      perBoundaryCost: pipe.perBoundaryCost.toString(),
      builtAt: pipe.builtAt,
      filter: {
        mode: pipe.filter?.mode ?? 'all',
        keys: [...(pipe.filter?.keys ?? [])],
      },
    };
  }

  /* ---------------- persistence ---------------- */

  snapshot() {
    return {
      schema: GAME_SCHEMA,
      world: this.world.snapshot(),
      identity: this.identity.toState(),
      siteOwners: [...this.siteOwners.entries()],
      accounts: [...this.accounts.entries()].map(([companyId, cash]) => [companyId, cash.toString()]),
      commands: this.commandLog.map((entry) => clone(entry)),
    };
  }

  static restore(document, catalog = Catalog.loadDefault()) {
    const data = typeof document === 'string' ? JSON.parse(document) : document;
    if (!data || !COMPATIBLE_GAME_SCHEMAS.has(data.schema)) fail('bad-save', '单人局存档版本不支持');
    const world = World.restore(data.world, catalog);
    return new Game({
      catalog,
      world,
      identity: IdentityRegistry.fromState(data.identity),
      siteOwners: data.siteOwners ?? [],
      accounts: data.accounts ?? [],
      commands: data.commands ?? [],
    });
  }

  saveToFile(file) {
    const target = path.resolve(file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(this.snapshot()), 'utf8');
    fs.renameSync(temporary, target);
  }

  static fromFile(file, catalog = Catalog.loadDefault()) {
    const target = path.resolve(file);
    if (!fs.existsSync(target)) return new Game({ catalog });
    return Game.restore(JSON.parse(fs.readFileSync(target, 'utf8')), catalog);
  }
}

module.exports = { Game, GAME_SCHEMA };
