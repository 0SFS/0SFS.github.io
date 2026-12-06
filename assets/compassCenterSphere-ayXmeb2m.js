import{Q as e,X as t,Z as n}from"./catalogue-DEw_UjUb.js";import{i as r,o as i}from"./math.vector-cmnMnUM-.js";import{n as a}from"./math.color-B_LYgpDI.js";import{o,t as s}from"./mesh-BUDtdQ53.js";import{t as c}from"./shaderMaterial-CAgU6Fh_.js";import{t as l}from"./shaderLanguage-CsgORKnQ.js";var u=.22,d=[253/255,230/255,138/255],f=`
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 view;
uniform mat4 projection;
uniform vec2 radiusClip;
uniform vec4 fossPaniniShape;
uniform vec4 fossPaniniPlane;
varying vec2 vUV;
${t}
void main(void) {
  vec3 centre = (view * vec4(world[3].xyz, 1.0)).xyz;
  float depth = length(centre);
  float radius = radiusClip.y * depth / projection[1][1];
  vec4 clip = fossPanini(projection * vec4(centre * max(0.0, 1.0 - radius / depth), 1.0), fossPaniniShape, fossPaniniPlane);
  clip.xy += position.xy * radiusClip * clip.w;
  vUV = position.xy;
  gl_Position = clip;
}
`,p=`
precision highp float;
varying vec2 vUV;
uniform vec4 color;
uniform float edge;
void main(void) {
  float d2 = dot(vUV, vUV);
  float d = sqrt(d2);
  float cover = clamp((1.0 - d) / edge, 0.0, 1.0);
  vec3 n = vec3(vUV, sqrt(max(0.0, 1.0 - d2)));
  float diffuse = max(dot(n, vec3(-0.4472, 0.5466, 0.7079)), 0.0);
  float shine = pow(max(dot(n, vec3(-0.2425, 0.2964, 0.9238)), 0.0), 24.0);
  vec3 rgb = color.rgb * (0.75 + 0.25 * diffuse) + vec3(0.8 * shine);
  gl_FragColor = vec4(rgb, min(1.0, color.a * cover * (0.8 + 0.6 * smoothstep(0.85, 1.0, d) + shine)));
}
`,m=`
attribute position : vec3<f32>;
uniform world : mat4x4<f32>;
uniform view : mat4x4<f32>;
uniform projection : mat4x4<f32>;
uniform radiusClip : vec2<f32>;
uniform fossPaniniShape : vec4<f32>;
uniform fossPaniniPlane : vec4<f32>;
varying vUV : vec2<f32>;

${n}

@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  let centre = (uniforms.view * vec4<f32>(uniforms.world[3].xyz, 1.0)).xyz;
  let depth = length(centre);
  let radius = uniforms.radiusClip.y * depth / uniforms.projection[1][1];
  var clip = fossPanini(uniforms.projection * vec4<f32>(centre * max(0.0, 1.0 - radius / depth), 1.0), uniforms.fossPaniniShape, uniforms.fossPaniniPlane);
  clip = vec4<f32>(clip.xy + vertexInputs.position.xy * uniforms.radiusClip * clip.w, clip.zw);
  vertexOutputs.vUV = vertexInputs.position.xy;
  vertexOutputs.position = clip;
}
`,h=`
varying vUV : vec2<f32>;
uniform color : vec4<f32>;
uniform edge : f32;

@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let d2 = dot(input.vUV, input.vUV);
  let d = sqrt(d2);
  let cover = clamp((1.0 - d) / uniforms.edge, 0.0, 1.0);
  let n = vec3<f32>(input.vUV, sqrt(max(0.0, 1.0 - d2)));
  let diffuse = max(dot(n, vec3<f32>(-0.4472, 0.5466, 0.7079)), 0.0);
  let shine = pow(max(dot(n, vec3<f32>(-0.2425, 0.2964, 0.9238)), 0.0), 24.0);
  let rgb = uniforms.color.rgb * (0.75 + 0.25 * diffuse) + vec3<f32>(0.8 * shine);
  fragmentOutputs.color = vec4<f32>(rgb, min(1.0, uniforms.color.a * cover * (0.8 + 0.6 * smoothstep(0.85, 1.0, d) + shine)));
}
`;function g(t,n){let g=t.getEngine().isWebGPU,_=new c(`compass-center-sphere`,t,g?{vertexSource:m,fragmentSource:h}:{vertexSource:f,fragmentSource:p},{attributes:[`position`],uniforms:[`world`,`view`,`projection`,`radiusClip`,`fossPaniniShape`,`fossPaniniPlane`,`color`,`edge`],needAlphaBlending:!0,shaderLanguage:g?l.WGSL:l.GLSL});_.backFaceCulling=!1,_.disableDepthWrite=!0;let v=new s(`compass-center-sphere`,t),y=new o;y.positions=[-1,-1,0,1,-1,0,1,1,0,-1,1,0],y.indices=[0,1,2,0,2,3],y.applyToMesh(v),v.material=_,v.isPickable=!1,v.alwaysSelectAsActiveMesh=!0,v.doNotSyncBoundingInfo=!0,v.setEnabled(!1),_.forceCompilationAsync(v).catch(()=>{});let b=new r,x=new i,S=new i,C=new a(d[0],d[1],d[2],0),w=!1;function T(){v.isEnabled()&&v.setEnabled(!1)}return{show(r,i){if(w)return;let a=t.activeCamera,o=u*Math.max(0,Math.min(1,i)),s=n.clientWidth*(a?.viewport.width??1),c=n.clientHeight*(a?.viewport.height??1);if(!r||!a||!(o>0)||!(s>0)||!(c>0)||![r.x,r.y,r.z].every(Number.isFinite)){T();return}v.position.equals(r)||v.position.copyFrom(r),b.set(52/s,52/c),_.setVector2(`radiusClip`,b);let l=e(t);_.setVector4(`fossPaniniShape`,x.set(l.shape[0],l.shape[1],l.shape[2],l.shape[3])),_.setVector4(`fossPaniniPlane`,S.set(l.plane[0],l.plane[1],l.plane[2],l.plane[3])),_.setFloat(`edge`,1/(26*(t.getEngine().getRenderHeight()/n.clientHeight||1))),C.a=o,_.setColor4(`color`,C),v.isEnabled()||v.setEnabled(!0)},dispose(){w||(w=!0,v.dispose(),_.dispose())}}}export{g as createCompassCenterSphere};