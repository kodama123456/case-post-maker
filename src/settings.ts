export interface Settings {
  blurStrength: number;
  blurSize: number;
  colorMatch: number;
  blackBg: boolean;
  labels: boolean;
  /** Dropbox で探す医師のフォルダ */
  doctor: string;
}

export const DEFAULTS: Settings = {
  blurStrength: 6,
  blurSize: 1,
  colorMatch: 1,
  blackBg: true,
  labels: true,
  doctor: '守屋',
};

const KEY = 'case-post-maker-settings-v1';

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* 保存できなくても動く */
  }
}
