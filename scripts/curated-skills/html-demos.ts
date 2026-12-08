/**
 * Self-contained, zero-external-request HTML before/after demos for visual Skill comparisons.
 * Every snippet uses inline CSS only (no scripts, no external fonts/images) and passes sanitizeDemoHtml cleanly.
 */

export const HTML_DEMO_FRONTEND_SLOP = `<style>
  body { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 28px; color: #1f2937; }
  .wrap { max-width: 560px; margin: 0 auto; background: rgba(255,255,255,0.96); border-radius: 16px; padding: 28px; text-align: center; box-shadow: 0 12px 30px rgba(0,0,0,0.12); }
  .badge { display: inline-block; background: #ede9fe; color: #6d28d9; padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  h1 { margin: 12px 0 8px; font-size: 24px; background: linear-gradient(90deg, #6366f1, #a855f7); -webkit-background-clip: text; color: transparent; }
  p { color: #6b7280; font-size: 13px; line-height: 1.6; margin: 0 0 18px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 18px; }
  .card { background: #f9fafb; border-radius: 12px; padding: 12px; border: 1px solid #e5e7eb; box-shadow: 0 2px 6px rgba(0,0,0,0.04); }
  .card b { display: block; font-size: 18px; color: #4f46e5; }
  .card span { font-size: 11px; color: #6b7280; }
  .btn { display: inline-block; background: linear-gradient(90deg, #6366f1, #8b5cf6); color: #fff; padding: 10px 22px; border-radius: 999px; font-size: 13px; font-weight: 600; }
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
  body { background: #0f1412; color: #eef2ef; padding: 24px; }
  .sheet { max-width: 600px; margin: 0 auto; background: #161d1a; border: 1px solid #283530; border-radius: 6px; overflow: hidden; }
  .top { display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; border-bottom: 1px solid #25312c; font-size: 12px; color: #8fa399; }
  .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #34d399; margin-right: 6px; }
  .hero { padding: 22px 20px 18px; display: grid; grid-template-columns: 1.45fr 1fr; gap: 18px; align-items: end; }
  h1 { margin: 0; font-size: 24px; line-height: 1.2; font-weight: 650; letter-spacing: -0.02em; color: #f6faf8; }
  .sub { margin: 10px 0 0; font-size: 13px; line-height: 1.55; color: #a3b5ac; }
  .meter { background: #0d1210; border: 1px solid #24302b; border-radius: 4px; padding: 14px; }
  .meter-label { font-size: 11px; color: #7e948a; }
  .meter-num { font-size: 28px; font-weight: 700; color: #f4efe6; margin: 4px 0 8px; font-variant-numeric: tabular-nums; }
  .bar { height: 6px; background: #212c27; border-radius: 2px; overflow: hidden; }
  .bar > i { display: block; height: 100%; width: 68%; background: #e07a5f; }
  .rows { border-top: 1px solid #25312c; display: grid; grid-template-columns: repeat(3, 1fr); }
  .cell { padding: 13px 18px; border-right: 1px solid #25312c; }
  .cell:last-child { border-right: 0; }
  .cell small { display: block; font-size: 11px; color: #7e948a; margin-bottom: 4px; }
  .cell strong { font-size: 15px; color: #eef2ef; font-variant-numeric: tabular-nums; }
  .foot { padding: 13px 20px; border-top: 1px solid #25312c; display: flex; justify-content: space-between; align-items: center; background: #121816; }
  .cta { background: #e07a5f; color: #121816; padding: 8px 16px; border-radius: 4px; font-size: 13px; font-weight: 700; }
</style>
<div class="sheet">
  <div class="top">
    <span><i class="dot"></i>生产集群 · 华东 1 区</span>
    <span>月度账期 12/01 – 12/31</span>
  </div>
  <div class="hero">
    <div>
      <h1>把 6 家中转站账单压进同一块实时仪表盘</h1>
      <p class="sub">按日追踪每名成员的 Token 消耗与套餐重置窗口，超额前 48 小时自动告警。</p>
    </div>
    <div class="meter">
      <div class="meter-label">本月实付预算进度</div>
      <div class="meter-num">¥1,428</div>
      <div class="bar"><i></i></div>
    </div>
  </div>
  <div class="rows">
    <div class="cell"><small>接入通道</small><strong>14 个账户</strong></div>
    <div class="cell"><small>平均首字延迟</small><strong>380 ms</strong></div>
    <div class="cell"><small>本月节省溢价</small><strong>¥612</strong></div>
  </div>
  <div class="foot">
    <span style="font-size:12px;color:#8fa399;">SQLite 本地落盘 · 零云端密钥托管</span>
    <span class="cta">接入第一个账户</span>
  </div>
</div>`;

export const HTML_DEMO_DESIGN_SYSTEM_BEFORE = `<style>
  body { background: #f3f4f6; padding: 24px; color: #111827; }
  .panel { max-width: 560px; margin: 0 auto; background: #fff; padding: 20px; border-radius: 8px; border: 1px solid #d1d5db; }
  h2 { margin: 0 0 12px; font-size: 18px; }
  .row { display: flex; gap: 8px; margin-bottom: 12px; }
  .box { flex: 1; padding: 12px; background: #eff6ff; border: 1px solid #93c5fd; border-radius: 6px; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; }
  th { background: #f9fafb; }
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
  </table>
</div>`;

export const HTML_DEMO_DESIGN_SYSTEM_AFTER = `<style>
  body { background: #f6f4ef; padding: 22px; color: #1c2420; }
  .board { max-width: 580px; margin: 0 auto; background: #fffdf9; border: 1px solid #ded8cc; border-radius: 10px; overflow: hidden; }
  .hdr { padding: 16px 20px; border-bottom: 1px solid #eae4d8; display: flex; justify-content: space-between; align-items: baseline; }
  .hdr h2 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
  .hdr span { font-size: 12px; color: #6c756f; }
  .kpis { display: grid; grid-template-columns: repeat(3, 1fr); border-bottom: 1px solid #eae4d8; }
  .kpi { padding: 14px 20px; border-right: 1px solid #eae4d8; }
  .kpi:last-child { border-right: 0; }
  .kpi label { display: block; font-size: 11px; color: #6c756f; margin-bottom: 4px; }
  .kpi strong { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; color: #163026; }
  .kpi em { display: block; font-style: normal; font-size: 11px; color: #1b7f5a; margin-top: 2px; }
  .list { padding: 10px 20px 14px; }
  .item { display: grid; grid-template-columns: 90px 1fr 72px; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px solid #f0ebe1; font-size: 13px; }
  .item:last-child { border-bottom: 0; }
  .track { height: 7px; background: #ede8dd; border-radius: 99px; overflow: hidden; }
  .fill { height: 100%; background: #1f6f54; border-radius: 99px; }
  .amt { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
</style>
<div class="board">
  <div class="hdr">
    <h2>团队今日模型消耗</h2>
    <span>北京时间 12-08 · 实时同步</span>
  </div>
  <div class="kpis">
    <div class="kpi"><label>有效请求</label><strong>1,284</strong><em>较昨日 +14%</em></div>
    <div class="kpi"><label>Token 吞吐</label><strong>4.20M</strong><em>缓存命中 62%</em></div>
    <div class="kpi"><label>实扣折算</label><strong>¥83.1</strong><em>低于日预算 31%</em></div>
  </div>
  <div class="list">
    <div class="item"><strong>林工 · Claude</strong><div class="track"><div class="fill" style="width:76%"></div></div><span class="amt">¥40.9</span></div>
    <div class="item"><strong>陈工 · Codex</strong><div class="track"><div class="fill" style="width:58%;background:#3a86ff"></div></div><span class="amt">¥32.2</span></div>
    <div class="item"><strong>王工 · Pi</strong><div class="track"><div class="fill" style="width:22%;background:#d97757"></div></div><span class="amt">¥10.0</span></div>
  </div>
</div>`;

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
  body { background: #0b1210; color: #f4f7f5; }
  .slide { width: 1920px; height: 1080px; padding: 84px 104px; background: radial-gradient(circle at 86% 16%, rgba(45,212,191,0.18), transparent 42%), #0b1210; display: grid; grid-template-rows: auto 1fr auto; gap: 52px; }
  .top { display: flex; justify-content: space-between; align-items: center; font-size: 26px; color: #83a094; letter-spacing: 0.04em; }
  .pill { border: 1px solid #28443b; padding: 8px 20px; border-radius: 999px; color: #5eead4; }
  .main { display: grid; grid-template-columns: 1.15fr 1fr; gap: 72px; align-items: center; }
  .kicker { font-size: 28px; color: #e07a5f; font-weight: 700; margin-bottom: 18px; }
  h1 { margin: 0; font-size: 86px; line-height: 1.1; font-weight: 750; letter-spacing: -0.025em; color: #f8fbf9; }
  .lead { margin: 32px 0 0; font-size: 34px; line-height: 1.55; color: #a7bdb3; }
  .stats { display: grid; gap: 28px; }
  .stat { background: #121d19; border: 1px solid #243831; border-left: 8px solid #2dd4bf; padding: 34px 40px; border-radius: 12px; display: flex; justify-content: space-between; align-items: baseline; }
  .stat.warm { border-left-color: #e07a5f; }
  .stat b { font-size: 74px; font-weight: 750; font-variant-numeric: tabular-nums; color: #ffffff; }
  .stat span { font-size: 30px; color: #9db4a9; text-align: right; max-width: 340px; }
  .bottom { display: flex; justify-content: space-between; border-top: 1px solid #1e2f29; padding-top: 28px; font-size: 26px; color: #738d82; }
</style>
<div class="slide" data-slide-stage="16x9">
  <div class="top">
    <span>AI WORKBENCH · Q4 复盘</span>
    <span class="pill">03 / 核心结论</span>
  </div>
  <div class="main">
    <div>
      <div class="kicker">单页核心结论</div>
      <h1>统一接管 14 条通道后，人均月成本降 38%</h1>
      <p class="lead">淘汰低效直连与重复订阅，沉淀 14 个团队 Skill 形成可复用标准件。</p>
    </div>
    <div class="stats">
      <div class="stat"><b>-38%</b><span>月均 API 实付成本<br>¥2,310 → ¥1,428</span></div>
      <div class="stat warm"><b>4.6h</b><span>单次 PR 审查与交接<br>每周人均省时</span></div>
      <div class="stat"><b>100%</b><span>19 个工作区全量接入<br>日账单自动核对</span></div>
    </div>
  </div>
  <div class="bottom">
    <span>数据源：ai-workbench 2026-10 至 2026-12 生产库统计（N=19 成员）</span>
    <span>1920 × 1080 锁定舞台 · 零外部依赖</span>
  </div>
</div>`;
