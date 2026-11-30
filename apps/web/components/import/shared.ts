'use client';

export type ImportKind = 'items' | 'stock';
export interface PickedFile { name: string; base64: string; size: number }

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * The file picked on the item import, kept in memory so "continue with the Opening Stock sheet"
 * can open the stock import with the same workbook (client-side navigation keeps this module alive).
 */
let carried: PickedFile | null = null;
export const carryFile = (f: PickedFile | null) => { carried = f; };
export const takeCarriedFile = () => { const f = carried; carried = null; return f; };

export function readFileBase64(file: File): Promise<PickedFile> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: file.name, size: file.size, base64: String(r.result).replace(/^data:[^,]*,/, '') });
    r.onerror = () => reject(new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
}

/** Save a base64 .xlsx that came from the API. */
export function downloadBase64(fileName: string, base64: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Spreadsheet column letter for a 0-based index: 0 → A, 27 → AB. */
export const colLetter = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

export const isAutoColumn = (h: string | undefined) => !!h && /\(\s*auto\s*\)/i.test(h);
