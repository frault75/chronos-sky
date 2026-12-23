import {
  BLUR_FRAG, BRIGHT_FRAG, COMPOSITE_FRAG, GALAXY_FRAG, LINE_FRAG, LINE_VERT, QUAD_VERT, SKY_VERT, STAR_FRAG, STAR_VERT, TRAIL_FRAG, TRAIL_VERT,
} from './shaders.ts';

export const FLOATS_PER_STAR = 8;
const STRIDE = FLOATS_PER_STAR * 4;

/** Per-frame inputs. One instance is created at startup and mutated in place. */
export interface FrameState {
  time: number;
  viewProj: Float32Array;
  eye: ArrayLike<number>;
  exposure: number;
  classMask: number;
  /** Stars to draw, counted from the most luminous. */
  activeStars: number;
  pixelRatio: number;
  lineOpacity: number;
  yaw: number;
  pitch: number;
  tanHalfFov: number;
  lift: number;
  /** Length of the motion trails [Myr], signed. */
  trail: number;
  /** Camera travel [pc] to show as trails. */
  eyeTravel: Float64Array;
  /** Strength of the Milky Way glow. */
  glow: number;
}

export interface SceneData {
  /** Interleaved aPosMag + aVelTemp, sorted by absolute magnitude. */
  stars: ArrayBuffer;
  /** Star index pairs of all constellation lines. */
  lineIndices: Uint32Array;
  /** Ascending indices of stars that must be drawn at any level of detail. */
  pinned: Uint32Array;
}

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

type Uniforms<K extends string> = Record<K, WebGLUniformLocation | null>;

interface Pass<K extends string> {
  program: WebGLProgram;
  u: Uniforms<K>;
}

/** Everything that dies with the WebGL context. */
interface Resources {
  star: Pass<'uViewProj' | 'uEye' | 'uTime' | 'uPixelRatio' | 'uExposure' | 'uClassMask'>;
  trail: Pass<'uViewProj' | 'uEye' | 'uTime' | 'uExposure' | 'uClassMask' | 'uTrail' | 'uEyeTravel' | 'uViewport' | 'uPixelRatio'>;
  line: Pass<'uViewProj' | 'uEye' | 'uTime' | 'uColor' | 'uViewport' | 'uWidth' | 'uHeat'>;
  bright: Pass<'uTex'>;
  blur: Pass<'uTex' | 'uStep'>;
  composite: Pass<'uTex' | 'uBloom' | 'uWide' | 'uSky' | 'uView' | 'uLift' | 'uGlow'>;
  lineVao: WebGLVertexArrayObject;
  starVao: WebGLVertexArrayObject;
  trailVao: WebGLVertexArrayObject;
  emptyVao: WebGLVertexArrayObject;
  galaxy: WebGLTexture;
  hdr: boolean;
  targets: [scene: Target, half0: Target, half1: Target, wide0: Target, wide1: Target] | null;
}

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly data: SceneData;
  private res: Resources | null = null;

  constructor(canvas: HTMLCanvasElement, data: SceneData) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('This experience needs WebGL 2, which this browser or device does not provide.');
    this.gl = gl;
    this.canvas = canvas;
    this.data = data;
    // Phones drop the context when memory is short or the app sits in the background.
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.res = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.res = this.createResources();
    });
    this.res = this.createResources();
  }

  /** True when bloom runs in RGBA16F, false on the RGBA8 fallback. */
  get hdr(): boolean {
    return this.res?.hdr ?? false;
  }

  /** Set the backing-store size. Cheap when nothing changed. */
  resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.res) this.deleteTargets(this.res);
  }

  render(f: FrameState): void {
    const { gl, res, data } = this;
    if (!res || gl.isContextLost()) return;
    const targets = (res.targets ??= this.createTargets(res));
    const scene = targets[0], half0 = targets[1], half1 = targets[2], wide0 = targets[3], wide1 = targets[4];

    // 1. Lines and stars, additively blended.
    this.bindTarget(scene);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    if (f.lineOpacity > 0) {
      gl.useProgram(res.line.program);
      gl.uniformMatrix4fv(res.line.u.uViewProj, false, f.viewProj);
      gl.uniform3f(res.line.u.uEye, f.eye[0]!, f.eye[1]!, f.eye[2]!);
      gl.bindVertexArray(res.lineVao);
      const lines = data.lineIndices.length / 2;
      gl.uniform2f(res.line.u.uViewport, scene.width, scene.height);
      gl.uniform1f(res.line.u.uWidth, 9 * f.pixelRatio);
      // Ghost of today's figure, which makes the deformation readable.
      const ghost = Math.min(Math.abs(f.time) / 0.05, 1) * 0.22 * f.lineOpacity;
      if (ghost > 0.002) {
        gl.uniform1f(res.line.u.uTime, 0);
        gl.uniform1f(res.line.u.uHeat, 0);
        gl.uniform4f(res.line.u.uColor, 0.75, 0.8, 0.9, ghost);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lines);
      }
      gl.uniform1f(res.line.u.uTime, f.time);
      gl.uniform1f(res.line.u.uHeat, 1);
      gl.uniform4f(res.line.u.uColor, 0.25, 0.55, 1, f.lineOpacity);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lines);
    }

    const travel = f.eyeTravel;
    if (f.trail !== 0 || travel[0] !== 0 || travel[1] !== 0 || travel[2] !== 0) {
      const u = res.trail.u;
      gl.useProgram(res.trail.program);
      gl.uniformMatrix4fv(u.uViewProj, false, f.viewProj);
      gl.uniform3f(u.uEye, f.eye[0]!, f.eye[1]!, f.eye[2]!);
      gl.uniform1f(u.uTime, f.time);
      gl.uniform1f(u.uExposure, f.exposure);
      gl.uniform1i(u.uClassMask, f.classMask);
      gl.uniform1f(u.uTrail, f.trail);
      gl.uniform3f(u.uEyeTravel, travel[0]!, travel[1]!, travel[2]!);
      gl.uniform2f(u.uViewport, scene.width, scene.height);
      gl.uniform1f(u.uPixelRatio, f.pixelRatio);
      gl.bindVertexArray(res.trailVao);
      gl.drawArraysInstanced(gl.LINES, 0, 2, f.activeStars);
    }

    gl.useProgram(res.star.program);
    gl.uniformMatrix4fv(res.star.u.uViewProj, false, f.viewProj);
    gl.uniform3f(res.star.u.uEye, f.eye[0]!, f.eye[1]!, f.eye[2]!);
    gl.uniform1f(res.star.u.uTime, f.time);
    gl.uniform1f(res.star.u.uPixelRatio, f.pixelRatio);
    gl.uniform1f(res.star.u.uExposure, f.exposure);
    gl.uniform1i(res.star.u.uClassMask, f.classMask);
    gl.bindVertexArray(res.starVao);
    gl.drawArrays(gl.POINTS, 0, f.activeStars);
    const skip = lowerBound(data.pinned, f.activeStars);
    if (skip < data.pinned.length) {
      gl.drawElements(gl.POINTS, data.pinned.length - skip, gl.UNSIGNED_INT, skip * 4);
    }
    gl.disable(gl.BLEND);

    // 2. Half-resolution separable bloom.
    gl.bindVertexArray(res.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    this.bindTarget(half0);
    gl.useProgram(res.bright.program);
    gl.bindTexture(gl.TEXTURE_2D, scene.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.useProgram(res.blur.program);
    this.bindTarget(half1);
    gl.bindTexture(gl.TEXTURE_2D, half0.tex);
    gl.uniform2f(res.blur.u.uStep, 1 / half0.width, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.bindTarget(half0);
    gl.bindTexture(gl.TEXTURE_2D, half1.tex);
    gl.uniform2f(res.blur.u.uStep, 0, 1 / half0.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // A second blur at 1/8 resolution gives bright stars a wide, soft glow for almost nothing.
    this.bindTarget(wide0);
    gl.bindTexture(gl.TEXTURE_2D, half0.tex);
    gl.uniform2f(res.blur.u.uStep, 1 / wide0.width, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.bindTarget(wide1);
    gl.bindTexture(gl.TEXTURE_2D, wide0.tex);
    gl.uniform2f(res.blur.u.uStep, 0, 1 / wide1.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Composite to the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(res.composite.program);
    gl.uniform4f(res.composite.u.uView, f.yaw, f.pitch, f.tanHalfFov, this.canvas.width / this.canvas.height);
    gl.uniform1f(res.composite.u.uLift, f.lift);
    gl.uniform1f(res.composite.u.uGlow, f.glow);
    gl.bindTexture(gl.TEXTURE_2D, scene.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, half0.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, wide1.tex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, res.galaxy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Every pixel is overwritten, so tell tile-based GPUs not to load the old contents. */
  private bindTarget(t: Target): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, t.width, t.height);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, COLOR_ATTACHMENTS);
  }

  private createResources(): Resources {
    const gl = this.gl;
    // RGBA16F needs one of these to be renderable. Blending and linear filtering of half floats
    // are then guaranteed by WebGL 2; OES_texture_float_linear only concerns 32-bit textures, so
    // its absence (most phones) must not trigger the fallback. A real test render target decides.
    const renderable =
      gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');

    const stars = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, stars);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.stars, gl.STATIC_DRAW);

    const res: Resources = {
      star: this.createPass(STAR_VERT, STAR_FRAG, 'uViewProj', 'uEye', 'uTime', 'uPixelRatio', 'uExposure', 'uClassMask'),
      line: this.createPass(LINE_VERT, LINE_FRAG, 'uViewProj', 'uEye', 'uTime', 'uColor', 'uViewport', 'uWidth', 'uHeat'),
      trail: this.createPass(
        TRAIL_VERT, TRAIL_FRAG, 'uViewProj', 'uEye', 'uTime', 'uExposure', 'uClassMask', 'uTrail', 'uEyeTravel', 'uViewport', 'uPixelRatio',
      ),
      bright: this.createPass(QUAD_VERT, BRIGHT_FRAG, 'uTex'),
      blur: this.createPass(QUAD_VERT, BLUR_FRAG, 'uTex', 'uStep'),
      composite: this.createPass(SKY_VERT, COMPOSITE_FRAG, 'uTex', 'uBloom', 'uWide', 'uSky', 'uView', 'uLift', 'uGlow'),
      lineVao: this.createLineVao(),
      trailVao: this.createTrailVao(stars),
      starVao: this.createVao(stars, this.data.pinned),
      emptyVao: gl.createVertexArray(),
      galaxy: this.bakeGalaxy(),
      hdr: renderable !== null && this.canRenderHalfFloat(),
      targets: null,
    };
    gl.useProgram(res.composite.program);
    gl.uniform1i(res.composite.u.uBloom, 1);
    gl.uniform1i(res.composite.u.uWide, 2);
    gl.uniform1i(res.composite.u.uSky, 3);
    return res;
  }

  private instanced(buffer: WebGLBuffer, attributes: number, stride: number): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let i = 0; i < attributes; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  private createTrailVao(stars: WebGLBuffer): WebGLVertexArrayObject {
    return this.instanced(stars, 2, STRIDE);
  }

  /** Both end stars of every edge side by side, copied from the star data. */
  private createLineVao(): WebGLVertexArrayObject {
    const gl = this.gl;
    const { stars, lineIndices } = this.data;
    const source = new Float32Array(stars);
    const ends = new Float32Array(lineIndices.length * FLOATS_PER_STAR);
    lineIndices.forEach((star, i) => {
      ends.set(source.subarray(star * FLOATS_PER_STAR, (star + 1) * FLOATS_PER_STAR), i * FLOATS_PER_STAR);
    });
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, ends, gl.STATIC_DRAW);
    return this.instanced(buffer, 4, STRIDE * 2);
  }

  /** Runs once per context. */
  private bakeGalaxy(): WebGLTexture {
    const gl = this.gl;
    const pass = this.createPass(QUAD_VERT, GALAXY_FRAG);
    const target = this.createTarget(2048, 1024, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.viewport(0, 0, target.width, target.height);
    gl.useProgram(pass.program);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(pass.program);
    gl.deleteFramebuffer(target.fbo);
    return target.tex;
  }

  private createVao(stars: WebGLBuffer, indices: Uint32Array): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, stars);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, 16);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return vao;
  }

  private createPass<K extends string>(vert: string, frag: string, ...names: K[]): Pass<K> {
    const gl = this.gl;
    const program = gl.createProgram();
    const shaders = [this.compile(gl.VERTEX_SHADER, vert), this.compile(gl.FRAGMENT_SHADER, frag)];
    for (const s of shaders) gl.attachShader(program, s);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      const logs = [gl.getProgramInfoLog(program), ...shaders.map((s) => gl.getShaderInfoLog(s))];
      throw new Error(`Shader error: ${logs.filter(Boolean).join('\n')}`);
    }
    for (const s of shaders) gl.deleteShader(s);
    const u = {} as Uniforms<K>;
    for (const name of names) u[name] = gl.getUniformLocation(program, name);
    return { program, u };
  }

  private compile(type: number, source: string): WebGLShader {
    const shader = this.gl.createShader(type);
    if (!shader) throw new Error('The graphics context was lost during startup. Please reload the page.');
    this.gl.shaderSource(shader, source);
    this.gl.compileShader(shader);
    return shader;
  }

  private canRenderHalfFloat(): boolean {
    const gl = this.gl;
    const probe = this.createTarget(4, 4, true);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.deleteFramebuffer(probe.fbo);
    gl.deleteTexture(probe.tex);
    return ok;
  }

  private createTargets(res: Resources): NonNullable<Resources['targets']> {
    const { width, height } = this.canvas;
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    return [
      this.createTarget(width, height, res.hdr),
      this.createTarget(w, h, res.hdr),
      this.createTarget(w, h, res.hdr),
      this.createTarget(Math.max(1, w >> 2), Math.max(1, h >> 2), res.hdr),
      this.createTarget(Math.max(1, w >> 2), Math.max(1, h >> 2), res.hdr),
    ];
  }

  private createTarget(width: number, height: number, hdr: boolean): Target {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, hdr ? gl.RGBA16F : gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fbo, tex, width, height };
  }

  private deleteTargets(res: Resources): void {
    if (!res.targets) return;
    for (const t of res.targets) {
      this.gl.deleteFramebuffer(t.fbo);
      this.gl.deleteTexture(t.tex);
    }
    res.targets = null;
  }
}

const COLOR_ATTACHMENTS = [WebGL2RenderingContext.COLOR_ATTACHMENT0];

/** First position in the ascending array `a` whose value is >= x. */
function lowerBound(a: Uint32Array, x: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
