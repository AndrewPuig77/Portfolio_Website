// Synthwave background: an endless neon valley with light cycles racing toward a striped sun.
// Built on Three.js r160: bloom, sun rays, a reflective valley floor, a distant city,
// ground mist, shooting stars and a sunset that follows the page scroll. If WebGL or the CDN is unavailable,
// the canvas is removed and the CSS gradient on <body> shows instead.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

const PALETTE = {
    pink: 0xff2bd6,
    hotPink: 0xff0080,
    cyan: 0x00f0ff,
    purple: 0x8a2be2,
    amber: 0xffb31a,
    sunTop: 0xffd319,
    sunBottom: 0xff1f8e,
    skyTop: 0x030008,
    skyMid: 0x1b0638,
    haze: 0x3b0b4f,
    ground: 0x07020f,
    peak: 0x1d0833
};

const WORLD_SPEED = 14;        // how fast the ground scrolls toward the camera (units/s)
const TRAIL_LENGTH = 24;       // light wall length behind each cycle
const TRAIL_HEIGHT = 1.1;
const LANE_HALF_WIDTH = 12;    // cycles stay inside the flat valley floor
const VALLEY_HALF_WIDTH = 17;  // terrain is perfectly flat inside this band
const CYCLE_COLORS = [PALETTE.cyan, PALETTE.hotPink, PALETTE.amber];
const TRAIL_SAMPLES = 6;       // points per light wall passed to the ground shader for lighting
const SUN_HEIGHT = 20;
const SUNSET_DROP = 36;        // how far the sun sinks by the bottom of the page

const isMobile = window.matchMedia('(max-width: 768px)').matches;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- Shared GLSL ----------

// 2D simplex noise (Ashima Arts / Stefan Gustavson, MIT)
const NOISE_GLSL = /* glsl */ `
vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float snoise(vec2 v) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
    vec2 i = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod(i, 289.0);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
    m = m * m;
    m = m * m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
}
float fbm(vec2 p) {
    float sum = 0.0;
    float amp = 0.5;
    for (int i = 0; i < 4; i++) {
        sum += amp * snoise(p);
        p *= 2.03;
        amp *= 0.5;
    }
    return sum;
}
`;

// ---------- Scene pieces ----------

function createSky() {
    const material = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
            uTime: { value: 0 },
            uSunset: { value: 0 },
            uTop: { value: new THREE.Color(PALETTE.skyTop) },
            uMid: { value: new THREE.Color(PALETTE.skyMid) },
            uHaze: { value: new THREE.Color(PALETTE.haze) },
            uGlow: { value: new THREE.Color(PALETTE.hotPink) }
        },
        vertexShader: /* glsl */ `
            varying vec3 vDir;
            void main() {
                vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uTime, uSunset;
            uniform vec3 uTop, uMid, uHaze, uGlow;
            varying vec3 vDir;
            float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            ${NOISE_GLSL}
            void main() {
                vec3 d = normalize(vDir);
                float y = d.y;
                vec3 col = mix(uHaze, uMid, smoothstep(0.0, 0.2, y));
                col = mix(col, uTop, smoothstep(0.2, 0.75, y));
                col *= 1.0 - 0.35 * uSunset;

                // Pink glow hugging the horizon behind the sun
                // Square by multiplying: pow() with a negative base is undefined in GLSL and returns NaN on many GPUs
                float gx = d.x * 1.6;
                float glow = exp(-gx * gx * 6.0) * exp(-max(y, 0.0) * 9.0);
                col += uGlow * glow * (0.22 - 0.1 * uSunset);

                // Long, thin clouds drifting along the horizon, lit pink nearer the sun
                float cloud = 0.0;
                float band = smoothstep(0.015, 0.07, y) * (1.0 - smoothstep(0.14, 0.34, y));
                if (band > 0.0) {
                    vec2 cp = vec2(atan(d.x, -d.z) * 8.0 + uTime * 0.025, y * 28.0);
                    float n = fbm(cp) * 0.5 + 0.5;
                    cloud = smoothstep(0.5, 0.82, n) * band;
                    float lit = exp(-gx * gx * 2.5) * (1.0 - 0.6 * uSunset);
                    vec3 cloudCol = mix(uHaze * 1.6, uGlow * 0.9, lit * 0.75);
                    col = mix(col, cloudCol, cloud * 0.4);
                }

                // Twinkling stars
                vec2 sp = vec2(atan(d.x, -d.z), y) * 240.0;
                vec2 cell = floor(sp);
                float h = hash(cell);
                float star = step(0.986, h) * smoothstep(0.32, 0.0, length(fract(sp) - 0.5));
                star *= 0.55 + 0.45 * sin(uTime * (1.0 + h * 3.0) + h * 60.0);
                star *= smoothstep(0.1, 0.4, y) * (1.0 - cloud);
                col += vec3(0.85, 0.9, 1.0) * star * (1.4 + 0.8 * uSunset);

                // An occasional shooting star (about one every 13 s)
                float period = 9.0;
                float idx = floor(uTime / period);
                float t = uTime - idx * period;
                if (hash(vec2(idx, 3.7)) > 0.3 && t < 1.1) {
                    float side = hash(vec2(idx, 9.1)) > 0.5 ? 1.0 : -1.0;
                    vec2 start = vec2((hash(vec2(idx, 1.3)) - 0.5) * 1.1, 0.2 + hash(vec2(idx, 5.9)) * 0.13);
                    vec2 dir = normalize(vec2(side, -0.42));
                    vec2 head = start + dir * t * 0.45;
                    vec2 tail = head - dir * 0.14;
                    vec2 p = vec2(atan(d.x, -d.z), y);
                    vec2 ba = head - tail;
                    vec2 pa = p - tail;
                    float along = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
                    float dist = length(pa - ba * along);
                    float fade = smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(0.7, 1.1, t));
                    float meteor = smoothstep(0.0022, 0.0, dist) * along * along * fade * (1.0 - cloud);
                    col += vec3(0.8, 0.95, 1.0) * meteor * 3.0;
                }

                gl_FragColor = vec4(col, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
    return new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), material);
}

function createSun() {
    const group = new THREE.Group();
    const radius = 50;

    const sunMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
            uTime: { value: 0 },
            uTop: { value: new THREE.Color(PALETTE.sunTop) },
            uBottom: { value: new THREE.Color(PALETTE.sunBottom) }
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uTime;
            uniform vec3 uTop, uBottom;
            varying vec2 vUv;
            void main() {
                vec2 p = vUv * 2.0 - 1.0;
                float r = length(p);
                float edge = 1.0 - smoothstep(0.985, 1.0, r);
                vec3 col = mix(uBottom, uTop, smoothstep(-0.7, 0.85, p.y));

                // Retro cut-out bands that thicken toward the bottom and drift downward
                float bands = p.y * 7.0 + uTime * 0.22;
                float thickness = clamp((0.45 - p.y) * 0.45, 0.0, 0.75);
                float f = fract(bands);
                float fw = fwidth(bands);
                float cut = thickness > 0.0 ? smoothstep(thickness - fw, thickness + fw, f) : 1.0;

                gl_FragColor = vec4(col * 1.25, edge * cut);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
    const sun = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), sunMaterial);
    sun.renderOrder = 2;
    group.add(sun);

    const haloMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uColor: { value: new THREE.Color(PALETTE.hotPink) } },
        vertexShader: sunMaterial.vertexShader,
        fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            varying vec2 vUv;
            void main() {
                float r = length(vUv * 2.0 - 1.0);
                float a = pow(max(0.0, 1.0 - r), 2.4);
                gl_FragColor = vec4(uColor * a * 0.32, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(radius * 5, radius * 5), haloMaterial);
    halo.position.z = -1;
    halo.renderOrder = 1;
    group.add(halo);

    group.position.set(0, SUN_HEIGHT, -340);
    return { group, material: sunMaterial };
}

// One mesh for the whole landscape: a flat valley for the cycles with
// noise-shaped mountains rising on both sides. Everything scrolls in the shader.
function createTerrain() {
    const width = 260;
    const depth = 340;
    const geometry = new THREE.PlaneGeometry(width, depth, isMobile ? 90 : 160, isMobile ? 120 : 220);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, 0, -depth / 2 + 30);

    const material = new THREE.ShaderMaterial({
        extensions: { derivatives: true },
        uniforms: {
            uTime: { value: 0 },
            uOffset: { value: 0 },
            uLine: { value: new THREE.Color(PALETTE.pink) },
            uLinePeak: { value: new THREE.Color(PALETTE.cyan) },
            uGround: { value: new THREE.Color(PALETTE.ground) },
            uPeak: { value: new THREE.Color(PALETTE.peak) },
            uHaze: { value: new THREE.Color(PALETTE.haze) },
            uSun: { value: new THREE.Color(PALETTE.hotPink) },
            uSunReflection: { value: 0.22 },
            uSunset: { value: 0 },
            uTrail: { value: Array.from({ length: TRAIL_SAMPLES * CYCLE_COLORS.length }, () => new THREE.Vector2()) },
            uTrailColor: { value: CYCLE_COLORS.map((hex) => new THREE.Color(hex)) }
        },
        vertexShader: /* glsl */ `
            uniform float uOffset;
            varying vec3 vGrid;
            varying float vDist;
            varying float vValley;
            ${NOISE_GLSL}
            void main() {
                vec4 world = modelMatrix * vec4(position, 1.0);
                float z = world.z - uOffset;
                float ax = abs(world.x);
                float rise = smoothstep(17.0, 48.0, ax);
                float n = fbm(vec2(world.x * 0.022, z * 0.022)) * 0.5 + 0.5;
                float ridge = 1.0 - abs(snoise(vec2(world.x * 0.011 + 7.0, z * 0.011)));
                float h = rise * (n * 20.0 + ridge * ridge * 24.0) * (0.55 + 0.45 * smoothstep(48.0, 120.0, ax));
                world.y += h;

                vGrid = vec3(world.x, h, z);
                vValley = 1.0 - rise;
                vec4 mv = viewMatrix * world;
                vDist = -mv.z;
                gl_Position = projectionMatrix * mv;
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uTime;
            uniform vec3 uLine, uLinePeak, uGround, uPeak, uHaze, uSun;
            uniform float uSunReflection, uSunset;
            uniform vec2 uTrail[${TRAIL_SAMPLES * CYCLE_COLORS.length}];
            uniform vec3 uTrailColor[${CYCLE_COLORS.length}];
            varying vec3 vGrid;
            varying float vDist;
            varying float vValley;
            ${NOISE_GLSL}

            float segDist(vec2 p, vec2 a, vec2 b) {
                vec2 pa = p - a;
                vec2 ba = b - a;
                float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);
                return length(pa - ba * h);
            }

            float gridLines(vec2 p, float width) {
                vec2 fw = fwidth(p);
                vec2 g = abs(fract(p - 0.5) - 0.5) / max(fw * width, 1e-4);
                float line = 1.0 - min(min(g.x, g.y), 1.0);
                // Fade lines out where they get thinner than a pixel to avoid moire
                return line * (1.0 - smoothstep(0.2, 0.65, max(fw.x, fw.y)));
            }

            void main() {
                float height = clamp(vGrid.y / 32.0, 0.0, 1.0);
                float lines = gridLines(vGrid.xz / 4.0, 1.3);

                vec3 base = mix(uGround, uPeak, smoothstep(0.0, 0.8, height));
                vec3 lineColor = mix(uLine, uLinePeak, smoothstep(0.08, 0.75, height));
                float pulse = 0.85 + 0.15 * sin(uTime * 1.4);
                float near = 1.0 - smoothstep(40.0, 260.0, vDist);
                vec3 col = base + lineColor * lines * (1.0 + 0.5 * height) * pulse * (0.3 + 0.7 * near);

                // Soft reflection of the sun running down the valley floor
                float spread = 2.0 + vDist * 0.07;
                float rx = vGrid.x / spread;
                float reflection = exp(-rx * rx) * smoothstep(12.0, 170.0, vDist) * vValley;
                col += uSun * reflection * uSunReflection * (1.0 - 0.5 * uSunset);

                // Light thrown onto the grid by each cycle's light wall
                if (vValley > 0.0) {
                    vec3 trailLight = vec3(0.0);
                    for (int i = 0; i < ${CYCLE_COLORS.length}; i++) {
                        float dmin = 1e4;
                        for (int j = 0; j < ${TRAIL_SAMPLES - 1}; j++) {
                            dmin = min(dmin, segDist(vGrid.xz, uTrail[i * ${TRAIL_SAMPLES} + j], uTrail[i * ${TRAIL_SAMPLES} + j + 1]));
                        }
                        trailLight += uTrailColor[i] * exp(-dmin * dmin * 0.25);
                    }
                    col += trailLight * vValley * (0.06 + lines * 0.9);
                }

                // Low mist settling on the far valley, lit by the sun
                float mistNoise = snoise(vec2(vGrid.x * 0.025 + uTime * 0.03, vGrid.z * 0.04)) * 0.5 + 0.5;
                float mist = smoothstep(50.0, 170.0, vDist) * (1.0 - smoothstep(0.0, 10.0, vGrid.y)) * (0.45 + 0.55 * mistNoise);
                vec3 mistColor = mix(uHaze * 1.5, uSun * 0.6, exp(-vGrid.x * vGrid.x * 0.0006) * (1.0 - 0.6 * uSunset));
                col = mix(col, mistColor, mist * 0.38);

                col = mix(col, uHaze, smoothstep(90.0, 300.0, vDist));
                gl_FragColor = vec4(col, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
    return new THREE.Mesh(geometry, material);
}

// A real-time mirror laid over the flat valley floor. It is drawn additively and faded at
// the edges and in the distance, so the ground reads as wet glass rather than a mirror.
const FloorReflectionShader = {
    name: 'FloorReflectionShader',
    uniforms: {
        color: { value: null },
        tDiffuse: { value: null },
        textureMatrix: { value: null },
        uTime: { value: 0 },
        uOffset: { value: 0 },
        uStrength: { value: 0.3 }
    },
    vertexShader: /* glsl */ `
        uniform mat4 textureMatrix;
        varying vec4 vUv;
        varying vec3 vWorld;
        varying float vDist;
        void main() {
            vUv = textureMatrix * vec4(position, 1.0);
            vec4 world = modelMatrix * vec4(position, 1.0);
            vWorld = world.xyz;
            vec4 mv = viewMatrix * world;
            vDist = -mv.z;
            gl_Position = projectionMatrix * mv;
        }
    `,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec3 color;
        uniform float uTime, uOffset, uStrength;
        varying vec4 vUv;
        varying vec3 vWorld;
        varying float vDist;
        void main() {
            // Small ripples that scroll with the ground
            float z = vWorld.z - uOffset;
            float ripple = sin(z * 0.8 + vWorld.x * 0.15) * 0.6 + sin(z * 2.3 - vWorld.x * 0.9 + uTime * 0.7) * 0.4;
            vec4 uv = vUv;
            uv.x += ripple * 0.0035 * uv.w;
            uv.y += ripple * 0.002 * uv.w;
            // Keep the bright lights (trails, sun, cycles) and let the dim wireframe fall away
            vec3 reflection = max(texture2DProj(tDiffuse, uv).rgb - 0.06, 0.0);

            float edge = 1.0 - smoothstep(${(VALLEY_HALF_WIDTH - 5).toFixed(1)}, ${VALLEY_HALF_WIDTH.toFixed(1)}, abs(vWorld.x));
            float fade = smoothstep(2.0, 9.0, vDist) * (1.0 - smoothstep(110.0, 270.0, vDist));
            gl_FragColor = vec4(reflection * color * uStrength * edge * fade, 1.0);
        }
    `
};

function createFloorReflection(width, height) {
    const depth = 340;
    const reflector = new Reflector(new THREE.PlaneGeometry(VALLEY_HALF_WIDTH * 2, depth), {
        clipBias: 0.003,
        textureWidth: width,
        textureHeight: height,
        color: 0xffffff,
        multisample: 0,
        shader: FloorReflectionShader
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.set(0, 0.02, -depth / 2 + 30);
    reflector.material.transparent = true;
    reflector.material.depthWrite = false;
    reflector.material.blending = THREE.AdditiveBlending;
    return reflector;
}

// A distant city on the horizon: a hazy back row, a darker front row with lit windows,
// and a few spires with blinking beacons. More windows come on as the sun sets.
function createSkyline() {
    const width = 440;
    const height = 30;
    const material = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        extensions: { derivatives: true },
        uniforms: {
            uTime: { value: 0 },
            uNight: { value: 0 },
            uHaze: { value: new THREE.Color(PALETTE.haze) }
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uTime, uNight;
            uniform vec3 uHaze;
            varying vec2 vUv;
            float hash1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
            float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            void main() {
                float x = (vUv.x - 0.5) * ${width.toFixed(1)};
                float y = vUv.y * ${height.toFixed(1)};
                float aa = fwidth(y);

                // Back row: wide, tall, lost in haze
                float bc = floor(x / 7.0 + 100.0);
                float bh = 6.0 + pow(hash1(bc + 11.0), 1.6) * 16.0;
                float back = 1.0 - smoothstep(bh - aa, bh, y);

                // Front row: narrower towers with gaps between them
                float fwid = 4.2;
                float fc = floor(x / fwid + 100.0);
                float fx = fract(x / fwid);
                float fh = 3.0 + pow(hash1(fc + 3.0), 2.2) * 14.0;
                float front = (1.0 - smoothstep(fh - aa, fh, y)) * step(0.06, fx) * step(fx, 0.94);

                float beacon = 0.0;
                if (hash1(fc + 41.0) > 0.82) {
                    float spire = step(abs(fx - 0.5), 0.04) * (1.0 - step(fh + 4.0, y));
                    front = max(front, spire);
                    vec2 bp = vec2((fx - 0.5) * fwid, y - (fh + 4.0));
                    beacon = smoothstep(0.55, 0.0, length(bp)) * step(0.5, fract(uTime * 0.6 + hash1(fc)));
                }

                // Windows
                vec2 wc = vec2(x / 1.4, y / 1.9);
                vec2 wf = fract(wc);
                vec2 wi = floor(wc);
                float win = step(0.3, wf.x) * step(wf.x, 0.7) * step(0.3, wf.y) * step(wf.y, 0.68);
                win *= step(0.8 - 0.22 * uNight, hash2(wi + fc * 0.37));
                win *= front * step(y, fh - 0.8) * step(1.0, y);
                float wh = hash2(wi * 1.7);
                vec3 wcol = wh < 0.6 ? vec3(1.0, 0.7, 0.35) : (wh < 0.82 ? vec3(0.3, 0.9, 1.0) : vec3(1.0, 0.3, 0.8));

                vec3 backCol = mix(vec3(0.02, 0.005, 0.05), uHaze, 0.6);
                vec3 frontCol = mix(vec3(0.015, 0.004, 0.035), uHaze, 0.2);
                vec3 col = mix(backCol, frontCol, front);
                col += wcol * win * 1.6;
                col += vec3(1.0, 0.1, 0.2) * beacon * 3.0;
                col = mix(col, uHaze * 1.3, (1.0 - smoothstep(0.0, 4.0, y)) * 0.45); // ground haze

                float alpha = max(max(back, front), beacon);
                alpha *= smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
                gl_FragColor = vec4(col, alpha);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    mesh.position.set(0, height / 2 - 2, -328);
    mesh.renderOrder = 3; // after the sun, so the towers stand in front of it
    return mesh;
}

function createDust() {
    const count = isMobile ? 260 : 600;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 160;
        positions[i * 3 + 1] = 0.5 + Math.random() * 40;
        positions[i * 3 + 2] = -Math.random() * 320;
        seeds[i] = Math.random();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    const material = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
            uOffset: { value: 0 },
            uTime: { value: 0 },
            uPixelRatio: { value: 1 },
            uA: { value: new THREE.Color(PALETTE.cyan) },
            uB: { value: new THREE.Color(PALETTE.pink) }
        },
        vertexShader: /* glsl */ `
            uniform float uOffset, uTime, uPixelRatio;
            attribute float aSeed;
            varying float vSeed;
            varying float vFade;
            void main() {
                vec3 p = position;
                p.z = mod(p.z + uOffset * (0.4 + aSeed * 0.4) + 320.0, 340.0) - 320.0;
                p.y += sin(uTime * 0.6 + aSeed * 40.0) * 0.6;
                vec4 mv = modelViewMatrix * vec4(p, 1.0);
                gl_Position = projectionMatrix * mv;
                gl_PointSize = (1.2 + aSeed * 2.4) * uPixelRatio * (60.0 / -mv.z);
                vSeed = aSeed;
                vFade = smoothstep(2.0, 12.0, -mv.z) * (1.0 - smoothstep(150.0, 300.0, -mv.z));
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uA, uB;
            varying float vSeed;
            varying float vFade;
            void main() {
                float d = length(gl_PointCoord - 0.5);
                float a = smoothstep(0.5, 0.0, d) * vFade;
                gl_FragColor = vec4(mix(uA, uB, step(0.5, vSeed)) * 1.6 * a, a);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    return points;
}

// A tinted environment map so the cycles' dark chrome picks up pink and cyan reflections.
function createEnvironment(renderer) {
    const envScene = new THREE.Scene();
    const geometry = new THREE.SphereGeometry(10, 32, 16);
    const colors = [];
    const top = new THREE.Color(PALETTE.purple);
    const horizon = new THREE.Color(PALETTE.hotPink);
    const bottom = new THREE.Color(PALETTE.cyan).multiplyScalar(0.25);
    const color = new THREE.Color();
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) / 10;
        if (y > 0) color.copy(horizon).lerp(top, Math.min(1, y * 1.6));
        else color.copy(horizon).lerp(bottom, Math.min(1, -y * 3));
        colors.push(color.r, color.g, color.b);
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    envScene.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));

    const pmrem = new THREE.PMREMGenerator(renderer);
    const texture = pmrem.fromScene(envScene, 0.02).texture;
    pmrem.dispose();
    geometry.dispose();
    return texture;
}

// ---------- Light cycles ----------

function glowMaterial(hex, intensity) {
    return new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(intensity) });
}

function createCycleModel(hex) {
    const model = new THREE.Group();

    // Side profile of the body, extruded into a sleek shell that wraps over both wheels
    const shape = new THREE.Shape();
    shape.moveTo(-1.65, 0.3);
    shape.quadraticCurveTo(-1.82, 0.98, -1.12, 1.03);
    shape.lineTo(-0.45, 0.78);
    shape.quadraticCurveTo(0.1, 0.6, 0.55, 0.88);
    shape.quadraticCurveTo(1.55, 1.04, 1.82, 0.42);
    shape.lineTo(1.55, 0.22);
    shape.lineTo(-1.45, 0.22);
    shape.closePath();

    const bodyGeometry = new THREE.ExtrudeGeometry(shape, {
        depth: 0.34,
        bevelEnabled: true,
        bevelThickness: 0.06,
        bevelSize: 0.05,
        bevelSegments: 2,
        curveSegments: 18
    });
    bodyGeometry.translate(0, 0, -0.17);
    bodyGeometry.rotateY(-Math.PI / 2); // profile's +x becomes the model's forward (+z)

    const chrome = new THREE.MeshStandardMaterial({ color: 0x0b0b14, metalness: 0.9, roughness: 0.22, envMapIntensity: 1.3 });
    model.add(new THREE.Mesh(bodyGeometry, chrome));

    const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(bodyGeometry, 28),
        new THREE.LineBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(4) })
    );
    model.add(edges);

    // Glowing seam along each flank
    const seamGeometry = new THREE.BoxGeometry(0.02, 0.04, 2.6);
    for (const side of [-1, 1]) {
        const seam = new THREE.Mesh(seamGeometry, glowMaterial(hex, 5));
        seam.position.set(side * 0.235, 0.5, 0.05);
        model.add(seam);
    }

    // Wheels: dark hubs with glowing rims on both sides
    const wheels = [];
    const hubGeometry = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 32).rotateZ(Math.PI / 2);
    const rimGeometry = new THREE.TorusGeometry(0.43, 0.035, 8, 48).rotateY(Math.PI / 2);
    const innerRimGeometry = new THREE.TorusGeometry(0.24, 0.02, 6, 32).rotateY(Math.PI / 2);
    for (const z of [-1.15, 1.15]) {
        const wheel = new THREE.Group();
        wheel.position.set(0, 0.46, z);
        wheel.add(new THREE.Mesh(hubGeometry, chrome));
        for (const side of [-1, 1]) {
            const rim = new THREE.Mesh(rimGeometry, glowMaterial(hex, 4));
            rim.position.x = side * 0.16;
            wheel.add(rim);
            const inner = new THREE.Mesh(innerRimGeometry, glowMaterial(hex, 2.5));
            inner.position.x = side * 0.16;
            wheel.add(inner);
        }
        model.add(wheel);
        wheels.push(wheel);
    }

    const headlight = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), glowMaterial(0xffffff, 6));
    headlight.position.set(0, 0.5, 1.82);
    model.add(headlight);

    const taillight = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.03), glowMaterial(hex, 8));
    taillight.position.set(0, 0.62, -1.75);
    model.add(taillight);

    // Fake light pool on the floor beneath the cycle
    const underglow = new THREE.Mesh(
        new THREE.PlaneGeometry(3.2, 6).rotateX(-Math.PI / 2),
        new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            uniforms: { uColor: { value: new THREE.Color(hex) } },
            vertexShader: /* glsl */ `
                varying vec2 vUv;
                void main() {
                    vUv = uv;
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }
            `,
            fragmentShader: /* glsl */ `
                uniform vec3 uColor;
                varying vec2 vUv;
                void main() {
                    vec2 p = (vUv - 0.5) * 2.0;
                    float a = pow(max(0.0, 1.0 - length(p)), 2.0);
                    gl_FragColor = vec4(uColor * a * 0.9, 1.0);
                }
            `
        })
    );
    underglow.position.y = 0.03;
    model.add(underglow);

    // Speed streaks trailing from the rear wheels; their length follows the cycle's speed
    const streakMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uColor: { value: new THREE.Color(hex) }, uTime: { value: 0 } },
        vertexShader: /* glsl */ `
            varying float vT;
            void main() {
                vT = -position.z; // 0 at the cycle, 1 at the end of the streak
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uTime;
            varying float vT;
            void main() {
                float a = pow(1.0 - clamp(vT, 0.0, 1.0), 2.0) * (0.75 + 0.25 * sin(uTime * 40.0 + vT * 20.0));
                gl_FragColor = vec4(uColor * a * 2.5, 1.0);
            }
        `
    });
    const streakGeometry = new THREE.CylinderGeometry(0.035, 0.012, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5);
    const streaks = [];
    for (const side of [-1, 1]) {
        const streak = new THREE.Mesh(streakGeometry, streakMaterial);
        streak.position.set(side * 0.17, 0.46, -1.55);
        model.add(streak);
        streaks.push(streak);
    }

    model.scale.setScalar(1.35);
    return { model, wheels, streaks, streakMaterial };
}

// A glowing light wall that follows a cycle's path. Paths are mostly straight
// segments, so only corners are stored and the buffer is updated in place.
class LightTrail {
    constructor(hex, capacity = 48) {
        this.capacity = capacity;
        this.points = [];
        this.positions = new Float32Array(capacity * 2 * 3);
        this.progress = new Float32Array(capacity * 2);

        const vertical = new Float32Array(capacity * 2);
        const indices = [];
        for (let i = 0; i < capacity; i++) {
            vertical[i * 2] = 0;
            vertical[i * 2 + 1] = 1;
            if (i < capacity - 1) {
                const a = i * 2;
                indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
            }
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aProgress', new THREE.BufferAttribute(this.progress, 1).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aVertical', new THREE.BufferAttribute(vertical, 1));
        geometry.setIndex(indices);
        geometry.setDrawRange(0, 0);

        const material = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            uniforms: { uColor: { value: new THREE.Color(hex) } },
            vertexShader: /* glsl */ `
                attribute float aProgress;
                attribute float aVertical;
                varying float vProgress;
                varying float vVertical;
                varying float vNear;
                void main() {
                    vProgress = aProgress;
                    vVertical = aVertical;
                    vec4 mv = modelViewMatrix * vec4(position, 1.0);
                    vNear = smoothstep(5.0, 16.0, -mv.z); // fade out as the wall reaches the camera
                    gl_Position = projectionMatrix * mv;
                }
            `,
            fragmentShader: /* glsl */ `
                uniform vec3 uColor;
                varying float vProgress;
                varying float vVertical;
                varying float vNear;
                void main() {
                    float fade = smoothstep(0.0, 0.7, vProgress) * vNear;
                    float v = clamp(vVertical, 0.0, 1.0);
                    float glow = 0.07 + pow(v, 12.0) * 3.0 + pow(1.0 - v, 6.0) * 0.5;
                    gl_FragColor = vec4(uColor * glow * fade, 1.0);
                }
            `
        });

        this.geometry = geometry;
        this.mesh = new THREE.Mesh(geometry, material);
        this.mesh.frustumCulled = false;
    }

    start(x, z) {
        this.points = [{ x, z }, { x, z }];
        this.visible = [];
    }

    // Copy the wall's path (head first) into the ground shader's light samples.
    writeLightSamples(target, first) {
        const pts = this.visible.length ? this.visible : this.points.slice().reverse();
        for (let k = 0; k < TRAIL_SAMPLES; k++) {
            const p = pts[Math.min(k, pts.length - 1)];
            target[first + k].set(p.x, p.z);
        }
    }

    // Pin the current head as a corner and start a new moving head from it.
    corner(x, z) {
        const head = this.points[this.points.length - 1];
        head.x = x;
        head.z = z;
        this.points.push({ x, z });
        if (this.points.length > this.capacity) this.points.shift();
    }

    update(x, z, gap) {
        const pts = this.points;
        const head = pts[pts.length - 1];
        head.x = x;
        head.z = z;

        // Drop the tail beyond the trail length
        let total = 0;
        for (let i = pts.length - 1; i > 0; i--) {
            const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
            if (total + seg >= TRAIL_LENGTH + gap) {
                const t = (TRAIL_LENGTH + gap - total) / seg;
                pts[i - 1].x = pts[i].x + (pts[i - 1].x - pts[i].x) * t;
                pts[i - 1].z = pts[i].z + (pts[i - 1].z - pts[i].z) * t;
                pts.splice(0, i - 1);
                total = TRAIL_LENGTH + gap;
                break;
            }
            total += seg;
        }

        // Build the visible wall, leaving a gap so it starts behind the cycle instead of through it
        const visible = [];
        let fromHead = 0;
        for (let i = pts.length - 1; i >= 0; i--) {
            if (i < pts.length - 1) fromHead += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
            if (fromHead < gap) continue;
            if (!visible.length && i < pts.length - 1) {
                // interpolate the exact point where the gap ends
                const a = pts[i + 1];
                const b = pts[i];
                const seg = Math.hypot(a.x - b.x, a.z - b.z) || 1;
                const back = gap - (fromHead - seg);
                visible.push({ x: a.x + (b.x - a.x) * (back / seg), z: a.z + (b.z - a.z) * (back / seg), d: gap });
            }
            visible.push({ x: pts[i].x, z: pts[i].z, d: fromHead });
        }

        this.visible = visible;

        const span = Math.max(total - gap, 1e-3);
        const count = Math.min(visible.length, this.capacity);
        for (let i = 0; i < count; i++) {
            const p = visible[i];
            const progress = 1 - (p.d - gap) / span; // 1 at the head, 0 at the tail
            const k = i * 6;
            this.positions[k] = p.x;
            this.positions[k + 1] = 0;
            this.positions[k + 2] = p.z;
            this.positions[k + 3] = p.x;
            this.positions[k + 4] = TRAIL_HEIGHT;
            this.positions[k + 5] = p.z;
            this.progress[i * 2] = progress;
            this.progress[i * 2 + 1] = progress;
        }
        this.geometry.attributes.position.needsUpdate = true;
        this.geometry.attributes.aProgress.needsUpdate = true;
        this.geometry.setDrawRange(0, Math.max(0, count - 1) * 6);
    }
}

const FORWARD = { x: 0, z: -1 };

class LightCycle {
    constructor(hex, laneMin, laneMax, cruiseZ) {
        const { model, wheels, streaks, streakMaterial } = createCycleModel(hex);
        this.model = model;
        this.streaks = streaks;
        this.streakMaterial = streakMaterial;
        this.model.rotation.order = 'YXZ';
        this.wheels = wheels;
        this.trail = new LightTrail(hex);
        this.laneMin = laneMin;
        this.laneMax = laneMax;
        this.cruiseZ = cruiseZ;
        this.phase = Math.random() * Math.PI * 2;
        this.reset(0);
    }

    reset(offset) {
        this.x = this.pickLane(Infinity);
        this.z = this.cruiseZ - offset;
        this.dir = FORWARD;
        this.targetX = this.x;
        this.timer = 1 + Math.random() * 3;
        this.yaw = Math.PI;
        this.roll = 0;
        this.trail.start(this.x, this.z);
    }

    pickLane(current) {
        const lanes = [];
        for (let x = this.laneMin; x <= this.laneMax; x += 2) {
            if (Math.abs(x - current) >= 4) lanes.push(x);
        }
        return lanes[Math.floor(Math.random() * lanes.length)];
    }

    turn(dir) {
        this.trail.corner(this.x, this.z);
        this.dir = dir;
    }

    update(dt, time, offset) {
        // Hold a cruising distance ahead of the camera by matching the ground speed
        const worldZ = this.z + offset;
        const desiredZ = this.cruiseZ + Math.sin(time * 0.35 + this.phase) * 4;
        let speed = WORLD_SPEED + THREE.MathUtils.clamp((worldZ - desiredZ) * 0.9, -WORLD_SPEED * 0.35, WORLD_SPEED * 0.9);
        if (this.dir !== FORWARD) speed = Math.max(speed, WORLD_SPEED * 1.4);

        this.x += this.dir.x * speed * dt;
        this.z += this.dir.z * speed * dt;

        if (this.dir !== FORWARD) {
            if ((this.targetX - this.x) * this.dir.x <= 0) {
                this.x = this.targetX;
                this.turn(FORWARD);
            }
        } else {
            this.timer -= dt;
            if (this.timer <= 0) {
                this.targetX = this.pickLane(this.x);
                this.turn({ x: Math.sign(this.targetX - this.x), z: 0 });
                this.timer = 2.5 + Math.random() * 4;
            }
        }

        this.trail.update(this.x, this.z, 2.6);

        // Snap-turn with a quick lean, Tron style
        const targetYaw = Math.atan2(this.dir.x, this.dir.z);
        let delta = targetYaw - this.yaw;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        const step = delta * Math.min(1, dt * 16);
        this.yaw += step;
        const targetRoll = THREE.MathUtils.clamp(-step / Math.max(dt, 1e-3) * 0.06, -0.45, 0.45);
        this.roll += (targetRoll - this.roll) * Math.min(1, dt * 10);

        this.model.position.set(this.x, 0, this.z);
        this.model.rotation.set(0, this.yaw, this.roll);
        for (const wheel of this.wheels) wheel.rotation.x += (speed * dt) / (0.44 * 1.35);

        const streakLength = THREE.MathUtils.clamp(0.6 + (speed / WORLD_SPEED - 0.65) * 3.0, 0.4, 2.2);
        for (const streak of this.streaks) streak.scale.z = streakLength;
        this.streakMaterial.uniforms.uTime.value = time;
    }
}

// ---------- Post-processing ----------

const FinishShader = {
    uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uDim: { value: 1 },
        uResolution: { value: new THREE.Vector2(1, 1) }
    },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uTime, uDim;
        uniform vec2 uResolution;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
            vec2 c = vUv - 0.5;
            float d = dot(c, c);

            // Chromatic aberration that grows toward the edges
            vec2 shift = c * d * 0.006;
            vec3 col;
            col.r = texture2D(tDiffuse, vUv + shift).r;
            col.g = texture2D(tDiffuse, vUv).g;
            col.b = texture2D(tDiffuse, vUv - shift).b;

            col *= 1.0 - smoothstep(0.12, 0.55, d) * 0.6;                      // vignette
            col *= 0.97 + 0.03 * sin(vUv.y * uResolution.y * 1.4);             // faint scanlines
            col += (hash(vUv * uResolution + fract(uTime) * 91.0) - 0.5) * 0.025; // film grain
            col *= uDim;
            gl_FragColor = vec4(col, 1.0);
        }
    `
};

// Light shafts: blur bright pixels toward the sun, so they stream through gaps in the city and clouds
const GodRaysShader = {
    uniforms: {
        tDiffuse: { value: null },
        uSun: { value: new THREE.Vector2(0.5, 0.6) },
        uAspect: { value: 1 },
        uStrength: { value: 0.9 }
    },
    vertexShader: FinishShader.vertexShader,
    fragmentShader: /* glsl */ `
        #define SAMPLES 28
        uniform sampler2D tDiffuse;
        uniform vec2 uSun;
        uniform float uAspect, uStrength;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
            vec3 base = texture2D(tDiffuse, vUv).rgb;
            vec2 delta = (vUv - uSun) * (0.9 / float(SAMPLES));
            vec2 uv = vUv - delta * hash(vUv * 1000.0); // dither to hide banding
            float decay = 1.0;
            vec3 rays = vec3(0.0);
            for (int i = 0; i < SAMPLES; i++) {
                uv -= delta;
                vec2 q = (uv - uSun) * vec2(uAspect, 1.0);
                rays += max(texture2D(tDiffuse, uv).rgb - 0.7, 0.0) * exp(-dot(q, q) * 10.0) * decay;
                decay *= 0.965;
            }
            gl_FragColor = vec4(base + rays * (uStrength / float(SAMPLES)), 1.0);
        }
    `
};

// ---------- Main ----------

function init() {
    const canvas = document.getElementById('bg-scene');
    if (!canvas) return;

    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    } catch (error) {
        console.warn('WebGL unavailable, using the CSS background instead.', error);
        canvas.remove();
        return;
    }

    let pixelRatio = Math.min(window.devicePixelRatio, isMobile ? 1.25 : 2);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    const scene = new THREE.Scene();
    scene.environment = createEnvironment(renderer);

    const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1500);
    const cameraBase = new THREE.Vector3(0, 3.4, 14);
    camera.position.copy(cameraBase);

    const sky = createSky();
    const sun = createSun();
    const terrain = createTerrain();
    const dust = createDust();
    const skyline = createSkyline();
    scene.add(sky, sun.group, terrain, dust, skyline);

    // Reflections render the scene a second time at half resolution, so desktop only
    const REFLECTION_SCALE = 0.5;
    let floorReflection = null;
    if (!isMobile) {
        floorReflection = createFloorReflection(
            Math.round(window.innerWidth * pixelRatio * REFLECTION_SCALE),
            Math.round(window.innerHeight * pixelRatio * REFLECTION_SCALE)
        );
        scene.add(floorReflection);
        terrain.material.uniforms.uSunReflection.value = 0.08; // the real reflection takes over
    }

    // Everything that rides on the ground lives in this group, which scrolls with the terrain
    const ground = new THREE.Group();
    scene.add(ground);
    const cycles = CYCLE_COLORS.map((hex, i) => new LightCycle(hex, -LANE_HALF_WIDTH, LANE_HALF_WIDTH, [-1, -7, -14][i]));
    for (const cycle of cycles) ground.add(cycle.model, cycle.trail.mesh);

    // Post-processing chain: scene -> bloom -> lens finish -> tone mapping/sRGB
    const target = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
        type: THREE.HalfFloatType,
        samples: renderer.capabilities.isWebGL2 ? 4 : 0
    });
    const composer = new EffectComposer(renderer, target);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(window.innerWidth, window.innerHeight);
    composer.addPass(new RenderPass(scene, camera));
    const rays = new ShaderPass(GodRaysShader);
    rays.enabled = !isMobile; // a full-screen blur is too heavy for phones
    composer.addPass(rays);
    const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.9, 0.55, 0.62);
    composer.addPass(bloom);
    const finish = new ShaderPass(FinishShader);
    composer.addPass(finish);
    composer.addPass(new OutputPass());

    const pointer = { x: 0, y: 0 };
    window.addEventListener('pointermove', (event) => {
        pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
        pointer.y = -(event.clientY / window.innerHeight) * 2 + 1;
    });

    function resize() {
        const w = window.innerWidth;
        const h = window.innerHeight;
        camera.aspect = w / h;
        // Pull the camera back on narrow screens so the valley still fits
        camera.fov = w / h < 0.8 ? 75 : 60;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        composer.setSize(w, h);
        finish.uniforms.uResolution.value.set(w * pixelRatio, h * pixelRatio);
        rays.uniforms.uAspect.value = w / h;
        dust.material.uniforms.uPixelRatio.value = pixelRatio;
        floorReflection?.getRenderTarget().setSize(
            Math.round(w * pixelRatio * REFLECTION_SCALE),
            Math.round(h * pixelRatio * REFLECTION_SCALE)
        );
    }
    window.addEventListener('resize', () => {
        resize();
        if (reducedMotion) render();
    });
    resize();

    let time = 0;
    let offset = 0;
    let sunset = 0;
    const lookTarget = new THREE.Vector3();
    const sunScreen = new THREE.Vector3();

    function update(dt) {
        time += dt;
        offset += WORLD_SPEED * dt;

        terrain.material.uniforms.uOffset.value = offset;
        terrain.material.uniforms.uTime.value = time;
        dust.material.uniforms.uOffset.value = offset;
        dust.material.uniforms.uTime.value = time;
        sky.material.uniforms.uTime.value = time;
        sun.material.uniforms.uTime.value = time;
        if (floorReflection) {
            floorReflection.material.uniforms.uTime.value = time;
            floorReflection.material.uniforms.uOffset.value = offset;
        }
        skyline.material.uniforms.uTime.value = time;
        ground.position.z = offset;
        const trailSamples = terrain.material.uniforms.uTrail.value;
        cycles.forEach((cycle, i) => {
            cycle.update(dt, time, offset);
            cycle.trail.writeLightSamples(trailSamples, i * TRAIL_SAMPLES);
        });
    }

    function render() {
        // Dim the scene as the visitor scrolls into the content so text stays readable
        const scroll = Math.min(1, window.scrollY / window.innerHeight);
        finish.uniforms.uDim.value = 1 - scroll * 0.5;
        finish.uniforms.uTime.value = time;

        const ease = reducedMotion ? 1 : 0.04;
        const desiredX = cameraBase.x + pointer.x * 2.5;
        const desiredY = cameraBase.y + pointer.y * 1.0 + scroll * 1.5;
        camera.position.x += (desiredX - camera.position.x) * ease;
        camera.position.y += (desiredY - camera.position.y) * ease;
        sky.position.copy(camera.position);
        lookTarget.set(pointer.x * 4, -11 - scroll * 1.5, -80);
        camera.lookAt(lookTarget);
        camera.updateMatrixWorld();

        // Sunset: the sun sinks and the sky darkens as the visitor reads down the page
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const progress = Math.min(1, window.scrollY / maxScroll);
        sunset += (progress - sunset) * (reducedMotion ? 1 : 0.05);
        sun.group.position.y = SUN_HEIGHT - sunset * SUNSET_DROP;
        sky.material.uniforms.uSunset.value = sunset;
        terrain.material.uniforms.uSunset.value = sunset;
        skyline.material.uniforms.uNight.value = sunset;

        if (rays.enabled) {
            sunScreen.copy(sun.group.position).project(camera);
            rays.uniforms.uSun.value.set(sunScreen.x * 0.5 + 0.5, sunScreen.y * 0.5 + 0.5);
            const onScreen = sunScreen.z < 1 ? 1 - THREE.MathUtils.smoothstep(Math.abs(sunScreen.x), 1.1, 1.6) : 0;
            rays.uniforms.uStrength.value = 0.5 * onScreen * (1 - 0.5 * sunset);
        }

        composer.render();
    }

    // Simulate a few seconds up front so the cycles already have trails on the first frame
    for (let i = 0; i < 300; i++) update(1 / 60);

    if (reducedMotion) {
        render();
        window.addEventListener('scroll', render, { passive: true });
        return;
    }

    // Adaptive quality: if it runs slowly, lower resolution, then drop reflections, then bloom
    let sampleTime = 0;
    let sampleFrames = 0;
    let qualityStep = 0;
    function adaptQuality(dt) {
        sampleTime += dt;
        sampleFrames++;
        if (sampleTime < 2.5) return;
        const fps = sampleFrames / sampleTime;
        sampleTime = 0;
        sampleFrames = 0;
        if (fps >= 45 || qualityStep >= 3) return;
        qualityStep++;
        if (qualityStep === 1) {
            pixelRatio = Math.min(pixelRatio, 1.25);
        } else if (qualityStep === 2) {
            pixelRatio = 1;
            if (floorReflection) {
                scene.remove(floorReflection);
                floorReflection.dispose();
                floorReflection = null;
                terrain.material.uniforms.uSunReflection.value = 0.22;
            }
            rays.enabled = false;
        } else {
            bloom.enabled = false;
            return;
        }
        renderer.setPixelRatio(pixelRatio);
        composer.setPixelRatio(pixelRatio);
        resize();
    }

    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
        const dt = Math.min(clock.getDelta(), 1 / 20);
        update(dt);
        render();
        adaptQuality(dt);
    });
}

try {
    init();
} catch (error) {
    console.warn('Background scene failed to start, using the CSS background instead.', error);
    document.getElementById('bg-scene')?.remove();
}
