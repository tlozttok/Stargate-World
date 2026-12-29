'use strict';

const { Catalog } = require('./catalog.js');
const { EnergyGrid } = require('./energy.js');
const { Storage } = require('./storage.js');
const { Machine } = require('./machine.js');
const { PowerNetwork, ZERO } = require('./power.js');
const { Rational } = require('./rational.js');
const { LaborService } = require('./labor.js');
const {
  MAINTENANCE_PROBLEMS,
  PIPE_PRICING,
  maintenancePowerDemand,
  overclockTerms,
} = require('./mechanics.js');
const { WorldError, fail } = require('./errors.js');
const { big, smallInt, encode, decode, clone } = require('./util.js');

const SCHEMA_VERSION = 4;
// 上一版（地皮/管道已有、显式物流节点之前）的存档仍可载入；节点在恢复时重建。
const COMPATIBLE_SAVE_SCHEMAS = new Set([3, SCHEMA_VERSION]);

function zeroStats() {
  return {
    machinesPlaced: 0,
    recipesStarted: 0,
    recipesCompleted: 0,
    powerTicks: 0,
    lowPowerTicks: 0,
    energyInjected: 0n,
    energyDrawn: 0n,
  };
}

/**
 * 世界本体。首版只包含自然资源之外的可核事实：地点、机器、仓室、货物、
 * 世界自带无线电网，以及共同推进的刻。公司、主体、权限、合同和 UI 全部在外层。
 */
class World {
  constructor({ catalog = Catalog.loadDefault(), initialEnergy = 0n, laborFees } = {}) {
    if (!(catalog instanceof Catalog)) fail('bad-catalog', 'World 需要 Catalog 资料层');
    this.catalog = catalog;
    this.tick = 0;
    this.counters = {};
    this.sites = new Map();
    this.machines = new Map();
    this.storages = new Map();
    this.pipes = new Map();
    // 物流节点不是另一份库存：每个节点只是某个储存器在某一方向上的接口。
    // 容器同时有输入与输出节点；输入仓/输出仓只提供对应方向。
    this.logisticsNodes = new Map();
    this.pipeCosts = { ...PIPE_PRICING };
    this.events = [];
    this.stats = zeroStats();
    this.power = new PowerNetwork(this);
    this.labor = new LaborService(this, laborFees);
    this.grid = new EnergyGrid();
    const openingEnergy = big(initialEnergy, '初始电量');
    if (openingEnergy > 0n) {
      this.grid.inject(openingEnergy, 'initial');
      this.stats.energyInjected = openingEnergy;
    }
  }

  nextId(prefix) {
    const value = (this.counters[prefix] ?? 0) + 1;
    this.counters[prefix] = value;
    return `${prefix}-${value}`;
  }

  _log(type, data = {}) {
    // 内存中保持与普通 API 相同的 BigInt 类型；只在 snapshot() 边界统一编码。
    this.events.push({ seq: this.events.length + 1, tick: this.tick, type, ...data });
  }

  _createStorage(spec) {
    const storage = new Storage(this, spec);
    this.storages.set(storage.id, storage);
    this._registerLogisticsNodesForStorage(storage);
    return storage;
  }

  _registerLogisticsNodesForStorage(storage) {
    for (const [direction, suffix] of [['input', 'in'], ['output', 'out']]) {
      if (direction === 'input' && storage.role === 'output') continue;
      if (direction === 'output' && storage.role === 'input') continue;
      const id = `${storage.id}:${suffix}`;
      this.logisticsNodes.set(id, {
        id,
        storageId: storage.id,
        siteId: storage.siteId,
        kind: storage.kind,
        direction,
      });
    }
  }

  _unregisterLogisticsNodesForStorage(storageId) {
    this.logisticsNodes.delete(`${storageId}:in`);
    this.logisticsNodes.delete(`${storageId}:out`);
  }

  logisticsNode(nodeId) {
    const node = this.logisticsNodes.get(nodeId);
    if (!node) fail('unknown-logistics-node', `没有物流节点 ${nodeId}`);
    return node;
  }

  logisticsNodeFor(storageId, direction) {
    const storage = this._storage(storageId);
    if (direction !== 'input' && direction !== 'output') fail('bad-node', '物流节点方向只能是 input 或 output');
    if (direction === 'input' && storage.role === 'output') {
      fail('no-logistics-node', '输出仓没有输入节点');
    }
    if (direction === 'output' && storage.role === 'input') {
      fail('no-logistics-node', '输入仓没有输出节点');
    }
    return this.logisticsNode(`${storage.id}:${direction === 'input' ? 'in' : 'out'}`);
  }

  addSite({
    name,
    dimension = 'minecraft:overworld',
    machineCapacity,
    environment = {},
    plotX,
    plotZ,
    plotSize = 16,
  } = {}) {
    const capacity = smallInt(machineCapacity, '地皮机器容量', { min: 0 });
    if (typeof dimension !== 'string' || !dimension.trim()) fail('bad-site', '地点需要 Minecraft 维度标识');
    if ((plotX === undefined) !== (plotZ === undefined)) fail('bad-plot', '地皮格坐标需要同时给出 x 与 z');
    const isPlot = plotX !== undefined && plotZ !== undefined;
    if (isPlot) {
      smallInt(plotX, '地皮格 X', { min: -100000 });
      smallInt(plotZ, '地皮格 Z', { min: -100000 });
      smallInt(plotSize, '地皮边长', { min: 1 });
    }
    const id = this.nextId('site');
    const site = {
      id,
      name: name ?? `地块 ${id}`,
      dimension,
      machineCapacity: capacity,
      environment: clone(environment) ?? {},
      machineIds: [],
      plotX: isPlot ? plotX : null,
      plotZ: isPlot ? plotZ : null,
      plotSize: isPlot ? plotSize : null,
    };
    this.sites.set(id, site);
    this._log('siteAdded', { site: id, dimension, machineCapacity: capacity });
    return id;
  }

  addMachine(siteId, definitionId, { parts = [] } = {}) {
    const site = this.sites.get(siteId);
    if (!site) fail('unknown-site', `没有地点 ${siteId}`);
    if (site.machineIds.length >= site.machineCapacity) {
      fail('site-full', `${site.name} 的机器容量已满（${site.machineCapacity} 台）`);
    }
    if (!Array.isArray(parts)) fail('bad-part', '仓室列表格式错误');
    const beforeStorages = new Set(this.storages.keys());
    const beforeNodes = new Set(this.power.nodes.keys());
    const id = this.nextId('machine');
    let machine;
    try {
      machine = new Machine(this, id, siteId, definitionId);
      for (const spec of parts) machine.addPart(spec);
    } catch (error) {
      for (const key of [...this.storages.keys()]) {
        if (!beforeStorages.has(key)) {
          this.storages.delete(key);
          this._unregisterLogisticsNodesForStorage(key);
        }
      }
      for (const key of [...this.power.nodes.keys()]) {
        if (!beforeNodes.has(key)) this.power.nodes.delete(key);
      }
      throw error;
    }
    this.machines.set(id, machine);
    site.machineIds.push(id);
    this.stats.machinesPlaced++;
    this._log('machinePlaced', {
      machine: id,
      site: siteId,
      definition: definitionId,
      kind: machine.kind,
      parts: machine.parts.map((part) => part.id),
    });
    return machine;
  }

  /**
   * 地块上的独立物品箱或流体罐。它不属于某台机器，供公司仓库与人工取放使用；
   * 机器制造/成本以后接入时再限制玩家从哪里取得容器。
   */
  addContainer(siteId, { kind = 'item', slots, capacity, label = '工坊仓库', role = 'container' } = {}) {
    const site = this.sites.get(siteId);
    if (!site) fail('unknown-site', `没有地点 ${siteId}`);
    if (kind !== 'item' && kind !== 'fluid') fail('bad-container', '容器种类只能是 item 或 fluid');
    const storage = this._createStorage({
      siteId,
      kind,
      label,
      role,
      ...(kind === 'item' ? { slots, itemMode: 'normal' } : { capacity }),
    });
    this._log('containerAdded', { site: siteId, storage: storage.id, kind, label });
    return storage;
  }

  addPart(machineId, spec) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    const beforeStorages = new Set(this.storages.keys());
    let part;
    try {
      part = machine.addPart(spec);
    } catch (error) {
      for (const key of [...this.storages.keys()]) {
        if (!beforeStorages.has(key)) {
          this.storages.delete(key);
          this._unregisterLogisticsNodesForStorage(key);
        }
      }
      throw error;
    }
    this._log('partAdded', { machine: machineId, part: part.id, kind: part.kind });
    return part;
  }

  removePart(machineId, partId) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    const part = machine.removePart(partId);
    const removedStorageIds = new Set(part.storageIds ?? []);
    for (const pipe of [...this.pipes.values()]) {
      if (!removedStorageIds.has(pipe.fromStorageId) && !removedStorageIds.has(pipe.toStorageId)) continue;
      this.pipes.delete(pipe.id);
      this._log('pipeRemoved', { pipe: pipe.id, reason: 'storage-removed' });
    }
    for (const storageId of part.storageIds ?? []) {
      this._unregisterLogisticsNodesForStorage(storageId);
    }
    this._log('partRemoved', { machine: machineId, part: partId, kind: part.kind });
    return part;
  }

  setCircuitConfig(machineId, configuration) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    const value = configuration === null || configuration === undefined
      ? null
      : smallInt(configuration, '编程电路档位', { min: 0 });
    machine.circuitConfig = value;
    this._log('circuitConfigured', { machine: machineId, configuration: value });
    return value;
  }

  setOverclockTier(machineId, tier) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    const value = smallInt(tier, '超频档位', { min: 0 });
    if (value >= this.catalog.voltages.length) fail('overclock-too-high', '超频档位超出资料范围');
    machine.overclockTier = value;
    this._log('overclockRequested', { machine: machineId, tier: value });
    return value;
  }

  setMaintenanceProblems(machineId, problems) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    if (!machine.maintenance.hatchId) fail('no-maintenance-hatch', '这台机器没有维护仓');
    if (!Array.isArray(problems)) fail('bad-maintenance', '维护问题应为列表');
    const known = new Set(MAINTENANCE_PROBLEMS);
    for (const problem of problems) {
      if (!known.has(problem)) fail('bad-maintenance', `未知维护问题 ${problem}`);
    }
    machine.setMaintenanceProblems(problems);
    this._log('maintenanceChanged', { machine: machineId, problems: [...machine.maintenance.problems] });
    return [...machine.maintenance.problems];
  }

  addBatteryBox(siteId, options = {}) {
    return this.power.addBatteryBox(siteId, options);
  }

  addTransformer(siteId, options = {}) {
    return this.power.addTransformer(siteId, options);
  }

  linkPower(fromNodeId, toNodeId) {
    return this.power.linkPower(fromNodeId, toNodeId);
  }

  removePowerLink(linkId) {
    return this.power.removeLink(linkId);
  }

  queueHandcraft(recipeId, options) {
    return this.labor.requestCraft(recipeId, options);
  }

  queueRepair(machineId) {
    return this.labor.requestRepair(machineId);
  }

  injectEnergy(amount, { source = 'external' } = {}) {
    const result = this.grid.inject(amount, source);
    this.stats.energyInjected += big(amount, '注入电量');
    this._log('energyInjected', { amount: big(amount, '注入电量'), source });
    return result;
  }

  _storage(storageId) {
    const storage = this.storages.get(storageId);
    if (!storage) fail('unknown-storage', `没有储存器 ${storageId}`);
    return storage;
  }

  addItem(storageId, itemId, amount, { origin = 'explicit', meta = null } = {}) {
    const storage = this._storage(storageId);
    if (storage.kind !== 'item') fail('wrong-storage-kind', '这不是物品储存器');
    const lot = storage.add('item', itemId, amount, { origin, meta });
    this._log('lotAdded', {
      storage: storageId,
      lot: lot.id,
      key: itemId,
      amount: lot.amount,
      origin: lot.origin,
      via: lot.via.map((step) => ({ ...step })),
    });
    return lot;
  }

  addFluid(storageId, fluidId, amount, { origin = 'explicit', meta = null } = {}) {
    const storage = this._storage(storageId);
    if (storage.kind !== 'fluid') fail('wrong-storage-kind', '这不是流体储存器');
    this._assertFluidPlacement(storage, fluidId);
    const lot = storage.add('fluid', fluidId, amount, { origin, meta });
    this._log('lotAdded', {
      storage: storageId,
      lot: lot.id,
      key: fluidId,
      amount: lot.amount,
      origin: lot.origin,
      via: lot.via.map((step) => ({ ...step })),
    });
    return lot;
  }

  _fluidGroupConflict(storage, key, ignoreIds = []) {
    if (storage.kind !== 'fluid' || !storage.exclusiveGroup) return null;
    const ignore = new Set(ignoreIds);
    for (const other of this.storages.values()) {
      if (other.id === storage.id || ignore.has(other.id)) continue;
      if (other.kind !== 'fluid' || other.exclusiveGroup !== storage.exclusiveGroup) continue;
      if (other.total('fluid') > 0n && other.count(key, 'fluid') > 0n) return other;
    }
    return null;
  }

  _assertFluidPlacement(storage, key, ignoreIds = []) {
    const other = this._fluidGroupConflict(storage, key, ignoreIds);
    if (other) {
      fail('fluid-cell-conflict', `同一种流体 ${key} 在这台机器上已经占用流体格 ${other.id}，不能拆到第二个格`);
    }
  }

  /**
   * 机器输入/输出仓室共享。物品插入按该侧全部物品格的总空位分配，不再要求指定具体总线。
   */
  insertItem(machineId, role, itemId, amount, { origin = 'machine-pool' } = {}) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    if (role !== 'input' && role !== 'output') fail('bad-role', 'role 只能是 input 或 output');
    const add = big(amount, '入仓数量', { positive: true });
    const storages = machine.storageIds(role, 'item').map((id) => this._storage(id));
    let remaining = add;
    const plan = [];
    for (const storage of storages) {
      if (!remaining) break;
      const take = storage.maxAccept('item', itemId, remaining);
      if (take > 0n) {
        plan.push({ storage, amount: take });
        remaining -= take;
      }
    }
    if (remaining > 0n) {
      fail('storage-full', `机器的${role === 'input' ? '输入' : '输出'}物品共享池放不下 ${add} × ${itemId}，还差 ${remaining}`);
    }
    const lots = [];
    for (const allocation of plan) {
      lots.push(allocation.storage.add('item', itemId, allocation.amount, { origin }));
    }
    this._log('itemsInserted', { machine: machineId, role, key: itemId, amount: add, lots: lots.map((lot) => lot.id) });
    return lots;
  }

  /**
   * 流体不能把同种拆到多个格；已有该流体就只进那一个格，否则占一个空格。
   */
  insertFluid(machineId, role, fluidId, amount, { origin = 'machine-pool' } = {}) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    if (role !== 'input' && role !== 'output') fail('bad-role', 'role 只能是 input 或 output');
    const add = big(amount, '入仓数量', { positive: true });
    const storages = machine.storageIds(role, 'fluid').map((id) => this._storage(id));
    let target = storages.find((storage) => storage.total('fluid') > 0n && storage.count(fluidId, 'fluid') > 0n);
    if (target) {
      if (!target.canAccept('fluid', fluidId, add)) {
        fail('fluid-cell-full', `同种流体 ${fluidId} 的格子已装不下，不能溢到第二个格`);
      }
    } else {
      const emptyCells = storages.filter((storage) => storage.total('fluid') === 0n);
      if (!emptyCells.length) fail('fluid-cell-unavailable', '没有空的流体格容纳新流体');
      target = emptyCells.find((storage) => storage.canAccept('fluid', fluidId, add));
      if (!target) {
        fail('fluid-cell-full', `空流体格容量不足以装入 ${add} mB ${fluidId}`);
      }
    }
    const lot = target.add('fluid', fluidId, add, { origin });
    this._log('fluidInserted', { machine: machineId, role, key: fluidId, amount: add, storage: target.id, lot: lot.id });
    return lot;
  }

  transfer({ from, to, kind, key, amount, silent = false }) {
    const source = this._storage(from);
    const target = this._storage(to);
    if (from === to) fail('bad-transfer', '不能把一批货转给同一储存器');
    if (source.kind !== kind || target.kind !== kind) fail('wrong-storage-kind', '转出或转入储存器种类不符');
    const value = big(amount, '转移数量', { positive: true });
    if (!target.canAccept(kind, key, value)) {
      fail('storage-full', `${target.label || target.id} 放不下 ${value} × ${key}`);
    }
    if (source.count(key, kind) < value) {
      fail('missing-material', `${source.label || source.id} 缺少 ${key}，需要 ${value}`);
    }
    if (kind === 'fluid') {
      const emptied = source.count(key, kind) === value;
      this._assertFluidPlacement(target, key, emptied ? [source.id] : []);
    }
    const removed = source.remove(kind, key, value);
    const added = [];
    for (const piece of removed) {
      const lot = target.add(kind, key, piece.amount, {
        origin: piece.origin,
        meta: piece.meta,
        via: [
          ...(piece.via ?? []),
          { storage: from, lotId: piece.lotId, tick: this.tick },
        ],
      });
      added.push(lot.id);
    }
    if (!silent) {
      this._log('transferred', {
        from,
        to,
        kind,
        key,
        amount: value,
        lots: added,
        transferredLots: removed.map((piece) => ({
          lotId: piece.lotId,
          amount: piece.amount,
          origin: piece.origin,
          via: (piece.via ?? []).map((step) => ({ ...step })),
        })),
      });
    }
    return { lots: added, amount: value };
  }

  _plotOfStorage(storage) {
    const site = this.sites.get(storage.siteId);
    if (!site || site.plotX == null || site.plotZ == null) {
      fail('plot-required', '管道端点必须在带有 16×16 地皮坐标的地块上');
    }
    return site;
  }

  pipeQuote(fromStorageId, toStorageId) {
    if (fromStorageId === toStorageId) fail('bad-pipe', '管道输出和输入不能是同一个储存器');
    const from = this._storage(fromStorageId);
    const to = this._storage(toStorageId);
    if (from.kind !== to.kind) fail('pipe-kind-mismatch', '物品管道只能接物品输入，流体管道只能接流体输入');
    if (from.role === 'input') fail('bad-pipe-endpoint', '管道起点不能是输入仓');
    if (to.role === 'output') fail('bad-pipe-endpoint', '管道终点不能是输出仓');
    const fromNode = this.logisticsNodeFor(from.id, 'output');
    const toNode = this.logisticsNodeFor(to.id, 'input');
    if ([...this.pipes.values()].some((pipe) => pipe.fromStorageId === from.id)) {
      fail('pipe-output-occupied', '这个输出端已经有一条管道；当前每个输出端只能连接一条');
    }
    if ([...this.pipes.values()].some((pipe) => pipe.toStorageId === to.id)) {
      fail('pipe-input-occupied', '这个输入端已经有一条管道；当前每个输入端只能连接一条');
    }
    // 输入端已有来管时，沿其源继续追赶；若回到本次管道起点就会形成环。
    const byFrom = new Map([...this.pipes.values()].map((pipe) => [pipe.fromStorageId, pipe.toStorageId]));
    let cursor = to.id;
    while (byFrom.has(cursor)) {
      cursor = byFrom.get(cursor);
      if (cursor === from.id) fail('pipe-cycle', '这组管道会形成循环，先不要这样连接');
    }
    const fromSite = this._plotOfStorage(from);
    const toSite = this._plotOfStorage(to);
    if (fromSite.dimension !== toSite.dimension) {
      fail('pipe-dimension-mismatch', '当前原型只计算同一维度内的地皮管道；跨维度运输尚未接入');
    }
    const boundaries = Math.abs(fromSite.plotX - toSite.plotX) + Math.abs(fromSite.plotZ - toSite.plotZ);
    const initialCost = this.pipeCosts.initial;
    const withinPlotCost = this.pipeCosts.withinPlot;
    const perBoundaryCost = this.pipeCosts.perBoundary;
    const cost = initialCost + withinPlotCost + perBoundaryCost * BigInt(boundaries);
    return {
      fromNodeId: fromNode.id,
      toNodeId: toNode.id,
      fromStorageId: from.id,
      toStorageId: to.id,
      kind: from.kind,
      fromSiteId: fromSite.id,
      toSiteId: toSite.id,
      fromPlotX: fromSite.plotX,
      fromPlotZ: fromSite.plotZ,
      toPlotX: toSite.plotX,
      toPlotZ: toSite.plotZ,
      boundaries,
      initialCost,
      withinPlotCost,
      perBoundaryCost,
      cost,
    };
  }

  addPipe(fromStorageId, toStorageId) {
    const quote = this.pipeQuote(fromStorageId, toStorageId);
    const pipe = {
      id: this.nextId('pipe'),
      ...quote,
      filter: { mode: 'all', keys: [] },
      builtAt: this.tick,
    };
    this.pipes.set(pipe.id, pipe);
    this._log('pipeBuilt', {
      pipe: pipe.id,
      fromStorage: pipe.fromStorageId,
      toStorage: pipe.toStorageId,
      cost: pipe.cost,
      boundaries: pipe.boundaries,
    });
    return pipe;
  }

  _normalizePipeFilter(filter = {}) {
    if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
      fail('bad-pipe-filter', '管道过滤规则应为对象');
    }
    const aliases = {
      all: 'all',
      none: 'all',
      off: 'all',
      whitelist: 'whitelist',
      blacklist: 'blacklist',
    };
    const mode = aliases[filter.mode ?? 'all'];
    if (!mode) fail('bad-pipe-filter', '管道过滤模式只能是 all、whitelist 或 blacklist');
    const rawKeys = filter.keys ?? [];
    if (!Array.isArray(rawKeys)) fail('bad-pipe-filter', '管道过滤名单必须是字符串数组');
    const keys = [];
    for (const key of rawKeys) {
      if (typeof key !== 'string' || !key.trim()) {
        fail('bad-pipe-filter', '管道过滤名单中的每一项必须是非空字符串');
      }
      const normalized = key.trim();
      if (!keys.includes(normalized)) keys.push(normalized);
    }
    return { mode, keys: mode === 'all' ? [] : keys };
  }

  setPipeFilter(pipeId, filter = {}) {
    const pipe = this.pipes.get(pipeId);
    if (!pipe) fail('unknown-pipe', `没有管道 ${pipeId}`);
    const normalized = this._normalizePipeFilter(filter);
    pipe.filter = normalized;
    this._log('pipeFilterChanged', { pipe: pipe.id, mode: normalized.mode, keys: [...normalized.keys] });
    return pipe;
  }

  pipeAllows(pipe, key) {
    const filter = pipe?.filter;
    if (!filter || filter.mode === 'all') return true;
    const listed = filter.keys.includes(key);
    return filter.mode === 'whitelist' ? listed : !listed;
  }

  removePipe(pipeId) {
    const pipe = this.pipes.get(pipeId);
    if (!pipe) fail('unknown-pipe', `没有管道 ${pipeId}`);
    this.pipes.delete(pipeId);
    this._log('pipeRemoved', { pipe: pipeId });
    return pipe;
  }

  _moveThroughPipes() {
    for (const pipe of this.pipes.values()) {
      const source = this.storages.get(pipe.fromStorageId);
      const target = this.storages.get(pipe.toStorageId);
      if (!source || !target) continue;
      if (pipe.kind === 'fluid') {
        if (!source.total('fluid')) continue;
        for (const key of [...source.counts('fluid').keys()]) {
          if (!this.pipeAllows(pipe, key)) continue;
          const max = target.maxAccept('fluid', key, source.total('fluid'));
          if (!max) break;
          try {
            this.transfer({
              from: source.id, to: target.id, kind: 'fluid', key, amount: max, silent: true,
            });
          } catch (error) {
            if (!(error instanceof WorldError) || !['fluid-cell-conflict', 'fluid-cell-occupied', 'storage-full'].includes(error.code)) {
              throw error;
            }
          }
          break;
        }
        continue;
      }
      for (const key of [...source.counts('item').keys()]) {
        if (!this.pipeAllows(pipe, key)) continue;
        const available = source.count(key, 'item');
        if (!available) continue;
        const max = target.maxAccept('item', key, available);
        if (!max) continue;
        this.transfer({ from: source.id, to: target.id, kind: 'item', key, amount: max, silent: true });
      }
    }
  }

  _scaleOutputs(outputs, parallel) {
    const factor = BigInt(parallel);
    return outputs.map((out) => ({
      kind: out.kind,
      key: out.key,
      [out.kind === 'item' ? 'count' : 'amount']:
        (out.kind === 'item' ? out.count : out.amount) * factor,
    }));
  }

  _planRecipeInputs(machine, recipe, parallel) {
    const factor = BigInt(parallel);
    const stock = new Map();
    for (const storageId of machine.inputStorageIds) {
      const storage = this._storage(storageId);
      stock.set(storageId, {
        item: new Map(storage.counts('item')),
        fluid: new Map(storage.counts('fluid')),
      });
    }
    const consumption = [];
    const consumptionByStorage = new Map();
    const retained = [];
    const addConsumption = (storageId, kind, key, count) => {
      let perStorage = consumptionByStorage.get(storageId);
      if (!perStorage) consumptionByStorage.set(storageId, perStorage = []);
      const existing = perStorage.find((entry) => entry.kind === kind && entry.key === key);
      if (existing) existing.amount += count;
      else perStorage.push({ kind, key, amount: count });
    };
    for (const input of recipe.inputs) {
      if (input.kind === 'circuit') {
        if (machine.circuitConfig !== input.configuration) {
          fail('circuit-mismatch', `此配方需要编程电路档位 ${input.configuration}，当前为 ${
            machine.circuitConfig === null ? '未设置' : machine.circuitConfig
          }`, { machine: machine.id, required: input.configuration });
        }
        continue;
      }
      const need = (input.kind === 'item' ? input.count : input.amount) * factor;
      const kind = input.kind;
      const inputStorages = machine.storageIds('input', kind);
      if (!input.consumes) {
        retained.push({ input, need, inputStorages, kind });
        continue;
      }
      let remaining = need;
      // 同一标签的候选按资料资料顺序匹配；不同输入共用同一实在数量。
      for (const storageId of inputStorages) {
        for (const key of input.matchIds) {
          if (remaining === 0n) break;
          const available = stock.get(storageId)[kind].get(key) ?? 0n;
          if (available === 0n) continue;
          const take = available < remaining ? available : remaining;
          stock.get(storageId)[kind].set(key, available - take);
          addConsumption(storageId, kind, key, take);
          remaining -= take;
        }
      }
      if (remaining > 0n) {
        fail('missing-material', `机器输入不足：${input.matchIds.join(' / ')} 还缺 ${remaining}`, {
          machine: machine.id,
          missing: String(remaining),
        });
      }
    }
    // 留用的工具/催化剂不能靠“已经被别的输入扣走”的同一批实物满足。
    for (const { input, need, inputStorages, kind } of retained) {
      let available = 0n;
      for (const storageId of inputStorages) {
        for (const key of input.matchIds) available += stock.get(storageId)[kind].get(key) ?? 0n;
      }
      if (available < need) {
        fail('missing-material', `配方还需要机器内留用 ${need} × ${input.matchIds.join('|')}`);
      }
    }
    for (const [storageId, entries] of consumptionByStorage) {
      for (const entry of entries) consumption.push({ storageId, ...entry });
    }
    return consumption;
  }

  _planMachineOutputs(machine, outputs) {
    const projections = new Map();
    const allocations = [];
    const fluidStorages = machine.storageIds('output', 'fluid').map((id) => this._storage(id));
    const fluidProjection = new Map(
      fluidStorages.map((storage) => {
        const keys = [...storage.counts('fluid').keys()];
        return [storage.id, keys.length ? keys[0] : null];
      }),
    );
    for (const out of outputs) {
      let remaining = out.kind === 'item' ? out.count : out.amount;
      const kind = out.kind;
      const storages = machine.storageIds('output', kind).map((id) => this._storage(id));
      if (kind === 'fluid') {
        let storage = fluidStorages.find((candidate) => fluidProjection.get(candidate.id) === out.key);
        if (!storage) {
          storage = fluidStorages.find((candidate) => fluidProjection.get(candidate.id) === null);
        }
        if (!storage) return null;
        // 同一种流体只能占一个流体格；整批必须放得进这同一个格，不能像物品那样跨总线摊。
        let extra = projections.get(storage.id);
        if (!extra) projections.set(storage.id, extra = new Map());
        const taken = storage.maxAccept('fluid', out.key, remaining, extra);
        if (taken !== remaining) return null;
        extra.set(out.key, (extra.get(out.key) ?? 0n) + taken);
        fluidProjection.set(storage.id, out.key);
        allocations.push({ storageId: storage.id, kind, key: out.key, amount: taken });
        continue;
      }
      for (const storage of storages) {
        if (remaining === 0n) break;
        let extra = projections.get(storage.id);
        if (!extra) projections.set(storage.id, extra = new Map());
        const taken = storage.maxAccept(kind, out.key, remaining, extra);
        if (taken === 0n) continue;
        extra.set(out.key, (extra.get(out.key) ?? 0n) + taken);
        allocations.push({ storageId: storage.id, kind, key: out.key, amount: taken });
        remaining -= taken;
      }
      if (remaining > 0n) return null;
    }
    return allocations;
  }

  startRecipe(machineId, recipeId, { parallel = 1, overclockTier } = {}) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    if (machine.process) fail('machine-busy', '机器正在加工一批，先让这一批完成');
    const recipe = this.catalog.recipe(recipeId);
    if (!machine.types.includes(recipe.type)) {
      fail('wrong-recipe-type', `${machine.definition.name} 不能执行 ${recipe.id} 的配方类型`);
    }
    if (recipe.issues.length) {
      fail('unsupported-recipe', `这条配方尚未被当前世界规则完整支持：${recipe.issues.join('；')}`);
    }
    const parallelCount = smallInt(parallel, '并行份数', { min: 1 });
    if (parallelCount > machine.parallelLimit) {
      fail('parallel-too-high', `机器并行上限为 ${machine.parallelLimit}，不能同时做 ${parallelCount} 份`);
    }
    if (machine.kind === 'multiblock' && !machine.maintenance.hatchId) {
      fail('no-maintenance-hatch', '大型机未装维护仓，首版不允许开工');
    }
    const maxTier = machine.electricTier;
    if (recipe.recipeTier !== null && recipe.recipeTier > maxTier) {
      fail('voltage-too-low', `配方需要 ${this.catalog.tiers[recipe.recipeTier]} 电压，机器只能到 ${
        maxTier ? this.catalog.tiers[maxTier] : '无供电'
      }`);
    }
    const oc = smallInt(overclockTier ?? machine.overclockTier, '超频档位', { min: 0 });
    let terms = {
      overclockTier: 0,
      profile: 'none',
      duration: recipe.duration,
      euPerTick: recipe.euPerTick,
      subTick: false,
    };
    if (oc > 0) {
      if (recipe.recipeTier === null) {
        fail('overclock-unknown-tier', '这条配方没有电压等级，不能计算超频');
      }
      terms = overclockTerms({
        duration: recipe.duration,
        euPerTick: recipe.euPerTick,
        recipeTier: recipe.recipeTier,
        maxTier,
        lossless: machine.definition.losslessOverclock,
        ocTier: oc,
      });
      if (terms.subTick) {
        fail('sub-tick-overclock-unmodeled', '超频后耗时不足一刻，亚刻并行/1toc 规则尚未接入');
      }
    }
    const totalBasePower = terms.euPerTick * BigInt(parallelCount);
    if (totalBasePower > machine.maxEnergyInput) {
      fail('power-cap-too-low', `所需 ${totalBasePower} EU/t 超过机器可接入的 ${
        machine.maxEnergyInput
      } EU/t`);
    }
    if (machine.maintenance.problems.length >= MAINTENANCE_PROBLEMS.length) {
      fail('maintenance-critical', '维护仓存在全部六项问题，机器不能开工');
    }
    const demand = machine.kind === 'multiblock'
      ? maintenancePowerDemand(totalBasePower, machine.maintenance.problems)
      : totalBasePower;
    if (demand > machine.maxEnergyInput) {
      fail('power-cap-too-low', `加上维护影响后所需 ${demand} EU/t 超过机器可接入的 ${
        machine.maxEnergyInput
      } EU/t`);
    }
    const hasDirectInput = machine.energyBuffer.positive || machine.energyPorts.some((port) =>
      port.kind === 'direct' && this.power.nodes.get(port.nodeId)?.linkId != null,
    );
    const hasWirelessStart = machine.wirelessCapacity >= demand && this.grid.canDraw(demand);
    if (demand > 0n && !hasDirectInput && !hasWirelessStart) {
      fail('energy-insufficient', `当前没有已连接的直连电源或足够的无线供电，不能启动一刻（需要 ${demand} EU）`);
    }
    const outputs = this._scaleOutputs(recipe.outputs, parallelCount);
    const inputPlan = this._planRecipeInputs(machine, recipe, parallelCount);
    if (!this._planMachineOutputs(machine, outputs)) {
      fail('output-full', '机器输出仓放不下这一批产物');
    }

    // 校验通过后才扣除输入。断电时按配置在机器中倒退，不退料；见 gtceu.yaml:147-152。
    const consumedLots = [];
    for (const entry of inputPlan) {
      const removed = this._storage(entry.storageId).remove(entry.kind, entry.key, entry.amount);
      for (const piece of removed) {
        consumedLots.push({
          storage: entry.storageId,
          lotId: piece.lotId,
          kind: piece.kind,
          key: piece.key,
          amount: piece.amount,
          origin: piece.origin,
          via: (piece.via ?? []).map((step) => ({ ...step })),
        });
      }
    }
    const processId = this.nextId('process');
    machine.process = {
      id: processId,
      recipeId: recipe.id,
      recipeType: recipe.type,
      parallel: parallelCount,
      overclockTier: terms.overclockTier,
      overclockProfile: terms.profile,
      duration: terms.duration,
      progress: 0,
      euPerTick: totalBasePower,
      powerDrawn: 0n,
      ticksPowered: 0,
      lowPowerTicks: 0,
      outputs,
      startedAt: this.tick,
    };
    machine.status = 'working';
    machine.statusReason = null;
    machine.stats.started++;
    this.stats.recipesStarted++;
    this._log('recipeStarted', {
      machine: machine.id,
      process: processId,
      recipe: recipe.id,
      parallel: parallelCount,
      duration: terms.duration,
      euPerTick: totalBasePower,
      emittedDemand: demand,
      consumed: consumedLots,
    });
    return machine.process;
  }

  _finishProcess(machine) {
    const process = machine.process;
    const allocations = this._planMachineOutputs(machine, process.outputs);
    if (!allocations) {
      if (machine.status !== 'output-blocked') this._log('outputBlocked', {
        machine: machine.id,
        process: process.id,
      });
      machine.status = 'output-blocked';
      machine.statusReason = '输出仓没有空间容纳产物';
      machine.stats.blockedTicks = (machine.stats.blockedTicks ?? 0) + 1;
      return false;
    }
    for (const allocation of allocations) {
      const storage = this._storage(allocation.storageId);
      storage.add(allocation.kind, allocation.key, allocation.amount, {
        origin: `process:${process.id}`,
        meta: { processId: process.id, recipeId: process.recipeId, machineId: machine.id },
      });
    }
    this._log('recipeCompleted', {
      machine: machine.id,
      process: process.id,
      recipe: process.recipeId,
      outputs: process.outputs.map((out) => ({
        kind: out.kind,
        key: out.key,
        amount: out.kind === 'item' ? out.count : out.amount,
      })),
    });
    machine.process = null;
    machine.status = 'idle';
    machine.statusReason = null;
    machine.stats.completed++;
    this.stats.recipesCompleted++;
    return true;
  }

  _machineDemand(machine) {
    const process = machine.process;
    if (!process || process.progress >= process.duration) return ZERO;
    if (machine.maintenance.problems.length >= MAINTENANCE_PROBLEMS.length) return ZERO;
    const demand = machine.kind === 'multiblock'
      ? maintenancePowerDemand(process.euPerTick, machine.maintenance.problems)
      : process.euPerTick;
    return Rational.of(demand);
  }

  /**
   * 每刻分给机器直属输入节点的需求：先扣除已有直属电量缓冲，剩余最多补到节点容量。
   * 无导线网络按节点同刻把电送入 machine.energyBuffer。
   */
  _directSinkDemands() {
    const requests = new Map();
    for (const machine of this.machines.values()) {
      const need = this._machineDemand(machine);
      if (!need.positive) continue;
      let remaining = machine.energyBuffer.gte(need)
        ? ZERO
        : need.sub(machine.energyBuffer);
      if (!remaining.positive) continue;
      for (const port of machine.energyPorts) {
        if (!remaining.positive) break;
        if (port.kind !== 'direct') continue;
        const node = this.power.nodes.get(port.nodeId);
        if (!node || node.linkId == null) continue;
        const capacity = Rational.of(port.maxInput);
        const take = remaining.lte(capacity) ? remaining : capacity;
        requests.set(port.nodeId, take);
        remaining = remaining.sub(take);
      }
    }
    return requests;
  }

  _stepMachine(machine) {
    const process = machine.process;
    if (!process) return;
    const critical = machine.maintenance.problems.length >= MAINTENANCE_PROBLEMS.length;
    if (critical) {
      if (machine.status !== 'maintenance-critical') {
        this._log('maintenanceStopped', { machine: machine.id, process: process.id });
      }
      machine.status = 'maintenance-critical';
      machine.statusReason = '维护仓六项问题使机器停机';
      return;
    }
    if (process.progress >= process.duration) {
      this._finishProcess(machine);
      return;
    }
    const needQ = this._machineDemand(machine);
    let powered = false;
    let gridDraw = 0n;
    let bufferUse = ZERO;
    if (!needQ.positive) {
      powered = true;
    } else if (needQ.lte(machine.energyBuffer)) {
      bufferUse = needQ;
      powered = true;
    } else {
      const gap = needQ.sub(machine.energyBuffer);
      const gridNeed = gap.ceil();
      if (machine.wirelessCapacity >= gridNeed && this.grid.energy >= gridNeed) {
        gridDraw = gridNeed;
        bufferUse = needQ.sub(Rational.of(gridNeed));
        powered = true;
      }
    }
    if (powered) {
      if (needQ.positive) {
        if (gridDraw > 0n) {
          if (!this.grid.draw(gridDraw)) fail('power-internal', '无线电网取电校验失败');
          process.powerDrawn += gridDraw;
          this.stats.energyDrawn += gridDraw;
        }
        if (bufferUse.positive) {
          machine.energyBuffer = machine.energyBuffer.sub(bufferUse);
        }
      }
      if (machine.status === 'low-power') {
        this._log('powerRestored', { machine: machine.id, process: process.id, tick: this.tick });
      }
      process.progress++;
      process.ticksPowered++;
      machine.stats.powerTicks++;
      this.stats.powerTicks++;
      machine.status = 'working';
      machine.statusReason = null;
      if (process.progress >= process.duration) this._finishProcess(machine);
      return;
    }
    if (machine.status !== 'low-power') {
      this._log('powerInsufficient', {
        machine: machine.id,
        process: process.id,
        needed: needQ.toString(),
        grid: this.grid.energy,
      });
    }
    const before = process.progress;
    // gtceu.yaml:147-152：低电时进度以两倍速度退回，不中止、不退料。
    process.progress = Math.max(0, process.progress - 2);
    process.lowPowerTicks++;
    machine.stats.lowPowerTicks++;
    this.stats.lowPowerTicks++;
    machine.status = 'low-power';
      machine.statusReason = needQ.gt(Rational.of(machine.maxEnergyInput))
        ? '可接入功率低于本批需求'
        : '无线电网或直接供电不足';
    if (before > 0 && process.progress === 0) {
      this._log('progressDrained', { machine: machine.id, process: process.id });
    }
  }

  step(count = 1) {
    const ticks = smallInt(count, '推进刻数', { min: 0 });
    for (let index = 0; index < ticks; index++) {
      this.tick++;
      if (this.labor) this.labor.tick();
      this.power.tick();
      this._moveThroughPipes();
      // 固定按世界中的登记顺序处理；同刻竞争以后由统一操作时序处理。
      for (const machine of [...this.machines.values()]) this._stepMachine(machine);
    }
    return this.tick;
  }

  machineView(machineId) {
    const machine = this.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    return machine;
  }

  snapshot() {
    return encode({
      schema: SCHEMA_VERSION,
      catalog: { snapshot: this.catalog.snapshot },
      tick: this.tick,
      counters: { ...this.counters },
      sites: [...this.sites.values()].map((site) => ({
        ...site,
        environment: clone(site.environment),
        machineIds: [...site.machineIds],
      })),
      machines: [...this.machines.values()].map((machine) => machine.toState()),
      storages: [...this.storages.values()].map((storage) => {
        const state = storage.toState();
        // Storage.toState 单独做了存档编码；这里仍自动保留它的 $bigint 标记。
        return state;
      }),
      grid: this.grid.toState(),
      power: this.power.toState(),
      labor: this.labor.toState(),
      pipes: [...this.pipes.values()].map((pipe) => ({ ...pipe })),
      events: this.events.map((event) => ({ ...event })),
      stats: { ...this.stats },
    });
  }

  static restore(document, catalog = Catalog.loadDefault()) {
    const parsed = typeof document === 'string' ? JSON.parse(document) : document;
    const state = decode(parsed);
    if (!state || !COMPATIBLE_SAVE_SCHEMAS.has(state.schema)) fail('bad-save', 'World 存档版本不支持');
    if (!catalog || state.catalog?.snapshot !== catalog.snapshot) {
      fail('bad-save', '存档与当前资料快照不一致');
    }
    const world = new World({ catalog });
    world.tick = state.tick;
    world.counters = { ...state.counters };
    world.events = state.events.map((event) => ({ ...event }));
    world.stats = { ...zeroStats(), ...state.stats };
    world.grid = EnergyGrid.fromState(state.grid);
    world.power = PowerNetwork.fromState(world, state.power ?? {});
    for (const site of state.sites) {
      world.sites.set(site.id, {
        ...site,
        environment: clone(site.environment) ?? {},
        machineIds: [...site.machineIds],
      });
    }
    world.storages = new Map();
    for (const storageState of state.storages) {
      const storage = Storage.fromState(world, storageState);
      if (storage.kind === 'item' && storage.label === '内置输入格') storage.label = '内置物品输入格';
      if (storage.kind === 'item' && storage.label === '内置输出格') storage.label = '内置物品输出格';
      world.storages.set(storage.id, storage);
      world._registerLogisticsNodesForStorage(storage);
    }
    world.machines = new Map();
    for (const machineState of state.machines) {
      const machine = Machine.fromState(world, machineState);
      world.machines.set(machine.id, machine);
    }
    world.labor = LaborService.fromState(world, state.labor ?? {});
    world.pipes = new Map();
    for (const pipe of state.pipes ?? []) {
      const restoredPipe = {
        ...pipe,
        fromNodeId: pipe.fromNodeId ?? `${pipe.fromStorageId}:out`,
        toNodeId: pipe.toNodeId ?? `${pipe.toStorageId}:in`,
      };
      // schema 4 之前的管道没有过滤字段；默认不限制。
      restoredPipe.filter = world._normalizePipeFilter(restoredPipe.filter ?? { mode: 'all', keys: [] });
      world.pipes.set(pipe.id, restoredPipe);
    }
    return world;
  }
}

module.exports = { World, SCHEMA_VERSION };
