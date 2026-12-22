import { describe, expect, it } from "vitest";
import { filterCommands, type PaletteCommand } from "./command-palette";

const commands: PaletteCommand[] = [
  { id: "home", label: "总览", keywords: "home 首页 dashboard" },
  { id: "finance", label: "订阅与账单", keywords: "finance 账单 订阅 预算" },
  { id: "hide-amounts", label: "隐藏金额", keywords: "金额 眼睛 privacy" },
  { id: "theme-black", label: "切换到黑色橙红主题", keywords: "theme 主题 black orange" },
];

describe("filterCommands", () => {
  it("returns every command for an empty or blank query", () => {
    expect(filterCommands(commands, "")).toEqual(commands);
    expect(filterCommands(commands, "   ")).toEqual(commands);
  });

  it("matches Chinese substrings in the label", () => {
    expect(filterCommands(commands, "账单").map((c) => c.id)).toEqual(["finance"]);
    expect(filterCommands(commands, "主题").map((c) => c.id)).toEqual(["theme-black"]);
  });

  it("matches keywords, case-insensitively", () => {
    expect(filterCommands(commands, "首页").map((c) => c.id)).toEqual(["home"]);
    expect(filterCommands(commands, "PRIVACY").map((c) => c.id)).toEqual(["hide-amounts"]);
    expect(filterCommands(commands, "Black").map((c) => c.id)).toEqual(["theme-black"]);
  });

  it("requires every space-separated part to match", () => {
    expect(filterCommands(commands, "切换 主题").map((c) => c.id)).toEqual(["theme-black"]);
    expect(filterCommands(commands, "切换 账单")).toEqual([]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterCommands(commands, "不存在的命令")).toEqual([]);
  });
});
