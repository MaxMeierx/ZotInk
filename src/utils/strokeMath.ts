export interface StrokeSample {
  x: number;
  y: number;
  pressure: number; // 0.05 ~ 1.0
}

export interface StrokeRenderParams {
  pressureStrength?: number; // 0.2 ~ 1.8 (default 1.0)
  smoothing?: number; // 0.0 ~ 0.9 (default 0.45)
  taper?: number; // 0.0 ~ 1.0 (default 0.55)
}

/**
 * Generates a smooth closed SVG path string for a variable-width pressure-sensitive fountain pen stroke.
 * Works identically on live Canvas (via Path2D), persisted SVG layer, and exported annotated PDF!
 */
export function buildPressureStrokePath(
  points: StrokeSample[],
  baseWidth: number,
  usePressure: boolean,
  params: StrokeRenderParams = {},
): string {
  if (points.length === 0) return '';

  const strength = Math.max(0.2, Math.min(1.8, params.pressureStrength ?? 1.0));
  const smoothing = Math.max(0.0, Math.min(0.9, params.smoothing ?? 0.45));
  const taperAmt = Math.max(0.0, Math.min(1.0, params.taper ?? 0.55));

  // Higher strength widens the contrast between light and heavy strokes
  const minR = Math.max(0.35, baseWidth * Math.max(0.12, 0.48 - 0.26 * strength));
  const maxR = Math.max(minR + 0.4, baseWidth * (0.52 + 0.42 * strength));

  if (points.length === 1) {
    const p = points[0];
    const r = usePressure
      ? minR + (maxR - minR) * Math.max(0.1, Math.min(1, p.pressure || 0.5))
      : baseWidth * 0.5;
    return `M ${(p.x - r).toFixed(1)} ${p.y.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(p.x + r).toFixed(1)} ${p.y.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(p.x - r).toFixed(1)} ${p.y.toFixed(1)} Z`;
  }

  // Optional coordinate smoothing pass for steady handwriting
  const smoothPts: StrokeSample[] = [];
  const coordAlpha = 1 - smoothing * 0.65;
  for (let i = 0; i < points.length; i++) {
    if (i === 0 || i === points.length - 1 || smoothing <= 0.05) {
      smoothPts.push(points[i]);
    } else {
      const prev = smoothPts[i - 1];
      smoothPts.push({
        x: prev.x * (1 - coordAlpha) + points[i].x * coordAlpha,
        y: prev.y * (1 - coordAlpha) + points[i].y * coordAlpha,
        pressure: points[i].pressure,
      });
    }
  }

  // Smooth radii using EMA + configurable start/end taper
  const smoothedR: number[] = [];
  let prevR = baseWidth * 0.5;
  const radiusBlend = 1 - smoothing * 0.6;
  for (let i = 0; i < smoothPts.length; i++) {
    const p = smoothPts[i];
    let targetR = baseWidth * 0.5;
    if (usePressure) {
      const rawP = Math.max(0.08, Math.min(1, p.pressure || 0.5));
      let taperFactor = 1;
      if (taperAmt > 0.02) {
        if (i === 0 || i === smoothPts.length - 1) {
          taperFactor = 1 - taperAmt * 0.62;
        } else if (i === 1 || i === smoothPts.length - 2) {
          taperFactor = 1 - taperAmt * 0.28;
        }
      }
      targetR = (minR + (maxR - minR) * Math.pow(rawP, 0.85)) * taperFactor;
    }
    const r = i === 0 ? targetR : prevR * (1 - radiusBlend) + targetR * radiusBlend;
    smoothedR.push(Math.max(0.3, r));
    prevR = r;
  }

  const leftPts: Array<[number, number]> = [];
  const rightPts: Array<[number, number]> = [];

  for (let i = 0; i < smoothPts.length; i++) {
    const prev = smoothPts[Math.max(0, i - 1)];
    const next = smoothPts[Math.min(smoothPts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const r = smoothedR[i];

    leftPts.push([smoothPts[i].x + nx * r, smoothPts[i].y + ny * r]);
    rightPts.push([smoothPts[i].x - nx * r, smoothPts[i].y - ny * r]);
  }

  const parts: string[] = [];
  parts.push(`M ${leftPts[0][0].toFixed(1)} ${leftPts[0][1].toFixed(1)}`);

  for (let i = 1; i < leftPts.length - 1; i++) {
    const midX = (leftPts[i][0] + leftPts[i + 1][0]) / 2;
    const midY = (leftPts[i][1] + leftPts[i + 1][1]) / 2;
    parts.push(
      `Q ${leftPts[i][0].toFixed(1)} ${leftPts[i][1].toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`,
    );
  }
  const lastL = leftPts[leftPts.length - 1];
  const lastP = smoothPts[smoothPts.length - 1];
  const lastR = rightPts[rightPts.length - 1];
  parts.push(`L ${lastL[0].toFixed(1)} ${lastL[1].toFixed(1)}`);
  parts.push(
    `Q ${lastP.x.toFixed(1)} ${lastP.y.toFixed(1)} ${lastR[0].toFixed(1)} ${lastR[1].toFixed(1)}`,
  );

  for (let i = rightPts.length - 2; i > 0; i--) {
    const midX = (rightPts[i][0] + rightPts[i - 1][0]) / 2;
    const midY = (rightPts[i][1] + rightPts[i - 1][1]) / 2;
    parts.push(
      `Q ${rightPts[i][0].toFixed(1)} ${rightPts[i][1].toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`,
    );
  }
  const firstR = rightPts[0];
  const firstP = smoothPts[0];
  parts.push(`L ${firstR[0].toFixed(1)} ${firstR[1].toFixed(1)}`);
  parts.push(
    `Q ${firstP.x.toFixed(1)} ${firstP.y.toFixed(1)} ${leftPts[0][0].toFixed(1)} ${leftPts[0][1].toFixed(1)} Z`,
  );

  return parts.join(' ');
}

/**
 * Builds crisp Zotero-compatible ink paths for a rectangle or an arrow in viewport coords.
 */
export function buildRectViewportPaths(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Array<Array<[number, number]>> {
  return [
    [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
      [x1, y1],
    ],
  ];
}

export function buildArrowViewportPaths(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Array<Array<[number, number]>> {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 4) return [];
  const headLen = Math.min(20, Math.max(8, len * 0.25));
  const angle = Math.atan2(dy, dx);
  const spread = Math.PI / 6.5;

  const wing1: [number, number] = [
    x2 - headLen * Math.cos(angle - spread),
    y2 - headLen * Math.sin(angle - spread),
  ];
  const wing2: [number, number] = [
    x2 - headLen * Math.cos(angle + spread),
    y2 - headLen * Math.sin(angle + spread),
  ];

  return [
    [
      [x1, y1],
      [x2, y2],
    ],
    [wing1, [x2, y2], wing2],
  ];
}
