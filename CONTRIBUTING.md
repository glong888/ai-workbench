# 团队协作指南（如何把你的分支合并回 `main`）

本仓库的 `main` 分支已开启**分支保护**：协作者不能直接 `git push origin main`，所有新功能与修复统一走 **「独立分支 → Pull Request → 站长审核合并」** 流程回到 `main`。

---

## 一、标准开发与合入流程（5 步）

### 1. 基于最新 `main` 切出自己的分支

开始写代码前，先同步最新主干，避免后面合并冲突：

```bash
git checkout main
git pull origin main
git checkout -b feat/你的功能名
```

分支命名建议：
- 新功能：`feat/功能简述`（如 `feat/model-ranking`）
- 修 Bug：`fix/问题简述`（如 `fix/dark-mode-card`）
- 文档/杂项：`docs/说明`、`chore/说明`

### 2. 本地开发并完成自检

> 本地请使用 **Node.js >= 22.19**（低版本在构建和测试时会出现 `undici` 兼容报错）。

提交前尽量跑一遍基础校验：

```bash
npm run type-check
npm run lint
npm test
npm run build
```

测试中的备份与恢复用例需要系统安装 `sqlite3` 命令。发起 PR 后，GitHub Actions 会自动运行以上四项检查。

### 3. 提交并推送你的分支到 GitHub

```bash
git status
git add .
git commit -m "feat: 简明说明你的改动"
git push -u origin feat/你的功能名
```

> 注意：**只推你自己的分支**，不要执行 `git push origin main`。

### 4. 在 GitHub 上发起 Pull Request（PR）

推完分支后，打开仓库主页 [glong888/ai-workbench](https://github.com/glong888/ai-workbench)：

1. 点击顶部黄色提示条里的 **Compare & pull request**（或进入 **Pull requests → New pull request**）。
2. 确认方向为：**`base: main` ← `compare: 你的分支名`**。
3. 简要写清楚 3 件事：
   - **改了什么 / 解决什么问题**（如有关联 Issue，写 `Refs #编号`）
   - **影响哪些页面**（是否影响登录页、手机端、深色模式）
   - **本地验证情况**（界面改动建议附一张截图）
4. 点击 **Create pull request** 提交审核。

### 5. 等待审核、修改补充与合并上线

- **需要微调时**：直接在你原来的分支继续 `git commit` + `git push`，PR 会自动更新，**不用重新开新 PR**。
- **审核通过后**：由站长点击 **Merge pull request** 合入 `main`，并统一部署到正式站（`https://ai.ximulong.cn`）。
- **合并完成后清理本地分支**：

```bash
git checkout main
git pull origin main
git branch -d feat/你的功能名
```

---

## 二、分支落后 `main` 或提示有冲突怎么办？

如果 PR 页面提示 `This branch has conflicts` 或你的分支已经落后 `main` 较多，在你的分支上拉取最新 `main` 合并解决即可：

```bash
git checkout feat/你的功能名
git fetch origin
git merge origin/main
# 如有冲突，按编辑器提示解决后：
git add .
git commit -m "chore: merge latest main"
git push
```

推送后 PR 会自动刷新为可合并状态。

---

## 三、本仓库协作约定（减少返工）

1. **同时兼顾浅色与深色模式**：优先使用 `src/app/globals.css` 里定义好的主题变量（`var(--bg)`、`var(--panel)`、`var(--panel-soft)`、`var(--text)`、`var(--muted)`、`var(--line)`、`var(--cyan)` 等），不要写死纯白背景或固定浅色主题。
2. **全站性交互改动保持克制**：全局样式、实验性特效或新交互尽量支持开关，默认不干扰日常表单输入、文字复制、登录页与手机端浏览。
3. **上线公告由站长统一填写**：`src/lib/release-notes.ts` 的版本号与上线时间以正式站验收时间为准，PR 中无需预填占位时间。
4. **严禁提交敏感信息**：不要提交 `.env.local`、`data/` 数据库文件、任何 API Key、Cookie 或账号密码。
5. **保持 PR 粒度清晰**：一个 PR 专注一件事（一个功能或一个修复），方便快速 Review 和合并。
