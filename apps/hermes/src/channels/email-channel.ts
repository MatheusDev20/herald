import { createTransport, type Transporter } from 'nodemailer';
import { z } from 'zod';
import type { ChannelAdapter, OutgoingMessage, SendResult } from './channel.js';

const recipientSchema = z.email('recipient must be an email address');
const payloadSchema = z
  .strictObject({
    subject: z.string().min(1).max(998),
    text: z.string().min(1).optional(),
    html: z.string().min(1).optional(),
  })
  .refine((p) => p.text !== undefined || p.html !== undefined, 'text or html is required');

/** Sends email over SMTP. Locally the server is Mailpit, which catches everything. */
export class EmailChannel implements ChannelAdapter {
  private readonly transport: Transporter;

  constructor(
    smtpUrl: string,
    private readonly from: string,
    timeoutMs: number,
  ) {
    // The worker stops waiting after timeoutMs but can't cancel a send, so a silent server's
    // socket has to be closed here.
    this.transport = createTransport({
      url: smtpUrl,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
  }

  validate(message: OutgoingMessage) {
    for (const result of [
      recipientSchema.safeParse(message.recipient),
      payloadSchema.safeParse(message.payload),
    ]) {
      if (!result.success) return z.prettifyError(result.error);
    }
    return undefined;
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    const { subject, text, html } = payloadSchema.parse(message.payload);
    try {
      await this.transport.sendMail({
        from: this.from,
        to: message.recipient,
        subject,
        text,
        html,
        // The same on every attempt, so a repeat can be recognised.
        messageId: `<${message.id}@${this.from.split('@')[1]}>`,
      });
      return { outcome: 'delivered' };
    } catch (error) {
      if (isRejected(error)) return { outcome: 'permanent_failure', reason: error.message };
      throw error;
    }
  }
}

/**
 * The server refused this recipient or this content for good (SMTP 5xx). Other 5xx replies, like
 * a failed login or a refused sender, are our setup's fault, so they're retried.
 */
function isRejected(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  const { responseCode = 0, command = '' } = error as { responseCode?: number; command?: string };
  return responseCode >= 500 && ['RCPT TO', 'DATA'].includes(command);
}
