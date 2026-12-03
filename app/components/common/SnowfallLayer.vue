<script setup lang="ts">
/**
 * Сезонный снегопад — декоративный canvas-слой на весь экран.
 *
 * Только украшение: pointer-events: none, aria-hidden, слой ниже прилипающих
 * панелей и любых оверлеев (см. --z-decor в tokens.css), при
 * prefers-reduced-motion выключается и стилями, и логикой useSnowfall.
 * Отрисовка — Canvas 2D, три слоя глубины из конфига; скорость анимации
 * привязана к dt между кадрами, поэтому не зависит от частоты экрана.
 * В скрытой вкладке RAF-цикл останавливается явно, при изменении размера
 * окна бэкбуфер пересоздаётся с ограничением devicePixelRatio. Вне сезона
 * ни картинки, ни отрисовка не запускаются.
 */
import {
  SNOWFALL_CONFIG,
  type SnowfallLayerConfig,
} from "~~/shared/season/snowfall";

const { active } = useSnowfall();
const canvasEl = ref<HTMLCanvasElement | null>(null);

interface Snowflake {
  layer: SnowfallLayerConfig;
  imageIndex: number;
  /** Размер по большей стороне, CSS px. */
  size: number;
  drawWidth: number;
  drawHeight: number;
  /** Базовые координаты (без покачивания), CSS px. */
  x: number;
  y: number;
  vy: number;
  drift: number;
  alpha: number;
  angle: number;
  spin: number;
  swayAmplitude: number;
  swayPeriod: number;
  swayPhase: number;
  /** Возраст частицы, с — фаза покачивания и угол вращения. */
  age: number;
}

interface FlakeImage {
  el: HTMLImageElement;
  /** Ширина / высота исходника — пропорции сохраняются при отрисовке. */
  aspect: number;
}

let ctx: CanvasRenderingContext2D | null = null;
let rafId = 0;
let running = false;
let starting = false;
let width = 0;
let height = 0;
let pixelRatio = 1;
let particles: Snowflake[] = [];
let lastFrameTime = 0;

// Кеш декодированных картинок без «дыр» — переживает стоп/старт движка:
// повторное включение сезона не перекачивает и не перекодирует их заново.
const flakeImages: FlakeImage[] = [];

const imagePaths = Array.from(
  { length: SNOWFALL_CONFIG.imageCount },
  (_, index) => `/images/snowfall/snow-${index + 1}.webp`,
);

async function loadImages(): Promise<boolean> {
  if (flakeImages.length === imagePaths.length) return true;
  for (const src of imagePaths) {
    try {
      const el = new Image();
      el.src = src;
      el.decoding = "async";
      await el.decode();
      flakeImages.push({ el, aspect: el.naturalWidth / el.naturalHeight });
    } catch {
      // Одна битая картинка не отменяет снегопад — рисуем остальными.
    }
  }
  return flakeImages.length > 0;
}

const random = (min: number, max: number) => min + Math.random() * (max - min);
const randomInt = (max: number) => Math.floor(Math.random() * max);

function mobileViewport(): boolean {
  return window.innerWidth < SNOWFALL_CONFIG.mobileMaxWidth;
}

function spawnFlake(layer: SnowfallLayerConfig, initial: boolean): Snowflake {
  const imageIndex = randomInt(flakeImages.length);
  // Инвариант: спавн возможен только после loadImages — кеш непуст.
  const image = flakeImages[imageIndex] ?? flakeImages[0];
  if (!image) throw new Error("snowfall: images not loaded");
  const scale = mobileViewport() ? SNOWFALL_CONFIG.mobileScale : 1;
  const size = random(layer.size[0], layer.size[1]) * scale;
  const isPortrait = image.aspect < 1;
  const drawWidth = isPortrait ? size * image.aspect : size;
  const drawHeight = isPortrait ? size : size / image.aspect;
  return {
    layer,
    imageIndex,
    size,
    drawWidth,
    drawHeight,
    x: random(-drawWidth, width + drawWidth),
    // Первичное распределение — по всей высоте экрана: снег виден сразу
    // после включения, без «завала» сверху.
    y: initial
      ? random(-drawHeight, height)
      : -drawHeight - random(0, height * 0.12),
    vy: random(layer.speed[0], layer.speed[1]),
    drift: random(-6, 6),
    alpha: random(layer.opacity[0], layer.opacity[1]),
    angle: random(0, Math.PI * 2),
    spin: random(layer.spin[0], layer.spin[1]),
    swayAmplitude: layer.sway * random(0.4, 1) * scale,
    swayPeriod: random(2.2, 4.6),
    swayPhase: random(0, Math.PI * 2),
    age: random(0, 5),
  };
}

function respawnFlake(flake: Snowflake): void {
  Object.assign(flake, spawnFlake(flake.layer, false));
}

/** Частиц ровно столько, сколько в конфиге для текущего класса экрана:
 * при ресайзе через границу мобильной плотности массив дорастает или
 * обрезается без пересоздания всего снегопада. */
function syncParticles(initial: boolean): void {
  const key = mobileViewport() ? "mobile" : "desktop";
  for (const layer of SNOWFALL_CONFIG.layers) {
    const wanted = layer.count[key];
    const current = particles.filter((flake) => flake.layer === layer).length;
    for (let i = current; i < wanted; i += 1) {
      particles.push(spawnFlake(layer, initial));
    }
    if (current > wanted) {
      let excess = current - wanted;
      particles = particles.filter((flake) => {
        if (flake.layer !== layer) return true;
        if (excess > 0) {
          excess -= 1;
          return false;
        }
        return true;
      });
    }
  }
}

function drawFrame(now: number): void {
  rafId = 0;
  const context = ctx;
  if (!context || !running) return;
  const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
  lastFrameTime = now;
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, width, height);
  const tau = Math.PI * 2;
  for (const flake of particles) {
    flake.age += dt;
    flake.y += flake.vy * dt;
    flake.x += flake.drift * dt;
    // Горизонтальный заворот: ушла за край — вошла с противоположного.
    if (flake.x > width + flake.drawWidth) {
      flake.x -= width + flake.drawWidth * 2;
    } else if (flake.x < -flake.drawWidth) {
      flake.x += width + flake.drawWidth * 2;
    }
    if (flake.y - flake.drawHeight / 2 > height) {
      respawnFlake(flake);
    }
    const image = flakeImages[flake.imageIndex];
    if (!image) continue;
    const sway =
      Math.sin(flake.swayPhase + (flake.age * tau) / flake.swayPeriod) *
      flake.swayAmplitude;
    const angle = flake.angle + flake.spin * flake.age;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    // setTransform вместо save/restore: сотни частиц в кадре не нагружают
    // стек состояний контекста.
    context.setTransform(
      pixelRatio * cos,
      pixelRatio * sin,
      -pixelRatio * sin,
      pixelRatio * cos,
      (flake.x + sway) * pixelRatio,
      flake.y * pixelRatio,
    );
    context.globalAlpha = flake.alpha;
    context.drawImage(
      image.el,
      -flake.drawWidth / 2,
      -flake.drawHeight / 2,
      flake.drawWidth,
      flake.drawHeight,
    );
  }
  rafId = requestAnimationFrame(drawFrame);
}

function stopAnimation(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function resumeAnimation(): void {
  if (!rafId && running) {
    // Часы сбрасываются, чтобы пауза не превратилась в рывок на первом кадре.
    lastFrameTime = performance.now();
    rafId = requestAnimationFrame(drawFrame);
  }
}

function applyCanvasSize(): void {
  if (!canvasEl.value) return;
  const nextWidth = window.innerWidth;
  const nextHeight = window.innerHeight;
  const nextRatio = Math.min(
    window.devicePixelRatio || 1,
    SNOWFALL_CONFIG.maxPixelRatio,
  );
  if (
    nextWidth === width &&
    nextHeight === height &&
    nextRatio === pixelRatio
  ) {
    return;
  }
  width = nextWidth;
  height = nextHeight;
  pixelRatio = nextRatio;
  canvasEl.value.width = Math.round(width * pixelRatio);
  canvasEl.value.height = Math.round(height * pixelRatio);
}

const onResize = () => {
  applyCanvasSize();
  syncParticles(false);
};

const onVisibilityChange = () => {
  if (document.hidden) stopAnimation();
  else resumeAnimation();
};

async function start(): Promise<void> {
  if (running || starting) return;
  starting = true;
  try {
    ctx = canvasEl.value?.getContext("2d") ?? null;
    if (!ctx) return; // canvas недоступен — украшение просто не рисуется
    const imagesOk = await loadImages();
    // Пока картинки декодировались, сезон мог успеть закончиться.
    if (!imagesOk || !active.value) {
      ctx = null;
      return;
    }
    running = true;
    applyCanvasSize();
    syncParticles(true);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    lastFrameTime = performance.now();
    rafId = requestAnimationFrame(drawFrame);
  } finally {
    starting = false;
  }
}

function stop(): void {
  running = false;
  stopAnimation();
  window.removeEventListener("resize", onResize);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  particles = [];
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(
      0,
      0,
      canvasEl.value?.width ?? 0,
      canvasEl.value?.height ?? 0,
    );
  }
  ctx = null;
}

watch(active, (on) => {
  if (on) void start();
  else stop();
});

onMounted(() => {
  if (active.value) void start();
});

onBeforeUnmount(stop);
</script>

<template>
  <!-- Декоративный слой: не интерактивен и невидим для скринридеров,
       фокус не получает — см. .snowfall в components.css. -->
  <canvas ref="canvasEl" class="snowfall" aria-hidden="true"></canvas>
</template>
