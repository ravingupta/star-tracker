import type { CatalogItem } from '@/constants/catalog';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

export type AlignmentPoint = {
  star: CatalogItem;
  deviceAz: number; // degrees
  deviceAlt: number; // degrees
  calculatedAz: number; // degrees
  calculatedAlt: number; // degrees
};

export type AlignmentPointWithError = AlignmentPoint & {
  azResidual: number;
  altResidual: number;
  totalError: number;
  isOutlier: boolean;
};

type AlignmentState = {
  alignmentPoints: AlignmentPoint[];
  addAlignmentPoint: (point: AlignmentPoint) => void;
  clearAlignment: () => void;
  removeAlignmentPoint: (index: number) => void;
  getOffsets: () => { azOffset: number; altOffset: number };
  getAlignmentQuality: () => { quality: 'none' | '1-star' | '2-star' | '3-star'; rmsError: number };
  getPointsWithErrors: () => AlignmentPointWithError[];
};

const AlignmentContext = createContext<AlignmentState | undefined>(undefined);

const ALIGNMENT_STORAGE_KEY = '@star_tracker_alignment_points';

export function AlignmentProvider({ children }: { children: React.ReactNode }) {
  const [alignmentPoints, setAlignmentPoints] = useState<AlignmentPoint[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  // Load alignment data on mount
  useEffect(() => {
    const loadAlignment = async () => {
      try {
        const stored = await AsyncStorage.getItem(ALIGNMENT_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored) as AlignmentPoint[];
          setAlignmentPoints(parsed);
        }
      } catch (error) {
        console.error('Failed to load alignment data:', error);
      } finally {
        setIsLoaded(true);
      }
    };
    loadAlignment();
  }, []);

  // Save alignment data whenever it changes
  useEffect(() => {
    if (!isLoaded) return; // Don't save until initial load is complete

    const saveAlignment = async () => {
      try {
        await AsyncStorage.setItem(ALIGNMENT_STORAGE_KEY, JSON.stringify(alignmentPoints));
      } catch (error) {
        console.error('Failed to save alignment data:', error);
      }
    };
    saveAlignment();
  }, [alignmentPoints, isLoaded]);

  const addAlignmentPoint = (point: AlignmentPoint) => {
    setAlignmentPoints(prev => [...prev, point]);
  };

  const clearAlignment = () => {
    setAlignmentPoints([]);
  };

  const removeAlignmentPoint = (index: number) => {
    setAlignmentPoints(prev => prev.filter((_, i) => i !== index));
  };

  // Helper to normalize angle difference to [-180, +180] range
  const normalizeAngleDiff = (diff: number): number => {
    let normalized = diff;
    while (normalized > 180) normalized -= 360;
    while (normalized < -180) normalized += 360;
    return normalized;
  };

  const getOffsets = () => {
    if (alignmentPoints.length === 0) {
      return { azOffset: 0, altOffset: 0 };
    }

    if (alignmentPoints.length === 1) {
      // Simple offset for single point
      const point = alignmentPoints[0];
      return {
        azOffset: normalizeAngleDiff(point.deviceAz - point.calculatedAz),
        altOffset: point.deviceAlt - point.calculatedAlt,
      };
    }

    // Proper least squares fit for multiple points
    // For azimuth, we need to handle wraparound (359° and 1° should average to 0°, not 180°)
    // Calculate mean offset handling angle wraparound

    let sumAzDiff = 0;
    let sumAltDiff = 0;

    alignmentPoints.forEach(point => {
      const azDiff = normalizeAngleDiff(point.deviceAz - point.calculatedAz);
      sumAzDiff += azDiff;
      sumAltDiff += point.deviceAlt - point.calculatedAlt;
    });

    return {
      azOffset: sumAzDiff / alignmentPoints.length,
      altOffset: sumAltDiff / alignmentPoints.length,
    };
  };

  const getAlignmentQuality = (): { quality: 'none' | '1-star' | '2-star' | '3-star'; rmsError: number } => {
    const count = alignmentPoints.length;
    if (count === 0) return { quality: 'none', rmsError: 0 };

    let quality: 'none' | '1-star' | '2-star' | '3-star' = 'none';
    if (count === 1) quality = '1-star';
    else if (count === 2) quality = '2-star';
    else quality = '3-star';

    // Calculate RMS error
    const offsets = getOffsets();
    let sumSquaredError = 0;

    alignmentPoints.forEach(point => {
      const azDiff = normalizeAngleDiff(point.deviceAz - point.calculatedAz);
      const azResidual = azDiff - offsets.azOffset;
      const altResidual = (point.deviceAlt - point.calculatedAlt) - offsets.altOffset;

      // Combined error (pythagorean distance in degrees)
      sumSquaredError += azResidual * azResidual + altResidual * altResidual;
    });

    const rmsError = Math.sqrt(sumSquaredError / count);

    return { quality, rmsError };
  };

  const getPointsWithErrors = (): AlignmentPointWithError[] => {
    if (alignmentPoints.length === 0) return [];

    const offsets = getOffsets();
    const { rmsError } = getAlignmentQuality();

    // A point is an outlier if its error is > 3x RMS error (or > 5° if RMS is small)
    const outlierThreshold = Math.max(rmsError * 3, 5);

    return alignmentPoints.map(point => {
      const azDiff = normalizeAngleDiff(point.deviceAz - point.calculatedAz);
      const azResidual = azDiff - offsets.azOffset;
      const altResidual = (point.deviceAlt - point.calculatedAlt) - offsets.altOffset;
      const totalError = Math.sqrt(azResidual * azResidual + altResidual * altResidual);

      return {
        ...point,
        azResidual,
        altResidual,
        totalError,
        isOutlier: totalError > outlierThreshold && alignmentPoints.length > 2,
      };
    });
  };

  const value = useMemo<AlignmentState>(
    () => ({
      alignmentPoints,
      addAlignmentPoint,
      clearAlignment,
      removeAlignmentPoint,
      getOffsets,
      getAlignmentQuality,
      getPointsWithErrors,
    }),
    [alignmentPoints]
  );

  return <AlignmentContext.Provider value={value}>{children}</AlignmentContext.Provider>;
}

export function useAlignmentContext(): AlignmentState {
  const ctx = useContext(AlignmentContext);
  if (!ctx) throw new Error('useAlignmentContext must be used within AlignmentProvider');
  return ctx;
}
