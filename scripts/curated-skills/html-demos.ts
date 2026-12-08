/**
 * Self-contained, zero-external-request HTML before/after demos for visual Skill comparisons.
 * Every snippet uses inline CSS only (no scripts, no SVG, no external fonts/images)
 * so sanitizeDemoHtml preserves 100% of visual fidelity, and every layout fits cleanly
 * inside both side-by-side (~560px) and stacked (~1160px) preview viewports without overflow.
 */

// ===================== Pair 1: Web UI 反模板化设计 =====================

export const HTML_DEMO_FRONTEND_SLOP = `<style>
  body { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 26px 20px; color: #1f2937; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .wrap { width: 100%; max-width: 500px; background: rgba(255,255,255,0.96); border-radius: 18px; padding: 26px 24px; text-align: center; box-shadow: 0 14px 34px rgba(0,0,0,0.16); }
  .badge { display: inline-block; background: #ede9fe; color: #6d28d9; padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  h1 { margin: 12px 0 8px; font-size: 24px; line-height: 1.25; background: linear-gradient(90deg, #6366f1, #a855f7); -webkit-background-clip: text; color: transparent; }
  p { color: #6b7280; font-size: 13px; line-height: 1.6; margin: 0 0 18px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 18px; }
  .card { background: #f9fafb; border-radius: 12px; padding: 12px 8px; border: 1px solid #e5e7eb; box-shadow: 0 2px 6px rgba(0,0,0,0.04); }
  .card b { display: block; font-size: 18px; color: #4f46e5; }
  .card span { font-size: 11px; color: #6b7280; }
  .btn { display: inline-block; background: linear-gradient(90deg, #6366f1, #8b5cf6); color: #fff; padding: 10px 24px; border-radius: 999px; font-size: 13px; font-weight: 600; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .wrap { padding: 18px 14px; }
    .grid { grid-template-columns: minmax(0, 1fr); }
  }
</style>
<div class="wrap">
  <span class="badge">NEXT-GEN AI PLATFORM</span>
  <h1>重新定义智能算力体验</h1>
  <p>赋能团队实现高效协同与极致生产力跃迁，一站式管理您的全部云端模型资源。</p>
  <div class="grid">
    <div class="card"><b>99.9%</b><span>高可用保障</span></div>
    <div class="card"><b>10x</b><span>效率飞跃</span></div>
    <div class="card"><b>24/7</b><span>全天候支持</span></div>
  </div>
  <span class="btn">立即免费开启 →</span>
</div>`;

export const HTML_DEMO_FRONTEND_CRAFT = `<style>
  body { background: #f3f0e8; color: #16211d; padding: 18px; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .frame { width: 100%; max-width: 560px; background: #fffdf9; border: 1px solid #dcd5c7; border-radius: 12px; overflow: hidden; box-shadow: 0 8px 24px rgba(22,33,29,0.07); }
  .topbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 11px 18px; background: #14221d; color: #c7d9d1; font-size: 12px; }
  .live { display: inline-flex; align-items: center; gap: 7px; color: #eef7f3; font-weight: 600; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: #34d399; box-shadow: 0 0 0 3px rgba(52,211,153,0.22); }
  .hero { padding: 18px 18px 16px; display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(170px, 0.95fr); gap: 16px; align-items: center; border-bottom: 1px solid #ece6da; }
  h1 { margin: 0; font-size: 20px; line-height: 1.28; font-weight: 750; letter-spacing: -0.02em; color: #12201b; }
  .sub { margin: 7px 0 0; font-size: 12.5px; line-height: 1.5; color: #5b6b64; }
  .budget { background: #f7f4ec; border: 1px solid #e2dacb; border-radius: 8px; padding: 12px 14px; }
  .budget-head { display: flex; justify-content: space-between; align-items: baseline; font-size: 11px; color: #66756e; }
  .budget-val { margin: 5px 0 8px; display: flex; align-items: baseline; gap: 6px; }
  .budget-val strong { font-size: 24px; font-weight: 750; color: #12201b; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
  .budget-val span { font-size: 11.5px; color: #66756e; font-variant-numeric: tabular-nums; }
  .track { height: 7px; background: #e5dfd2; border-radius: 99px; overflow: hidden; }
  .fill { height: 100%; width: 65%; background: linear-gradient(90deg, #1b6b52, #2b8a6b); border-radius: 99px; }
  .save { margin-top: 6px; font-size: 11px; font-weight: 600; color: #1b6b52; }
  .metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-bottom: 1px solid #ece6da; background: #fbf9f4; }
  .m { padding: 11px 16px; border-right: 1px solid #ece6da; }
  .m:last-child { border-right: 0; }
  .m small { display: block; font-size: 11px; color: #6a7871; margin-bottom: 2px; }
  .m strong { font-size: 15px; font-weight: 700; color: #14221d; font-variant-numeric: tabular-nums; }
  .channels { padding: 10px 18px; display: grid; gap: 7px; border-bottom: 1px solid #ece6da; }
  .ch { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: #36453f; }
  .ch-name { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; }
  .pill { font-size: 10.5px; padding: 2px 7px; border-radius: 99px; background: #e5f5ee; color: #146349; font-weight: 600; }
  .amt { font-variant-numeric: tabular-nums; font-weight: 650; color: #14221d; }
  .foot { padding: 11px 18px; display: flex; justify-content: space-between; align-items: center; gap: 10px; background: #f8f5ee; }
  .foot span { font-size: 11.5px; color: #5f6f68; }
  .cta { background: #14221d; color: #fffdf9; padding: 7px 14px; border-radius: 6px; font-size: 12px; font-weight: 650; white-space: nowrap; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .topbar, .foot { flex-wrap: wrap; }
    .hero { grid-template-columns: minmax(0, 1fr); }
    .metrics { grid-template-columns: minmax(0, 1fr); }
    .m { border-right: 0; border-bottom: 1px solid #ece6da; }
    .m:last-child { border-bottom: 0; }
  }
</style>
<div class="frame">
  <div class="topbar">
    <span class="live"><i class="dot"></i>生产账单工作台 · 14 通道在线</span>
    <span>账期 12/01 – 12/31</span>
  </div>
  <div class="hero">
    <div>
      <h1>把 6 家中转站账单<br>装进同一块实时看板</h1>
      <p class="sub">按日追踪成员 Token 消耗与配额重置窗口，预算超 80% 前自动预警。</p>
    </div>
    <div class="budget">
      <div class="budget-head"><span>本月实付</span><span>65%</span></div>
      <div class="budget-val"><strong>¥1,428</strong><span>/ ¥2,200</span></div>
      <div class="track"><div class="fill"></div></div>
      <div class="save">较官价直连已省 ¥612</div>
    </div>
  </div>
  <div class="metrics">
    <div class="m"><small>接入通道</small><strong>14 个账户</strong></div>
    <div class="m"><small>平均首字延迟</small><strong>380 ms</strong></div>
    <div class="m"><small>缓存命中率</small><strong>61.4%</strong></div>
  </div>
  <div class="channels">
    <div class="ch"><span class="ch-name">Sub2API 主池 <span class="pill">健康</span></span><span class="amt">¥712.40</span></div>
    <div class="ch"><span class="ch-name">Codex 团队包月 <span class="pill">健康</span></span><span class="amt">¥480.00</span></div>
  </div>
  <div class="foot">
    <span>SQLite 加密落盘 · 零云端密钥托管</span>
    <span class="cta">接入新通道</span>
  </div>
</div>`;

// ===================== Pair 2: Impeccable 工业级前端设计总监 =====================

export const HTML_DEMO_IMPECCABLE_BEFORE = `<style>
  body { background: #eef2ff; padding: 18px; color: #1e293b; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .box { width: 100%; max-width: 540px; background: #fff; border-radius: 16px; padding: 18px; box-shadow: 0 10px 25px rgba(99,102,241,0.14); }
  h2 { margin: 0 0 12px; font-size: 18px; color: #312e81; }
  .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 14px; }
  .c1 { background: linear-gradient(135deg, #34d399, #059669); color: #fff; padding: 12px; border-radius: 12px; box-shadow: 0 6px 14px rgba(16,185,129,0.3); }
  .c2 { background: linear-gradient(135deg, #60a5fa, #2563eb); color: #fff; padding: 12px; border-radius: 12px; box-shadow: 0 6px 14px rgba(37,99,235,0.3); }
  .c3 { background: linear-gradient(135deg, #f472b6, #9333ea); color: #fff; padding: 12px; border-radius: 12px; box-shadow: 0 6px 14px rgba(147,51,234,0.3); }
  .cards small { font-size: 11px; opacity: 0.9; display: block; }
  .cards b { font-size: 20px; }
  .list { border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; margin-bottom: 14px; }
  .row { display: flex; justify-content: space-between; padding: 9px 12px; border-bottom: 1px solid #f1f5f9; font-size: 12.5px; }
  .row:last-child { border-bottom: 0; }
  .btns { display: flex; gap: 8px; }
  .b { flex: 1; text-align: center; padding: 9px; border-radius: 10px; font-size: 12px; font-weight: 700; color: #fff; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .box { padding: 14px; }
    .cards { grid-template-columns: minmax(0, 1fr); }
    .btns { flex-direction: column; }
  }
</style>
<div class="box">
  <h2>🚀 系统部署与监控中心</h2>
  <div class="cards">
    <div class="c1"><small>在线率</small><b>99.98%</b></div>
    <div class="c2"><small>P95 延迟</small><b>142ms</b></div>
    <div class="c3"><small>今日构建</small><b>18 次</b></div>
  </div>
  <div class="list">
    <div class="row"><span>v0.1.20 · Skill 仓库升级</span><span style="color:#16a34a;font-weight:700;">成功</span></div>
    <div class="row"><span>v0.1.19 · AI 发现重构</span><span style="color:#16a34a;font-weight:700;">成功</span></div>
    <div class="row"><span>v0.1.18 · 本机同步提速</span><span style="color:#ea580c;font-weight:700;">已回滚</span></div>
  </div>
  <div class="btns">
    <span class="b" style="background:#4f46e5;">立即发布</span>
    <span class="b" style="background:#0891b2;">查看日志</span>
    <span class="b" style="background:#e11d48;">紧急回滚</span>
  </div>
</div>`;

export const HTML_DEMO_IMPECCABLE_AFTER = `<style>
  body { background: #101316; color: #e8edf2; padding: 18px; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .console { width: 100%; max-width: 560px; background: #171b20; border: 1px solid #28303a; border-radius: 10px; overflow: hidden; }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 13px 18px; border-bottom: 1px solid #252d36; }
  .proj { display: grid; gap: 2px; }
  .proj strong { font-size: 14.5px; font-weight: 700; color: #f4f7fa; letter-spacing: -0.01em; }
  .proj span { font-size: 11.5px; color: #8b98a6; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .status { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 99px; background: rgba(16,185,129,0.12); border: 1px solid rgba(16,185,129,0.32); color: #6ee7b7; font-size: 11.5px; font-weight: 600; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: #34d399; }
  .slis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-bottom: 1px solid #252d36; }
  .sli { padding: 14px 16px; border-right: 1px solid #252d36; }
  .sli:last-child { border-right: 0; }
  .sli label { display: block; font-size: 11px; color: #8391a0; margin-bottom: 4px; }
  .sli strong { display: block; font-size: 20px; font-weight: 700; color: #f8fafc; font-variant-numeric: tabular-nums; }
  .spark { display: flex; align-items: flex-end; gap: 3px; height: 18px; margin-top: 8px; }
  .spark i { flex: 1; background: #2c3744; border-radius: 2px; display: block; }
  .spark i.hi { background: #38bdf8; }
  .deploys { padding: 8px 18px 10px; }
  .dep { display: grid; grid-template-columns: 70px 1fr 64px 54px; align-items: center; gap: 8px; padding: 9px 0; border-bottom: 1px solid #222932; font-size: 12px; }
  .dep:last-child { border-bottom: 0; }
  .ver { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 650; color: #dbe5f0; }
  .desc { color: #a7b4c2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .dur { text-align: right; color: #7e8c9b; font-variant-numeric: tabular-nums; }
  .ok { text-align: right; color: #6ee7b7; font-weight: 600; }
  .warn { text-align: right; color: #fbbf24; font-weight: 600; }
  .foot { padding: 11px 18px; border-top: 1px solid #252d36; background: #13171b; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
  .actions { display: flex; gap: 8px; align-items: center; }
  .btn-ghost { padding: 6px 11px; border-radius: 6px; border: 1px solid #2f3944; color: #b8c4d0; font-size: 12px; font-weight: 500; }
  .btn-primary { padding: 6px 13px; border-radius: 6px; background: #f1f5f9; color: #0f172a; font-size: 12px; font-weight: 700; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .head, .foot { flex-wrap: wrap; }
    .slis { grid-template-columns: minmax(0, 1fr); }
    .sli { border-right: 0; border-bottom: 1px solid #252d36; }
    .sli:last-child { border-bottom: 0; }
    .dep { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 10px; }
    .desc { grid-column: 1 / -1; grid-row: 2; white-space: normal; }
    .dur { grid-column: 1; grid-row: 3; text-align: left; }
    .ok, .warn { grid-column: 2; grid-row: 1; }
  }
</style>
<div class="console">
  <div class="head">
    <div class="proj">
      <strong>ai-workbench · 生产环境</strong>
      <span>main @ c9b7077 · aiot-prod-01</span>
    </div>
    <span class="status"><i class="dot"></i>运行正常</span>
  </div>
  <div class="slis">
    <div class="sli">
      <label>30 日可用率</label>
      <strong>99.98%</strong>
      <div class="spark"><i style="height:85%"></i><i style="height:90%"></i><i style="height:88%"></i><i style="height:95%"></i><i style="height:92%"></i><i class="hi" style="height:100%"></i></div>
    </div>
    <div class="sli">
      <label>API P95 延迟</label>
      <strong>142 ms</strong>
      <div class="spark"><i style="height:70%"></i><i style="height:60%"></i><i style="height:75%"></i><i style="height:55%"></i><i style="height:48%"></i><i class="hi" style="height:42%"></i></div>
    </div>
    <div class="sli">
      <label>近 7 天构建</label>
      <strong>18 次</strong>
      <div class="spark"><i style="height:35%"></i><i style="height:50%"></i><i style="height:40%"></i><i style="height:80%"></i><i style="height:65%"></i><i class="hi" style="height:90%"></i></div>
    </div>
  </div>
  <div class="deploys">
    <div class="dep"><span class="ver">v0.1.20</span><span class="desc">Skill 仓库场景分类与效果对比</span><span class="dur">34s</span><span class="ok">线上</span></div>
    <div class="dep"><span class="ver">v0.1.19</span><span class="desc">AI 发现工作台与 Pi 同步</span><span class="dur">31s</span><span class="ok">通过</span></div>
    <div class="dep"><span class="ver">v0.1.18</span><span class="desc">本机客户端 5 分钟增量同步</span><span class="dur">29s</span><span class="warn">已回滚</span></div>
  </div>
  <div class="foot">
    <span style="font-size:11.5px;color:#7e8c9b;">加密备份已就绪 · 19 工作区已迁移</span>
    <div class="actions">
      <span class="btn-ghost">查看日志</span>
      <span class="btn-ghost">回滚</span>
      <span class="btn-primary">部署新版本</span>
    </div>
  </div>
</div>`;

// ===================== Pair 3: UI/UX Pro Max 设计系统知识库 =====================

export const HTML_DEMO_DESIGN_SYSTEM_BEFORE = `<style>
  body { background: #f3f4f6; padding: 20px; color: #111827; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .panel { width: 100%; max-width: 520px; background: #fff; padding: 20px; border-radius: 8px; border: 1px solid #d1d5db; }
  h2 { margin: 0 0 12px; font-size: 18px; }
  .row { display: flex; gap: 8px; margin-bottom: 14px; }
  .box { flex: 1; padding: 12px; background: #eff6ff; border: 1px solid #93c5fd; border-radius: 6px; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { border: 1px solid #e5e7eb; padding: 8px 10px; text-align: left; }
  th { background: #f9fafb; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .panel { padding: 14px; }
    .row { flex-direction: column; }
  }
</style>
<div class="panel">
  <h2>团队用量统计</h2>
  <div class="row">
    <div class="box">今日请求<br><b>1284</b></div>
    <div class="box">总 Token<br><b>4.2M</b></div>
    <div class="box">今日花费<br><b>$12.4</b></div>
  </div>
  <table>
    <tr><th>成员</th><th>模型</th><th>消耗</th></tr>
    <tr><td>Alice</td><td>Claude</td><td>$6.1</td></tr>
    <tr><td>Bob</td><td>Codex</td><td>$4.8</td></tr>
    <tr><td>Wang</td><td>Pi</td><td>$1.5</td></tr>
  </table>
</div>`;

export const HTML_DEMO_DESIGN_SYSTEM_AFTER = `<style>
  body { background: #f4f2ec; padding: 18px; color: #18221e; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .board { width: 100%; max-width: 560px; background: #fffdf9; border: 1px solid #dcd5c8; border-radius: 12px; overflow: hidden; box-shadow: 0 8px 22px rgba(24,34,30,0.06); }
  .hdr { padding: 14px 18px; border-bottom: 1px solid #eae4d8; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .hdr-title { display: grid; gap: 2px; }
  .hdr h2 { margin: 0; font-size: 15.5px; font-weight: 750; letter-spacing: -0.01em; color: #12211b; }
  .hdr small { font-size: 11px; color: #6c7771; }
  .tokens { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 99px; background: #f5f1e8; border: 1px solid #e4ddd0; font-size: 11px; color: #4f5d57; }
  .sw { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
  .kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-bottom: 1px solid #eae4d8; }
  .kpi { padding: 13px 14px; border-right: 1px solid #eae4d8; min-width: 0; }
  .kpi:last-child { border-right: 0; }
  .kpi label { display: block; font-size: 11px; color: #68736d; margin-bottom: 3px; }
  .kpi strong { display: block; font-size: 20px; font-weight: 750; font-variant-numeric: tabular-nums; color: #132c23; letter-spacing: -0.02em; }
  .kpi em { display: block; font-style: normal; font-size: 11px; color: #177855; margin-top: 2px; font-weight: 600; }
  .list { padding: 10px 18px 12px; }
  .item { display: grid; grid-template-columns: 108px minmax(0, 1fr) 58px; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px solid #f0ebe0; font-size: 12.5px; }
  .item:last-child { border-bottom: 0; }
  .who { display: grid; gap: 1px; }
  .who strong { color: #162520; font-weight: 650; }
  .who span { font-size: 11px; color: #6d7973; }
  .bar { height: 9px; background: #ede8dc; border-radius: 99px; overflow: hidden; display: flex; }
  .seg1 { background: #186a50; height: 100%; }
  .seg2 { background: #2f7ae5; height: 100%; }
  .seg3 { background: #d97757; height: 100%; }
  .amt { text-align: right; font-variant-numeric: tabular-nums; font-weight: 700; color: #14241e; }
  .legend { padding: 9px 18px; border-top: 1px solid #eae4d8; background: #faf7f0; display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: #66726c; }
  .leg-items { display: flex; gap: 12px; }
  .leg { display: inline-flex; align-items: center; gap: 5px; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .hdr, .legend { flex-wrap: wrap; gap: 6px; }
    .kpis { grid-template-columns: minmax(0, 1fr); }
    .kpi { border-right: 0; border-bottom: 1px solid #eae4d8; }
    .kpi:last-child { border-bottom: 0; }
    .item { grid-template-columns: minmax(0, 1fr) auto; gap: 6px 10px; }
    .bar { grid-column: 1 / -1; grid-row: 2; }
  }
</style>
<div class="board">
  <div class="hdr">
    <div class="hdr-title">
      <h2>团队今日模型消耗</h2>
      <small>北京时间 12-08 · 统一人民币实扣口径</small>
    </div>
    <span class="tokens"><i class="sw" style="background:#186a50"></i><i class="sw" style="background:#2f7ae5"></i><i class="sw" style="background:#d97757"></i>DESIGN.md</span>
  </div>
  <div class="kpis">
    <div class="kpi"><label>有效请求</label><strong>1,284</strong><em>较昨日 +14%</em></div>
    <div class="kpi"><label>Token 吞吐</label><strong>4.20M</strong><em>缓存命中 62%</em></div>
    <div class="kpi"><label>实扣折算</label><strong>¥83.1</strong><em>低于预算 31%</em></div>
  </div>
  <div class="list">
    <div class="item">
      <div class="who"><strong>林工</strong><span>Claude + Codex</span></div>
      <div class="bar"><div class="seg1" style="width:52%"></div><div class="seg2" style="width:24%"></div></div>
      <span class="amt">¥40.9</span>
    </div>
    <div class="item">
      <div class="who"><strong>陈工</strong><span>Codex 主力</span></div>
      <div class="bar"><div class="seg2" style="width:46%"></div><div class="seg1" style="width:14%"></div></div>
      <span class="amt">¥32.2</span>
    </div>
    <div class="item">
      <div class="who"><strong>王工</strong><span>Pi Agent</span></div>
      <div class="bar"><div class="seg3" style="width:24%"></div></div>
      <span class="amt">¥10.0</span>
    </div>
  </div>
  <div class="legend">
    <div class="leg-items">
      <span class="leg"><i class="sw" style="background:#186a50"></i>Claude</span>
      <span class="leg"><i class="sw" style="background:#2f7ae5"></i>Codex</span>
      <span class="leg"><i class="sw" style="background:#d97757"></i>Pi</span>
    </div>
    <span>日预算上限 ¥120.0</span>
  </div>
</div>`;

// ===================== Pair 4: Anthropic Frontend Design 编辑级首屏 =====================

export const HTML_DEMO_ANTHROPIC_FD_BEFORE = `<style>
  body { background: linear-gradient(180deg, #f5f3ff 0%, #eef2ff 100%); padding: 20px; color: #1e1b4b; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .hero { width: 100%; max-width: 520px; text-align: center; background: #fff; border: 1px solid #e0e7ff; border-radius: 16px; padding: 24px 20px; box-shadow: 0 8px 24px rgba(79,70,229,0.08); }
  .pill { display: inline-block; padding: 4px 12px; border-radius: 999px; background: #e0e7ff; color: #4338ca; font-size: 11px; font-weight: 700; }
  h1 { margin: 12px 0 8px; font-size: 22px; color: #1e1b4b; }
  p { margin: 0 0 16px; font-size: 13px; color: #64748b; line-height: 1.55; }
  .btns { display: flex; justify-content: center; gap: 10px; margin-bottom: 18px; }
  .pbtn { background: #4f46e5; color: #fff; padding: 8px 18px; border-radius: 8px; font-size: 12.5px; font-weight: 600; }
  .sbtn { background: #f1f5f9; color: #334155; padding: 8px 18px; border-radius: 8px; font-size: 12.5px; font-weight: 600; }
  .feats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .f { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 8px; font-size: 11.5px; color: #475569; }
  .f b { display: block; color: #1e293b; margin-bottom: 3px; font-size: 12.5px; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .hero { padding: 18px 14px; }
    .feats { grid-template-columns: minmax(0, 1fr); }
  }
</style>
<div class="hero">
  <span class="pill">✨ AI 研发效能云平台</span>
  <h1>一站式智能研发协作解决方案</h1>
  <p>借助前沿人工智能技术，全面提升团队代码质量、项目交付效率与资源利用率。</p>
  <div class="btns">
    <span class="pbtn">开始体验</span>
    <span class="sbtn">了解更多</span>
  </div>
  <div class="feats">
    <div class="f"><b>智能高效</b>全方位加速研发流程</div>
    <div class="f"><b>安全可靠</b>企业级权限保护体系</div>
    <div class="f"><b>灵活扩展</b>轻松对接各类大模型</div>
  </div>
</div>`;

export const HTML_DEMO_ANTHROPIC_FD_AFTER = `<style>
  body { background: #faf7f0; color: #121513; padding: 18px; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  .poster { width: 100%; max-width: 560px; background: #fffdf8; border: 1.5px solid #161b18; }
  .bar { display: flex; justify-content: space-between; align-items: center; padding: 9px 16px; border-bottom: 1.5px solid #161b18; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #3d4741; }
  .accent { color: #c84b31; }
  .grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.95fr); }
  .left { padding: 20px 18px; border-right: 1.5px solid #161b18; display: flex; flex-direction: column; justify-content: space-between; gap: 16px; }
  .eyebrow { font-size: 11px; font-weight: 700; color: #c84b31; letter-spacing: 0.06em; margin-bottom: 8px; }
  h1 { margin: 0; font-size: 24px; line-height: 1.16; font-weight: 800; letter-spacing: -0.025em; color: #111613; }
  .lead { margin: 10px 0 0; font-size: 12.5px; line-height: 1.55; color: #46524b; }
  .cta-row { display: flex; align-items: center; gap: 12px; }
  .cta { background: #c84b31; color: #fffdf8; padding: 8px 15px; font-size: 12px; font-weight: 700; }
  .note { font-size: 11px; color: #5f6c64; }
  .right { display: grid; grid-template-rows: repeat(3, 1fr); }
  .spec { padding: 14px 16px; border-bottom: 1px solid #d9d3c7; display: grid; gap: 3px; align-content: center; }
  .spec:last-child { border-bottom: 0; }
  .spec-num { font-size: 10.5px; font-weight: 700; color: #c84b31; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .spec strong { font-size: 13.5px; font-weight: 750; color: #141916; }
  .spec span { font-size: 11.5px; color: #546159; line-height: 1.4; }
  .bottom { padding: 9px 16px; border-top: 1.5px solid #161b18; background: #141916; color: #e5e0d5; display: flex; justify-content: space-between; font-size: 11px; font-variant-numeric: tabular-nums; }
  @media (max-width: 420px) {
    body { padding: 12px; align-items: flex-start; }
    .bar, .bottom, .cta-row { flex-wrap: wrap; gap: 6px; }
    .grid { grid-template-columns: minmax(0, 1fr); }
    .left { border-right: 0; border-bottom: 1.5px solid #161b18; }
  }
</style>
<div class="poster">
  <div class="bar">
    <span>AI WORKBENCH · 工程台</span>
    <span class="accent">EDITION 2026</span>
  </div>
  <div class="grid">
    <div class="left">
      <div>
        <div class="eyebrow">01 / 团队算力透明化</div>
        <h1>告别零散账单<br>让每一分算力透明可控</h1>
        <p class="lead">本地采集 Codex、Pi 与中转站真实消耗，零外发密钥，按天复盘成本结构。</p>
      </div>
      <div class="cta-row">
        <span class="cta">进入工作台</span>
        <span class="note">19 名成员已接入</span>
      </div>
    </div>
    <div class="right">
      <div class="spec"><span class="spec-num">01</span><strong>5 分钟静默增量</strong><span>Windows 无黑框只读扫描</span></div>
      <div class="spec"><span class="spec-num">02</span><strong>涉密硬短路</strong><span>本地数据严禁外发云端 AI</span></div>
      <div class="spec"><span class="spec-num">03</span><strong>AES-256 备份</strong><span>每日自动加密落盘可回滚</span></div>
    </div>
  </div>
  <div class="bottom">
    <span>月均实付降幅 -38%</span>
    <span>SQLite 单机零依赖</span>
  </div>
</div>`;

// ===================== Pair 5: Frontend Slides 16:9 演示文稿 =====================

export const HTML_DEMO_SLIDE_BEFORE = `<style>
  body { background: #ffffff; color: #1e293b; }
  .slide { width: 1920px; height: 1080px; padding: 90px 110px; background: linear-gradient(180deg, #eff6ff 0%, #ffffff 100%); display: flex; flex-direction: column; justify-content: flex-start; gap: 36px; }
  .title { font-size: 68px; font-weight: 700; color: #1d4ed8; border-bottom: 6px solid #3b82f6; padding-bottom: 24px; margin: 0; }
  ul { margin: 0; padding-left: 56px; font-size: 42px; line-height: 1.85; color: #334155; }
  li { margin-bottom: 18px; }
  .foot { margin-top: auto; font-size: 28px; color: #94a3b8; text-align: right; }
</style>
<div class="slide" data-slide-stage="16x9">
  <h1 class="title">2026 Q4 团队 AI 工程化提效总结</h1>
  <ul>
    <li>引入了多个 AI 编程助手工具，显著提升了团队整体的研发效率和交付速度。</li>
    <li>通过统一管理 API 账单和中转站，有效降低了模型调用成本，实现了降本增效。</li>
    <li>建设了内部 Skill 仓库和知识库，沉淀了大量最佳实践，赋能新成员快速上手。</li>
    <li>下一步将继续探索自动化工作流，全面拥抱 AI 原生开发模式，再创佳绩。</li>
  </ul>
  <div class="foot">Page 3 / 12 · Internal Presentation</div>
</div>`;

export const HTML_DEMO_SLIDE_AFTER = `<style>
  body { background: #0d1613; color: #f6faf8; }
  .slide { width: 1920px; height: 1080px; padding: 78px 96px; background: radial-gradient(circle at 88% 12%, rgba(45,212,191,0.20), transparent 44%), radial-gradient(circle at 12% 88%, rgba(224,122,95,0.14), transparent 38%), #0d1613; display: grid; grid-template-rows: auto 1fr auto; gap: 44px; }
  .top { display: flex; justify-content: space-between; align-items: center; font-size: 30px; color: #96b5a8; letter-spacing: 0.04em; font-weight: 600; }
  .pill { border: 2px solid #2e5548; background: rgba(45,212,191,0.10); padding: 10px 26px; border-radius: 999px; color: #7af0dc; }
  .main { display: grid; grid-template-columns: 1.08fr 1fr; gap: 68px; align-items: center; }
  .hero-num { font-size: 164px; line-height: 0.96; font-weight: 850; color: #ff8c6b; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; margin-bottom: 18px; }
  h1 { margin: 0; font-size: 72px; line-height: 1.14; font-weight: 780; letter-spacing: -0.02em; color: #ffffff; }
  .lead { margin: 26px 0 0; font-size: 36px; line-height: 1.5; color: #b7ccc2; }
  .stats { display: grid; gap: 28px; }
  .stat { background: #14221d; border: 2px solid #284239; border-left: 10px solid #2dd4bf; padding: 34px 40px; border-radius: 16px; display: grid; gap: 14px; }
  .stat.warm { border-left-color: #ff8c6b; }
  .stat-row { display: flex; justify-content: space-between; align-items: baseline; gap: 24px; }
  .stat b { font-size: 68px; font-weight: 800; font-variant-numeric: tabular-nums; color: #ffffff; }
  .stat span { font-size: 34px; color: #cbe0d6; font-weight: 600; text-align: right; }
  .stat small { font-size: 28px; color: #92afa2; }
  .bottom { display: flex; justify-content: space-between; border-top: 2px solid #22372f; padding-top: 26px; font-size: 28px; color: #8aa79b; }
</style>
<div class="slide" data-slide-stage="16x9">
  <div class="top">
    <span>AI WORKBENCH · Q4 工程复盘</span>
    <span class="pill">03 / 核心结论</span>
  </div>
  <div class="main">
    <div>
      <div class="hero-num">-38%</div>
      <h1>统一接管 14 条通道，月均算力实付直降近四成</h1>
      <p class="lead">淘汰低效直连与重复订阅，沉淀 15 个可复用团队 Skill 标准件。</p>
    </div>
    <div class="stats">
      <div class="stat">
        <div class="stat-row"><b>¥1,428</b><span>月均 API 实付</span></div>
        <small>由 ¥2,310 降至 ¥1,428（总请求反升 27%）</small>
      </div>
      <div class="stat warm">
        <div class="stat-row"><b>4.6h / 周</b><span>人均审查与交接省时</span></div>
        <small>Handoff + 交叉复核替代手工整理</small>
      </div>
      <div class="stat">
        <div class="stat-row"><b>19 / 19</b><span>成员全量接入</span></div>
        <small>日账单自动核对 · 零人工报账</small>
      </div>
    </div>
  </div>
  <div class="bottom">
    <span>口径：ai-workbench 2026-10 至 2026-12 生产库统计（N=19）</span>
    <span>1920 × 1080 锁定舞台 · 零外部依赖</span>
  </div>
</div>`;
