import { productByKey, STORE_LABEL } from './pharmacy-catalogue';
import type { StockRow } from './pharmacy-stock.service';

/**
 * A purchase-order email to the supplier for every product below its reorder level.
 * Built from the stock list by fixed rules (no AI): it orders enough to reach twice the
 * reorder level, so one delivery covers the next cycle. Nothing is sent from here; staff
 * copy it or open it in their own email app.
 */

export interface ReorderItem {
  product: string;
  label: string;
  store: string;
  onHand: number;
  reorderLevel: number;
  orderQty: number;
  unit: string;
}

export interface ReorderDraft {
  to: string;
  subject: string;
  body: string;
  items: ReorderItem[];
  createdAt: string;
}

export interface HospitalInfo {
  name?: string;
  address?: string;
  phone?: string;
  email?: string;
}

const plural = (unit: string, n: number) => (n === 1 ? unit : `${unit}s`);

/** Enough to bring the stock to twice the reorder level, rounded up to a pack of 10. */
export function orderQuantity(onHand: number, reorderLevel: number): number {
  const target = Math.max(reorderLevel * 2, reorderLevel + 1);
  return Math.max(10, Math.ceil((target - onHand) / 10) * 10);
}

export function reorderItems(rows: StockRow[]): ReorderItem[] {
  return rows
    .filter((r) => r.low)
    .map((r) => ({
      product: r.product,
      label: r.label,
      store: STORE_LABEL[r.store] ?? r.store,
      onHand: r.usable,
      reorderLevel: r.reorderLevel,
      orderQty: orderQuantity(r.usable, r.reorderLevel),
      unit: productByKey(r.product)?.issueUnit ?? 'unit',
    }))
    .sort((a, b) => a.onHand / Math.max(1, a.reorderLevel) - b.onHand / Math.max(1, b.reorderLevel));
}

export function reorderDraft(rows: StockRow[], hospital: HospitalInfo, to: string, now: Date, sender = 'Pharmacy'): ReorderDraft {
  const items = reorderItems(rows);
  const name = hospital.name?.trim() || 'Our hospital';
  const day = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const subject = items.length
    ? `Purchase order: ${items.length} medicine${items.length === 1 ? '' : 's'} – ${name} – ${day}`
    : `No reorder needed – ${name} – ${day}`;
  const table = items
    .map((it, i) => `${i + 1}. ${it.label} — ${it.orderQty} ${plural(it.unit, it.orderQty)}  (in stock: ${it.onHand}, reorder level: ${it.reorderLevel}, store: ${it.store})`)
    .join('\n');
  const signature = [sender, `Pharmacy Department, ${name}`, hospital.address?.replace(/,?\s*\n\s*/g, ', '), hospital.phone ? `Phone: ${hospital.phone}` : '', hospital.email ? `Email: ${hospital.email}` : '']
    .filter(Boolean)
    .join('\n');
  const body = items.length
    ? [
        'Dear Sir/Madam,',
        '',
        `Please supply the following medicines to ${name}. They are below our reorder level.`,
        '',
        table,
        '',
        'Kindly confirm availability, the batch numbers with expiry dates (at least 12 months remaining), the rates and the expected delivery date.',
        'Please send the invoice with the delivery.',
        '',
        'Thank you.',
        '',
        'Regards,',
        signature,
      ].join('\n')
    : ['Dear Sir/Madam,', '', `No medicines are below the reorder level at ${name} today.`, '', 'Regards,', signature].join('\n');
  return { to, subject, body, items, createdAt: now.toISOString() };
}

/** The draft as an .eml file: opening it in Outlook or Thunderbird shows a ready-to-send message. */
export function reorderEml(d: ReorderDraft, from: string): string {
  const enc = (s: string) => `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
  return [
    `From: ${from}`,
    `To: ${d.to}`,
    `Subject: ${enc(d.subject)}`,
    `Date: ${new Date(d.createdAt).toUTCString()}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(d.body.replace(/\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n'),
    '',
  ].join('\r\n');
}
