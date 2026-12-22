// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { buildWebWallpaper, classifyReference, resolveWallpaperPath, WEB_WALLPAPER_CSP } from "./web";

function resolver(files: Record<string, string>) {
  return async (path: string) => (path in files ? new Blob([files[path]]) : null);
}

let counter = 0;
const fakeObjectUrl = () => `blob:mock-${++counter}`;

/** 外层文档把内层壁纸 HTML 放在 srcdoc 属性里，断言前先反转义。 */
function decodeSrcdoc(html: string): string {
  return html.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

async function build(files: Record<string, string>, entry = "index.html") {
  const blobs: Blob[] = [];
  const result = await buildWebWallpaper(entry, resolver(files), (blob) => {
    blobs.push(blob);
    return fakeObjectUrl();
  });
  return { result, blobs };
}

describe("classifyReference / resolveWallpaperPath", () => {
  it("classifies external, data, fragment and local references", () => {
    expect(classifyReference("https://example.com/a.png")).toBe("external");
    expect(classifyReference("//example.com/a.png")).toBe("external");
    expect(classifyReference("javascript:alert(1)")).toBe("external");
    expect(classifyReference("data:image/png;base64,xx")).toBe("data");
    expect(classifyReference("#frag")).toBe("fragment");
    expect(classifyReference("styles/main.css")).toBe("local");
  });

  it("resolves nested references against the referencing file directory", () => {
    expect(resolveWallpaperPath("styles", "../sky.png")).toBe("sky.png");
    expect(resolveWallpaperPath("", "styles/main.css")).toBe("styles/main.css");
    expect(resolveWallpaperPath("a/b", "./c.png?v=1#x")).toBe("a/b/c.png");
    expect(resolveWallpaperPath("", "/root.png")).toBe("root.png");
  });

  it("rejects paths escaping the wallpaper directory", () => {
    expect(resolveWallpaperPath("", "../secret.txt")).toBeNull();
    expect(resolveWallpaperPath("styles", "../../secret.txt")).toBeNull();
  });
});

describe("buildWebWallpaper", () => {
  it("rewrites nested CSS resources (index -> styles/main.css -> ../sky.png)", async () => {
    const { result, blobs } = await build({
      "index.html": `<link rel="stylesheet" href="styles/main.css"><div class="sky"></div>`,
      "styles/main.css": `.sky{background:url(../sky.png)}`,
      "sky.png": "PNG",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.localResources).toBe(2);
    const html = decodeSrcdoc(await blobs[blobs.length - 1].text());
    // 样式表内联为 <style>，嵌套图片内联为 data URL（沙箱不透明源加载不了 blob 子资源）。
    expect(html).toContain('url("data:');
    expect(html).not.toContain("sky.png");
    expect(html).not.toContain("styles/main.css");
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("img-src data:");
  });

  it("strips external references and navigation, keeps inline scripts", async () => {
    const { result, blobs } = await build({
      "index.html": `
        <img src="https://tracker.example/pixel.png">
        <script src="https://cdn.example/lib.js"></script>
        <script>fetch("https://evil.example/collect")</script>
        <a href="https://example.com">go</a>
        <form action="https://example.com/submit"><button formaction="https://example.com/x">x</button></form>
        <base href="https://example.com/">
        <meta http-equiv="refresh" content="0;url=https://example.com">
        <iframe src="https://example.com/embed"></iframe>`,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.externalStripped).toBeGreaterThanOrEqual(2);
    const html = decodeSrcdoc(await blobs[blobs.length - 1].text());
    // 脚本文本本身保留（CSP connect-src 保证发不出请求），但没有任何外部资源引用。
    expect(html).not.toContain('src="https://');
    expect(html).not.toContain('href="https://');
    expect(html).not.toContain("<base");
    expect(html).not.toContain("example.com/embed");
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("refresh");
    expect(html).toContain(WEB_WALLPAPER_CSP);
  });

  it("inlines @import chains and rewrites their url() against their own directory", async () => {
    const { result, blobs } = await build({
      "index.html": `<style>@import "css/a.css"; body{color:red}</style>`,
      "css/a.css": `@import url("deep/b.css"); .a{background:url(img/a.png)}`,
      "css/deep/b.css": `.b{background:url(../img/b.png)}`,
      "css/img/a.png": "A",
      "css/img/b.png": "B",
    });
    expect(result.ok).toBe(true);
    const html = decodeSrcdoc(await blobs[blobs.length - 1].text());
    expect(html).not.toContain("@import");
    expect(html).not.toContain("a.png");
    expect(html).not.toContain("b.png");
    expect(html).toContain(".b{");
  });

  it("fails (preview fallback) when a referenced local resource is missing", async () => {
    const { result } = await build({
      "index.html": `<link rel="stylesheet" href="styles/main.css">`,
      "styles/main.css": `.sky{background:url(../missing.png)}`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.missing).toContain("missing.png");
  });

  it("fails when the entry file is missing", async () => {
    const { result } = await build({}, "index.html");
    expect(result.ok).toBe(false);
  });

  it("inlines local scripts instead of referencing blob subresources", async () => {
    const { result, blobs } = await build({
      "index.html": `<script src="js/app.js"></script>`,
      "js/app.js": `document.title = "clock";`,
    });
    expect(result.ok).toBe(true);
    const html = decodeSrcdoc(await blobs[blobs.length - 1].text());
    expect(html).toContain('document.title = "clock"');
    expect(html).not.toContain("js/app.js");
    expect(html).not.toContain("blob:");
  });

  it("rewrites srcset candidates and drops external ones", async () => {
    const { result, blobs } = await build({
      "index.html": `<img src="a.png" srcset="a.png 1x, https://example.com/b.png 2x">`,
      "a.png": "A",
    });
    expect(result.ok).toBe(true);
    const html = decodeSrcdoc(await blobs[blobs.length - 1].text());
    expect(html).not.toContain("example.com");
    expect(html).toContain("1x");
  });
});
