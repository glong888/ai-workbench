/**
 * 网页壁纸离线化（#42 安全核心）。
 *
 * Wallpaper Engine 的网页壁纸是任意第三方 HTML/JS，绝不能直接放进
 * 允许联网的 iframe。这里在应用前把入口 HTML 及其引用的本地资源
 * （含 CSS 嵌套引用，按引用文件所在目录解析）全部内联为 data: URL /
 * 内联 style / 内联 script（沙箱不透明源无法加载父源 blob 子资源），
 * 剥离一切外部引用，再注入严格 CSP；最终文档只允许在
 * sandbox="allow-scripts"（不给 allow-same-origin）的 iframe 中运行：
 * 不透明源、无 cookie/localStorage 访问、connect-src 'none' 保证脚本
 * 即使动态拼 URL 也发不出任何网络请求。
 *
 * 无法可靠处理的情况（引用缺失、路径逃出壁纸目录、超限）返回失败，
 * 调用方回退到预览图并明确提示，不假装已应用。
 */

/** 注入网页壁纸文档的 CSP。逐指令理由见 PR 正文「壁纸安全方案」。 */
export const WEB_WALLPAPER_CSP = [
  "default-src 'none'",
  // 本地脚本/样式已内联；内联脚本与 eval 是壁纸常见写法，沙箱隔离下放行。
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "media-src data:",
  "font-src data:",
  // 联网全关：fetch/XHR/WebSocket/EventSource/sendBeacon 一律被拦。
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** 单张网页壁纸允许引用的本地资源总量上限，避免把整个工坊目录读进内存。 */
export const WEB_WALLPAPER_MAX_BYTES = 32 * 1024 * 1024;
export const WEB_WALLPAPER_MAX_RESOURCES = 400;

export type WallpaperResourceResolver = (path: string) => Promise<Blob | null>;

export type WebWallpaperBuild =
  | {
      ok: true;
      /** 可直接作为 iframe src 的 blob URL（调用方负责 revoke）。 */
      url: string;
      /** 本次构建创建的 blob URL（仅入口文档），卸载时 revoke。 */
      blobUrls: string[];
      /** 被剥离的外部引用数量（http/https/协议相对等）。 */
      externalStripped: number;
      /** 实际重写的本地资源数量。 */
      localResources: number;
    }
  | {
      ok: false;
      reason: string;
      /** 缺失或不可解析的本地引用（相对壁纸目录的路径）。 */
      missing: string[];
    };

interface BuildState {
  resolve: WallpaperResourceResolver;
  createObjectURL: (blob: Blob) => string;
  blobUrls: string[];
  /** 已内联资源的 path -> data URL，避免重复读取。 */
  cache: Map<string, string>;
  missing: string[];
  externalStripped: number;
  totalBytes: number;
  resourceCount: number;
  overflow: boolean;
}

const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** 引用分类：空/锚点/data/blob 直接保留或忽略；其余带 scheme 或 // 的一律外部。 */
export function classifyReference(ref: string): "empty" | "fragment" | "data" | "blob" | "external" | "local" {
  const value = ref.trim();
  if (!value) return "empty";
  if (value.startsWith("#")) return "fragment";
  if (/^data:/i.test(value)) return "data";
  if (/^blob:/i.test(value)) return "blob";
  if (value.startsWith("//") || EXTERNAL_SCHEME.test(value)) return "external";
  return "local";
}

/**
 * 把引用按引用文件所在目录解析为壁纸目录内的 posix 路径。
 * 逃出目录（../ 越界）、空路径返回 null。查询串与锚点在查文件前剥掉。
 */
export function resolveWallpaperPath(baseDir: string, ref: string): string | null {
  let value = ref.trim().replace(/\\/g, "/");
  const cut = value.search(/[?#]/);
  if (cut >= 0) value = value.slice(0, cut);
  if (!value) return null;
  try {
    value = decodeURIComponent(value);
  } catch {
    // 非法百分号编码按原样处理，查不到文件会走缺失回退。
  }
  const segments = value.startsWith("/") ? [] : baseDir.split("/").filter(Boolean);
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.length ? segments.join("/") : null;
}

export function dirOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(0, index) : "";
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
}

async function localDataUrl(state: BuildState, baseDir: string, ref: string): Promise<string | null> {
  const path = resolveWallpaperPath(baseDir, ref);
  if (!path) {
    state.missing.push(ref);
    return null;
  }
  const cached = state.cache.get(path);
  if (cached) return cached;
  const blob = await state.resolve(path);
  if (!blob) {
    state.missing.push(path);
    return null;
  }
  state.resourceCount += 1;
  state.totalBytes += blob.size;
  if (state.resourceCount > WEB_WALLPAPER_MAX_RESOURCES || state.totalBytes > WEB_WALLPAPER_MAX_BYTES) {
    state.overflow = true;
    return null;
  }
  const url = await blobToDataUrl(blob);
  state.cache.set(path, url);
  return url;
}

/** 处理单个引用：本地→data URL，data/锚点原样，外部/blob→null（调用方剥离并计数）。 */
async function rewriteReference(state: BuildState, baseDir: string, ref: string): Promise<string | null> {
  switch (classifyReference(ref)) {
    case "empty":
    case "fragment":
    case "data":
      return ref;
    case "blob":
    case "external":
      state.externalStripped += 1;
      return null;
    case "local":
      return localDataUrl(state, baseDir, ref);
  }
}

const CSS_IMPORT = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')([^;]*);/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;

/**
 * 重写 CSS：@import 本地样式表递归内联（按其所在目录继续解析嵌套引用），
 * url() 本地资源转 data URL，外部引用替换为 data:, 空资源。
 */
export async function rewriteCss(
  state: BuildState,
  css: string,
  baseDir: string,
  seen: Set<string> = new Set(),
): Promise<string> {
  let out = "";
  let last = 0;
  for (const match of css.matchAll(CSS_IMPORT)) {
    out += css.slice(last, match.index);
    last = match.index + match[0].length;
    const ref = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "").trim();
    const condition = (match[6] ?? "").trim();
    if (classifyReference(ref) === "external") {
      state.externalStripped += 1;
      continue;
    }
    if (classifyReference(ref) !== "local") continue;
    const path = resolveWallpaperPath(baseDir, ref);
    if (!path) {
      state.missing.push(ref);
      continue;
    }
    if (seen.has(path)) continue; // 循环 @import 直接跳过，与浏览器行为一致。
    const blob = await state.resolve(path);
    if (!blob) {
      state.missing.push(path);
      continue;
    }
    state.resourceCount += 1;
    state.totalBytes += blob.size;
    if (state.totalBytes > WEB_WALLPAPER_MAX_BYTES) state.overflow = true;
    const nested = await rewriteCss(state, await blob.text(), dirOf(path), new Set([...seen, path]));
    out += condition ? `@media ${condition} {\n${nested}\n}` : nested;
  }
  out += css.slice(last);

  const parts: string[] = [];
  last = 0;
  for (const match of out.matchAll(CSS_URL)) {
    parts.push(out.slice(last, match.index));
    last = match.index + match[0].length;
    const ref = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    const rewritten = await rewriteReference(state, baseDir, ref);
    parts.push(rewritten ? `url("${rewritten}")` : `url("data:,")`);
  }
  parts.push(out.slice(last));
  return parts.join("");
}

/** srcset 候选逐个重写；外部候选丢弃，本地缺失记入 missing。 */
async function rewriteSrcset(state: BuildState, baseDir: string, srcset: string): Promise<string | null> {
  const candidates: string[] = [];
  // data: URL 内含逗号，先整体保护再按逗号切分。
  const protectedSrcset = srcset.replace(/data:[^,\s]+,[^\s]+/gi, (m) => m.replace(/,/g, "\u0000"));
  for (const part of protectedSrcset.split(",")) {
    const trimmed = part.trim().replace(/\u0000/g, ",");
    if (!trimmed) continue;
    const [ref, ...descriptor] = trimmed.split(/\s+/);
    const rewritten = await rewriteReference(state, baseDir, ref);
    if (rewritten) candidates.push([rewritten, ...descriptor].join(" "));
  }
  return candidates.length ? candidates.join(", ") : null;
}

const SRC_ATTRS: Record<string, string[]> = {
  img: ["src"],
  source: ["src"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  input: ["src"],
  image: ["href"],
  use: ["href"],
  feimage: ["href"],
};

/**
 * 构建离线网页壁纸文档。entryPath 为入口 HTML 在壁纸目录内的相对路径
 * （如 "index.html"），resolve 按相对路径读取目录内文件。
 */
export async function buildWebWallpaper(
  entryPath: string,
  resolve: WallpaperResourceResolver,
  createObjectURL: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
): Promise<WebWallpaperBuild> {
  const state: BuildState = {
    resolve,
    createObjectURL,
    blobUrls: [],
    cache: new Map(),
    missing: [],
    externalStripped: 0,
    totalBytes: 0,
    resourceCount: 0,
    overflow: false,
  };
  const fail = (reason: string): WebWallpaperBuild => ({ ok: false, reason, missing: [...new Set(state.missing)] });

  const entryBlob = await resolve(entryPath);
  if (!entryBlob) return { ok: false, reason: `入口文件 ${entryPath} 不存在`, missing: [entryPath] };
  if (entryBlob.size > 5 * 1024 * 1024) return fail("入口 HTML 超过 5MB，不支持作为网页壁纸");
  const baseDir = dirOf(entryPath);
  const doc = new DOMParser().parseFromString(await entryBlob.text(), "text/html");

  // 插件类内容无法在沙箱中可靠渲染，直接回退预览图。
  if (doc.querySelector("object, embed, applet")) {
    return fail("网页壁纸包含 object/embed 插件内容，不支持离线运行，已回退预览图");
  }
  // 先移除一切能导航、嵌套或预连接的元素。
  doc.querySelectorAll("base, iframe, frame, frameset").forEach((el) => el.remove());
  doc.querySelectorAll('script[type="speculationrules"]').forEach((el) => el.remove());
  doc.querySelectorAll("meta").forEach((el) => {
    const equiv = el.getAttribute("http-equiv")?.toLowerCase();
    if (equiv === "refresh" || equiv === "content-security-policy") el.remove();
  });

  // link：样式表递归重写为 blob；图标转 blob；其余（preload/preconnect 等）移除。
  for (const link of [...doc.querySelectorAll("link")]) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase();
    const href = link.getAttribute("href") ?? "";
    if (rel.split(/\s+/).includes("stylesheet")) {
      if (classifyReference(href) === "external") {
        state.externalStripped += 1;
        link.remove();
        continue;
      }
      const path = resolveWallpaperPath(baseDir, href);
      const blob = path ? await resolve(path) : null;
      if (!path || !blob) {
        state.missing.push(path ?? href);
        link.remove();
        continue;
      }
      state.resourceCount += 1;
      state.totalBytes += blob.size;
      const css = await rewriteCss(state, await blob.text(), dirOf(path), new Set([path]));
      const style = doc.createElement("style");
      style.textContent = css;
      link.replaceWith(style);
    } else if (rel.includes("icon")) {
      const rewritten = await rewriteReference(state, baseDir, href);
      if (rewritten) link.setAttribute("href", rewritten);
      else link.remove();
    } else {
      link.remove();
    }
  }

  // 本地脚本内联（沙箱不透明源加载不了父源 blob 子资源）；外部脚本剥离。
  for (const script of [...doc.querySelectorAll("script[src]")]) {
    const src = script.getAttribute("src") ?? "";
    if (classifyReference(src) !== "local") {
      if (classifyReference(src) === "external" || classifyReference(src) === "blob") {
        state.externalStripped += 1;
      }
      script.removeAttribute("src");
      continue;
    }
    const path = resolveWallpaperPath(baseDir, src);
    const blob = path ? await resolve(path) : null;
    if (!path || !blob) {
      state.missing.push(path ?? src);
      script.remove();
      continue;
    }
    state.resourceCount += 1;
    state.totalBytes += blob.size;
    script.removeAttribute("src");
    script.textContent = (await blob.text()).replace(/<\/script/gi, "<\\/script");
  }

  // src/poster/href 类属性与 srcset。
  for (const el of [...doc.querySelectorAll("*")]) {
    const tag = el.tagName.toLowerCase();
    for (const attr of SRC_ATTRS[tag] ?? []) {
      const value = el.getAttribute(attr);
      if (value === null) continue;
      const rewritten = await rewriteReference(state, baseDir, value);
      if (rewritten) el.setAttribute(attr, rewritten);
      else el.removeAttribute(attr);
    }
    const srcset = el.getAttribute("srcset");
    if (srcset !== null) {
      const rewritten = await rewriteSrcset(state, baseDir, srcset);
      if (rewritten) el.setAttribute("srcset", rewritten);
      else el.removeAttribute("srcset");
    }
    const background = el.getAttribute("background");
    if (background !== null) {
      const rewritten = await rewriteReference(state, baseDir, background);
      if (rewritten) el.setAttribute("background", rewritten);
      else el.removeAttribute("background");
    }
    // 链接与表单：壁纸不需要导航或提交，剥掉目标（CSP form-action 兜底）。
    if (tag === "a" || tag === "area") {
      const href = el.getAttribute("href");
      if (href !== null && classifyReference(href) !== "fragment") el.removeAttribute("href");
    }
    if (tag === "form") el.removeAttribute("action");
    if (el.hasAttribute("formaction")) el.removeAttribute("formaction");
    if (el.hasAttribute("ping")) el.removeAttribute("ping");
  }

  // 内联样式与 style 元素中的 url()。
  for (const styleEl of [...doc.querySelectorAll("style")]) {
    styleEl.textContent = await rewriteCss(state, styleEl.textContent ?? "", baseDir);
  }
  for (const el of [...doc.querySelectorAll("[style]")]) {
    el.setAttribute("style", await rewriteCss(state, el.getAttribute("style") ?? "", baseDir));
  }

  if (state.overflow) return fail("网页壁纸引用的本地资源超过上限（32MB / 400 个文件）");
  if (state.missing.length) {
    return fail(`网页壁纸引用了 ${new Set(state.missing).size} 个不存在或不可解析的本地资源，已回退预览图`);
  }

  // CSP 必须先于任何资源加载生效：插到 head 最前面。
  const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
  const csp = doc.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", WEB_WALLPAPER_CSP);
  head.prepend(csp);
  const baseStyle = doc.createElement("style");
  baseStyle.textContent =
    "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}";
  csp.after(baseStyle);
  const dnsOff = doc.createElement("meta");
  dnsOff.setAttribute("http-equiv", "x-dns-prefetch-control");
  dnsOff.setAttribute("content", "off");
  baseStyle.after(dnsOff);
  // Prelude：CSP 管不到的口子在这里堵——WebRTC（STUN/UDP 不受 CSP 约束）、
  // 自造 HTML/SVG blob 文档；同时给 WE API 与存储访问垫片，避免壁纸因
  // 不透明源抛错而白屏（垫片纯内存，不落盘、不联网）。
  const prelude = doc.createElement("script");
  prelude.textContent = [
    "(()=>{",
    "const deny=()=>{throw new Error('offline wallpaper')};",
    "try{Object.defineProperty(window,'RTCPeerConnection',{value:deny});}catch(e){}",
    "try{Object.defineProperty(window,'webkitRTCPeerConnection',{value:deny});}catch(e){}",
    "try{const orig=URL.createObjectURL.bind(URL);URL.createObjectURL=(b)=>{",
    "if(b&&/text\\/html|application\\/xhtml|image\\/svg/.test(b.type||''))throw new Error('offline wallpaper');",
    "return orig(b);};}catch(e){}",
    "const mem=()=>{const m=new Map();return{getItem:k=>m.has(k)?m.get(k):null,",
    "setItem:(k,v)=>m.set(String(k),String(v)),removeItem:k=>m.delete(k),",
    "clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}}};",
    "for(const name of['localStorage','sessionStorage']){",
    "try{void window[name].length;}catch(e){",
    "try{Object.defineProperty(window,name,{value:mem()});}catch(_){}}}",
    "try{window.open=()=>null;}catch(e){}",
    "window.wallpaperRegisterAudioListener=window.wallpaperRegisterAudioListener||(()=>{});",
    "window.wallpaperPropertyListener=window.wallpaperPropertyListener||{};",
    "})();",
  ].join("");
  dnsOff.after(prelude);

  const innerHtml = `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  // 双层沙箱：外层文档 CSP frame-src 'none' 锁死内层自导航逃逸
  // （location.assign 外部地址、自造 blob 文档等）；内层 srcdoc 不受
  // frame-src 限制且继承外层 CSP，再与自身 CSP 取交集。
  const outer = new DOMParser().parseFromString(
    "<!DOCTYPE html><html><head></head><body></body></html>",
    "text/html",
  );
  const outerCsp = outer.createElement("meta");
  outerCsp.setAttribute("http-equiv", "Content-Security-Policy");
  outerCsp.setAttribute("content", WEB_WALLPAPER_CSP);
  outer.head.appendChild(outerCsp);
  const outerStyle = outer.createElement("style");
  outerStyle.textContent =
    "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}" +
    "iframe{display:block;width:100%;height:100%;border:0}";
  outer.head.appendChild(outerStyle);
  const frame = outer.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", "网页壁纸");
  frame.srcdoc = innerHtml;
  outer.body.appendChild(frame);
  // 外层中继 + 跳转看门狗：内层 postMessage 转发给顶层；内层脚本若尝试
  // 自行跳转（location.assign 等），frame-src 'none' 会拦截请求但内层会
  // 变空白页，看门狗恢复 srcdoc；反复跳转则通知顶层回退预览图。
  const relay = outer.createElement("script");
  relay.textContent = [
    "const fr=document.querySelector('iframe');",
    "addEventListener('message',e=>{if(e.source===fr.contentWindow)parent.postMessage(e.data,'*')});",
    "let loads=0,reloads=0,restoring=false;",
    "fr.addEventListener('load',()=>{",
    "if(restoring){restoring=false;return}",
    "loads++;if(loads<2)return;",
    "if(reloads>=3){parent.postMessage({type:'aiw-wallpaper-nav-blocked'},'*');return}",
    "reloads++;restoring=true;",
    "const doc=fr.srcdoc;",
    "setTimeout(()=>{fr.removeAttribute('srcdoc');",
    "setTimeout(()=>{fr.srcdoc=doc;loads=1},60)},700);",
    "});",
  ].join("");
  outer.body.appendChild(relay);
  const html = `<!DOCTYPE html>\n${outer.documentElement.outerHTML}`;
  const url = createObjectURL(new Blob([html], { type: "text/html" }));
  state.blobUrls.push(url);
  return {
    ok: true,
    url,
    blobUrls: state.blobUrls,
    externalStripped: state.externalStripped,
    localResources: state.resourceCount,
  };
}
