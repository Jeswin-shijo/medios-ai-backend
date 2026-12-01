import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface WhatsappResult {
  to: string;
  status: 'sent' | 'simulated' | 'failed' | 'off';
  error?: string;
  messageId?: string;
}

/** Indian 10-digit mobiles get the 91 country code; anything else is sent as typed (digits only). */
export const toWhatsappNumber = (raw: string) => {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return d;
};

/**
 * Sends WhatsApp messages through the WhatsApp Cloud API (Meta). With an approved template the alert's lines go in
 * as the template's body parameters ({{1}}…{{n}}); without one it is sent as plain text. In development the
 * provider is "simulated": nothing leaves the server, the message is logged.
 */
@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  constructor(private readonly config: ConfigService) {}

  get provider(): string {
    return this.config.get<string>('whatsapp.provider') ?? 'none';
  }

  async send(to: string, text: string, templateParams: string[]): Promise<WhatsappResult> {
    const number = toWhatsappNumber(to);
    if (number.length < 11 || number.length > 15) return { to: number, status: 'failed', error: 'Not a valid mobile number' };
    if (this.provider === 'none') return { to: number, status: 'off' };
    if (this.provider !== 'meta') {
      this.logger.log(`[simulated WhatsApp to ${number}] ${text.replace(/\n/g, ' | ')}`);
      return { to: number, status: 'simulated' };
    }
    const token = this.config.get<string>('whatsapp.token');
    const phoneId = this.config.get<string>('whatsapp.phoneNumberId');
    if (!token || !phoneId) return { to: number, status: 'failed', error: 'WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID are not set' };
    const version = this.config.get<string>('whatsapp.apiVersion') ?? 'v21.0';
    const template = this.config.get<string>('whatsapp.template');
    const body = template
      ? {
          messaging_product: 'whatsapp',
          to: number,
          type: 'template',
          template: {
            name: template,
            language: { code: this.config.get<string>('whatsapp.templateLang') ?? 'en' },
            components: [{ type: 'body', parameters: templateParams.map((p) => ({ type: 'text', text: p.slice(0, 1000) || '-' })) }],
          },
        }
      : { messaging_product: 'whatsapp', to: number, type: 'text', text: { body: text.slice(0, 4000), preview_url: true } };
    try {
      const res = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
      if (!res.ok) return { to: number, status: 'failed', error: json.error?.message ?? `WhatsApp API ${res.status}` };
      return { to: number, status: 'sent', messageId: json.messages?.[0]?.id };
    } catch (err) {
      return { to: number, status: 'failed', error: (err as Error).message };
    }
  }
}
