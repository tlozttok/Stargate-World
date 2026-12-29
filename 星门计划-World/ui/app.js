'use strict';

(() => {
  const app = document.getElementById('app');
  const TABS = [
    ['identity', '身份与登记'],
    ['plot', '地皮'],
    ['overview', '总览'],
    ['production', '生产'],
    ['storage', '仓储'],
    ['power', '电力'],
    ['labor', '人工'],
    ['data', '资料'],
  ];
  const state = {
    token: localStorage.getItem('stargate.solo.token') || '',
    view: null,
    tab: 'identity',
    epId: localStorage.getItem('stargate.solo.ep') || '',
    companyId: localStorage.getItem('stargate.solo.company') || '',
    stride: localStorage.getItem('stargate.solo.stride') || '5',
    running: false,
    timer: null,
    busy: false,
    notice: null,
    selectedPlot: null,
    plotLinkMode: false,
    plotSelection: [],
    nodeDraft: { type: null, firstKey: null, secondKey: null },
    collapsedCards: new Set(),
    openPipeFilters: new Set(),
    storageFilter: { query: '', plotId: '', facilityType: 'all' },
  };

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  const num = (value) => {
    const text = String(value ?? '');
    if (/^\d+$/.test(text)) return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (/^\d+\/\d+$/.test(text)) {
      const [n, d] = text.split('/').map(Number);
      return `${(n / d).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}（${text}）`;
    }
    return text;
  };
  const requestId = () => (crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const store = (key, value) => {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  };
  const byId = (items, id) => items.find((item) => item.id === id);
  const machineName = (view, id) => byId(view.machines, id)?.name ?? id;
  const storageName = (view, id) => {
    const storage = byId(view.storages, id);
    return storage ? (storage.locationLabel ?? storage.label) : id;
  };
  const nodeName = (view, id) => byId(view.power.nodes, id)?.label ?? id;
  const recipeLabel = (recipe) => `${recipe.outputs.join(' + ') || recipe.id} · ${recipe.duration} t / ${recipe.euPerTick} EU/t`;

  function setNotice(type, text) {
    state.notice = text ? { type, text } : null;
  }

  class ApiError extends Error {
    constructor(message, code = 'error', status = 0) {
      super(message);
      this.code = code;
      this.status = status;
    }
  }

  async function api(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) headers.authorization = `Bearer ${state.token}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      throw new ApiError('连接不到本机服务，请确认启动服务的窗口仍在运行。', 'network', 0);
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      throw new ApiError('本机服务返回了无法识别的响应。', 'bad-response', response.status);
    }
    if (!response.ok) {
      throw new ApiError(data?.error?.message || `请求失败（HTTP ${response.status}）`, data?.error?.code || 'http-error', response.status);
    }
    return data;
  }

  function clearSessionAndRender(message) {
    stopRunning(null);
    state.token = '';
    state.view = null;
    state.epId = '';
    state.companyId = '';
    state.busy = false;
    state.selectedPlot = null;
    state.plotLinkMode = false;
    state.plotSelection = [];
    resetNodeDraft();
    state.collapsedCards = new Set();
    state.openPipeFilters = new Set();
    state.storageFilter = { query: '', plotId: '', facilityType: 'all' };
    store('stargate.solo.token', '');
    store('stargate.solo.ep', '');
    store('stargate.solo.company', '');
    renderAuth(message);
  }

  function handleAuthError(error) {
    if (error?.status === 401 || error?.code === 'unauthenticated') {
      clearSessionAndRender('登录已失效，请重新登录。');
      return true;
    }
    return false;
  }

  async function refreshViewFromServer(allowRetry = true) {
    const params = new URLSearchParams();
    if (state.epId) params.set('economicPersonId', state.epId);
    if (state.companyId) params.set('companyId', state.companyId);
    try {
      const view = await api(`/api/view?${params.toString()}`);
      state.view = view;
      state.epId = view.context.economicPersonId || '';
      state.companyId = view.context.companyId || '';
      store('stargate.solo.ep', state.epId);
      store('stargate.solo.company', state.companyId);
      return true;
    } catch (error) {
      if (handleAuthError(error)) return false;
      if (allowRetry && (error.code === 'no-authority' || error.code === 'company-not-controlled')) {
        if (state.companyId) {
          state.companyId = '';
          store('stargate.solo.company', '');
          return refreshViewFromServer(false);
        }
        if (state.epId) {
          state.epId = '';
          store('stargate.solo.ep', '');
          return refreshViewFromServer(false);
        }
      }
      throw error;
    }
  }

  async function reloadView() {
    try {
      const okay = await refreshViewFromServer();
      if (okay) render();
    } catch (error) {
      setNotice('err', error.message);
      render();
    }
  }

  async function sendCommand(type, payload, options = {}) {
    if (state.busy) return null;
    if (state.running) stopRunning(null);
    state.busy = true;
    const body = { requestId: requestId(), type, payload };
    if (options.econ !== false && state.epId) body.economicPersonId = state.epId;
    let result;
    try {
      result = await api('/api/commands', { method: 'POST', body });
    } catch (error) {
      state.busy = false;
      if (handleAuthError(error)) return null;
      setNotice('err', error.message);
      render();
      return null;
    }
    state.busy = false;
    if (result.status === 'applied') {
      let message = null;
      if (options.onSuccess) {
        const returned = options.onSuccess(result);
        if (typeof returned === 'string') message = returned;
      }
      if (!options.silent) {
        setNotice('ok', message || options.successText || `已完成：${type}`);
      }
    } else {
      setNotice('err', `${result.error.code}：${result.error.message}`);
      if (options.onRejected) options.onRejected(result);
    }
    await reloadView();
    return result;
  }

  function stopRunning(message) {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    state.running = false;
    if (message) setNotice('info', message);
  }

  function startRunning() {
    if (state.running) return;
    if (!state.view || !state.view.operator) {
      setNotice('info', '时间推进是自然操作者的会话操作；请先登录。');
      render();
      return;
    }
    state.running = true;
    setNotice('info', '正在推进时间；在输入框或下拉框操作时自动暂停。');
    render();
    runLoop();
  }

  async function runLoop() {
    if (!state.running) return;
    const active = document.activeElement;
    if (active && active.matches && active.matches('input,select,textarea')) {
      stopRunning('已自动暂停：正在编辑输入。');
      render();
      return;
    }
    if (state.busy) {
      state.timer = setTimeout(runLoop, 120);
      return;
    }
    state.busy = true;
    let result;
    let failure = null;
    try {
      result = await api('/api/commands', {
        method: 'POST',
        body: { requestId: requestId(), type: 'time.advance', payload: { ticks: Number(state.stride) } },
      });
    } catch (error) {
      failure = error;
    }
    state.busy = false;
    if (!state.running) return;
    if (failure) {
      if (handleAuthError(failure)) return;
      stopRunning(`推进失败：${failure.message}`);
      render();
      return;
    }
    if (result.status !== 'applied') {
      stopRunning(`推进被拒绝：${result.error.code} ${result.error.message}`);
      render();
      return;
    }
    try {
      const okay = await refreshViewFromServer();
      if (!okay) return;
    } catch (error) {
      stopRunning(`读取世界失败：${error.message}`);
      render();
      return;
    }
    if (state.running) {
      render();
      state.timer = setTimeout(runLoop, 240);
    }
  }

  /* ---------------- HTML rendering ---------------- */

  function renderNotice() {
    if (!state.notice) return '';
    const cls = state.notice.type === 'err' ? ' err' : state.notice.type === 'info' ? ' info' : '';
    return `<div class="notice${cls}" role="status">${esc(state.notice.text)}</div>`;
  }

  function renderAuth(message = '') {
    if (state.timer) clearTimeout(state.timer);
    state.running = false;
    state.timer = null;
    app.innerHTML = `
      <div class="auth-wrap">
        <div class="hero">
          <h1>星门计划 <small style="font-size:14px;font-weight:500;color:#5d7384;letter-spacing:0">单人工作台</small></h1>
          <p>没有 AI 经济体。你作为自然操作者登录，登记经济人并由中央记录代表授权，再以经济人名义登记或控制公司。公司持有车间和资产；公司不登录、不决策。</p>
        </div>
        ${message ? `<div class="notice err">${esc(message)}</div>` : ''}
        <div class="pair">
          <section class="card">
            <h2>登录自然操作者</h2>
            <p class="subtle">已有本机操作者凭证。</p>
            <form data-form="login">
              <div class="form-row">
                <label class="field grow">操作者名称<input name="name" autocomplete="username" required></label>
                <label class="field grow">口令<input name="password" type="password" autocomplete="current-password" required></label>
                <button class="primary" type="submit">登录</button>
              </div>
            </form>
          </section>
          <section class="card">
            <h2>注册自然操作者</h2>
            <p class="subtle">只创建登录身份；不会自动产生工坊、经济人或公司。</p>
            <form data-form="register-operator">
              <div class="form-row">
                <label class="field grow">操作者名称<input name="name" autocomplete="username" required maxlength="48"></label>
                <label class="field grow">口令（至少 4 个字符）<input name="password" type="password" minlength="4" autocomplete="new-password" required></label>
                <button class="primary" type="submit">注册并登录</button>
              </div>
            </form>
          </section>
        </div>
        <section class="card">
          <h3>三层身份</h3>
          <div class="identity-path"><span>自然操作者 · 登录与代表</span><i>→ 授权 →</i><span>经济人 · 作出经济行为</span><i>→ 控制 →</i><span>公司 · 持有资产与账户</span></div>
          <p class="subtle">以后 AI 经济体也登记为经济人，使用同一套命令；不会借用你的自然操作者身份。</p>
        </section>
      </div>`;
  }

  function renderTopbar(view) {
    const op = view.operator;
    const ctx = view.context;
    const ep = byId(view.economicPersons, ctx.economicPersonId);
    const company = byId(view.companies, ctx.companyId);
    return `
      <div class="topbar">
        <div class="inner">
          <div class="brand">星门计划<small>单人工作台</small></div>
          <div class="who"><b>自然操作者</b> ${esc(op?.name ?? '—')}<br>
            <b>代表经济人</b> ${esc(ep?.name ?? '尚未选择')}　<b>公司</b> ${esc(company?.name ?? '尚未登记')}</div>
          <div class="top-actions">
            <span class="who">第 <b>${esc(view.tick)}</b> 刻　${state.running ? '运行中' : '已暂停'}</span>
            <button type="button" data-act="step" ${state.busy ? 'disabled' : ''}>走一刻 +1</button>
            <button type="button" class="primary" data-act="run">${state.running ? '暂停' : '运行'}</button>
            <label class="who">步长
              <select id="stride" aria-label="每次推进刻数">
                ${[['1', '1 刻'], ['5', '5 刻'], ['25', '25 刻']].map(([value, label]) => `<option value="${value}" ${state.stride === value ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
            </label>
            <button type="button" data-act="refresh">刷新</button>
            <button type="button" data-act="logout">退出登录</button>
          </div>
        </div>
      </div>
      <div class="nav-wrap"><nav class="nav" aria-label="工作台栏目">
        ${TABS.map(([key, label]) => `<button type="button" data-act="tab" data-id="${key}" class="${state.tab === key ? 'on' : ''}">${esc(label)}</button>`).join('')}
      </nav></div>`;
  }

  function memberList(items, activeId, kind) {
    if (!items.length) return `<p class="empty">还没有${kind === 'ep' ? '经济人' : '公司'}。</p>`;
    return `<div class="member-list">${items.map((item) => `
      <div class="member ${item.id === activeId ? 'active' : ''}">
        <div><b>${esc(item.name)}</b><small>${esc(item.id)}${item.id === activeId ? ' · 当前' : ''}</small></div>
        ${item.id === activeId ? '<span class="badge ok">当前</span>' : `<button type="button" data-act="${kind === 'ep' ? 'use-ep' : 'use-company'}" data-id="${esc(item.id)}">以它行动</button>`}
      </div>`).join('')}</div>`;
  }

  function identityTab(view) {
    const activeEp = view.context.economicPersonId;
    const activeCompany = view.context.companyId;
    return `
      <div class="page-head"><div><h1>身份与登记</h1>
        <p class="subtle">自然操作者没有工坊和资产。中央记录你代表哪些经济人；经济人再登记或控制公司。</p></div></div>
      ${renderNotice()}
      <div class="pair">
        <section class="card">
          <h2>自然操作者</h2>
          <dl class="kv">
            <dt>登录身份</dt><dd><b>${esc(view.operator?.name ?? '—')}</b>（${esc(view.operator?.id ?? '—')}）</dd>
            <dt>属性</dt><dd>自然人 · 已认证</dd>
            <dt>工坊 / 资产</dt><dd>无。登录本身不带来任何机器、账户或公司。</dd>
          </dl>
          <p class="subtle">你使用界面发出的经济行为，会记录为“代表某个经济人”；公司只作为资产与统计归属。</p>
        </section>
        <section class="card">
          <h2>我获授权代表的经济人</h2>
          ${memberList(view.economicPersons, activeEp, 'ep')}
          <form data-form="register-economic-person">
            <div class="form-row">
              <label class="field grow">新经济人名称<input name="name" maxlength="48" required></label>
              <button class="primary" type="submit">登记经济人并授权给我</button>
            </div>
          </form>
          <p class="subtle">登记时中央自动记录：当前自然操作者有权代表这个经济人。一个经济人以后可再授权给其他自然操作者。经济人认证密钥只在登记成功时显示一次。</p>
        </section>
      </div>
      <div class="pair">
        <section class="card">
          <h2>当前经济人名下的公司</h2>
          ${activeEp ? memberList(view.companies, activeCompany, 'company') : '<p class="warn">请先登记并选择一个经济人。</p>'}
          ${activeEp ? `<form data-form="register-company">
            <div class="form-row">
              <label class="field grow">新公司名称<input name="name" maxlength="48" required></label>
              <button class="primary" type="submit">登记公司</button>
            </div>
          </form>
          <p class="subtle">公司由当前经济人登记并控制；公司持有资产、账户与合同，不登录、不决策。以后可支持多个经济人共同控制。</p>` : ''}
        </section>
        <section class="card">
          <h2>公司的地皮与启动箱</h2>
          ${!activeCompany ? '<p class="warn">请先选择或登记一个公司。</p>' : `
            <p><span class="badge ok">${view.sites.length} 块地皮</span><span class="badge">${view.machines.length} 台已部署机器</span><span class="badge">${esc(num(view.cash ?? '0'))} 币</span></p>
            <p class="subtle">登记公司时，中央把一块 16×16 空闲地皮和一只启动箱划给公司。启动箱在箱内放开局物资和设备套件；公司名下没有自动摆好的机器。</p>
            <div class="row">
              <button type="button" class="primary" data-act="tab" data-id="plot">查看地皮</button>
              <button type="button" data-act="tab" data-id="storage">打开仓储</button>
            </div>`}
        </section>
      </div>
      <section class="card">
        <h2>中央记录的授权与边界</h2>
        <div class="identity-path"><span>${esc(view.operator?.name ?? '操作者')}（自然操作者）</span><i>→ 中央授权代表 →</i>${view.economicPersons.length ? view.economicPersons.map((entry) => `<span>${esc(entry.name)}（经济人）</span>`).join('') : '<span>尚未登记经济人</span>'}</div>
        <p class="subtle">“经济人”不是公司，也不是自然人；它是作出经济行为的主体。资产、账户、合同和统计属于公司。公司不能直接发命令，必须由获授权的经济人通过自然操作者（或以后经济人自身的认证）来操作。</p>
      </section>`;
  }

  function storageContents(storage) {
    if (!storage.contents?.length) return '<div class="empty small">空</div>';
    return `<ul class="content-list">${storage.contents.map((entry) => `
      <li><span>${esc(entry.name)} <span class="muted small">${esc(entry.key)}</span></span><b>${esc(entry.amount)}</b></li>`).join('')}</ul>`;
  }

  function storageBox(storage) {
    const extra = storage.kind === 'item'
      ? `${storage.itemMode === 'huge' ? '巨型' : '普通'}物品 · ${esc(storage.slots)} 格`
      : `流体 · ${esc(num(storage.capacity))} mB`;
    return `<div class="content-box">
      <div class="row spread"><b>${esc(storage.label)}</b><span class="badge">${esc(storage.id)}</span></div>
      <div class="subtle">${esc(storage.role === 'container' ? '独立仓储' : storage.role === 'input' ? '机器输入' : storage.role === 'output' ? '机器输出' : storage.role || '')} · ${extra}</div>
      ${storageContents(storage)}
    </div>`;
  }

  function recentCommandsTable(view) {
    if (!view.recentCommands.length) return '<p class="empty">还没有操作记录。</p>';
    return `<div class="nowrap-scroll"><table><thead><tr><th>顺序</th><th>时刻</th><th>经济人</th><th>命令</th><th>结果</th></tr></thead><tbody>
      ${view.recentCommands.slice().reverse().map((entry) => `
      <tr><td>${esc(entry.seq)}</td><td>${esc(entry.tick)}</td><td>${esc(entry.by || '—')}</td><td><code>${esc(entry.type)}</code>${entry.admin ? ' <span class="badge warn">开发</span>' : ''}</td>
      <td>${entry.status === 'applied' ? '<span class="ok">已生效</span>' : `<span class="bad">拒绝 · ${esc(entry.error?.code)}</span><br><span class="small">${esc(entry.error?.message)}</span>`}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  function overviewTab(view) {
    if (!view.context.companyId) {
      return `<div class="page-head"><h1>总览</h1></div>${renderNotice()}<div class="card"><p>请先在“身份与登记”中选择经济人和公司。</p><button type="button" class="primary" data-act="tab" data-id="identity">去身份与登记</button></div>`;
    }
    const active = view.machines.filter((machine) => machine.process);
    const linkedCount = view.power.links.length;
    const batteryAll = view.power.batteryBoxes;
    const minePlots = view.plots.filter((plot) => plot.ownerCompanyId === view.context.companyId);
    return `
      <div class="page-head"><div><h1>总览</h1><p class="subtle">${esc(view.sites.map((site) => site.name).join('、'))} · 当前由 ${esc(view.economicPersons.find((ep) => ep.id === view.context.economicPersonId)?.name)} 代表公司行动</p></div></div>
      ${renderNotice()}
      <div class="three">
        <section class="card"><h2>时间</h2><p><b>第 ${esc(view.tick)} 刻</b>　${state.running ? '<span class="badge warn">运行中</span>' : '<span class="badge">已暂停</span>'}</p><p class="subtle">每次推进的是同一世界时钟；页面步长只决定每次发多少刻。</p></section>
        <section class="card"><h2>公司与地皮</h2><p>公司账面：<b>${esc(num(view.cash ?? '0'))} 币</b></p><p>地皮 ${minePlots.length} 块 · 机器 ${view.machines.length} 台</p><p>电池箱 ${batteryAll.length} 个 · 电力连接 ${linkedCount} 条 · 管道 ${view.pipes.length} 条</p></section>
        <section class="card"><h2>生产与人工</h2><p>在制 ${active.length} 批</p><p>手工队列 ${view.labor.craftQueue.length} 张 · 维修队列 ${view.labor.repairQueue.length} 张</p><p class="subtle">人工费应收（未扣账户）：${esc(num(view.labor.stats.feesDue))}</p></section>
      </div>
      <div class="pair">
        <section class="card">
          <h2>正在加工</h2>
          ${active.length === 0 ? '<p class="empty">当前没有机器在加工。</p>' : active.map((machine) => {
            const recipe = view.recipes.find((entry) => entry.id === machine.process.recipeId);
            const percent = Math.min(100, Math.round(machine.process.progress / machine.process.duration * 100));
            return `<div style="margin:10px 0"><div class="row spread"><b>${esc(machine.name)}</b><span>${machine.process.progress} / ${machine.process.duration} 刻</span></div>
              <div class="subtle">${esc(recipe ? recipeLabel(recipe) : machine.process.recipeId)} · 需求 ${esc(machine.process.euPerTick)} EU/t</div>
              <div class="progress"><span style="width:${percent}%"></span></div></div>`;
          }).join('')}
        </section>
        <section class="card">
          <h2>从这里开始</h2>
          <ol>
            <li><b>地皮：</b>点地图上的一块 16×16 地皮，页面自动跳到下方的卡片操作区；空地皮可在测试期免费取得。</li>
            <li><b>在箱子里部署：</b>展开地皮上的启动箱卡片，在“可部署设施”里点“取出并部署到本地皮”；卷板机、组装机、电池箱等会变成新卡片。</li>
            <li><b>同地皮连线：</b>在卡片上依次点一个输出节点和一个输入节点：物流节点连成管道，能源节点连成供电连接，确认前会显示类型、成本或无法连接的原因。</li>
            <li><b>跨地皮连线：</b>右上切到“跨地皮连线”模式，在上方地图点两块地皮；下方两栏只显示概览和节点，直接跨栏连接物流节点。</li>
            <li><b>仓储：</b>只负责查看库存和手动搬运；手动搬运表单可以选择到某台机器的内置输入/输出格或具体仓室。</li>
            <li><b>生产：</b>管道把料送齐后到生产页设置电路并开始配方，“走一刻/运行”推进；人工页可排手工与维修。</li>
          </ol>
        </section>
      </div>
      <section class="card"><h2>最近操作</h2>${recentCommandsTable(view)}</section>`;
  }

  let plotEdgeFrame = 0;
  const MACHINE_STATUS_LABELS = {
    idle: '待机',
    working: '加工中',
    'output-blocked': '输出堵塞',
    'maintenance-critical': '维护停机',
    'low-power': '电力不足',
  };

  function resetNodeDraft() {
    state.nodeDraft = { type: null, firstKey: null, secondKey: null };
  }

  function plotName(plot) {
    return plot ? `地皮 (${plot.x}, ${plot.z})` : '未知地皮';
  }

  function plotOwnerText(view, plot) {
    if (!plot?.ownerCompanyId) return '空闲';
    if (plot.ownerCompanyId === view.context.companyId) return '本公司';
    return plot.ownerName || plot.ownerCompanyId;
  }

  function storageDisplayName(storage) {
    if (!storage) return '未知储存位置';
    return `${storage.facilityLabel ?? storage.label} · ${storage.compartment ?? storage.label}`;
  }

  function storageOptionLabel(storage) {
    return `${storageDisplayName(storage)}（${storage.id}）`;
  }

  function storageCapacityLabel(storage) {
    if (storage.kind === 'item') {
      return `${storage.usedSlots ?? '?'} / ${storage.slots} 格已用 · 空余 ${storage.freeSlots ?? '?'} 格`;
    }
    const capacity = storage.capacity ?? '0';
    const free = storage.freeCapacity ?? '0';
    const used = (BigInt(capacity) - BigInt(free)).toString();
    return `${num(used)} / ${num(capacity)} mB · 空余 ${num(free)} mB`;
  }

  function storageContentsTable(storage) {
    if (!storage.contents?.length) return '<p class="empty small">（空）</p>';
    const unit = storage.kind === 'fluid' ? ' mB' : '';
    return `<table class="content-table"><thead><tr><th>${storage.kind === 'fluid' ? '流体' : '物品'}</th><th class="num">数量</th></tr></thead><tbody>${
      storage.contents.map((entry) => `<tr><td>${esc(entry.name)}<span class="inventory-key">${esc(entry.key)}</span></td><td class="num">${esc(num(entry.amount))}${unit}</td></tr>`).join('')
    }</tbody></table>`;
  }

  function storageZoneHtml(storage, { inventoryTitle = false } = {}) {
    if (!storage) return '';
    const title = storage.facilityKind === 'container' && inventoryTitle
      ? '箱内储存空间'
      : (storage.compartment ?? storage.label);
    const direction = storage.role === 'input' ? '输入' : storage.role === 'output' ? '输出' : '独立';
    return `<div class="storage-zone">
      <div class="zone-head"><b>${esc(title)}</b><span class="badge">${storage.kind === 'fluid' ? '流体' : '物品'} · ${direction}</span></div>
      ${storageContentsTable(storage)}
      <div class="zone-capacity">${esc(storageCapacityLabel(storage))}</div>
    </div>`;
  }

  function logisticNodeKeys(storage) {
    const keys = [];
    if (storage?.nodes?.output) keys.push(`L:${storage.nodes.output}`);
    if (storage?.nodes?.input) keys.push(`L:${storage.nodes.input}`);
    return keys;
  }

  function nodeInfo(view, key) {
    if (!view || !key) return null;
    if (key.startsWith('L:')) {
      const parts = key.split(':');
      if (parts.length !== 3) return null;
      const storageId = parts[1];
      const suffix = parts[2];
      if (suffix !== 'in' && suffix !== 'out') return null;
      const storage = findStorage(view, storageId);
      if (!storage) return null;
      const node = (view.logisticsNodes || []).find((entry) => entry.id === `${storageId}:${suffix}`);
      if (!node) return null;
      const direction = suffix === 'out' ? 'output' : 'input';
      const kindLabel = storage.kind === 'fluid' ? '流体' : '物品';
      const buttonMain = `${kindLabel}${direction === 'output' ? '输出' : '输入'}节点`;
      return {
        key,
        type: 'pipe',
        direction,
        kind: storage.kind,
        storage,
        node,
        buttonMain,
        sublabel: storage.compartment ?? storage.label,
        displayName: `${storage.facilityLabel ?? storage.label} · ${storage.compartment ?? storage.label} · ${buttonMain}`,
        title: `${storage.locationLabel ?? storageDisplayName(storage)} · ${buttonMain}`,
        occupied: Boolean(node.occupiedPipeId),
      };
    }
    if (key.startsWith('E:')) {
      const nodeId = key.slice(2);
      const node = view.power.nodes.find((entry) => entry.id === nodeId);
      if (!node || (node.direction !== 'output' && node.direction !== 'input')) return null;
      const direction = node.direction;
      let transformerLabel = null;
      if (node.ownerType === 'transformer') {
        transformerLabel = node.nodeKey === 'high'
          ? '高压节点'
          : `低压节点 ${Number(String(node.nodeKey).replace('low', '')) + 1}`;
      }
      const buttonMain = transformerLabel
        ? `${transformerLabel} · 能源${direction === 'output' ? '输出' : '输入'}`
        : `能源${direction === 'output' ? '输出' : '输入'}节点`;
      return {
        key,
        type: 'power',
        direction,
        kind: 'energy',
        powerNode: node,
        buttonMain,
        sublabel: node.tierName ?? `等级 ${node.tier}`,
        displayName: `${node.label} · ${buttonMain}`,
        title: `${node.label} · ${buttonMain}`,
        occupied: Boolean(node.linkId),
      };
    }
    return null;
  }

  function nodeButton(view, key, options = {}) {
    const info = nodeInfo(view, key);
    if (!info) return '';
    const draft = state.nodeDraft;
    const active = draft && (draft.firstKey === key || draft.secondKey === key);
    const disabledReason = info.occupied
      ? '已有连接；先在下方“已有连接”中拆除。'
      : (info.type === 'power' ? (options.disabledReason || null) : null);
    const classes = ['node-badge', info.type === 'power' ? 'energy-node' : 'logistics-node', info.direction === 'output' ? 'out-node' : 'in-node'];
    if (active) classes.push('active');
    if (info.occupied) classes.push('occupied');
    return `<button type="button" class="${classes.join(' ')}" data-act="select-node" data-node-key="${esc(key)}" title="${esc(disabledReason || info.title)}" ${disabledReason ? 'disabled' : ''}>
      <span class="node-dot"></span>
      <span class="node-text"><b>${esc(info.buttonMain)}</b><small>${esc(info.sublabel)}${info.occupied ? ' · 已连接' : ''}</small></span>
    </button>`;
  }

  function deployableEntriesForStorage(view, storage) {
    if (!storage || storage.kind !== 'item') return [];
    return (storage.contents || [])
      .map((entry) => ({ entry, spec: view.deployableEquipment?.[entry.key] }))
      .filter((item) => item.spec);
  }

  function renderDeployControls(view, storage) {
    const items = deployableEntriesForStorage(view, storage);
    if (!items.length) return '<p class="subtle deploy-hint">这个容器里没有可部署的设备套件。</p>';
    const target = view.plots.find((plot) => plot.id === storage.siteId);
    return `<div class="deploy-list">
      <div class="deploy-title"><b>可部署设施</b><span class="subtle">从这里取出套件并直接部署到 ${esc(plotName(target))}；套件从本容器扣除，部署后生成可连接节点的设施卡片。</span></div>
      ${items.map(({ entry, spec }) => `<form data-form="deploy" class="deploy-row">
        <input type="hidden" name="siteId" value="${esc(storage.siteId)}">
        <input type="hidden" name="storageId" value="${esc(storage.id)}">
        <input type="hidden" name="itemId" value="${esc(entry.key)}">
        <div class="deploy-info"><b>${esc(entry.name)}</b><span class="badge">${esc(spec.category)}</span><span class="muted small">本容器库存 ${esc(num(entry.amount))}</span></div>
        <button type="submit" class="primary" ${state.busy ? 'disabled' : ''}>取出并部署到本地皮</button>
      </form>`).join('')}
    </div>`;
  }

  function renderOtherSourceDeployPanel(view, plot) {
    if (!view.context.companyId || plot.ownerCompanyId !== view.context.companyId) return '';
    const rows = [];
    for (const storage of view.storages.filter((entry) => entry.kind === 'item'
      && entry.facilityKind === 'container' && entry.siteId !== plot.id)) {
      for (const { entry, spec } of deployableEntriesForStorage(view, storage)) {
        const sourcePlot = view.plots.find((candidate) => candidate.id === storage.siteId);
        rows.push(`<form data-form="deploy" class="deploy-row">
          <input type="hidden" name="siteId" value="${esc(plot.id)}">
          <input type="hidden" name="storageId" value="${esc(storage.id)}">
          <input type="hidden" name="itemId" value="${esc(entry.key)}">
          <div class="deploy-info"><b>${esc(entry.name)}</b><span class="badge">${esc(spec.category)}</span><span class="subtle">来源：${esc(plotName(sourcePlot))} · ${esc(storage.facilityName)} ${esc(storage.id)} · 库存 ${esc(num(entry.amount))}</span></div>
          <button type="submit" class="primary" ${state.busy ? 'disabled' : ''}>取出并部署到本地皮</button>
        </form>`);
      }
    }
    if (!rows.length) return '';
    return `<div class="local-deploy">
      <div class="deploy-title"><b>从公司其他地皮的库存来源部署</b><span class="subtle">不必离开当前地皮：从其他地皮箱子取出套件，直接部署到 ${esc(plotName(plot))}。来源库存减 1，本页生成新的设施卡片。</span></div>
      ${rows.join('')}
    </div>`;
  }

  function renderContainerCard(view, storage, { compact = false } = {}) {
    const cardKey = `container:${storage.id}`;
    const expanded = !compact && !state.collapsedCards.has(cardKey);
    const nodes = logisticNodeKeys(storage).map((key) => nodeButton(view, key)).filter(Boolean).join('');
    const meta = storage.kind === 'item'
      ? `${storage.itemMode === 'huge' ? '巨型' : '普通'}物品 · ${storage.usedSlots ?? '?'} / ${storage.slots} 格 · ${storage.contents.length ? `${storage.contents.length} 种库存` : '空'}`
      : `流体 · ${num(storage.capacity ?? '0')} mB · ${storage.contents.length ? `${storage.contents.length} 种库存` : '空'}`;
    const body = expanded
      ? `<div class="facility-body">${storageContentsTable(storage)}${renderDeployControls(view, storage)}</div>`
      : '';
    return `<article class="facility-card container-card ${expanded ? 'expanded' : 'collapsed'}" data-facility="container:${esc(storage.id)}">
      <div class="facility-head">
        <div class="facility-title"><span class="facility-type">箱子 / 容器</span><h3>${esc(storage.facilityName)} <span class="facility-id">${esc(storage.id)}</span></h3></div>
        ${compact ? '' : `<button type="button" class="ghost card-toggle" data-act="toggle-card" data-id="${esc(cardKey)}">${expanded ? '收起' : '展开'}</button>`}
      </div>
      <p class="facility-summary">地皮 (${storage.plotX}, ${storage.plotZ}) · ${meta}</p>
      ${body}
      ${nodes ? `<div class="node-row">${nodes}</div>` : ''}
    </article>`;
  }

  function batteryChargePercent(box) {
    let total = 0n;
    let capacity = 0n;
    for (const battery of box.batteries || []) {
      total += BigInt(battery.charge);
      capacity += BigInt(battery.capacity);
    }
    return capacity > 0n ? `${(total * 100n) / capacity}%` : '0%';
  }

  function machineStatusText(machine) {
    return MACHINE_STATUS_LABELS[machine.status] ?? machine.status;
  }

  function renderMachineCard(view, machine, { compact = false, disableEnergy = false } = {}) {
    const cardKey = `machine:${machine.id}`;
    const expanded = !compact && !state.collapsedCards.has(cardKey);
    const logisticKeys = [
      ...machine.inputStorages.flatMap((storage) => logisticNodeKeys(storage)),
      ...machine.outputStorages.flatMap((storage) => logisticNodeKeys(storage)),
    ];
    const energyKeys = machine.ports
      .map((port) => port.nodeId)
      .filter(Boolean)
      .map((nodeId) => `E:${nodeId}`);
    const nodes = [...logisticKeys, ...energyKeys]
      .map((key) => nodeButton(view, key, { disabledReason: disableEnergy ? '双地皮概览：能源连接只能在同一地皮内建立。' : null }))
      .filter(Boolean)
      .join('');
    const kindText = machine.kind === 'multiblock' ? '大型机器' : '单方块机器';
    let summary = `状态：${machineStatusText(machine)}${machine.statusReason ? `（${machine.statusReason}）` : ''}`;
    if (machine.process) {
      const recipe = view.recipes.find((entry) => entry.id === machine.process.recipeId);
      summary += ` · 加工中：${recipe ? recipeLabel(recipe) : machine.process.recipeId} · 进度 ${machine.process.progress}/${machine.process.duration} 刻`;
    } else {
      summary += ' · 未在加工';
    }
    if (compact) summary = `${machineStatusText(machine)} · ${kindText} · 输入储存 ${machine.inputStorages.length} 个 · 输出储存 ${machine.outputStorages.length} 个`;
    const body = expanded ? `<div class="facility-body">
      <div class="machine-zones">
        <div class="zone-column"><h4>输入储存</h4>${machine.inputStorages.length
          ? machine.inputStorages.map((storage) => storageZoneHtml(storage)).join('')
          : '<p class="empty small">没有输入储存</p>'}</div>
        <div class="zone-column"><h4>输出储存</h4>${machine.outputStorages.length
          ? machine.outputStorages.map((storage) => storageZoneHtml(storage)).join('')
          : '<p class="empty small">没有输出储存</p>'}</div>
      </div>
      <div class="row facility-footer"><span class="subtle">${esc(machine.definitionId)} · 等级 ${esc(machine.tier)} · 电量缓冲 ${esc(num(machine.energyBuffer))} EU</span><button type="button" class="ghost" data-act="tab" data-id="production">去生产页设置电路 / 配方</button></div>
    </div>` : '';
    return `<article class="facility-card machine-card ${expanded ? 'expanded' : 'collapsed'}" data-facility="machine:${esc(machine.id)}">
      <div class="facility-head">
        <div class="facility-title"><span class="facility-type">${kindText}</span><h3>${esc(machine.name)} <span class="facility-id">${esc(machine.id)}</span></h3></div>
        ${compact ? '' : `<button type="button" class="ghost card-toggle" data-act="toggle-card" data-id="${esc(cardKey)}">${expanded ? '收起' : '展开'}</button>`}
      </div>
      <p class="facility-summary">${esc(summary)}</p>
      ${body}
      ${nodes ? `<div class="node-row">${nodes}</div>` : ''}
    </article>`;
  }

  function renderBatteryBoxCard(view, box, { compact = false, disableEnergy = false } = {}) {
    const cardKey = `battery:${box.id}`;
    const expanded = !compact && !state.collapsedCards.has(cardKey);
    const nodeKey = `E:${box.nodeId}`;
    const linkedNode = view.power.nodes.find((node) => node.id === box.nodeId);
    const nodes = nodeButton(view, nodeKey, { disabledReason: disableEnergy ? '双地皮概览：能源连接只能在同一地皮内建立。' : null });
    const summary = `电池箱 · ${box.slots} 槽 · ${box.mode === 'output' ? '输出模式' : '输入模式'} · 电量 ${batteryChargePercent(box)} · 可输出 ${num(box.availableOutput)} EU/t · 可充电 ${num(box.chargingRequest)} EU/t`;
    const body = expanded ? `<div class="facility-body">
      ${box.batteries.length ? `<ul class="content-list">${box.batteries.map((battery) => `<li><span>${esc(battery.name)} <span class="muted small">${esc(battery.id)}</span></span><span><b>${esc(num(battery.charge))}</b> / ${esc(num(battery.capacity))} EU</span></li>`).join('')}</ul>` : '<p class="empty small">未装电池</p>'}
      <div class="row facility-footer">
        ${linkedNode?.linkId ? '<span class="subtle">能源节点已接线；先在“已有连接”中拆除后才能切换模式。</span>' : `<button type="button" data-act="battery-mode" data-id="${esc(box.id)}" data-mode="${box.mode === 'output' ? 'input' : 'output'}">切换为${box.mode === 'output' ? '输入' : '输出'}模式</button>`}
        <button type="button" class="ghost" data-act="tab" data-id="power">去电力页</button>
      </div>
    </div>` : '';
    return `<article class="facility-card power-card ${expanded ? 'expanded' : 'collapsed'}" data-facility="battery:${esc(box.id)}">
      <div class="facility-head">
        <div class="facility-title"><span class="facility-type">电力设备 · 电池箱</span><h3>${esc(box.name)} <span class="facility-id">${esc(box.id)}</span></h3></div>
        ${compact ? '' : `<button type="button" class="ghost card-toggle" data-act="toggle-card" data-id="${esc(cardKey)}">${expanded ? '收起' : '展开'}</button>`}
      </div>
      <p class="facility-summary">${esc(summary)}</p>
      ${body}
      ${nodes ? `<div class="node-row">${nodes}</div>` : ''}
    </article>`;
  }

  function renderTransformerCard(view, transformer, { compact = false, disableEnergy = false } = {}) {
    const cardKey = `transformer:${transformer.id}`;
    const expanded = !compact && !state.collapsedCards.has(cardKey);
    const nodeKeys = [transformer.nodeIds.high, ...transformer.nodeIds.lows]
      .filter(Boolean)
      .map((nodeId) => `E:${nodeId}`);
    const nodes = nodeKeys
      .map((key) => nodeButton(view, key, { disabledReason: disableEnergy ? '双地皮概览：能源连接只能在同一地皮内建立。' : null }))
      .filter(Boolean)
      .join('');
    const summary = `${transformer.mode === 'stepDown' ? '降压' : '升压'} · ${transformer.highAmps}A 高压 ↔ ${transformer.lowAmps}A 低压`;
    const body = expanded ? `<div class="facility-body">
      <p class="subtle">高压侧 ${esc(transformer.highTier)} 级 ${esc(transformer.highAmps)}A；低压侧 ${esc(transformer.lowTier)} 级 ${esc(transformer.lowAmps)}A；1 个高压节点 + ${transformer.nodeIds.lows.length} 个低压节点。</p>
      <div class="row facility-footer"><button type="button" class="ghost" data-act="tab" data-id="power">去电力页查看模式与接线</button></div>
    </div>` : '';
    return `<article class="facility-card power-card ${expanded ? 'expanded' : 'collapsed'}" data-facility="transformer:${esc(transformer.id)}">
      <div class="facility-head">
        <div class="facility-title"><span class="facility-type">电力设备 · 变压器</span><h3>${esc(transformer.name)} <span class="facility-id">${esc(transformer.id)}</span></h3></div>
        ${compact ? '' : `<button type="button" class="ghost card-toggle" data-act="toggle-card" data-id="${esc(cardKey)}">${expanded ? '收起' : '展开'}</button>`}
      </div>
      <p class="facility-summary">${esc(summary)}</p>
      ${body}
      ${nodes ? `<div class="node-row">${nodes}</div>` : ''}
    </article>`;
  }

  function pipeDraftWouldCycle(view, fromId, toId) {
    const byFrom = new Map(view.pipes.map((pipe) => [pipe.fromStorageId, pipe.toStorageId]));
    let cursor = toId;
    for (let step = 0; step <= view.pipes.length; step++) {
      if (!byFrom.has(cursor)) return false;
      cursor = byFrom.get(cursor);
      if (cursor === fromId) return true;
    }
    return false;
  }

  function connectionDraftPreview(view) {
    const draft = state.nodeDraft || {};
    const first = nodeInfo(view, draft.firstKey);
    const second = nodeInfo(view, draft.secondKey);
    if (!first) return { status: 'empty' };
    if (!second) return { status: 'one', first };
    if (first.type !== second.type) {
      return { status: 'invalid', first, second, reason: '物流节点与能源节点属于不同类型的连接，不能直接相接；请清除后重新选择。' };
    }
    if (first.direction === second.direction) {
      return { status: 'invalid', first, second, reason: '两端方向相同；需要一个输出端和一个输入端。' };
    }
    const source = first.direction === 'output' ? first : second;
    const target = first.direction === 'input' ? first : second;
    if (source.type === 'pipe') {
      const from = source.storage;
      const to = target.storage;
      if (from.id === to.id) return { status: 'invalid', source, target, reason: '不能把同一个储存位置的输出接回它自己的输入。' };
      if (from.kind !== to.kind) {
        return {
          status: 'invalid',
          source,
          target,
          reason: `这条边不能混接物品与流体：${source.buttonMain} 是${from.kind === 'item' ? '物品' : '流体'}节点，${target.buttonMain} 是${to.kind === 'item' ? '物品' : '流体'}节点。`,
        };
      }
      const fromPlot = view.plots.find((plot) => plot.id === from.siteId);
      const toPlot = view.plots.find((plot) => plot.id === to.siteId);
      if (!fromPlot || !toPlot) return { status: 'invalid', source, target, reason: '两端必须在带有地皮坐标的地块上。' };
      if (fromPlot.dimension !== toPlot.dimension) {
        return { status: 'invalid', source, target, reason: `跨维度管道尚未实现（${fromPlot.dimension} → ${toPlot.dimension}）。` };
      }
      if (source.occupied || target.occupied) return { status: 'invalid', source, target, reason: '至少有一端已经有连接；先在“已有连接”中拆除。' };
      if (pipeDraftWouldCycle(view, from.id, to.id)) return { status: 'invalid', source, target, reason: '这条管道会形成循环（沿已有管道可以走回起点）。' };
      const boundaries = Math.abs(fromPlot.x - toPlot.x) + Math.abs(fromPlot.z - toPlot.z);
      const initial = BigInt(view.pipeCosts.initial);
      const within = BigInt(view.pipeCosts.withinPlot);
      const per = BigInt(view.pipeCosts.perBoundary);
      const cost = initial + within + per * BigInt(boundaries);
      if (BigInt(view.cash ?? '0') < cost) {
        return { status: 'invalid', source, target, reason: `公司账面 ${num(view.cash ?? '0')} 币，不够支付 ${num(cost)} 币的管道建设费（初始 ${num(initial)} + 同地皮 ${num(within)} + 每跨一个边界 ${num(per)} × ${boundaries}）。` };
      }
      return { status: 'ready', kind: 'pipe', source, target, from, to, fromPlot, toPlot, boundaries, initial, within, per, cost };
    }
    const fromNode = source.powerNode;
    const toNode = target.powerNode;
    if (fromNode.siteId !== toNode.siteId) return { status: 'invalid', source, target, reason: '无导线供电连接目前只能在同一地皮内建立，不能跨地皮供电。' };
    if (fromNode.tier !== toNode.tier) {
      return { status: 'invalid', source, target, reason: `两端电压等级不同（${fromNode.tierName ?? fromNode.tier} ≠ ${toNode.tierName ?? toNode.tier}）；要先通过变压器变档。` };
    }
    if (fromNode.ownerType === 'transformer' && toNode.ownerType === 'transformer') {
      return { status: 'invalid', source, target, reason: '变压器级联尚未实现。' };
    }
    if (toNode.ownerType === 'transformer' && fromNode.ownerType !== 'battery_box') {
      return { status: 'invalid', source, target, reason: '变压器输入段首版只能由电池箱输出供电。' };
    }
    if (source.occupied || target.occupied) return { status: 'invalid', source, target, reason: '至少有一个能源节点已经接线；先在“已有连接”中拆除。' };
    return { status: 'ready', kind: 'power', source, target, fromNode, toNode };
  }

  function readyNodePairHtml(source, target) {
    const medium = source.type === 'pipe'
      ? (source.kind === 'fluid' ? '流体' : '物品')
      : '能源';
    return `<div class="node-pair">
      <div class="pair-end"><span class="badge">${medium}输出</span><b>${esc(source.buttonMain)}</b><small>${esc(source.displayName)}</small></div>
      <div class="pair-arrow">→</div>
      <div class="pair-end"><span class="badge">${medium}输入</span><b>${esc(target.buttonMain)}</b><small>${esc(target.displayName)}</small></div>
    </div>`;
  }

  function rawNodePairHtml(first, second) {
    return `<div class="node-pair">
      <div class="pair-end"><span class="badge">节点 A</span><b>${esc(first.buttonMain)}</b><small>${esc(first.displayName)}</small></div>
      <div class="pair-arrow">·</div>
      <div class="pair-end"><span class="badge">节点 B</span><b>${esc(second.buttonMain)}</b><small>${esc(second.displayName)}</small></div>
    </div>`;
  }

  function connectionDraftPanel(view) {
    const preview = connectionDraftPreview(view);
    if (preview.status === 'empty') {
      const crossHint = state.plotLinkMode ? '当前是双地皮模式：只能连接物流节点；能源连接只在单地皮内可用。' : '物流连接（管道）连接物品/流体节点；能源连接连接电池箱、变压器与机器的能源节点。';
      return `<div class="connection-dock empty-dock">
        <b>节点连线</b>
        <span class="subtle">在卡片上先点一个节点，再点同类型的另一个节点。${crossHint}确认前会在这里显示连接两端、介质、成本或无法连接的具体原因。</span>
      </div>`;
    }
    if (preview.status === 'one') {
      const first = preview.first;
      const nextDirection = first.direction === 'output' ? '输入' : '输出';
      const scope = first.type === 'pipe'
        ? (state.plotLinkMode ? '本公司当前所选两块地皮之一上的物流节点' : '同地皮或跨地皮的物流节点')
        : '同一地皮内的能源节点';
      return `<div class="connection-dock pending">
        <div class="dock-head"><b>已选节点</b><button type="button" class="ghost" data-act="clear-node-draft">取消选择</button></div>
        <div class="selected-node"><span class="node-pill">${esc(first.buttonMain)}</span>${esc(first.displayName)}</div>
        <p class="subtle">请再点一个${scope}中的${nextDirection}节点。${first.direction === 'input' ? '（先点输入端也可以，再点输出端会自动确定方向。）' : ''}</p>
      </div>`;
    }
    if (preview.status === 'invalid') {
      const pair = preview.source && preview.target
        ? readyNodePairHtml(preview.source, preview.target)
        : rawNodePairHtml(preview.first, preview.second);
      return `<div class="connection-dock invalid">
        <div class="dock-head"><b>无法连接</b><button type="button" class="ghost" data-act="clear-node-draft">重新选择</button></div>
        ${pair}
        <p class="dock-error">${esc(preview.reason)}</p>
      </div>`;
    }
    if (preview.kind === 'pipe') {
      return `<div class="connection-dock ready">
        <div class="dock-head"><b>物流管道 · 待确认</b><button type="button" class="ghost" data-act="clear-node-draft">取消选择</button></div>
        ${readyNodePairHtml(preview.source, preview.target)}
        <div class="cost-line">地皮 (${preview.fromPlot.x}, ${preview.fromPlot.z}) → (${preview.toPlot.x}, ${preview.toPlot.z})，跨 ${preview.boundaries} 个地皮边界<br>
          初始 ${esc(num(preview.initial))} + 同地皮 ${esc(num(preview.within))} + 每跨一个边界 ${esc(num(preview.per))} × ${preview.boundaries} = <b>${esc(num(preview.cost))} 币</b>，确认后从公司账面扣除。</div>
        <div class="row"><button type="button" class="primary" data-act="confirm-connection">确认拉管道并支付 ${esc(num(preview.cost))} 币</button><span class="subtle">公司账面 ${esc(num(view.cash ?? '0'))} 币</span></div>
      </div>`;
    }
    return `<div class="connection-dock ready">
      <div class="dock-head"><b>能源连接 · 待确认</b><button type="button" class="ghost" data-act="clear-node-draft">取消选择</button></div>
      ${readyNodePairHtml(preview.source, preview.target)}
      <div class="cost-line">无导线直连，不消耗管道，当前不收费；两端必须同地皮、同电压等级。</div>
      <div class="row"><button type="button" class="primary" data-act="confirm-connection">建立供电连接</button></div>
    </div>`;
  }

  function pipeFilterModeLabel(mode) {
    return { all: '不限制', whitelist: '白名单', blacklist: '黑名单' }[mode] || mode || '不限制';
  }

  function displayKeyName(view, key) {
    for (const storage of view.storages) {
      const entry = storage.contents.find((item) => item.key === key);
      if (entry) return entry.name;
    }
    return view.deployableEquipment?.[key]?.name ?? key;
  }

  function pipeFilterSummary(view, pipe) {
    const filter = pipe.filter ?? { mode: 'all', keys: [] };
    if (!filter.mode || filter.mode === 'all') return '不限制（全部通过）';
    const names = (filter.keys ?? []).map((key) => displayKeyName(view, key));
    if (filter.mode === 'whitelist') {
      return names.length
        ? `白名单：${names.slice(0, 4).join('、')}${names.length > 4 ? ` 等 ${names.length} 项` : ''}`
        : '白名单（空：全部拦截）';
    }
    return names.length
      ? `黑名单：${names.slice(0, 4).join('、')}${names.length > 4 ? ` 等 ${names.length} 项` : ''}`
      : '黑名单（空：全部通过）';
  }

  function renderPipeFilterForm(view, pipe, from, to) {
    const filter = pipe.filter ?? { mode: 'all', keys: [] };
    const names = new Map();
    for (const storage of [from, to, ...view.storages]) {
      for (const entry of storage?.contents ?? []) if (!names.has(entry.key)) names.set(entry.key, entry.name);
    }
    for (const key of filter.keys ?? []) if (!names.has(key)) names.set(key, displayKeyName(view, key));
    const candidates = [...names.keys()];
    const selected = new Set(filter.keys ?? []);
    const modes = [['all', '不限制（全部通过）'], ['whitelist', '白名单（只通过名单内）'], ['blacklist', '黑名单（拦截名单内）']];
    const emptyWhitelist = filter.mode === 'whitelist' && !(filter.keys ?? []).length;
    return `<details class="pipe-filter-details" data-pipe-id="${esc(pipe.id)}" ${state.openPipeFilters.has(pipe.id) ? 'open' : ''}>
      <summary>过滤设置（当前：${esc(pipeFilterSummary(view, pipe))}）</summary>
      <form data-form="pipe-filter" class="pipe-filter-form">
        <input type="hidden" name="pipeId" value="${esc(pipe.id)}">
        <div class="form-row">
          <label class="field grow">过滤模式
            <select name="mode">${modes.map(([value, label]) => `<option value="${value}" ${value === (filter.mode ?? 'all') ? 'selected' : ''}>${label}</option>`).join('')}</select>
          </label>
          <span class="subtle filter-rule-hint">保存后从下一个世界刻开始生效。白名单为空时全部拦截；黑名单为空时全部通过；模式“不限制”会清空名单。${emptyWhitelist ? ' 当前白名单为空，管道现在不会输送任何货物。' : ''}</span>
        </div>
        <div class="filter-candidate-title">可勾选的物品/流体（来自两端及本公司当前库存、已有名单）：</div>
        <div class="filter-chips">${candidates.length ? candidates.map((key) => `<label class="filter-chip"><input type="checkbox" name="filterKey" value="${esc(key)}" ${selected.has(key) ? 'checked' : ''}><span>${esc(names.get(key))}<small>${esc(key)}</small></span></label>`).join('') : '<span class="subtle">两端和公司库存目前都没有内容，也没有已保存的名单；可在下面手动填写物品/流体 ID。</span>'}</div>
        <label class="field">其他物品/流体 ID（每行或用逗号分隔；可用于两端当前没有的货物）
          <textarea name="customKeys" rows="2" class="custom-keys" placeholder="例如：minecraft:iron_ingot, gtceu:iron_plate"></textarea>
        </label>
        <div class="row"><button type="submit" class="primary" ${state.busy ? 'disabled' : ''}>保存过滤设置</button><span class="subtle">过滤不消耗物品、不收费；被拦截的货物留在来源储存器里，不会消失。</span></div>
      </form>
    </details>`;
  }

  function renderConnectionList(view, plotIds) {
    const ids = new Set(plotIds);
    const endLabel = (storage) => {
      if (!storage) return '未知储存位置';
      const where = storage.plotX == null ? '' : `（地皮 ${storage.plotX}, ${storage.plotZ}）`;
      return `${storageDisplayName(storage)}${where}`;
    };
    const pipes = view.pipes.filter((pipe) => {
      const from = findStorage(view, pipe.fromStorageId);
      const to = findStorage(view, pipe.toStorageId);
      return (from && ids.has(from.siteId)) || (to && ids.has(to.siteId));
    });
    const links = view.power.links.filter((link) => {
      const from = view.power.nodes.find((node) => node.id === link.from.id);
      const to = view.power.nodes.find((node) => node.id === link.to.id);
      return (from && ids.has(from.siteId)) || (to && ids.has(to.siteId));
    });
    if (!pipes.length && !links.length) {
      return '<div class="connection-list-wrap"><h3>已有连接</h3><p class="empty small">这里还没有管道或能源连接。</p></div>';
    }
    return `<div class="connection-list-wrap">
      <h3>已有连接 <span class="badge">${pipes.length + links.length} 条</span></h3>
      ${pipes.map((pipe) => {
        const from = findStorage(view, pipe.fromStorageId);
        const to = findStorage(view, pipe.toStorageId);
        return `<div class="connection-row pipe-connection-row">
          <div class="connection-main">
            <div><span class="badge">${pipe.kind === 'fluid' ? '流体管道' : '物品管道'}</span><b>${esc(endLabel(from))}</b> <span class="muted">→</span> <b>${esc(endLabel(to))}</b>
              <small>跨 ${pipe.boundaries} 个地皮边界 · 费用 ${esc(num(pipe.cost))} 币（初始 ${esc(num(pipe.initialCost))} + 同地皮 ${esc(num(pipe.withinPlotCost))} + ${esc(num(pipe.perBoundaryCost))} × ${pipe.boundaries}）</small></div>
            <div class="pipe-filter-state"><span class="badge">过滤</span><span class="subtle">${esc(pipeFilterSummary(view, pipe))}</span></div>
            ${renderPipeFilterForm(view, pipe, from, to)}
          </div>
          <button type="button" class="danger connection-remove" data-act="remove-pipe" data-id="${esc(pipe.id)}">拆除管道（不退款）</button>
        </div>`;
      }).join('')}
      ${links.map((link) => `<div class="connection-row">
        <div><span class="badge warn">能源连接</span><b>${esc(link.from.label)}</b> <span class="muted">→</span> <b>${esc(link.to.label)}</b><small>${esc(link.id)} · 无导线直连</small></div>
        <button type="button" class="danger" data-act="unlink" data-id="${esc(link.id)}">拆除能源连接</button>
      </div>`).join('')}
    </div>`;
  }

  function renderPlotCards(view, plot, { compact = false, disableEnergy = false } = {}) {
    const cards = [];
    for (const storage of view.storages.filter((entry) => entry.siteId === plot.id && entry.facilityKind === 'container')) {
      cards.push(renderContainerCard(view, storage, { compact }));
    }
    const machines = view.machines.filter((entry) => entry.siteId === plot.id);
    for (const machine of [...machines.filter((entry) => entry.kind === 'multiblock'), ...machines.filter((entry) => entry.kind === 'singleblock')]) {
      cards.push(renderMachineCard(view, machine, { compact, disableEnergy }));
    }
    for (const box of view.power.batteryBoxes.filter((entry) => entry.siteId === plot.id)) {
      cards.push(renderBatteryBoxCard(view, box, { compact, disableEnergy }));
    }
    for (const transformer of view.power.transformers.filter((entry) => entry.siteId === plot.id)) {
      cards.push(renderTransformerCard(view, transformer, { compact, disableEnergy }));
    }
    if (!cards.length) {
      return `<div class="empty card"><b>这块地皮还是空的。</b><small>${compact ? '没有可操作的设施。' : '展开本页已有的容器卡片取出套件，或使用下方“从公司其他地皮的库存来源部署”。'}</small></div>`;
    }
    return `<div class="facility-grid ${compact ? 'compact' : ''}">${cards.join('')}</div>`;
  }

  function renderPlotBoard(view, plotId) {
    const plot = view.plots.find((entry) => entry.id === plotId);
    if (!plot) return '<section class="card"><p class="empty">没有这块地皮。</p></section>';
    const ownedByCurrent = Boolean(view.context.companyId) && plot.ownerCompanyId === view.context.companyId;
    const head = `<div class="plot-board-head">
      <div><span class="eyebrow">地皮操作区</span><h2>${esc(plotName(plot))} <span class="badge">${esc(plot.id)}</span></h2>
        <p class="subtle">归属：${esc(plotOwnerText(view, plot))} · ${esc(plot.dimension)} · ${plot.size}×${plot.size} 区块 · 容器不计入设施容量，机器和电力设备计入。</p></div>
      <div class="plot-capacity"><b>${plot.usedCapacity} / ${plot.machineCapacity}</b><small>设施占用（机器、电池箱、变压器）</small></div>
    </div>`;
    let body;
    if (!plot.ownerCompanyId) {
      body = `<div class="banner warn"><b>这块地皮空闲</b><small>取得后才会归当前公司，箱子、设备和节点才能落在上面。测试期免费。</small></div>
        ${view.context.companyId ? `<button type="button" class="primary" data-act="claim-plot" data-id="${esc(plot.id)}">取得这块地皮（测试期免费）</button>` : '<p class="warn">请先到“身份与登记”选择或登记一个公司。</p>'}`;
    } else if (!ownedByCurrent) {
      body = `<div class="banner warn"><b>不能操作其他公司的地皮</b><small>这里属于 ${esc(plot.ownerName || plot.ownerCompanyId)}；当前公司看不到其内部设施。</small></div>`;
    } else {
      body = `${renderPlotCards(view, plot)}${renderOtherSourceDeployPanel(view, plot)}${connectionDraftPanel(view)}${renderConnectionList(view, [plot.id])}`;
    }
    return `<section class="plot-board single" id="plot-board" data-plot-id="${esc(plot.id)}">${head}${body}</section>`;
  }

  function renderDualColumn(view, plot, index) {
    const ownedByCurrent = Boolean(view.context.companyId) && plot.ownerCompanyId === view.context.companyId;
    let body;
    if (!plot.ownerCompanyId) {
      body = `<p class="empty small">这块地皮空闲，没有可以连接的设施。</p>${view.context.companyId ? `<button type="button" data-act="claim-plot" data-id="${esc(plot.id)}">取得这块地皮（测试期免费）</button>` : ''}`;
    } else if (!ownedByCurrent) {
      body = `<p class="empty small">这块地皮属于 ${esc(plot.ownerName || plot.ownerCompanyId)}；当前公司没有可操作设施。</p>`;
    } else {
      body = renderPlotCards(view, plot, { compact: true, disableEnergy: true });
    }
    return `<div class="dual-column" data-plot-column="${esc(plot.id)}">
      <div class="dual-head"><div><span class="eyebrow">地皮 ${index + 1}</span><h3>${esc(plotName(plot))} <span class="badge">${esc(plot.id)}</span></h3></div><div class="row"><span class="badge">${esc(plotOwnerText(view, plot))}</span><button type="button" class="ghost" data-act="operate-plot" data-id="${esc(plot.id)}">单独操作</button></div></div>
      <p class="subtle">设施占用 ${plot.usedCapacity} / ${plot.machineCapacity} · 只显示设施身份、状态与节点，不展开库存。</p>
      ${body}
    </div>`;
  }

  function renderDualBoard(view, plotIds) {
    const plots = plotIds.map((id) => view.plots.find((plot) => plot.id === id)).filter(Boolean);
    if (plots.length !== 2) return renderPlotWorkspace(view);
    return `<div class="banner duel-banner"><b>双地皮连线模式</b><small>两栏只显示设施概览与节点。直接点一个地皮上的物流节点，再点另一块地皮上的同物态物流节点即可跨地皮连接；能源节点显示但只能在单地皮内连接。</small></div>
      <section class="plot-board dual" id="plot-board">
        <div class="dual-plot-columns">${plots.map((plot, index) => renderDualColumn(view, plot, index)).join('')}</div>
        ${connectionDraftPanel(view)}
        ${renderConnectionList(view, plotIds)}
      </section>`;
  }

  function renderPlotWorkspace(view) {
    if (state.plotLinkMode) {
      const ids = (state.plotSelection || []).filter((id) => view.plots.some((plot) => plot.id === id)).slice(0, 2);
      if (ids.length === 2) return renderDualBoard(view, ids);
      if (ids.length === 1) {
        const plot = view.plots.find((entry) => entry.id === ids[0]);
        return `<div class="banner warn"><b>跨地皮连线模式：已选第一块 ${esc(plotName(plot))}。</b><small>再在上方地图点选第二块地皮，下面会切换为双地皮并列视图。也可以再点同一块取消选择。</small></div>${renderPlotBoard(view, ids[0])}`;
      }
      return '<section class="card"><p class="empty">跨地皮连线模式：请在上方地图点选一块或两块地皮。</p></section>';
    }
    const selected = state.selectedPlot && view.plots.some((plot) => plot.id === state.selectedPlot)
      ? state.selectedPlot
      : null;
    if (!selected) return '<section class="card"><p class="empty">还没有可以操作的地皮。</p></section>';
    return renderPlotBoard(view, selected);
  }

  function plotTab(view) {
    const plots = view.plots || [];
    if (!state.plotLinkMode) {
      if (!state.selectedPlot || !plots.some((plot) => plot.id === state.selectedPlot)) {
        const owned = plots.find((plot) => plot.ownerCompanyId === view.context.companyId);
        state.selectedPlot = (owned || plots[0] || {}).id ?? null;
      }
    } else {
      state.plotSelection = (state.plotSelection || []).filter((id) => plots.some((plot) => plot.id === id)).slice(0, 2);
      if (!state.plotSelection.length && state.selectedPlot && plots.some((plot) => plot.id === state.selectedPlot)) {
        state.plotSelection = [state.selectedPlot];
      }
    }
    const selectedIds = state.plotLinkMode
      ? (state.plotSelection || [])
      : (state.selectedPlot ? [state.selectedPlot] : []);
    const ownedCount = plots.filter((plot) => plot.ownerCompanyId === view.context.companyId).length;
    return `
      <div class="page-head"><div><h1>地皮</h1><p class="subtle">一个地皮是一个 16×16 区块。点地图上的地皮会跳到下方操作区；在卡片上通过节点连线。跨地皮物流要先启用右侧的“跨地皮连线”再选两块地皮。卡片目前按设施类型自动排列，界面顺序不代表地皮内的实际坐标；拖动整理布局以后再做。</p></div>
        <button type="button" class="${state.plotLinkMode ? 'primary' : ''}" data-act="toggle-cross-mode">${state.plotLinkMode ? '退出跨地皮连线模式' : '跨地皮连线：选择两块地皮'}</button>
      </div>
      ${renderNotice()}
      <section class="card plot-map-card">
        <div class="row spread"><div><h2>世界地皮图</h2><p class="subtle">X 向右增大，Z 向下增大；每块地皮坐标固定。${state.plotLinkMode ? '现在是跨地皮模式：点选两块地皮，不显示单地皮详细信息。' : '单击一块地皮，查看并操作该地皮。'}</p></div>
          <div class="tag-row"><span class="badge ok">本公司 ${ownedCount} 块</span><span class="badge">空闲 ${plots.filter((plot) => !plot.ownerCompanyId).length} 块</span><span class="badge">世界 ${plots.length} 块</span></div></div>
        <div class="plot-grid ${state.plotLinkMode ? 'picking' : ''}">
          ${plots.map((plot) => {
            const own = Boolean(view.context.companyId) && plot.ownerCompanyId === view.context.companyId;
            const active = selectedIds.includes(plot.id);
            const pickIndex = state.plotLinkMode ? selectedIds.indexOf(plot.id) : -1;
            const counts = plot.counts;
            return `<button type="button" class="plot-cell ${own ? 'owned' : ''} ${active ? 'selected' : ''}" data-act="select-plot" data-id="${esc(plot.id)}" aria-pressed="${active ? 'true' : 'false'}">
              ${pickIndex >= 0 ? `<span class="plot-pick">${pickIndex + 1}</span>` : ''}
              <b>(${plot.x}, ${plot.z})</b>
              <span class="plot-owner">${esc(plotOwnerText(view, plot))}</span>
              <small>箱 ${counts.boxes} · 大机 ${counts.largeMachines} · 小机 ${counts.smallMachines}</small>
              <small>电力 ${counts.energyDevices} · 占用 ${plot.usedCapacity}/${plot.machineCapacity}</small>
            </button>`;
          }).join('')}
        </div>
      </section>
      <div id="plot-detail" class="plot-detail-anchor">${renderPlotWorkspace(view)}</div>`;
  }

  function schedulePlotEdges() {
    if (plotEdgeFrame) cancelAnimationFrame(plotEdgeFrame);
    plotEdgeFrame = requestAnimationFrame(() => {
      plotEdgeFrame = 0;
      drawPlotEdges();
    });
  }

  function drawPlotEdges() {
    const board = document.getElementById('plot-board');
    const view = state.view;
    if (!board || !view) return;
    const old = board.querySelector('svg.plot-edges');
    if (old) old.remove();
    const nodeEls = new Map();
    for (const element of board.querySelectorAll('[data-node-key]')) nodeEls.set(element.dataset.nodeKey, element);
    const edges = [];
    for (const pipe of view.pipes) {
      edges.push({ kind: 'pipe', from: `L:${pipe.fromNodeId ?? `${pipe.fromStorageId}:out`}`, to: `L:${pipe.toNodeId ?? `${pipe.toStorageId}:in`}` });
    }
    for (const link of view.power.links) {
      edges.push({ kind: 'power', from: `E:${link.from.id}`, to: `E:${link.to.id}` });
    }
    const visible = edges.filter((edge) => edge.from !== edge.to && nodeEls.has(edge.from) && nodeEls.has(edge.to));
    if (!visible.length) return;
    const box = board.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'plot-edges');
    svg.setAttribute('width', String(box.width));
    svg.setAttribute('height', String(box.height));
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    svg.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS(ns, 'defs');
    for (const [id, color] of [['plot-arrow-pipe', '#2a8f7e'], ['plot-arrow-power', '#c07a24']]) {
      const marker = document.createElementNS(ns, 'marker');
      marker.setAttribute('id', id);
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '8');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '7');
      marker.setAttribute('markerHeight', '7');
      marker.setAttribute('orient', 'auto-start-reverse');
      const arrow = document.createElementNS(ns, 'path');
      arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
      arrow.setAttribute('fill', color);
      marker.appendChild(arrow);
      defs.appendChild(marker);
    }
    svg.appendChild(defs);
    for (const edge of visible) {
      const fromRect = nodeEls.get(edge.from).getBoundingClientRect();
      const toRect = nodeEls.get(edge.to).getBoundingClientRect();
      const x1 = fromRect.left + fromRect.width / 2 - box.left;
      const y1 = fromRect.top + fromRect.height / 2 - box.top;
      const x2 = toRect.left + toRect.width / 2 - box.left;
      const y2 = toRect.top + toRect.height / 2 - box.top;
      const bend = Math.max(36, Math.abs(x2 - x1) * 0.35);
      const c1 = x1 + (x2 >= x1 ? bend : -bend);
      const c2 = x2 - (x2 >= x1 ? bend : -bend);
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1.toFixed(1)} ${y1.toFixed(1)}, ${c2.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`);
      path.setAttribute('class', `plot-edge ${edge.kind}-edge`);
      path.setAttribute('marker-end', `url(#plot-arrow-${edge.kind})`);
      svg.appendChild(path);
    }
    board.appendChild(svg);
  }

  function scrollToPlotDetail() {
    requestAnimationFrame(() => {
      const detail = document.getElementById('plot-detail');
      if (detail?.scrollIntoView) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function handleNodeSelection(key) {
    const view = state.view;
    const info = nodeInfo(view, key);
    if (!info || info.occupied) return;
    const draft = state.nodeDraft || { type: null, firstKey: null, secondKey: null };
    if (!draft.firstKey || draft.type !== info.type) {
      state.nodeDraft = { type: info.type, firstKey: key, secondKey: null };
      setNotice(null);
      render();
      return;
    }
    if (draft.firstKey === key) {
      resetNodeDraft();
      setNotice(null);
      render();
      return;
    }
    if (draft.secondKey === key) {
      state.nodeDraft = { ...draft, secondKey: null };
      setNotice(null);
      render();
      return;
    }
    const firstInfo = nodeInfo(view, draft.firstKey);
    if (!draft.secondKey) {
      if (!firstInfo || firstInfo.type !== info.type) {
        state.nodeDraft = { type: info.type, firstKey: key, secondKey: null };
        setNotice(null);
        render();
        return;
      }
      if (firstInfo.direction === info.direction) {
        state.nodeDraft = { type: info.type, firstKey: key, secondKey: null };
        setNotice('info', `两个都是${info.direction === 'output' ? '输出' : '输入'}节点：已把刚点的节点作为${info.direction === 'output' ? '输出端' : '输入端'}，请再点另一方向的节点。`);
      } else {
        state.nodeDraft = { type: info.type, firstKey: draft.firstKey, secondKey: key };
        setNotice(null);
      }
      render();
      return;
    }
    state.nodeDraft = { type: info.type, firstKey: key, secondKey: null };
    setNotice(null);
    render();
  }

  function machinePorts(view, machine) {
    if (!machine.ports.length) return '<p class="subtle">没有输入节点。</p>';
    return machine.ports.map((port) => {
      const node = view.power.nodes.find((entry) => entry.id === port.nodeId);
      return `<span class="badge ${node?.linkId ? 'ok' : ''}">${esc(node?.label ?? port.nodeId)}${node?.linkId ? ' · 已连接' : ' · 未连接'}</span>`;
    }).join('');
  }

  function productionTab(view) {
    if (!view.context.companyId) return `<div class="page-head"><h1>生产</h1></div>${renderNotice()}<div class="card"><p>请先选择或登记一个公司。</p></div>`;
    if (!view.machines.length) return `<div class="page-head"><h1>生产</h1></div>${renderNotice()}<div class="card"><p class="empty">公司还没有机器。先到“地皮”页展开启动箱卡片，把设备套件取出并部署到地皮上。</p><button type="button" class="primary" data-act="tab" data-id="plot">去地皮页</button></div>`;
    return `
      <div class="page-head"><div><h1>生产</h1><p class="subtle">单机一次只执行一个配方；同配方份数按并行仓限额。所有操作以当前经济人代表公司发出。</p></div></div>
      ${renderNotice()}
      <div class="stack">
        ${view.machines.map((machine) => {
          const validRecipes = view.recipes.filter((recipe) => machine.types.includes(recipe.type) && recipe.issues.length === 0);
          const process = machine.process;
          const recipe = process ? view.recipes.find((entry) => entry.id === process.recipeId) : null;
          const percent = process ? Math.min(100, Math.round(process.progress / process.duration * 100)) : 0;
          const input = machine.inputStorages.find((entry) => entry.kind === 'item');
          const output = machine.outputStorages.find((entry) => entry.kind === 'item');
          return `<section class="card">
            <div class="row spread"><div><h2>${esc(machine.name)} <span class="badge">${esc(machine.id)}</span> <span class="badge">${esc(machine.kind === 'singleblock' ? '单方块' : '大型机')}</span></h2>
              <div class="subtle">${esc(machine.definitionId)} · ${esc(machine.status)}${machine.statusReason ? ` · ${esc(machine.statusReason)}` : ''}</div></div>
              <div class="tag-row">${machine.maintenance.problems.map((problem) => `<span class="badge bad">${esc(problem)}</span>`).join('')}</div></div>
            ${process ? `<div class="banner"><b>${esc(recipe ? recipeLabel(recipe) : process.recipeId)}</b><small>进度 ${process.progress} / ${process.duration} 刻 · 需求 ${esc(process.euPerTick)} EU/t · 并行 ${process.parallel}</small><div class="progress"><span style="width:${percent}%"></span></div></div>` : ''}
            <dl class="kv">
              <dt>供电节点</dt><dd>${machinePorts(view, machine)}</dd>
              <dt>电量缓冲</dt><dd>${esc(num(machine.energyBuffer))} EU · 可接入上限 ${esc(num(machine.maxEnergyInput))} EU/t（无线 ${esc(num(machine.wirelessCapacity))}）</dd>
              <dt>编程电路</dt><dd>${machine.circuitConfig == null ? '未设置' : esc(machine.circuitConfig)}</dd>
              <dt>仓室与问题</dt><dd>${machine.maintenance.hasHatch ? '有维护仓' : '无维护仓'} · 问题 ${machine.maintenance.problems.length} 项</dd>
            </dl>
            <div class="row">
              <form data-form="circuit" class="toolbar" style="margin:0">
                <input type="hidden" name="machineId" value="${esc(machine.id)}">
                <label class="subtle">编程电路 <input name="configuration" type="number" min="0" max="99" value="${machine.circuitConfig == null ? '' : esc(machine.circuitConfig)}" style="width:90px"></label>
                <button type="submit">设置电路</button>
              </form>
              ${machine.maintenance.hasHatch && machine.maintenance.problems.length ? `<button type="button" data-act="repair" data-id="${esc(machine.id)}">叫中央维修（全部问题）</button>` : ''}
            </div>
            <form data-form="start-recipe" class="form-row">
              <input type="hidden" name="machineId" value="${esc(machine.id)}">
              <label class="field grow">开始一批配方
                <select name="recipeId" ${validRecipes.length ? '' : 'disabled'}>
                  ${validRecipes.length ? validRecipes.map((entry) => `<option value="${esc(entry.id)}">${esc(recipeLabel(entry))}</option>`).join('') : '<option value="">该机器当前没有可执行配方</option>'}
                </select>
              </label>
              <button type="submit" class="primary" ${!validRecipes.length || process ? 'disabled' : ''}>开始一批</button>
            </form>
            <div class="pair">
              <div><h3>输入</h3>${input ? storageBox(input) : '<p class="empty">没有物品输入仓。</p>'}</div>
              <div><h3>输出</h3>${output ? storageBox(output) : '<p class="empty">没有物品输出仓。</p>'}</div>
            </div>
          </section>`;
        }).join('')}
      </div>`;
  }

  function optionList(items, selected) {
    return items.map(([value, label]) => `<option value="${esc(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }

  function keyOptions(storage) {
    if (!storage || !storage.contents.length) return '<option value="">（来源为空）</option>';
    return storage.contents.map((entry) => `<option value="${esc(entry.key)}">${esc(entry.name)}（${esc(num(entry.amount))}）</option>`).join('');
  }

  function groupedStorageOptions(view, storages, selected) {
    const byPlot = new Map();
    for (const storage of storages) {
      const label = storage.plotX == null ? '未绑定地皮' : `地皮 (${storage.plotX}, ${storage.plotZ})`;
      if (!byPlot.has(label)) byPlot.set(label, []);
      byPlot.get(label).push(storage);
    }
    return [...byPlot.entries()].map(([label, entries]) => `<optgroup label="${esc(label)}">${
      entries.map((storage) => `<option value="${esc(storage.id)}" ${storage.id === selected ? 'selected' : ''}>${esc(storageOptionLabel(storage))}</option>`).join('')
    }</optgroup>`).join('');
  }

  function transferHintHtml(kind, source, target, key) {
    const entry = source?.contents?.find((item) => item.key === key);
    const unit = kind === 'fluid' ? ' mB' : '';
    const remaining = target ? storageCapacityLabel(target) : '—';
    return `来源可搬运 <b>${esc(num(entry?.amount ?? '0'))}${unit}</b>；去向剩余容量：<b>${esc(remaining)}</b>`;
  }

  function transferForm(view, kind, title) {
    const sources = view.storages.filter((storage) => storage.kind === kind);
    if (sources.length < 2) {
      return `<section class="card transfer-card"><h2>${esc(title)}</h2><p class="empty">需要至少两个同种储存位置才能搬运；当前只有 ${sources.length} 个${kind === 'fluid' ? '流体' : '物品'}储存位置。</p></section>`;
    }
    const defaultSource = sources.find((storage) => storage.role === 'container' && storage.contents.length)
      || sources.find((storage) => storage.role === 'container') || sources[0];
    const targets = sources.filter((storage) => storage.id !== defaultSource.id);
    const defaultTarget = targets.find((storage) => storage.role === 'input' || storage.role === 'output') || targets[0];
    const defaultKey = defaultSource.contents[0]?.key ?? '';
    return `<section class="card transfer-card">
      <h2>${esc(title)}</h2>
      <p class="subtle">只搬运实物：从来源储存位置取出，放进去向储存位置。可精确到某台机器的某个内置格或仓室分区；搬运保留来源链。部署设施、连接节点请回到地皮页。</p>
      <form data-form="transfer" data-kind="${kind}">
        <div class="form-row">
          <label class="field grow">来源储存位置
            <select name="from">${groupedStorageOptions(view, sources, defaultSource.id)}</select>
          </label>
          <label class="field grow">去向储存位置
            <select name="to">${groupedStorageOptions(view, targets, defaultTarget.id)}</select>
          </label>
          <label class="field grow">${kind === 'fluid' ? '流体' : '物品'}
            <select name="key">${keyOptions(defaultSource)}</select>
          </label>
          <label class="field">数量<input name="amount" type="number" min="1" required value="1" style="width:110px"></label>
          <button type="submit" class="primary">手动搬运</button>
        </div>
        <div class="transfer-hint" data-role="transfer-hint">${transferHintHtml(kind, defaultSource, defaultTarget, defaultKey)}</div>
      </form>
    </section>`;
  }

  function inventoryMatchText(values, query) {
    if (!query) return true;
    return values.filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase());
  }

  function storageContentText(storage) {
    return (storage.contents || []).map((entry) => `${entry.name} ${entry.key} ${entry.amount}`);
  }

  function normalizeStorageFilter(filter) {
    return {
      query: String(filter?.query || '').trim(),
      plotId: filter?.plotId || '',
      facilityType: filter?.facilityType || 'all',
    };
  }

  function inventoryFacilityGroups(view, filter) {
    const out = [];
    const plotOk = (siteId) => !filter.plotId || filter.plotId === siteId;
    const typeOk = (kind) => filter.facilityType === 'all' || filter.facilityType === kind;
    for (const storage of view.storages.filter((entry) => entry.facilityKind === 'container')) {
      if (!plotOk(storage.siteId) || !typeOk('container')) continue;
      const text = [storage.facilityName, storage.id, storage.compartment, storage.locationLabel, ...storageContentText(storage)];
      if (!inventoryMatchText(text, filter.query)) continue;
      out.push({
        kind: 'container',
        title: storage.facilityName,
        id: storage.id,
        siteId: storage.siteId,
        plotX: storage.plotX,
        plotZ: storage.plotZ,
        storages: [storage],
      });
    }
    for (const machine of view.machines) {
      if (!plotOk(machine.siteId) || !typeOk(machine.kind)) continue;
      const storages = view.storages.filter((storage) => storage.facilityId === machine.id && storage.facilityKind === machine.kind);
      if (!storages.length) continue;
      const facilityMatch = inventoryMatchText([machine.name, machine.id, machine.definitionId, machine.kind === 'multiblock' ? '大型机器' : '单方块机器'], filter.query);
      const storageMetaMatch = inventoryMatchText(storages.flatMap((storage) => [storage.compartment, storage.partLabel, storage.partId]), filter.query);
      const contentMatch = inventoryMatchText(storages.flatMap((storage) => storageContentText(storage)), filter.query);
      if (filter.query && !facilityMatch && !storageMetaMatch && !contentMatch) continue;
      const visible = !filter.query || facilityMatch
        ? storages
        : storages.filter((storage) => inventoryMatchText([storage.compartment, storage.partLabel, storage.partId, ...storageContentText(storage)], filter.query));
      out.push({
        kind: 'machine',
        machine,
        title: machine.name,
        id: machine.id,
        siteId: machine.siteId,
        plotX: storages[0].plotX,
        plotZ: storages[0].plotZ,
        storages: visible.length ? visible : storages,
      });
    }
    return out;
  }

  function renderStorageFilterForm(view, filter) {
    const plots = view.plots.filter((plot) => plot.ownerCompanyId === view.context.companyId);
    const types = [['all', '全部设施'], ['container', '箱子 / 容器'], ['singleblock', '单方块机器'], ['multiblock', '大型机器']];
    return `<form data-form="storage-filter" class="filter-bar">
      <label class="field grow">搜索物品 / 流体 / 设施<input name="query" type="search" value="${esc(filter.query)}" placeholder="例如：铁锭、minecraft:iron_ingot、卷板机、machine-1"></label>
      <label class="field">地皮<select name="plotId"><option value="">全部地皮</option>${plots.map((plot) => `<option value="${esc(plot.id)}" ${plot.id === filter.plotId ? 'selected' : ''}>${esc(plotName(plot))}</option>`).join('')}</select></label>
      <label class="field">设施类型<select name="facilityType">${types.map(([value, label]) => `<option value="${value}" ${value === filter.facilityType ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <button type="submit" class="primary">筛选</button>
      <button type="button" class="ghost" data-act="reset-storage-filter">清除条件</button>
    </form>`;
  }

  function renderInventoryFacilityCard(view, facility) {
    const where = facility.plotX == null ? '无地皮' : `地皮 (${facility.plotX}, ${facility.plotZ})`;
    if (facility.kind === 'container') {
      const storage = facility.storages[0];
      const kindText = storage.kind === 'item' ? '物品容器' : '流体容器';
      const meta = storage.kind === 'item'
        ? `${storage.itemMode === 'huge' ? '巨型' : '普通'} · ${storage.usedSlots ?? '?'} / ${storage.slots} 格已用`
        : `${num(storage.capacity ?? '0')} mB`;
      return `<article class="facility-card inventory-card" data-facility="container:${esc(storage.id)}">
        <div class="facility-head"><div class="facility-title"><span class="facility-type">独立储存设施 · ${kindText}</span><h3>${esc(facility.title)} <span class="facility-id">${esc(facility.id)}</span></h3></div><span class="badge">${esc(where)}</span></div>
        <p class="facility-summary">${esc(meta)} · 手动搬运时选择此容器的“箱内储存空间”或直接选容器。</p>
        <div class="facility-body">${storageZoneHtml(storage, { inventoryTitle: true })}</div>
      </article>`;
    }
    const machine = facility.machine;
    const kindText = machine.kind === 'multiblock' ? '大型机器' : '单方块机器';
    return `<article class="facility-card inventory-card machine-inventory" data-facility="machine:${esc(machine.id)}">
      <div class="facility-head"><div class="facility-title"><span class="facility-type">${kindText} · 工厂设施</span><h3>${esc(machine.name)} <span class="facility-id">${esc(machine.id)}</span></h3></div><span class="badge">${esc(where)}</span></div>
      <p class="facility-summary">状态：${esc(machineStatusText(machine))}${machine.statusReason ? `（${esc(machine.statusReason)}）` : ''} · ${facility.storages.length} 个储存分区 · 一台设施一张卡片</p>
      <div class="facility-body"><div class="inventory-zones">${facility.storages.map((storage) => storageZoneHtml(storage)).join('')}</div></div>
    </article>`;
  }

  function storageTab(view) {
    if (!view.context.companyId) {
      return `<div class="page-head"><h1>仓储</h1></div>${renderNotice()}<div class="card"><p>请先选择或登记一个公司。</p></div>`;
    }
    let filter = normalizeStorageFilter(state.storageFilter);
    const ownedPlots = view.plots.filter((plot) => plot.ownerCompanyId === view.context.companyId);
    if (filter.plotId && !ownedPlots.some((plot) => plot.id === filter.plotId)) filter = { ...filter, plotId: '' };
    state.storageFilter = filter;
    const facilities = inventoryFacilityGroups(view, filter);
    const total = view.storages.length;
    return `
      <div class="page-head"><div><h1>仓储</h1><p class="subtle">仓储的职责是库存查看和手动搬运；设施部署、生产配置和节点连线都在“地皮”页。</p></div>
        <button type="button" class="primary" data-act="tab" data-id="plot">去地皮页部署 / 连线</button></div>
      ${renderNotice()}
      <div class="banner info"><b>仓储与地皮分工</b><small>这里只做从某个储存位置取料、放进另一个储存位置。地皮页才负责把套件部署成设施、在卡片节点之间拉管道 / 接能源，以及展开设备信息。</small></div>
      <div class="pair">${transferForm(view, 'item', '手动搬运物品')}${transferForm(view, 'fluid', '手动搬运流体')}</div>
      <section class="storage-inventory">
        <div class="row spread"><div><h2>设施库存</h2><p class="subtle">以设施卡片展示：单方块机器的内置输入/输出和大型机器的各仓室分区合并到同一张设施卡里。当前显示 ${facilities.length} 个设施 / 共 ${total} 个储存分区；来源与去向选择器可精确到每个分区。</p></div></div>
        ${renderStorageFilterForm(view, filter)}
        ${facilities.length
          ? `<div class="facility-grid inventory-grid">${facilities.map((facility) => renderInventoryFacilityCard(view, facility)).join('')}</div>`
          : '<p class="empty">没有符合筛选条件的设施或库存。可清除条件或更换地皮。</p>'}
      </section>`;
  }


  function powerTab(view) {
    if (!view.context.companyId) return `<div class="page-head"><h1>电力</h1></div>${renderNotice()}<div class="card"><p>请先选择或登记一个公司。</p></div>`;
    const boxes = view.power.batteryBoxes;
    const outputs = view.power.nodes.filter((node) => node.direction === 'output' && !node.linkId);
    const inputs = view.power.nodes.filter((node) => node.direction === 'input' && !node.linkId);
    const linkOptions = (nodes) => nodes.map((node) => [node.id, `${node.label} · ${node.direction === 'output' ? '输出' : '输入'}`]);
    return `
      <div class="page-head"><div><h1>电力</h1><p class="subtle">无线电网与无导线直连并存；不使用导线，不模拟线损。逻辑连接从输出节点指向输入节点，每节点最多一条。</p></div></div>
      ${renderNotice()}
      <div class="three">
        <section class="card"><h2>无线电网</h2><p><b>${esc(num(view.gridEnergy))} EU</b></p><p class="subtle">世界自带、跨维度、无损；当前无线网没有电量来源，机器由电池箱直连供电。</p></section>
        <section class="card"><h2>公司电池箱</h2><p>${boxes.length} 个</p><p class="subtle">输出模式下每块电池 1A，需求在电池间均分；输入模式下每块 2A。</p></section>
        <section class="card"><h2>公司机器缓冲</h2>${view.machines.map((machine) => `<div class="row spread small"><span>${esc(machine.name)}</span><span>${esc(num(machine.energyBuffer))} EU</span></div>`).join('') || '<p class="empty">无机器。</p>'}</section>
      </div>
      ${view.power.links.length ? `<section class="card"><h2>逻辑连接</h2><div class="stack">${view.power.links.map((link) => `
        <div class="member"><div><b>${esc(link.from.label)}</b><br><span class="muted">→</span> ${esc(link.to.label)}<small>${esc(link.id)}</small></div>
        <button type="button" class="danger" data-act="unlink" data-id="${esc(link.id)}">拆除连接</button></div>`).join('')}</div></section>` : ''}
      <section class="card">
        <h2>建立无导线连接</h2>
        ${outputs.length && inputs.length ? `<form data-form="power-link" class="form-row">
          <label class="field grow">输出节点<select name="fromNodeId">${optionList(linkOptions(outputs), outputs[0].id)}</select></label>
          <label class="field grow">输入节点<select name="toNodeId">${optionList(linkOptions(inputs), inputs[0].id)}</select></label>
          <button type="submit" class="primary">连接</button>
        </form><p class="subtle">只能连接同电压等级；电池箱处于输入模式时需要先拆线再切换。</p>` : '<p class="empty">没有可连接的未占用输出或输入节点。可以先拆除已有连接。</p>'}
      </section>
      <div class="pair">
        ${boxes.map((box) => `<section class="card">
          <div class="row spread"><h2>${esc(box.name)} <span class="badge">${esc(box.id)}</span></h2><span class="badge ${box.mode === 'output' ? 'ok' : 'warn'}">${box.mode === 'output' ? '输出模式' : '输入模式'}</span></div>
          <p class="subtle">节点 ${esc(box.nodeId)} · 槽位 ${esc(box.slots)} · 可输出 ${esc(num(box.availableOutput))} EU/t · 可承担充电 ${esc(num(box.chargingRequest))} EU/t</p>
          <ul class="content-list">${box.batteries.map((battery) => `<li><span>${esc(battery.name)} <span class="muted small">${esc(battery.type)} · ${esc(battery.id)}</span></span><span><b>${esc(num(battery.charge))}</b> / ${esc(num(battery.capacity))} EU</span></li>`).join('')}</ul>
          <div class="row" style="margin-top:8px"><button type="button" data-act="battery-mode" data-id="${esc(box.id)}" data-mode="${box.mode === 'output' ? 'input' : 'output'}">切换为${box.mode === 'output' ? '输入' : '输出'}模式</button></div>
        </section>`).join('')}
      </div>
      ${view.power.transformers.length ? `<section class="card"><h2>变压器</h2>${view.power.transformers.map((item) => `<p>${esc(item.name)} <span class="badge">${esc(item.id)}</span><span class="badge">${esc(item.mode)}</span> · ${esc(item.highAmps)}A 高压 ↔ ${esc(item.lowAmps)}A 低压</p>`).join('')}</section>` : ''}
      <section class="card">
        <h2>当前全部电力节点</h2>
        <div class="nowrap-scroll"><table><thead><tr><th>节点</th><th>方向</th><th>电压</th><th>连接</th></tr></thead><tbody>
          ${view.power.nodes.map((node) => `<tr><td>${esc(node.label)}<br><span class="muted small">${esc(node.id)}</span></td><td>${node.direction === 'output' ? '输出' : '输入'}</td><td>${esc(node.tier)}</td><td>${node.linkId ? '已连接' : '—'}</td></tr>`).join('')}
        </tbody></table></div>
      </section>`;
  }

  function laborEventText(event) {
    if (event.type === 'handcraftCompleted') return `手工完成 ${event.recipe}，应收人工费 ${num(event.fee)}（第 ${event.tick} 刻）`;
    if (event.type === 'handcraftFailed') return `手工失败 ${event.recipe}：${event.message}（第 ${event.tick} 刻）`;
    if (event.type === 'maintenanceRepaired') return `维修完成 ${event.machine}，修复 ${event.problems.length} 项，应收 ${num(event.fee)}（第 ${event.tick} 刻）`;
    if (event.type === 'handcraftQueued') return `手工单排队 ${event.job}`;
    if (event.type === 'repairQueued') return `维修单排队 ${event.job}`;
    if (event.type === 'repairSkipped') return `维修取消：${event.reason}`;
    if (event.type === 'laborFeesChanged') return '人工价目已调整';
    return event.type;
  }

  function jobLine(view, job) {
    if (job.type === 'craft') {
      return `<b>${esc(job.id)}</b> · 手工 ${esc(job.recipeId)}<br><span class="subtle">${esc(storageName(view, job.from))} → ${esc(storageName(view, job.to))} · 排队于第 ${esc(job.submittedAt)} 刻</span>`;
    }
    return `<b>${esc(job.id)}</b> · 维修 ${esc(machineName(view, job.machineId))}<br><span class="subtle">排队于第 ${esc(job.submittedAt)} 刻 · 一次处理全部现时维护问题</span>`;
  }

  function laborTab(view) {
    if (!view.context.companyId) return `<div class="page-head"><h1>人工</h1></div>${renderNotice()}<div class="card"><p>请先选择或登记一个公司。</p></div>`;
    const warehouses = view.storages.filter((storage) => storage.kind === 'item' && storage.role === 'container');
    return `
      <div class="page-head"><div><h1>中央人工</h1><p class="subtle">手工与维修分开排队；每刻各最多执行一件。一次维修修完该机器全部问题，问题越多收费越高。工具不再作为实物输入。</p></div></div>
      ${renderNotice()}
      <div class="three">
        <section class="card"><h2>手工队列</h2>${view.labor.craftQueue.length ? view.labor.craftQueue.map((job) => `<div class="member"><div>${jobLine(view, job)}</div><span class="badge">排队中</span></div>`).join('') : '<p class="empty">没有排队中的手工单。</p>'}</section>
        <section class="card"><h2>维修队列</h2>${view.labor.repairQueue.length ? view.labor.repairQueue.map((job) => `<div class="member"><div>${jobLine(view, job)}</div><span class="badge">排队中</span></div>`).join('') : '<p class="empty">没有排队中的维修单。</p>'}</section>
        <section class="card"><h2>人工费与完成数</h2><p>已完成手工 ${view.labor.stats.craftsDone} 单 · 维修 ${view.labor.stats.repairsDone} 次</p><p>应收人工费：<b>${esc(num(view.labor.stats.feesDue))}</b></p><p class="subtle">手工 ${view.labor.fees.handcraftFee}，维修基础 ${view.labor.fees.repairBaseFee}，每项问题 ${view.labor.fees.repairPerProblemFee}。费用只记账，尚无货币账户扣款。</p></section>
      </div>
      <section class="card">
        <h2>下中央人工单</h2>
        ${warehouses.length ? `<form data-form="handcraft">
          <div class="form-row">
            <label class="field grow">手工配方<select name="recipeId">${view.handcrafts.map((recipe) => `<option value="${esc(recipe.id)}">${esc(recipe.outputs.map((entry) => entry.text).join(' + '))}　（${esc(recipe.id)}）</option>`).join('')}</select></label>
            <label class="field grow">原料来源<select name="from">${optionList(warehouses.map((storage) => [storage.id, `${storage.label}（${storage.id}）`]), warehouses[0].id)}</select></label>
            <label class="field grow">成品去向<select name="to">${optionList(warehouses.map((storage) => [storage.id, `${storage.label}（${storage.id}）`]), warehouses[0].id)}</select></label>
            <button type="submit" class="primary">排队手工单</button>
          </div>
        </form>
        <p class="subtle">手工配方已剥离手工具；原木原料需在实际储存器中。当前来源和去向可都是同一个仓库；同仓满载的腾位判定尚未实现。</p>` : '<p class="empty">没有可用的物品仓库。</p>'}
      </section>
      <section class="card">
        <h2>人工记录</h2>
        ${view.labor.recentEvents.length ? `<ul class="content-list">${view.labor.recentEvents.slice().reverse().map((event) => `<li><span>${esc(laborEventText(event))}</span><span class="muted">第 ${esc(event.tick)} 刻</span></li>`).join('')}</ul>` : '<p class="empty">还没有人工执行记录。</p>'}
      </section>`;
  }

  function dataTab(view) {
    return `
      <div class="page-head"><div><h1>资料</h1><p class="subtle">来自本机导出快照的可用机器配方与手工配方。只读资料不替代世界现场。</p></div></div>
      ${renderNotice()}
      <div class="pair">
        <section class="card"><h2>机器配方</h2>${view.recipes.map((recipe) => `
          <div class="content-box" style="margin:8px 0">
            <b>${esc(recipeLabel(recipe))}</b>
            <div class="subtle">${esc(recipe.id)}</div>
            <div class="small">输入：${esc(recipe.inputs.join('；'))}</div>
            <div class="small">输出：${esc(recipe.outputs.join('；'))}</div>
            ${recipe.issues.length ? `<div class="small bad">未支持：${esc(recipe.issues.join('；'))}</div>` : ''}
          </div>`).join('')}
        </section>
        <section class="card"><h2>手工配方与工具</h2>${view.handcrafts.map((recipe) => `
          <div class="content-box" style="margin:8px 0">
            <b>${esc(recipe.outputs.map((entry) => entry.text).join(' + '))}</b>
            <div class="subtle">${esc(recipe.id)}</div>
            <div class="small">输入：${esc(recipe.inputs.map((entry) => entry.text).join('；'))}</div>
            ${recipe.strippedTools.length ? `<div class="small warn">已从输入移除的手工具：${esc(recipe.strippedTools.join('、'))}（改由中央人工承担）</div>` : ''}
          </div>`).join('')}
        </section>
      </div>`;
  }

  function render() {
    if (!state.token) {
      renderAuth();
      return;
    }
    if (!state.view) {
      app.innerHTML = '<main class="loading">正在读取本机世界…</main>';
      return;
    }
    const view = state.view;
    let content;
    switch (state.tab) {
      case 'identity': content = identityTab(view); break;
      case 'plot': content = plotTab(view); break;
      case 'overview': content = overviewTab(view); break;
      case 'production': content = productionTab(view); break;
      case 'storage': content = storageTab(view); break;
      case 'power': content = powerTab(view); break;
      case 'labor': content = laborTab(view); break;
      case 'data': content = dataTab(view); break;
      default: content = overviewTab(view);
    }
    const y = window.scrollY;
    app.innerHTML = `${renderTopbar(view)}<main>${content}
      <footer class="subtle" style="padding-top:22px;text-align:center">星门计划 · 单人 World 工作台 · 本机离线 · 存档由服务终端管理</footer></main>`;
    window.scrollTo(0, y);
    if (state.tab === 'plot') schedulePlotEdges();
  }

  /* ---------------- events ---------------- */

  function findStorage(view, id) {
    return view.storages.find((storage) => storage.id === id);
  }

  function updateTransferHint(form) {
    const view = state.view;
    const kind = form.dataset.kind;
    const source = findStorage(view, form.querySelector('select[name=from]').value);
    const target = findStorage(view, form.querySelector('select[name=to]').value);
    const key = form.querySelector('select[name=key]').value;
    const hint = form.querySelector('[data-role=transfer-hint]');
    if (hint) hint.innerHTML = transferHintHtml(kind, source, target, key);
  }

  function refreshTransferForm(form, sourceChanged = false) {
    const view = state.view;
    const kind = form.dataset.kind;
    const sourceSelect = form.querySelector('select[name=from]');
    const targetSelect = form.querySelector('select[name=to]');
    const keySelect = form.querySelector('select[name=key]');
    const source = findStorage(view, sourceSelect.value);
    const oldTarget = targetSelect.value;
    const targets = view.storages.filter((storage) => storage.kind === kind && storage.id !== sourceSelect.value);
    const targetId = targets.some((storage) => storage.id === oldTarget) ? oldTarget : (targets[0]?.id ?? '');
    targetSelect.innerHTML = groupedStorageOptions(view, targets, targetId);
    if (sourceChanged) keySelect.innerHTML = keyOptions(source);
    updateTransferHint(form);
  }

  function formPayload(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  async function handleAuthForm(form) {
    const kind = form.dataset.form;
    const data = formPayload(form);
    form.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    let result;
    try {
      if (kind === 'register-operator') {
        await api('/api/operators', { method: 'POST', body: { name: data.name, password: data.password } });
        result = await api('/api/login', { method: 'POST', body: { name: data.name, password: data.password } });
      } else {
        result = await api('/api/login', { method: 'POST', body: { name: data.name, password: data.password } });
      }
    } catch (error) {
      form.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      setNotice('err', error.message);
      renderAuth(error.message);
      return;
    }
    state.token = result.token;
    store('stargate.solo.token', result.token);
    state.epId = '';
    state.companyId = '';
    state.selectedPlot = null;
    state.plotLinkMode = false;
    state.plotSelection = [];
    resetNodeDraft();
    state.collapsedCards = new Set();
    state.openPipeFilters = new Set();
    state.storageFilter = { query: '', plotId: '', facilityType: 'all' };
    store('stargate.solo.ep', '');
    store('stargate.solo.company', '');
    state.tab = 'identity';
    state.notice = null;
    try {
      const okay = await refreshViewFromServer();
      if (!okay) return;
      render();
    } catch (error) {
      setNotice('err', error.message);
      renderAuth(error.message);
    }
  }

  app.addEventListener('submit', async (event) => {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    const kind = form.dataset.form;
    if (kind === 'storage-filter') {
      state.storageFilter = normalizeStorageFilter(formPayload(form));
      setNotice(null);
      render();
      return;
    }
    if (state.busy) return;
    if (kind === 'login' || kind === 'register-operator') {
      await handleAuthForm(form);
      return;
    }
    const data = formPayload(form);
    if (kind === 'pipe-filter') {
      const pipeId = data.pipeId;
      const mode = data.mode || 'all';
      const keys = [...new Set([
        ...[...form.querySelectorAll('input[name=filterKey]:checked')].map((input) => input.value),
        ...String(data.customKeys || '').split(/[\s,，]+/).map((key) => key.trim()).filter(Boolean),
      ])];
      state.openPipeFilters.add(pipeId);
      const modeLabel = { all: '不限制', whitelist: '白名单', blacklist: '黑名单' }[mode] ?? mode;
      const successText = mode === 'all'
        ? '管道过滤已关闭：全部物品/流体通过，名单已清空。'
        : mode === 'whitelist' && keys.length === 0
          ? '过滤已保存：白名单为空，这条管道现在会拦截全部物品/流体。'
          : `管道过滤已保存：${modeLabel}，${keys.length} 项；从下一个世界刻的输送开始生效。`;
      await sendCommand('pipe.set_filter', { pipeId, mode, keys: mode === 'all' ? [] : keys }, { successText });
      return;
    }
    if (kind === 'register-economic-person') {
      await sendCommand('economic_person.register', { name: data.name }, {
        econ: false,
        onSuccess: (result) => {
          state.epId = result.data.economicPerson.id;
          state.companyId = '';
          state.selectedPlot = null;
          state.plotLinkMode = false;
          state.plotSelection = [];
          resetNodeDraft();
          store('stargate.solo.ep', state.epId);
          store('stargate.solo.company', '');
          return `经济人“${result.data.economicPerson.name}”已登记并授权给你。认证密钥（只显示一次，以后 AI 直接认证经济人用）：${result.data.apiKey}`;
        },
      });
      return;
    }
    if (kind === 'register-company') {
      await sendCommand('company.register', { name: data.name }, {
        onSuccess: (result) => {
          state.companyId = result.data.company.id;
          store('stargate.solo.company', state.companyId);
          state.selectedPlot = result.data.starter?.siteId ?? null;
          state.plotLinkMode = false;
          state.plotSelection = [];
          resetNodeDraft();
          state.storageFilter = { query: '', plotId: '', facilityType: 'all' };
        },
      });
      return;
    }
    if (kind === 'deploy') {
      await sendCommand('equipment.deploy', {
        siteId: data.siteId,
        storageId: data.storageId,
        itemId: data.itemId,
      }, {
        onSuccess: () => {
          state.selectedPlot = data.siteId;
          resetNodeDraft();
        },
        successText: '设备已部署到当前地皮并生成卡片；现在可以在卡片节点之间连接管道或能源。',
      });
      return;
    }
    if (kind === 'circuit') {
      const configuration = data.configuration === '' ? null : Number(data.configuration);
      await sendCommand('machine.configure_circuit', { machineId: data.machineId, configuration });
      return;
    }
    if (kind === 'start-recipe') {
      await sendCommand('machine.start_recipe', { machineId: data.machineId, recipeId: data.recipeId });
      return;
    }
    if (kind === 'power-link') {
      await sendCommand('power.link', { fromNodeId: data.fromNodeId, toNodeId: data.toNodeId });
      return;
    }
    if (kind === 'transfer') {
      await sendCommand('storage.transfer', {
        from: data.from,
        to: data.to,
        kind: form.dataset.kind,
        key: data.key,
        amount: data.amount,
      });
      return;
    }
    if (kind === 'handcraft') {
      await sendCommand('labor.queue_handcraft', { recipeId: data.recipeId, from: data.from, to: data.to });
    }
  });

  app.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'stride') {
      state.stride = target.value;
      store('stargate.solo.stride', state.stride);
      return;
    }
    const filterForm = target.closest('form[data-form=storage-filter]');
    if (filterForm && target.matches('select[name=plotId], select[name=facilityType]')) {
      if (typeof filterForm.requestSubmit === 'function') filterForm.requestSubmit();
      return;
    }
    const transfer = target.closest('form[data-form=transfer]');
    if (transfer && target.matches('select[name=from], select[name=to], select[name=key]')) {
      refreshTransferForm(transfer, target.matches('select[name=from]'));
    }
  });

  app.addEventListener('toggle', (event) => {
    const details = event.target?.closest?.('details.pipe-filter-details');
    if (!details) return;
    const pipeId = details.dataset.pipeId;
    if (!pipeId) return;
    if (details.open) state.openPipeFilters.add(pipeId);
    else state.openPipeFilters.delete(pipeId);
  }, true);

  app.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-act]');
    if (!button) return;
    const act = button.dataset.act;
    const id = button.dataset.id || '';
    if (act === 'logout') {
      try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* 本地会话失效也退出界面 */ }
      clearSessionAndRender();
      return;
    }
    if (act === 'tab') {
      if (state.running) stopRunning('已暂停：切换页面。');
      if (id !== 'plot') {
        state.plotLinkMode = false;
        state.plotSelection = [];
      }
      resetNodeDraft();
      state.tab = id;
      setNotice(null);
      render();
      window.scrollTo(0, 0);
      return;
    }
    if (act === 'refresh') {
      if (state.running) stopRunning('已暂停：手动刷新。');
      await reloadView();
      return;
    }
    if (act === 'step') {
      if (state.running) stopRunning(null);
      await sendCommand('time.advance', { ticks: 1 }, { econ: false, successText: '前进 1 刻。' });
      return;
    }
    if (act === 'run') {
      if (state.running) {
        stopRunning('已暂停。');
        render();
      } else {
        startRunning();
      }
      return;
    }
    if (state.busy) return;
    if (act === 'use-ep') {
      stopRunning(null);
      state.epId = id;
      state.companyId = '';
      state.selectedPlot = null;
      state.plotLinkMode = false;
      state.plotSelection = [];
      resetNodeDraft();
      state.storageFilter = { query: '', plotId: '', facilityType: 'all' };
      store('stargate.solo.ep', state.epId);
      store('stargate.solo.company', '');
      await reloadView();
      return;
    }
    if (act === 'use-company') {
      stopRunning(null);
      state.companyId = id;
      state.selectedPlot = null;
      state.plotLinkMode = false;
      state.plotSelection = [];
      resetNodeDraft();
      state.storageFilter = { query: '', plotId: '', facilityType: 'all' };
      store('stargate.solo.company', state.companyId);
      await reloadView();
      return;
    }
    if (act === 'toggle-cross-mode') {
      state.plotLinkMode = !state.plotLinkMode;
      if (state.plotLinkMode) {
        state.plotSelection = state.selectedPlot && state.view.plots.some((plot) => plot.id === state.selectedPlot)
          ? [state.selectedPlot]
          : [];
      } else {
        state.selectedPlot = state.plotSelection[state.plotSelection.length - 1] || state.selectedPlot;
        state.plotSelection = [];
      }
      resetNodeDraft();
      setNotice(state.plotLinkMode ? 'info' : null, state.plotLinkMode ? '跨地皮连线模式：请分别在两块地皮上选择节点。先点第一块，再点第二块。' : null);
      render();
      scrollToPlotDetail();
      return;
    }
    if (act === 'select-plot') {
      resetNodeDraft();
      setNotice(null);
      if (state.plotLinkMode) {
        const ids = state.plotSelection || [];
        if (ids.includes(id)) {
          state.plotSelection = ids.filter((entry) => entry !== id);
        } else if (ids.length >= 2) {
          state.plotSelection = [ids[1], id];
        } else {
          state.plotSelection = [...ids, id];
        }
        state.selectedPlot = state.plotSelection[state.plotSelection.length - 1] || state.selectedPlot;
      } else {
        state.selectedPlot = id;
      }
      render();
      scrollToPlotDetail();
      return;
    }
    if (act === 'operate-plot') {
      state.plotLinkMode = false;
      state.plotSelection = [];
      state.selectedPlot = id;
      resetNodeDraft();
      setNotice(null);
      render();
      scrollToPlotDetail();
      return;
    }
    if (act === 'claim-plot') {
      await sendCommand('plot.claim', { siteId: id, companyId: state.companyId }, {
        onSuccess: () => {
          state.selectedPlot = id;
          resetNodeDraft();
          if (state.plotLinkMode && !state.plotSelection.includes(id)) {
            state.plotSelection = [...state.plotSelection, id].slice(-2);
          }
        },
        successText: '地皮已归当前公司；现在可以在上面部署设备、放置节点并建立连接。',
      });
      return;
    }
    if (act === 'toggle-card') {
      if (state.collapsedCards.has(id)) state.collapsedCards.delete(id);
      else state.collapsedCards.add(id);
      render();
      return;
    }
    if (act === 'select-node') {
      handleNodeSelection(button.dataset.nodeKey || '');
      return;
    }
    if (act === 'clear-node-draft') {
      resetNodeDraft();
      setNotice(null);
      render();
      return;
    }
    if (act === 'confirm-connection') {
      const preview = connectionDraftPreview(state.view);
      if (preview.status !== 'ready') {
        setNotice('err', preview.reason || '请先选好一个输出端和一个输入端。');
        render();
        return;
      }
      if (preview.kind === 'pipe') {
        await sendCommand('pipe.build', {
          fromStorageId: preview.from.id,
          toStorageId: preview.to.id,
        }, {
          onSuccess: () => {
            resetNodeDraft();
            return `管道已建成：${preview.source.displayName} → ${preview.target.displayName}；${num(preview.cost)} 币已从公司账户扣除，并立即参与逐刻输送。`;
          },
        });
      } else {
        await sendCommand('power.link', {
          fromNodeId: preview.fromNode.id,
          toNodeId: preview.toNode.id,
        }, {
          onSuccess: () => {
            resetNodeDraft();
            return '能源连接已建立；两端节点现在参与每刻供电。';
          },
        });
      }
      return;
    }
    if (act === 'reset-storage-filter') {
      state.storageFilter = { query: '', plotId: '', facilityType: 'all' };
      setNotice(null);
      render();
      return;
    }
    if (act === 'remove-pipe') {
      await sendCommand('pipe.remove', { pipeId: id }, {
        onSuccess: () => { state.openPipeFilters.delete(id); },
        successText: '管道已拆除，不退还建设费。',
      });
      return;
    }
    if (act === 'unlink') {
      await sendCommand('power.unlink', { linkId: id });
      return;
    }
    if (act === 'battery-mode') {
      await sendCommand('power.set_battery_mode', { boxId: id, mode: button.dataset.mode });
      return;
    }
    if (act === 'repair') {
      await sendCommand('labor.queue_repair', { machineId: id }, { successText: '维修单已排队；每刻有一个维修名额，执行时一次处理全部问题。' });
    }
  });

  window.addEventListener('resize', () => {
    if (state.tab === 'plot') schedulePlotEdges();
  });

  async function init() {
    if (!state.token) {
      renderAuth();
      return;
    }
    try {
      const okay = await refreshViewFromServer();
      if (okay) render();
    } catch (error) {
      if (!handleAuthError(error)) {
        setNotice('err', error.message);
        renderAuth(error.message);
      }
    }
  }

  init();
})();
