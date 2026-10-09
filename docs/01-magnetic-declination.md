# Magnetic Declination Correction

## Priority: 1 (Critical) | Accuracy Gain: 5–15° | Effort: Very Low

## The Problem

The magnetometer measures **magnetic north**, which differs from **true north** (geographic north) by an angle called **magnetic declination**. This offset varies by location and ranges from -25° to +25° globally. At mid-latitudes in the US, it's typically 5–15°.

Currently in `lib/orientation.ts:86`:

```typescript
// TODO: For true north, we would need to add magnetic declination
// For now, the heading offset can be used to compensate
```

Both `tiltCompensatedHeading()` and `azimuthFromAccelMag()` apply `settings.headingOffset` as a manual workaround, but users don't know their local declination and shouldn't have to look it up.

This is likely the **single largest accuracy gain** available for the least effort.

## The Solution: World Magnetic Model (WMM)

The WMM is the standard model used by the US/UK military and all navigation systems. WMM2025 was released December 17, 2024 and is valid through late 2029.

Given GPS coordinates (latitude, longitude) and the current date, the WMM computes:

- **Declination** (variation): angle between true north and magnetic north
- **Inclination** (dip): angle of the field below horizontal
- **Field intensity**: total field strength in nanotesla

The correction is one line:

```
true_heading = magnetic_heading + declination
```

## Available JavaScript Libraries

All are pure JavaScript with no native dependencies — they work directly in React Native/Expo.

### Option A: `geomagnetism` (recommended)

```bash
npm install geomagnetism
```

```typescript
import geomagnetism from 'geomagnetism';

// Call once per GPS fix or per session
const model = geomagnetism.model(new Date());
const info = model.point([latitude, longitude]);
const declination = info.decl; // degrees (positive = east)
```

- Implements multiple WMM coefficient sets
- Automatically selects the correct model by date
- Well-maintained, used in production apps

### Option B: `geomagJS`

Lighter weight, single WMM version. Takes lat/lon/altitude/date directly.

### Option C: `geomag`

Another option implementing the WMM.

## Implementation Plan

### 1. Install the dependency

```bash
npm install geomagnetism
```

### 2. Compute declination in the observe screen

In `app/(tabs)/observe.tsx`, when GPS location is acquired or updated:

```typescript
import geomagnetism from 'geomagnetism';

// Inside the GPS location callback or effect:
const model = geomagnetism.model(new Date());
const geomagInfo = model.point([lat, lon]);
const declination = geomagInfo.decl; // degrees
```

Store the declination in a ref or state. It changes very slowly (a few arcminutes per year), so computing it once per GPS fix is sufficient.

### 3. Apply to heading calculation

In the orientation tick function (`observe.tsx:145-176`), after computing the raw heading:

```typescript
const headingRaw = azimuthFromAccelMag(a, m, settings, {
  forwardAxis: 'y',
  forwardSign: 1
});

// Apply magnetic declination for true north
const headingTrueNorth = ((headingRaw + declination) % 360 + 360) % 360;
```

### 4. Alternative: Apply in `lib/orientation.ts` directly

Instead of patching the observe screen, modify `azimuthFromAccelMag()` to accept a declination parameter:

```typescript
export function azimuthFromAccelMag(
  accel: Vec3,
  mag: Vec3,
  settings?: OrientationSettings,
  opts?: {
    forwardAxis?: 'x' | 'y' | 'z';
    forwardSign?: 1 | -1;
    declination?: number; // magnetic declination in degrees
  }
) {
  // ... existing calculation ...

  // Apply magnetic declination (true north correction)
  if (opts?.declination) {
    headingDeg += opts.declination;
    headingDeg = ((headingDeg % 360) + 360) % 360;
  }

  // Apply optional user offset
  if (settings?.headingOffset) {
    headingDeg += settings.headingOffset;
    // ...
  }

  return headingDeg;
}
```

### 5. Store in settings context

Add `magneticDeclination` to the settings context so it's available app-wide:

```typescript
// In settings-context.tsx
magneticDeclination: number; // auto-computed from GPS, degrees
```

This lets the alignment screen also use the corrected heading.

## Accuracy

The WMM itself is accurate to ~0.5° in declination. The model coefficients are updated every 5 years by NOAA/NCEI. Declination changes slowly (a few arcminutes per year), so computing it once per session or per GPS fix is more than sufficient.

## Example Declination Values

| Location | Declination |
|---|---|
| New York, NY | -13.0° (west) |
| Los Angeles, CA | +11.5° (east) |
| London, UK | -0.5° (west) |
| Sydney, Australia | +12.0° (east) |
| Reykjavik, Iceland | -15.5° (west) |
| São Paulo, Brazil | -21.5° (west) |

Without this correction, a user in New York would have their heading off by 13° — enough to completely miss a target in the eyepiece even with perfect alignment.

## References

- [World Magnetic Model — NCEI/NOAA](https://www.ncei.noaa.gov/products/world-magnetic-model)
- [geomagnetism npm package](https://github.com/naturalatlas/geomagnetism)
- [Magnetic Declination — Wikipedia](https://en.wikipedia.org/wiki/Magnetic_declination)
