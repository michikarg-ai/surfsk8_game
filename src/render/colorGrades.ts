/** Colour-grade parameters. Neutral values leave the picture untouched. */
export interface ColorGrade {
  /** Linear multiplier applied before the tone curve (1 = neutral). */
  exposure: number;
  /** S-curve strength around a slightly dark mid grey; keeps pure black and white fixed (0 = neutral, stay below 0.4). */
  contrast: number;
  /** 0 = greyscale, 1 = neutral. */
  saturation: number;
  /** Multiplicative tints for the dark and the bright end of the picture. */
  shadowTint: readonly [number, number, number];
  highlightTint: readonly [number, number, number];
  /** Corner darkening, 0..1. */
  vignette: number;
  /** Per-look multiplier on the global bloom strength. */
  bloom: number;
}

export const NEUTRAL_GRADE: ColorGrade = {
  exposure: 1,
  contrast: 0,
  saturation: 1,
  shadowTint: [1, 1, 1],
  highlightTint: [1, 1, 1],
  vignette: 0,
  bloom: 1,
};

type Mood = 'golden_hour' | 'night';

const GRADES: Record<string, Record<Mood, ColorGrade>> = {
  airport_skatepark: {
    golden_hour: {
      exposure: 1.02,
      contrast: 0.1,
      saturation: 1.05,
      shadowTint: [0.96, 0.99, 1.05],
      highlightTint: [1.02, 1.0, 0.97],
      vignette: 0.14,
      bloom: 1,
    },
    night: {
      exposure: 1.04,
      contrast: 0.1,
      saturation: 1.04,
      shadowTint: [0.95, 0.99, 1.07],
      highlightTint: [1.02, 1.0, 0.97],
      vignette: 0.18,
      bloom: 1.2,
    },
  },
  im_gefilde: {
    golden_hour: {
      exposure: 1.02,
      contrast: 0.1,
      saturation: 1.05,
      shadowTint: [0.97, 0.99, 1.04],
      highlightTint: [1.02, 1.0, 0.97],
      vignette: 0.14,
      bloom: 1,
    },
    night: {
      exposure: 1.04,
      contrast: 0.1,
      saturation: 1.03,
      shadowTint: [0.95, 0.99, 1.07],
      highlightTint: [1.02, 1.0, 0.97],
      vignette: 0.18,
      bloom: 1.2,
    },
  },
  pacifica_bowl: {
    golden_hour: {
      exposure: 1.03,
      contrast: 0.12,
      saturation: 1.06,
      shadowTint: [0.95, 1.0, 1.05],
      highlightTint: [1.03, 1.0, 0.96],
      vignette: 0.14,
      bloom: 1,
    },
    night: {
      exposure: 1.05,
      contrast: 0.08,
      saturation: 1.04,
      shadowTint: [0.95, 1.0, 1.07],
      highlightTint: [1.01, 1.0, 0.98],
      vignette: 0.18,
      bloom: 1.2,
    },
  },
  // 1975 slide film: warm lights, cooler shadows, full colour
  dogtown_pool: {
    golden_hour: {
      exposure: 1.04,
      contrast: 0.13,
      saturation: 1.06,
      shadowTint: [0.96, 1.0, 1.05],
      highlightTint: [1.02, 1.0, 0.97],
      vignette: 0.14,
      bloom: 1,
    },
    night: {
      exposure: 1.06,
      contrast: 0.1,
      saturation: 1.05,
      shadowTint: [0.95, 1.0, 1.06],
      highlightTint: [1.03, 1.0, 0.95],
      vignette: 0.18,
      bloom: 1.25,
    },
  },
  // Atlantic storm: cool, contrasty; bright cloud sky, so less bloom
  nazare_farol: {
    golden_hour: {
      exposure: 1.02,
      contrast: 0.14,
      saturation: 0.98,
      shadowTint: [0.95, 1.0, 1.04],
      highlightTint: [1.02, 1.0, 0.98],
      vignette: 0.18,
      bloom: 0.7,
    },
    night: {
      exposure: 1.05,
      contrast: 0.08,
      saturation: 1.0,
      shadowTint: [0.95, 1.0, 1.06],
      highlightTint: [1.02, 1.0, 0.97],
      vignette: 0.2,
      bloom: 1.1,
    },
  },
};

export function getColorGrade(parkId: string, mood: Mood): ColorGrade {
  return GRADES[parkId]?.[mood] ?? NEUTRAL_GRADE;
}
