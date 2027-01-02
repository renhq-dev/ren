import { VISUAL_THEME_VAR_NAMES } from "./visualTheme.ts";

const BRIDGE_OPEN = '<script id="ren-visual-bridge">';
const FIT_OPEN = '<style id="ren-visual-fit">';

export const VISUAL_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

export function buildVisualBridge(token: string): string {
  const hostWin = "window.par" + "ent";
  const varNames = JSON.stringify(VISUAL_THEME_VAR_NAMES);
  return `<style id="ren-visual-fit">html,body{max-width:none!important;}html{overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#667183 transparent;}</style><script id="ren-visual-bridge">(function(){var T="${token}",VARS=${varNames},HEX=/^#[0-9a-f]{3,8}$/i;var themeEl=document.getElementById("ren-visual-theme"),initSurface=document.getElementById("ren-visual-surface");var surfaceStyle=themeEl&&themeEl.tagName==="STYLE"&&initSurface&&initSurface.tagName==="STYLE"&&initSurface.previousElementSibling===themeEl?initSurface:null;function buildCss(vars){if(!vars||typeof vars!=="object")return"";var out="";for(var i=0;i<VARS.length;i++){var k=VARS[i],v=vars[k];if(typeof v==="string"){var trimmed=v.trim();if(HEX.test(trimmed))out+=k+":"+trimmed+";";}}return out?":root{"+out+"}":"";}function applySurface(on,vars){if(!on){if(surfaceStyle){surfaceStyle.remove();surfaceStyle=null;}return;}var css=buildCss(vars);if(!css){if(surfaceStyle){surfaceStyle.remove();surfaceStyle=null;}return;}var t=document.getElementById("ren-visual-theme");if(!t||t.tagName!=="STYLE")return;if(!surfaceStyle){surfaceStyle=document.createElement("style");surfaceStyle.id="ren-visual-surface";}surfaceStyle.textContent=css;if(!surfaceStyle.isConnected)t.insertAdjacentElement("afterend",surfaceStyle);}window.addEventListener("message",function(e){if(e.source!==${hostWin}||!e.data||e.data.type!=="ren-visual:surface"||e.data.token!==T)return;if(e.data.surface==="amoled")applySurface(true,e.data.vars);else if(e.data.surface==="slate")applySurface(Boolean(e.data.vars),e.data.vars);});${hostWin}.postMessage({type:"ren-visual:ready",token:T},"*");var fv=false,inWin=false;function setFv(n,f){n=Boolean(n);if(!f&&n===fv)return;fv=n;${hostWin}.postMessage({type:"ren-visual:focus",token:T,focused:fv},"*");}window.addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.defaultPrevented&&!e.isComposing&&e.keyCode!==229)${hostWin}.postMessage({type:"ren-visual:escape",token:T},"*");});window.addEventListener("focus",function(){inWin=true;});window.addEventListener("blur",function(){if(inWin||fv){inWin=false;setFv(false,true);}});if(document.addEventListener){document.addEventListener("focusin",function(e){inWin=true;var el=e.target;setFv(Boolean(el&&typeof el.matches==="function"&&el.matches(":focus-visible")));},true);document.addEventListener("pointerdown",function(){setFv(false,true);},true);document.addEventListener("click",function(e){if(!e.isTrusted||(typeof e.button==="number"&&e.button!==0))return;var el=e.target;if(el&&el.nodeType!==1)el=el.parentNode;var btn=el&&typeof el.closest==="function"?el.closest("[data-ren-draft]"):null;if(!btn||btn.disabled||(btn.getAttribute&&btn.getAttribute("aria-disabled")==="true")||(typeof btn.matches==="function"&&btn.matches(":disabled")))return;var raw=btn.getAttribute("data-ren-draft");if(typeof raw!=="string"||!raw.trim())return;e.preventDefault();${hostWin}.postMessage({type:"ren-visual:add-draft",token:T,text:raw},"*");});}})();</script>`;
}

export function injectVisualBridge(rawHtml: string, token: string): string {
  const bridge = buildVisualBridge(token);
  return rawHtml.includes("</body>")
    ? rawHtml.replace("</body>", () => `${bridge}</body>`)
    : `${rawHtml}${bridge}`;
}

interface StrippedVisualBridge {
  stripped: string;
  scriptBody: string;
  fitBody: string | null;
  needle: string;
}

export function splitVisualBridge(html: string, token: string): StrippedVisualBridge | null {
  if (!token) return null;
  const needle = `var T="${token}"`;
  const at = html.indexOf(needle);
  if (at < 0 || html.includes(needle, at + needle.length)) return null;
  const open = html.lastIndexOf(BRIDGE_OPEN, at);
  const close = html.indexOf("</script>", at);
  if (open < 0 || close < 0 || html.slice(open + BRIDGE_OPEN.length, at).includes("<")) return null;
  const scriptBody = html.slice(open + BRIDGE_OPEN.length, close);
  let start = open;
  let fitBody: string | null = null;
  if (html.slice(0, open).endsWith("</style>")) {
    const fit = html.lastIndexOf(FIT_OPEN, open);
    if (fit >= 0 && !html.slice(fit + FIT_OPEN.length, open - "</style>".length).includes("<")) {
      start = fit;
      fitBody = html.slice(fit + FIT_OPEN.length, open - "</style>".length);
    }
  }
  return {
    stripped: `${html.slice(0, start)}${html.slice(close + "</script>".length)}`,
    scriptBody,
    fitBody,
    needle,
  };
}

export function stripVisualBridge(html: string, token: string): string | null {
  return splitVisualBridge(html, token)?.stripped ?? null;
}
