'use strict';

// Keep a single monochrome grain field in crop coordinates. Mip levels filter
// the same grains when zooming out, independently of the photo's JPEG levels.
const filmPreview=(()=>{
  const canvas=document.getElementById('grainView');
  let renderer,disabled=false;
  function fallback(){
    disabled=true;
    canvas.hidden=true;
    renderer=null;
  }
  canvas.addEventListener('webglcontextlost',()=>{
    fallback();
    if(frame?.grain)requestPaint();
  });
  function available(){
    if(!disabled&&!renderer){
      try{renderer=createRenderer()}
      catch{fallback()}
    }
    return !!renderer;
  }
  function draw(target,w,h,left,top,stage){
    if(!target?.grain||!renderer){canvas.hidden=true;return}
    try{
      // Align the buffer to the photo's pixel grid, including fractional OS
      // scaling. Even at 12x, only draw the part intersecting the stage.
      const dpr=devicePixelRatio;
      const x=Math.max(0,Math.floor(((w-stage.clientWidth)/2-left)*dpr));
      const y=Math.max(0,Math.floor(((h-stage.clientHeight)/2-top)*dpr));
      const width=Math.round(w*dpr),height=Math.round(h*dpr);
      const cw=Math.min(width-x,Math.ceil(stage.clientWidth*dpr)+2);
      const ch=Math.min(height-y,Math.ceil(stage.clientHeight*dpr)+2);
      if(cw<1||ch<1){canvas.hidden=true;return}
      if(canvas.width!==cw)canvas.width=cw;
      if(canvas.height!==ch)canvas.height=ch;
      Object.assign(canvas.style,{left:x/dpr+'px',top:y/dpr+'px',width:cw/dpr+'px',height:ch/dpr+'px'});
      renderer.draw(target,x,y,width,height);
      canvas.hidden=false;
    }catch{
      // Re-render with the native grain path on unsupported hardware.
      fallback();requestPaint();
    }
  }
  function createRenderer(){
    const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false});
    if(!gl)throw Error('WebGL 2');
    const maxSide=Math.min(8192,gl.getParameter(gl.MAX_TEXTURE_SIZE));
    function program(fragment){
      const result=gl.createProgram();
      function attach(type,source){
        const shader=gl.createShader(type);
        gl.shaderSource(shader,'#version 300 es\nprecision highp float;\nprecision highp int;\n'+source);
        gl.compileShader(shader);
        gl.attachShader(result,shader);
        gl.deleteShader(shader);
      }
      attach(gl.VERTEX_SHADER,`
        out vec2 uv;
        void main(){
          vec2 pos=vec2(gl_VertexID==1?2:0, gl_VertexID==2?2:0);
          uv=vec2(pos.x,1.-pos.y);
          gl_Position=vec4(pos*2.-1.,0.,1.);
        }`);
      attach(gl.FRAGMENT_SHADER,fragment);
      gl.linkProgram(result);
      if(!gl.getProgramParameter(result,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(result));
      return result;
    }
    // Same seed, distribution and scale as Grain::sample in photo.rs.
    const generate=program(`
      uniform vec3 settings;
      out float value;
      float randomGrain(uvec2 p){
        uint n=(p.x*0x9e3779b9u)^(p.y*0x85ebca6bu)^8129u;
        n=(n^(n>>16u))*0x7feb352du;
        n=(n^(n>>15u))*0x846ca68bu;
        n^=n>>16u;
        uvec4 bytes=(uvec4(n)>>uvec4(0,8,16,24))&255u;
        return (dot(vec4(bytes),vec4(1.))-510.)*.001;
      }
      float field(vec2 p){
        uvec2 i=uvec2(p);
        vec2 t=fract(p),norm=(1.-t)*(1.-t)+t*t;
        float a=mix(randomGrain(i),randomGrain(i+uvec2(1,0)),t.x);
        float b=mix(randomGrain(i+uvec2(0,1)),randomGrain(i+uvec2(1,1)),t.x);
        return mix(a,b,t.y)*inversesqrt(norm.x*norm.y);
      }
      void main(){
        vec2 p=floor(gl_FragCoord.xy),q=p*settings.x;
        float coarse=settings.y;
        float noise=randomGrain(uvec2(p))*sqrt(1.-coarse*coarse);
        if(coarse>0.)noise+=field(q+vec2(137.,271.))*coarse;
        if(settings.z>0.)noise*=1.+settings.z*clamp(field(q*.36)*4.,-.9,1.8);
        value=(128.+noise*100.)/255.;
      }`);
    const compose=program(`
      in vec2 uv;
      uniform highp sampler2D photo,grain;
      uniform vec4 region;
      uniform float strength,fine;
      out vec4 color;
      // Bilinear sampling otherwise makes fine grains pulse at fractional
      // zoom ratios. Normalize only the uncorrelated part of the signal.
      float sampleLevel(vec2 p,int level){
        vec2 t=fract(p*vec2(textureSize(grain,level))-.5);
        vec2 norm=(1.-t)*(1.-t)+t*t;
        float weight=mix(1.,inversesqrt(norm.x*norm.y),fine);
        return (textureLod(grain,p,float(level)).r*255.-128.)*weight;
      }
      void main(){
        vec2 p=region.xy+uv*region.zw;
        float lod=max(0.,log2(dFdx(p.x)*float(textureSize(grain,0).x)));
        int level=int(lod);
        float noise=sampleLevel(p,level);
        if(fract(lod)>0.)noise=mix(noise,sampleLevel(p,level+1),fract(lod));
        // Recover some fine texture when many source pixels share one display pixel.
        noise*=mix(1.,min(2.,exp2(lod*.5)),fine);
        color=vec4(texture(photo,uv).rgb+noise*strength/25500.,1.);
      }`);
    gl.disable(gl.DITHER);
    const buffer=gl.createFramebuffer();
    const base=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,base);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.useProgram(compose);
    gl.uniform1i(gl.getUniformLocation(compose,'grain'),1);
    const settings=gl.getUniformLocation(generate,'settings');
    const region=gl.getUniformLocation(compose,'region');
    const strength=gl.getUniformLocation(compose,'strength');
    const fine=gl.getUniformLocation(compose,'fine');
    const tile=surface(1,1),ctx=tile.getContext('2d',{alpha:false});
    let field,key,lastTile;
    function release(){
      if(!field)return;
      gl.bindFramebuffer(gl.FRAMEBUFFER,buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,null,0);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.deleteTexture(field);field=null;key=null;
      lastTile=null;
      tile.width=tile.height=canvas.width=canvas.height=1;
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    }
    function update(target,size,rough){
      const ratio=Math.min(1,maxSide/Math.max(target.width,target.height));
      const w=Math.max(1,Math.round(target.width*ratio)),h=Math.max(1,Math.round(target.height*ratio));
      const resize=key?.w!==w||key.h!==h;
      if(!resize&&size===key.size&&rough===key.rough)return;
      gl.activeTexture(gl.TEXTURE1);
      if(!field){
        field=gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D,field);
        for(const axis of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])
          gl.texParameteri(gl.TEXTURE_2D,axis,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      }
      if(resize)gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,w,h,0,gl.RED,gl.UNSIGNED_BYTE,null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,field,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Filmkorn');
      gl.viewport(0,0,w,h);
      gl.useProgram(generate);
      gl.uniform3f(settings,1/Math.max(1.05,Math.max(w,h)/2400*(1+5*size)),size**.38,rough);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.activeTexture(gl.TEXTURE0);
      key={w,h,size,rough};
    }
    function draw(target,x,y,w,h){
      const edit=target.grain,size=limit(edit.grain_size/100);
      update(target,size,limit(edit.grain_roughness/100));
      const cw=canvas.width,ch=canvas.height;
      if(tile.width!==cw)tile.width=cw;
      if(tile.height!==ch)tile.height=ch;
      const source=$('#detailPhoto')||$('#photo');
      const rect=[x,y,w,h,cw,ch].join('/');
      if(lastTile?.source!==source||lastTile.target!==target||lastTile.rect!==rect){
        ctx.drawImage(source,-x,-y,w,h);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,tile);
        lastTile={source,target,rect};
      }
      gl.viewport(0,0,cw,ch);
      gl.useProgram(compose);
      gl.uniform4f(region,x/w,y/h,cw/w,ch/h);
      gl.uniform1f(strength,edit.grain*(1+.6*size));
      gl.uniform1f(fine,1-size**.76);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    return {draw,release};
  }
  return {available,draw,hide(){canvas.hidden=true},release(){canvas.hidden=true;renderer?.release()}};
})();
