import * as THREE from 'three';

// Screen coordinates in the same logical pixels as the seven-lane cabinet.
// The sky, wavefront, hit lights and moving floor share one fullscreen pass.
const sky = `
  varying vec2 v;
  uniform vec4 rect;
  uniform vec2 focus;
  uniform float t, beat, drive, lanes[7];
  float line(float x, float w) {return w/(w+x*x);}
  float grid(float x) {
    float w=clamp(fwidth(x),.001,.49);
    return (1.-smoothstep(0.,w,abs(fract(x+.5)-.5)))*(1.-smoothstep(.1,.49,w));
  }
  void main() {
    vec2 p=rect.xy+v*rect.zw;
    vec2 q=p-focus;
    float d=length(q);
    vec3 cyan=vec3(.11,.85,1.);
    vec3 violet=vec3(.55,.23,1.);
    vec3 c=vec3(.018,.025,.086)+vec3(.04,.065,.15)*line(q.y,41000.);
    float wave=41.*sin(p.x*.008+t*.34)+19.*cos(p.x*.014-t*.2);
    float curtain=q.y-wave;
    float folds=.65+.2*cos(p.x*.073+t+wave*.12)+.15*sin(p.x*.19-t*.3);
    vec3 hue=mix(cyan,violet,.5+.48*sin(p.x*.011+t*.15));
    c+=hue*(.095*line(curtain,2500.)+.13*folds*line(curtain+52.,8500.)+.07*line(curtain,6.));
    float floorY=q.y-35.;
    float z=710./max(floorY,1.);
    float x=q.x*z/195.;
    float g=grid(x)+grid(z+t*.75);
    float f=smoothstep(0.,75.,floorY);
    c=mix(c,vec3(.027,.035,.115)+(.055+.095*g)*hue+
      (.15+beat*.12)*cyan*line(q.x,1800.)*(.7+.3*cos(z*17.)),f);
    float radius=125.+8.*sin(.6*t);
    c+=mix(violet,cyan,.55+.38*cos(q.x*.018))*
      ((.2+.09*drive+.18*beat)*line(d,9100.)+.085*line(d-radius,620.));
    c+=cyan*(.08+.17*beat)*line(q.y,2.)*line(q.x,11000.);
    c+=cyan*beat*.29*line(d-85.-(1.-beat)*118.,8.);
    // Keep the periphery visible in the portrait crop even when the core is out of view.
    vec2 pad=p-vec2(139.,423.);
    c+=cyan*(.11+.2*beat)*line(abs(pad.x)-113.,270.)*line(pad.y,20000.);
    if(abs(pad.x)<180.){
      for(int i=0;i<7;i++){
        float dx=pad.x-28.*(float(i)-3.);
        vec3 tint=mod(float(i),2.)<.5?cyan:vec3(1.,.21,.64);
        c+=lanes[i]*tint*(line(dx,180.)*line(pad.y,1700.)+.5*line(dx,3.)*line(pad.y,7200.));
      }
    }
    c+=.009*(fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5);
    gl_FragColor=vec4(c,1.);
  }
`;

// Faceted dichroic glass. Analytic studio strips and internal reflections keep
// highlights crisp without cubemaps, multisample refraction or a bloom chain.
const glass = `
  varying vec3 pos, bary;
  uniform float t, beat, drive;
  void main(){
    vec3 N=normalize(cross(dFdx(pos),dFdy(pos)));
    vec3 V=normalize(-pos);
    vec3 R=reflect(-V,N);
    vec3 T=refract(-V,N,.68);
    float rim=pow(1.-abs(dot(V,N)),2.);
    vec3 edge=bary/max(fwidth(bary),vec3(.00001));
    float bevel=1.-smoothstep(.0,1.05,min(edge.x,min(edge.y,edge.z)));
    float a=dot(R,vec3(.6,.78,-.16));
    float strip=pow(max(0.,1.-abs(a-.38)),12.);
    float vein=sin(dot(T,vec3(7.,11.,4.))+pos.y*.028+t*.42);
    vec3 blue=vec3(.05,.84,1.), hot=vec3(1.,.12,.74);
    vec3 c=mix(vec3(.032,.065,.27),vec3(.28,.07,.63),.5+.5*R.x);
    c+=blue*(.14+.43*smoothstep(-.64,.88,vein)+.28*rim);
    c+=hot*(.68+.22*drive)*smoothstep(.54,.94,-R.x);
    c+=mix(blue,vec3(1.),strip)*strip*.86;
    c+=vec3(.63,.96,1.)*(bevel*.55+beat*.18);
    gl_FragColor=vec4(c,1.);
  }
`;

function cutCrystal() {
  const vertices: number[] = [], edges: number[] = [];
  const sides = 6;
  const ring = (r: number, y: number, offset: number) =>
    Array.from({ length: sides }, (_, i) => {
      const a = i * Math.PI / 3 + offset;
      return new THREE.Vector3(r * Math.cos(a), y, r * Math.sin(a));
    });
  const rings = [ring(0, 91, 0), ring(42, 26, 0), ring(48, 8, .28),
    ring(44, -14, .28), ring(0, -89, 0)];
  function tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
    vertices.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    edges.push(1,0,0, 0,1,0, 0,0,1);
  }
  for (let r = 1; r < rings.length; r++) {
    const top = rings[r-1], bottom = rings[r];
    for (let i = 0; i < sides; i++) {
      const j = (i+1) % sides;
      if (r > 1) tri(top[i], top[j], bottom[i]);
      if (r < rings.length-1) tri(top[j], bottom[j], bottom[i]);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('corner', new THREE.Float32BufferAttribute(edges, 3));
  return geo;
}

const halo = `
  varying vec2 v;
  uniform float t, beat, drive, mode;
  void main(){
    vec2 p=(v-.5)*320.;
    float d=length(p);
    float a=atan(p.y,p.x)/6.2831853+.5;
    float phase=a+t*.025;
    vec3 tint=mix(vec3(.23,.9,1.),vec3(1.,.22,.72),smoothstep(.52,.96,sin(phase*12.566)));
    float r=mode<.5?122.:144.;
    float dr=abs(d-r);
    float aa=max(.33,fwidth(d));
    float rail=1.-smoothstep(.2,.2+aa,dr);
    float glow=16./(16.+dr*dr);
    float arc=smoothstep(.4,.44,fract(phase*5.));
    float ticks=1.-smoothstep(.055,.14,abs(fract(a*120.)-.5));
    float major=step(.8,fract(a*24.));
    float accent=1.-smoothstep(1.,1.+aa,abs(d-r+5.));
    float mark=ticks*(1.-smoothstep(1.+major*3.,2.+major*3.,abs(d-r-7.)));
    float light=mode<.5 ? mark*.55+arc*accent*.46 : arc*glow*.18;
    float streak=pow(.5+.5*cos(phase*18.85),20.);
    light+=(rail+.24*glow)*(.34+.45*arc+.64*streak+.24*beat+.14*drive);
    gl_FragColor=vec4(tint*light,1.);
  }
`;

export class PrismStage {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(2*Math.atan(258/620)*180/Math.PI,716/516,1,2000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sculpture = new THREE.Group();
  private readonly core = new THREE.Group();
  private readonly rings: THREE.Mesh[] = [];
  private readonly shards = new THREE.Group();
  private readonly u = {
    rect: { value: new THREE.Vector4(0,0,716,516) },
    focus: { value: new THREE.Vector2(550,236) },
    t: { value: 0 }, beat: { value: 0 }, drive: { value: 0 },
    lanes: { value: new Float32Array(7) },
    density: { value: 1 }
  };
  private last = -Infinity;
  private pending = false;
  private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
    this.camera.position.z = 620;
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2,2), new THREE.ShaderMaterial({
      uniforms: this.u, depthWrite: false, depthTest: false,
      vertexShader: `varying vec2 v; void main(){ v=vec2(uv.x,1.-uv.y); gl_Position=vec4(position.xy,1.,1.); }`,
      fragmentShader: sky
    }));
    backdrop.frustumCulled = false;
    backdrop.renderOrder = -10;
    this.scene.add(backdrop, this.sculpture);
    this.sculpture.add(this.core, this.shards);
    const gem = new THREE.Mesh(cutCrystal(), new THREE.ShaderMaterial({
      uniforms: this.u, side: THREE.DoubleSide,
      vertexShader: `attribute vec3 corner; varying vec3 bary,pos;
        void main(){ bary=corner; pos=(modelViewMatrix*vec4(position,1.)).xyz;
          gl_Position=projectionMatrix*vec4(pos,1.); }`,
      fragmentShader: glass
    }));
    this.core.add(gem);
    for (let i=0; i<9; i++) {
      const a = i * Math.PI * 2/9, s = .055 + (i%4)*.029;
      const shard = gem.clone();
      shard.scale.setScalar(s);
      shard.position.set(Math.cos(a)*106, Math.sin(a)*106, Math.sin(a*3)*37);
      shard.rotation.set(.28, a, a+.44);
      this.shards.add(shard);
    }
    for (let i=0; i<2; i++) {
      const rim = new THREE.Mesh(new THREE.PlaneGeometry(320,320), new THREE.ShaderMaterial({
        uniforms: { ...this.u, mode:{value:i} }, transparent:true, depthWrite:false,
        blending:THREE.AdditiveBlending,
        vertexShader: `varying vec2 v; void main(){v=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: halo
      }));
      this.rings.push(rim);
      this.sculpture.add(rim);
    }
    const dust = new THREE.BufferGeometry();
    const points = Array.from({length: 460*3}, (_,i) => {
      const x=Math.sin(i*17.447+5.77)*9538.8;
      return x-Math.floor(x);
    });
    dust.setAttribute('position', new THREE.Float32BufferAttribute(points,3));
    const motes = new THREE.Points(dust, new THREE.ShaderMaterial({
      uniforms:this.u, transparent:true, blending:THREE.AdditiveBlending, depthWrite:false,
      vertexShader:`uniform float t,beat,density,drive;
        varying float alpha;
        void main(){
          vec3 p=position;
          p.y=fract(p.y+t*(.009+.018*p.z));
          alpha=sin(3.14159*p.y)*(.22+.55*p.z);
          vec3 world=vec3(p.x*1300.-930.,p.y*790.-395.,p.z*445.-320.);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(world,1.);
          gl_PointSize=density*(1.2+3.2*p.z*p.z+beat+drive);
        }`,
      fragmentShader:`varying float alpha;
        void main(){
          vec2 q=abs(gl_PointCoord-.5);
          float s=max(0.,1.-(q.x+q.y)*2.);
          gl_FragColor=vec4(.38,.82,1.,s*alpha);
        }`
    }));
    motes.frustumCulled=false;
    this.scene.add(motes);
    this.resize(canvas.clientWidth || 716,canvas.clientHeight || 516);
  }

  resize(width: number, height: number) {
    if (this.disposed || width<=0 || height<=0) return;
    const portrait=window.matchMedia('(orientation: portrait)').matches;
    const scale=portrait ? Math.min(width/273,height/456) : Math.min(width/716,height/516);
    const w=width/scale, h=height/scale;
    const x=(portrait?136.5:358)-w/2, y=(portrait?262:258)-h/2;
    this.u.rect.value.set(x,y,w,h);
    const center=this.u.focus.value;
    center.set(portrait ? 139 : 550, portrait ? 83 : 236);
    this.sculpture.scale.setScalar(portrait ? .36 : 1);
    this.camera.setViewOffset(716,516,x+358-center.x,y+258-center.y,w,h);
    const ratio=Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(1450000/(width*height)));
    this.renderer.setSize(Math.round(width*ratio), Math.round(height*ratio), false);
    this.u.density.value=ratio*scale;
    this.last=-Infinity;
  }

  hit(lane: number, strength: number) {
    if (this.disposed || !Number.isInteger(lane) || lane<0 || lane>=7 || !Number.isFinite(strength)) return;
    const k=THREE.MathUtils.clamp(strength,0,1)*(this.reduced.matches ? .35 : 1);
    this.u.lanes.value[lane]=Math.max(this.u.lanes.value[lane],k);
    this.u.beat.value=Math.min(1, this.u.beat.value*.72+k*.86);
    this.pending=true;
  }

  frame(nowMs: number, playing: boolean, combo: number) {
    if (this.disposed || !Number.isFinite(nowMs)) return;
    const elapsed=nowMs-this.last;
    const reduced=this.reduced.matches;
    if (!this.pending && elapsed>=0 && elapsed<(reduced?65:playing?15:32)) return;
    const dt=elapsed>=0 && Number.isFinite(elapsed)?Math.min(.1,elapsed/1000):0;
    this.last=nowMs;
    const u=this.u;
    if (!this.pending) {
      u.beat.value*=Math.exp(-dt*6.5);
      for (let i=0;i<7;i++) u.lanes.value[i]*=Math.exp(-dt*9);
    }
    this.pending=false;
    u.drive.value+=(Math.min(1,Math.max(0,combo)/100)-u.drive.value)*(1-Math.exp(-dt*3));
    if (!reduced) u.t.value+=dt*(playing?1+.24*u.drive.value:.51);
    const t=u.t.value;
    this.core.rotation.set(.16*Math.cos(t*.36),.51+t*.39,.19+.085*Math.sin(t*.52));
    this.core.position.y=4*Math.sin(t*1.32);
    this.core.scale.setScalar(1+.044*u.beat.value);
    this.rings[0].rotation.set(.23+.14*Math.cos(t*.63),-.25,t*.054);
    this.rings[1].rotation.set(1.23+.09*Math.sin(t*.53),.37,-.48,'ZXY');
    this.shards.rotation.set(.3,.29*Math.sin(t*.3),-.12*t);
    this.shards.scale.setScalar(1+.08*u.beat.value);
    this.renderer.render(this.scene,this.camera);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed=true;
    const resources=new Set<THREE.BufferGeometry|THREE.Material>();
    this.scene.traverse(obj=>{
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
        resources.add(obj.geometry);
        resources.add(obj.material);
      }
    });
    resources.forEach(r=>r.dispose());
    this.scene.clear();
    this.renderer.dispose();
    // The host removes this canvas permanently on a skin switch.
    this.renderer.forceContextLoss();
  }
}
