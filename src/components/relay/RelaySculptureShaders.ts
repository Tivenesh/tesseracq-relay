// Original local glass concept shader, ported to WebGL2 without a rendering library.
export const SCULPTURE_VERTEX = `#version 300 es
precision highp float;
in vec3 position;
in vec3 normal;
in vec2 uv;
in float ao;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;
out vec3 n, eye;
out vec2 q;
out float occ;
void main() {
  vec4 v = modelViewMatrix * vec4(position, 1.);
  eye = -v.xyz; n = normalMatrix * normal; q = uv; occ = ao;
  gl_Position = projectionMatrix * v;
}`;

export const SCULPTURE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 n, eye;
in vec2 q;
in float occ;
uniform float time, pct;
uniform vec3 to;
out vec4 outColor;

float sat(float x){return clamp(x,0.,1.);}
float soft(float x,float w){return exp(-x*x/(w*w));}
float wrap(float x){return abs(fract(x+.5)-.5);}
float glint(vec3 r,vec3 d,float k){return pow(sat(dot(r,normalize(d))),k);}
float stripe(float x,float w){return 1.-smoothstep(w*.75,w+fwidth(x)*.52,x);}
vec3 sky(vec3 r){
float x=r.x,y=r.y,z=r.z;
float l=y+.24*x-.22*z;
vec3 env=vec3(.021,.026,.039);
env+=vec3(.13,.19,.34)*soft(l-.2,.56);
env+=vec3(.54,.67,.86)*soft(l-.69,.18);
env+=vec3(1.45,1.49,1.5)*soft(l-.63,.052);
env+=vec3(.56,.56,.63)*soft(l-.43,.017);
env+=vec3(.22,.3,.47)*soft(x-.46*y-.72,.14);
env+=vec3(.58,.68,1.22)*soft(x-.46*y-.7,.032);
env+=vec3(.15,.12,.29)*soft(x-.46*y-.88,.072);
env+=vec3(.23,.25,.35)*soft(l+.76,.17);
env+=vec3(.94,1.,1.09)*soft(l+.81,.021);
env+=vec3(.68,.91,1.46)*glint(r,vec3(-.95,.04,-.35),12.);
env+=vec3(.91,.73,1.15)*glint(r,vec3(.72,-.39,.43),29.);
env+=vec3(.81,1.,.5)*glint(r,vec3(-.69,-.44,.31),23.);
return env;}
void main(){
vec3 V=normalize(eye),N=normalize(n);vec3 tang=normalize(cross(dFdy(eye)*dFdx(q.x)-dFdx(eye)*dFdy(q.x),N));
float u=q.x,v=q.y,PI=3.14159265;
float ang=6.2831853*v;
float side=abs(cos(ang));
float band=abs(fract(v*2.+.5)-.5);
float longitudinal=wrap(3.*u+.04);
float ribzone=1.-smoothstep(.21,.222,longitudinal);
float grooves=u*234.;
float rib=fract(grooves);
float bevel=clamp((rib-.5)*1.7,-.65,.65)*smoothstep(.24,.48,abs(rib-.5));
float detail=1.-smoothstep(.3,1.6,fwidth(grooves));
float face=smoothstep(.69,.76,side);
float comb=ribzone*(1.-face*.75);
N=normalize(N+tang*bevel*comb*.78*detail);
vec3 R=reflect(-V,N);
float f=pow(1.-sat(dot(V,N)),3.);
vec3 light=sky(R);
float b=sat(dot(N,normalize(vec3(-.48,.85,.46))));
vec3 steel=mix(vec3(.13,.15,.192),vec3(.48,.58,.72),.4+.6*b);
vec3 col=light*(steel+f*.74)+vec3(.012,.016,.026)*b;
col*=1.-.78*comb*detail*(1.-smoothstep(.03,.14,abs(rib-.5)<.5?min(rib,1.-rib):0.));
col+=light*.13*comb*soft(rib-.158,.074)*detail;
float rail=wrap(v*2.);
float rim=soft(rail-.184,.013)+soft(rail-.202,.004);
col+=light*rim*.61;
float rg=wrap(v*46.);
col*=1.-.23*(1.-smoothstep(.03,.2,rg))*face;
col+=vec3(.08,.095,.13)*f;
float seam=wrap(u*12.+.35);
col*=.22+.78*smoothstep(.005,.015,seam);
float lane=abs(rail-.113);
float trace=stripe(lane,.014)+.56*stripe(abs(rail-.156),.0032);
float deep=1.-smoothstep(.02,.052,lane);
col*=1.-.82*deep;
float p=wrap(u-time-.028);
float spark=soft(p,.029);
vec3 flux=mix(vec3(.73,1.,.015),to,smoothstep(.03,.95,pct));
float voltage=.36+.51*pow(.5+.5*cos(18.849556*u-6.283185*time),2.)+spark;
float rings=1.-smoothstep(.016,.027,wrap(u*3.-.72));
col+=flux*voltage*(trace*1.64+soft(lane,.052)*.23+soft(lane,.16)*.061);
col+=flux*(rings*(.36+.82*face)+spark*.28)*(.69+.52*b);
col+=vec3(.96,1.,.68)*spark*trace*.82;
col+=flux*(1.-smoothstep(.022,.065,wrap(u*3.-.72)))*.061;
col+=((.5-fract(sin(dot(gl_FragCoord.xy,vec2(73.17,19.62)))*7123.22))*.017);
col*=mix(occ,1.,trace*.29);
col=pow(max(vec3(0.),col),vec3(.70));
col=mix(col,col/(.7+.33*col),.38);
outColor=vec4(col,1.);}`;
