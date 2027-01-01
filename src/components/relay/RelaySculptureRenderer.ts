import { SCULPTURE_FRAGMENT, SCULPTURE_VERTEX } from './RelaySculptureShaders';

const TAU = Math.PI * 2;
const STRIDE = 9;
const SEGMENTS = 540;
const SIDES = 64;

/** The same twisted, rounded rectangular trefoil used by relay-island.html. */
export function makeRelayGeometry() {
  const vertices = new Float32Array((SEGMENTS + 1) * (SIDES + 1) * STRIDE);
  const indices = new Uint16Array(SEGMENTS * SIDES * 6);
  const centers = new Float64Array(SEGMENTS * 3);
  const center = (t: number): [number, number, number] => [
    (Math.sin(t) + 2 * Math.sin(2 * t)) * 1.1,
    Math.cos(t) - 2 * Math.cos(2 * t),
    -1.09 * Math.sin(3 * t),
  ];
  const edge = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), .53);
  for (let i = 0; i < SEGMENTS; i++) centers.set(center(TAU * i / SEGMENTS), i * 3);
  let index = 0;
  for (let i = 0; i <= SEGMENTS; i++) {
    const u = i / SEGMENTS, t = u * TAU;
    const c = center(t), before = center(t - .0001), after = center(t + .0001);
    const a = after.map((x, k) => x - before[k]);
    const length = Math.hypot(...a);
    const [ax, ay, az] = a.map(x => x / length);
    const rightLength = Math.hypot(ax, ay);
    const bx = -ay / rightLength, by = ax / rightLength;
    const twist = .57 * Math.sin(t * 3 - .2) + .24;
    const ct = Math.cos(twist), st = Math.sin(twist);
    const rx = bx * ct - az * by * st;
    const ry = by * ct + az * bx * st;
    const rz = (ax * by - ay * bx) * st;
    const ux = ay * rz - az * ry, uy = az * rx - ax * rz, uz = ax * ry - ay * rx;
    for (let j = 0; j <= SIDES; j++) {
      const v = j / SIDES, angle = v * TAU;
      const r = .684 * edge(Math.cos(angle)), s = .528 * edge(Math.sin(angle));
      const x = c[0] + rx * r + ux * s, y = c[1] + ry * r + uy * s, z = c[2] + rz * r + uz * s;
      let ao = 1;
      for (let k = 0; k < SEGMENTS; k += 9) {
        const gap = Math.abs(i - k);
        if (gap < 42 || gap > SEGMENTS - 42) continue;
        const d = Math.hypot(centers[k * 3] - x, centers[k * 3 + 1] - y, centers[k * 3 + 2] - z);
        ao = Math.min(ao, .18 + .82 * Math.min(1, Math.max(0, (d - .45) / 1.67)));
      }
      const id = i * (SIDES + 1) + j;
      vertices.set([x, y, z, 0, 0, 0, u, v, ao], id * STRIDE);
      if (i < SEGMENTS && j < SIDES) {
        indices.set([id, id + 1, id + SIDES + 1, id + 1, id + SIDES + 2, id + SIDES + 1], index);
        index += 6;
      }
    }
  }
  // Area-weighted smooth normals, including the two periodic mesh seams.
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * STRIDE, b = indices[i + 1] * STRIDE, c = indices[i + 2] * STRIDE;
    const abx = vertices[b] - vertices[a], aby = vertices[b + 1] - vertices[a + 1], abz = vertices[b + 2] - vertices[a + 2];
    const acx = vertices[c] - vertices[a], acy = vertices[c + 1] - vertices[a + 1], acz = vertices[c + 2] - vertices[a + 2];
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    for (const offset of [a, b, c]) {
      vertices[offset + 3] += nx; vertices[offset + 4] += ny; vertices[offset + 5] += nz;
    }
  }
  for (let i = 0; i < vertices.length; i += STRIDE) {
    const length = Math.hypot(vertices[i + 3], vertices[i + 4], vertices[i + 5]) || 1;
    for (let k = 3; k < 6; k++) vertices[i + k] /= length;
  }
  const blend = (a: number, b: number) => {
    a *= STRIDE; b *= STRIDE;
    const x = vertices[a + 3] + vertices[b + 3], y = vertices[a + 4] + vertices[b + 4], z = vertices[a + 5] + vertices[b + 5];
    const length = Math.hypot(x, y, z) || 1;
    for (const offset of [a, b]) vertices.set([x / length, y / length, z / length], offset + 3);
  };
  for (let i = 0; i <= SEGMENTS; i++) blend(i * (SIDES + 1), i * (SIDES + 1) + SIDES);
  for (let j = 0; j <= SIDES; j++) blend(j, SEGMENTS * (SIDES + 1) + j);
  return { vertices, indices };
}

export interface SculptureFrame {
  phase: number;
  progress: number;
  rotationX: number;
  rotationY: number;
  color: readonly [number, number, number];
  width: number;
  height: number;
}

export interface SculptureRenderer {
  draw(frame: SculptureFrame): void;
  snapshot(): string;
  dispose(): void;
}

/** Buffers exist only while the owning view is animating or being manipulated. */
export function createSculptureRenderer(canvas: HTMLCanvasElement): SculptureRenderer | null {
  if (typeof window.WebGL2RenderingContext === 'undefined') return null;
  let gl: WebGL2RenderingContext | null;
  try {
    gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: false });
  } catch { return null; }
  if (!gl) return null;
  const context = gl;
  const shaders: WebGLShader[] = [];
  const buffers: WebGLBuffer[] = [];
  let program: WebGLProgram | null = null, vao: WebGLVertexArrayObject | null = null, disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const buffer of buffers) context.deleteBuffer(buffer);
    for (const shader of shaders) context.deleteShader(shader);
    if (vao) context.deleteVertexArray(vao);
    if (program) context.deleteProgram(program);
    context.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.width = canvas.height = 1;
  };
  try {
    const compile = (type: number, source: string) => {
      const shader = context.createShader(type);
      if (!shader) throw new Error('Shader unavailable');
      shaders.push(shader);
      context.shaderSource(shader, source); context.compileShader(shader);
      if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) throw new Error('Shader compilation failed');
      return shader;
    };
    program = context.createProgram();
    if (!program) throw new Error('Program unavailable');
    context.attachShader(program, compile(context.VERTEX_SHADER, SCULPTURE_VERTEX));
    context.attachShader(program, compile(context.FRAGMENT_SHADER, SCULPTURE_FRAGMENT));
    context.linkProgram(program);
    if (!context.getProgramParameter(program, context.LINK_STATUS)) throw new Error('Shader link failed');
    context.useProgram(program);
    vao = context.createVertexArray();
    if (!vao) throw new Error('Vertex array unavailable');
    context.bindVertexArray(vao);
    const { vertices, indices } = makeRelayGeometry();
    const upload = (target: number, data: Float32Array | Uint16Array) => {
      const buffer = context.createBuffer();
      if (!buffer) throw new Error('Buffer unavailable');
      buffers.push(buffer); context.bindBuffer(target, buffer); context.bufferData(target, data, context.STATIC_DRAW);
    };
    upload(context.ARRAY_BUFFER, vertices); upload(context.ELEMENT_ARRAY_BUFFER, indices);
    for (const [name, size, offset] of [['position', 3, 0], ['normal', 3, 3], ['uv', 2, 6], ['ao', 1, 8]] as const) {
      const location = context.getAttribLocation(program, name);
      if (location < 0) continue;
      context.enableVertexAttribArray(location);
      context.vertexAttribPointer(location, size, context.FLOAT, false, STRIDE * 4, offset * 4);
    }
    const uniforms = Object.fromEntries(['modelViewMatrix', 'projectionMatrix', 'normalMatrix', 'time', 'pct', 'to'].map(name => [name, context.getUniformLocation(program!, name)]));
    const model = new Float32Array(16), normal = new Float32Array(9), projection = new Float32Array(16);
    const count = indices.length;
    let drawn = false;
    const redraw = () => {
      context.clear(context.COLOR_BUFFER_BIT | context.DEPTH_BUFFER_BIT);
      context.drawElements(context.TRIANGLES, count, context.UNSIGNED_SHORT, 0);
    };
    context.enable(context.DEPTH_TEST); context.enable(context.CULL_FACE);
    context.clearColor(0, 0, 0, 0);
    return {
      draw(frame) {
        if (disposed || context.isContextLost()) return;
        const { width, height, phase, progress, rotationX, rotationY, color } = frame;
        const ratio = Math.min(window.devicePixelRatio || 1, 1.55, 1450 / Math.max(1, width), Math.sqrt(1_600_000 / Math.max(1, width * height)));
        const w = Math.max(1, Math.floor(width * ratio)), h = Math.max(1, Math.floor(height * ratio));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        context.viewport(0, 0, w, h);
        const t = phase * TAU;
        const x = -.17 + .22 * Math.sin(t) + rotationX + .4 * Math.sin(progress * Math.PI);
        const y = .33 * Math.cos(t) + rotationY + .78 * Math.sin(progress * TAU);
        const z = -.37 + .12 * Math.sin(t + .3) + progress * TAU / 3;
        const a = Math.cos(x), b = Math.sin(x), c = Math.cos(y), d = Math.sin(y), e = Math.cos(z), f = Math.sin(z);
        const aspect = width / Math.max(1, height);
        model.set([c * e, a * f + b * e * d, b * f - a * e * d, 0, -c * f, a * e - b * f * d, b * e + a * f * d, 0, d, -b * c, a * c, 0, 0, .43 + .055 * Math.sin(t), -Math.max(16.55, 16.25 / aspect), 1]);
        normal.set([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]);
        const focal = 1 / Math.tan(31 * Math.PI / 360);
        projection.fill(0); projection[0] = focal / aspect; projection[5] = focal;
        projection[10] = -(80 + .1) / (80 - .1); projection[11] = -1; projection[14] = -2 * 80 * .1 / (80 - .1);
        context.useProgram(program); context.bindVertexArray(vao);
        context.uniformMatrix4fv(uniforms.modelViewMatrix, false, model);
        context.uniformMatrix4fv(uniforms.projectionMatrix, false, projection);
        context.uniformMatrix3fv(uniforms.normalMatrix, false, normal);
        context.uniform1f(uniforms.time, phase + progress); context.uniform1f(uniforms.pct, progress);
        context.uniform3f(uniforms.to, ...color);
        redraw(); drawn = true;
      },
      snapshot() {
        if (disposed || !drawn || context.isContextLost()) return '';
        // The compositor may discard pixels, but the last frame's uniforms and
        // viewport remain. Redraw and read synchronously before compositing.
        redraw();
        return canvas.toDataURL('image/webp', .86);
      },
      dispose,
    };
  } catch {
    dispose();
    return null;
  }
}
