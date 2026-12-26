export const CHANNELS = ['fake', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface OutgoingMessage {
  /** Passed to the provider on every attempt, so it can drop repeats. */
  id: string;
  recipient: string;
  payload: unknown;
  /** 1 for the first attempt. */
  attempt: number;
}

export type SendResult =
  | { outcome: 'delivered' }
  | { outcome: 'transient_failure'; reason: string }
  | { outcome: 'permanent_failure'; reason: string };

/** The port between Herald's core and a provider. Only adapters understand recipient and payload. */
export interface ChannelAdapter {
  /** Returns why the message breaks the channel's rules, or undefined if it's fine. */
  validate(message: OutgoingMessage): string | undefined;
  /** Throwing counts as a transient failure: we can't tell whether it was sent. */
  send(message: OutgoingMessage): Promise<SendResult>;
}
