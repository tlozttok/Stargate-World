'use strict';

const { fail, WorldError } = require('./errors.js');
const { big } = require('./util.js');

/**
 * 费用数字是占位政策，不等于 GTL 资料。可由中央通过 setFees 调整。
 * 世界层只记应收服务费，不持有公司或玩家的货币账户。
 */
const DEFAULT_FEES = Object.freeze({
  handcraftFee: 10n,
  repairBaseFee: 10n,
  repairPerProblemFee: 10n,
});

function defaultStats() {
  return {
    craftsDone: 0,
    repairsDone: 0,
    failedCrafts: 0,
    feesDue: 0n,
  };
}

/**
 * 中央人工：手工合成与维修分开排队、分开计数；
 * 每刻至多执行一个手工任务、至多执行一次维修。工具不再作为实物输入。
 */
class LaborService {
  constructor(world, fees = {}) {
    this.world = world;
    this.fees = {
      handcraftFee: big(fees.handcraftFee ?? DEFAULT_FEES.handcraftFee, '手工人工费'),
      repairBaseFee: big(fees.repairBaseFee ?? DEFAULT_FEES.repairBaseFee, '维修基础费'),
      repairPerProblemFee: big(
        fees.repairPerProblemFee ?? DEFAULT_FEES.repairPerProblemFee,
        '每项维护问题费',
      ),
    };
    this.craftQueue = [];
    this.repairQueue = [];
    this.stats = defaultStats();
  }

  setFees(partial = {}) {
    const next = { ...this.fees };
    for (const key of ['handcraftFee', 'repairBaseFee', 'repairPerProblemFee']) {
      if (partial[key] !== undefined) next[key] = big(partial[key], key);
    }
    this.fees = next;
    this.world._log('laborFeesChanged', { ...this.fees });
    return { ...this.fees };
  }

  _itemStorage(storageId, label) {
    const storage = this.world.storages.get(storageId);
    if (!storage) fail('unknown-storage', `${label}储存器 ${storageId} 不存在`);
    if (storage.kind !== 'item') fail('wrong-storage-kind', `${label}需要物品储存器`);
    return storage;
  }

  _planCraftInputs(storage, recipe) {
    const available = new Map(storage.counts('item'));
    const consumption = new Map();
    for (const input of recipe.inputs) {
      let remaining = input.count;
      for (const key of input.matchIds) {
        if (!remaining) break;
        const have = available.get(key) ?? 0n;
        if (!have) continue;
        const take = have < remaining ? have : remaining;
        available.set(key, have - take);
        consumption.set(key, (consumption.get(key) ?? 0n) + take);
        remaining -= take;
      }
      if (remaining > 0n) {
        fail('missing-material', `手工配方 ${recipe.id} 缺少 ${remaining} 件 ${
          input.matchIds.join(' / ')
        }`, { recipe: recipe.id, missing: remaining });
      }
    }
    return [...consumption].map(([key, count]) => ({ key, count }));
  }

  _planCraftOutputs(storage, recipe) {
    const extra = new Map();
    for (const output of recipe.outputs) {
      const taken = storage.maxAccept('item', output.key, output.count, extra);
      if (taken !== output.count) {
        fail('storage-full', `手工产出 ${output.count} × ${output.key} 放不进目标储存器`);
      }
      extra.set(output.key, (extra.get(output.key) ?? 0n) + taken);
    }
  }

  _validateCraft(job) {
    const recipe = this.world.catalog.handcraft(job.recipeId);
    const from = this._itemStorage(job.from, '手工原料');
    const to = this._itemStorage(job.to, '手工产出');
    const consumption = this._planCraftInputs(from, recipe);
    this._planCraftOutputs(to, recipe);
    return { recipe, from, to, consumption };
  }

  requestCraft(recipeId, { from, to } = {}) {
    const recipe = this.world.catalog.handcraft(recipeId);
    const job = {
      id: this.world.nextId('craft'),
      type: 'craft',
      recipeId: recipe.id,
      from,
      to,
      submittedAt: this.world.tick,
      status: 'queued',
    };
    this._validateCraft(job);
    this.craftQueue.push(job);
    this.world._log('handcraftQueued', { job: job.id, recipe: recipe.id, from, to });
    return job;
  }

  requestRepair(machineId) {
    const machine = this.world.machines.get(machineId);
    if (!machine) fail('unknown-machine-instance', `没有机器实例 ${machineId}`);
    if (!machine.maintenance.hatchId) fail('no-maintenance-hatch', '这台机器没有维护仓');
    if (!machine.maintenance.problems.length) fail('no-maintenance-problems', '这台机器目前没有维护问题');
    if (this.repairQueue.some((job) => job.machineId === machineId)) {
      fail('repair-already-queued', '这台机器已经有一张维修单在排队');
    }
    const job = {
      id: this.world.nextId('repair'),
      type: 'repair',
      machineId,
      submittedAt: this.world.tick,
      status: 'queued',
    };
    this.repairQueue.push(job);
    this.world._log('repairQueued', { job: job.id, machine: machineId });
    return job;
  }

  _runCraft(job) {
    try {
      const { recipe, from, to, consumption } = this._validateCraft(job);
      const consumedLots = [];
      for (const entry of consumption) {
        const pieces = from.remove('item', entry.key, entry.count);
        for (const piece of pieces) {
          consumedLots.push({
            lotId: piece.lotId,
            key: piece.key,
            amount: piece.amount,
            origin: piece.origin,
            via: piece.via,
          });
        }
      }
      const outputLots = [];
      for (const output of recipe.outputs) {
        const lot = to.add('item', output.key, output.count, {
          origin: `labor:${job.id}`,
          meta: { jobId: job.id, recipeId: recipe.id },
        });
        outputLots.push(lot.id);
      }
      const fee = this.fees.handcraftFee;
      this.stats.craftsDone++;
      this.stats.feesDue += fee;
      job.status = 'done';
      job.fee = fee;
      this.world._log('handcraftCompleted', {
        job: job.id,
        recipe: recipe.id,
        from: job.from,
        to: job.to,
        fee,
        consumedLots,
        outputLots,
        strippedTools: recipe.strippedTools,
      });
    } catch (error) {
      if (!(error instanceof WorldError)) throw error;
      job.status = 'failed';
      job.error = { code: error.code, message: error.message };
      this.stats.failedCrafts++;
      this.world._log('handcraftFailed', {
        job: job.id,
        recipe: job.recipeId,
        code: error.code,
        message: error.message,
      });
    }
  }

  _runRepair(job) {
    const machine = this.world.machines.get(job.machineId);
    if (!machine) {
      job.status = 'failed';
      job.error = { code: 'unknown-machine-instance', message: '维修对象机器已不存在' };
      this.world._log('repairFailed', { job: job.id, machine: job.machineId });
      return;
    }
    const problems = [...machine.maintenance.problems];
    if (!problems.length) {
      job.status = 'cancelled';
      this.world._log('repairSkipped', { job: job.id, machine: job.machineId, reason: '已经没有维护问题' });
      return;
    }
    const fee = this.fees.repairBaseFee + this.fees.repairPerProblemFee * BigInt(problems.length);
    machine.setMaintenanceProblems([]);
    this.stats.repairsDone++;
    this.stats.feesDue += fee;
    job.status = 'done';
    job.fee = fee;
    job.repaired = problems;
    this.world._log('maintenanceRepaired', {
      job: job.id,
      machine: job.machineId,
      problems,
      fee,
      automatic: machine.maintenance.automatic,
    });
  }

  tick() {
    if (this.craftQueue.length) this._runCraft(this.craftQueue.shift());
    if (this.repairQueue.length) this._runRepair(this.repairQueue.shift());
  }

  toState() {
    return {
      fees: { ...this.fees },
      craftQueue: this.craftQueue.map((job) => structuredClone(job)),
      repairQueue: this.repairQueue.map((job) => structuredClone(job)),
      stats: { ...this.stats },
    };
  }

  static fromState(world, state = {}) {
    const labor = new LaborService(world, state.fees ?? {});
    labor.craftQueue = (state.craftQueue ?? []).map((job) => structuredClone(job));
    labor.repairQueue = (state.repairQueue ?? []).map((job) => structuredClone(job));
    labor.stats = { ...defaultStats(), ...(state.stats ?? {}) };
    return labor;
  }
}

module.exports = { LaborService, DEFAULT_FEES };
