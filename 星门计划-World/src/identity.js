'use strict';

const crypto = require('node:crypto');
const { fail } = require('./errors.js');

const scrypt = (secret, salt) => crypto.scryptSync(String(secret), salt, 32);

function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: scrypt(secret, Buffer.from(salt, 'hex')).toString('hex') };
}

function verifySecret(secret, record) {
  if (!record?.salt || !record?.hash) return false;
  const actual = scrypt(secret, Buffer.from(record.salt, 'hex'));
  const expected = Buffer.from(record.hash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function cleanName(name, label) {
  if (typeof name !== 'string') fail('bad-name', `${label}名称应为文字`);
  const text = name.trim();
  if (!text || Array.from(text).length > 48) fail('bad-name', `${label}名称应为 1 至 48 个字符`);
  return text;
}

function cleanSecret(secret) {
  if (typeof secret !== 'string' || !secret.length || secret.length > 200) {
    fail('bad-credential', '认证口令或密钥格式无效');
  }
  return secret;
}

/**
 * 中央身份登记：
 * - 自然操作者：登录认证、发起操作的唯一人类身份。
 * - 经济人：经济行为主体，可被多个自然操作者代表，也可自己认证。
 * - 授权关系：中央记录哪些自然操作者可以代表哪些经济人。
 * 公司不属于这里，也不持有登录凭证。
 */
class IdentityRegistry {
  constructor() {
    this.operators = new Map();
    this.economicPersons = new Map();
    this.authorities = [];
    this.companies = new Map();
    this.companyRoles = [];
  }

  registerOperator({ id, name, password, now = 0 }) {
    const label = cleanName(name, '操作者');
    check(Array.from(label).length <= 48);
    checkSecret(password);
    if ([...this.operators.values()].some((entry) => entry.name === label)) {
      fail('operator-exists', `操作者名称「${label}」已存在`);
    }
    if (this.operators.has(id)) fail('operator-exists', `操作者 ${id} 已存在`);
    const credential = hashSecret(password);
    const operator = {
      id,
      name: label,
      kind: 'natural',
      salt: credential.salt,
      passwordHash: credential.hash,
      status: 'active',
      createdAt: now,
    };
    this.operators.set(id, operator);
    return operator;
  }

  authenticateOperator(name, password) {
    const label = cleanName(name, '操作者');
    checkSecret(password);
    const operator = [...this.operators.values()].find((entry) => entry.name === label);
    if (!operator || operator.status !== 'active' || !verifySecret(password, {
      salt: operator.salt, hash: operator.passwordHash,
    })) {
      fail('bad-credentials', '操作者名称或口令不正确');
    }
    return operator;
  }

  operator(id) {
    const operator = this.operators.get(id);
    if (!operator) fail('unknown-operator', `没有自然操作者 ${id}`);
    return operator;
  }

  publicOperator(operator) {
    return { id: operator.id, name: operator.name, kind: operator.kind, status: operator.status };
  }

  registerEconomicPerson({ id, authorityId, name, operatorId, now = 0 }) {
    const creator = this.operator(operatorId);
    if (creator.status !== 'active') fail('inactive-operator', '操作者已停用');
    const label = cleanName(name, '经济人');
    if ([...this.economicPersons.values()].some((entry) => entry.name === label)) {
      fail('economic-person-exists', `经济人名称「${label}」已存在`);
    }
    if (this.economicPersons.has(id)) fail('economic-person-exists', `经济人 ${id} 已存在`);
    const apiKey = crypto.randomBytes(24).toString('base64url');
    const credential = hashSecret(apiKey);
    const economicPerson = {
      id,
      name: label,
      salt: credential.salt,
      apiKeyHash: credential.hash,
      status: 'active',
      createdAt: now,
      registeredBy: operatorId,
    };
    this.economicPersons.set(id, economicPerson);
    this.authorities.push({
      id: authorityId ?? `authority-${id}`,
      operatorId,
      economicPersonId: id,
      scopes: ['*'],
      status: 'active',
      createdAt: now,
    });
    return { economicPerson, apiKey };
  }

  authenticateEconomicPerson(id, apiKey) {
    const economicPerson = this.economicPersons.get(id);
    if (!economicPerson || economicPerson.status !== 'active' || !verifySecret(apiKey, {
      salt: economicPerson.salt, hash: economicPerson.apiKeyHash,
    })) {
      fail('bad-credentials', '经济人编号或认证密钥不正确');
    }
    return economicPerson;
  }

  economicPerson(id) {
    const economicPerson = this.economicPersons.get(id);
    if (!economicPerson) fail('unknown-economic-person', `没有经济人 ${id}`);
    return economicPerson;
  }

  publicEconomicPerson(economicPerson) {
    return {
      id: economicPerson.id,
      name: economicPerson.name,
      status: economicPerson.status,
      registeredBy: economicPerson.registeredBy,
    };
  }

  activeAuthority(operatorId, economicPersonId) {
    return this.authorities.find((entry) => entry.operatorId === operatorId
      && entry.economicPersonId === economicPersonId
      && entry.status === 'active');
  }

  authorizeOperator({ id, operatorId, economicPersonId, grantedBy, scopes = ['*'], now = 0 }) {
    this.operator(operatorId);
    this.economicPerson(economicPersonId);
    const granter = this.activeAuthority(grantedBy, economicPersonId);
    if (!granter) fail('no-authority', '当前操作者无权代表该经济人，不能再授权他人');
    if (this.activeAuthority(operatorId, economicPersonId)) {
      fail('authority-exists', '该操作者已获授权代表这个经济人');
    }
    if (!Array.isArray(scopes) || !scopes.length || scopes.some((scope) => typeof scope !== 'string')) {
      fail('bad-authority', '授权范围应为非空字符串列表');
    }
    const record = {
      id,
      operatorId,
      economicPersonId,
      scopes: [...new Set(scopes)],
      status: 'active',
      createdAt: now,
      grantedBy,
    };
    this.authorities.push(record);
    return record;
  }

  revokeAuthority(authorityId, byOperatorId) {
    const record = this.authorities.find((entry) => entry.id === authorityId);
    if (!record) fail('unknown-authority', `没有授权记录 ${authorityId}`);
    if (!this.activeAuthority(byOperatorId, record.economicPersonId)) {
      fail('no-authority', '当前操作者无权变更这个经济人的授权');
    }
    record.status = 'revoked';
    record.revokedAt = record.revokedAt ?? 0;
    record.revokedBy = byOperatorId;
    return record;
  }

  authorizedEconomicPersons(operatorId) {
    return [...new Set(this.authorities
      .filter((entry) => entry.status === 'active' && entry.operatorId === operatorId)
      .map((entry) => entry.economicPersonId))]
      .map((id) => this.economicPersons.get(id))
      .filter((entry) => entry && entry.status === 'active');
  }

  registerCompany({ id, name, economicPersonId, now = 0 }) {
    const creator = this.economicPerson(economicPersonId);
    if (creator.status !== 'active') fail('inactive-economic-person', '经济人已停用');
    const label = cleanName(name, '公司');
    if ([...this.companies.values()].some((entry) => entry.name === label)) {
      fail('company-exists', `公司名称「${label}」已存在`);
    }
    if (this.companies.has(id)) fail('company-exists', `公司 ${id} 已存在`);
    const company = { id, name: label, status: 'active', createdAt: now, registeredBy: economicPersonId };
    this.companies.set(id, company);
    this.companyRoles.push({
      id,
      companyId: id,
      economicPersonId,
      roles: ['owner', 'controller', 'manager'],
      status: 'active',
      createdAt: now,
    });
    return company;
  }

  company(id) {
    const company = this.companies.get(id);
    if (!company) fail('unknown-company', `没有公司 ${id}`);
    return company;
  }

  controlsCompany(economicPersonId, companyId) {
    return this.companyRoles.some((entry) => entry.status === 'active'
      && entry.economicPersonId === economicPersonId
      && entry.companyId === companyId
      && entry.roles.some((role) => ['owner', 'controller', 'manager'].includes(role)));
  }

  companiesFor(economicPersonId) {
    return this.companyRoles
      .filter((entry) => entry.status === 'active' && entry.economicPersonId === economicPersonId
        && entry.roles.some((role) => ['owner', 'controller', 'manager'].includes(role)))
      .map((entry) => this.companies.get(entry.companyId))
      .filter((entry) => entry && entry.status === 'active');
  }

  publicCompany(company) {
    return { id: company.id, name: company.name, status: company.status, registeredBy: company.registeredBy };
  }

  toState() {
    return {
      operators: [...this.operators.values()].map((entry) => ({ ...entry })),
      economicPersons: [...this.economicPersons.values()].map((entry) => ({ ...entry })),
      authorities: this.authorities.map((entry) => ({ ...entry, scopes: [...entry.scopes] })),
      companies: [...this.companies.values()].map((entry) => ({ ...entry })),
      companyRoles: this.companyRoles.map((entry) => ({ ...entry, roles: [...entry.roles] })),
    };
  }

  static fromState(state = {}) {
    const registry = new IdentityRegistry();
    for (const operator of state.operators ?? []) registry.operators.set(operator.id, { ...operator });
    for (const person of state.economicPersons ?? []) registry.economicPersons.set(person.id, { ...person });
    registry.authorities = (state.authorities ?? []).map((entry) => ({ ...entry, scopes: [...entry.scopes] }));
    for (const company of state.companies ?? []) registry.companies.set(company.id, { ...company });
    registry.companyRoles = (state.companyRoles ?? []).map((entry) => ({ ...entry, roles: [...entry.roles] }));
    return registry;
  }
}

function check(condition) {
  if (!condition) fail('bad-name', '操作者名称过长');
}

function checkSecret(password) {
  cleanSecret(password);
  if (password.length < 4) fail('bad-credential', '操作者口令至少 4 个字符');
}

module.exports = { IdentityRegistry, hashSecret, verifySecret };
