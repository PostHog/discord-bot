import { randomUUID } from "node:crypto";

import {
  type Client,
  Events,
  type Guild,
  type GuildScheduledEvent,
  GuildScheduledEventEntityType,
  GuildScheduledEventStatus,
  type PartialGuildScheduledEvent,
} from "discord.js";

import { captureForGuild } from "@/capture.js";
import { getGuildConfig } from "@/configCache.js";

type AnyScheduledEvent = GuildScheduledEvent | PartialGuildScheduledEvent;

const STATUS_LABELS: Record<number, string> = {
  [GuildScheduledEventStatus.Scheduled]: "scheduled",
  [GuildScheduledEventStatus.Active]: "active",
  [GuildScheduledEventStatus.Completed]: "completed",
  [GuildScheduledEventStatus.Canceled]: "canceled",
};

const ENTITY_TYPE_LABELS: Record<number, string> = {
  [GuildScheduledEventEntityType.StageInstance]: "stage_instance",
  [GuildScheduledEventEntityType.Voice]: "voice",
  [GuildScheduledEventEntityType.External]: "external",
};

function labelOrNull(
  labels: Record<number, string>,
  value: number | null
): string | null {
  if (value === null) return null;
  return labels[value] ?? `unknown_${value}`;
}

const SYNCED_EVENT = "scheduled_event_synced";
const SYNC_INTERVAL_MS = 60 * 60 * 1000;

function toIsoOrNull(timestampMs: number | null): string | null {
  if (timestampMs === null) return null;
  return new Date(timestampMs).toISOString();
}

function locationProperties(event: AnyScheduledEvent): Record<string, unknown> {
  if (event.entityType === GuildScheduledEventEntityType.External) {
    return { location: event.entityMetadata?.location ?? null };
  }
  return {
    channel_id: event.channelId,
    channel_name: event.channel?.name ?? null,
  };
}

function scheduledEventProperties(
  event: AnyScheduledEvent
): Record<string, unknown> {
  return {
    guild_id: event.guildId,
    guild_name: event.guild?.name ?? null,
    scheduled_event_id: event.id,
    scheduled_event_name: event.name,
    scheduled_event_description: event.description,
    scheduled_start: toIsoOrNull(event.scheduledStartTimestamp),
    scheduled_end: toIsoOrNull(event.scheduledEndTimestamp),
    status: labelOrNull(STATUS_LABELS, event.status),
    entity_type: labelOrNull(ENTITY_TYPE_LABELS, event.entityType),
    ...locationProperties(event),
    recurrence_rule: event.recurrenceRule,
    user_count: event.userCount,
    url: event.url,
  };
}

function captureScheduledEvent(
  eventKey: string,
  event: AnyScheduledEvent,
  extraProperties: Record<string, unknown> = {}
): void {
  captureForGuild({
    guildId: event.guildId,
    event: eventKey,
    distinctId: `server-${event.guildId}`,
    properties: { ...scheduledEventProperties(event), ...extraProperties },
  });
}

export async function syncGuildScheduledEvents(
  guild: Guild,
  syncId: string
): Promise<void> {
  const guildConfig = getGuildConfig(guild.id);
  if (!guildConfig?.posthogApiKey) return;
  if (!guildConfig.enabledEvents.includes(SYNCED_EVENT)) return;

  try {
    const scheduledEvents = await guild.scheduledEvents.fetch({
      withUserCount: true,
    });
    for (const scheduledEvent of scheduledEvents.values()) {
      captureScheduledEvent(SYNCED_EVENT, scheduledEvent, { sync_id: syncId });
    }
  } catch (error) {
    console.error(`[scheduledEvents] sync failed for ${guild.id}:`, error);
  }
}

async function syncAllGuilds(client: Client): Promise<void> {
  const syncId = randomUUID();
  for (const guild of client.guilds.cache.values()) {
    await syncGuildScheduledEvents(guild, syncId);
  }
}

let syncTimer: ReturnType<typeof setInterval> | undefined;

export function register(client: Client): void {
  client.once(Events.ClientReady, () => {
    void syncAllGuilds(client);
    syncTimer = setInterval(() => void syncAllGuilds(client), SYNC_INTERVAL_MS);
    syncTimer.unref();
  });
  client.on(Events.GuildScheduledEventCreate, (event) => {
    captureScheduledEvent("scheduled_event_created", event);
  });
  client.on(Events.GuildScheduledEventUpdate, (_previousEvent, event) => {
    captureScheduledEvent("scheduled_event_updated", event);
  });
  client.on(Events.GuildScheduledEventDelete, (event) => {
    captureScheduledEvent("scheduled_event_deleted", event);
  });
}

export function stopScheduledEventSync(): void {
  clearInterval(syncTimer);
  syncTimer = undefined;
}
