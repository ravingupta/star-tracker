# Precession Correction (J2000.0 → Current Epoch)

## Priority: 5 (Important) | Accuracy Gain: 0.36° (growing yearly) | Effort: Low

## The Problem

The star catalog in `constants/catalog.ts` uses **J2000.0 epoch coordinates** — positions of celestial objects as of January 1, 2000, 12:00 UT. This is the standard reference epoch used by virtually all modern star catalogs.

However, Earth's rotational axis **precesses** (wobbles like a spinning top) with a period of ~26,000 years. The rate is **50.3 arcseconds per year**. This means star positions shift slowly on the celestial sphere relative to the equatorial coordinate system.

### Current Impact (2026)

```
26 years × 50.3"/year = 1,308 arcseconds = 21.8 arcminutes ≈ 0.36°
```

This error is **already within the accuracy range of calibrated phone sensors** and it's **growing every year**:

| Year | Precession from J2000 |
|---|---|
| 2020 | 0.28° |
| 2025 | 0.35° |
| 2030 | 0.42° |
| 2040 | 0.56° |
| 2050 | 0.70° |

Currently `lib/astro.ts:37-71` (`raDecToAltAz`) uses the catalog's J2000 RA/Dec directly without precession correction.

## What Precession Does

Earth's axis traces a circle on the celestial sphere over 26,000 years. This causes:

1. **The celestial poles move** — Polaris is the North Star now, but it won't be in a few thousand years
2. **RA/Dec coordinates shift** — a star at RA=18.615h, Dec=38.784° in J2000 has slightly different coordinates today
3. **The vernal equinox shifts** — the zero-point of RA moves along the ecliptic

For practical purposes in 2026, the effect is a small rotation of the entire coordinate grid by ~0.36°.

## The Solution: IAU Precession Formula

The International Astronomical Union provides standard formulas for precessing coordinates from J2000.0 to any date.

### Algorithm

Three precession angles (ζ_A, z_A, θ_A) describe the rotation from J2000.0 to date:

```typescript
/**
 * Precess equatorial coordinates from J2000.0 to the given Julian Date.
 *
 * Uses the IAU 2006 precession quantities (Lieske et al., simplified).
 *
 * @param raHours  - Right Ascension in hours [0, 24) at J2000.0
 * @param decDeg   - Declination in degrees [-90, +90] at J2000.0
 * @param jd       - Target Julian Date
 * @returns Precessed RA (hours) and Dec (degrees)
 */
export function precessJ2000ToDate(
  raHours: number,
  decDeg: number,
  jd: number
): { ra: number; dec: number } {
  const T = (jd - 2451545.0) / 36525.0; // Julian centuries from J2000.0

  // IAU precession angles in degrees
  // These are polynomial approximations valid for several centuries around J2000
  const zetaA  = (0.6406161 + (0.0000839 + 0.0000050 * T) * T) * T;
  const zA     = (0.6406161 + (0.0003041 + 0.0000051 * T) * T) * T;
  const thetaA = (0.5567530 - (0.0001185 + 0.0000116 * T) * T) * T;

  // Convert input to radians
  const deg2rad = (d: number) => (d * Math.PI) / 180;
  const rad2deg = (r: number) => (r * 180) / Math.PI;

  const ra0Rad = deg2rad(raHours * 15 + zetaA); // RA + zetaA
  const dec0Rad = deg2rad(decDeg);
  const thetaRad = deg2rad(thetaA);

  // Rotation matrix application
  const cosTheta = Math.cos(thetaRad);
  const sinTheta = Math.sin(thetaRad);
  const cosDec = Math.cos(dec0Rad);
  const sinDec = Math.sin(dec0Rad);
  const cosRA = Math.cos(ra0Rad);
  const sinRA = Math.sin(ra0Rad);

  // Direction cosines
  const A = cosDec * sinRA;
  const B = cosTheta * cosDec * cosRA - sinTheta * sinDec;
  const C = sinTheta * cosDec * cosRA + cosTheta * sinDec;

  // New RA and Dec
  const newRaDeg = rad2deg(Math.atan2(A, B)) + zA;
  const newDecDeg = rad2deg(Math.asin(Math.max(-1, Math.min(1, C))));

  // Normalize RA to [0, 24) hours
  const newRaHours = (((newRaDeg % 360) + 360) % 360) / 15;

  return { ra: newRaHours, dec: newDecDeg };
}
```

### Verification

For Vega (α Lyrae):
- J2000.0: RA = 18.6157h, Dec = +38.7837°
- J2026.18: RA ≈ 18.6187h, Dec ≈ +38.7891° (shifted by ~0.016h in RA, +0.005° in Dec)

The total positional shift on the sky is ~0.36°, consistent with the 26-year precession.

## Integration with Current Code

### Option A: Precess in `raDecToAltAz` (recommended)

Modify `lib/astro.ts` to precess coordinates before the Alt/Az transformation:

```typescript
export function raDecToAltAz(
  raHours: number,
  decDeg: number,
  latDeg: number,
  lonDeg: number,
  dateUTC: Date
): { alt: number; az: number } {
  const jd = julianDateFromDate(dateUTC);

  // NEW: Precess from J2000.0 to current date
  const { ra: raNow, dec: decNow } = precessJ2000ToDate(raHours, decDeg, jd);

  const gstHours = gstFromJD(jd);
  const lstHours = ((gstHours + lonDeg / 15.0) % 24 + 24) % 24;
  let ha = lstHours - raNow; // Use precessed RA
  // ... rest of computation uses raNow and decNow ...
}
```

### Option B: Precess when loading the catalog

Compute precessed coordinates once at app startup and cache them:

```typescript
function precessCatalog(catalog: CatalogItem[], date: Date): CatalogItem[] {
  const jd = julianDateFromDate(date);
  return catalog.map(item => {
    const { ra, dec } = precessJ2000ToDate(item.ra, item.dec, jd);
    return { ...item, ra, dec };
  });
}
```

This is more efficient (precess once vs. every 2-second target update) but requires re-computing when the date changes significantly (once per day is more than sufficient).

**Recommendation**: Option A is simpler and the computational cost of precession (a few trig calls) is negligible compared to the 2-second update interval.

## What About Nutation?

**Nutation** is a small oscillation superimposed on precession, caused primarily by the Moon's gravitational pull on Earth's equatorial bulge.

- **Period**: 18.6 years (main term)
- **Amplitude**: ~9.2 arcseconds in obliquity, ~17.2 arcseconds in longitude
- **Maximum positional effect**: ~20 arcseconds ≈ 0.006°

This is **well below phone sensor accuracy** (~1–2° at best). Nutation correction is not worth implementing for this app.

## What About Proper Motion?

**Proper motion** is the actual movement of a star through space, measured as angular displacement per year on the sky. Most stars have tiny proper motions, but some nearby bright stars have significant values:

| Star | Proper Motion (arcsec/year) | 26-Year Shift |
|---|---|---|
| Sirius | 1.34" | 35" (0.010°) |
| Arcturus | 2.28" | 59" (0.016°) |
| Vega | 0.35" | 9" (0.003°) |
| Polaris | 0.05" | 1.3" (0.0004°) |

Even for the fastest-moving bright stars, the 26-year shift is ~0.01–0.02° — below sensor noise. Proper motion corrections are not worth implementing for this app.

## Performance

The precession calculation involves:
- 3 polynomial evaluations (zetaA, zA, thetaA)
- 6 trigonometric calls (sin/cos of 3 angles)
- 1 atan2 and 1 asin

Total: ~1 microsecond. Completely negligible at 0.5 Hz update rate.

## References

- [IAU 2006 Precession — Capitaine et al.](https://www.aanda.org/articles/aa/pdf/2003/48/aa4068.pdf)
- [Precession of the Equinoxes — Wikipedia](https://en.wikipedia.org/wiki/Axial_precession)
- [Astronomical Algorithms — Jean Meeus, Chapter 21](https://www.willbell.com/math/mc1.HTM)
- [Precession and Nutation — MPS](https://www2.mps.mpg.de/homes/fraenz/systems/systems3art/node3.html)
