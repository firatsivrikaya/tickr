// Pictures are kept inside the drawing, so they're shrunk to fit this many pixels a side to stay small enough to save.
const MAX_SIDE = 640;

export function pickImage(): Promise<{ src: string; aspect: number } | null> {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  return new Promise((resolve) => {
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        resolve({ src: canvas.toDataURL('image/webp', 0.8), aspect: bitmap.height / bitmap.width });
      } catch {
        resolve(null);
      }
    });
    input.click();
  });
}
