/**
 * Pure, allowlist-based HTML tokenizer/rebuilder and strict CSP srcDoc builder
 * for sandboxed Skill visual demos.
 * Zero Node.js / external dependencies so server validation and client preview share identical rules.
 *
 * Security model:
 * - Drops all non-allowlisted elements (script, iframe, svg, animate, set, a, form, link, meta, base, object, embed, etc.).
 * - Reconstructs allowed elements from tokenized tag + attribute pairs using strict attribute allowlists.
 * - Eliminates all navigation attributes (href, xlink:href, formaction, action), event handlers (on*), and external URLs.
 * - Prepends a strict CSP meta tag before any untrusted markup inside a deterministic HTML5 skeleton.
 */

export const DEMO_SANDBOX_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none';";

// Elements whose entire inner text/children must be discarded (note: void tags like <embed> are NOT here).
const DROP_SUBTREE_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "applet",
  "noscript",
  "svg",
  "math",
  "template",
  "title",
  "head",
  "audio",
  "video",
  "canvas",
]);

// Safe visual presentation tags (explicitly excludes <a>, <form>, <svg>, <animate>, <set>, <meta>, <link>, <base>, <script>).
const ALLOWED_TAGS = new Set([
  "div",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "nav",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "strong",
  "b",
  "em",
  "i",
  "small",
  "mark",
  "code",
  "pre",
  "blockquote",
  "hr",
  "br",
  "label",
  "button",
  "img",
  "figure",
  "figcaption",
  "style",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

// Strictly non-navigational, non-script presentation attributes.
const ALLOWED_ATTRS = new Set([
  "class",
  "id",
  "style",
  "title",
  "aria-label",
  "role",
  "colspan",
  "rowspan",
  "data-slide-stage",
  "alt",
  "width",
  "height",
]);

const CSS_IMPORT_RE = /@import\b[^;]*;?/gi;
const CSS_EXPR_RE = /(?:expression|behavior|-moz-binding)\s*\([^)]*\)/gi;
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;

function isSafeDataImage(url: string): boolean {
  const clean = url.trim();
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(clean);
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function escapeAttrRaw(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttrValue(value: string): string {
  return escapeAttrRaw(decodeBasicEntities(value));
}

function sanitizeCssChunk(css: string): string {
  // Note: CSS inside <style> is raw text (not HTML-entity-decoded by browsers), so NEVER decode entities here.
  return css
    .replace(CSS_IMPORT_RE, "")
    .replace(CSS_EXPR_RE, "")
    .replace(CSS_URL_RE, (_match, q1?: string, q2?: string, q3?: string) => {
      const target = (q1 ?? q2 ?? q3 ?? "").trim();
      if (isSafeDataImage(target)) {
        return `url("${target}")`;
      }
      return "none";
    })
    .replace(/https?:\/\/[^\s"'()<>]+/gi, "")
    .replace(/</g, "");
}

function parseAttributes(rawAttrs: string, tagName: string): string {
  const rebuilt: string[] = [];
  let i = 0;
  const n = rawAttrs.length;

  while (i < n) {
    while (i < n && /[\s/]/.test(rawAttrs[i])) i += 1;
    if (i >= n) break;

    const nameStart = i;
    while (i < n && !/[\s=/>"']/.test(rawAttrs[i])) i += 1;
    const attrName = rawAttrs.slice(nameStart, i).toLowerCase();
    if (!attrName) {
      i += 1;
      continue;
    }

    while (i < n && /\s/.test(rawAttrs[i])) i += 1;
    let attrVal = "";
    if (i < n && rawAttrs[i] === "=") {
      i += 1;
      while (i < n && /\s/.test(rawAttrs[i])) i += 1;
      if (i < n && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i];
        i += 1;
        const valStart = i;
        while (i < n && rawAttrs[i] !== quote) i += 1;
        attrVal = rawAttrs.slice(valStart, i);
        if (i < n && rawAttrs[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < n && !/[\s>]/.test(rawAttrs[i])) i += 1;
        attrVal = rawAttrs.slice(valStart, i);
      }
    }

    if (tagName === "img" && attrName === "src") {
      if (isSafeDataImage(attrVal)) {
        rebuilt.push(`src="${escapeAttrValue(attrVal.trim())}"`);
      }
      continue;
    }

    if (!ALLOWED_ATTRS.has(attrName)) continue;

    if (attrName === "style") {
      const cleanStyle = sanitizeCssChunk(decodeBasicEntities(attrVal)).trim();
      if (cleanStyle) rebuilt.push(`style="${escapeAttrRaw(cleanStyle)}"`);
      continue;
    }

    if (attrName === "width" || attrName === "height") {
      if (/^\d{1,4}(?:%|px)?$/.test(attrVal.trim())) {
        rebuilt.push(`${attrName}="${attrVal.trim()}"`);
      }
      continue;
    }

    rebuilt.push(`${attrName}="${escapeAttrValue(attrVal)}"`);
  }

  return rebuilt.length ? ` ${rebuilt.join(" ")}` : "";
}

function tokenizeAndRebuildDemoHtml(raw: string): { styles: string[]; body: string } {
  const input = raw.replace(/\r\n/g, "\n").trim();
  if (!input) return { styles: [], body: "" };

  // Preserve safe <style> blocks even if authored inside <head>, then strip comments/doctype.
  const styles: string[] = [];
  const preprocessed = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/gi, (_m, headInner: string) => {
      for (const sm of headInner.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
        const cleanCss = sanitizeCssChunk(sm[1]).trim();
        if (cleanCss) styles.push(cleanCss);
      }
      return "";
    });

  const out: string[] = [];
  let i = 0;
  const n = preprocessed.length;
  let dropDepth = 0;
  let dropTag = "";

  while (i < n) {
    const lt = preprocessed.indexOf("<", i);
    if (lt === -1) {
      if (dropDepth === 0) out.push(preprocessed.slice(i));
      break;
    }
    if (lt > i && dropDepth === 0) {
      out.push(preprocessed.slice(i, lt));
    }

    // Only treat '<' as a tag opener if followed by an ASCII tag letter, '/', '!', or '?'; otherwise keep literal '&lt;'.
    const nextChar = preprocessed[lt + 1] ?? "";
    if (!/[A-Za-z/!?]/.test(nextChar)) {
      if (dropDepth === 0) out.push("&lt;");
      i = lt + 1;
      continue;
    }

    // Find matching '>' respecting quoted attribute values.
    let gt = lt + 1;
    let inQuote: string | null = null;
    while (gt < n) {
      const ch = preprocessed[gt];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      gt += 1;
    }
    if (gt >= n) break;

    const rawToken = preprocessed.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!rawToken || rawToken.startsWith("!") || rawToken.startsWith("?")) continue;

    const isClose = rawToken.startsWith("/");
    const tokenBody = isClose ? rawToken.slice(1).trim() : rawToken;
    const nameMatch = tokenBody.match(/^([A-Za-z][A-Za-z0-9:-]*)/);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();
    const attrPart = tokenBody.slice(nameMatch[1].length);
    const selfClosing = !isClose && /\/\s*$/.test(attrPart);

    if (dropDepth > 0) {
      if (tag === dropTag) {
        if (isClose) {
          dropDepth -= 1;
          if (dropDepth === 0) dropTag = "";
        } else if (!selfClosing) {
          dropDepth += 1;
        }
      }
      continue;
    }

    if (DROP_SUBTREE_TAGS.has(tag)) {
      if (!isClose && !selfClosing) {
        dropDepth = 1;
        dropTag = tag;
      }
      continue;
    }

    // Raw <style> element: collect sanitized CSS separately (never re-parsed from body markup).
    if (tag === "style" && !isClose) {
      const closeRe = /<\/style\s*>/gi;
      closeRe.lastIndex = i;
      const closeMatch = closeRe.exec(preprocessed);
      const cssEnd = closeMatch ? closeMatch.index : n;
      const cleanCss = sanitizeCssChunk(preprocessed.slice(i, cssEnd)).trim();
      if (cleanCss) styles.push(cleanCss);
      i = closeMatch ? closeMatch.index + closeMatch[0].length : n;
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap disallowed tags (<a>, <form>, <embed>, <html>, <body>) without swallowing subsequent siblings.
      continue;
    }

    if (isClose) {
      if (!VOID_TAGS.has(tag)) out.push(`</${tag}>`);
      continue;
    }

    const cleanAttrs = parseAttributes(attrPart.replace(/\/\s*$/, ""), tag);
    out.push(`<${tag}${cleanAttrs}>`);
  }

  return { styles, body: out.join("").trim() };
}

/**
 * Tokenizes and rebuilds untrusted HTML using a strict element & attribute allowlist.
 * Idempotent across repeated calls: sanitizeDemoHtml(sanitizeDemoHtml(x)) === sanitizeDemoHtml(x).
 */
export function sanitizeDemoHtml(raw: string): string {
  const { styles, body } = tokenizeAndRebuildDemoHtml(raw);
  const styleBlock = styles.length ? `<style>${styles.join("\n")}</style>` : "";
  return `${styleBlock}${body}`.trim();
}

export function isFixedSlideHtml(html: string): boolean {
  return /1920px|aspect-ratio\s*:\s*16\s*\/\s*9|data-slide-stage="16x9"/i.test(html);
}

/**
 * Wraps allowlist-rebuilt HTML in a deterministic document whose first head element is a strict CSP meta tag.
 */
export function buildSandboxedDemoSrcDoc(rawHtml: string, options?: { isSlide16x9?: boolean }): string {
  const { styles, body } = tokenizeAndRebuildDemoHtml(rawHtml);
  const styleText = styles.join("\n");
  const slideMode = options?.isSlide16x9 ?? isFixedSlideHtml(`${styleText}\n${body}`);

  const baseCss = slideMode
    ? "*,*::before,*::after{box-sizing:border-box;}html,body{margin:0;padding:0;width:1920px;height:1080px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC','Segoe UI',sans-serif;}"
    : "*,*::before,*::after{box-sizing:border-box;}html,body{margin:0;padding:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC','Segoe UI',sans-serif;}";

  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${DEMO_SANDBOX_CSP}">`,
    `<style>${baseCss}${styleText ? `\n${styleText}` : ""}</style>`,
    "</head>",
    `<body>${body}</body>`,
    "</html>",
  ].join("");
}
