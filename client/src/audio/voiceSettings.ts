export const profiles = {
  Natural: { echo: false, engine: 'Off', leveling: false, gate: true, highPass: 50, margin: 6, floor: 0.25 },
  Balanced: { echo: true, engine: 'RNNoise', leveling: true, gate: true, highPass: 60, margin: 10, floor: 0.08 },
  'Noisy room': { echo: true, engine: 'DeepFilterNet', leveling: true, gate: true, highPass: 80, margin: 14, floor: 0.03 },
  Studio: { echo: false, engine: 'Off', leveling: false, gate: false, highPass: 0, margin: 0, floor: 1 }
} as const;

export type Profile = keyof typeof profiles;
export type VoiceSettings = {
  profile: Profile;
  engine: 'Off' | 'RNNoise' | 'DeepFilterNet';
  echo: boolean;
  leveling: boolean;
  gate: boolean;
  adaptive: boolean;
  threshold: number;
  mode: 'Open' | 'Voice activity' | 'Push to talk';
  key: string;
  fallback: boolean;
};

export function preset(profile: Profile) {
  const { engine, echo, leveling, gate } = profiles[profile];
  return { profile, engine, echo, leveling, gate, adaptive: true, threshold: -45 };
}

export const settingsKey = 'audio:voice:v1';
export function loadSettings() {
  const voice: VoiceSettings = { ...preset('Balanced'), mode: 'Open', key: 'KeyV', fallback: false };
  const result = { voice, input: 'default', output: 'default', gain: 100, volume: 100 };
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) ?? 'null');
    if (!saved) {
      const enabled = (name: string) => localStorage.getItem(`audio:${name}`) !== 'false';
      if (!enabled('browser_processing')) Object.assign(voice, preset('Studio'));
      else {
        voice.echo = enabled('echo_cancellation');
        voice.leveling = enabled('auto_gain_control');
        if (!enabled('noise_suppression')) voice.engine = 'Off';
      }
      return result;
    }
    for (const field of ['input', 'output'] as const) {
      if (typeof saved[field] === 'string' && saved[field]) result[field] = saved[field];
    }
    for (const field of ['gain', 'volume'] as const) {
      if (Number.isFinite(saved[field])) result[field] = Math.max(0, Math.min(field === 'gain' ? 200 : 100, saved[field]));
    }
    const v = saved.voice;
    if (!v) return result;
    if (typeof v.profile === 'string' && Object.hasOwn(profiles, v.profile)) Object.assign(voice, preset(v.profile));
    if (['RNNoise', 'DeepFilterNet', 'Off'].includes(v.engine)) voice.engine = v.engine;
    if (['Open', 'Voice activity', 'Push to talk'].includes(v.mode)) voice.mode = v.mode;
    if (typeof v.key === 'string' && /^(Key[A-Z]|Digit\d|Space|AltRight|ControlRight)$/.test(v.key)) voice.key = v.key;
    if (Number.isFinite(v.threshold)) voice.threshold = Math.max(-60, Math.min(-18, v.threshold));
    for (const field of ['echo', 'leveling', 'gate', 'adaptive', 'fallback'] as const) {
      if (typeof v[field] === 'boolean') voice[field] = v[field];
    }
    if (voice.profile === 'Studio' && voice.mode === 'Voice activity') voice.mode = 'Open';
  } catch { /* Storage may be disabled or corrupt. */ }
  return result;
}
