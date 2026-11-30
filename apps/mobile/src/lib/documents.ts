import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { API_URL } from './config';
import { loadToken } from './token';

/**
 * Download an invoice / proforma / statement PDF with the app's token and open the share sheet
 * (WhatsApp, email, print, save to Files). On the web preview it opens in a new tab.
 */
export async function openPdf(path: string, filename: string) {
  const token = await loadToken();
  const url = `${API_URL}${path}`;
  if (Platform.OS === 'web') {
    const res = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, credentials: 'include' });
    if (!res.ok) throw new Error('Could not download the PDF');
    window.open(URL.createObjectURL(await res.blob()), '_blank');
    return;
  }
  const file = await File.downloadFileAsync(url, new File(Paths.cache, filename.replace(/[^\w.-]+/g, '-')), { headers: token ? { authorization: `Bearer ${token}` } : {}, idempotent: true });
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', dialogTitle: filename, UTI: 'com.adobe.pdf' });
}
export type DocKind = 'invoice' | 'proforma' | 'credit-note' | 'purchase-order';
export const docPath = (kind: DocKind, id: string) => `/api/documents/${kind}/${id}`;

/**
 * Anything the app can preview: the four documents, a customer's ledger (id = the customer), and the owner's
 * Profit & Loss / Balance Sheet (id unused, pass '-'; the period goes in extra: "from=…&to=…" or "asOf=…").
 */
export type BooksKind = 'pl' | 'bs';
export type PreviewKind = DocKind | 'statement' | BooksKind;
const BOOKS_REPORT: Record<BooksKind, string> = { pl: 'profit-loss', bs: 'balance-sheet' };
/** What the preview screen calls each kind. */
export const PREVIEW_NAME: Record<PreviewKind, string> = {
  invoice: 'Invoice', proforma: 'Proforma', 'credit-note': 'Credit note', 'purchase-order': 'Purchase order', statement: 'Ledger',
  pl: 'Profit & Loss', bs: 'Balance Sheet',
};

function basePath(kind: PreviewKind, id: string) {
  if (kind === 'statement') return `/api/statement/${id}`;
  if (kind === 'pl' || kind === 'bs') return `/api/books/report/${BOOKS_REPORT[kind]}`;
  return docPath(kind, id);
}

/** The PDF and its HTML page (the preview). extra: "copies=ORIGINAL,DUPLICATE" or "from=2026-04-01&to=2026-11-28". */
export function documentUrls(kind: PreviewKind, id: string, extra?: string) {
  const base = basePath(kind, id);
  return { pdf: `${base}${extra ? `?${extra}` : ''}`, html: `${base}?format=html${extra ? `&${extra}` : ''}` };
}

/** The in-app preview of a document (the same page the PDF is printed from), with Share PDF under it. */
export const previewHref = (kind: PreviewKind, id: string, number: string, extra?: string) =>
  `/preview?kind=${kind}&id=${encodeURIComponent(id)}&number=${encodeURIComponent(number)}${extra ? `&q=${encodeURIComponent(extra)}` : ''}` as const;
