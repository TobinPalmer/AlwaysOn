// Small helpers shared by the monitor mock modules.
export const MB = 1024 ** 2;
export const GB = 1024 ** 3;
export const now = () => Date.now();
export const rnd = (a: number, b: number) => a + Math.random() * (b - a);
export const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
export const lc = (s: string) => s.toLowerCase().replace(/\.exe$/, '');
