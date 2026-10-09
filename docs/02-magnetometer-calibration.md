# Magnetometer Hard/Soft Iron Calibration

## Priority: 2 (Critical) | Accuracy Gain: 5–20° | Effort: Low–Medium

## The Problem

Phone magnetometers are corrupted by magnetic interference from the device itself and nearby objects. Without calibration, heading can be off by **5–30°** depending on which direction the phone faces, and the error is **not constant** — it changes with heading direction.

Currently the app has no magnetometer calibration at all. The raw magnetometer values go directly into `azimuthFromAccelMag()` at `lib/orientation.ts:112`.

### Hard Iron Effects

Permanent magnets or magnetized materials near the sensor (phone speaker, case magnets, magnetic clasps) create a **constant offset**. The measurement sphere is shifted away from the origin.

**Visualization**: Instead of magnetometer points forming a sphere centered at (0,0,0), they form a sphere centered at (bx, by, bz).

Effect: 5–30° heading bias that varies with heading direction.

### Soft Iron Effects

Ferromagnetic materials near the sensor (phone chassis, battery, PCB traces) **distort** the Earth's field differently depending on direction. The measurement sphere is warped into an **ellipsoid**.

**Visualization**: Instead of a sphere, data points form an egg or football shape.

Effect: Additional 2–10° heading-dependent error.

## Calibration Math

### The Model

Uncalibrated magnetometer data lies on an ellipsoid:

```
(m - b)ᵀ · A · (m - b) = |B|²
```

Where:
- `m` = raw magnetometer measurement `[mx, my, mz]`
- `b` = hard iron offset vector `[bx, by, bz]`
- `A` = soft iron distortion matrix (3×3 symmetric positive-definite)
- `|B|` = expected Earth field magnitude

The calibration goal is to find `b` and a correction matrix `W` such that:

```
m_calibrated = W · (m_raw - b)
```

This transforms the offset ellipsoid back into a sphere centered at the origin.

## Implementation: Hard Iron Only (Simple, High Impact)

This captures the majority of the error (~50–80%) with minimal code.

### Algorithm

Collect magnetometer samples across many orientations, then compute the center of the bounding box:

```typescript
type Vec3 = { x: number; y: number; z: number };

interface MagCalibration {
  offset: Vec3;        // hard iron offset to subtract
  timestamp: number;   // when calibration was performed
  sampleCount: number; // how many samples were used
}

function calibrateHardIron(samples: Vec3[]): MagCalibration {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (const s of samples) {
    minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
    minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y);
    minZ = Math.min(minZ, s.z); maxZ = Math.max(maxZ, s.z);
  }

  return {
    offset: {
      x: (maxX + minX) / 2,
      y: (maxY + minY) / 2,
      z: (maxZ + minZ) / 2,
    },
    timestamp: Date.now(),
    sampleCount: samples.length,
  };
}

function applyHardIronCalibration(raw: Vec3, cal: MagCalibration): Vec3 {
  return {
    x: raw.x - cal.offset.x,
    y: raw.y - cal.offset.y,
    z: raw.z - cal.offset.z,
  };
}
```

### Calibration Procedure (User-Facing)

1. Display a "Calibrate Compass" screen in Settings
2. Instruct user: "Slowly rotate your phone through all orientations — trace a figure-8 in the air"
3. Collect 200–500 magnetometer samples (~5–10 seconds at 50Hz)
4. Compute the hard iron offset
5. Persist to AsyncStorage
6. Apply to all magnetometer readings before orientation calculation

### Quality Check

After calibration, verify the data is reasonable:

```typescript
function validateCalibration(samples: Vec3[], cal: MagCalibration): {
  valid: boolean;
  sphericity: number; // 1.0 = perfect sphere
  coverage: number;   // 0-1, how much of the sphere was covered
} {
  // Check that the calibrated data is roughly spherical
  const radii: number[] = [];
  for (const s of samples) {
    const c = applyHardIronCalibration(s, cal);
    radii.push(Math.hypot(c.x, c.y, c.z));
  }

  const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
  const stdR = Math.sqrt(
    radii.reduce((sum, r) => sum + (r - meanR) ** 2, 0) / radii.length
  );

  // Sphericity: lower std/mean ratio = more spherical
  const sphericity = 1 - Math.min(stdR / meanR, 1);

  // Coverage: check how many octants have samples
  const octants = new Set<string>();
  for (const s of samples) {
    const c = applyHardIronCalibration(s, cal);
    const key = `${c.x > 0 ? '+' : '-'}${c.y > 0 ? '+' : '-'}${c.z > 0 ? '+' : '-'}`;
    octants.add(key);
  }
  const coverage = octants.size / 8;

  return {
    valid: sphericity > 0.7 && coverage > 0.5,
    sphericity,
    coverage,
  };
}
```

## Implementation: Full Ellipsoid Fitting (Advanced, Best Accuracy)

For maximum accuracy, fit an ellipsoid to the raw data and compute both hard iron offset and soft iron correction matrix.

### The General Ellipsoid Equation

```
ax² + by² + cz² + 2fyz + 2gxz + 2hxy + 2px + 2qy + 2rz + d = 0
```

This has 10 unknowns (a, b, c, f, g, h, p, q, r, d). With N magnetometer samples, we form an overdetermined system and solve via least squares.

### Matrix Formulation

For each sample `[x, y, z]`, form a row of the design matrix D:

```
D[i] = [x², y², z², 2yz, 2xz, 2xy, 2x, 2y, 2z, 1]
```

Solve `D · v = 0` subject to a constraint (e.g., `a + b + c = 1`).

The solution gives the 10 coefficients, from which we extract:

```
         ⎡ a  h  g ⎤                ⎡ p ⎤
    A =  ⎢ h  b  f ⎥      offset = -A⁻¹ · ⎢ q ⎥
         ⎣ g  f  c ⎦                ⎣ r ⎦
```

The soft iron correction matrix `W` is derived from the eigendecomposition of `A`.

### Implementation

```typescript
interface FullMagCalibration {
  offset: Vec3;           // hard iron offset [bx, by, bz]
  softIronMatrix: number[][]; // 3×3 correction matrix
  timestamp: number;
  sampleCount: number;
}

function calibrateFullEllipsoid(samples: Vec3[]): FullMagCalibration {
  const N = samples.length;
  if (N < 12) throw new Error('Need at least 12 samples for ellipsoid fit');

  // Build design matrix D (N × 9) and target vector Y (N × 1)
  // Using constraint: d = -1 (moves it to RHS)
  // Equation becomes: ax² + by² + cz² + 2fyz + 2gxz + 2hxy + 2px + 2qy + 2rz = 1
  const D: number[][] = [];
  const Y: number[] = [];

  for (const s of samples) {
    const { x, y, z } = s;
    D.push([x*x, y*y, z*z, 2*y*z, 2*x*z, 2*x*y, 2*x, 2*y, 2*z]);
    Y.push(1);
  }

  // Solve D·v = Y via normal equations: v = (DᵀD)⁻¹ · DᵀY
  const DtD = matMul(transpose(D), D);  // 9×9
  const DtY = matVecMul(transpose(D), Y); // 9×1
  const v = solveLinearSystem(DtD, DtY);  // 9×1

  // Extract A matrix and offset vector
  const [a, b, c, f, g, h, p, q, r] = v;

  const A = [
    [a, h, g],
    [h, b, f],
    [g, f, c],
  ];

  const pVec = [p, q, r];
  const Ainv = invert3x3(A);
  const offset = {
    x: -(Ainv[0][0]*p + Ainv[0][1]*q + Ainv[0][2]*r),
    y: -(Ainv[1][0]*p + Ainv[1][1]*q + Ainv[1][2]*r),
    z: -(Ainv[2][0]*p + Ainv[2][1]*q + Ainv[2][2]*r),
  };

  // Soft iron correction: W = sqrt(A) normalized to unit sphere
  // Simplified: use Cholesky decomposition of A
  const W = choleskyDecomp(A);

  return {
    offset,
    softIronMatrix: W,
    timestamp: Date.now(),
    sampleCount: N,
  };
}

function applyFullCalibration(raw: Vec3, cal: FullMagCalibration): Vec3 {
  const dx = raw.x - cal.offset.x;
  const dy = raw.y - cal.offset.y;
  const dz = raw.z - cal.offset.z;
  const W = cal.softIronMatrix;

  return {
    x: W[0][0]*dx + W[0][1]*dy + W[0][2]*dz,
    y: W[1][0]*dx + W[1][1]*dy + W[1][2]*dz,
    z: W[2][0]*dx + W[2][1]*dy + W[2][2]*dz,
  };
}
```

Note: This requires implementing `matMul`, `transpose`, `invert3x3`, `solveLinearSystem`, and `choleskyDecomp` helper functions (standard linear algebra operations).

## Integration with Current Code

### Where to Apply

Before the magnetometer data reaches any heading calculation in `lib/orientation.ts`:

```typescript
// In the observe screen tick function (observe.tsx:146-147)
const a = accRef.current;
let m = magRef.current;

// Apply magnetometer calibration BEFORE orientation computation
if (magCalibration) {
  m = applyCalibration(m, magCalibration);
}

// Now compute heading with calibrated data
const headingRaw = azimuthFromAccelMag(a, m, settings, { ... });
```

### Persistence

Store calibration in AsyncStorage alongside other settings:

```typescript
// In settings-context.tsx
magCalibration: MagCalibration | null;
```

Calibration should be re-done when:
- The phone case changes
- A magnetic mount is added/removed
- The user notices heading drift
- Periodically (every few weeks) as device magnetics can shift

## Accuracy Improvement Summary

| Calibration Level | Heading Accuracy |
|---|---|
| No calibration (current) | 5–30° |
| Hard iron only (min/max) | 3–10° |
| Full ellipsoid fitting | 1–5° |
| Full calibration + sensor fusion | 1–3° |

## User Experience Design

### Calibration Flow

1. Settings > Sensor Calibration > "Calibrate Compass"
2. Show animated instruction: figure-8 motion graphic
3. Show real-time sample count and coverage indicator (8 octants)
4. Show sphericity score as quality feedback
5. "Done" button enabled when coverage > 50% and samples > 200
6. Display before/after accuracy estimate

### Re-calibration Prompt

Optionally detect when the magnetometer data sphere has drifted (comparing current readings against the stored calibration model) and prompt the user to re-calibrate.

## References

- [NXP Application Note AN4246: Calibrating an eCompass in the Presence of Hard- and Soft-Iron Interference](https://www.nxp.com/docs/en/application-note/AN4246.pdf)
- [VectorNav Hard/Soft Iron Calibration Primer](https://www.vectornav.com/resources/inertial-navigation-primer/specifications--and--error-budgets/specs-hsicalibration)
- [MATLAB Magnetometer Calibration](https://www.mathworks.com/help/fusion/ug/magnetometer-calibration.html)
- [NXP Application Note AN4248: Implementing a Tilt-Compensated eCompass](https://www.nxp.com/docs/en/application-note/AN4248.pdf)
