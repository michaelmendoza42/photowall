// The sky over the intro's glass vault: a blue gradient with drifting
// clouds and the sun's glow (from the photo hall).

export const SKY_VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uSunDirection;
  uniform float uTime;
  varying vec3 vDirection;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float value = 0.0;
    float amplitude = 0.5;
    for (int i = 0; i < 6; i++) {
      value += amplitude * noise(p);
      p = p * 2.03 + vec2(1.7, 9.2);
      amplitude *= 0.5;
    }
    return value;
  }

  void main() {
    vec3 d = normalize(vDirection);
    float up = max(d.y, 0.0);
    vec3 color = mix(vec3(0.55, 0.74, 0.93), vec3(0.09, 0.3, 0.72), pow(up, 0.5));
    float toSun = max(dot(d, uSunDirection), 0.0);
    color += vec3(1.0, 0.94, 0.82) * (pow(toSun, 900.0) * 12.0 + pow(toSun, 10.0) * 0.22);
    if (d.y > 0.0) {
      vec2 uv = d.xz / (d.y + 0.12) * 1.3 + vec2(uTime * 0.006, uTime * 0.0025);
      float cover = smoothstep(0.55, 0.8, fbm(uv));
      float shade = fbm(uv * 2.1 + 4.3);
      vec3 cloud = mix(vec3(0.78, 0.83, 0.9), vec3(1.05), shade);
      cover *= smoothstep(0.0, 0.2, d.y);
      color = mix(color, cloud, cover * 0.92);
    } else {
      color = mix(color, vec3(0.62, 0.66, 0.7), smoothstep(0.0, -0.2, d.y));
    }
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
