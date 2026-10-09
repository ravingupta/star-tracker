# Star Tracker — Sensor & Astronomy Improvement Research

## Overview

This documentation covers every meaningful technique to improve the Star Tracker app's pointing accuracy, from the current ~10° baseline to a theoretical ~0.3° ceiling. Each technique is documented in its own file with full algorithm details, implementation code, and integration guidance.

## Current App Baseline

| Component | Current Implementation | Accuracy |
|---|---|---|
| Heading | Raw magnetometer + cross-product azimuth, exponential smoothing | 5–15° |
| Altitude | Raw accelerometer dot product, exponential smoothing | 2–5° |
| Gyroscope | Not used | — |
| Magnetic declination | Not implemented (TODO in code) | 0–25° uncorrected |
| Magnetometer calibration | None | 5–30° error from hard/soft iron |
| Alignment | Simple mean offset averaging | 2–5° |
| Precession | Not implemented (J2000 coords used directly) | 0.36° error |
| Refraction | Not implemented | 0–0.6° error near horizon |

## Improvement Documents

### Critical (implement these first)

| # | Document | Accuracy Gain | Effort |
|---|---|---|---|
| 01 | [Magnetic Declination Correction](01-magnetic-declination.md) | 5–15° | Very Low |
| 02 | [Magnetometer Calibration](02-magnetometer-calibration.md) | 5–20° | Low–Medium |
| 03 | [Sensor Fusion (Madgwick/Mahony)](03-sensor-fusion.md) | 3–8° jitter | Medium |
| 04 | [Affine 3-Star Alignment](04-affine-alignment.md) | 5° → 0.1–0.5° | Medium |

### Important (significant polish)

| # | Document | Accuracy Gain | Effort |
|---|---|---|---|
| 05 | [Precession Correction](05-precession-correction.md) | 0.36° (growing) | Low |
| 06 | [Atmospheric Refraction](06-atmospheric-refraction.md) | 0–0.6° (horizon) | Very Low |
| 07 | [N-Star Triangulated Alignment](07-nstar-alignment.md) | Full-sky consistency | Medium |

### Advanced

| # | Document | Accuracy Gain | Effort |
|---|---|---|---|
| 08 | [Cascaded Celestial Tracking](08-cascaded-celestial-tracking.md) | 0.1–0.3° | High |

### Reference

| # | Document | Purpose |
|---|---|---|
| 09 | [Sensor Accuracy Limits](09-sensor-accuracy-limits.md) | What's possible and what's not worth doing |

## Accuracy Progression

```
Current app:           ████████████████████████████████████████  ~10°

+ Declination:         ██████████████████████████████            ~7°
  (correct for magnetic vs true north)

+ Mag Calibration:     █████████████████████                     ~5°
  (remove hard/soft iron interference)

+ Sensor Fusion:       ████████████                              ~2°
  (Madgwick filter with gyroscope)

+ Affine Alignment:    ██                                        ~0.3°
  (3-star transform corrects all systematics)

+ Precession/Refr.:    █                                         ~0.2°
  (last sub-degree corrections)

+ Celestial Augment.:  █                                         ~0.1°
  (continuous refinement during session)
```

## Implementation Order

The recommended order maximizes accuracy gain per unit of effort:

### Phase 1: Foundation (biggest gains, least code)
1. **Magnetic declination** — `npm install geomagnetism`, 10 lines of integration
2. **Hard iron calibration** — Calibration UI + 20 lines of math
3. **Atmospheric refraction** — 10 lines of code, drop-in to `raDecToAltAz`
4. **Precession** — 30 lines of code, drop-in to `raDecToAltAz`

### Phase 2: Sensor Fusion (transformative improvement)
5. **Madgwick filter** — ~150 lines, replaces entire smoothing subsystem
6. **Gyroscope subscription** — Wire up `expo-sensors` Gyroscope

### Phase 3: Alignment Overhaul (breaks through sensor limits)
7. **Affine alignment transform** — ~80 lines, replaces mean offset
8. **N-star triangulation** — ~100 lines, extends affine to full sky

### Phase 4: Advanced (continuous improvement)
9. **Celestial augmentation** — ~150 lines, live drift correction
10. **Full soft iron calibration** — ~150 lines, ellipsoid fitting

## Key Architectural Decisions

### Sensor Data Flow (After All Improvements)

```
RAW SENSORS
├─ Gyroscope (100 Hz)    ─┐
├─ Accelerometer (100 Hz) ─┼─→ Mag Calibration → Madgwick Filter → Quaternion
└─ Magnetometer (50 Hz)  ─┘         (doc 02)        (doc 03)
                                                         │
GPS Location ─→ Magnetic Declination                     │
                    (doc 01)                              │
                       │                                  │
                       └──→ Apply to heading ←────────────┘
                                   │
                            Euler Angles (Az, Alt)
                                   │
                         N-Star Affine Alignment
                            (docs 04, 07)
                                   │
                        Celestial Augmentation
                              (doc 08)
                                   │
                          Final Corrected Az/Alt
                                   │
                    ┌───────────────┼───────────────┐
                    ▼               ▼               ▼
              Target Delta    UI Display    Alignment Pool
              (guidance)     (readings)    (SYNC updates)

ASTRONOMICAL PIPELINE (every 2 seconds)
Catalog RA/Dec (J2000)
    │
    ├─→ Precession (doc 05) → Current Epoch RA/Dec
    │
    └─→ raDecToAltAz() → Geometric Alt/Az
                              │
                        Refraction (doc 06) → Apparent Alt/Az
                              │
                        ← compared with device Az/Alt →
                              │
                          Delta (guidance arrows)
```

## Files That Will Be Modified

| File | Changes |
|---|---|
| `lib/orientation.ts` | Add declination parameter, mag calibration input |
| `lib/astro.ts` | Add precession, refraction functions |
| `lib/madgwick.ts` | NEW: Madgwick/Mahony filter class |
| `lib/alignment.ts` | NEW: Affine transform and N-star math |
| `lib/mag-calibration.ts` | NEW: Hard/soft iron calibration |
| `context/alignment-context.tsx` | Replace getOffsets with correctPosition |
| `context/settings-context.tsx` | Add mag calibration, declination storage |
| `app/(tabs)/observe.tsx` | Wire up gyroscope, use filter, apply pipeline |
| `app/(tabs)/settings.tsx` | Add calibration UI |
| `app/(tabs)/alignment.tsx` | Show quality metrics, star recommendations |
