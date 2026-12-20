/* Living photograph.
   The hero photo is drawn by a WebGL shader that animates it without repainting it:
   - clouds drift slowly and morph over a seamless 60 second loop
   - flowers sway in a travelling breeze, blossom trees shiver a little
   - the lake shimmers, and small "tip-tap" rings spread from random spots
   - scrolling dollies the camera forward: the foreground rushes past faster than the sky (depth parallax)
   uDusk grades the same photograph into a golden-hour / twilight version for the finale. */
(function () {
  'use strict';

  var VERT = 'attribute vec2 a;varying vec2 vUv;void main(){vUv=a*.5+.5;gl_Position=vec4(a,0.,1.);}';

  var FRAG = [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform sampler2D uTex;',
    'uniform vec2 uRes;uniform float uImgAsp,uTime,uDusk,uDolly;',
    'const float TAU=6.2831853;',

    'float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}',
    'float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);',
    ' return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}',
    'float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.03+vec2(17.1,9.2);a*=.5;}return s;}',

    /* image uv (y down) from screen uv, cover-fit */
    'vec2 coverUV(vec2 s){float sa=uRes.x/uRes.y;vec2 q=s-.5;',
    ' if(sa>uImgAsp)q.y*=uImgAsp/sa;else q.x*=sa/uImgAsp;',
    ' return vec2(q.x+.5,.5-q.y);}',

    'vec3 tex(vec2 uv){return texture2D(uTex,clamp(uv,vec2(.001),vec2(.999))).rgb;}',

    /* how "sky-like" (blue or white-grey, not green / pink / brown) a colour is */
    'float skyness(vec3 c){float lum=dot(c,vec3(.3,.59,.11));',
    ' float blue=smoothstep(-.02,.10,c.b-max(c.r*.96,c.g*.93));',
    ' float white=smoothstep(.55,.8,lum)*smoothstep(.20,.06,max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b)));',
    ' return clamp(max(blue,white),0.,1.);}',

    'float lakeMask(vec2 uv){',
    ' vec2 d=(uv-vec2(.52,.595))/vec2(.45,.135);',
    ' return 1.-smoothstep(.82,1.,length(d));}',

    /* expanding rings: tip-taps on the water */
    'vec3 taps(vec2 uv,float t){',
    ' float disp=0.,spec=0.;',
    ' for(int i=0;i<5;i++){',
    '  float fi=float(i);float per=6.5+fi*1.7;',
    '  float k=floor(t/per+fi*.37);float ph=fract(t/per+fi*.37);',
    '  vec2 c=vec2(.22+.60*hash(vec2(k,fi*3.1)),.52+.17*hash(vec2(k*1.7,fi*5.3)));',
    '  vec2 d=(uv-c)*vec2(1.,2.9);float r=length(d);',
    '  float R=ph*.075;float w=.0065;',
    '  float ring=exp(-pow((r-R)/w,2.));',
    '  float fade=(1.-ph)*smoothstep(0.,.05,ph);',
    '  float ring2=exp(-pow((r-R*.72)/w,2.))*.55;',
    '  disp+=(ring+ring2)*sin((r-R)*420.)*fade;spec+=(ring+ring2)*fade;',
    ' }',
    ' return vec3(disp,spec,0.);}',

    'void main(){',
    ' float t=uTime;float ph=t*TAU/60.;',
    ' vec2 s=vUv;',
    /* camera dolly: foreground zooms faster than the sky */
    ' float fgw=smoothstep(.48,1.,1.-s.y);',
    ' vec2 anc=vec2(.5,.56);',
    ' float zoom=1.+uDolly*(.10+.85*fgw);',
    ' vec2 sc=anc+(s-anc)/zoom;',
    ' vec2 uv=coverUV(sc);',

    ' vec3 base=tex(uv);',
    ' float sky0=skyness(base);',
    ' float hgt=smoothstep(.50,.14,uv.y);',

    /* clouds: slow drift + morph, looping every 60 s */
    ' float wind=sin(ph)*.030+sin(ph*2.+1.3)*.006;',
    ' vec2 warp=vec2(fbm(uv*vec2(3.2,5.)+vec2(sin(ph)*.9,cos(ph)*.5))-.5,fbm(uv*vec2(4.,3.)+vec2(5.2,cos(ph)*.8))-.5);',
    ' vec2 cd=vec2(wind*(.25+.75*hgt)+warp.x*.016,warp.y*.007)*hgt;',
    ' vec2 uvC=uv-cd*sky0;',
    ' float skyD=skyness(tex(uvC));',
    ' vec3 cSample=tex(uvC);',
    ' float cm=sky0*skyD;',
    ' vec3 col=mix(base,cSample,cm);',

    /* lake: gentle shimmer + tip-taps */
    ' float lm=lakeMask(uv)*(1.-smoothstep(.0,.3,(base.g-max(base.r,base.b))*3.));',
    ' vec2 lu=uv;',
    ' float rip=fbm(vec2(uv.x*55.,uv.y*260.+t*.45))-.5;',
    ' float rip2=fbm(vec2(uv.x*22.,uv.y*120.-t*.3+7.))-.5;',
    ' vec3 tp=taps(uv,t);',
    ' lu.x+=(rip*.0035+rip2*.0028)*lm;',
    ' lu.y+=(rip2*.0014+tp.x*.0016)*lm;',
    ' lu.x+=tp.x*.0010*lm;',
    ' vec3 wcol=tex(lu);',
    ' col=mix(col,wcol,lm);',
    ' float glint=pow(max(0.,noise(vec2(uv.x*120.,uv.y*420.+t*1.3))),16.)*lm;',
    ' col+=vec3(1.,.97,.9)*(glint*.22+tp.y*.16)*lm;',

    /* flowers + grass: breeze travelling across the meadow, trees shiver */
    ' float fg=smoothstep(.56,.80,uv.y)*(1.-lm);',
    ' float gust=sin(uv.x*3.2-t*.85)*.5+.5;',
    ' float sw=sin(t*1.25+uv.x*11.+uv.y*5.)*.6+sin(t*.8+uv.x*5.-uv.y*8.)*.4;',
    ' vec2 fd=vec2(sw*(.0014+.0020*gust),sin(t*1.7+uv.x*17.)*.0005)*fg*(.35+uv.y);',
    ' float pinkTree=smoothstep(.0,.12,base.r-base.g)*smoothstep(.62,.30,uv.y)*smoothstep(.20,.34,uv.y)*(1.-lm);',
    ' fd+=vec2(sin(t*1.1+uv.x*23.)*.0007+sin(t*.6+uv.y*30.)*.0004,sin(t*.9+uv.x*19.)*.0003)*pinkTree;',
    ' vec3 fcol=tex(uv-fd);',
    ' float fm=clamp(fg+pinkTree,0.,1.)*(1.-lm);',
    ' col=mix(col,fcol,fm);',

    /* golden hour / twilight grade for the finale */
    ' if(uDusk>.001){',
    '  float lum=dot(col,vec3(.3,.59,.11));',
    '  vec3 shadow=vec3(.10,.09,.34),mid=vec3(.80,.38,.52),hi=vec3(1.,.78,.58);',
    '  vec3 gm=mix(shadow,mid,smoothstep(0.,.55,lum));gm=mix(gm,hi,smoothstep(.5,1.,lum));',
    '  vec3 d=mix(col*vec3(.78,.55,.72),gm,.62);',
    '  d=mix(d,d*vec3(.45,.5,.95)+vec3(.02,.03,.12),smoothstep(.55,1.,s.y)*.55);',
    '  float skyW=sky0*smoothstep(.0,.6,1.-s.y);',
    '  vec3 top=vec3(.07,.10,.40),hor=vec3(.98,.58,.50);',
    '  vec3 sk=mix(top,hor,smoothstep(.05,.62,s.y));',
    '  d=mix(d,sk*(.55+.7*lum),skyW*.55);',
    '  vec2 sp=vec2(.74,.40);float sd=length((s-sp)*vec2(uRes.x/uRes.y,1.));',
    '  d+=vec3(1.,.62,.36)*.55/(1.+sd*sd*18.)*smoothstep(.25,.0,s.y-.2);',
    '  vec2 sg=floor(s*vec2(260.,150.));float st=step(.9965,hash(sg))*(.5+.5*sin(t*2.+hash(sg+4.)*30.));',
    '  d+=vec3(st)*smoothstep(.40,.05,s.y)*sky0*.9;',
    '  col=mix(col,d,uDusk);',
    ' }',

    /* soft finish */
    ' float v=length(vUv-.5);col*=1.-.22*v*v*2.;',
    ' col=(col-.5)*1.04+.5;',
    ' gl_FragColor=vec4(col,1.);}'
  ].join('\n');

  function compile(gl, type, src) {
    var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(s)); return null; }
    return s;
  }

  var imgPromise = null;
  function loadImage(src) {
    if (!imgPromise) imgPromise = new Promise(function (res, rej) {
      var im = new Image(); im.onload = function () { res(im); }; im.onerror = rej; im.src = src;
    });
    return imgPromise;
  }

  function create(canvas, dusk, src) {
    var gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    var vs = compile(gl, gl.VERTEX_SHADER, VERT), fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    var pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(pr)); return null; }
    gl.useProgram(pr);
    var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    var U = {};
    ['uTex', 'uRes', 'uImgAsp', 'uTime', 'uDusk', 'uDolly'].forEach(function (n) { U[n] = gl.getUniformLocation(pr, n); });
    var ready = false, aspect = 16 / 9;
    canvas.style.opacity = 0;

    loadImage(src).then(function (im) {
      var tx = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tx);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, im);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      aspect = im.naturalWidth / im.naturalHeight; ready = true;
      canvas.style.transition = 'opacity .6s'; canvas.style.opacity = 1;
    }).catch(function () { });

    return {
      resize: function (w, h, d) {
        d = d || 1;
        canvas.width = Math.max(2, Math.round(w * d)); canvas.height = Math.max(2, Math.round(h * d));
        gl.viewport(0, 0, canvas.width, canvas.height);
      },
      draw: function (t, dolly) {
        if (!ready) return;
        gl.uniform1i(U.uTex, 0);
        gl.uniform2f(U.uRes, canvas.width, canvas.height);
        gl.uniform1f(U.uImgAsp, aspect);
        gl.uniform1f(U.uTime, t); gl.uniform1f(U.uDusk, dusk); gl.uniform1f(U.uDolly, dolly || 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    };
  }
  window.HanamiGL = { create: create };
})();
