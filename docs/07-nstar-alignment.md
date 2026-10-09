# N-Star Triangulated Alignment

## Priority: 7 (Important) | Accuracy Gain: Consistency across full sky | Effort: Medium

## The Problem

The 3-star affine transform (see `04-affine-alignment.md`) works excellently **within the triangle** formed by the 3 alignment stars but degrades outside it. A single global affine also can't model local distortions — the phone's magnetic environment may differ when pointing east vs. west, or the mounting may flex at different altitudes.

With the current system, if a user adds 4+ alignment points, they're averaged into a simple offset (`alignment-context.tsx:47-62`), throwing away the geometric information.

## The Solution: N-Star Triangulation

This is the approach used by EQMOD (the most popular open-source telescope mount controller). The idea:

1. Store **all** alignment points in a pool
2. For each target, find the **3 nearest** alignment points
3. Compute a **local affine transform** from those 3 points
4. Apply that local transform to the target

This gives excellent accuracy everywhere because the transform is always computed from the most relevant nearby calibration data.

## Algorithm

### Step 1: Store All Points

Keep all alignment points as-is (no averaging):

```typescript
type AlignmentPoint = {
  star: CatalogItem;
  deviceAz: number;
  deviceAlt: number;
  calculatedAz: number;
  calculatedAlt: number;
};

// Just store them in an array — no processing needed at add time
const alignmentPoints: AlignmentPoint[] = [];
```

### Step 2: Find the 3 Nearest Points

When correcting a position, find the 3 alignment points closest to the current device reading:

```typescript
/**
 * Angular distance between two points on the sphere (degrees).
 * Uses a simplified formula adequate for small-to-moderate separations.
 */
function angularDistance(
  az1: number, alt1: number,
  az2: number, alt2: number
): number {
  const dAz = az1 - az2;
  const dAlt = alt1 - alt2;

  // For points within ~30° of each other, Pythagorean approx is fine.
  // Weight azimuth by cos(altitude) to account for convergence at the pole.
  const cosAlt = Math.cos((alt1 + alt2) / 2 * Math.PI / 180);
  return Math.sqrt((dAz * cosAlt) ** 2 + dAlt ** 2);
}

/**
 * Find the 3 nearest alignment points to a given position.
 * Returns indices into the alignment array.
 */
function findNearestThree(
  points: AlignmentPoint[],
  targetAz: number,
  targetAlt: number
): [number, number, number] {
  // Compute distances
  const distances = points.map((p, i) => ({
    index: i,
    dist: angularDistance(p.deviceAz, p.deviceAlt, targetAz, targetAlt),
  }));

  // Sort by distance
  distances.sort((a, b) => a.dist - b.dist);

  // Return the 3 nearest
  return [distances[0].index, distances[1].index, distances[2].index];
}
```

### Step 3: Validate the Triangle

The 3 nearest points might form a degenerate triangle (collinear or very thin). Check the triangle quality before using the affine transform:

```typescript
/**
 * Check if 3 points form a well-conditioned triangle.
 * Returns the minimum angle of the triangle in degrees.
 * A minimum angle > 15° is considered acceptable.
 */
function triangleMinAngle(
  p1: [number, number],
  p2: [number, number],
  p3: [number, number]
): number {
  // Side lengths
  const a = Math.hypot(p2[0] - p3[0], p2[1] - p3[1]);
  const b = Math.hypot(p1[0] - p3[0], p1[1] - p3[1]);
  const c = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);

  if (a < 1e-6 || b < 1e-6 || c < 1e-6) return 0;

  // Angles via law of cosines
  const cosA = (b*b + c*c - a*a) / (2*b*c);
  const cosB = (a*a + c*c - b*b) / (2*a*c);
  const cosC = (a*a + b*b - c*c) / (2*a*b);

  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  const angA = Math.acos(clamp(cosA)) * 180 / Math.PI;
  const angB = Math.acos(clamp(cosB)) * 180 / Math.PI;
  const angC = Math.acos(clamp(cosC)) * 180 / Math.PI;

  return Math.min(angA, angB, angC);
}
```

### Step 4: Compute and Apply Local Affine Transform

```typescript
function correctPositionNStar(
  points: AlignmentPoint[],
  deviceAz: number,
  deviceAlt: number
): { az: number; alt: number } {
  if (points.length === 0) {
    return { az: deviceAz, alt: deviceAlt };
  }

  if (points.length === 1) {
    // 1-star: simple offset
    const p = points[0];
    return {
      az: deviceAz + (p.calculatedAz - p.deviceAz),
      alt: deviceAlt + (p.calculatedAlt - p.deviceAlt),
    };
  }

  if (points.length === 2) {
    // 2-star: weighted average offset
    const azOff = (
      (points[0].calculatedAz - points[0].deviceAz) +
      (points[1].calculatedAz - points[1].deviceAz)
    ) / 2;
    const altOff = (
      (points[0].calculatedAlt - points[0].deviceAlt) +
      (points[1].calculatedAlt - points[1].deviceAlt)
    ) / 2;
    return {
      az: deviceAz + azOff,
      alt: deviceAlt + altOff,
    };
  }

  // 3+ stars: find nearest 3, compute local affine transform
  const [i, j, k] = findNearestThree(points, deviceAz, deviceAlt);

  const devicePts: [number, number][] = [
    [points[i].deviceAz, points[i].deviceAlt],
    [points[j].deviceAz, points[j].deviceAlt],
    [points[k].deviceAz, points[k].deviceAlt],
  ];

  const catalogPts: [number, number][] = [
    [points[i].calculatedAz, points[i].calculatedAlt],
    [points[j].calculatedAz, points[j].calculatedAlt],
    [points[k].calculatedAz, points[k].calculatedAlt],
  ];

  // Check triangle quality
  const minAngle = triangleMinAngle(devicePts[0], devicePts[1], devicePts[2]);

  if (minAngle < 10) {
    // Degenerate triangle — fall back to weighted average of the 3 offsets
    const pts = [points[i], points[j], points[k]];
    const dists = pts.map(p =>
      angularDistance(p.deviceAz, p.deviceAlt, deviceAz, deviceAlt)
    );
    const totalInvDist = dists.reduce((s, d) => s + 1 / (d + 0.01), 0);
    const weights = dists.map(d => (1 / (d + 0.01)) / totalInvDist);

    const azOff = pts.reduce((s, p, idx) =>
      s + weights[idx] * (p.calculatedAz - p.deviceAz), 0);
    const altOff = pts.reduce((s, p, idx) =>
      s + weights[idx] * (p.calculatedAlt - p.deviceAlt), 0);

    return {
      az: deviceAz + azOff,
      alt: deviceAlt + altOff,
    };
  }

  // Handle azimuth wrapping for the affine computation
  const { device: dUnwrap, catalog: cUnwrap } = unwrapAzimuth(devicePts, catalogPts);

  // Compute and apply affine transform
  const transform = computeAffineTransform(dUnwrap, cUnwrap);
  const result = applyAffineTransform(transform, deviceAz, deviceAlt);

  // Normalize azimuth back to [0, 360)
  return {
    az: ((result.az % 360) + 360) % 360,
    alt: result.alt,
  };
}
```

## Optimal Alignment Star Distribution

For the best N-star alignment, stars should be:

1. **Evenly distributed** across the visible sky
2. **At various altitudes** (some high, some low)
3. **At various azimuths** (north, south, east, west)
4. **Bright and easy to identify** in the eyepiece

### Recommended Strategy for Users

Show users a sky-map visualization of their alignment points and suggest gaps to fill:

```typescript
/**
 * Analyze the sky coverage of alignment points and suggest
 * where the next alignment star should be.
 */
function suggestNextAlignmentRegion(
  points: AlignmentPoint[]
): { suggestedAz: number; suggestedAlt: number; reason: string } {
  if (points.length === 0) {
    return { suggestedAz: 0, suggestedAlt: 45, reason: 'Start with any bright star' };
  }

  if (points.length === 1) {
    // Second point should be far from the first
    const p = points[0];
    return {
      suggestedAz: (p.deviceAz + 180) % 360,
      suggestedAlt: p.deviceAlt > 45 ? 20 : 60,
      reason: 'Choose a star on the opposite side of the sky',
    };
  }

  if (points.length === 2) {
    // Third point should form a large triangle with the first two
    const midAz = (points[0].deviceAz + points[1].deviceAz) / 2;
    const midAlt = (points[0].deviceAlt + points[1].deviceAlt) / 2;
    return {
      suggestedAz: (midAz + 120) % 360,
      suggestedAlt: midAlt > 40 ? 15 : 65,
      reason: 'Choose a star that makes a wide triangle with existing points',
    };
  }

  // 3+ points: find the largest "empty" region
  // Simple approach: divide sky into sectors and find emptiest
  const sectors = 8; // 8 azimuth sectors × 3 altitude bands = 24 regions
  const altBands = 3;
  const coverage: boolean[][] = Array.from({ length: sectors },
    () => Array(altBands).fill(false)
  );

  for (const p of points) {
    const azSector = Math.floor(((p.deviceAz % 360) / 360) * sectors);
    const altBand = p.deviceAlt < 25 ? 0 : p.deviceAlt < 55 ? 1 : 2;
    coverage[azSector][altBand] = true;
  }

  // Find first empty region
  for (let a = 0; a < sectors; a++) {
    for (let b = 0; b < altBands; b++) {
      if (!coverage[a][b]) {
        return {
          suggestedAz: (a + 0.5) * (360 / sectors),
          suggestedAlt: [15, 40, 65][b],
          reason: `Fill gap in sky coverage`,
        };
      }
    }
  }

  return {
    suggestedAz: 0,
    suggestedAlt: 45,
    reason: 'Good coverage! Add more stars to improve local accuracy.',
  };
}
```

## Alignment Quality Metrics

With N-star alignment, provide richer quality information:

```typescript
function getAlignmentMetrics(points: AlignmentPoint[]): {
  count: number;
  quality: 'none' | 'basic' | 'good' | 'excellent';
  skyCoverage: number;       // 0-1, fraction of sky sectors covered
  avgResidual: number;       // degrees, average transform residual
  maxResidual: number;       // degrees, worst-case residual
} {
  if (points.length === 0) return {
    count: 0, quality: 'none', skyCoverage: 0, avgResidual: Infinity, maxResidual: Infinity
  };

  // Sky coverage (same sector approach as above)
  const sectors = 8;
  const altBands = 3;
  const covered = new Set<string>();
  for (const p of points) {
    const azS = Math.floor(((p.deviceAz % 360) / 360) * sectors);
    const altB = p.deviceAlt < 25 ? 0 : p.deviceAlt < 55 ? 1 : 2;
    covered.add(`${azS},${altB}`);
  }
  const skyCoverage = covered.size / (sectors * altBands);

  // Leave-one-out cross-validation residuals (for 4+ points)
  let avgResidual = 0;
  let maxResidual = 0;

  if (points.length >= 4) {
    for (let i = 0; i < points.length; i++) {
      const others = points.filter((_, idx) => idx !== i);
      const predicted = correctPositionNStar(others, points[i].deviceAz, points[i].deviceAlt);
      const residual = angularDistance(
        predicted.az, predicted.alt,
        points[i].calculatedAz, points[i].calculatedAlt
      );
      avgResidual += residual;
      maxResidual = Math.max(maxResidual, residual);
    }
    avgResidual /= points.length;
  }

  const quality =
    points.length < 3 ? 'basic' :
    skyCoverage > 0.5 && avgResidual < 0.5 ? 'excellent' :
    skyCoverage > 0.3 ? 'good' : 'basic';

  return { count: points.length, quality, skyCoverage, avgResidual, maxResidual };
}
```

## Performance

For N alignment points:
- Finding 3 nearest: O(N) — trivial for N < 100
- Computing affine transform: O(1) — just matrix math
- Total per correction: O(N) — easily < 1ms even for 50 alignment stars

No performance concerns even at 60 Hz update rate.

## Comparison with Current System

| Aspect | Current (mean offset) | N-Star Triangulated |
|---|---|---|
| Points used | All averaged | Nearest 3 to target |
| Correction model | Translation only | Full affine per region |
| Accuracy inside triangle | N/A | 0.1–0.3° |
| Accuracy outside triangle | 2–5° | Degrades gracefully |
| Sky-position-dependent errors | Ignored | Corrected locally |
| Adding more points | Marginal improvement | Significant improvement |
| Fallback for < 3 points | Same as current | Same as current |

## References

- [EQMOD N-Point Alignment](https://eq-mod.sourceforge.net/eqmod_3star.html)
- [EQMOD Alignment Models (PDF)](https://eq-mod.sourceforge.net/docs/eqmod_alignment_models.pdf)
- [Taki's Matrix Method for Telescope Alignment](http://takitoshimi.starfree.jp/matrix/matrix_method_rev_e.pdf)
