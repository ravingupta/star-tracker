# Cascaded Celestial-Augmented Tracking

## Priority: 8 (Advanced) | Accuracy Gain: 0.1–0.3° when on-target | Effort: High

## The Problem

Even with sensor fusion and alignment, the system treats sensor readings and celestial calculations as independent. There's an opportunity to create a feedback loop: when the user confirms they're pointed at a known object, the system can use that information to refine its understanding of sensor errors in real-time.

## The Concept

This is the most advanced technique — a **cascaded estimation system** where each layer refines the output of the previous one:

```
Layer 1: Sensor Fusion (Madgwick/Mahony)
    ↓ smooth, drift-free orientation quaternion
Layer 2: Alignment Model (Affine Transform)
    ↓ corrected Az/Alt with systematic errors removed
Layer 3: Celestial Augmentation
    ↓ refined pointing using known celestial positions as references
```

### Why This Helps

Consider the scenario:
1. The user aligns on 3 stars and gets 0.3° accuracy
2. They slew to a target, find it in the eyepiece, and tap SYNC
3. The system now has a **4th alignment point** — but more importantly, it knows the pointing was accurate **right now**, at **this specific sensor state**

By treating each SYNC as a real-time calibration event, the system continuously improves its model of sensor errors.

## Architecture

### Full Kalman Filter Approach (Maximum Accuracy, High Complexity)

A Kalman filter can incorporate celestial positions as measurement updates. The state vector:

```
x = [q0, q1, q2, q3,    // orientation quaternion (from sensor fusion)
     bgx, bgy, bgz,      // gyroscope bias estimates
     azOff,               // systematic azimuth offset
     altOff,              // systematic altitude offset
     azScale,             // azimuth scale factor
     altScale]            // altitude scale factor
```

This is a 12-element state vector with a 12×12 covariance matrix.

**Prediction step** (high rate, 100 Hz):
```
q_predicted = integrate(q, gyro - bias_hat, dt)
offsets and scales change slowly: predicted = previous
```

**Sensor update** (medium rate, 30 Hz):
```
Use accelerometer + magnetometer to correct orientation
via standard AHRS update (same as Madgwick/Mahony)
```

**Celestial update** (on user SYNC or confirmed alignment):
```
target_altaz = raDecToAltAz(target, location, time)
measured_altaz = quaternionToAltAz(q) // device orientation
expected_altaz = affineTransform(measured_altaz, current_model)

innovation = target_altaz - expected_altaz
// Use innovation to update azOff, altOff, azScale, altScale
```

This is powerful but requires implementing a full EKF with proper noise characterization — significant engineering effort.

### Cascaded Approach (Recommended — 80% of the Benefit, 30% of the Effort)

Instead of a single Kalman filter, use three independent layers that feed into each other:

```typescript
interface TrackingState {
  // Layer 1: Sensor fusion output
  sensorAz: number;
  sensorAlt: number;

  // Layer 2: Alignment-corrected output
  alignedAz: number;
  alignedAlt: number;

  // Layer 3: Running offset from recent SYNCs
  liveAzCorrection: number;
  liveAltCorrection: number;

  // Final output
  correctedAz: number;
  correctedAlt: number;
}
```

#### Layer 1: Sensor Fusion

The Madgwick/Mahony filter provides smooth, drift-free orientation:

```typescript
// From doc 03-sensor-fusion.md
ahrs.update(gx, gy, gz, ax, ay, az, mx, my, mz);
const { heading, pitch } = ahrs.getEulerAngles();
const sensorAz = heading;
const sensorAlt = pitch; // or altitude from quaternion
```

#### Layer 2: Alignment Correction

The N-star affine model corrects systematic errors:

```typescript
// From doc 04-affine-alignment.md / 07-nstar-alignment.md
const { az: alignedAz, alt: alignedAlt } = correctPositionNStar(
  alignmentPoints,
  sensorAz,
  sensorAlt
);
```

#### Layer 3: Live Drift Correction

Track the residual error from recent SYNC operations and apply a slowly-decaying correction:

```typescript
interface LiveCorrection {
  azOffset: number;
  altOffset: number;
  timestamp: number;
  confidence: number; // 0-1, decays over time
}

class CelestialAugmenter {
  private corrections: LiveCorrection[] = [];
  private readonly maxAge = 30 * 60 * 1000; // 30 minutes
  private readonly decayHalfLife = 10 * 60 * 1000; // 10 minutes

  /**
   * Record a SYNC event: user confirmed pointing at a known target.
   */
  addSyncPoint(
    measuredAz: number,
    measuredAlt: number,
    targetAz: number,
    targetAlt: number
  ): void {
    this.corrections.push({
      azOffset: targetAz - measuredAz,
      altOffset: targetAlt - measuredAlt,
      timestamp: Date.now(),
      confidence: 1.0,
    });

    // Keep only recent corrections
    this.pruneOld();
  }

  /**
   * Get the current live correction to apply.
   * Returns a weighted average of recent SYNC corrections,
   * with exponential decay based on age.
   */
  getCorrection(): { az: number; alt: number; confidence: number } {
    this.pruneOld();

    if (this.corrections.length === 0) {
      return { az: 0, alt: 0, confidence: 0 };
    }

    const now = Date.now();
    let totalWeight = 0;
    let weightedAz = 0;
    let weightedAlt = 0;

    for (const c of this.corrections) {
      const age = now - c.timestamp;
      const weight = Math.exp(-age * Math.LN2 / this.decayHalfLife);
      totalWeight += weight;
      weightedAz += weight * c.azOffset;
      weightedAlt += weight * c.altOffset;
    }

    if (totalWeight < 1e-6) {
      return { az: 0, alt: 0, confidence: 0 };
    }

    return {
      az: weightedAz / totalWeight,
      alt: weightedAlt / totalWeight,
      confidence: Math.min(totalWeight, 1),
    };
  }

  private pruneOld(): void {
    const cutoff = Date.now() - this.maxAge;
    this.corrections = this.corrections.filter(c => c.timestamp > cutoff);
  }
}
```

#### Combining All Layers

```typescript
function getTrackedPosition(
  ahrs: MadgwickFilter,
  alignmentPoints: AlignmentPoint[],
  augmenter: CelestialAugmenter
): { az: number; alt: number; confidence: string } {
  // Layer 1: Sensor fusion
  const { heading, pitch } = ahrs.getEulerAngles();

  // Layer 2: Alignment correction
  const aligned = correctPositionNStar(alignmentPoints, heading, pitch);

  // Layer 3: Live drift correction
  const live = augmenter.getCorrection();

  // Final position
  let az = aligned.az + live.az;
  az = ((az % 360) + 360) % 360;
  const alt = aligned.alt + live.alt;

  // Confidence assessment
  const confidence =
    alignmentPoints.length >= 3 && live.confidence > 0.5 ? 'high' :
    alignmentPoints.length >= 1 ? 'medium' : 'low';

  return { az, alt, confidence };
}
```

## The Feedback Loop

The key insight is that each SYNC operation improves the system:

```
User aligns on 3 stars
    → Affine model computed (Layer 2 activated)
    → Accuracy jumps to ~0.3°

User finds target, taps SYNC
    → Layer 3 records the residual error
    → Accuracy improves to ~0.1°

User slews to next target
    → Layer 2 provides good initial pointing
    → Layer 3 corrects for drift since last SYNC
    → User finds target faster

User SYNCs on second target
    → Alignment pool grows (new point for N-star)
    → Layer 3 updates with fresh correction
    → System gets progressively better throughout the session
```

Over a 2-hour observing session with 10–15 objects observed, the system continuously refines itself.

## Handling Earth Rotation Drift

Between SYNCs, the Earth rotates. The target position changes by ~15°/hour in azimuth (at the equator, less at higher latitudes). The current target recalculation (`observe.tsx:222`, every 2 seconds) already handles this for the target position.

The sensor-side drift is different: the magnetometer doesn't drift with Earth's rotation (it tracks magnetic north), but the alignment offsets are measured at a specific time. For short sessions (< 1 hour), this doesn't matter. For longer sessions:

```typescript
// Record the sidereal time at each alignment point
type AlignmentPointExtended = AlignmentPoint & {
  lstHours: number; // Local Sidereal Time when point was recorded
};

// The affine transform coefficients are time-dependent:
// at alignment time, deviceAz mapped to calculatedAz
// but calculatedAz changes as the sky rotates
// Solution: recompute calculatedAz for all alignment points at current time
function refreshAlignmentPoints(
  points: AlignmentPointExtended[],
  lat: number,
  lon: number,
  now: Date
): AlignmentPoint[] {
  return points.map(p => ({
    ...p,
    calculatedAz: raDecToAltAz(p.star.ra, p.star.dec, lat, lon, now).az,
    calculatedAlt: raDecToAltAz(p.star.ra, p.star.dec, lat, lon, now).alt,
  }));
}
```

This recalculates where each alignment star should be **right now**, keeping the alignment model accurate as the sky rotates.

## When to Use This

This level of sophistication is valuable when:

1. **Long observing sessions** (> 30 minutes) where drift accumulates
2. **Many targets per session** — each SYNC improves subsequent targets
3. **After implementing layers 1 and 2** — this builds on sensor fusion and affine alignment
4. **Users who care about accuracy** — power users doing Messier marathons, variable star observation, etc.

## Complexity Assessment

| Component | Lines of Code | Difficulty |
|---|---|---|
| CelestialAugmenter class | ~80 | Low |
| Alignment point refresh (Earth rotation) | ~20 | Low |
| Integration with observe screen | ~30 | Low |
| Full Kalman Filter (alternative) | ~300 | High |
| Adaptive beta for Madgwick based on tracking state | ~20 | Low |
| **Total (cascaded approach)** | **~150** | **Medium** |

The cascaded approach is significantly simpler than a full Kalman filter and provides most of the benefit.

## References

- [Kalman-Filter-Based Orientation with Inertial/Magnetic Sensors — PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC3231259/)
- [9-DOF IMU Attitude Estimation with EKF — PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC9102979/)
- [Sensor Fusion Cheat Sheet — Medium](https://medium.com/@QuarkAndCode/sensor-fusion-cheat-sheet-kalman-filters-imu-gnss-tracking-27108a0ce771)
- [EQMOD Periodic Error Correction](https://eq-mod.sourceforge.net/eqmod_pec.html)
