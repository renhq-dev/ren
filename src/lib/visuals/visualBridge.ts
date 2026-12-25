export const MAX_VISUAL_HEIGHT = 4000;

const BRIDGE_OPEN = '<script id="ren-visual-bridge">';
const FIT_OPEN = '<style id="ren-visual-fit">';

const BLACK_VISUAL_THEME_VARS =
  "--bg:#0f1217;--surface:#151920;--surface-subtle:#1b2028;--hairline:#232933;--ink:#e6eaf2;--muted:#aab2c2;--fill-muted:#4a5468;--accent-soft:#1c2634;--success-soft:#1b292a;--warn-soft:#2b2823;--danger-soft:#2b2027;";

export const BLACK_VISUAL_HOST_CSS = `:host{${BLACK_VISUAL_THEME_VARS}}`;
const BLACK_VISUAL_ROOT_CSS = `:root{${BLACK_VISUAL_THEME_VARS}}`;

export const VISUAL_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

export function buildVisualBridge(token: string): string {
  const hostWin = "window.par" + "ent";
  const surfaceCss = JSON.stringify(BLACK_VISUAL_ROOT_CSS);
  return `<style id="ren-visual-fit">html,body{max-width:none!important;height:auto!important;min-height:0!important;}html:not([data-ren-scroll]),html:not([data-ren-scroll]) body{overflow-y:hidden!important;}</style><script id="ren-visual-bridge">(function(){var T="${token}",S=0,CAP=${MAX_VISUAL_HEIGHT},SURFACE_CSS=${surfaceCss},surfaceStyle=null,root=document.documentElement;function applySurface(on){if(!on){if(surfaceStyle){surfaceStyle.remove();surfaceStyle=null;}return;}var t=document.getElementById("ren-visual-theme");if(!t||t.tagName!=="STYLE")return;if(!surfaceStyle){surfaceStyle=document.createElement("style");surfaceStyle.id="ren-visual-surface";surfaceStyle.textContent=SURFACE_CSS;}if(!surfaceStyle.isConnected)t.insertAdjacentElement("afterend",surfaceStyle);}if(S)applySurface(true);window.addEventListener("message",function(e){if(e.source!==${hostWin}||!e.data||e.data.type!=="ren-visual:surface"||e.data.token!==T)return;if(e.data.surface==="amoled")applySurface(true);else if(e.data.surface==="slate")applySurface(false);});${hostWin}.postMessage({type:"ren-visual:ready",token:T},"*");var rafId=0,timer=0,queued=false,pendingH=null,lastH=-1,lastScroll=root.hasAttribute("data-ren-scroll");function emit(h){var scroll=h>CAP;if(scroll!==lastScroll){lastScroll=scroll;root.toggleAttribute("data-ren-scroll",scroll);}if(h>32&&h!==lastH){lastH=h;${hostWin}.postMessage({type:"ren-visual:resize",token:T,height:h},"*");}}function flush(){if(!queued)return;queued=false;if(rafId){if(typeof window.cancelAnimationFrame==="function")window.cancelAnimationFrame(rafId);rafId=0;}if(timer){if(typeof window.clearTimeout==="function")window.clearTimeout(timer);timer=0;}var h=pendingH;pendingH=null;if(h===null){var b=document.body;if(!b)return;h=Math.ceil(b.getBoundingClientRect().height);}emit(h);}function scheduleReport(h){var ch=typeof h==="number"&&isFinite(h)&&h>=0?Math.ceil(h):null;if(!queued&&ch!==null&&ch===lastH&&(ch>CAP)===lastScroll)return;pendingH=ch;if(queued)return;var raf=window.requestAnimationFrame;if(typeof raf==="function"){queued=true;rafId=raf(flush);if(typeof window.setTimeout==="function")timer=window.setTimeout(flush,50);}else{queued=true;flush();}}window.addEventListener("load",function(){scheduleReport();});window.addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.defaultPrevented&&!e.isComposing&&e.keyCode!==229)${hostWin}.postMessage({type:"ren-visual:escape",token:T},"*");});if(document.fonts&&document.fonts.ready)document.fonts.ready.then(function(){scheduleReport();}).catch(function(){});if(typeof ResizeObserver!=="undefined"&&document.body){new ResizeObserver(function(entries){var e=entries&&entries[entries.length-1],bs=e&&e.borderBoxSize,sz=bs&&(bs[0]||bs);var h=sz&&typeof sz.blockSize==="number"?sz.blockSize:e&&e.contentRect&&typeof e.contentRect.height==="number"?e.contentRect.height:null;scheduleReport(h);}).observe(document.body);}scheduleReport();})();</script>`;
}

export function injectVisualBridge(rawHtml: string, token: string): string {
  const bridge = buildVisualBridge(token);
  return rawHtml.includes("</body>")
    ? rawHtml.replace("</body>", `${bridge}</body>`)
    : `${rawHtml}${bridge}`;
}

export function stripVisualBridge(html: string, token: string): string | null {
  const needle = `var T="${token}"`;
  const at = html.indexOf(needle);
  if (at < 0 || html.includes(needle, at + needle.length)) return null;
  const open = html.lastIndexOf(BRIDGE_OPEN, at);
  const close = html.indexOf("</script>", at);
  if (open < 0 || close < 0 || html.slice(open + BRIDGE_OPEN.length, at).includes("<")) return null;
  let start = open;
  if (html.slice(0, open).endsWith("</style>")) {
    const fit = html.lastIndexOf(FIT_OPEN, open);
    if (fit >= 0 && !html.slice(fit + FIT_OPEN.length, open - "</style>".length).includes("<"))
      start = fit;
  }
  return `${html.slice(0, start)}${html.slice(close + "</script>".length)}`;
}
