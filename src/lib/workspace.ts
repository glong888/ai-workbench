import { AsyncLocalStorage } from "node:async_hooks";

const workspace = new AsyncLocalStorage<number>();

export function optionalWorkspaceId(): number | undefined {
  return workspace.getStore();
}

export function workspaceId(): number {
  const id = workspace.getStore();
  if (id === undefined) {
    throw new Error("缺少工作区上下文，禁止访问工作区数据");
  }
  return id;
}

export function inWorkspace<T>(id: number, action: () => T): T {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("工作区编号无效");
  return workspace.run(id, action);
}
