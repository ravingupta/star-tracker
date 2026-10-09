# Atmospheric Refraction Correction

## Priority: 6 (Nice to Have) | Accuracy Gain: 0–0.6° (near horizon) | Effort: Very Low

## The Problem

Earth's atmosphere bends light, making celestial objects appear **higher above the horizon** than their true geometric position. The effect is negligible at the zenith but grows dramatically near the horizon.

Currently `lib/astro.ts:37-71` (`raDecToAltAz`) computes the **geometric** (true) altitude — where the object actually is. But the user needs to point their telescope at the **apparent** altitude — where the object appears to be due to refraction.

### Refraction Table

| True Altitude | Refraction | Significance |
|---|---|---|
| 90° (zenith) | 0.0' | None |
| 60° | 0.6' | Negligible |
| 45° | 1.0' | Negligible |
| 30° | 1.7' | Negligible |
| 20° | 2.6' | Below sensor noise |
| 15° | 3.5' | Below sensor noise |
| 10° | 5.3' | Approaching sensor accuracy |
| 5° | 9.9' (~0.17°) | Within sensor accuracy |
| 2° | 18.3' (~0.31°) | Significant |
| 1° | 24.6' (~0.41°) | Significant |
| 0° (horizon) | 34-35' (~0.58°) | Very significant |

Objects below ~10° altitude are in the "refraction zone" where the correction starts to matter for phone-accuracy pointing.

## The Formulas

### Saemundsson Formula (True → Apparent)

This is the formula you need: given the **geometric (true)** altitude from `raDecToAltAz`, compute the **apparent** altitude where the user should actually point.

```
R = 1.02 / tan(h + 10.3/(h + 5.11))
```

Where:
- `R` = refraction in **arcminutes**
- `h` = true geometric altitude in **degrees**

Apparent altitude = true altitude + R/60

Accuracy: within 0.015 arcminutes for altitudes above the horizon.

### Temperature and Pressure Correction

The standard formula assumes 10°C and 1013.25 mbar (sea level). For other conditions:

```
R_corrected = R × (P / 1010) × (283 / (273 + T))
```

Where:
- `P` = atmospheric pressure in millibars
- `T` = temperature in degrees Celsius

### Bennett Formula (Apparent → True)

The inverse — given the observed/apparent altitude, compute the true geometric altitude:

```
R = 1 / tan(h_app + 7.31/(h_app + 4.4))
```

True altitude = apparent altitude - R/60

This is useful if you ever need to go the other direction (e.g., converting a sensor-measured altitude to a true altitude for catalog matching).

## Implementation

```typescript
const deg2rad = (d: number) => (d * Math.PI) / 180;

/**
 * Compute atmospheric refraction correction.
 *
 * Given a TRUE (geometric) altitude, returns the refraction in degrees
 * that should be ADDED to get the apparent altitude.
 *
 * @param altDeg    - True geometric altitude in degrees
 * @param tempC     - Temperature in Celsius (default: 10°C)
 * @param pressureMb - Atmospheric pressure in millibars (default: 1013.25)
 * @returns Refraction in degrees (always positive; add to true alt)
 */
export function atmosphericRefraction(
  altDeg: number,
  tempC: number = 10,
  pressureMb: number = 1013.25
): number {
  // Below -1°, object is well below horizon — no meaningful correction
  if (altDeg < -1) return 0;

  // Clamp to avoid tan(0) singularity at extreme negative altitudes
  const h = Math.max(altDeg, -0.5);

  // Saemundsson formula: refraction in arcminutes
  const tanArg = deg2rad(h + 10.3 / (h + 5.11));
  const R_arcmin = 1.02 / Math.tan(tanArg);

  // Temperature and pressure correction
  const R_corrected = R_arcmin * (pressureMb / 1010) * (283 / (273 + tempC));

  // Convert to degrees, ensure non-negative
  return Math.max(R_corrected / 60, 0);
}

/**
 * Convert true (geometric) altitude to apparent altitude.
 */
export function trueToApparentAltitude(
  trueAltDeg: number,
  tempC?: number,
  pressureMb?: number
): number {
  return trueAltDeg + atmosphericRefraction(trueAltDeg, tempC, pressureMb);
}
```

## Integration with Current Code

### Where to Apply

In `lib/astro.ts`, after computing the geometric Alt/Az, apply the refraction correction:

```typescript
export function raDecToAltAz(
  raHours: number,
  decDeg: number,
  latDeg: number,
  lonDeg: number,
  dateUTC: Date
): { alt: number; az: number } {
  // ... existing computation ...

  let azDeg = rad2deg(azRad);
  if (azDeg < 0) azDeg += 360.0;
  const altDeg = rad2deg(altRad);

  // NEW: Apply atmospheric refraction
  // The user needs to point at the apparent position, not the geometric one
  const apparentAlt = trueToApparentAltitude(altDeg);

  return { alt: apparentAlt, az: azDeg };
}
```

**Note**: Azimuth is not affected by refraction (the atmosphere is approximately uniform horizontally).

### Optional: Make it configurable

Since the correction is small for most observations (above 10° altitude), you could make it a setting:

```typescript
// In settings-context.tsx
applyRefraction: boolean;         // default: true
observingTempC: number;           // default: 10
observingPressureMb: number;      // default: 1013.25
```

And in the altitude details screen, show:
```
Geometric altitude: 8.3°
Refraction: +0.10°
Apparent altitude: 8.4°
```

## When Does It Matter?

For this app specifically, refraction matters when:

1. **Hunting objects near the horizon** (alt < 10°) — the 0.1–0.6° shift can make the difference between finding an object and missing it
2. **Rise/set time estimation** — objects are visible slightly before they geometrically rise above the horizon
3. **After good alignment** — once alignment gets you to 0.1–0.5° accuracy, the 0.1–0.6° refraction near the horizon becomes the dominant error

For objects above 20°, the correction is under 3 arcminutes (0.05°) — well below even calibrated phone sensor accuracy.

## Extended: Refraction by Wavelength

Refraction is slightly wavelength-dependent (blue light bends more than red). The effect is tiny (~1 arcsecond differential between blue and red at 10° altitude) and completely irrelevant for this app. Mentioning only for completeness.

## References

- [Atmospheric Refraction — Wikipedia](https://en.wikipedia.org/wiki/Atmospheric_refraction)
- [Bennett & Saemundsson Formulas](https://en.wikipedia.org/wiki/Atmospheric_refraction#Calculating_refraction)
- [Atmospheric Refraction Calculator — SDSU](https://aty.sdsu.edu/explain/atmos_refr/calc.html)
- [Astronomical Algorithms — Jean Meeus, Chapter 16](https://www.willbell.com/math/mc1.HTM)
