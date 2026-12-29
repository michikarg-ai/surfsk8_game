/** Truck setup of the surfskate: only scales how fast the board turns (see `presetGain` in SurfskateController). */
export type TruckFeelPreset = 'smooth' | 'balanced' | 'snappy';

export const TRUCK_FEEL_PRESETS: TruckFeelPreset[] = ['smooth', 'balanced', 'snappy'];
export const TRUCK_FEEL_STORAGE_KEY = 'surfsk8.truckFeel';
export const DEFAULT_TRUCK_FEEL: TruckFeelPreset = 'balanced';

export function getSavedTruckFeel(): TruckFeelPreset {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(TRUCK_FEEL_STORAGE_KEY);
      const known = TRUCK_FEEL_PRESETS.find((p) => p === saved);
      if (known) return known;
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_TRUCK_FEEL;
}

export function saveTruckFeel(preset: TruckFeelPreset): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TRUCK_FEEL_STORAGE_KEY, preset);
    }
  } catch {
    // Ignore storage access errors
  }
}

/** The preset `dir` steps away, wrapping around at both ends. */
export function stepTruckFeel(current: TruckFeelPreset, dir: number): TruckFeelPreset {
  const count = TRUCK_FEEL_PRESETS.length;
  return TRUCK_FEEL_PRESETS[(TRUCK_FEEL_PRESETS.indexOf(current) + dir + count) % count];
}
