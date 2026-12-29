'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./errors.js');
const { big, smallInt } = require('./util.js');

const DEFAULT_DATA = path.join(__dirname, '..', 'data', 'world-data.json');

/**
 * 只读资料层。它把导出记录整理成规则执行器可核对的形状，不携带世界状态。
 * 任何尚无法从数据或已确认口径判断的字段都进入 recipe.issues，而不是被忽略。
 */
class Catalog {
  constructor(data) {
    if (!data || data.schema !== 1) fail('bad-catalog', '资料版本不支持');
    this.data = data;
    this.snapshot = data.snapshot;
    this.tiers = [...data.tiers];
    this.voltages = data.voltages.map((v) => big(v, '电压'));
    this.recipeVoltages = data.recipeVoltages.map((v) => big(v, '配方电压'));
    this.items = data.items ?? {};
    this.itemTags = data.itemTags ?? {};
    this.fluidTags = data.fluidTags ?? {};
    this.storagePartsByKey = new Map();
    this.storagePartsById = new Map();
    for (const part of data.storageParts ?? []) {
      const normalized = {
        ...part,
        itemStackLimit: part.itemStackLimit === null || part.itemStackLimit === undefined
          ? null
          : Number(part.itemStackLimit),
        fluidCapacityPerCell: big(part.fluidCapacityPerCell ?? 0, '流体格容量'),
      };
      this.storagePartsByKey.set(`${part.kind}:${part.variant}:${part.tier}`, normalized);
      this.storagePartsById.set(part.id, normalized);
    }
    this.batteryBuffersById = new Map();
    for (const box of data.batteryBuffers ?? []) {
      this.batteryBuffersById.set(box.id, { ...box });
    }
    this.batteriesById = new Map();
    for (const battery of data.batteries ?? []) {
      this.batteriesById.set(battery.id, {
        ...battery,
        capacity: big(battery.capacity, '电池容量', { positive: true }),
      });
    }
    this.transformersById = new Map();
    for (const transformer of data.transformers ?? []) {
      this.transformersById.set(transformer.id, { ...transformer });
    }
    this.machineDefs = {};
    this.recipes = {};
    this.handcrafts = {};

    for (const [id, raw] of Object.entries(data.machines ?? {})) {
      const tooltip = raw.tooltip ?? [];
      this.machineDefs[id] = {
        id,
        name: raw.name ?? id,
        tier: raw.tier,
        multiblock: raw.multiblock === true,
        types: [...(raw.types ?? [])],
        tooltip: [...tooltip],
        electric: raw.electric === true,
        // 仅用于超频规则选择的提示线索；机制仍需运行时代码复核。
        losslessOverclock: tooltip.some((line) => /超频不会损失能效|无损超频/.test(line)),
      };
    }
    for (const [id, raw] of Object.entries(data.recipes ?? {})) {
      this.recipes[id] = this._normalizeRecipe(raw);
    }
    for (const [id, raw] of Object.entries(data.handcrafts ?? {})) {
      this.handcrafts[id] = {
        id,
        type: raw.type ?? 'minecraft:crafting',
        inputs: (raw.inputs ?? []).map((input) => {
          if (input.kind !== 'item') fail('bad-catalog', `手工配方 ${id} 含非物品输入`);
          return {
            kind: 'item',
            count: big(input.count ?? 1, '手工输入数量', { positive: true }),
            matchIds: this._matchIds('item', input),
          };
        }),
        outputs: (raw.outputs ?? []).map((output) => {
          if (output.kind !== 'item' || !output.item) fail('bad-catalog', `手工配方 ${id} 含非物品输出`);
          return {
            kind: 'item',
            key: output.item,
            count: big(output.count ?? 1, '手工输出数量', { positive: true }),
          };
        }),
        strippedTools: [...(raw.strippedTools ?? [])],
      };
    }
  }

  static loadDefault() {
    return new Catalog(JSON.parse(fs.readFileSync(DEFAULT_DATA, 'utf8')));
  }

  _normalizeRecipe(raw) {
    const issues = [];
    const inputs = [];
    const outputs = [];
    for (const port of raw.inputs ?? []) {
      if (port.kind === 'unsupported') {
        issues.push(`未识别输入：${port.reason}`);
        continue;
      }
      if (port.kind === 'circuit') {
        inputs.push({ kind: 'circuit', configuration: smallInt(port.configuration, '电路配置', { min: 0 }) });
        continue;
      }
      if (port.kind === 'item') {
        const matchIds = this._matchIds('item', port);
        if (!matchIds.length) issues.push(`标签没有成员：${port.tag}`);
        inputs.push({
          kind: 'item',
          count: big(port.count, '物品输入数量', { positive: true }),
          matchIds,
          consumes: port.consumes !== false,
        });
        continue;
      }
      if (port.kind === 'fluid') {
        const matchIds = this._matchIds('fluid', port);
        if (!matchIds.length) issues.push(`流体标签没有成员：${port.tag}`);
        inputs.push({
          kind: 'fluid',
          amount: big(port.amount, '流体输入量', { positive: true }),
          matchIds,
          consumes: port.consumes !== false,
        });
        continue;
      }
      issues.push(`未实现输入槽：${port.kind}`);
    }
    for (const port of raw.outputs ?? []) {
      if (port.kind !== 'item' && port.kind !== 'fluid') {
        issues.push(`未识别输出：${port.kind}`);
        continue;
      }
      if (port.guaranteed !== true) {
        issues.push('概率产物与概率附加产出尚未纳入首版');
        continue;
      }
      if (port.kind === 'item') {
        if (!port.item) {
          issues.push('输出物品缺少具体注册名');
          continue;
        }
        outputs.push({ kind: 'item', key: port.item, count: big(port.count, '物品产出数量', { positive: true }) });
      } else {
        if (!port.item) {
          issues.push('输出流体缺少具体注册名');
          continue;
        }
        outputs.push({ kind: 'fluid', key: port.item, amount: big(port.amount, '流体产出量', { positive: true }) });
      }
    }
    if (!(raw.duration > 0)) issues.push('配方时长不是正整数');
    if (Object.keys(raw.otherTickInputs ?? {}).length) issues.push('每刻消耗物品或流体尚未实现');
    if (Object.keys(raw.otherTickOutputs ?? {}).length) issues.push('每刻产出物品或流体尚未实现');
    if ((raw.euOutPerTick ?? 0) > 0) issues.push('发电配方另由发电设施规则处理，当前未接入');
    if ((raw.conditions ?? []).length) {
      issues.push(`配方条件尚未接入：${raw.conditions.map((c) => c.type).join('、')}`);
    }
    const chanceLogic = raw.chanceLogic ?? {};
    for (const side of Object.values(chanceLogic)) {
      if (side && typeof side === 'object' && Object.keys(side).length) {
        issues.push('概率逻辑尚未实现');
        break;
      }
    }
    return {
      id: raw.id,
      type: raw.type,
      duration: raw.duration,
      recipeTier: raw.recipeTier,
      euPerTick: big(raw.euPerTick ?? 0, '配方 EU/t'),
      inputs,
      outputs,
      conditions: raw.conditions ?? [],
      issues,
    };
  }

  _matchIds(kind, port) {
    if (port.item) return [port.item];
    if (!port.tag) return [];
    return kind === 'item' ? [...(this.itemTags[port.tag] ?? [])] : [...(this.fluidTags[port.tag] ?? [])];
  }

  recipe(id) {
    const recipe = this.recipes[id];
    if (!recipe) fail('unknown-recipe', `资料中没有配方 ${id}`);
    return recipe;
  }

  machine(id) {
    const machine = this.machineDefs[id];
    if (!machine) fail('unknown-machine', `资料中没有机器 ${id}`);
    return machine;
  }

  hasItem(id) {
    return Object.hasOwn(this.items, id);
  }

  item(id) {
    return this.items[id] ?? { stack: 64, name: id };
  }

  stackLimit(itemId) {
    return Math.max(1, Number(this.item(itemId).stack) || 64);
  }

  itemName(id) {
    return this.item(id).name ?? id;
  }

  machineName(id) {
    return this.machineDefs[id]?.name ?? id;
  }

  handcraft(id) {
    const recipe = this.handcrafts[id];
    if (!recipe) fail('unknown-handcraft', `资料中没有手工配方 ${id}`);
    return recipe;
  }

  storagePart(kind, variant, tier) {
    const part = this.storagePartsByKey.get(`${kind}:${variant}:${tier}`);
    if (!part) fail('unknown-storage-part', `资料中没有 ${variant} ${kind}（${tier} 级）`);
    return part;
  }

  storagePartById(id) {
    const part = this.storagePartsById.get(id);
    if (!part) fail('unknown-storage-part', `资料中没有存储部件 ${id}`);
    return part;
  }

  batteryBuffer(id) {
    const box = this.batteryBuffersById.get(id);
    if (!box) fail('unknown-battery-buffer', `资料中没有电池箱 ${id}`);
    return box;
  }

  battery(id) {
    const battery = this.batteriesById.get(id);
    if (!battery) fail('unknown-battery', `资料中没有电池 ${id}`);
    return battery;
  }

  transformer(id) {
    const transformer = this.transformersById.get(id);
    if (!transformer) fail('unknown-transformer', `资料中没有变压器 ${id}`);
    return transformer;
  }
}

module.exports = { Catalog, DEFAULT_DATA };
