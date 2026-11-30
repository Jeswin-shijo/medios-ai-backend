import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { orderQuantity, reorderDraft, reorderEml } from './pharmacy-reorder';
import type { StockRow } from './pharmacy-stock.service';

const row = (product: string, usable: number, reorderLevel: number, low: boolean): StockRow =>
  ({ product, label: product, medicine: product, store: 'main', usable, reorderLevel, low, batches: [], nearExpiry: 0, expired: 0 }) as StockRow;

describe('pharmacy reorder email', () => {
  test('orders up to twice the reorder level, in packs of 10, never less than 10', () => {
    assert.equal(orderQuantity(12, 50), 90);
    assert.equal(orderQuantity(0, 10), 20);
    assert.equal(orderQuantity(9, 5), 10);
  });

  test('lists only low products, most urgent first, with the hospital signature', () => {
    const d = reorderDraft(
      [row('pantoprazole-tab-40', 30, 50, true), row('paracetamol-tab-650', 500, 100, false), row('ticagrelor-tab-90', 2, 10, true)],
      { name: "St. Mary's Hospital", phone: '+91 4652 123456' },
      'orders@supplier.in',
      new Date('2026-11-30T09:00:00Z'),
      'Neethu George',
    );
    assert.deepEqual(d.items.map((i) => i.product), ['ticagrelor-tab-90', 'pantoprazole-tab-40']);
    assert.match(d.subject, /Purchase order: 2 medicines – St\. Mary's Hospital/);
    assert.match(d.body, /1\. ticagrelor-tab-90 — 20 tablets/);
    assert.match(d.body, /Neethu George\nPharmacy Department, St\. Mary's Hospital/);
    assert.doesNotMatch(d.body, /paracetamol/);
  });

  test('says so when nothing is low; the .eml is an unsent draft with the subject encoded', () => {
    const d = reorderDraft([row('x', 100, 10, false)], { name: 'H' }, 'a@b.in', new Date('2026-11-30T09:00:00Z'));
    assert.equal(d.items.length, 0);
    assert.match(d.subject, /No reorder needed/);
    const eml = reorderEml(d, 'Pharmacy <p@h.in>');
    assert.match(eml, /^From: Pharmacy <p@h\.in>\r\nTo: a@b\.in\r\nSubject: =\?UTF-8\?B\?/);
    assert.match(eml, /X-Unsent: 1/);
  });
});
