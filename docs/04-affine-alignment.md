# Affine 3-Star Alignment Transform

## Priority: 4 (Critical) | Accuracy Gain: 5° → 0.1–0.5° | Effort: Medium

## The Problem

The current alignment in `context/alignment-context.tsx:33-62` computes a **simple mean offset**:

```typescript
// Current implementation — averages offsets across all points
let sumAzDiff = 0;
let sumAltDiff = 0;
alignmentPoints.forEach(point => {
  sumAzDiff += point.deviceAz - point.calculatedAz;
  sumAltDiff += point.deviceAlt - point.calculatedAlt;
});
return {
  azOffset: sumAzDiff / alignmentPoints.length,
  altOffset: sumAltDiff / alignmentPoints.length,
};
```

This only corrects for **constant translation** (a uniform shift in azimuth and altitude). It cannot correct for:

- **Rotation** — device axes not aligned with true Az/Alt axes
- **Scale** — systematic over/under-reporting of angles (common with magnetometers)
- **Skew** — non-orthogonality between the device's measured Az and Alt

Real telescope goto systems (EQMOD, Celestron, Meade) use **affine transformations** computed from 3+ alignment stars. This is the same math that makes $200 goto mounts achieve arcminute accuracy with mediocre encoders.

## The Solution: Affine Transformation

An affine transformation in 2D maps points from one coordinate space to another, correcting for translation, rotation, scale, and skew simultaneously.

### Mathematical Model

```
⎡ Az_corrected  ⎤   ⎡ a  b ⎤   ⎡ Az_device  ⎤   ⎡ tx ⎤
⎢               ⎥ = ⎢      ⎥ · ⎢            ⎥ + ⎢    ⎥
⎣ Alt_corrected ⎦   ⎣ c  d ⎦   ⎣ Alt_device ⎦   ⎣ ty ⎦
```

Or equivalently in homogeneous coordinates:

```
⎡ Az_corrected  ⎤   ⎡ a  b  tx ⎤   ⎡ Az_device  ⎤
⎢ Alt_corrected ⎥ = ⎢ c  d  ty ⎥ · ⎢ Alt_device ⎥
⎣ 1             ⎦   ⎣ 0  0   1 ⎦   ⎣ 1          ⎦
```

There are **6 unknowns** (a, b, c, d, tx, ty). With 3 alignment stars (each providing 2 equations), we have exactly 6 equations — a uniquely determined system.

### What Each Component Corrects

- **tx, ty** — Constant offset (translation). This is what the current simple offset does.
- **a, d** — Scale along Az and Alt axes. Corrects systematic angle compression/expansion.
- **b, c** — Rotation and skew. Corrects axis misalignment.

For a pure rotation by angle θ with uniform scale s:
```
a = s·cos(θ), b = -s·sin(θ), c = s·sin(θ), d = s·cos(θ)
```

## Implementation

### Core Transform Computation

Given 3 alignment points with device-measured and catalog-calculated positions:

```typescript
interface AffineTransform {
  matrix: [[number, number], [number, number]]; // 2×2 rotation+scale+skew
  offset: [number, number];                      // translation [tx, ty]
}

/**
 * Compute the affine transform from 3 alignment stars.
 *
 * device:  3 points [[az1, alt1], [az2, alt2], [az3, alt3]] — measured by phone
 * catalog: 3 points [[az1, alt1], [az2, alt2], [az3, alt3]] — calculated from RA/Dec
 *
 * Returns the transform such that: catalog = matrix · device + offset
 */
function computeAffineTransform(
  device: [number, number][],
  catalog: [number, number][]
): AffineTransform {
  // Vectors from point 0 to points 1 and 2 (device space)
  const dx1 = device[1][0] - device[0][0];
  const dy1 = device[1][1] - device[0][1];
  const dx2 = device[2][0] - device[0][0];
  const dy2 = device[2][1] - device[0][1];

  // Same vectors in catalog space
  const cx1 = catalog[1][0] - catalog[0][0];
  const cy1 = catalog[1][1] - catalog[0][1];
  const cx2 = catalog[2][0] - catalog[0][0];
  const cy2 = catalog[2][1] - catalog[0][1];

  // Determinant of device vectors
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-10) {
    // Points are collinear — fall back to simple offset
    return {
      matrix: [[1, 0], [0, 1]],
      offset: [
        catalog[0][0] - device[0][0],
        catalog[0][1] - device[0][1],
      ],
    };
  }

  // Solve for the 2×2 matrix A where A · [dx, dy]ᵀ = [cx, cy]ᵀ
  const a = (cx1 * dy2 - cx2 * dy1) / det;
  const b = (cx2 * dx1 - cx1 * dx2) / det;
  const c = (cy1 * dy2 - cy2 * dy1) / det;
  const d = (cy2 * dx1 - cy1 * dx2) / det;

  // Translation: offset = catalog[0] - A · device[0]
  const tx = catalog[0][0] - a * device[0][0] - b * device[0][1];
  const ty = catalog[0][1] - c * device[0][0] - d * device[0][1];

  return {
    matrix: [[a, b], [c, d]],
    offset: [tx, ty],
  };
}

/**
 * Apply the affine transform to convert device readings to corrected coordinates.
 */
function applyAffineTransform(
  transform: AffineTransform,
  deviceAz: number,
  deviceAlt: number
): { az: number; alt: number } {
  const { matrix, offset } = transform;
  return {
    az: matrix[0][0] * deviceAz + matrix[0][1] * deviceAlt + offset[0],
    alt: matrix[1][0] * deviceAz + matrix[1][1] * deviceAlt + offset[1],
  };
}
```

### Azimuth Wrapping Consideration

Azimuth wraps at 360°/0°. If alignment points straddle this boundary (e.g., one at 350°, another at 10°), the simple difference is wrong. Normalize deltas before computing the transform:

```typescript
/**
 * Normalize azimuth differences to handle the 360°/0° wraparound.
 * Returns adjusted device and catalog arrays where azimuths are
 * unwrapped relative to the first point.
 */
function unwrapAzimuth(
  device: [number, number][],
  catalog: [number, number][]
): { device: [number, number][]; catalog: [number, number][] } {
  const unwrap = (points: [number, number][]): [number, number][] => {
    const ref = points[0][0];
    return points.map(([az, alt]) => {
      let delta = az - ref;
      while (delta > 180) delta -= 360;
      while (delta < -180) delta += 360;
      return [ref + delta, alt];
    });
  };

  return {
    device: unwrap(device),
    catalog: unwrap(catalog),
  };
}
```

### Integration with AlignmentProvider

Replace the current `getOffsets()` with an `applyCorrection()` method:

```typescript
// Updated AlignmentContext
type AlignmentState = {
  alignmentPoints: AlignmentPoint[];
  addAlignmentPoint: (point: AlignmentPoint) => void;
  clearAlignment: () => void;
  correctPosition: (deviceAz: number, deviceAlt: number) => { az: number; alt: number };
  getAlignmentQuality: () => 'none' | '1-star' | '2-star' | '3-star';
};

const correctPosition = (deviceAz: number, deviceAlt: number) => {
  const points = alignmentPoints;

  if (points.length === 0) {
    // No alignment — return as-is
    return { az: deviceAz, alt: deviceAlt };
  }

  if (points.length === 1) {
    // 1-star: simple offset (current behavior)
    const p = points[0];
    return {
      az: deviceAz + (p.calculatedAz - p.deviceAz),
      alt: deviceAlt + (p.calculatedAlt - p.deviceAlt),
    };
  }

  if (points.length === 2) {
    // 2-star: average offset (improved, could also do rotation-only)
    const azOff = points.reduce((s, p) => s + (p.calculatedAz - p.deviceAz), 0) / 2;
    const altOff = points.reduce((s, p) => s + (p.calculatedAlt - p.deviceAlt), 0) / 2;
    return {
      az: deviceAz + azOff,
      alt: deviceAlt + altOff,
    };
  }

  // 3+ stars: full affine transform using nearest 3 points
  const devicePts: [number, number][] = points.map(p => [p.deviceAz, p.deviceAlt]);
  const catalogPts: [number, number][] = points.map(p => [p.calculatedAz, p.calculatedAlt]);

  if (points.length === 3) {
    // Exactly 3: use all three
    const { device: dUnwrap, catalog: cUnwrap } = unwrapAzimuth(devicePts, catalogPts);
    const transform = computeAffineTransform(dUnwrap, cUnwrap);
    return applyAffineTransform(transform, deviceAz, deviceAlt);
  }

  // 4+ stars: find the 3 nearest to the current position and use those
  // (see doc 07-nstar-alignment.md for the full N-star approach)
  const nearest = findNearestThree(devicePts, catalogPts, deviceAz, deviceAlt);
  const transform = computeAffineTransform(nearest.device, nearest.catalog);
  return applyAffineTransform(transform, deviceAz, deviceAlt);
};
```

### Usage in Observe Screen

In `observe.tsx`, replace the simple offset application:

```typescript
// BEFORE (current):
const currentAlt = altitudeDeg + altOffset;
let currentAz = headingDeg + azOffset;

// AFTER (with affine alignment):
const { az: currentAz, alt: currentAlt } = correctPosition(headingDeg, altitudeDeg);
```

## Choosing Good Alignment Stars

The quality of the affine transform depends heavily on the geometry of the 3 alignment stars. Guidelines:

1. **Spread them out**: Stars should form a large triangle on the sky, not a narrow sliver
2. **Bracket the target**: Ideally the target falls inside the triangle formed by the 3 stars
3. **Avoid collinear stars**: Stars along a line (similar azimuth or altitude) produce a degenerate transform
4. **Use bright, easy-to-find stars**: Alignment stars must be visually confirmed in the eyepiece

### Automatic Star Recommendation

Given the user's current sky and selected target, recommend 3 alignment stars that form a well-conditioned triangle around the target:

```typescript
function recommendAlignmentStars(
  targetAz: number,
  targetAlt: number,
  availableStars: { star: CatalogItem; az: number; alt: number }[]
): CatalogItem[] {
  // Filter to visible stars (alt > 10°)
  const visible = availableStars.filter(s => s.alt > 10);

  // Find 3 stars that:
  // 1. Form a large triangle (maximize minimum angle)
  // 2. Bracket the target (target inside triangle)
  // 3. Are reasonably bright (already handled by ALIGNMENT_STARS catalog)

  let bestTriangle: CatalogItem[] = [];
  let bestScore = -Infinity;

  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      for (let k = j + 1; k < visible.length; k++) {
        const tri = [visible[i], visible[j], visible[k]];
        const score = triangleScore(tri, targetAz, targetAlt);
        if (score > bestScore) {
          bestScore = score;
          bestTriangle = tri.map(t => t.star);
        }
      }
    }
  }

  return bestTriangle;
}
```

## Accuracy Comparison

| Alignment Method | Typical Accuracy | Corrects |
|---|---|---|
| None | 5–15° | Nothing |
| 1-star offset (current) | 2–5° | Translation only |
| Mean offset N-star (current) | 2–4° | Averaged translation |
| **3-star affine** | **0.1–0.5°** | Translation + rotation + scale + skew |
| N-star triangulated | 0.1–0.3° | Local affine everywhere |

The jump from simple offset to affine is the single largest accuracy improvement from alignment — potentially **10–50x better** within the alignment triangle.

## Diagnostic: Transform Quality

After computing the transform, you can analyze it to detect problems:

```typescript
function analyzeTransform(t: AffineTransform): {
  rotation: number;      // degrees of axis rotation
  scaleAz: number;       // scale factor along Az
  scaleAlt: number;      // scale factor along Alt
  skew: number;          // degrees of non-orthogonality
  condition: number;     // matrix condition number (lower = better)
} {
  const [[a, b], [c, d]] = t.matrix;

  // SVD-like analysis
  const rotation = Math.atan2(c - b, a + d) * (180 / Math.PI);
  const scaleAz = Math.sqrt(a*a + c*c);
  const scaleAlt = Math.sqrt(b*b + d*d);
  const skew = Math.atan2(a*b + c*d, a*d - b*c) * (180 / Math.PI);
  const condition = Math.max(scaleAz, scaleAlt) / Math.min(scaleAz, scaleAlt);

  return { rotation, scaleAz, scaleAlt, skew, condition };
}
```

Display this in the alignment screen so users can see:
- "Rotation correction: 3.2°" — how much the device axes differ from true Az/Alt
- "Scale: Az 0.98×, Alt 1.02×" — angle compression/expansion
- "Condition: 1.04" — close to 1.0 is good; above 3.0 suggests poor star geometry

## References

- [EQMOD Alignment Models (PDF)](https://eq-mod.sourceforge.net/docs/eqmod_alignment_models.pdf)
- [EQMOD 3-Star Alignment Accuracy](https://eq-mod.sourceforge.net/eqmod_3star.html)
- [Taki's Alignment Method (Japanese amateur astronomy classic)](http://takitoshimi.starfree.jp/matrix/matrix_method_rev_e.pdf)
- [Telescope Pointing — Patrick Wallace](https://sites.astro.caltech.edu/~srk/TP/Literature/Wallace_Telescope_Pointing.pdf)
