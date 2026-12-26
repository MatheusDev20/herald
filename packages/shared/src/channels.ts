/** The API accepts these, and a worker sends the ones it has an adapter for. */
export const CHANNELS = ['fake', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];
