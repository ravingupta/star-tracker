# Sensor Fusion: Madgwick / Mahony Filter

## Priority: 3 (Critical) | Accuracy Gain: 3–8° jitter reduction | Effort: Medium

## The Problem

The app currently does **not use the gyroscope at all**. Orientation is computed from raw accelerometer and magnetometer readings with simple exponential smoothing (`observe.tsx:131-180`).

This approach has fundamental problems:

1. **No temporal continuity** — each reading is independent; there's no prediction of where the device should be
2. **Accelerometer noise from vibration** — hand shake, wind, or touching the phone corrupts pitch/roll
3. **Magnetometer noise and lag** — magnetic interference causes sudden heading jumps
4. **No vibration rejection** — linear acceleration (walking, adjusting telescope) corrupts the gravity vector
5. **Slow or jittery response** — the smoothing alpha tradeoff (responsive vs stable) is inherently lossy

The current smoothing in `observe.tsx`:

```typescript
// Current approach: raw exponential smoothing
const sHeading = smoothAngle(headingRef.current, headingRaw, alpha);
const sAlt = smoothLinear(altRef.current, altRaw, alpha);
```

This is equivalent to a low-pass filter. A proper sensor fusion filter replaces this entirely.

## The Solution: AHRS Sensor Fusion

An Attitude and Heading Reference System (AHRS) fuses **gyroscope** (angular velocity), **accelerometer** (gravity direction), and **magnetometer** (magnetic north) into a single, smooth, accurate orientation estimate.

The key insight: **each sensor compensates for the others' weaknesses**.

| Sensor | Strength | Weakness |
|---|---|---|
| Gyroscope | Fast, smooth, immune to vibration | Drifts over time (bias accumulation) |
| Accelerometer | Drift-free gravity reference | Noisy, corrupted by motion |
| Magnetometer | Drift-free heading reference | Noisy, magnetic interference |

## Madgwick Filter (Recommended)

### Overview

The Madgwick filter uses **gradient descent optimization** to find the orientation quaternion that minimizes the difference between predicted and measured gravity/magnetic field directions. The gyroscope provides high-frequency updates, while accel/mag provide low-frequency corrections.

### Algorithm

State: orientation quaternion `q = [q0, q1, q2, q3]` (unit quaternion).

**Each update step:**

1. **Gyroscope integration** (prediction):
   ```
   ω = [0, gx, gy, gz]           // angular velocity quaternion
   q̇_gyro = 0.5 · q ⊗ ω         // quaternion derivative from gyro
   ```

2. **Accelerometer/magnetometer correction** (gradient descent):
   ```
   f(q, d, s) = q* ⊗ d ⊗ q - s  // objective: rotate reference to match sensor
   ∇f = Jᵀ · f                    // gradient of objective
   q̇_correction = -β · ∇f / ‖∇f‖ // correction step
   ```

3. **Combine and integrate**:
   ```
   q̇ = q̇_gyro + q̇_correction
   q = normalize(q + q̇ · Δt)
   ```

The single parameter `β` controls the tradeoff:
- **Higher β** → more trust in accel/mag → more stable but slower response
- **Lower β** → more trust in gyro → faster response but may drift
- **Default: β = 0.041** for MARG (mag + accel + gyro) mode

### Implementation

```typescript
export class MadgwickFilter {
  private q: [number, number, number, number] = [1, 0, 0, 0]; // quaternion
  private beta: number;
  private samplePeriod: number;

  constructor(beta = 0.041, sampleFreqHz = 100) {
    this.beta = beta;
    this.samplePeriod = 1 / sampleFreqHz;
  }

  /**
   * Update orientation with all 9-DOF sensor data.
   * Gyro in rad/s, accel and mag in any consistent units (normalized internally).
   */
  update(
    gx: number, gy: number, gz: number, // gyroscope (rad/s)
    ax: number, ay: number, az: number, // accelerometer
    mx: number, my: number, mz: number  // magnetometer
  ): void {
    let [q0, q1, q2, q3] = this.q;

    // Normalize accelerometer
    let normA = Math.sqrt(ax * ax + ay * ay + az * az);
    if (normA === 0) return;
    ax /= normA; ay /= normA; az /= normA;

    // Normalize magnetometer
    let normM = Math.sqrt(mx * mx + my * my + mz * mz);
    if (normM === 0) return;
    mx /= normM; my /= normM; mz /= normM;

    // Auxiliary variables to avoid repeated arithmetic
    const _2q0 = 2 * q0, _2q1 = 2 * q1, _2q2 = 2 * q2, _2q3 = 2 * q3;
    const _2q0q2 = 2 * q0 * q2, _2q2q3 = 2 * q2 * q3;
    const q0q0 = q0*q0, q0q1 = q0*q1, q0q2 = q0*q2, q0q3 = q0*q3;
    const q1q1 = q1*q1, q1q2 = q1*q2, q1q3 = q1*q3;
    const q2q2 = q2*q2, q2q3 = q2*q3, q3q3 = q3*q3;

    // Reference direction of Earth's magnetic field
    const hx = mx*(q0q0 + q1q1 - q2q2 - q3q3) + 2*my*(q1q2 - q0q3) + 2*mz*(q1q3 + q0q2);
    const hy = 2*mx*(q1q2 + q0q3) + my*(q0q0 - q1q1 + q2q2 - q3q3) + 2*mz*(q2q3 - q0q1);
    const _2bx = Math.sqrt(hx * hx + hy * hy);
    const _2bz = 2*mx*(q1q3 - q0q2) + 2*my*(q2q3 + q0q1) + mz*(q0q0 - q1q1 - q2q2 + q3q3);

    // Gradient descent corrective step
    const f1 = _2q1*q3 - _2q0*q2 - ax;
    const f2 = _2q0*q1 + _2q2*q3 - ay;
    const f3 = 1 - _2q1*q1 - _2q2*q2 - az;
    const f4 = _2bx*(0.5 - q2q2 - q3q3) + _2bz*(q1q3 - q0q2) - mx;
    const f5 = _2bx*(q1q2 - q0q3) + _2bz*(q0q1 + q2q3) - my;
    const f6 = _2bx*(q0q2 + q1q3) + _2bz*(0.5 - q1q1 - q2q2) - mz;

    // Jacobian × f (gradient)
    let s0 = -_2q2*f1 + _2q1*f2 - _2bz*q2*f4 + (-_2bx*q3+_2bz*q1)*f5 + _2bx*q2*f6;
    let s1 = _2q3*f1 + _2q0*f2 - 4*q1*f3 + _2bz*q3*f4 + (_2bx*q2+_2bz*q0)*f5 + (_2bx*q3-2*_2bz*q1)*f6;
    let s2 = -_2q0*f1 + _2q3*f2 - 4*q2*f3 + (-2*_2bx*q2-_2bz*q0)*f4 + (_2bx*q1+_2bz*q3)*f5 + (_2bx*q0-2*_2bz*q2)*f6;
    let s3 = _2q1*f1 + _2q2*f2 + (-2*_2bx*q3+_2bz*q1)*f4 + (-_2bx*q0+_2bz*q2)*f5 + _2bx*q1*f6;

    // Normalize gradient
    const normS = Math.sqrt(s0*s0 + s1*s1 + s2*s2 + s3*s3);
    if (normS > 0) {
      s0 /= normS; s1 /= normS; s2 /= normS; s3 /= normS;
    }

    // Compute rate of change of quaternion
    const qDot0 = 0.5 * (-q1*gx - q2*gy - q3*gz) - this.beta * s0;
    const qDot1 = 0.5 * ( q0*gx + q2*gz - q3*gy) - this.beta * s1;
    const qDot2 = 0.5 * ( q0*gy - q1*gz + q3*gx) - this.beta * s2;
    const qDot3 = 0.5 * ( q0*gz + q1*gy - q2*gx) - this.beta * s3;

    // Integrate to yield quaternion
    q0 += qDot0 * this.samplePeriod;
    q1 += qDot1 * this.samplePeriod;
    q2 += qDot2 * this.samplePeriod;
    q3 += qDot3 * this.samplePeriod;

    // Normalize quaternion
    const normQ = Math.sqrt(q0*q0 + q1*q1 + q2*q2 + q3*q3);
    this.q = [q0/normQ, q1/normQ, q2/normQ, q3/normQ];
  }

  /** Get Euler angles (degrees) from current quaternion state */
  getEulerAngles(): { heading: number; pitch: number; roll: number } {
    const [q0, q1, q2, q3] = this.q;

    // Heading (yaw) — rotation around Z (vertical) axis
    const heading = Math.atan2(
      2 * (q0*q3 + q1*q2),
      1 - 2 * (q2*q2 + q3*q3)
    ) * (180 / Math.PI);

    // Pitch — rotation around Y axis
    const sinP = 2 * (q0*q2 - q3*q1);
    const pitch = Math.asin(Math.max(-1, Math.min(1, sinP))) * (180 / Math.PI);

    // Roll — rotation around X axis
    const roll = Math.atan2(
      2 * (q0*q1 + q2*q3),
      1 - 2 * (q1*q1 + q2*q2)
    ) * (180 / Math.PI);

    return {
      heading: ((heading % 360) + 360) % 360,
      pitch,
      roll,
    };
  }

  /** Get the raw quaternion */
  getQuaternion(): [number, number, number, number] {
    return [...this.q];
  }

  /** Reset to identity orientation */
  reset(): void {
    this.q = [1, 0, 0, 0];
  }
}
```

### Usage in the App

```typescript
// Initialize once
const ahrs = new MadgwickFilter(0.041, 100); // beta, sample rate Hz

// In the sensor tick loop (replaces current smoothing):
const tick = () => {
  const a = accRef.current;
  const m = magRef.current;
  const g = gyroRef.current; // NEW: subscribe to gyroscope

  // Update the filter (gyro must be in rad/s)
  ahrs.update(g.x, g.y, g.z, a.x, a.y, a.z, m.x, m.y, m.z);

  // Extract orientation
  const { heading, pitch, roll } = ahrs.getEulerAngles();

  // heading is azimuth, pitch can derive altitude
  setHeadingDeg(heading);
  setAltitudeDeg(pitch); // or compute from quaternion + forward axis
  setPitchDeg(pitch);
  setRollDeg(roll);
};
```

This completely replaces the current `smoothAngle` / `smoothLinear` approach.

## Mahony Filter (Alternative)

### Overview

The Mahony filter uses a **proportional-integral (PI) controller** on the orientation error. It's slightly simpler than Madgwick and has two tuning parameters.

### Algorithm

```
// Measurement error: cross product of measured vs estimated reference vectors
ω_mes = (â × v̂) + (m̂ × ĥ)

// Integral bias estimate (learns gyro drift)
b̂_dot = -kI · ω_mes
b̂ = b̂ + b̂_dot · Δt

// Corrected angular rate
ω_corrected = ω_gyro - b̂ + kP · ω_mes

// Quaternion integration
q̇ = 0.5 · q ⊗ ω_corrected
q = normalize(q + q̇ · Δt)
```

Parameters:
- **kP = 1.0** — proportional gain (how fast it corrects toward accel/mag)
- **kI = 0.3** — integral gain (how fast it learns gyro bias)

### Comparison

| Aspect | Madgwick | Mahony |
|---|---|---|
| Tuning parameters | 1 (beta) | 2 (kP, kI) |
| Computation | Slightly more (gradient) | Slightly less (cross product) |
| Static accuracy | ~0.5–1.5° | ~1–2° |
| Dynamic response | Good | Good, slightly faster |
| Gyro bias estimation | Implicit via gradient | Explicit PI controller |
| Recommendation | Default choice | Good alternative if Madgwick is over-correcting |

## Gyroscope Integration with Expo

The app needs to add a gyroscope subscription. Expo provides this via `expo-sensors`:

```typescript
import { Gyroscope } from 'expo-sensors';

// Add to refs
const gyroRef = useRef<Vec3>({ x: 0, y: 0, z: 0 });

// Subscribe alongside accel/mag
Gyroscope.setUpdateInterval(10); // 100 Hz for sensor fusion
const gyroSub = Gyroscope.addListener((g) => {
  gyroRef.current = g as Vec3;
});
```

Note: Expo's Gyroscope returns angular velocity in **rad/s** on most platforms, which is what Madgwick/Mahony expect. Verify on your target devices.

## Tuning β for Astronomy

The default β = 0.041 is tuned for general-purpose motion tracking. For a telescope-mounted phone:

- The device is mostly **stationary** with occasional **slow movements**
- We want **maximum stability** when the phone isn't moving
- We can tolerate **slightly slower response** during slewing

Recommended starting point: **β = 0.02–0.03** (lower than default).

You could also make β adaptive:
```typescript
// Detect motion from gyroscope magnitude
const gyroMag = Math.hypot(g.x, g.y, g.z);
const isMoving = gyroMag > 0.05; // rad/s threshold

// Use lower beta when stationary (more stable), higher when moving (more responsive)
ahrs.setBeta(isMoving ? 0.06 : 0.015);
```

## Extracting Altitude from Quaternion

The current altitude computation uses `altitudeFromAccel()` which compares the device forward axis to the gravity up vector. With a quaternion orientation, we can do this more robustly:

```typescript
function altitudeFromQuaternion(q: [number, number, number, number]): number {
  const [q0, q1, q2, q3] = q;

  // Rotate device forward vector [0, 1, 0] (Y-axis) by quaternion
  // Using quaternion rotation: v' = q ⊗ v ⊗ q*
  const fx = 2 * (q1*q2 + q0*q3);       // rotated forward X
  const fy = q0*q0 - q1*q1 + q2*q2 - q3*q3; // rotated forward Y
  const fz = 2 * (q2*q3 - q0*q1);       // rotated forward Z

  // Altitude = angle between forward vector and horizontal plane
  // fz component = how much forward points toward zenith
  const altDeg = Math.asin(Math.max(-1, Math.min(1, -fz))) * (180 / Math.PI);
  return altDeg;
}
```

## What This Replaces

The entire smoothing system in `observe.tsx:131-180` gets replaced:

**Before (current):**
```
Raw accel → getPitchRollFromAccel → exponential smooth → state
Raw mag   → azimuthFromAccelMag  → exponential smooth → state
```

**After (with sensor fusion):**
```
Raw gyro  ⎫
Raw accel ⎬→ MadgwickFilter.update() → getEulerAngles() → state
Raw mag   ⎭
```

One filter replaces multiple functions and the entire smoothing subsystem.

## Expected Improvement

| Metric | Before (raw + smoothing) | After (Madgwick) |
|---|---|---|
| Heading jitter (static) | 2–5° | 0.3–1° |
| Altitude jitter (static) | 1–3° | 0.2–0.5° |
| Response to movement | 200–500ms lag or jitter | Immediate, smooth |
| Vibration rejection | None (accel corrupted) | Gyro-based, robust |
| Heading stability during tilt | Poor (mag noise amplified) | Good (quaternion-based) |
| Update rate | 6–11 Hz effective | 60–100 Hz |

## References

- [Madgwick Original Paper (2010)](https://courses.cs.washington.edu/courses/cse466/14au/labs/l4/madgwick_internal_report.pdf)
- [Madgwick Filter Documentation — AHRS](https://ahrs.readthedocs.io/en/latest/filters/madgwick.html)
- [Mahony Filter Documentation — AHRS](https://ahrs.readthedocs.io/en/latest/filters/mahony.html)
- [Analysis of Ten Orientation Estimation Algorithms — PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC8038545/)
- [IMU Data Fusing: Complementary, Kalman, and Mahony Filter](https://www.olliw.eu/2013/imu-data-fusing/)
- [Expo Sensors — Gyroscope](https://docs.expo.dev/versions/latest/sdk/gyroscope/)
