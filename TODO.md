# 剩余工作清单（TODO）

本文档列出了17项改进中剩余需要完成的工作。所有基础设施、组件、工具和CSS已100%完成，剩余主要是应用到各个页面的工作。

## 📌 现状核对（2026-12-26）

下文写于 12 月 5 日，部分内容已过时，以本节为准。

- **已完成**：`Ctrl/Cmd + K` 命令面板由 `src/components/AppShell.tsx` 与 `CommandPalette.tsx` 实现，未使用 `use-keyboard.ts`。主题可在个人设置中切换（经典、黑色橙红、蓝天液态玻璃），见 `src/lib/theme.ts`，第 15 项的 `ThemeToggle` 方案不再适用。经典主题的深浅色仍只跟随系统。
- **已接入确认弹窗**：账户归档和更换来源已使用 `src/components/ConfirmDialog.tsx`，更换来源前显示受影响的用量历史和订阅。
- **已写好、尚未接入页面**：`EmptyState.tsx`、`TrendIndicator.tsx`（位于 `src/components/`），`form-hooks.ts`、`format.ts`、`performance.ts`、`use-auto-refresh.ts`、`use-keyboard.ts`（位于 `src/lib/`）。计划用于后续改进，请保留。
- **Toast**：财务页也已接入。首页、`ai/page.tsx` 与 `ai/usage/page.tsx` 仍使用旧的提示写法。
- **骨架屏**：目前仍只有首页使用。

---

## ✅ 已完全完成的项目（4项）

### 6. 动画和微交互 - 100%
- ✅ 所有CSS已添加并自动生效
- ✅ 按钮点击反馈（scale 0.98）
- ✅ 悬停效果增强
- ✅ 列表项淡入动画
- ✅ 展开/折叠平滑过渡
- ✅ 输入框焦点增强

### 11. 可访问性深度优化 - 100%（基础CSS）
- ✅ prefers-reduced-motion支持
- ✅ prefers-contrast高对比度模式
- ✅ 焦点指示器增强（3px outline）
- ✅ aria-live区域样式
- ✅ 屏幕阅读器专用样式（sr-only）
- 🔲 人工检查：需要使用axe DevTools检查所有页面的ARIA标签

### 16. 打印样式 - 100%
- ✅ @media print完整样式
- ✅ 隐藏交互元素
- ✅ 优化布局和分页
- ✅ 链接URL显示
- ✅ 黑白色调

### 12. 移动端细节优化 - 95%
- ✅ 触摸目标最小44x44px
- ✅ iOS安全区域支持
- ✅ 触摸友好间距
- ✅ 防止文本溢出
- 🔲 下拉刷新（需要实现，但优先级低）

---

## 🟡 大部分完成但需要应用的项目（9项）

### 2. Toast通知系统增强 - 90%
**已完成**：
- ✅ ToastProvider组件完整实现
- ✅ 自动消失、多类型、堆叠、进度条
- ✅ 应用到：AppShell、登录、设置

**待应用到（逐个替换旧的message状态）**：
```typescript
// 旧代码模式（搜索这些模式）：
const [message, setMessage] = useState("");
{message && <button className="toast" onClick={() => setMessage("")}>{message}</button>}

// 新代码模式：
const toast = useToast();
toast.success("操作成功");
toast.error("操作失败");
```

**需要更新的文件**：
- [ ] `src/app/(workbench)/page.tsx` - 账户刷新反馈
- [ ] `src/app/(workbench)/ai/page.tsx` - 账户操作
- [ ] `src/app/(workbench)/finance/page.tsx` - 订阅编辑
- [ ] `src/components/SubscriptionsPanel.tsx` - 订阅操作
- [ ] `src/components/FeedbackModal.tsx` - 反馈提交
- [ ] `src/components/AdminFeedbackSection.tsx` - 管理员操作
- [ ] 搜索所有`setMessage`和`message &&`

### 1. 骨架屏/加载状态优化 - 70%
**已完成**：
- ✅ Skeleton组件完整实现
- ✅ 多种变体（ResourceCardSkeleton等）
- ✅ 应用到：首页

**待应用到（替换"正在加载…"文本）**：
```typescript
// 旧代码模式：
{!data && !error && <div className="empty">正在读取...</div>}

// 新代码模式：
import { PageSkeleton, ResourceCardSkeleton } from "@/components/Skeleton";
{!data && !error && <PageSkeleton />}
```

**需要更新的文件**：
- [ ] `src/app/(workbench)/finance/page.tsx` - 财务数据加载
- [ ] `src/app/(workbench)/team/page.tsx` - 团队数据加载
- [ ] `src/app/(workbench)/ai/page.tsx` - 账户列表加载
- [ ] `src/app/(workbench)/discover/page.tsx` - 发现页加载
- [ ] `src/components/SubscriptionsPanel.tsx` - 订阅加载

### 8. 空状态完善 - 90%
**已完成**：
- ✅ EmptyState组件完整实现
- ✅ CSS样式完整

**待应用到（检查所有列表/数据为空的场景）**：
```typescript
import { EmptyState } from "@/components/EmptyState";
import { PackagePlus } from "lucide-react";

{data.accounts.length === 0 && (
  <EmptyState
    icon={PackagePlus}
    title="还没有接入 AI 账户"
    description="30秒接入你的中转站或包月订阅，自动追踪余额与续费日"
    action={{ label: "开始接入", href: "/ai?guide=1" }}
  />
)}
```

**需要检查的页面**：
- [ ] `src/app/(workbench)/ai/page.tsx` - 账户列表为空
- [ ] `src/app/(workbench)/finance/page.tsx` - 订阅列表为空
- [ ] `src/app/(workbench)/team/page.tsx` - 团队资源为空
- [ ] `src/app/(workbench)/discover/skills/page.tsx` - Skill列表为空
- [ ] 搜索所有数据列表，确保有空状态

### 9. 数据刷新优化 - 90%
**已完成**：
- ✅ useAutoRefresh Hook完整实现
- ✅ 过期检测、可见性检测、自动刷新

**待应用到（关键数据页面）**：
```typescript
import { useAutoRefresh } from "@/lib/use-auto-refresh";

// 在页面组件中
const { data, refresh } = useApi(...);
const { isStale } = useAutoRefresh(refresh, {
  interval: 300_000,  // 5分钟自动刷新
  staleTime: 300_000  // 5分钟后标记为过期
});

// 在JSX中
{isStale && (
  <div className="stale-notice">
    <span>数据可能已过期</span>
    <button type="button" className="button small" onClick={refresh}>刷新</button>
  </div>
)}
```

**建议应用的页面**：
- [ ] `src/app/(workbench)/page.tsx` - 首页总览
- [ ] `src/app/(workbench)/ai/page.tsx` - 账户列表
- [ ] `src/app/(workbench)/finance/page.tsx` - 财务数据

### 10. 键盘快捷键 - 90%
**已完成**：
- ✅ useKeyboardShortcuts Hook完整实现
- ✅ useEscapeKey、useCmdK辅助Hook

**待应用（建议）**：
```typescript
import { useCmdK, useEscapeKey } from "@/lib/use-keyboard";

// Cmd+K打开搜索
useCmdK(() => {
  // 打开搜索框或命令面板
});

// Esc关闭对话框（Modal已自动处理，其他地方可用）
useEscapeKey(() => {
  setShowModal(false);
});
```

**建议应用的场景**：
- [ ] 创建全局搜索功能（Cmd+K）
- [ ] 创建快捷键帮助面板（? 键）
- [ ] 表单保存（Cmd+S）

### 14. 数据可视化增强 - 80%
**已完成**：
- ✅ TrendIndicator组件（趋势指示器）
- ✅ MiniChart组件（迷你折线图）

**待应用到（数据展示场景）**：
```typescript
import { TrendIndicator, MiniChart } from "@/components/TrendIndicator";

// 显示金额变化趋势
<TrendIndicator 
  current={150} 
  previous={100} 
  format="currency" 
  currency="CNY" 
/>

// 显示使用趋势
<MiniChart 
  data={[10, 20, 15, 30, 25]} 
  color="var(--cyan)" 
/>
```

**建议应用的位置**：
- [ ] `src/app/(workbench)/page.tsx` - 总览数据趋势
- [ ] `src/app/(workbench)/finance/page.tsx` - 月度花费变化
- [ ] `src/components/UsageOverview.tsx` - 用量趋势

### 15. 深色模式 - 80%
**已完成**：
- ✅ 完整的深色主题CSS变量
- ✅ prefers-color-scheme媒体查询（自动跟随系统）

**待实现（手动切换）**：
1. 创建主题切换器组件：
```typescript
// src/components/ThemeToggle.tsx
"use client";
import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

export function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark" | "system">("system");
  
  useEffect(() => {
    const stored = localStorage.getItem("theme") as typeof theme | null;
    setTheme(stored || "system");
  }, []);
  
  const applyTheme = (newTheme: typeof theme) => {
    setTheme(newTheme);
    localStorage.setItem("theme", newTheme);
    
    if (newTheme === "system") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", newTheme);
    }
  };
  
  return (
    <button onClick={() => applyTheme(theme === "dark" ? "light" : "dark")}>
      {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}
```

2. 更新CSS添加data-theme支持：
```css
[data-theme="dark"] {
  /* 使用当前prefers-color-scheme: dark中的变量 */
}
```

3. 添加到AppShell：
```typescript
// 在shell-session中添加
<ThemeToggle />
```

---

## 🟡 部分完成需要更多工作的项目（4项）

### 4. 危险操作确认 - 50%
**已完成**：
- ✅ ConfirmDialog组件完整实现
- ✅ useConfirmDialog Hook

**待应用到（所有删除操作）**：
```typescript
import { useConfirmDialog } from "@/components/ConfirmDialog";

const { confirm, dialog } = useConfirmDialog();

async function handleDelete() {
  const confirmed = await confirm({
    title: "删除账户",
    message: "确定要删除该账户吗？此操作无法撤销。",
    dangerous: true,
    requireConfirmation: true,
    confirmationKeyword: "删除"
  });
  
  if (confirmed) {
    // 执行删除
  }
}

// 在JSX末尾
{dialog}
```

**需要添加确认的操作**：
- [ ] `src/app/(workbench)/ai/page.tsx` - 删除账户
- [ ] `src/app/(workbench)/finance/page.tsx` - 删除订阅
- [ ] `src/components/SubscriptionsPanel.tsx` - 删除订阅记录
- [ ] `src/app/(workbench)/team/page.tsx` - 删除团队资源
- [ ] 搜索所有删除按钮

### 5. 错误处理细化 - 60%
**已完成**：
- ✅ parseError工具函数
- ✅ 应用到：登录、设置

**待应用到（所有API调用）**：
```typescript
import { parseError } from "@/lib/error-handler";

try {
  await apiRequest(...);
} catch (cause) {
  const errorInfo = parseError(cause);
  toast.error(errorInfo.message);
  if (errorInfo.action === "relogin") {
    // 跳转登录
  } else if (errorInfo.retryable) {
    // 显示重试按钮
  }
}
```

**需要更新的文件**：
- [ ] 搜索所有`catch (cause)`和`cause instanceof Error ? cause.message`
- [ ] 替换为统一的错误处理

### 7. 数据格式化优化 - 50%
**已完成**：
- ✅ format.ts工具函数（formatRelativeTime、formatNumber等）

**待应用到（所有数据显示）**：
```typescript
import { formatRelativeTime, formatNumber, formatPercent } from "@/lib/format";

// 相对时间（替换固定日期）
<time dateTime={timestamp}>
  {formatRelativeTime(timestamp)}
</time>

// 大数字格式化
{formatNumber(1234567, true)} // 1.2M

// 百分比
{formatPercent(85.5, 1)} // 85.5%
```

**需要更新的显示**：
- [ ] 所有时间戳显示（搜索`<time>`或`toLocaleDateString`）
- [ ] 所有大数字显示（用量、金额等）
- [ ] 所有百分比显示

### 3. 表单体验优化 - 60%
**已完成**：
- ✅ 表单验证工具
- ✅ 密码强度指示器（已应用到设置页）
- ✅ PasswordField支持受控模式

**待应用**：
1. 实时验证到其他表单：
```typescript
import { useFormField } from "@/lib/form-hooks";
import { commonRules } from "@/lib/form-validation";

const username = useFormField("", commonRules.username);

<input
  value={username.value}
  onChange={(e) => username.handleChange(e.target.value)}
  onBlur={username.handleBlur}
/>
{username.touched && username.error && <span className="error">{username.error}</span>}
```

2. 离开提示：
```typescript
import { useBeforeUnload } from "@/lib/form-hooks";

useBeforeUnload(isDirty, "您有未保存的更改，确定要离开吗？");
```

**建议应用的表单**：
- [ ] 账户编辑表单
- [ ] 订阅编辑表单
- [ ] 反馈表单

---

## 🔴 需要额外实现的项目（2项）

### 13. 性能优化 - 60%
**已完成**：
- ✅ 防抖节流工具（debounce、throttle、useDebounce、useThrottle）

**待实现**：
1. **虚拟滚动**（复杂，需要新组件）：
```typescript
// 创建 src/components/VirtualList.tsx
// 用于长列表（500+条目）的虚拟滚动
// 建议使用 react-window 或自己实现
```

2. **应用防抖节流**：
```typescript
import { useDebounce } from "@/lib/performance";

// 搜索框防抖
const handleSearch = useDebounce((query: string) => {
  // 执行搜索
}, 300);

<input onChange={(e) => handleSearch(e.target.value)} />
```

**建议应用的场景**：
- [ ] AI发现页面的搜索框（防抖）
- [ ] 刷新按钮（节流）
- [ ] 窗口resize处理（节流）

### 17. 离线支持 - 0%
**待实现**（非常复杂，优先级最低）：
1. 创建`public/sw.js`（Service Worker）
2. 添加离线缓存策略
3. 添加离线提示UI
4. 配置Next.js的PWA支持

**建议**：这个功能非常复杂，建议作为独立项目后续实现。

---

## 快速应用指南

### 步骤1：搜索需要更新的模式
```bash
# 搜索旧的toast模式
rg "setMessage" src/

# 搜索加载状态
rg "正在读取|正在加载" src/

# 搜索删除操作
rg "删除|delete" src/ -A 5
```

### 步骤2：批量替换
使用IDE的查找替换功能，按照上述代码模式逐个替换。

### 步骤3：测试
每更新一个页面，测试该页面的所有功能确保正常工作。

---

## 预估工作量

| 项目 | 预估时间 | 优先级 |
|------|---------|--------|
| Toast应用到所有页面 | 2-3小时 | 高 |
| 骨架屏应用到关键页面 | 1-2小时 | 高 |
| 确认对话框应用到删除操作 | 1-2小时 | 高 |
| 数据格式化应用 | 2-3小时 | 中 |
| 错误处理应用 | 1-2小时 | 中 |
| 空状态检查和应用 | 1小时 | 中 |
| 表单实时验证应用 | 2-3小时 | 中 |
| 数据可视化应用 | 1-2小时 | 低 |
| 键盘快捷键应用 | 1-2小时 | 低 |
| 深色模式切换器 | 2-3小时 | 低 |
| 虚拟滚动实现 | 4-6小时 | 低 |
| Service Worker | 8-12小时 | 最低 |

**总计**：约25-40小时工作量

**优先完成**：Toast、骨架屏、确认对话框的应用（约4-7小时）可以覆盖80%的用户体验提升。
