import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isoDate } from '../../common/utils/clinic-time';
import {
  Equipment,
  EquipmentDocument,
  SupplyItem,
  SupplyItemDocument,
  SupplyMovement,
  SupplyMovementDocument,
  SupplyRequest,
  SupplyRequestDocument,
} from './schemas/nursing.schemas';
import { EquipmentServicedDto, EquipmentStatusDto, SupplyMoveDto, SupplyRequestDto } from './dto/nursing.dto';
import { NursingContextService } from './nursing-context.service';

const actorOf = (user: any) => ({ id: String(user?._id ?? user?.id ?? ''), name: user?.name ?? 'Staff' });
const DAY = 24 * 3600_000;

/** The ward store's starting list (stock is counted on the first day; every change after is a movement). */
const STORE_CATALOGUE: SupplyItem[] = [
  { code: 'CON-GLOVE', name: 'Surgical gloves (100 pcs)', category: 'Consumables', unit: 'box', minLevel: 10, stock: 24 },
  { code: 'CON-MASK', name: 'Face mask (50 pcs)', category: 'Consumables', unit: 'box', minLevel: 8, stock: 16 },
  { code: 'CON-SYR5', name: 'Syringe 5 ml', category: 'Consumables', unit: 'pcs', minLevel: 50, stock: 200 },
  { code: 'CON-SYR10', name: 'Syringe 10 ml', category: 'Consumables', unit: 'pcs', minLevel: 40, stock: 35 },
  { code: 'CON-CANN20', name: 'IV cannula 20G', category: 'Consumables', unit: 'pcs', minLevel: 30, stock: 60 },
  { code: 'CON-IVSET', name: 'IV infusion set', category: 'Consumables', unit: 'pcs', minLevel: 30, stock: 48 },
  { code: 'CON-URBAG', name: 'Urine bag 2 L', category: 'Consumables', unit: 'pcs', minLevel: 20, stock: 26 },
  { code: 'IVF-NS500', name: 'Normal saline 500 ml', category: 'IV Fluids', unit: 'bottle', minLevel: 30, stock: 25 },
  { code: 'IVF-RL500', name: 'Ringer lactate 500 ml', category: 'IV Fluids', unit: 'bottle', minLevel: 24, stock: 40 },
  { code: 'IVF-DNS500', name: 'Dextrose normal saline 500 ml', category: 'IV Fluids', unit: 'bottle', minLevel: 20, stock: 30 },
  { code: 'MED-PCM500', name: 'Paracetamol 500 mg', category: 'Medicines', unit: 'tablet', minLevel: 20, stock: 15 },
  { code: 'MED-PANT40', name: 'Pantoprazole 40 mg inj', category: 'Medicines', unit: 'vial', minLevel: 10, stock: 22 },
  { code: 'MED-ONDAN', name: 'Ondansetron 4 mg inj', category: 'Medicines', unit: 'ampoule', minLevel: 10, stock: 18 },
  { code: 'MED-BETAD', name: 'Povidone-iodine (Betadine) solution', category: 'Medicines', unit: 'bottle', minLevel: 6, stock: 12 },
  { code: 'DRS-GAUZE', name: 'Sterile gauze pads', category: 'Dressings', unit: 'pack', minLevel: 20, stock: 45 },
  { code: 'DRS-CREPE', name: 'Crepe bandage 10 cm', category: 'Dressings', unit: 'roll', minLevel: 10, stock: 14 },
  { code: 'DRS-TAPE', name: 'Micropore tape', category: 'Dressings', unit: 'roll', minLevel: 10, stock: 8 },
  { code: 'LIN-SHEET', name: 'Bed sheet', category: 'Linen', unit: 'pcs', minLevel: 30, stock: 52 },
  { code: 'LIN-GOWN', name: 'Patient gown', category: 'Linen', unit: 'pcs', minLevel: 25, stock: 34 },
];

const EQUIPMENT_CATALOGUE: { code: string; name: string; type: string; location: string; status: string; serviceInDays: number }[] = [
  { code: 'ER-001', name: 'Ventilator', type: 'Ventilator', location: 'ER', status: 'available', serviceInDays: 0 },
  { code: 'ICU-01', name: 'Infusion pump', type: 'Infusion pump', location: 'ICU', status: 'maintenance', serviceInDays: -1 },
  { code: 'ICU-02', name: 'Infusion pump', type: 'Infusion pump', location: 'ICU', status: 'available', serviceInDays: 60 },
  { code: 'WD-12', name: 'BP monitor', type: 'BP monitor', location: 'Ward B', status: 'available', serviceInDays: 45 },
  { code: 'WD-13', name: 'BP monitor', type: 'BP monitor', location: 'Ward A', status: 'available', serviceInDays: 80 },
  { code: 'CV-03', name: 'ECG machine', type: 'ECG machine', location: 'Ward B', status: 'available', serviceInDays: 30 },
  { code: 'PM-21', name: 'Patient monitor', type: 'Patient monitor', location: 'HDU', status: 'available', serviceInDays: 25 },
  { code: 'PM-22', name: 'Patient monitor', type: 'Patient monitor', location: 'HDU', status: 'out-of-service', serviceInDays: 10 },
  { code: 'SP-07', name: 'Syringe pump', type: 'Syringe pump', location: 'Ward A', status: 'available', serviceInDays: 70 },
  { code: 'OX-04', name: 'Pulse oximeter', type: 'Pulse oximeter', location: 'Ward B', status: 'available', serviceInDays: 120 },
  { code: 'NB-02', name: 'Nebulizer', type: 'Nebulizer', location: 'Ward A', status: 'available', serviceInDays: 90 },
  { code: 'SU-05', name: 'Suction machine', type: 'Suction machine', location: 'Ward B', status: 'available', serviceInDays: 5 },
  { code: 'GL-09', name: 'Glucometer', type: 'Glucometer', location: 'Ward B', status: 'available', serviceInDays: 150 },
  { code: 'WC-03', name: 'Wheelchair', type: 'Wheelchair', location: 'Ward A', status: 'available', serviceInDays: 200 },
];

@Injectable()
export class NursingSuppliesService implements OnModuleInit {
  private readonly logger = new Logger('NursingSupplies');

  constructor(
    private readonly ctx: NursingContextService,
    @InjectModel(SupplyItem.name) private readonly items: Model<SupplyItemDocument>,
    @InjectModel(SupplyMovement.name) private readonly moves: Model<SupplyMovementDocument>,
    @InjectModel(SupplyRequest.name) private readonly reqs: Model<SupplyRequestDocument>,
    @InjectModel(Equipment.name) private readonly equipment: Model<EquipmentDocument>,
  ) {}

  /** The first start fills the ward store and the equipment list; after that they are only changed from the screens. */
  async onModuleInit() {
    try {
      if ((await this.items.estimatedDocumentCount()) === 0) {
        const now = new Date();
        const docs = await this.items.insertMany(STORE_CATALOGUE.map((i) => ({ ...i })));
        await this.moves.insertMany(
          docs.map((d) => ({ item: d._id, kind: 'count', change: d.stock, balance: d.stock, note: 'Opening count', by: { id: 'system', name: 'Ward store' }, at: now })),
        );
        this.logger.log(`Ward store set up with ${docs.length} items`);
      }
      if ((await this.equipment.estimatedDocumentCount()) === 0) {
        const now = Date.now();
        await this.equipment.insertMany(
          EQUIPMENT_CATALOGUE.map((e) => ({
            code: e.code,
            name: e.name,
            type: e.type,
            location: e.location,
            status: e.status,
            issue: e.status === 'out-of-service' ? 'Display not powering on' : e.status === 'maintenance' ? 'Occlusion alarm fault' : '',
            lastServiceAt: new Date(now - (180 - e.serviceInDays) * DAY),
            nextServiceAt: new Date(now + e.serviceInDays * DAY),
            statusSince: new Date(now),
            statusBy: 'Biomedical',
          })),
        );
        this.logger.log(`Equipment list set up with ${EQUIPMENT_CATALOGUE.length} items`);
      }
    } catch (e: any) {
      this.logger.error(`Could not set up the ward store: ${e?.message}`);
    }
  }

  private stockStatus(stock: number, min: number) {
    if (stock === 0 || stock < min * 0.5) return 'critical';
    if (stock < min) return 'low';
    return 'in-stock';
  }

  async inventory() {
    const items = await this.items.find({}).sort({ category: 1, name: 1 }).lean();
    const rows = items.map((i) => ({
      id: String(i._id),
      code: i.code,
      name: i.name,
      category: i.category,
      unit: i.unit,
      stock: i.stock,
      minLevel: i.minLevel,
      status: this.stockStatus(i.stock, i.minLevel),
      updatedAt: (i as any).updatedAt ? new Date((i as any).updatedAt).toISOString() : null,
    }));
    return rows;
  }

  async itemHistory(id: string) {
    const item = await this.items.findById(id).lean();
    if (!item) throw new NotFoundException('That item is not in the ward store.');
    const moves = await this.moves.find({ item: item._id }).sort({ at: -1 }).limit(30).lean();
    return {
      item: { id: String(item._id), name: item.name, unit: item.unit, stock: item.stock, minLevel: item.minLevel, category: item.category, code: item.code },
      moves: moves.map((m) => ({ kind: m.kind, change: m.change, balance: m.balance, note: m.note, by: m.by.name, at: new Date(m.at).toISOString() })),
    };
  }

  async move(user: any, id: string, dto: SupplyMoveDto, now = new Date()) {
    const item = await this.items.findById(id);
    if (!item) throw new NotFoundException('That item is not in the ward store.');
    let change: number;
    if (dto.kind === 'use') {
      if (dto.qty < 1) throw new BadRequestException('Use at least 1.');
      if (dto.qty > item.stock) throw new ConflictException(`Only ${item.stock} ${item.unit} of ${item.name} on the shelf.`);
      change = -dto.qty;
    } else if (dto.kind === 'restock') {
      if (dto.qty < 1) throw new BadRequestException('Restock at least 1.');
      change = dto.qty;
    } else {
      change = dto.qty - item.stock;
      if (change === 0) throw new ConflictException('The count matches the stock; nothing to change.');
    }
    // A guarded update: two nurses using the last box at once cannot take the stock below zero.
    const updated = await this.items.findOneAndUpdate(
      { _id: item._id, stock: { $gte: change < 0 ? -change : 0 } },
      { $inc: { stock: change } },
      { new: true },
    );
    if (!updated) throw new ConflictException('The stock changed meanwhile; refresh and try again.');
    await this.moves.create({ item: item._id, kind: dto.kind, change, balance: updated.stock, note: dto.note ?? '', by: actorOf(user), at: now });
    return { stock: updated.stock, status: this.stockStatus(updated.stock, updated.minLevel) };
  }

  /** The ward's total units on the shelves at the end of each of the last 7 days, from the movements. */
  async trend(now = new Date()) {
    const items = await this.items.find({}).lean();
    const total = items.reduce((n, i) => n + i.stock, 0);
    const totalMin = items.reduce((n, i) => n + i.minLevel, 0);
    const since = new Date(now.getTime() - 7 * DAY);
    const moves = await this.moves.find({ at: { $gte: since } }).lean();
    const days: { day: string; stock: number; minLevel: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      end.setTime(end.getTime() - i * DAY);
      const after = moves.filter((m) => new Date(m.at) > end).reduce((n, m) => n + m.change, 0);
      days.push({ day: isoDate(end), stock: total - after, minLevel: totalMin });
    }
    return days;
  }

  async requestSupplies(user: any, dto: SupplyRequestDto, now = new Date()) {
    const ids = dto.lines.map((l) => new Types.ObjectId(l.item));
    const items = await this.items.find({ _id: { $in: ids } }).lean();
    if (items.length !== new Set(dto.lines.map((l) => l.item)).size) throw new BadRequestException('One of the items is not in the ward store.');
    const byId = new Map(items.map((i) => [String(i._id), i]));
    const count = await this.reqs.countDocuments({ at: { $gte: new Date(now.getFullYear(), now.getMonth(), now.getDate()) } });
    const number = `SR-${isoDate(now).replace(/-/g, '').slice(2)}-${String(count + 1).padStart(3, '0')}`;
    const doc = await this.reqs.create({
      number,
      lines: dto.lines.map((l) => ({ item: new Types.ObjectId(l.item), name: byId.get(l.item)!.name, qty: l.qty })),
      note: dto.note ?? '',
      by: actorOf(user),
      at: now,
    });
    return { id: String(doc._id), number };
  }

  /** Receiving a request puts its quantities on the shelf, one movement per line. */
  async requestAction(user: any, id: string, action: 'receive' | 'cancel', now = new Date()) {
    const req = await this.reqs.findById(id);
    if (!req) throw new NotFoundException('That request no longer exists.');
    if (req.status !== 'requested') throw new ConflictException(`This request is already ${req.status}.`);
    const claimed = await this.reqs.findOneAndUpdate({ _id: req._id, status: 'requested' }, { $set: { status: action === 'receive' ? 'received' : 'cancelled', closedBy: actorOf(user), closedAt: now } }, { new: true });
    if (!claimed) throw new ConflictException('Someone else closed this request just now.');
    if (action === 'receive') {
      for (const line of req.lines) {
        const updated = await this.items.findByIdAndUpdate(line.item, { $inc: { stock: line.qty } }, { new: true });
        if (updated) await this.moves.create({ item: line.item, kind: 'restock', change: line.qty, balance: updated.stock, note: `Received ${req.number}`, by: actorOf(user), at: now });
      }
    }
    return { ok: true };
  }

  async requestList() {
    const rows = await this.reqs.find({}).sort({ at: -1 }).limit(30).lean();
    return rows.map((r) => ({
      id: String(r._id),
      number: r.number,
      status: r.status,
      lines: r.lines.map((l) => ({ item: String(l.item), name: l.name, qty: l.qty })),
      note: r.note,
      by: r.by.name,
      at: new Date(r.at).toISOString(),
      closedBy: r.closedBy?.name ?? null,
      closedAt: r.closedAt ? new Date(r.closedAt).toISOString() : null,
    }));
  }

  // ---------- equipment ----------

  async equipmentList(now = new Date()) {
    const rows = await this.equipment.find({}).sort({ location: 1, name: 1, code: 1 }).lean();
    return rows.map((e) => ({
      id: String(e._id),
      code: e.code,
      name: e.name,
      type: e.type,
      location: e.location,
      status: e.status,
      assignedUhid: e.assignedUhid,
      assignedName: e.assignedName,
      issue: e.issue,
      lastServiceAt: e.lastServiceAt ? new Date(e.lastServiceAt).toISOString() : null,
      nextServiceAt: e.nextServiceAt ? new Date(e.nextServiceAt).toISOString() : null,
      serviceDue: !!e.nextServiceAt && new Date(e.nextServiceAt).getTime() < now.getTime() + DAY,
      statusSince: e.statusSince ? new Date(e.statusSince).toISOString() : null,
      statusBy: e.statusBy,
    }));
  }

  async setEquipmentStatus(user: any, id: string, dto: EquipmentStatusDto, now = new Date()) {
    const e = await this.equipment.findById(id);
    if (!e) throw new NotFoundException('That equipment is not on the list.');
    if (dto.status === 'in-use') {
      if (!dto.uhid) throw new BadRequestException('Choose the patient it is used on.');
      if (e.status === 'maintenance' || e.status === 'out-of-service') throw new ConflictException(`${e.name} ${e.code} is ${e.status.replace(/-/g, ' ')}; it cannot be put in use.`);
      const p = await this.ctx.wardPatient(dto.uhid);
      if (!p) throw new NotFoundException('That patient is not in a ward bed now.');
      e.assignedUhid = p.uhid;
      e.assignedName = `${p.name} (${p.bedShort})`;
    } else {
      e.assignedUhid = '';
      e.assignedName = '';
    }
    if (dto.status === 'maintenance' || dto.status === 'out-of-service') {
      if (!dto.issue) throw new BadRequestException('Describe the problem.');
      e.issue = dto.issue;
    } else if (dto.status === 'available') {
      e.issue = '';
    }
    e.status = dto.status;
    e.statusSince = now;
    e.statusBy = user?.name ?? '';
    await e.save();
    return { ok: true };
  }

  async serviced(user: any, id: string, dto: EquipmentServicedDto, now = new Date()) {
    const e = await this.equipment.findById(id);
    if (!e) throw new NotFoundException('That equipment is not on the list.');
    e.lastServiceAt = now;
    e.nextServiceAt = new Date(now.getTime() + (dto.nextInDays ?? 90) * DAY);
    if (e.status === 'maintenance') {
      e.status = 'available';
      e.issue = '';
      e.statusSince = now;
      e.statusBy = user?.name ?? '';
    }
    await e.save();
    return { ok: true };
  }

  // ---------- the page ----------

  async alerts(now = new Date()) {
    const [inv, eq] = await Promise.all([this.inventory(), this.equipmentList(now)]);
    const out: { kind: string; severity: 'critical' | 'warning' | 'info'; text: string; at: string }[] = [];
    for (const i of inv) {
      if (i.status === 'critical') out.push({ kind: 'stock', severity: 'critical', text: `${i.name} below minimum level (${i.stock} left, min ${i.minLevel})`, at: i.updatedAt ?? now.toISOString() });
      else if (i.status === 'low') out.push({ kind: 'stock', severity: 'warning', text: `${i.name} – low stock (${i.stock} left)`, at: i.updatedAt ?? now.toISOString() });
    }
    for (const e of eq) {
      if (e.status === 'out-of-service') out.push({ kind: 'equipment', severity: 'critical', text: `${e.name} ${e.code} – out of service${e.issue ? `: ${e.issue}` : ''}`, at: e.statusSince ?? now.toISOString() });
      if (e.serviceDue && e.status !== 'out-of-service') out.push({ kind: 'equipment', severity: 'warning', text: `${e.name} ${e.code} – maintenance ${new Date(e.nextServiceAt!).getTime() < now.getTime() ? 'overdue' : 'due today'}`, at: e.nextServiceAt! });
    }
    const rank = { critical: 0, warning: 1, info: 2 };
    return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.at.localeCompare(a.at));
  }

  /**
   * Reorder suggestions by rule: each item under its minimum is brought up to twice the minimum, and an item used faster
   * than usual this week is flagged. No AI: the numbers come from the store's own movements.
   */
  async suggestions(now = new Date()) {
    const items = await this.items.find({}).lean();
    const since = new Date(now.getTime() - 7 * DAY);
    const used = await this.moves.aggregate<{ _id: Types.ObjectId; used: number }>([
      { $match: { at: { $gte: since }, kind: 'use' } },
      { $group: { _id: '$item', used: { $sum: { $abs: '$change' } } } },
    ]);
    const usedById = new Map(used.map((u) => [String(u._id), u.used]));
    return items
      .map((i) => {
        const week = usedById.get(String(i._id)) ?? 0;
        const perDay = week / 7;
        const daysLeft = perDay > 0 ? Math.floor(i.stock / perDay) : null;
        const reorder = i.stock < i.minLevel || (daysLeft !== null && daysLeft < 3) ? Math.max(i.minLevel * 2 - i.stock, Math.ceil(perDay * 7)) : 0;
        return {
          id: String(i._id),
          name: i.name,
          unit: i.unit,
          stock: i.stock,
          minLevel: i.minLevel,
          usedThisWeek: week,
          daysLeft,
          reorder,
          reason:
            i.stock < i.minLevel
              ? `Below minimum (${i.stock}/${i.minLevel})`
              : daysLeft !== null && daysLeft < 3
                ? `About ${daysLeft} day${daysLeft === 1 ? '' : 's'} left at this week’s use`
                : '',
        };
      })
      .filter((s) => s.reorder > 0)
      .sort((a, b) => (a.daysLeft ?? 99) - (b.daysLeft ?? 99) || a.stock / a.minLevel - b.stock / b.minLevel);
  }

  async page(now = new Date()) {
    const [inventory, equipment, alerts, trend, requests, suggestions] = await Promise.all([
      this.inventory(),
      this.equipmentList(now),
      this.alerts(now),
      this.trend(now),
      this.requestList(),
      this.suggestions(now),
    ]);
    return {
      inventory,
      equipment,
      alerts,
      trend,
      requests,
      suggestions,
      counts: {
        totalItems: inventory.length,
        inStock: inventory.filter((i) => i.status === 'in-stock').length,
        lowStock: inventory.filter((i) => i.status !== 'in-stock').length,
        outOfService: equipment.filter((e) => e.status === 'out-of-service').length,
        equipment: {
          total: equipment.length,
          available: equipment.filter((e) => e.status === 'available').length,
          inUse: equipment.filter((e) => e.status === 'in-use').length,
          maintenance: equipment.filter((e) => e.status === 'maintenance').length,
          outOfService: equipment.filter((e) => e.status === 'out-of-service').length,
        },
      },
    };
  }

  /** For the dashboard. */
  async summary(now = new Date()) {
    const [inv, eq, alerts] = await Promise.all([this.inventory(), this.equipmentList(now), this.alerts(now)]);
    return {
      lowStock: inv.filter((i) => i.status !== 'in-stock').length,
      equipmentDown: eq.filter((e) => e.status === 'out-of-service' || e.status === 'maintenance').length,
      alerts,
    };
  }
}
