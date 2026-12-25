import { isSafeSvgDataUrl, VISUAL_ROOT_CLASS } from "./visualCssPolicy";

export const HTML_NS = "http://www.w3.org/1999/xhtml";
export const SVG_NS = "http://www.w3.org/2000/svg";
export const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
export const XLINK_NS = "http://www.w3.org/1999/xlink";

const list = (...groups: readonly string[]): string[] =>
  groups.flatMap((group) => group.split(",").filter(Boolean));

export const BOOTSTRAP_SCRIPTS = new Set(["ren-visual-links"]);
export const DATA_SCRIPT_TYPES = new Set(["application/json", "application/ld+json"]);
export const OPEN_TAGS = new Set(
  list("a,area,summary,details,label,input,button,select,textarea,option"),
);

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const IMAGE_SRC = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[a-z0-9+/]*={0,2}$/i;
const SVG_IMAGE_PREFIX = /^data:image\/svg\+xml;/i;

export const BASE_SHADOW_CSS = `:host{all:initial;display:block;position:relative;color-scheme:dark;container-type:inline-size;font-family:system-ui,sans-serif;font-size:16px;line-height:normal;color:CanvasText;text-align:start;-webkit-text-size-adjust:100%}
.${VISUAL_ROOT_CLASS}{display:block;box-sizing:border-box;max-width:100%;overflow-x:auto;user-select:text;-webkit-user-select:text}
[data-ren-scroll-region="true"]:focus{outline:none}
[data-ren-scroll-region="true"]:focus-visible{outline:2px solid var(--ring,#6396d6);outline-offset:-2px}
@media(forced-colors:active){[data-ren-scroll-region="true"]:focus-visible{outline:2px solid Highlight}}`;

export const DROP_ELEMENTS = new Set(
  list(
    "script,style,iframe,frame,frameset,object,embed,applet,param,base,meta,link",
    "noscript,noembed,noframes,template,canvas,video,audio,source,track,portal",
    "fencedframe,slot,dialog,xmp,plaintext,annotation-xml,handler,listener,cursor",
    "font-face,tref,discard",
  ),
);

const HTML_GLOBAL_ATTRS = new Set(
  list("id,class,title,lang,dir,hidden,tabindex,role,translate,width,height,align,valign"),
);

const HTML_PLAIN_ELEMENTS = new Set(
  list(
    "abbr,address,article,aside,b,bdi,bdo,blockquote,br,caption,center,cite,code",
    "datalist,dd,dfn,div,dl,dt,em,figcaption,figure,footer,h1,h2,h3,h4,h5,h6",
    "header,hgroup,hr,i,kbd,legend,main,mark,menu,nav,p,pre,q,rp,rt,ruby,s,samp",
    "search,section,small,span,strong,sub,summary,sup,tbody,tfoot,thead,tr,u,ul",
    "var,wbr",
  ),
);

const HTML_ELEMENT_ATTRS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    a: list("href,hreflang,rel"),
    area: list("href,alt,shape,coords"),
    button: list("type,name,value,disabled"),
    col: list("span"),
    colgroup: list("span"),
    data: list("value"),
    del: list("datetime"),
    details: list("open,name"),
    fieldset: list("disabled,name"),
    img: list("src,alt,loading,decoding"),
    input: list(
      "type,name,value,checked,disabled,readonly,placeholder,min,max,step,list,maxlength,minlength,multiple,pattern,required,size",
    ),
    ins: list("datetime"),
    label: list("for"),
    li: list("value"),
    map: list("name"),
    meter: list("value,min,max,low,high,optimum"),
    ol: list("start,reversed,type"),
    optgroup: list("label,disabled"),
    option: list("value,selected,disabled,label"),
    output: list("for,name"),
    progress: list("value,max"),
    select: list("name,multiple,disabled,required,size"),
    table: list("border,cellpadding,cellspacing"),
    td: list("colspan,rowspan,headers,scope,abbr"),
    textarea: list(
      "name,rows,cols,placeholder,disabled,readonly,maxlength,minlength,required,wrap",
    ),
    th: list("colspan,rowspan,headers,scope,abbr"),
    time: list("datetime"),
  }).map(([tag, attrs]) => [tag, new Set(attrs)]),
);

const SVG_ELEMENTS = new Set(
  list(
    "svg,g,defs,symbol,use,path,rect,circle,ellipse,line,polyline,polygon,text",
    "tspan,textPath,title,desc,linearGradient,radialGradient,stop,pattern",
    "clipPath,mask,marker,filter,feBlend,feColorMatrix,feComponentTransfer",
    "feComposite,feConvolveMatrix,feDiffuseLighting,feDisplacementMap",
    "feDistantLight,feDropShadow,feFlood,feFuncA,feFuncB,feFuncG,feFuncR",
    "feGaussianBlur,feImage,feMerge,feMergeNode,feMorphology,feOffset",
    "fePointLight,feSpecularLighting,feSpotLight,feTile,feTurbulence,image,a",
    "switch,foreignObject,animate,animateTransform,animateMotion,mpath,set",
  ),
);

const SVG_PRESENTATION = list(
  "transform,x,y,x1,y1,x2,y2,cx,cy,r,rx,ry,fx,fy,fr,d,points,width,height,fill",
  "fill-opacity,fill-rule,stroke,stroke-width,stroke-opacity,stroke-linecap",
  "stroke-linejoin,stroke-dasharray,stroke-dashoffset,stroke-miterlimit,opacity",
  "color,display,visibility,overflow,clip-path,clip-rule,mask,filter",
  "marker-start,marker-mid,marker-end,offset,stop-color,stop-opacity,font-family",
  "font-size,font-weight,font-style,font-variant,text-anchor,dominant-baseline",
  "alignment-baseline,baseline-shift,letter-spacing,word-spacing,text-decoration",
  "writing-mode,dx,dy,rotate,vector-effect,shape-rendering,text-rendering",
  "image-rendering,color-interpolation,color-interpolation-filters",
  "mix-blend-mode,isolation,paint-order,pointer-events,flood-color,flood-opacity",
  "lighting-color,class",
);

export const SVG_ATTRIBUTES = new Set([
  ...SVG_PRESENTATION,
  ...list(
    "id,lang,tabindex,role,viewBox,preserveAspectRatio,pathLength,clipPathUnits",
    "maskUnits,maskContentUnits,filterUnits,primitiveUnits,markerWidth",
    "markerHeight,markerUnits,refX,refY,orient,gradientUnits,gradientTransform",
    "spreadMethod,patternUnits,patternContentUnits,patternTransform,textLength",
    "lengthAdjust,startOffset,method,spacing,side,in,in2,result,stdDeviation",
    "operator,k1,k2,k3,k4,mode,values,type,tableValues,slope,intercept,amplitude",
    "exponent,kernelMatrix,order,divisor,bias,targetX,targetY,edgeMode",
    "kernelUnitLength,preserveAlpha,surfaceScale,diffuseConstant",
    "specularConstant,specularExponent,azimuth,elevation,pointsAtX,pointsAtY",
    "pointsAtZ,limitingConeAngle,scale,xChannelSelector,yChannelSelector,radius",
    "baseFrequency,numOctaves,seed,stitchTiles,z,attributeName,attributeType",
    "begin,dur,end,min,max,restart,repeatCount,repeatDur,calcMode,keyTimes",
    "keySplines,keyPoints,from,to,by,additive,accumulate,path,origin,href",
    "xlink:href,xml:space,focusable",
  ),
]);

export const SVG_ANIMATIONS = new Set(["animate", "animateTransform", "animateMotion", "set"]);
export const SVG_ANIMATABLE_ATTRS = new Set(SVG_PRESENTATION.filter((name) => name !== "class"));
const SVG_IMAGE_HREF = new Set(["image", "feImage"]);

const SMIL_CLOCK =
  /^[+-]?(?:(?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?|(?:\d+(?:\.\d+)?|\.\d+)(?:h|min|ms|s)?)$/i;
const SMIL_SYNCBASE =
  /^[a-z_][\w.-]*\.(?:begin|end|repeat\(\d+\))(?:\s*[+-]\s*(?:(?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?|(?:\d+(?:\.\d+)?|\.\d+)(?:h|min|ms|s)?))?$/i;
const SMIL_WALLCLOCK = /^wallclock\([^)]*\)$/i;

export function isSafeSmilTimingList(raw: string | null): boolean {
  if (!raw) return true;
  for (const part of raw.split(";")) {
    const item = part.trim();
    if (!item) continue;
    if (
      item.toLowerCase() !== "indefinite" &&
      !SMIL_CLOCK.test(item) &&
      !SMIL_SYNCBASE.test(item) &&
      !SMIL_WALLCLOCK.test(item)
    ) {
      return false;
    }
  }
  return true;
}

const MATHML_ELEMENTS = new Set(
  list(
    "math,mi,mn,mo,ms,mtext,mrow,msup,msub,msubsup,mfrac,msqrt,mroot,mtable,mtr",
    "mtd,mspace,mpadded,mphantom,mstyle,munder,mover,munderover,mmultiscripts",
    "mprescripts,none,semantics,annotation,merror",
  ),
);

export const MATHML_ATTRIBUTES = new Set(
  list(
    "id,class,dir,display,displaystyle,scriptlevel,mathvariant,mathsize,mathcolor",
    "mathbackground,linethickness,stretchy,fence,separator,lspace,rspace,accent",
    "accentunder,form,movablelimits,largeop,symmetric,minsize,maxsize,width",
    "height,depth,voffset,columnalign,rowalign,columnspan,rowspan,encoding",
  ),
);

export const ARIA_OR_DATA_ATTR = /^(?:aria|data)-[a-z0-9_.-]+$/;

export function isAllowedVisualElement(ns: string, name: string): boolean {
  if (ns === HTML_NS) return HTML_PLAIN_ELEMENTS.has(name) || HTML_ELEMENT_ATTRS.has(name);
  if (ns === SVG_NS) return SVG_ELEMENTS.has(name);
  return MATHML_ELEMENTS.has(name);
}

export function isAllowedHtmlAttr(element: string, attrLower: string): boolean {
  return (
    HTML_GLOBAL_ATTRS.has(attrLower) || (HTML_ELEMENT_ATTRS.get(element)?.has(attrLower) ?? false)
  );
}

export function safeLinkHref(raw: string): string | null {
  const value = raw.trim();
  if (value.startsWith("#")) return value;
  try {
    const url = new URL(value);
    return LINK_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function safeImageSrc(raw: string): string | null {
  const value = raw.replace(/[\t\n\f\r ]/g, "");
  if (!IMAGE_SRC.test(value)) return null;
  if (SVG_IMAGE_PREFIX.test(value) && !isSafeSvgDataUrl(value)) return null;
  return value;
}

export function safeSvgHref(element: string, raw: string): string | null {
  const value = raw.trim();
  if (element === "a") return safeLinkHref(value);
  if (value.startsWith("#")) return value;
  return SVG_IMAGE_HREF.has(element) ? safeImageSrc(value) : null;
}

export function isInteractiveSvgAnimation(
  localName: string,
  attributeName: string | null,
  begin: string | null,
  end: string | null,
): boolean {
  if (!SVG_ANIMATIONS.has(localName) && !SVG_ANIMATIONS.has(localName.toLowerCase())) return false;
  const target = (attributeName ?? "").trim().toLowerCase();
  if (target && (target.startsWith("on") || target === "href" || target === "xlink:href")) {
    return true;
  }
  return !isSafeSmilTimingList(begin) || !isSafeSmilTimingList(end);
}
