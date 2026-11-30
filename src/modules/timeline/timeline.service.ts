import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TimelineEvent, TimelineEventDocument } from './schemas/timeline.schema';
import { timelineSortKey } from './timeline-record';

@Injectable()
export class TimelineService {
  constructor(
    @InjectModel(TimelineEvent.name)
    private timelineModel: Model<TimelineEventDocument>,
  ) {}

  async findByPatient(uhid: string, category?: string): Promise<TimelineEvent[]> {
    const filter: any = { uhid };
    if (category && category !== 'All') {
      filter.category = category;
    }
    // Newest first by the event's own date and time (records are often entered after the fact), then by entry order.
    const events = await this.timelineModel.find(filter).sort({ createdAt: -1 }).exec();
    return events
      .map((e, i) => ({ e, key: timelineSortKey(e.date, e.time), i }))
      .sort((a, b) => b.key - a.key || a.i - b.i)
      .map((x) => x.e);
  }

  async create(data: Partial<TimelineEvent>): Promise<TimelineEventDocument> {
    const created = new this.timelineModel(data);
    return created.save();
  }
}
