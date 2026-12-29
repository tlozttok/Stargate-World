'use strict';

const { fail } = require('./errors.js');
const { big, smallInt } = require('./util.js');
const { Rational } = require('./rational.js');

const ZERO = Rational.of(0n);
const LOW_NODE_COUNT = 5;

function minQ(a, b) {
  return a.lte(b) ? a : Rational.of(b);
}

/**
 * 把 total 尽量平均分给若干项，每项的上限由 limit(item) 给出。
 * 某项吃不下均分份额时，剩余额度继续均分给还未到上限的其他项。
 */
function waterFill(total, items, limit) {
  const target = Rational.of(total);
  let remaining = target;
  const allocations = items.map((item) => ({ item, amount: Rational.of(0n), left: Rational.of(limit(item)) }));
  let active = allocations.filter((slot) => slot.left.positive);
  while (remaining.positive && active.length) {
    const share = remaining.div(active.length);
    let progress = 0n;
    for (const slot of active) {
      const given = minQ(share, slot.left);
      if (given.positive) {
        slot.amount = slot.amount.add(given);
        slot.left = slot.left.sub(given);
        remaining = remaining.sub(given);
        progress += 1n;
      }
    }
    active = active.filter((slot) => slot.left.positive);
    if (!progress) break;
  }
  return { allocations: allocations.map((slot) => ({ item: slot.item, amount: slot.amount })), remaining };
}

class BatteryBox {
  constructor(power, { id, siteId, definition, nodeId, mode = 'input', batteries = [], stats }) {
    this.power = power;
    this.world = power.world;
    this.id = id;
    this.siteId = siteId;
    this.definition = definition;
    this.definitionId = definition.id;
    this.mode = mode;
    if (mode !== 'input' && mode !== 'output') fail('bad-battery-mode', '电池箱模式只能是 input 或 output');
    this.nodeId = nodeId ?? power.addNode({
      ownerType: 'battery_box',
      ownerId: id,
      nodeKey: 'power',
      tier: definition.tier,
    }).id;
    this.batteries = batteries.map((battery) => ({
      id: battery.id,
      type: battery.type,
      tier: battery.tier,
      capacity: big(battery.capacity, '电池容量', { positive: true }),
      charge: Rational.of(battery.charge ?? 0n),
    }));
    this.stats = stats ?? { outputSupplied: Rational.of(0n), inputAccepted: Rational.of(0n) };
  }

  get tier() {
    return this.definition.tier;
  }

  get slots() {
    return this.definition.slots;
  }

  get voltage() {
    return this.world.catalog.voltages[this.tier];
  }

  get node() {
    return this.power.nodes.get(this.nodeId);
  }

  get linked() {
    return this.node?.linkId != null;
  }

  addBattery(typeId, { charge } = {}) {
    const definition = this.world.catalog.battery(typeId);
    if (definition.tier !== this.tier) {
      fail('battery-tier-mismatch', `电池 ${typeId} 是 ${this.world.catalog.tiers[definition.tier]} 级，不能放入 ${
        this.world.catalog.tiers[this.tier]
      } 级电池箱`);
    }
    if (this.batteries.length >= this.slots) fail('battery-box-full', '电池箱没有空槽位');
    let value;
    if (charge === undefined || charge === 'empty') value = ZERO;
    else if (charge === 'full') value = Rational.of(definition.capacity);
    else {
      value = Rational.of(charge);
      if (value.gt(Rational.of(definition.capacity))) fail('battery-overcharged', '电池电量不能超过额定容量');
    }
    const battery = {
      id: this.world.nextId('battery'),
      type: typeId,
      tier: definition.tier,
      capacity: definition.capacity,
      charge: value,
    };
    this.batteries.push(battery);
    this.world._log('batteryInserted', { box: this.id, battery: battery.id, type: typeId, charge: value.toString() });
    return battery;
  }

  removeBattery(batteryId) {
    const index = this.batteries.findIndex((battery) => battery.id === batteryId);
    if (index < 0) fail('unknown-battery-instance', `电池箱内没有电池 ${batteryId}`);
    const [battery] = this.batteries.splice(index, 1);
    this.world._log('batteryRemoved', { box: this.id, battery: battery.id, type: battery.type, charge: battery.charge.toString() });
    return battery;
  }

  setMode(mode) {
    if (mode !== 'input' && mode !== 'output') fail('bad-battery-mode', '电池箱模式只能是 input 或 output');
    if (mode === this.mode) return mode;
    if (this.linked) fail('power-node-linked', '电池箱节点已有连接，先拆线才能切换输入/输出模式');
    this.mode = mode;
    this.world._log('batteryModeChanged', { box: this.id, mode });
    return mode;
  }

  availableOutput() {
    const perBattery = Rational.of(this.voltage * 1n);
    let total = ZERO;
    for (const battery of this.batteries) total = total.add(minQ(battery.charge, perBattery));
    return total;
  }

  supplyPower(requested) {
    const request = Rational.of(requested);
    if (!request.positive) return ZERO;
    const target = minQ(request, this.availableOutput());
    if (!target.positive) return ZERO;
    const perBattery = Rational.of(this.voltage * 1n);
    const usable = this.batteries.filter((battery) => battery.charge.positive);
    const { allocations, remaining } = waterFill(
      target,
      usable,
      (battery) => minQ(battery.charge, perBattery),
    );
    if (remaining.positive) fail('power-internal', '电池箱输出分配没有用完目标电量');
    let delivered = ZERO;
    for (const { item: battery, amount } of allocations) {
      if (!amount.positive) continue;
      battery.charge = battery.charge.sub(amount);
      delivered = delivered.add(amount);
    }
    this.stats.outputSupplied = this.stats.outputSupplied.add(delivered);
    return delivered;
  }

  chargingRequest() {
    const perBattery = Rational.of(this.voltage * 2n);
    let total = ZERO;
    for (const battery of this.batteries) {
      const room = Rational.of(battery.capacity).sub(battery.charge);
      total = total.add(minQ(room, perBattery));
    }
    return total;
  }

  acceptCharge(power) {
    const incoming = Rational.of(power);
    if (!incoming.positive) return ZERO;
    const target = minQ(incoming, this.chargingRequest());
    if (!target.positive) return ZERO;
    const perBattery = Rational.of(this.voltage * 2n);
    const usable = this.batteries.filter((battery) => Rational.of(battery.capacity).gt(battery.charge));
    const { allocations, remaining } = waterFill(
      target,
      usable,
      (battery) => minQ(Rational.of(battery.capacity).sub(battery.charge), perBattery),
    );
    if (remaining.positive) fail('power-internal', '电池箱充电分配没有用完目标电量');
    let accepted = ZERO;
    for (const { item: battery, amount } of allocations) {
      if (!amount.positive) continue;
      battery.charge = battery.charge.add(amount);
      accepted = accepted.add(amount);
    }
    this.stats.inputAccepted = this.stats.inputAccepted.add(accepted);
    return accepted;
  }

  toState() {
    return {
      id: this.id,
      siteId: this.siteId,
      definitionId: this.definitionId,
      nodeId: this.nodeId,
      mode: this.mode,
      batteries: this.batteries.map((battery) => ({
        id: battery.id,
        type: battery.type,
        tier: battery.tier,
        capacity: battery.capacity,
        charge: battery.charge.toState(),
      })),
      stats: {
        outputSupplied: this.stats.outputSupplied.toState(),
        inputAccepted: this.stats.inputAccepted.toState(),
      },
    };
  }

  static fromState(power, state) {
    const definition = power.world.catalog.batteryBuffer(state.definitionId);
    return new BatteryBox(power, {
      id: state.id,
      siteId: state.siteId,
      definition,
      nodeId: state.nodeId,
      mode: state.mode,
      batteries: state.batteries.map((battery) => ({
        ...battery,
        charge: Rational.fromState(battery.charge),
      })),
      stats: {
        outputSupplied: Rational.fromState(state.stats.outputSupplied),
        inputAccepted: Rational.fromState(state.stats.inputAccepted),
      },
    });
  }
}

class Transformer {
  constructor(power, { id, siteId, definition, mode = 'stepDown', nodeIds, stats }) {
    this.power = power;
    this.world = power.world;
    this.id = id;
    this.siteId = siteId;
    this.definition = definition;
    this.definitionId = definition.id;
    this.lowTier = definition.lowTier;
    this.highTier = definition.highTier;
    this.highAmps = definition.highAmps;
    this.lowAmps = definition.lowAmps;
    if (mode !== 'stepDown' && mode !== 'stepUp') fail('bad-transformer-mode', '变压器模式只能是 stepDown 或 stepUp');
    this.mode = mode;
    if (nodeIds) {
      this.nodeIds = { high: nodeIds.high, lows: [...nodeIds.lows] };
    } else {
      const high = power.addNode({
        ownerType: 'transformer',
        ownerId: id,
        nodeKey: 'high',
        tier: this.highTier,
        ratedAmps: this.highAmps,
      });
      const lows = [];
      for (let index = 1; index <= LOW_NODE_COUNT; index++) {
        lows.push(power.addNode({
          ownerType: 'transformer',
          ownerId: id,
          nodeKey: `low${index}`,
          tier: this.lowTier,
          ratedAmps: null,
        }).id);
      }
      this.nodeIds = { high: high.id, lows };
    }
    this.stats = stats ?? { converted: Rational.of(0n) };
  }

  get nodes() {
    return {
      high: this.power.nodes.get(this.nodeIds.high),
      lows: this.nodeIds.lows.map((id) => this.power.nodes.get(id)),
    };
  }

  get linked() {
    const { high, lows } = this.nodes;
    return high.linkId != null || lows.some((node) => node.linkId != null);
  }

  setMode(mode) {
    if (mode !== 'stepDown' && mode !== 'stepUp') fail('bad-transformer-mode', '变压器模式只能是 stepDown 或 stepUp');
    if (mode === this.mode) return mode;
    if (this.linked) fail('power-node-linked', '变压器节点仍有连接，先拆线才能切换升降压模式');
    this.mode = mode;
    this.world._log('transformerModeChanged', { transformer: this.id, mode });
    return mode;
  }

  toState() {
    return {
      id: this.id,
      siteId: this.siteId,
      definitionId: this.definitionId,
      mode: this.mode,
      nodeIds: { high: this.nodeIds.high, lows: [...this.nodeIds.lows] },
      stats: { converted: this.stats.converted.toState() },
    };
  }

  static fromState(power, state) {
    const definition = power.world.catalog.transformer(state.definitionId);
    return new Transformer(power, {
      id: state.id,
      siteId: state.siteId,
      definition,
      mode: state.mode,
      nodeIds: { high: state.nodeIds.high, lows: [...state.nodeIds.lows] },
      stats: { converted: Rational.fromState(state.stats.converted) },
    });
  }
}

class PowerNetwork {
  constructor(world) {
    this.world = world;
    this.nodes = new Map();
    this.links = new Map();
    this.batteryBoxes = new Map();
    this.transformers = new Map();
  }

  addNode({ ownerType, ownerId, nodeKey, tier, ratedAmps = null }) {
    const id = this.world.nextId('node');
    const node = { id, ownerType, ownerId, nodeKey, tier, ratedAmps, linkId: null };
    this.nodes.set(id, node);
    return node;
  }

  keepNode(node) {
    if (!node || !node.id) fail('bad-save', '缺少电力节点');
    this.nodes.set(node.id, { ...node, linkId: node.linkId ?? null });
    return this.nodes.get(node.id);
  }

  getDevice(node) {
    if (node.ownerType === 'battery_box') {
      const device = this.batteryBoxes.get(node.ownerId);
      if (!device) fail('bad-save', `找不到电池箱 ${node.ownerId}`);
      return device;
    }
    if (node.ownerType === 'transformer') {
      const device = this.transformers.get(node.ownerId);
      if (!device) fail('bad-save', `找不到变压器 ${node.ownerId}`);
      return device;
    }
    if (node.ownerType === 'machine') {
      const machine = this.world.machines.get(node.ownerId);
      if (!machine) fail('bad-save', `找不到机器 ${node.ownerId}`);
      return machine;
    }
    fail('bad-save', `未知节点所属 ${node.ownerType}`);
  }

  direction(node) {
    if (node.ownerType === 'machine') return 'input';
    if (node.ownerType === 'battery_box') {
      return this.batteryBoxes.get(node.ownerId).mode === 'output' ? 'output' : 'input';
    }
    if (node.ownerType === 'transformer') {
      const transformer = this.transformers.get(node.ownerId);
      const isHigh = node.nodeKey === 'high';
      if (transformer.mode === 'stepDown') return isHigh ? 'input' : 'output';
      return isHigh ? 'output' : 'input';
    }
    fail('power-internal', '无法判定节点方向');
  }

  resolveBatteryDefinition(options) {
    if (options.definitionId) return this.world.catalog.batteryBuffer(options.definitionId);
    const tier = smallInt(options.tier, '电池箱等级', { min: 0 });
    const slots = smallInt(options.slots, '电池箱槽位数', { min: 1 });
    const found = [...this.world.catalog.batteryBuffersById.values()].find(
      (box) => box.tier === tier && box.slots === slots,
    );
    if (!found) fail('unknown-battery-buffer', `资料中没有 ${tier} 级 ${slots} 槽电池箱`);
    return found;
  }

  resolveTransformerDefinition(options) {
    if (options.definitionId) return this.world.catalog.transformer(options.definitionId);
    const lowTier = smallInt(options.lowTier, '变压器低压侧等级', { min: 0 });
    const highAmps = smallInt(options.highAmps ?? 1, '变压器高压侧电流', { min: 1 });
    const found = [...this.world.catalog.transformersById.values()].find(
      (row) => row.lowTier === lowTier && row.highAmps === highAmps,
    );
    if (!found) fail('unknown-transformer', `资料中没有 ${lowTier} 级 ${highAmps}A 变压器`);
    return found;
  }

  claimSite(siteId) {
    const site = this.world.sites.get(siteId);
    if (!site) fail('unknown-site', `没有地点 ${siteId}`);
    if (site.machineIds.length >= site.machineCapacity) {
      fail('site-full', `${site.name} 的机器容量已满（${site.machineCapacity} 台）`);
    }
    return site;
  }

  addBatteryBox(siteId, options = {}) {
    const site = this.claimSite(siteId);
    const definition = this.resolveBatteryDefinition(options);
    const id = this.world.nextId('batterybox');
    const box = new BatteryBox(this, {
      id,
      siteId,
      definition,
      mode: options.mode ?? 'input',
    });
    this.batteryBoxes.set(id, box);
    site.machineIds.push(id);
    this.world._log('batteryBoxPlaced', { box: id, site: siteId, definition: definition.id, mode: box.mode });
    return box;
  }

  addTransformer(siteId, options = {}) {
    const site = this.claimSite(siteId);
    const definition = this.resolveTransformerDefinition(options);
    const id = this.world.nextId('transformer');
    const transformer = new Transformer(this, {
      id,
      siteId,
      definition,
      mode: options.mode ?? 'stepDown',
    });
    this.transformers.set(id, transformer);
    site.machineIds.push(id);
    this.world._log('transformerPlaced', {
      transformer: id,
      site: siteId,
      definition: definition.id,
      mode: transformer.mode,
    });
    return transformer;
  }

  getBatteryBox(id) {
    const box = this.batteryBoxes.get(id);
    if (!box) fail('unknown-battery-box', `没有电池箱 ${id}`);
    return box;
  }

  getTransformer(id) {
    const transformer = this.transformers.get(id);
    if (!transformer) fail('unknown-transformer-instance', `没有变压器 ${id}`);
    return transformer;
  }

  setBatteryBoxMode(id, mode) {
    return this.getBatteryBox(id).setMode(mode);
  }

  setTransformerMode(id, mode) {
    return this.getTransformer(id).setMode(mode);
  }

  addBattery(boxId, typeId, options = {}) {
    return this.getBatteryBox(boxId).addBattery(typeId, options);
  }

  removeBattery(boxId, batteryId) {
    return this.getBatteryBox(boxId).removeBattery(batteryId);
  }

  removeNode(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) fail('unknown-power-node', `没有电力节点 ${nodeId}`);
    if (node.linkId != null) fail('power-node-linked', '节点仍有连接，不能拆除所属部件');
    this.nodes.delete(nodeId);
  }

  getNode(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) fail('unknown-power-node', `没有电力节点 ${nodeId}`);
    return node;
  }

  linkPower(fromNodeId, toNodeId) {
    const from = this.getNode(fromNodeId);
    const to = this.getNode(toNodeId);
    if (from.id === to.id) fail('bad-power-link', '不能把节点连到自己');
    if (from.linkId != null || to.linkId != null) fail('power-node-occupied', '一个电力节点只能连接一次');
    if (this.direction(from) !== 'output') fail('power-direction', '连接起点必须是输出节点');
    if (this.direction(to) !== 'input') fail('power-direction', '连接终点必须是输入节点');
    if (from.tier !== to.tier) fail('voltage-mismatch', '无导线直连的两端必须是同一电压等级');
    if (from.ownerType === 'transformer' && to.ownerType === 'transformer') {
      fail('transformer-chain-unsupported', '本版尚未接入变压器级联；变压器输出可直接接机器或电池箱');
    }
    if (to.ownerType === 'transformer' && from.ownerType !== 'battery_box') {
      fail('power-direction', '变压器输入段首版只能由电池箱输出供电');
    }
    const fromSite = this.getDevice(from).siteId;
    const toSite = this.getDevice(to).siteId;
    if (fromSite !== toSite) {
      fail('power-site-mismatch', '无导线直连只能在同一地点内建立，不能跨地皮供电');
    }
    const id = this.world.nextId('link');
    const link = { id, from: from.id, to: to.id };
    from.linkId = id;
    to.linkId = id;
    this.links.set(id, link);
    this.world._log('powerLinked', { link: id, from: from.id, to: to.id });
    return link;
  }

  removeLink(linkId) {
    const link = this.links.get(linkId);
    if (!link) fail('unknown-power-link', `没有连接 ${linkId}`);
    const from = this.getNode(link.from);
    const to = this.getNode(link.to);
    from.linkId = null;
    to.linkId = null;
    this.links.delete(linkId);
    this.world._log('powerUnlinked', { link: linkId });
    return link;
  }

  linkedNode(node) {
    if (node.linkId == null) return null;
    const link = this.links.get(node.linkId);
    return link ? this.getNode(link.from === node.id ? link.to : link.from) : null;
  }

  _acceptAtSink(node, power) {
    if (!power.positive) return;
    if (node.ownerType === 'machine') {
      this.world.machines.get(node.ownerId).energyBuffer = this.world.machines.get(node.ownerId).energyBuffer.add(power);
      return;
    }
    if (node.ownerType === 'battery_box') {
      const accepted = this.getBatteryBox(node.ownerId).acceptCharge(power);
      if (accepted.lt(power)) fail('power-internal', '电池箱未接收完已分配的充电功率');
      return;
    }
    fail('power-internal', '变压器输入节点不应直接作为外部受电端');
  }

  _runStepDown(transformer, sinkDemand) {
    const { high, lows } = transformer.nodes;
    if (this.direction(high) !== 'input') return;
    const upstream = this.linkedNode(high);
    if (!upstream || upstream.ownerType !== 'battery_box' || this.direction(upstream) !== 'output') return;
    const source = this.getBatteryBox(upstream.ownerId);
    const lowTier = transformer.lowTier;
    const highTier = transformer.highTier;
    const highCapacity = Rational.of(this.world.catalog.voltages[highTier] * BigInt(transformer.highAmps));
    const availableHigh = minQ(source.availableOutput(), highCapacity);
    if (!availableHigh.positive) return;
    const active = [];
    for (const low of lows) {
      if (low.linkId == null) continue;
      const sink = this.linkedNode(low);
      const demand = sinkDemand.get(sink.id) ?? ZERO;
      if (demand.positive) active.push({ low, sink, demand });
    }
    if (!active.length) return;
    const share = availableHigh.div(active.length);
    const allocations = active.map(({ low, sink, demand }) => ({
      low, sink, amount: minQ(share, demand),
    })).filter((allocation) => allocation.amount.positive);
    let total = ZERO;
    for (const allocation of allocations) total = total.add(allocation.amount);
    if (!total.positive) return;
    const supplied = source.supplyPower(total);
    if (supplied.lt(total)) fail('power-internal', '变压器取电不足已分配的输出');
    for (const allocation of allocations) this._acceptAtSink(allocation.sink, allocation.amount);
    transformer.stats.converted = transformer.stats.converted.add(total);
  }

  _runStepUp(transformer, sinkDemand) {
    const { high, lows } = transformer.nodes;
    if (high.linkId == null) return;
    const sink = this.linkedNode(high);
    const demand = sinkDemand.get(sink.id) ?? ZERO;
    if (!demand.positive) return;
    const highCapacity = Rational.of(this.world.catalog.voltages[transformer.highTier] * BigInt(transformer.highAmps));
    const target = minQ(demand, highCapacity);
    if (!target.positive) return;
    const sources = [];
    for (const low of lows) {
      if (low.linkId == null) continue;
      const upstream = this.linkedNode(low);
      if (!upstream || upstream.ownerType !== 'battery_box' || this.direction(upstream) !== 'output') continue;
      const box = this.getBatteryBox(upstream.ownerId);
      if (box.availableOutput().positive) sources.push(box);
    }
    if (!sources.length) return;
    const each = target.div(sources.length);
    let suppliedTotal = ZERO;
    for (const source of sources) suppliedTotal = suppliedTotal.add(source.supplyPower(each));
    if (!suppliedTotal.positive) return;
    this._acceptAtSink(sink, suppliedTotal);
    transformer.stats.converted = transformer.stats.converted.add(suppliedTotal);
  }

  /**
   * 每刻先从电池箱/变压器把电送进机器直属输入节点或充电电池箱，再跑机器。
   * 变压器低侧只对“有需求的已连接节点”均分；不够整安培时按有理数计算。
   */
  tick() {
    const sinkDemand = this.world._directSinkDemands();
    for (const box of this.batteryBoxes.values()) {
      if (box.mode !== 'input' || box.node.linkId == null) continue;
      const demand = box.chargingRequest();
      if (demand.positive) sinkDemand.set(box.nodeId, demand);
    }
    for (const transformer of this.transformers.values()) {
      if (transformer.mode === 'stepDown') this._runStepDown(transformer, sinkDemand);
      else this._runStepUp(transformer, sinkDemand);
    }
    // 变压器输出接机器/电池箱的情况已经在上一步直接入仓。剩下的是电池箱直供。
    for (const [sinkNodeId, demand] of sinkDemand) {
      if (!demand.positive) continue;
      const sink = this.getNode(sinkNodeId);
      if (sink.linkId == null) continue;
      const upstream = this.linkedNode(sink);
      if (upstream.ownerType !== 'battery_box' || this.direction(upstream) !== 'output') continue;
      const source = this.getBatteryBox(upstream.ownerId);
      const delivered = source.supplyPower(demand);
      this._acceptAtSink(sink, delivered);
    }
  }

  toState() {
    return {
      nodes: [...this.nodes.values()].map((node) => ({ ...node })),
      links: [...this.links.values()].map((link) => ({ ...link })),
      batteryBoxes: [...this.batteryBoxes.values()].map((box) => box.toState()),
      transformers: [...this.transformers.values()].map((transformer) => transformer.toState()),
    };
  }

  static fromState(world, state) {
    const power = new PowerNetwork(world);
    for (const node of state.nodes ?? []) power.keepNode(node);
    for (const link of state.links ?? []) {
      const linkCopy = { ...link };
      power.links.set(linkCopy.id, linkCopy);
    }
    for (const boxState of state.batteryBoxes ?? []) {
      const box = BatteryBox.fromState(power, boxState);
      power.batteryBoxes.set(box.id, box);
    }
    for (const transformerState of state.transformers ?? []) {
      const transformer = Transformer.fromState(power, transformerState);
      power.transformers.set(transformer.id, transformer);
    }
    for (const link of power.links.values()) {
      const from = power.getNode(link.from);
      const to = power.getNode(link.to);
      from.linkId = link.id;
      to.linkId = link.id;
    }
    return power;
  }
}

module.exports = {
  PowerNetwork,
  BatteryBox,
  Transformer,
  LOW_NODE_COUNT,
  ZERO,
  waterFill,
};
