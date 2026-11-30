import { recordOnTimeline } from '../timeline/timeline-record';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ImagingStudy, ImagingStudyDocument } from './schemas/imaging.schema';
import { displayDateTime } from '../../common/utils/clinic-time';
import { AiService } from '../ai/ai.service';
import { providerErrorReason } from '../ai/ai-failure';
import { imagingReadTask } from './imaging-ai';
import { imageSources, loadImage } from './imaging-images';

const READ_FAILED: Record<string, string> = {
  off: 'AI image reading is switched off in Settings.',
  timeout: 'The AI took too long to read the images. Try again.',
  invalid: 'The AI could not give a usable read of these images.',
  provider_error: 'The AI service is not available right now.',
};

@Injectable()
export class ImagingService {
  private readonly log = new Logger(ImagingService.name);
  /** Studies being read now, so a second click does not start a second read. */
  private readonly reading = new Map<string, Promise<ImagingStudyDocument>>();

  constructor(
    @InjectModel(ImagingStudy.name)
    private imagingModel: Model<ImagingStudyDocument>,
    private readonly ai: AiService,
    private readonly config: ConfigService,
  ) {}

  async findAll(query: { uhid?: string; modality?: string }): Promise<ImagingStudy[]> {
    const filter: any = {};
    if (query.uhid) filter.uhid = query.uhid;
    if (query.modality && query.modality !== 'all' && query.modality !== 'All Images') {
      filter.modality = query.modality;
    }

    return this.imagingModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  async findOne(id: string): Promise<ImagingStudyDocument> {
    const study = await this.imagingModel.findById(id).exec();
    if (!study) throw new NotFoundException(`Imaging study ${id} not found`);
    return study;
  }

  async create(data: Partial<ImagingStudy>): Promise<ImagingStudyDocument> {
    const saved = await new this.imagingModel(data).save();
    await this.toTimeline(saved);
    // The AI reads the images as soon as they arrive; the screen shows the read when it is done.
    if (imageSources(saved).length) {
      void this.readImages(String(saved._id)).catch((err) => this.log.warn(`AI read of study ${saved._id} failed: ${err instanceof Error ? err.message : err}`));
    }
    return saved;
  }

  /** Has the AI look at the study's images and stores its preliminary read on the study. */
  readImages(id: string): Promise<ImagingStudyDocument> {
    const running = this.reading.get(id);
    if (running) return running;
    const job = this.runRead(id).finally(() => this.reading.delete(id));
    this.reading.set(id, job);
    return job;
  }

  private async runRead(id: string): Promise<ImagingStudyDocument> {
    const study = await this.findOne(id);
    const origins = this.config.get<string[]>('cors.origins') ?? [];
    const loaded = await Promise.allSettled(imageSources(study).map((src) => loadImage(src, origins)));
    const images = loaded.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const failed = (reason: string) => ({ status: 'failed' as const, findings: [], impression: '', confidence: 0, limitations: [], imageQuality: '', sample: false, model: '', readAt: displayDateTime(), imagesRead: images.length, reason });
    if (!images.length) {
      study.aiRead = failed('The images could not be opened, so the AI has nothing to read.');
      return study.save();
    }
    const patient: any = await this.imagingModel.db.models.Patient?.findOne({ uhid: study.uhid }).lean().exec();
    const res = await this.ai.runStructured(
      imagingReadTask(
        {
          title: study.title,
          modality: study.modality,
          bodyPart: study.bodyPart,
          age: typeof patient?.age === 'number' ? patient.age : undefined,
          sex: patient?.gender || undefined,
          conditions: (patient?.conditions ?? []).slice(0, 8),
          imageCount: images.length,
        },
        images,
      ),
    );
    if (res.ok === true) {
      study.aiRead = { status: 'done', ...res.value, sample: res.sample, model: res.model, readAt: displayDateTime(), imagesRead: images.length };
    } else {
      const f = res as Extract<typeof res, { ok: false }>;
      study.aiRead = failed(f.failure === 'provider_error' ? providerErrorReason(f.detail, READ_FAILED.provider_error) : READ_FAILED[f.failure]);
    }
    study.markModified('aiRead');
    return study.save();
  }

  /** The study on the patient's timeline; its report updates the same event. */
  private toTimeline(s: ImagingStudyDocument): Promise<void> {
    return recordOnTimeline(this.imagingModel.db, {
      uhid: s.uhid,
      date: s.date,
      time: s.time,
      category: 'Imaging',
      title: s.title,
      subtitle: (s.impression || (s.status === 'Pending' ? 'Report pending' : s.status) || '').slice(0, 200),
      doctor: s.radiologist,
      status: s.status === 'Pending' ? 'In Progress' : 'Completed',
      source: 'imaging',
      sourceId: String(s._id),
    });
  }

  async updateReport(id: string, reportData: any): Promise<ImagingStudyDocument> {
    const study = await this.findOne(id);
    study.radiologistReport = {
      ...(study.toObject().radiologistReport ?? {}),
      ...reportData,
      reportedOn: displayDateTime(),
      status: 'Final Report',
    };
    study.status = 'Reported';
    const saved = await study.save();
    await this.toTimeline(saved);
    return saved;
  }
}
