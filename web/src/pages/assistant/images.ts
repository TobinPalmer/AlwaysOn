// Image helpers for attachments: downscale before upload (the agent caps a request at 15 MB and the
// model doesn't benefit from more than ~1600 px), plus a small thumbnail we keep in the local thread
// cache (the server only remembers the attachment *kind*).

const load = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image couldn’t be read.'));
    img.src = src;
  });

function draw(img: HTMLImageElement, max: number, quality: number): string {
  const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * s));
  const h = Math.max(1, Math.round(img.naturalHeight * s));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', quality);
}

export interface PreparedImage {
  /** data: URL, ≤1600 px JPEG — sent to the agent */
  data: string;
  /** data: URL, ≤240 px JPEG — kept in the local cache */
  thumb: string;
  name: string;
}

const readFile = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('That photo couldn’t be read.'));
    r.readAsDataURL(f);
  });

export async function prepareFile(f: File): Promise<PreparedImage> {
  if (!f.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp|gif)$/i.test(f.name)) throw new Error(`${f.name} isn’t an image.`);
  const src = URL.createObjectURL(f);
  try {
    const img = await load(src).catch(async () => load(await readFile(f)));
    return { data: draw(img, 1600, 0.85), thumb: draw(img, 240, 0.72), name: f.name || 'Photo' };
  } finally {
    URL.revokeObjectURL(src);
  }
}

export async function thumbOf(dataUrl: string, max = 240): Promise<string> {
  return draw(await load(dataUrl), max, 0.72);
}
