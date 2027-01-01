import { afterEach, expect, it, vi } from 'vitest';
import { createSculptureRenderer, makeRelayGeometry } from './RelaySculptureRenderer';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('retains the approved trefoil dimensions, indexed topology, occlusion and smooth periodic normals', () => {
  const { vertices, indices } = makeRelayGeometry();
  const stride = 9, sides = 64, segments = 540;
  expect(vertices.length).toBe((segments + 1) * (sides + 1) * stride);
  expect(indices.length).toBe(segments * sides * 6);
  let minAO = 1, maxRadius = 0;
  for (let i = 0; i < vertices.length; i += stride) {
    expect(Number.isFinite(vertices[i] + vertices[i + 1] + vertices[i + 2])).toBe(true);
    const normalLength = Math.hypot(vertices[i + 3], vertices[i + 4], vertices[i + 5]);
    expect(normalLength).toBeCloseTo(1, 4);
    expect(vertices[i + 8]).toBeGreaterThanOrEqual(.18 - .00001);
    expect(vertices[i + 8]).toBeLessThanOrEqual(1);
    minAO = Math.min(minAO, vertices[i + 8]);
    maxRadius = Math.max(maxRadius, Math.hypot(vertices[i], vertices[i + 1], vertices[i + 2]));
  }
  expect(minAO).toBeLessThan(.8); expect(maxRadius).toBeGreaterThan(3); expect(maxRadius).toBeLessThan(4.5);
  for (let j = 0; j <= sides; j++) {
    const a = j * stride, b = (segments * (sides + 1) + j) * stride;
    for (let k = 0; k < 6; k++) expect(vertices[a + k]).toBeCloseTo(vertices[b + k], 4);
  }
  expect(Math.max(...indices.subarray(indices.length - 12))).toBeLessThan(vertices.length / stride);
});

function fakeContext(compiles = true) {
  const loseContext = vi.fn();
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, STATIC_DRAW: 7, FLOAT: 8,
    DEPTH_TEST: 9, CULL_FACE: 10, TRIANGLES: 11, UNSIGNED_SHORT: 12,
    COLOR_BUFFER_BIT: 16, DEPTH_BUFFER_BIT: 32,
    createShader: vi.fn(() => ({})), shaderSource: vi.fn(), compileShader: vi.fn(), getShaderParameter: vi.fn(() => compiles),
    createProgram: vi.fn(() => ({})), attachShader: vi.fn(), linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true), useProgram: vi.fn(),
    createVertexArray: vi.fn(() => ({})), bindVertexArray: vi.fn(), createBuffer: vi.fn(() => ({})), bindBuffer: vi.fn(), bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0), enableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(), getUniformLocation: vi.fn(() => ({})),
    enable: vi.fn(), clearColor: vi.fn(), isContextLost: vi.fn(() => false), viewport: vi.fn(), uniformMatrix4fv: vi.fn(),
    uniformMatrix3fv: vi.fn(), uniform1f: vi.fn(), uniform3f: vi.fn(), clear: vi.fn(), drawElements: vi.fn(),
    deleteBuffer: vi.fn(), deleteShader: vi.fn(), deleteVertexArray: vi.fn(), deleteProgram: vi.fn(), getExtension: vi.fn(() => ({ loseContext })),
  };
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext);
  return { gl, loseContext };
}

it('bounds the drawing surface and explicitly releases all allocated graphics resources once', () => {
  const { gl, loseContext } = fakeContext();
  const canvas = document.createElement('canvas');
  const renderer = createSculptureRenderer(canvas)!;
  expect(renderer).not.toBeNull();
  expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledWith('webgl2', {
    alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: false,
  });
  const frame = { phase: .029, progress: 0, rotationX: 0, rotationY: 0, color: [.8, 1, .03] as const, width: 3000, height: 3000 };
  renderer.draw(frame);
  expect(canvas.width).toBeLessThanOrEqual(1450);
  expect(canvas.width * canvas.height).toBeLessThanOrEqual(1_600_000);
  expect(gl.drawElements).toHaveBeenCalledOnce();
  renderer.dispose(); renderer.dispose(); renderer.draw(frame);
  expect(gl.deleteBuffer).toHaveBeenCalledTimes(2);
  expect(gl.deleteShader).toHaveBeenCalledTimes(2);
  expect(gl.deleteProgram).toHaveBeenCalledOnce(); expect(gl.deleteVertexArray).toHaveBeenCalledOnce();
  expect(loseContext).toHaveBeenCalledOnce(); expect(gl.drawElements).toHaveBeenCalledOnce();
  expect(canvas.width).toBe(1); expect(canvas.height).toBe(1);
});

it('redraws the exact last frame synchronously for capture without changing uniforms, dimensions or DPR', () => {
  const { gl } = fakeContext();
  vi.stubGlobal('devicePixelRatio', 1);
  const canvas = document.createElement('canvas');
  const renderer = createSculptureRenderer(canvas)!;
  const readback = vi.spyOn(canvas, 'toDataURL').mockImplementation(() => {
    expect(gl.drawElements).toHaveBeenCalledTimes(3);
    return 'data:image/webp;base64,c3RpbGw=';
  });
  expect(renderer.snapshot()).toBe(''); expect(readback).not.toHaveBeenCalled();
  const frame = { phase: .029, progress: 0, rotationX: 0, rotationY: 0, color: [.8, 1, .03] as const, width: 800, height: 600 };
  renderer.draw(frame);
  renderer.draw({ ...frame, phase: .42, progress: .57, rotationX: .3, rotationY: -.7, color: [1, .29, .07] });
  const dimensions = [canvas.width, canvas.height];
  const uniformCalls = [gl.uniformMatrix4fv, gl.uniformMatrix3fv, gl.uniform1f, gl.uniform3f].map(uniform => uniform.mock.calls.length);
  vi.stubGlobal('devicePixelRatio', 2);
  expect(renderer.snapshot()).toBe('data:image/webp;base64,c3RpbGw=');
  expect(readback).toHaveBeenCalledExactlyOnceWith('image/webp', .86);
  expect([canvas.width, canvas.height]).toEqual(dimensions);
  expect(gl.viewport).toHaveBeenCalledTimes(2);
  expect([gl.uniformMatrix4fv, gl.uniformMatrix3fv, gl.uniform1f, gl.uniform3f].map(uniform => uniform.mock.calls.length)).toEqual(uniformCalls);
  expect(gl.clear).toHaveBeenCalledTimes(3);
  expect(gl.clear.mock.lastCall).toEqual([gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT]);
  expect(gl.drawElements.mock.lastCall).toEqual([gl.TRIANGLES, 540 * 64 * 6, gl.UNSIGNED_SHORT, 0]);
  gl.isContextLost.mockReturnValue(true);
  expect(renderer.snapshot()).toBe('');
  gl.isContextLost.mockReturnValue(false);
  renderer.dispose();
  expect(renderer.snapshot()).toBe('');
  expect(gl.drawElements).toHaveBeenCalledTimes(3); expect(readback).toHaveBeenCalledOnce();
});

it('cleans up a partial initialization when shader compilation is unavailable', () => {
  const { gl, loseContext } = fakeContext(false);
  expect(createSculptureRenderer(document.createElement('canvas'))).toBeNull();
  expect(gl.deleteShader).toHaveBeenCalledOnce(); expect(gl.deleteProgram).toHaveBeenCalledOnce();
  expect(gl.bufferData).not.toHaveBeenCalled(); expect(loseContext).toHaveBeenCalledOnce();
});
