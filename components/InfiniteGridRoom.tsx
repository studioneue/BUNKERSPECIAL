"use client";

import { useEffect, useMemo, useRef } from "react";

type InfiniteGridRoomProps = {
  imageUrls: string[];
};

type LoadedImage = {
  element: HTMLImageElement;
  width: number;
  height: number;
};

type Point2D = {
  x: number;
  y: number;
};

type Quad = [Point2D, Point2D, Point2D, Point2D];

type Wall = "left" | "right" | "top" | "bottom";

type Tile = {
  wall: Wall;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  imageIndex: number;
};

const ROOM_HALF_WIDTH = 10;
const ROOM_HALF_HEIGHT = 6.3;
const DEPTH_NEAR = 2;
const DEPTH_FAR = 150;
const GRID_STEP = 1.2;
/** Perspective grid — tiles use these same steps so image edges match drawn lines. */
const GRID_LINE_STEP_ALONG = GRID_STEP * 0.52;
const GRID_LINE_STEP_DEPTH = GRID_STEP * 0.78;
const WORLD_CHUNK = 48;
/** Place tiles for this many chunks on each side of the current scroll chunk (wider depth coverage). */
const IMAGE_CHUNK_HALO = 4;
const SCROLL_FACTOR = 0.03;
/**
 * Max look angles (rad). Yaw ~±84° so you can aim almost along the left/right walls;
 * pitch capped below 90° to limit vertical stretch.
 */
const MAX_LOOK_YAW = 1.47;
const MAX_LOOK_PITCH = 0.78;
/** Minimum forward depth (camera space) after rotation — near-plane safety. */
const CAMERA_FORWARD_NEAR = 0.38;
/** Aim smoothing (lower = smoother / more inertia; exponential toward pointer / center). */
const AIM_SMOOTH_RATE = 7.5;
/** Canvas background — grid lines and distant images fade to this. */
const BG_RGB = [246, 246, 246] as const;
/** Thin strokes read as black; alpha fades with distance gradient / depth rings. */
const LINE_RGB_NEAR = [0, 0, 0] as const;
const LINE_ALPHA_NEAR = 0.62;
/** Depth-ring line opacity vs camera-relative depth (wall gradients use stroke, not this). */
function depthFogAlpha(rz: number): number {
  const t = (rz - DEPTH_NEAR) / (DEPTH_FAR - DEPTH_NEAR);
  const tt = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(tt, 0.78);
}

function strokeLineFadeToWhite(
  context: CanvasRenderingContext2D,
  near: Point2D,
  far: Point2D,
) {
  const g = context.createLinearGradient(near.x, near.y, far.x, far.y);
  g.addColorStop(
    0,
    `rgba(${LINE_RGB_NEAR[0]},${LINE_RGB_NEAR[1]},${LINE_RGB_NEAR[2]},${LINE_ALPHA_NEAR})`,
  );
  g.addColorStop(
    1,
    `rgba(${BG_RGB[0]},${BG_RGB[1]},${BG_RGB[2]},1)`,
  );
  const prev = context.strokeStyle;
  context.strokeStyle = g;
  context.beginPath();
  context.moveTo(near.x, near.y);
  context.lineTo(far.x, far.y);
  context.stroke();
  context.strokeStyle = prev;
}

function mulberry32(seed: number) {
  let t = seed + 0x6d2b79f5;
  return () => {
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic 32-bit mix so each grid cell gets an independent RNG stream (not row-major coupling). */
function mix32(n: number): number {
  let x = Math.imul(n | 0, 0x9e3779b1);
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

function cellRng(
  chunkStart: number,
  iz: number,
  iAlong: number,
  lane: number,
) {
  return mulberry32(
    mix32(
      chunkStart * 2654435761 +
        iz * 1597334677 +
        iAlong * 805306457 +
        lane * 501038321,
    ),
  );
}

/** Integer cell spans — minimum ~5×5; biased large (placement keeps a 1-cell gap between tiles). */
const GRID_SPAN_OPTIONS: [number, number][] = [
  [5, 5],
  [5, 6],
  [6, 5],
  [5, 7],
  [7, 5],
  [6, 6],
  [6, 7],
  [7, 6],
  [6, 8],
  [8, 6],
  [7, 7],
  [7, 8],
  [8, 7],
  [8, 8],
  [8, 9],
  [9, 8],
  [9, 9],
  [10, 7],
  [7, 10],
  [10, 8],
  [8, 10],
  [10, 10],
  [12, 8],
  [8, 12],
  [10, 12],
  [12, 10],
  [12, 12],
];

const TARGET_ASPECTS = [
  4 / 3,
  3 / 4,
  16 / 9,
  9 / 16,
  1,
  1.5,
  0.67,
  0.8,
  1.25,
];

function pickGridSpan(rng: () => number): [number, number] {
  const big = GRID_SPAN_OPTIONS.filter(
    ([gw, gh]) => gw * gh >= 64 || Math.max(gw, gh) >= 10,
  );
  if (big.length > 0 && rng() < 0.62) {
    return big[Math.floor(rng() * big.length)];
  }
  if (rng() < 0.22) {
    return GRID_SPAN_OPTIONS[Math.floor(rng() * GRID_SPAN_OPTIONS.length)];
  }
  const target = TARGET_ASPECTS[Math.floor(rng() * TARGET_ASPECTS.length)];
  let bestIdx = 0;
  let bestScore = Infinity;
  for (let i = 0; i < GRID_SPAN_OPTIONS.length; i += 1) {
    const [gw, gh] = GRID_SPAN_OPTIONS[i];
    const a = gw / gh;
    const score = Math.abs(Math.log(a / target));
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return GRID_SPAN_OPTIONS[bestIdx];
}

/**
 * FPS-style view: yaw around world Y, then pitch around camera X.
 * Forward is +Z before rotation (walk direction / depth into the room).
 */
function rotateView(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
): { x: number; y: number; z: number } {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = x * cosY + z * sinY;
  const z1 = -x * sinY + z * cosY;
  const y1 = y;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const y2 = y1 * cosP - z1 * sinP;
  const z2 = y1 * sinP + z1 * cosP;
  return { x: x1, y: y2, z: z2 };
}

/** Must stay slightly above `projectView` threshold so clipped endpoints always project. */
const CAMERA_CLIP_Z = 0.035;

function projectView(
  x: number,
  y: number,
  z: number,
  cx: number,
  cy: number,
  focal: number,
  yaw: number,
  pitch: number,
): Point2D {
  const p = rotateView(x, y, z, yaw, pitch);
  if (p.z <= 0.02) {
    return { x: Number.NaN, y: Number.NaN };
  }
  return {
    x: cx + (p.x / p.z) * focal,
    y: cy + (p.y / p.z) * focal,
  };
}

/**
 * Keep the part of a world-space segment in front of the camera. At large yaw the
 * corridor line can cross the near plane; without clipping, one endpoint is NaN and the line vanishes.
 */
function clipWorldSegmentToVisible(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  yaw: number,
  pitch: number,
): { a: [number, number, number]; b: [number, number, number] } | null {
  const za = rotateView(ax, ay, az, yaw, pitch).z;
  const zb = rotateView(bx, by, bz, yaw, pitch).z;
  const eps = CAMERA_CLIP_Z;
  if (za > eps && zb > eps) {
    return { a: [ax, ay, az], b: [bx, by, bz] };
  }
  if (za <= eps && zb <= eps) {
    return null;
  }
  const denom = zb - za;
  if (Math.abs(denom) < 1e-9) {
    return null;
  }
  let t = (eps - za) / denom;
  t = Math.max(0, Math.min(1, t));
  const wx = ax + t * (bx - ax);
  const wy = ay + t * (by - ay);
  const wz = az + t * (bz - az);
  if (za <= eps && zb > eps) {
    return { a: [wx, wy, wz], b: [bx, by, bz] };
  }
  return { a: [ax, ay, az], b: [wx, wy, wz] };
}

function pointOk(p: Point2D): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** Smallest forward (camera) depth among tile corners — for culling when view rotates. */
function minForwardDepthTile(
  tile: Tile,
  rz: number,
  halfW: number,
  halfH: number,
  yaw: number,
  pitch: number,
): number {
  let m = Infinity;
  const corner = (x: number, y: number, z: number) => {
    m = Math.min(m, rotateView(x, y, z, yaw, pitch).z);
  };
  if (tile.wall === "left" || tile.wall === "right") {
    corner(tile.x, tile.y - halfH, rz - halfW);
    corner(tile.x, tile.y - halfH, rz + halfW);
    corner(tile.x, tile.y + halfH, rz + halfW);
    corner(tile.x, tile.y + halfH, rz - halfW);
  } else {
    corner(tile.x - halfW, tile.y, rz - halfH);
    corner(tile.x + halfW, tile.y, rz - halfH);
    corner(tile.x + halfW, tile.y, rz + halfH);
    corner(tile.x - halfW, tile.y, rz + halfH);
  }
  return m;
}

function quadScreenBounds(quad: Quad) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of quad) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return null;
    }
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** Drop degenerate / exploded projections (bad z, affine singularity, off-world quads). */
function isQuadDrawableOnScreen(
  quad: Quad,
  viewportW: number,
  viewportH: number,
): boolean {
  const b = quadScreenBounds(quad);
  if (!b) {
    return false;
  }
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const maxSpan = Math.max(viewportW, viewportH) * 4.5;
  if (w > maxSpan || h > maxSpan) {
    return false;
  }
  const margin = Math.max(viewportW, viewportH) * 2;
  if (
    b.maxX < -margin ||
    b.minX > viewportW + margin ||
    b.maxY < -margin ||
    b.minY > viewportH + margin
  ) {
    return false;
  }
  return w > 0.5 && h > 0.5;
}

/**
 * Point on the wall rectangle in world space. u,v ∈ [0,1] across the tile (before letterboxing).
 */
function worldPointOnTile(
  tile: Tile,
  rz: number,
  halfW: number,
  halfH: number,
  u: number,
  v: number,
) {
  if (tile.wall === "left" || tile.wall === "right") {
    return {
      x: tile.x,
      y: tile.y + (2 * v - 1) * halfH,
      z: rz + (2 * u - 1) * halfW,
    };
  }
  return {
    x: tile.x + (2 * u - 1) * halfW,
    y: tile.y,
    z: rz + (2 * v - 1) * halfH,
  };
}

function computeUvFit(tileAspect: number, imageAspect: number) {
  let u0 = 0;
  let u1 = 1;
  let v0 = 0;
  let v1 = 1;

  if (imageAspect > tileAspect) {
    const vSpan = tileAspect / imageAspect;
    const vPad = (1 - vSpan) / 2;
    v0 = vPad;
    v1 = 1 - vPad;
  } else {
    const uSpan = imageAspect / tileAspect;
    const uPad = (1 - uSpan) / 2;
    u0 = uPad;
    u1 = 1 - uPad;
  }

  return { u0, u1, v0, v1 };
}

function screenQuadFromWorldUv(
  tile: Tile,
  rz: number,
  halfW: number,
  halfH: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  cx: number,
  cy: number,
  focal: number,
  yaw: number,
  pitch: number,
): Quad {
  const corners = [
    worldPointOnTile(tile, rz, halfW, halfH, u0, v0),
    worldPointOnTile(tile, rz, halfW, halfH, u1, v0),
    worldPointOnTile(tile, rz, halfW, halfH, u1, v1),
    worldPointOnTile(tile, rz, halfW, halfH, u0, v1),
  ];
  return corners.map((p) =>
    projectView(p.x, p.y, p.z, cx, cy, focal, yaw, pitch),
  ) as Quad;
}

/**
 * Affine map (x,y) -> (ax+cy+e, bx+dy+f) from three source/dest point pairs.
 * Used so each triangle of a perspective strip maps exactly (no clip/parallelogram mismatch).
 */
function setAffineFromTriangle(
  context: CanvasRenderingContext2D,
  dpr: number,
  sx0: number,
  sy0: number,
  sx1: number,
  sy1: number,
  sx2: number,
  sy2: number,
  dx0: number,
  dy0: number,
  dx1: number,
  dy1: number,
  dx2: number,
  dy2: number,
) {
  const det =
    sx0 * (sy1 - sy2) + sx1 * (sy2 - sy0) + sx2 * (sy0 - sy1);
  if (Math.abs(det) < 1e-10) {
    return false;
  }
  const inv = 1 / det;
  const a = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) * inv;
  const c = (dx0 * (sx2 - sx1) + dx1 * (sx0 - sx2) + dx2 * (sx1 - sx0)) * inv;
  const e = (dx0 * (sx1 * sy2 - sx2 * sy1) + dx1 * (sx2 * sy0 - sx0 * sy2) + dx2 * (sx0 * sy1 - sx1 * sy0)) * inv;
  const b = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) * inv;
  const d = (dy0 * (sx2 - sx1) + dy1 * (sx0 - sx2) + dy2 * (sx1 - sx0)) * inv;
  const f = (dy0 * (sx1 * sy2 - sx2 * sy1) + dy1 * (sx2 * sy0 - sx0 * sy2) + dy2 * (sx0 * sy1 - sx1 * sy0)) * inv;
  // dx,dy are in CSS pixel space; multiply by dpr so the matrix matches the canvas backing store.
  context.setTransform(dpr * a, dpr * b, dpr * c, dpr * d, dpr * e, dpr * f);
  return true;
}

/**
 * Simple wall warp: project world corners once (fittedQuad), then map the bitmap with two affine
 * triangles. Fast and predictable; corners match perspective, interior is a standard split.
 */
function drawImagePerspectiveSimple(
  context: CanvasRenderingContext2D,
  dpr: number,
  image: LoadedImage,
  fittedQuad: Quad,
  alpha: number,
) {
  const iw = image.width;
  const ih = image.height;
  if (iw < 1 || ih < 1) {
    return;
  }

  const q = fittedQuad;
  const p00 = q[0];
  const p10 = q[1];
  const p11 = q[2];
  const p01 = q[3];

  context.save();
  context.globalAlpha = alpha;
  if (
    setAffineFromTriangle(
      context,
      dpr,
      0,
      0,
      iw,
      0,
      iw,
      ih,
      p00.x,
      p00.y,
      p10.x,
      p10.y,
      p11.x,
      p11.y,
    )
  ) {
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(iw, 0);
    context.lineTo(iw, ih);
    context.closePath();
    context.clip();
    context.drawImage(image.element, 0, 0, iw, ih, 0, 0, iw, ih);
  }
  context.restore();

  context.save();
  context.globalAlpha = alpha;
  if (
    setAffineFromTriangle(
      context,
      dpr,
      0,
      0,
      iw,
      ih,
      0,
      ih,
      p00.x,
      p00.y,
      p11.x,
      p11.y,
      p01.x,
      p01.y,
    )
  ) {
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(iw, ih);
    context.lineTo(0, ih);
    context.closePath();
    context.clip();
    context.drawImage(image.element, 0, 0, iw, ih, 0, 0, iw, ih);
  }
  context.restore();
}

/**
 * Snap images to the same world steps as the perspective grid (GRID_LINE_STEP_*).
 * Left/right walls only: depth uses GZ, vertical uses GY. computeUvFit letterboxes inside the quad.
 */
function createTiles(chunkStart: number, imageCount: number): Tile[] {
  const tiles: Tile[] = [];
  const imgs = Math.max(1, imageCount);
  const GY = GRID_LINE_STEP_ALONG;
  const GZ = GRID_LINE_STEP_DEPTH;

  const nyTotal = Math.max(2, Math.floor((2 * ROOM_HALF_HEIGHT) / GY));
  const zOrigin = Math.floor(chunkStart / GZ) * GZ;
  const nzTotal = Math.max(2, Math.ceil((chunkStart + WORLD_CHUNK - zOrigin) / GZ));

  const placeSide = (wall: "left" | "right", lane: number, attempts: number) => {
    const occ = new Set<string>();
    const key = (iy: number, iz: number) => `${iy}|${iz}`;
    const mark = (iy: number, iz: number, gh: number, gwd: number) => {
      for (let a = 0; a < gh; a += 1) {
        for (let b = 0; b < gwd; b += 1) {
          occ.add(key(iy + a, iz + b));
        }
      }
    };
    const inside = (iy: number, iz: number, gh: number, gwd: number, cy: number, cz: number) =>
      cy >= iy && cy < iy + gh && cz >= iz && cz < iz + gwd;
    /** No edge-adjacent tiles (4-neighbor gap of at least one empty cell between footprints). */
    const free = (iy: number, iz: number, gh: number, gwd: number) => {
      const dirs = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const;
      for (let a = 0; a < gh; a += 1) {
        for (let b = 0; b < gwd; b += 1) {
          const cy = iy + a;
          const cz = iz + b;
          if (occ.has(key(cy, cz))) {
            return false;
          }
          for (const [di, dj] of dirs) {
            const ny = cy + di;
            const nz = cz + dj;
            if (inside(iy, iz, gh, gwd, ny, nz)) {
              continue;
            }
            if (occ.has(key(ny, nz))) {
              return false;
            }
          }
        }
      }
      return true;
    };

    for (let k = 0; k < attempts; k += 1) {
      const rnd = cellRng(chunkStart, k, lane, 0);
      const [gwd, gh] = pickGridSpan(rnd);
      if (gwd > nzTotal || gh > nyTotal) {
        continue;
      }
      const iy = Math.floor(rnd() * Math.max(1, nyTotal - gh));
      const iz = Math.floor(rnd() * Math.max(1, nzTotal - gwd));
      if (!free(iy, iz, gh, gwd)) {
        continue;
      }
      mark(iy, iz, gh, gwd);
      const x = wall === "left" ? -ROOM_HALF_WIDTH : ROOM_HALF_WIDTH;
      const y = -ROOM_HALF_HEIGHT + (iy + gh / 2) * GY;
      const z = zOrigin + (iz + gwd / 2) * GZ;
      tiles.push({
        wall,
        x,
        y,
        z,
        w: gwd * GZ,
        h: gh * GY,
        imageIndex: Math.floor(rnd() * imgs),
      });
    }
  };

  placeSide("left", 20, 7);
  placeSide("right", 21, 7);

  return tiles;
}

function quantKey(n: number) {
  return Math.round(n * 1000);
}

/** Adjacent chunk windows reuse the same grid; drop duplicates. */
function dedupeTiles(tiles: Tile[]): Tile[] {
  const seen = new Set<string>();
  const out: Tile[] = [];
  for (const t of tiles) {
    const key = `${t.wall}|${quantKey(t.x)}|${quantKey(t.y)}|${quantKey(t.z)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function InfiniteGridRoom({ imageUrls }: InfiniteGridRoomProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imagesRef = useRef<LoadedImage[]>([]);
  /** Normalized pointer target (0–1) or center when cursor left the page. */
  const aimTargetRef = useRef({ x: 0.5, y: 0.5 });
  /** Smoothed aim used for yaw/pitch (lerped toward aimTargetRef each frame). */
  const aimRef = useRef({ x: 0.5, y: 0.5 });

  const fallbackImageUrls = useMemo(
    () =>
      imageUrls.length > 0
        ? imageUrls
        : [
            "https://images.unsplash.com/photo-1493666438817-866a91353ca9?auto=format&fit=crop&w=1200&q=80",
            "https://images.unsplash.com/photo-1494526585095-c41746248156?auto=format&fit=crop&w=1200&q=80",
            "https://images.unsplash.com/photo-1489515217757-5fd1be406fef?auto=format&fit=crop&w=1200&q=80",
            "https://images.unsplash.com/photo-1464802686167-b939a6910659?auto=format&fit=crop&w=1200&q=80",
            "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1200&q=80",
          ],
    [imageUrls],
  );

  useEffect(() => {
    let mounted = true;

    const loadImages = async () => {
      const loaded = await Promise.all(
        fallbackImageUrls.map(
          (url) =>
            new Promise<LoadedImage | null>((resolve) => {
              const img = new Image();
              img.crossOrigin = "anonymous";
              img.decoding = "async";
              img.loading = "eager";
              img.src = url;
              img.onload = () =>
                resolve({
                  element: img,
                  width: img.naturalWidth,
                  height: img.naturalHeight,
                });
              img.onerror = () => resolve(null);
            }),
        ),
      );

      if (mounted) {
        imagesRef.current = loaded.filter((img): img is LoadedImage => img !== null);
      }
    };

    void loadImages();

    return () => {
      mounted = false;
    };
  }, [fallbackImageUrls]);

  useEffect(() => {
    const norm = (e: PointerEvent) => {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      const x = Math.min(1, Math.max(0, e.clientX / w));
      const y = Math.min(1, Math.max(0, e.clientY / h));
      aimTargetRef.current = { x, y };
    };
    const recenter = () => {
      aimTargetRef.current = { x: 0.5, y: 0.5 };
    };
    window.addEventListener("pointermove", norm, { passive: true });
    document.addEventListener("pointerleave", recenter);
    return () => {
      window.removeEventListener("pointermove", norm);
      document.removeEventListener("pointerleave", recenter);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    let raf = 0;
    let lastFrameTime = performance.now();

    const draw = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
      lastFrameTime = now;
      const tg = aimTargetRef.current;
      const cur = aimRef.current;
      const a = 1 - Math.exp(-AIM_SMOOTH_RATE * dt);
      aimRef.current = {
        x: cur.x + (tg.x - cur.x) * a,
        y: cur.y + (tg.y - cur.y) * a,
      };

      const width = Math.max(1, Math.floor(window.innerWidth));
      const height = Math.max(1, Math.floor(window.innerHeight));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);

      const cx = width / 2;
      const cy = height / 2;
      const focal = Math.min(width, height) * 1.2;
      const depth = window.scrollY * SCROLL_FACTOR;

      const ax = aimRef.current.x;
      const ay = aimRef.current.y;
      const yaw = (0.5 - ax) * 2 * MAX_LOOK_YAW;
      const pitch = (ay - 0.5) * 2 * MAX_LOOK_PITCH;

      context.fillStyle = `rgb(${BG_RGB[0]},${BG_RGB[1]},${BG_RGB[2]})`;
      context.fillRect(0, 0, width, height);

      context.lineWidth = 1;

      const zStart =
        Math.floor((depth + DEPTH_NEAR) / GRID_LINE_STEP_DEPTH) *
        GRID_LINE_STEP_DEPTH;
      const zEnd = depth + DEPTH_FAR;

      for (
        let y = -ROOM_HALF_HEIGHT;
        y <= ROOM_HALF_HEIGHT + 0.01;
        y += GRID_LINE_STEP_ALONG
      ) {
        const leftSeg = clipWorldSegmentToVisible(
          -ROOM_HALF_WIDTH,
          y,
          DEPTH_NEAR,
          -ROOM_HALF_WIDTH,
          y,
          DEPTH_FAR,
          yaw,
          pitch,
        );
        if (leftSeg) {
          const leftNear = projectView(
            leftSeg.a[0],
            leftSeg.a[1],
            leftSeg.a[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          const leftFar = projectView(
            leftSeg.b[0],
            leftSeg.b[1],
            leftSeg.b[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          if (pointOk(leftNear) && pointOk(leftFar)) {
            strokeLineFadeToWhite(context, leftNear, leftFar);
          }
        }

        const rightSeg = clipWorldSegmentToVisible(
          ROOM_HALF_WIDTH,
          y,
          DEPTH_NEAR,
          ROOM_HALF_WIDTH,
          y,
          DEPTH_FAR,
          yaw,
          pitch,
        );
        if (rightSeg) {
          const rightNear = projectView(
            rightSeg.a[0],
            rightSeg.a[1],
            rightSeg.a[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          const rightFar = projectView(
            rightSeg.b[0],
            rightSeg.b[1],
            rightSeg.b[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          if (pointOk(rightNear) && pointOk(rightFar)) {
            strokeLineFadeToWhite(context, rightNear, rightFar);
          }
        }
      }

      for (
        let x = -ROOM_HALF_WIDTH;
        x <= ROOM_HALF_WIDTH + 0.01;
        x += GRID_LINE_STEP_ALONG
      ) {
        const topSeg = clipWorldSegmentToVisible(
          x,
          -ROOM_HALF_HEIGHT,
          DEPTH_NEAR,
          x,
          -ROOM_HALF_HEIGHT,
          DEPTH_FAR,
          yaw,
          pitch,
        );
        if (topSeg) {
          const topNear = projectView(
            topSeg.a[0],
            topSeg.a[1],
            topSeg.a[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          const topFar = projectView(
            topSeg.b[0],
            topSeg.b[1],
            topSeg.b[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          if (pointOk(topNear) && pointOk(topFar)) {
            strokeLineFadeToWhite(context, topNear, topFar);
          }
        }

        const bottomSeg = clipWorldSegmentToVisible(
          x,
          ROOM_HALF_HEIGHT,
          DEPTH_NEAR,
          x,
          ROOM_HALF_HEIGHT,
          DEPTH_FAR,
          yaw,
          pitch,
        );
        if (bottomSeg) {
          const bottomNear = projectView(
            bottomSeg.a[0],
            bottomSeg.a[1],
            bottomSeg.a[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          const bottomFar = projectView(
            bottomSeg.b[0],
            bottomSeg.b[1],
            bottomSeg.b[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          if (pointOk(bottomNear) && pointOk(bottomFar)) {
            strokeLineFadeToWhite(context, bottomNear, bottomFar);
          }
        }
      }

      for (let z = zStart; z <= zEnd; z += GRID_LINE_STEP_DEPTH) {
        const rz = z - depth;
        if (rz < DEPTH_NEAR || rz > DEPTH_FAR) {
          continue;
        }

        const hw = ROOM_HALF_WIDTH;
        const hh = ROOM_HALF_HEIGHT;
        const depthRingEdges: [number, number, number, number, number, number][] = [
          [-hw, -hh, rz, hw, -hh, rz],
          [hw, -hh, rz, hw, hh, rz],
          [hw, hh, rz, -hw, hh, rz],
          [-hw, hh, rz, -hw, -hh, rz],
        ];
        const ra = LINE_ALPHA_NEAR * depthFogAlpha(rz);
        context.strokeStyle = `rgba(${LINE_RGB_NEAR[0]},${LINE_RGB_NEAR[1]},${LINE_RGB_NEAR[2]},${ra})`;
        for (const [ax, ay, az, bx, by, bz] of depthRingEdges) {
          const seg = clipWorldSegmentToVisible(
            ax,
            ay,
            az,
            bx,
            by,
            bz,
            yaw,
            pitch,
          );
          if (!seg) {
            continue;
          }
          const p0 = projectView(
            seg.a[0],
            seg.a[1],
            seg.a[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          const p1 = projectView(
            seg.b[0],
            seg.b[1],
            seg.b[2],
            cx,
            cy,
            focal,
            yaw,
            pitch,
          );
          if (!pointOk(p0) || !pointOk(p1)) {
            continue;
          }
          context.beginPath();
          context.moveTo(p0.x, p0.y);
          context.lineTo(p1.x, p1.y);
          context.stroke();
        }
      }

      const chunkBase = Math.floor(depth / WORLD_CHUNK) * WORLD_CHUNK;
      const merged: Tile[] = [];
      for (let i = -IMAGE_CHUNK_HALO; i <= IMAGE_CHUNK_HALO; i += 1) {
        merged.push(
          ...createTiles(chunkBase + i * WORLD_CHUNK, imagesRef.current.length),
        );
      }
      const allTiles = dedupeTiles(merged);

      const visible = allTiles
        .map((tile) => ({ tile, rz: tile.z - depth }))
        .filter((item) => {
          const { tile, rz } = item;
          if (rz > DEPTH_FAR || rz < DEPTH_NEAR) {
            return false;
          }
          const hw = tile.w / 2;
          const hh = tile.h / 2;
          const minF = minForwardDepthTile(tile, rz, hw, hh, yaw, pitch);
          if (minF < CAMERA_FORWARD_NEAR) {
            return false;
          }
          return true;
        });
      visible.sort((a, b) => b.rz - a.rz);

      for (const { tile, rz } of visible) {
        const image = imagesRef.current[tile.imageIndex];
        if (!image) {
          continue;
        }

        const halfW = tile.w / 2;
        const halfH = tile.h / 2;

        const uv = computeUvFit(tile.w / tile.h, image.width / image.height);
        const fullQuad = screenQuadFromWorldUv(
          tile,
          rz,
          halfW,
          halfH,
          0,
          0,
          1,
          1,
          cx,
          cy,
          focal,
          yaw,
          pitch,
        );
        const fittedQuad = screenQuadFromWorldUv(
          tile,
          rz,
          halfW,
          halfH,
          uv.u0,
          uv.v0,
          uv.u1,
          uv.v1,
          cx,
          cy,
          focal,
          yaw,
          pitch,
        );
        if (
          !isQuadDrawableOnScreen(fullQuad, width, height) ||
          !isQuadDrawableOnScreen(fittedQuad, width, height)
        ) {
          continue;
        }

        drawImagePerspectiveSimple(context, dpr, image, fittedQuad, 1);
      }

      raf = window.requestAnimationFrame(draw);
    };

    raf = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        style={{
          position: "fixed",
          inset: 0,
          width: "100vw",
          height: "100vh",
          display: "block",
        }}
      />
      <div
        aria-hidden
        style={{
          height: "28000px",
          width: "1px",
        }}
      />
    </>
  );
}
