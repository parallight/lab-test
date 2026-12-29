// 让一张立绘动起来：三层图（头 / 身体 / 后面的头发和尾巴）在显卡上一起变形，眼睛、嘴巴逐帧重画。
// 坐标都用原画的像素（宽 1052，高 1500）。
const W0 = 1052, H0 = 1500, NAMES = ['head', 'body', 'back', 'm1', 'm2', 'm3', 'skin', 'strand', 'sil'], CLOTH = ['skirt', 'sash', 'cloth'], UNIT = n => { const i = NAMES.indexOf(n); return i < 0 ? 11 + CLOTH.indexOf(n) : i }   // CLOTH：衣服会飘的造型才有的三张图
const OUTFITS = { deep: ['head', 'body'], light: ['head', 'body'], koi: ['head', 'body', 'back', 'm1', 'm2', 'sil'] }; OUTFITS.koi_gold = OUTFITS.koi_song = OUTFITS.koi; OUTFITS.koi_flow = [...OUTFITS.koi, ...CLOTH]   // 每套造型自己带的图，没列的用原来的
const VS = `#version 300 es
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.-1.,0,1); }`
const FS = `#version 300 es
precision highp float; out vec4 O;
uniform sampler2D skirt,sash,cloth,head,body,back,m1,m2,m3,skin,strand,sil,mouth,lids;
uniform vec2 res,cam,ht,turn,lag,gaze,ear; uniform float zoom,t,th,breath,hand,tail,blink,happy,brow,blush,ahoge,wind,rimK,koi,flow,gust;
uniform vec4 hairA,hairB,eyeC,dressC; uniform vec3 rim;
const vec2 S=vec2(${W0}.,${H0}.), NECK=vec2(548.,392.);
vec2 rot(vec2 p,vec2 c,float a){ float s=sin(a),k=cos(a); p-=c; return c+vec2(k*p.x+s*p.y,-s*p.x+k*p.y); }
vec4 pick(sampler2D s,vec2 p){ return textureLod(s,p/S,max(0.,log2(2.5/zoom))); }
float within(vec2 p){ vec2 a=smoothstep(vec2(.5),vec2(2.5),p)*(1.-smoothstep(S-2.5,S-.5,p)); return a.x*a.y; }
float lum(vec3 c){ return dot(c,vec3(.3,.59,.11)); }
vec3 paint(vec3 c,vec4 to,float ref,float m){ float l=lum(c)/ref; vec3 n=l<1.?to.rgb*pow(l,1.1):mix(to.rgb,vec3(1),1.-exp(-(l-1.)*.75)); return mix(c,n,m*to.a); }
vec3 dye(vec3 c,vec2 p,vec3 m){ vec4 h=mix(hairA,hairB,smoothstep(300.,760.,p.y));
  c=paint(c,h,.38,m.r); c=paint(c,eyeC,.42,m.g); return paint(c,dressC,.25,m.b); }
vec3 dyeH(vec3 c,vec2 p){ return dye(c,p,pick(m3,p).rgb*vec3(1,1,0)); }
vec2 hairQ(vec2 p){ vec3 m=pick(m1,p).rgb; float tl=pick(m2,p).g; vec2 q=mix(p,rot(p-ht,NECK,th),m.r*(1.-tl));
  float d=distance(p,vec2(520.,330.)), l=smoothstep(560.,300.,p.x), g=m.g*(1.-tl);
  q-=g*(lag+wind*vec2(sin(t*1.25-d*.013)*(7.-3.*l)+sin(t*2.1-d*.02)*2.,(sin(t*1.05-d*.012+1.)*9.+sin(t*1.9-d*.021)*3.)*l));
  float k=koi*tl*tl*wind; q-=k*vec2(sin(t*1.9+(p.y-1100.)*.016+p.x*.012)*7.+sin(t*3.1+p.y*.03)*2.,sin(t*1.5+p.x*.035)*4.)*smoothstep(1090.,820.,p.y);
  return rot(q,vec2(850.,1390.),tail*tl+tl*sin(t*1.6-(1390.-p.y)*.006)*.035*wind); }
float inE(vec2 q,vec2 c,vec2 r){ return length((q-c)/r); }
vec3 skinAt(vec2 q){ return textureLod(skin,(q-vec2(420.,200.))/vec2(190.,160.),0.).rgb; }
vec4 eye(vec4 c,vec2 q,float row,float x0,float x1,vec2 ic,vec2 ir){
  if(q.x<x0||q.x>x1||q.y<ic.y-32.||q.y>ic.y+30.) return c;
  vec4 k=textureLod(lids,vec2((q.x-x0)/(x1-x0),row),0.); float T=k.r,U=k.g,L=k.b, u=(q.x-x0)/(x1-x0);
  float bow=4.*u*(1.-u), C=mix(k.a-2.5+4.*bow,k.a+3.-15.*bow,happy), b=blink, d=b*(C-U), s=mix(1.,min(1.,5.5/max(U-T,1.)),b), up=U+d;
  float low=mix(L+1.5,C,smoothstep(.45,1.,b)); vec3 o=c.rgb, r=mix(skinAt(q),o,smoothstep(.3,.7,pick(m3,q).r));
  float zone=smoothstep(T-1.5,T+.5,q.y)*(1.-smoothstep(L+2.,L+4.,q.y))*smoothstep(x0,x0+3.,q.x)*(1.-smoothstep(x1-3.,x1,q.x));
  if(b<.004) { zone=0.; }
  vec2 e=q-gaze*(1.-smoothstep(.65,1.3,inE(q,ic,ir))); vec3 ball=dyeH(pick(head,e).rgb,e);
  if(b<.004) { float inn=smoothstep(U-.5,U+1.,q.y)*(1.-smoothstep(L-1.5,L+.5,q.y)); r=mix(o,ball,inn); zone=1.; }
  else { r=mix(r,ball,smoothstep(up-1.2,up-.2,q.y)*(1.-smoothstep(low-.9,low+.3,q.y)));
    float top=up-(U-T)*s; vec2 lq=vec2(q.x,U+(q.y-up)/s); vec3 la=pick(head,lq).rgb;
    float dark=1.-smoothstep(.22,.62,lum(la)); r=mix(r,la,smoothstep(top-.8,top,q.y)*(1.-smoothstep(up,up+.9,q.y))*mix(1.,dark,smoothstep(0.,.2,b))*(1.-smoothstep(.72,.95,b)));
    float e1=smoothstep(.02,.16,u)*(1.-smoothstep(.9,.99,u)), hw=mix(.5,1.75,e1*smoothstep(.05,.6,row>.5?u:1.-u)); r=mix(r,vec3(.17,.09,.12),smoothstep(.72,.95,b)*e1*(1.-smoothstep(hw-.35,hw+.45,abs(q.y-up+1.2)))); }
  r=mix(r,o,textureLod(strand,(q-vec2(420.,200.))/vec2(190.,160.),0.).r);
  return vec4(mix(o,r,zone),c.a); }
vec4 headAt(vec2 p){ vec2 q=hairQ(p); vec3 mm=pick(m1,q).rgb; float f=pick(m2,q).r;
  q=rot(q,q.x<500.?vec2(392.,322.):vec2(655.,245.),(q.x<500.?ear.x:-ear.y)*mm.b);
  { vec2 o=q.x<500.?vec2(400.,322.):vec2(655.,235.); float r=distance(q,o)/150.; q.y-=koi*wind*mm.b*r*r*(sin(t*2.3-r*4.+o.x)*6.+sin(t*3.7-r*6.)*2.); }
  q-=ahoge*smoothstep(0.,60.,dot(vec2(-.75,-.66),q-vec2(425.,92.)))*vec2(.5,1.);
  q-=turn*(f+.25*mm.r-.12);
  q.y+=brow*(exp(-pow(inE(q,vec2(543.,208.),vec2(44.,12.)),2.))+exp(-pow(inE(q,vec2(447.,234.),vec2(26.,12.)),2.)));
  vec4 c=pick(head,q)*within(q); c.rgb/=max(c.a,.001); c.rgb=dyeH(c.rgb,q);
  if(f>.05){
    c=eye(c,q,.25,431.,489.,vec2(468.,284.),vec2(20.,18.)); c=eye(c,q,.75,530.,594.,vec2(560.,253.),vec2(20.,18.));
    float hole=1.-smoothstep(.8,1.05,inE(rot(q,vec2(526.,326.),-.2),vec2(526.,327.),vec2(27.,20.)));
    c.rgb=mix(c.rgb,skinAt(q),hole);
    float bl=exp(-pow(inE(q,vec2(462.,312.),vec2(24.,13.)),2.))+exp(-pow(inE(q,vec2(570.,290.),vec2(24.,13.)),2.));
    c.rgb=mix(c.rgb,c.rgb*vec3(1.,.72,.74),clamp(bl*blush,0.,1.)*(1.-pick(m3,q).r)*smoothstep(.55,.75,lum(c.rgb)));
    vec2 mq=(rot(q,vec2(526.,322.),-.2)-vec2(526.,322.))/vec2(64.,56.)+.5;
    if(all(greaterThan(mq,vec2(0)))&&all(lessThan(mq,vec2(1)))){ vec4 m=textureLod(mouth,mq,max(0.,log2(10./zoom))); c.rgb=c.rgb*(1.-m.a)+m.rgb; }
  }
  return vec4(c.rgb*c.a,c.a); }
// 衣服飘：外衣、裙子、腰带、袖子各有各的节拍，越往下摆幅越大；头和手一动，衣摆晚半拍跟上（lag）
vec2 coatD(vec2 p,float w,float s){ float d=p.y*.0085-p.x*.004;
  return w*(vec2(sin(t*1.35-d)*15.+sin(t*2.3-d*2.1)*5.-9.*gust,sin(t*1.1-d+1.)*5.-4.*gust)+lag*vec2(.55,.2))+w*(1.-w)*vec2(sin(t*2.1-p.y*.021)*12.,0.)+s*vec2(sin(t*1.8-p.x*.018-p.y*.012),sin(t*1.5-p.x*.022+.8)*1.3)*(4.+2.*gust); }
vec2 skirtQ(vec2 p){ float w=pick(cloth,p).g*flow*wind, d=p.y*.006; w=clamp(w,0.,1.);
  return p-w*(vec2(sin(t*1.05-d-p.x*.003)*11.+sin(t*1.9-d*2.-p.x*.014)*5.-6.*gust,sin(t*1.45-p.x*.017)*6.)+lag*vec2(.35,.1)); }
vec4 skirtAt(vec2 p){ vec2 q=skirtQ(p); vec2 v=vec2(q.x,min(q.y,S.y-1.)-600.)/vec2(1052.,900.); return textureLod(skirt,v,max(0.,log2(2.5/zoom)))*step(600.,q.y); }
vec4 sashAt(vec2 p){ float w=smoothstep(664.,1010.,p.y)*flow*wind; vec2 q=p-w*(vec2(sin(t*1.6-p.y*.013+(p.x>617.?.9:0.))*13.+sin(t*2.7-p.y*.024)*4.-8.*gust,0.)+lag*vec2(.5,0.));
  vec2 v=(q-vec2(530.,605.))/vec2(160.,420.); if(any(lessThan(v,vec2(0.)))||any(greaterThan(v,vec2(1.)))) return vec4(0.); return textureLod(sash,v,max(0.,log2(2.5/zoom))); }
vec2 bodyQ(vec2 p){ vec4 m=pick(cloth,p)*flow*wind; return p-coatD(p,min(m.r,1.),min(m.b,1.)); }
vec4 bodyAt(vec2 p){ vec2 q=flow>0.?bodyQ(p):p; q.y+=breath*smoothstep(860.,430.,p.y);
  q=mix(q,rot(q-ht,NECK,th),smoothstep(396.,350.,p.y)*.75*step(490.,p.x)*step(p.x,610.));
  q=rot(q,vec2(716.,640.),hand*pick(m2,q).b); q.x-=sin(t*.9-q.y*.006)*3.*wind*(1.-flow)*smoothstep(860.,1300.,q.y);
  vec4 c=pick(body,q)*within(q); c.rgb/=max(c.a,.001); return vec4(dye(c.rgb,q,pick(m3,q).rgb*vec3(0,0,1))*c.a,c.a); }
vec4 backAt(vec2 p){ vec2 q=hairQ(p); vec4 c=pick(back,q)*within(q); c.rgb/=max(c.a,.001); return vec4(dye(c.rgb,q,q.x>780.&&q.y>880.?vec3(0,0,1):vec3(1,0,0))*c.a,c.a); }
vec4 over(vec4 a,vec4 b){ return a+b*(1.-a.a); }
float shape(vec2 p){ vec2 q=hairQ(p); vec2 h=rot(flow>0.?bodyQ(p):p,vec2(716.,640.),hand*pick(m2,p).b); return max(pick(sil,q).r*within(q),max(pick(body,h).a,flow>0.&&p.y>590.?max(skirtAt(p).a,sashAt(p).a):0.)); }
void main(){ vec2 p=(vec2(gl_FragCoord.x,res.y-gl_FragCoord.y)-res*.5)/zoom+cam;
  if(p.x<-40.||p.y<-40.||p.x>S.x+40.||p.y>S.y) { O=vec4(0); return; }
  vec4 c=over(bodyAt(p),vec4(0));
  if(flow>0.&&p.y>590.&&c.a<.999){ vec4 k=skirtAt(p), a=sashAt(p); vec2 o=p+vec2(-7.,-9.);   // 外衣和腰带在裙子上投一点影子，飘起来才有前后
    k.rgb*=1.-.26*max(bodyAt(o).a,sashAt(o).a)*smoothstep(650.,700.,p.y); c=over(c,over(a,k)); }
  c=over(headAt(p),over(c,backAt(p)));
  if(c.a>.01&&rimK>0.) c.rgb+=rim*rimK*c.a*(1.-.5*(shape(p+vec2(7.,-6.))+shape(p+vec2(3.5,-3.))));
  O=c; }`
const EYES = [ // 每只眼睛：睫毛上沿 / 睫毛下沿 / 下眼睑，左眼、右眼
  [431, 489, [[431, 284], [438, 278], [443, 269], [449, 262], [456, 260], [465, 260.5], [473, 262.5], [480, 267], [485, 272], [489, 279]],
    [[431, 294], [437, 296], [443, 295], [446.5, 288], [450, 277.5], [455, 272], [462, 268.8], [470, 268.8], [476, 270.5], [481, 274.5], [485, 281], [489, 285]],
    [[431, 296], [440, 297], [449, 299.5], [458, 301], [465, 300.5], [473, 296.5], [483, 291.5], [486, 288], [489, 286]], [297, 287]],
  [530, 594, [[530, 252], [534, 246], [538, 240.5], [545, 233.5], [552, 230], [557, 228.5], [570, 228.5], [580, 231.5], [588, 237], [596, 242], [603, 243]],
    [[530, 256], [535, 254], [540, 248], [546, 243.5], [553, 239.8], [562, 238.2], [571, 239.5], [579, 243], [583, 247], [585.5, 252], [586, 258], [592, 252], [603, 247]],
    [[530, 257], [536, 256], [542, 260], [547, 267], [551, 270], [560, 269.5], [573, 269], [579, 266], [584, 260.5], [592, 254], [603, 248]], [259, 261]]]
const at = (c, x) => { let i = 1; while (i < c.length - 1 && x > c[i][0]) i++; const [a, b] = [c[i - 1], c[i]]; return a[1] + (b[1] - a[1]) * Math.max(0, Math.min(1, (x - a[0]) / (b[0] - a[0]))) }
const MOOD = { // 微笑、眯眼、挑眉、脸红、歪头、耳朵
  平静: [.55, 0, 0, 0, 0, 0], 开心: [1, .75, 1.5, .35, .035, .08], 好奇: [.4, 0, 3.4, 0, -.06, .14], 思考: [.1, 0, 1.6, 0, .05, -.04],
  惊讶: [.2, 0, 4.5, .1, -.02, .2], 得意: [1, .45, 2.4, .5, .055, .1], 委屈: [-.8, 0, -2.6, .3, .04, -.22], 坏笑: [1.1, .5, -1.6, .25, -.055, .05] }
const hex = (v, a = 1) => { const m = /^#?([0-9a-f]{6})$/i.exec(v || ''); if (!m) return [0, 0, 0, 0]; const n = parseInt(m[1], 16); return [(n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, a] }
const spring = (o, k, to, dt, f = 60, z = .7) => { const v = o['v' + k] || 0, x = o[k] || 0, a = (to - x) * f - v * 2 * z * Math.sqrt(f); o['v' + k] = v + a * dt; return o[k] = x + o['v' + k] * dt }
const ease = (o, k, to, dt, r = 8) => o[k] = (o[k] || 0) + (to - (o[k] || 0)) * (1 - Math.exp(-dt * r))

export class Girl {
  constructor(base = './girl/') {
    this.c = new OffscreenCanvas(8, 8); this.gl = this.c.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false }); if (!this.gl) throw new Error('这台电脑的浏览器没开显卡加速，画不出动漫角色')
    this.k = { blinkAt: 2, gx: 0, gy: 0, look: 0, hands: 0 }; this.ready = false; this.m = new OffscreenCanvas(640, 560); this.mc = this.m.getContext('2d')
    this.base = base; this.outfit = ''; this.worn = []; this.koi = 0; this.flow = 0; this.fetch(base, NAMES).then(a => this.init(a)).catch(e => this.error = e)
  }
  fetch(base, names) { return Promise.all(names.map(async n => { const r = await fetch(base + n + '.webp'); if (!r.ok) throw new Error('缺少角色图片 ' + n); return createImageBitmap(await r.blob(), { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }) })) }
  // 换衣服：'' 是原来的蓝裙子，'deep' / 'light' 是绿裙子，'koi' 是红白锦鲤，'koi_gold' 是淡黄锦鲤，'koi_song' 是红白锦鲤穿宋制长褙子，'koi_flow' 是同一身、衣服会飘（图在 girl_ 加造型名的文件夹）。新图到齐才换，中途不闪；取不到就留着原来那套
  wear(name) {
    if (name === this.outfit) return; this.outfit = name
    const got = OUTFITS[name] || [], n = [...new Set([...this.worn, ...got])].filter(k => got.includes(k) || !CLOTH.includes(k))   // 上一套换过、这一套没有的图，换回原来的
    Promise.all(n.map(k => this.fetch(name && got.includes(k) ? this.base.replace(/\/$/, '_' + name + '/') : this.base, [k]).then(a => a[0]))).then(a => {
      if (this.outfit === name) { const g = this.gl; this.worn = got; this.koi = name.startsWith('koi') ? 1 : 0; this.flow = got.includes('cloth') ? 1 : 0; if (!this.flow) this.bare(); g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); a.forEach((im, j) => { const i = UNIT(n[j]); g.activeTexture(g.TEXTURE0 + i); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, im); if (i < 3 || i === 11 || i === 12) g.generateMipmap(g.TEXTURE_2D) }) }
      a.forEach(im => im.close())
    }).catch(e => console.warn('这套衣服没取到，先穿原来的：' + e.message))
  }
  bare() { const g = this.gl; for (const n of CLOTH) { g.activeTexture(g.TEXTURE0 + UNIT(n)); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, 1, 1, 0, g.RGBA, g.UNSIGNED_BYTE, new Uint8Array(4)); if (n !== 'cloth') g.generateMipmap(g.TEXTURE_2D) } }   // 不会飘的造型不占显存
  init(images) {
    const g = this.gl, sh = (t, s) => { const x = g.createShader(t); g.shaderSource(x, s); g.compileShader(x); if (!g.getShaderParameter(x, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(x)); return x }
    const p = this.p = g.createProgram(); g.attachShader(p, sh(g.VERTEX_SHADER, VS)); g.attachShader(p, sh(g.FRAGMENT_SHADER, FS)); g.linkProgram(p); if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(p)); g.useProgram(p); g.bindVertexArray(g.createVertexArray())
    this.u = {}; for (let i = 0; i < g.getProgramParameter(p, g.ACTIVE_UNIFORMS); i++) { const n = g.getActiveUniform(p, i).name; this.u[n] = g.getUniformLocation(p, n) }
    const tex = (i, n, mip) => { g.activeTexture(g.TEXTURE0 + i); const t = g.createTexture(); g.bindTexture(g.TEXTURE_2D, t); for (const [k, v] of [[g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_MIN_FILTER, mip ? g.LINEAR_MIPMAP_LINEAR : g.LINEAR]]) g.texParameteri(g.TEXTURE_2D, k, v); g.uniform1i(this.u[n], i) }
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    images.forEach((im, i) => { tex(i, NAMES[i], i < 3); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, im); if (i < 3) g.generateMipmap(g.TEXTURE_2D); im.close() })
    CLOTH.forEach(n => tex(UNIT(n), n, n !== 'cloth')); this.bare(); tex(9, 'mouth', true); tex(10, 'lids'); g.getExtension('OES_texture_float_linear'); const n = 128, d = new Float32Array(n * 2 * 4)
    EYES.forEach(([a, b, T, U, L, C], r) => { for (let i = 0; i < n; i++) { const x = a + (b - a) * i / (n - 1); d.set([at(T, x), at(U, x), at(L, x), C[0] + (C[1] - C[0]) * i / (n - 1)], (r * n + i) * 4) } })
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA32F, n, 2, 0, g.RGBA, g.FLOAT, d); g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); this.ready = true
  }
  mouth(o, wide, round, smile, fang) {
    const c = this.mc; c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, 640, 560); c.setTransform(10, 0, 0, 10, 320, 280); c.lineCap = c.lineJoin = 'round'
    const hw = 13 + smile * 2.5 + wide * 4 - round * 6.5 + Math.min(o, .5) * 5, h = Math.max(0, o) * (21 + round * 3), lift = smile * 2.6 * (1 - round * .7), ink = '#4b2433'
    if (h < 1.6) { c.strokeStyle = ink; c.lineWidth = 1.25; c.beginPath(); c.moveTo(-hw * .8, -lift * .4); c.quadraticCurveTo(0, lift * 2.4 + h, hw * .8, -lift * .4); c.stroke(); if (fang && smile > .8) { c.fillStyle = '#fff'; c.lineWidth = .8; c.beginPath(); c.moveTo(hw * .3, lift * .75); c.lineTo(hw * .43, lift * .7 + 2.6); c.lineTo(hw * .56, lift * .42); c.fill(); c.stroke() } return }
    const top = -lift - round * h * .35, path = () => { c.beginPath(); c.moveTo(-hw, top * .6); c.quadraticCurveTo(0, top * .6 - 1.5 - round * 3, hw, top * .9); c.bezierCurveTo(hw * 1.05, h * .6, hw * .5, h, 0, h); c.bezierCurveTo(-hw * .55, h, -hw * .95, h * .5, -hw, top * .6); c.closePath() }
    c.save(); path(); c.fillStyle = '#b4566a'; c.fill(); c.clip()
    c.fillStyle = '#fb9a9e'; c.beginPath(); c.ellipse(1.5, h * 1.02, hw * .82, h * .72, 0, 0, 7); c.fill()
    if (h > 5) { c.fillStyle = '#fffafa'; c.beginPath(); c.moveTo(-hw, -9); c.lineTo(hw, -9); c.lineTo(hw, top * .9 + 1); c.quadraticCurveTo(0, top * .6 + Math.min(3.2, h * .22), -hw, top * .6 + .6); c.fill() }
    if (fang && h > 4 && round < .5) { c.fillStyle = '#fffafa'; c.beginPath(); c.moveTo(hw * .5, top - 1); c.lineTo(hw * .66, top + Math.min(5.4, h * .4)); c.lineTo(hw * .84, top - 1); c.fill() }
    c.restore(); path(); c.strokeStyle = ink; c.lineWidth = 1.15; c.stroke()
  }
  // look：{ outfit: '' | 'deep' | 'light' | 'koi' | 'koi_gold' | 'koi_song' | 'koi_flow', cloth: 衣服飘动幅度 0~1, hair, hairTip, eyes, dress } 颜色都是 '#rrggbb'，不写就是原色。view：{ x, y, zoom }
  draw(ctx, s, look = {}, view = {}) {
    if (this.error) throw this.error; if (!this.ready) return false
    this.wear(look.outfit || '')
    const g = this.gl, k = this.k, dt = s.dt, t = s.t, M = MOOD[s.emotion] || MOOD.平静, d = ctx.getTransform().a || 1, W = Math.max(2, Math.round(s.w * d)), H = Math.max(2, Math.round(s.h * d)), talk = s.mouth.open
    if (this.c.width !== W || this.c.height !== H) { this.c.width = W; this.c.height = H }
    const smile = ease(k, 'smile', M[0], dt), happy = ease(k, 'happy', M[1], dt, 6), brow = ease(k, 'brow', M[2] + talk * 1.2, dt, 9), blush = ease(k, 'blush', Math.max(M[3], look.blush || 0), dt, 3)
    // 眨眼、眼神
    if (t > k.blinkAt + .3) k.blinkAt = t + (Math.random() < .18 ? .12 : 1.8 + Math.random() * 3.6)
    const bt = t - k.blinkAt, bl = bt > 0 ? (bt < .07 ? bt / .07 : bt < .11 ? 1 : Math.max(0, 1 - (bt - .11) / .15)) : 0
    const grin = happy > .6 && talk < .25 && !s.listening ? 1 : 0; ease(k, 'grin', s.emotion === '开心' && grin ? 1 : 0, dt, 9)
    if (t > k.look) { k.look = t + .7 + Math.random() * 2.4; const idle = !s.listening && !talk; k.gx = (Math.random() - .5) * (idle ? 5 : 1.6); k.gy = (Math.random() - .5) * (idle ? 2.4 : 1) }
    const gx = ease(k, 'ex', s.thinking ? 4 : s.working && !talk ? 3.2 + Math.sin(t * 5) * .8 : k.gx, dt, 22), gy = ease(k, 'ey', s.thinking ? -3.4 : s.working && !talk ? 1.4 : k.gy, dt, 22)
    // 头：说话时跟着声音点，听的时候歪头
    const beat = ease(k, 'beat', talk, dt, 7), sway = Math.sin(t * .62) * .014 + Math.sin(t * .27 + 1) * .012
    const th = spring(k, 'th', sway + M[4] + (s.listening ? .055 : 0) + (s.thinking ? -.04 : 0) + beat * .035 * Math.sin(t * 2.3), dt, 45, .62)
    const tx = spring(k, 'tx', gx * 1.1 + Math.sin(t * .48) * 3.4 + (s.working && !talk ? 3 : 0), dt, 38, .8), ty = spring(k, 'ty', gy * .9 + Math.sin(t * .71) * 1.4 - beat * 3 + (s.listening ? 1.5 : 0), dt, 38, .8)
    const br = Math.sin(t * 1.55), hx = Math.sin(t * .5) * 2, hy = -br * 1.8 + beat * 3.2
    const lx = spring(k, 'lx', -th * 210 - hx, dt, 13, .28), ly = spring(k, 'ly', beat * 9 + br * 2, dt, 11, .3)
    if (s.listening !== k.was) { k.was = s.listening; k.vahoge = (k.vahoge || 0) + (s.listening ? -140 : 60); k.vear = (k.vear || 0) + 3 }
    const ah = spring(k, 'ahoge', -ly * .5 + Math.sin(t * 1.7) * 1.5, dt, 90, .14), ear = spring(k, 'ear', M[5] + (s.listening ? .13 : 0) + (Math.sin(t * .8) > .985 ? .12 : 0) + Math.sin(t * 1.3) * .018, dt, 120, .32)
    const hand = spring(k, 'hand', Math.sin(t * .9) * .025 + beat * .1 * Math.sin(t * 3.1) + (s.emotion === '开心' || s.emotion === '得意' ? .05 + Math.sin(t * 6) * .035 : 0), dt, 40, .6)
    const tail = spring(k, 'tail', Math.sin(t * 1.1) * .05 + (happy > .3 ? Math.sin(t * 4.2) * .06 : 0), dt, 30, .5)
    this.mouth(ease(k, 'mo', talk, dt, 30), ease(k, 'mw', s.mouth.wide, dt, 18), ease(k, 'mr', s.mouth.round, dt, 18), smile, look.fang !== false)
    // 取景：窄的画面看脸，宽的画面看半身
    const a = W / H, zf = Math.min(H / (a < 1 ? 560 : 800), W / 640), z = zf * (view.zoom || 1) * (1 + Math.sin(t * .21) * .008), cam = [view.x ?? (a < 1 ? 540 : 560), view.y ?? H / z / 2 + (a < 1 ? -45 : 0)]
    this.view = { z: z / d, cam, th, hx, hy, w: s.w, h: s.h }
    const v = { zoom: [z], cam, res: [W, H], t: [t], th: [th], ht: [hx, hy], turn: [tx, ty], lag: [lx, ly], gaze: [gx * .8, gy * .8], ear: [ear, ear], breath: [br * 1.8], hand: [hand], tail: [tail], blink: [Math.min(1, Math.max(bl, k.grin, happy * .28 * (1 - talk * .5), M[0] < 0 ? .14 : 0))], happy: [k.grin], brow: [brow], blush: [blush], ahoge: [ah], wind: [look.wind ?? 1], koi: [this.koi], flow: [this.flow * (look.cloth ?? 1)], gust: [Math.max(0, Math.sin(t * .43) * .6 + Math.sin(t * .97 + 2) * .4)], rimK: [look.rim ?? .42], rim: hex(look.rimColor || '#9fdcff').slice(0, 3), hairA: hex(look.hair), hairB: hex(look.hairTip || look.hair), eyeC: hex(look.eyes), dressC: hex(look.dress) }
    for (const n in v) if (this.u[n]) g[`uniform${v[n].length}fv`](this.u[n], v[n])
    g.activeTexture(g.TEXTURE9); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, this.m); g.generateMipmap(g.TEXTURE_2D)
    g.viewport(0, 0, W, H); g.drawArrays(g.TRIANGLES, 0, 3)
    ctx.drawImage(this.c, 0, 0, s.w, s.h); return true
  }
  // 在头上画东西：坐标用原画像素，跟着头一起动
  onHead(ctx, fn) {
    const v = this.view; if (!v) return; ctx.save(); ctx.translate(v.w / 2, v.h / 2); ctx.scale(v.z, v.z); ctx.translate(-v.cam[0] + v.hx, -v.cam[1] + v.hy)
    ctx.translate(548, 392); ctx.rotate(v.th); ctx.translate(-548, -392); fn(ctx); ctx.restore()
  }
}
