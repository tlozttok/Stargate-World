'use strict';

const { fail } = require('./errors.js');
const { big, smallInt } = require('./util.js');
const { validatePartKind, PARALLEL_LIMIT_BY_TIER } = require('./mechanics.js');
const { Rational } = require('./rational.js');

const STORAGE_KINDS = new Set([
  'item_input_bus',
  'item_output_bus',
  'fluid_input_hatch',
  'fluid_output_hatch',
  'dual_input_hatch',
  'dual_output_hatch',
]);

/**
 * 一台机器 = 地点中的固定主机 + 可选仓室。
 *
 * - 单方块电力机有 2A 本等级的直接输入节点；需要接无线网时另加无线能源接收器覆盖板。
 *   单方块不装仓室。
 * - 大型机没有隐含 IO 与电能；物品总线、流体仓、总成及对应的巨型型号、普通/无线能源仓、
 *   维护仓和并行仓都作为独立部件挂到主机上。仓室位置通常不影响模型。
 * - 同一侧的储存部件共享给配方与插入入口；流体格保持单格单种，同机同侧不把同种流体拆到两格。
 */
class Machine {
  constructor(world, id, siteId, definitionId, { restoring = false } = {}) {
    this.world = world;
    this.id = id;
    this.siteId = siteId;
    this.definitionId = definitionId;
    const definition = world.catalog.machine(definitionId);
    this.definition = definition;
    this.kind = definition.multiblock ? 'multiblock' : 'singleblock';
    this.types = [...definition.types];
    this.tier = definition.tier;
    this.parts = [];
    this.inputStorageIds = [];
    this.outputStorageIds = [];
    this.energyPorts = [];
    this.parallelLimit = 1;
    this.circuitConfig = null;
    this.overclockTier = 0;
    this.process = null;
    this.status = 'idle';
    this.statusReason = null;
    this.energyBuffer = Rational.of(0n);
    this.stats = {
      started: 0,
      completed: 0,
      powerTicks: 0,
      lowPowerTicks: 0,
      blockedTicks: 0,
    };
    this.maintenance = {
      hatchId: null,
      problems: [],
      automatic: false,
      capabilities: [],
    };
    if (!restoring && this.kind === 'singleblock') {
      this._newInternalStorage('item', 1, '内置物品输入格', 'input');
      this._newInternalStorage('item', 1, '内置物品输出格', 'output');
      if (definition.electric) {
        if (!Number.isSafeInteger(this.tier) || this.tier >= world.catalog.voltages.length) {
          fail('bad-machine', `机器 ${definitionId} 的电压等级无效`);
        }
        // 任务书 12299：通用电力单方块按 2A 输入设计。
        const amps = 2;
        const node = world.power.addNode({
          ownerType: 'machine',
          ownerId: this.id,
          nodeKey: 'integrated',
          tier: this.tier,
          ratedAmps: amps,
        });
        this.energyPorts.push({
          partId: null,
          kind: 'direct',
          tier: this.tier,
          amps,
          maxInput: world.catalog.voltages[this.tier] * BigInt(amps),
          nodeId: node.id,
        });
      }
    }
  }

  _newInternalStorage(kind, size, label, role) {
    const storage = this.world._createStorage({
      siteId: this.siteId,
      kind,
      ...(kind === 'item'
        ? { slots: size, itemMode: 'normal' }
        : { capacity: size, exclusiveGroup: `${this.id}:${role}` }),
      label,
      role,
    });
    (role === 'input' ? this.inputStorageIds : this.outputStorageIds).push(storage.id);
    return storage.id;
  }

  get maxEnergyInput() {
    return this.energyPorts.reduce((total, port) => total + port.maxInput, 0n);
  }

  get wirelessCapacity() {
    return this.energyPorts
      .filter((port) => port.kind === 'wireless')
      .reduce((total, port) => total + port.maxInput, 0n);
  }

  get electricTier() {
    return this.energyPorts.reduce((max, port) => Math.max(max, port.tier), 0);
  }

  storageIds(role, kind) {
    return (role === 'input' ? this.inputStorageIds : this.outputStorageIds).filter(
      (id) => this.world.storages.get(id)?.kind === kind,
    );
  }

  _storagePartShape(spec, kind) {
    if (spec.partId || spec.itemId) {
      const shape = this.world.catalog.storagePartById(spec.partId ?? spec.itemId);
      if (shape.kind !== kind || shape.variant !== (spec.variant ?? shape.variant)) {
        fail('bad-part', `部件 ${shape.id} 与请求的 ${kind} 不符`);
      }
      return shape;
    }
    return this.world.catalog.storagePart(kind, spec.variant ?? 'normal', spec.tier);
  }

  addPart(spec) {
    if (!spec || typeof spec !== 'object') fail('bad-part', '仓室规格应为对象');
    validatePartKind(spec.kind);
    if (this.kind !== 'multiblock' && spec.kind !== 'wireless_energy_receiver_cover') {
      fail('singleblock-no-hatches', '单方块机器不装仓室；只能加无线能源接收器')
    }
    if (this.process) fail('machine-busy', '机器正在加工时不能装卸仓室');
    const part = { id: this.world.nextId('part'), kind: spec.kind };
    const beforeStorages = new Set(this.world.storages.keys());
    const beforeNodes = new Set(this.world.power.nodes.keys());
    const beforeParts = this.parts.length;
    const beforeInputs = [...this.inputStorageIds];
    const beforeOutputs = [...this.outputStorageIds];
    const beforePorts = this.energyPorts.map((port) => ({ ...port }));
    const beforeMaintenance = JSON.parse(JSON.stringify(this.maintenance));
    const beforeParallel = this.parallelLimit;
    const rollback = () => {
      for (const id of [...this.world.storages.keys()]) {
        if (!beforeStorages.has(id)) {
          this.world.storages.delete(id);
          this.world._unregisterLogisticsNodesForStorage(id);
        }
      }
      for (const id of [...this.world.power.nodes.keys()]) {
        if (!beforeNodes.has(id)) this.world.power.nodes.delete(id);
      }
      this.parts.length = beforeParts;
      this.inputStorageIds = beforeInputs;
      this.outputStorageIds = beforeOutputs;
      this.energyPorts = beforePorts;
      this.maintenance = beforeMaintenance;
      this.parallelLimit = beforeParallel;
    };
    try {
      if (STORAGE_KINDS.has(spec.kind)) {
        const role = spec.kind.includes('input') ? 'input' : 'output';
        const shape = this._storagePartShape(spec, spec.kind);
        const storageIds = [];
        let itemStorageId = null;
        const fluidStorageIds = [];
        if (shape.itemSlots > 0) {
          const storage = this.world._createStorage({
            siteId: this.siteId,
            kind: 'item',
            slots: shape.itemSlots,
            itemMode: shape.itemMode,
            stackLimit: shape.itemStackLimit,
            label: `${shape.name} · ${this.id}`,
            role,
          });
          itemStorageId = storage.id;
          storageIds.push(storage.id);
        }
        for (let index = 0; index < shape.fluidCells; index++) {
          const storage = this.world._createStorage({
            siteId: this.siteId,
            kind: 'fluid',
            capacity: shape.fluidCapacityPerCell,
            label: `${shape.name} · 流体格 ${index + 1} · ${this.id}`,
            role,
            exclusiveGroup: `${this.id}:${role}`,
          });
          fluidStorageIds.push(storage.id);
          storageIds.push(storage.id);
        }
        (role === 'input' ? this.inputStorageIds : this.outputStorageIds).push(...storageIds);
        part.variant = shape.variant;
        part.tier = shape.tier;
        part.storageIds = storageIds;
        part.itemStorageId = itemStorageId;
        part.fluidStorageIds = fluidStorageIds;
        part.itemId = shape.id;
      } else if (spec.kind === 'energy_input_hatch') {
        if (this.kind !== 'multiblock') fail('bad-part', '单方块不装能源仓');
        const tier = smallInt(spec.tier ?? this.tier, '能源仓等级', { min: 0 });
        if (tier >= this.world.catalog.voltages.length) fail('bad-part', '能源仓电压等级超出资料范围');
        const amps = smallInt(spec.amps ?? 2, '能源仓安培数', { min: 1 });
        const node = this.world.power.addNode({
          ownerType: 'machine',
          ownerId: this.id,
          nodeKey: part.id,
          tier,
          ratedAmps: amps,
        });
        const maxInput = this.world.catalog.voltages[tier] * BigInt(amps);
        this.energyPorts.push({
          partId: part.id, kind: 'direct', tier, amps, maxInput, nodeId: node.id,
        });
        part.tier = tier;
        part.amps = amps;
        part.nodeId = node.id;
        part.maxInput = maxInput;
      } else if (spec.kind === 'wireless_energy_input_hatch') {
        if (this.kind !== 'multiblock') fail('bad-part', '单方块不装无线能源仓');
        const tier = smallInt(spec.tier ?? this.tier, '无线能源仓等级', { min: 0 });
        if (tier >= this.world.catalog.voltages.length) fail('bad-part', '无线能源仓电压等级超出资料范围');
        const amps = smallInt(spec.amps ?? 2, '无线能源仓安培数', { min: 1 });
        const maxInput = this.world.catalog.voltages[tier] * BigInt(amps);
        this.energyPorts.push({
          partId: part.id, kind: 'wireless', tier, amps, maxInput, gridId: 'wireless',
        });
        part.tier = tier;
        part.amps = amps;
        part.maxInput = maxInput;
      } else if (spec.kind === 'wireless_energy_receiver_cover') {
        if (this.kind !== 'singleblock') fail('bad-part', '无线能源接收器只加在单方块机器上');
        const tier = smallInt(spec.tier ?? this.tier, '无线接收器等级', { min: 0 });
        if (tier >= this.world.catalog.voltages.length) fail('bad-part', '无线接收器电压等级超出资料范围');
        const amps = smallInt(spec.amps ?? 1, '无线接收器安培数', { min: 1 });
        const maxInput = this.world.catalog.voltages[tier] * BigInt(amps);
        this.energyPorts.push({
          partId: part.id, kind: 'wireless', tier, amps, maxInput, gridId: 'wireless',
        });
        part.tier = tier;
        part.amps = amps;
        part.maxInput = maxInput;
      } else if (spec.kind === 'maintenance_hatch') {
        if (this.kind !== 'multiblock') fail('bad-part', '维护仓只能装在大型机上');
        if (this.parts.some((candidate) => candidate.kind === 'maintenance_hatch')) {
          fail('bad-part', '首版每台大型机只装一个维护仓');
        }
        part.capabilities = Array.isArray(spec.capabilities) ? [...spec.capabilities] : [];
        part.automatic = spec.automatic === true || part.capabilities.includes('auto_maintenance');
        part.configure = spec.configure === true || part.capabilities.includes('duration_config');
        part.cleaning = spec.cleaning ?? null;
        part.gravityConfigurable = spec.gravityConfigurable === true || part.capabilities.includes('gravity_config');
        this.maintenance.hatchId = part.id;
        this.maintenance.automatic = part.automatic;
        this.maintenance.capabilities = [...part.capabilities];
      } else if (spec.kind === 'parallel_control') {
        const maxParallel = spec.maxParallel !== undefined
          ? smallInt(spec.maxParallel, '并行上限', { min: 1 })
          : PARALLEL_LIMIT_BY_TIER[spec.tier];
        if (!maxParallel) fail('bad-part', `并行仓 ${spec.tier} 级的上限尚未核定`);
        part.tier = spec.tier;
        part.maxParallel = maxParallel;
        this.parallelLimit = maxParallel;
      }
    } catch (error) {
      rollback();
      throw error;
    }
    this.parts.push(part);
    return part;
  }

  removePart(partId) {
    if (this.process) fail('machine-busy', '机器正在加工时不能装卸仓室');
    const index = this.parts.findIndex((part) => part.id === partId);
    if (index < 0) fail('unknown-part', `机器上没有部件 ${partId}`);
    const part = this.parts[index];
    for (const storageId of part.storageIds ?? []) {
      const storage = this.world.storages.get(storageId);
      if (storage?.total() > 0n) {
        fail('storage-not-empty', '仓室里还有实物，不能拆下', { storage: storageId });
      }
    }
    for (const storageId of part.storageIds ?? []) {
      this.world.storages.delete(storageId);
      this.inputStorageIds = this.inputStorageIds.filter((id) => id !== storageId);
      this.outputStorageIds = this.outputStorageIds.filter((id) => id !== storageId);
    }
    if (part.nodeId) {
      this.world.power.removeNode(part.nodeId);
      this.energyPorts = this.energyPorts.filter((port) => port.nodeId !== part.nodeId);
    } else if (part.kind === 'wireless_energy_receiver_cover' || part.kind === 'wireless_energy_input_hatch') {
      this.energyPorts = this.energyPorts.filter((port) => port.partId !== part.id);
    }
    if (part.kind === 'maintenance_hatch') {
      this.maintenance = { hatchId: null, problems: [], automatic: false, capabilities: [] };
    }
    this.parts.splice(index, 1);
    if (part.kind === 'parallel_control') {
      const last = [...this.parts].reverse().find((candidate) => candidate.kind === 'parallel_control');
      this.parallelLimit = last?.maxParallel ?? 1;
    }
    return part;
  }

  setMaintenanceProblems(problems) {
    if (!Array.isArray(problems)) fail('bad-maintenance', '维护问题应为列表');
    this.maintenance.problems = [...new Set(problems)].sort();
  }

  toState() {
    return {
      id: this.id,
      siteId: this.siteId,
      definitionId: this.definitionId,
      kind: this.kind,
      types: [...this.types],
      tier: this.tier,
      parts: this.parts.map((part) => structuredClone(part)),
      inputStorageIds: [...this.inputStorageIds],
      outputStorageIds: [...this.outputStorageIds],
      energyPorts: this.energyPorts.map((port) => ({ ...port })),
      energyBuffer: this.energyBuffer.toState(),
      parallelLimit: this.parallelLimit,
      circuitConfig: this.circuitConfig,
      overclockTier: this.overclockTier,
      process: this.process ? {
        ...this.process,
        outputs: this.process.outputs.map((out) => ({ ...out })),
      } : null,
      status: this.status,
      statusReason: this.statusReason,
      stats: { ...this.stats },
      maintenance: {
        hatchId: this.maintenance.hatchId,
        problems: [...this.maintenance.problems],
        automatic: this.maintenance.automatic,
        capabilities: [...this.maintenance.capabilities],
      },
    };
  }

  static fromState(world, state) {
    const machine = new Machine(world, state.id, state.siteId, state.definitionId, { restoring: true });
    machine.kind = state.kind;
    machine.types = [...state.types];
    machine.tier = state.tier;
    machine.parts = state.parts.map((part) => structuredClone(part));
    machine.inputStorageIds = [...state.inputStorageIds];
    machine.outputStorageIds = [...state.outputStorageIds];
    machine.energyPorts = state.energyPorts.map((port) => ({ ...port }));
    machine.energyBuffer = Rational.fromState(state.energyBuffer);
    machine.parallelLimit = state.parallelLimit;
    machine.circuitConfig = state.circuitConfig;
    machine.overclockTier = state.overclockTier;
    machine.process = state.process ? {
      ...state.process,
      outputs: state.process.outputs.map((out) => ({ ...out })),
    } : null;
    machine.status = state.status;
    machine.statusReason = state.statusReason;
    machine.stats = { ...state.stats };
    machine.maintenance = {
      hatchId: state.maintenance.hatchId,
      problems: [...state.maintenance.problems],
      automatic: state.maintenance.automatic,
      capabilities: [...state.maintenance.capabilities],
    };
    return machine;
  }
}

module.exports = { Machine, STORAGE_KINDS };
