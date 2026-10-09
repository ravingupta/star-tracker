# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Star Tracker is a mobile astronomy app for telescope users built with **Expo 54 + React Native 0.81 + React 19** in **TypeScript**. It uses device sensors (accelerometer, magnetometer, GPS) to help locate and track celestial objects. Supports iOS, Android, and Web.

## Common Commands

- `npx expo start` — Start Expo dev server
- `npx expo run:ios` — Build and run on iOS simulator/device
- `npx expo run:android` — Build and run on Android emulator/device
- `npx expo start --web` — Run web preview
- `npx expo lint` — Run ESLint
- `eas build --profile development` — EAS cloud build (dev)
- `eas build --profile production` — EAS cloud build (production)

No test framework is configured.

## Architecture

### Navigation (Expo Router — file-based)

`app/_layout.tsx` wraps the app in three context providers (Settings → Alignment → Target) and a Stack navigator. The main UI is a bottom-tab navigator defined in `app/(tabs)/_layout.tsx` with four tabs: Observe, Targets, Alignment, Settings. Modal screens for detail views (altitude, compass, GPS) are additional stack routes.

### State Management (React Context)

Three providers in `context/` manage all shared state:

- **SettingsProvider** — App preferences, telescope/eyepiece/filter configuration, light pollution level, sensor calibration offsets. Persists to AsyncStorage.
- **AlignmentProvider** — Telescope alignment points and offset corrections. Computes least-squares fitting for multi-point alignment. Depends on SettingsProvider.
- **TargetProvider** — Selected celestial target (from catalog or manual RA/Dec input).

### Core Libraries (`lib/`)

- **astro.ts** — Astronomical math: Julian Date conversion, Greenwich Sidereal Time, RA/Dec to Alt/Az coordinate transformation.
- **orientation.ts** — Sensor processing: pitch/roll from accelerometer, tilt-compensated heading from magnetometer, azimuth via cross-product method.

### Constants

- **catalog.ts** — 44 celestial objects (stars, galaxies, nebulae, clusters) with RA (hours) and Dec (degrees).
- **theme.ts** — Light/dark color palettes and font definitions.

### Key Data Types

`CatalogItem` (name, ra, dec, type), `AlignmentPoint` (star, device vs calculated Alt/Az), `Telescope` (aperture, focal length, eyepieces), `Eyepiece` (focal length, apparent FOV), `Filter` (type, wavelength, bandwidth, transmission).

### Screen Responsibilities

- **observe.tsx** (~785 lines) — Main real-time tracking screen with sensor readings, target info, and Alt/Az guidance. This is the largest and most complex screen.
- **settings.tsx** (~826 lines) — All configuration: sensor calibration, location, telescope/eyepiece/filter management, debug overlay.
- **alignment.tsx** — Multi-star alignment workflow with point management and quality display.
- **targets.tsx** — Catalog browser and manual target input.

## Tech Choices

- **Package manager:** npm
- **Routing:** expo-router (file-based)
- **Persistence:** @react-native-async-storage/async-storage
- **Animations:** react-native-reanimated
- **Icons:** expo-symbols (SF Symbols on iOS), @expo/vector-icons fallback
- **Sensors:** expo-sensors (accelerometer, magnetometer), expo-location (GPS)
- **Haptics:** expo-haptics for tactile feedback on interactions
