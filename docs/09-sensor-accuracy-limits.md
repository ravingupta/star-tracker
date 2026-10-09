# Sensor Accuracy Limits & What's Not Worth Doing

## Purpose

This document covers the realistic accuracy ceiling of smartphone sensors for celestial tracking, and explicitly documents which corrections are NOT worth implementing because their effect is below the sensor noise floor.

## Smartphone Sensor Accuracy: Published Research

### Magnetometer (Compass Heading)

| Condition | Typical Accuracy |
|---|---|
| Best case: static, calibrated, outdoors, no interference | 1–3° |
| Typical outdoor use | 3–8° |
| Indoor / urban (interference from buildings, cars) | 5–15° |
| Near electronics or metal | 10–30+° |
| During rapid motion | 3–8° |
| Hardware resolution | ~0.1° |
| Device-to-device variability | Up to 2.1° mean offset |

**Key finding**: Even with perfect calibration, phone compass heading is fundamentally limited to ~1–2° accuracy in good outdoor conditions. The magnetometer is the weakest link in the sensor chain.

### Accelerometer (Tilt / Altitude)

| Condition | Typical Accuracy |
|---|---|
| Static, flat surface | 0.5–1° |
| Static, handheld | 2–5° |
| During motion | 5–10+° |
| Hardware resolution | ~0.01° |
| Best linearity range | ±45° tilt from level |

**Key finding**: The accelerometer is significantly more accurate than the magnetometer. Static tilt measurement is reliable to ~0.5° in controlled conditions. The `arcsin` function used for altitude has best linearity between -45° and +45°.

### Gyroscope

| Parameter | Typical Smartphone Value |
|---|---|
| Noise density | 0.005–0.015 °/s/√Hz |
| Bias drift | 1–10 °/hour |
| Short-term accuracy (10s) | 0.01–0.1° |
| Medium-term (1 min) without correction | 0.1–1° accumulated |
| Long-term (10 min) without correction | 1–10° accumulated |

**Key finding**: The gyroscope provides excellent short-term tracking (sub-degree for seconds to minutes) but drifts without correction. This is exactly what sensor fusion (Madgwick/Mahony) is designed to handle — the gyro provides the high-frequency component, and accel/mag correct the drift.

### GPS (Location)

| Parameter | Value |
|---|---|
| Horizontal accuracy (typical) | 3–5 meters |
| Horizontal accuracy (good conditions) | 1–2 meters |
| Latitude/longitude precision | ~0.00001° = ~1m |
| Effect of 5m GPS error on target pointing | < 0.001° |

**Key finding**: GPS accuracy is more than sufficient. A 5-meter location error translates to a negligible pointing error (objects are effectively at infinite distance). Location errors only matter for local sidereal time calculation, and even a 100m error causes < 0.01° error in target position.

### System Clock

| Parameter | Effect |
|---|---|
| Typical smartphone clock accuracy | ±1 second |
| Effect of 1-second time error on target position | ~0.004° in azimuth (Earth rotates at 15°/hour) |
| Effect of 1-minute error | ~0.25° in azimuth |

**Key finding**: Normal smartphone clock accuracy is more than sufficient. Only if the user's clock is significantly wrong (minutes) would it matter.

## Realistic Accuracy Ceiling

### Without Any Improvements (Current App)

```
Heading: 5–15° (uncalibrated magnetometer, no fusion)
Altitude: 2–5° (raw accelerometer, exponential smoothing)
Overall pointing: ~10°
```

### With All Recommended Improvements

```
Heading: 1–3° (calibrated mag + sensor fusion)
Altitude: 0.5–2° (sensor fusion)
After 3-star affine alignment: 0.1–0.5° (within alignment triangle)
With N-star + celestial augmentation: 0.1–0.3°
```

### Fundamental Limits (Physics/Hardware)

```
Magnetometer noise floor: ~1° (phone hardware limit)
Accelerometer noise floor: ~0.5° (phone hardware limit)
Gyro drift: ~1°/hour (must be corrected)
Alignment model residual: ~0.05° (math limit, depends on star geometry)
```

**The alignment model is the key to breaking through the sensor limit.** With good alignment, you're no longer asking "where am I pointing?" (sensor-limited) but rather "how far am I from known reference points?" (model-limited). This is fundamentally more accurate.

## What's NOT Worth Implementing

### 1. Nutation Correction

**Maximum effect: 20 arcseconds (0.006°)**

Nutation is a small oscillation of Earth's axis caused by the Moon's gravity, with a main period of 18.6 years. The maximum positional effect on a celestial object is ~20 arcseconds.

This is **~100× smaller** than the best achievable phone sensor accuracy. It would be invisible even with perfect alignment.

**Verdict: Do not implement.**

### 2. Annual Aberration

**Maximum effect: 20.5 arcseconds (0.006°)**

Due to Earth's orbital velocity (~30 km/s), starlight appears shifted in the direction of Earth's motion by up to 20.5 arcseconds (the "constant of aberration"). The effect varies sinusoidally over a year.

This is **~100× smaller** than phone sensor accuracy.

**Verdict: Do not implement.**

### 3. Diurnal Aberration

**Maximum effect: 0.32 arcseconds (0.00009°)**

Due to Earth's rotation velocity (~465 m/s at the equator). This is 6,400× smaller than the annual aberration, which is itself too small to matter.

**Verdict: Absolutely do not implement.**

### 4. Stellar Proper Motion

**Maximum effect for bright stars: ~2 arcseconds/year**

Most catalog stars have tiny proper motions. Even the fastest bright star (Arcturus, 2.28"/year) only shifts by ~60 arcseconds (0.017°) over 26 years from J2000. Below the sensor noise floor.

**Verdict: Do not implement.**

### 5. Parallax Correction

**Maximum effect: < 1 arcsecond for all stars**

Even the nearest star (Proxima Centauri, not visible to most telescopes) has a parallax of only 0.77 arcseconds.

**Verdict: Do not implement.**

### 6. Full Extended Kalman Filter (EKF)

While a full EKF incorporating celestial positions as measurements would be theoretically optimal, it provides only a marginal improvement (~0.1°) over the cascaded approach described in `08-cascaded-celestial-tracking.md`, while requiring:

- A 12×12 covariance matrix with proper initialization
- Careful tuning of process noise (Q) and measurement noise (R) matrices
- Numerical stability management (quaternion normalization, positive-definiteness enforcement)
- Significantly more debugging and testing

**Verdict: Implement the cascaded approach instead. Only consider a full EKF if you need astrophotography-grade sub-arcminute accuracy, which phone sensors cannot provide anyway.**

### 7. Gravitational Light Deflection

**Maximum effect: 1.75 arcseconds (near the Sun)**

General relativity predicts that the Sun's gravity bends light passing near it. The maximum deflection is 1.75 arcseconds at the Sun's limb, falling off as 1/θ. At 10° from the Sun, the deflection is ~0.03 arcseconds.

**Verdict: Obviously do not implement. Also, don't point your telescope at the Sun.**

## The Accuracy Threshold Chart

This chart shows where each correction falls relative to the sensor accuracy:

```
Correction magnitude (degrees, log scale):

30°  ┤██████████████████ Uncalibrated magnetometer error
     │
15°  ┤████████████████   Magnetic declination (location-dependent)
     │
10°  ┤██████████████     Hard iron magnetometer error
     │
5°   ┤████████████       Raw accelerometer noise (handheld)
     │
2°   ┤██████████         Sensor fusion noise floor (heading)
     │
1°   ┤████████           Sensor fusion noise floor (altitude)
     │
0.5° ┤██████ ←── PHONE SENSOR ACCURACY LIMIT ──
     │
0.36°┤█████              Precession (J2000→2026)                  ← WORTH IT
     │
0.17°┤████               Atmospheric refraction (5° altitude)     ← WORTH IT
     │                                                              (near horizon)
     │
0.05°┤██                 Affine alignment residual                ← MODEL LIMIT
     │
0.02°┤█                  Proper motion (worst case, 26yr)         ← NOT WORTH IT
     │
0.006°┤                  Nutation (max)                           ← NOT WORTH IT
0.006°┤                  Annual aberration (max)                  ← NOT WORTH IT
     │
0.001°┤                  Parallax (nearest stars)                 ← NOT WORTH IT
0.0001°┤                 Diurnal aberration                       ← NOT WORTH IT
```

Everything above the "PHONE SENSOR ACCURACY LIMIT" line is worth correcting. Everything below it is lost in the noise.

## Summary Decision Matrix

| Correction | Max Effect | vs Sensor Limit | Implement? |
|---|---|---|---|
| Magnetic declination | 5–25° | 10–50× above | **Yes** |
| Magnetometer calibration | 5–30° | 10–60× above | **Yes** |
| Sensor fusion (Madgwick) | 3–8° jitter reduction | 6–16× above | **Yes** |
| Affine alignment | 5° → 0.3° | Bypasses limit | **Yes** |
| Precession | 0.36° | At limit | **Yes** |
| Atmospheric refraction | 0.6° at horizon | At limit (low alt) | **Yes** |
| N-star triangulation | 0.3° → 0.1° | At limit | **Yes** (if doing affine) |
| Celestial augmentation | 0.3° → 0.1° | At limit | **Optional** |
| Nutation | 0.006° | 100× below | **No** |
| Aberration (annual) | 0.006° | 100× below | **No** |
| Proper motion | 0.02° | 25× below | **No** |
| Aberration (diurnal) | 0.0001° | 5000× below | **No** |
| Parallax | 0.001° | 500× below | **No** |
| Gravitational deflection | 0.0005° | 1000× below | **No** |

## References

- [Smartphone Sensor Accuracy Variability — PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC7880912/)
- [Compass Sensor Accuracy on Mobile Devices in Industrial Environments — ResearchGate](https://www.researchgate.net/publication/267154787_Analysis_of_Compass_Sensor_Accuracy_on_Several_Mobile_Devices_in_an_Industrial_Environment)
- [Gyroscope Drift Estimation of Smartphone Navigation — ResearchGate](https://www.researchgate.net/publication/364600646_Gyroscope_Drift_Estimation_of_a_GPSMEMSINS_Smartphone_Sensor_Integration_Navigation_System_for_Kayaking)
- [Inertial Odometry on Handheld Smartphones — arXiv](https://arxiv.org/pdf/1703.00154)
