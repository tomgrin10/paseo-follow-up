/**
 * The channels Follow-up knows and their names (docs/channels.md), apart from shared/channel.ts so a schema the app
 * also loads (a question's origin, shared/catch-up.ts) carries no channel code. One entry per transport.
 */
export const CHANNELS = ["telegram"] as const;
export type ChannelId = (typeof CHANNELS)[number];
export const CHANNEL_NAMES: Record<ChannelId, string> = { telegram: "Telegram" };
