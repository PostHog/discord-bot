import { Events } from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { captureForGuild, getGuildConfig } = vi.hoisted(() => ({
  captureForGuild: vi.fn(),
  getGuildConfig: vi.fn(),
}));
vi.mock("@/capture.js", () => ({ captureForGuild }));
vi.mock("@/configCache.js", () => ({ getGuildConfig }));

const { register, syncGuildScheduledEvents } = await import(
  "@/events/scheduledEvents.js"
);

function client() {
  const handlers = new Map<string, (...a: unknown[]) => void>();
  const addHandler = (e: string, cb: never) => handlers.set(e, cb);
  register({ on: addHandler, once: addHandler } as never);
  return { fire: (e: string, ...a: unknown[]) => handlers.get(e)?.(...a) };
}

function scheduledEvent(over: Record<string, unknown> = {}) {
  return {
    id: "se1",
    guildId: "g1",
    guild: { name: "G" },
    name: "Live session",
    description: "Ask us anything",
    scheduledStartTimestamp: Date.UTC(2026, 11, 10, 17),
    scheduledEndTimestamp: Date.UTC(2026, 11, 10, 18),
    status: 1,
    entityType: 3,
    entityMetadata: { location: "https://posthog.com/live" },
    channelId: null,
    channel: null,
    recurrenceRule: null,
    userCount: 12,
    url: "https://discord.com/events/g1/se1",
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("scheduled events", () => {
  it("captures scheduled_event_created as a server event with the external location", () => {
    client().fire(Events.GuildScheduledEventCreate, scheduledEvent());
    expect(captureForGuild.mock.calls[0][0]).toEqual({
      guildId: "g1",
      event: "scheduled_event_created",
      distinctId: "server-g1",
      properties: {
        guild_id: "g1",
        guild_name: "G",
        scheduled_event_id: "se1",
        scheduled_event_name: "Live session",
        scheduled_event_description: "Ask us anything",
        scheduled_start: "2026-12-10T17:00:00.000Z",
        scheduled_end: "2026-12-10T18:00:00.000Z",
        status: "scheduled",
        entity_type: "external",
        location: "https://posthog.com/live",
        recurrence_rule: null,
        user_count: 12,
        url: "https://discord.com/events/g1/se1",
      },
    });
  });

  it("captures scheduled_event_updated from the new state of the event", () => {
    client().fire(
      Events.GuildScheduledEventUpdate,
      scheduledEvent(),
      scheduledEvent({ status: 2 })
    );
    expect(captureForGuild.mock.calls[0][0]).toMatchObject({
      event: "scheduled_event_updated",
      properties: { status: "active" },
    });
  });

  it("labels a status Discord adds later instead of throwing", () => {
    client().fire(Events.GuildScheduledEventCreate, scheduledEvent({ status: 9 }));
    expect(captureForGuild.mock.calls[0][0].properties.status).toBe("unknown_9");
  });

  it("captures scheduled_event_deleted with the channel for a voice event", () => {
    client().fire(
      Events.GuildScheduledEventDelete,
      scheduledEvent({
        entityType: 2,
        entityMetadata: null,
        channelId: "c1",
        channel: { name: "stage" },
      })
    );
    const capture = captureForGuild.mock.calls[0][0];
    expect(capture.event).toBe("scheduled_event_deleted");
    expect(capture.properties).toMatchObject({
      entity_type: "voice",
      channel_id: "c1",
      channel_name: "stage",
    });
    expect(capture.properties).not.toHaveProperty("location");
  });
});

describe("syncGuildScheduledEvents", () => {
  function guild(scheduledEvents: unknown[]) {
    return {
      id: "g1",
      scheduledEvents: {
        fetch: vi.fn(async () => new Map(scheduledEvents.map((event, index) => [index, event]))),
      },
    };
  }

  it("skips the Discord fetch when scheduled_event_synced is not enabled", async () => {
    getGuildConfig.mockReturnValue({
      posthogApiKey: "phc_x",
      enabledEvents: ["scheduled_event_created"],
    });
    const unsyncedGuild = guild([scheduledEvent()]);
    await syncGuildScheduledEvents(unsyncedGuild as never, "sync-1");
    expect(unsyncedGuild.scheduledEvents.fetch).not.toHaveBeenCalled();
    expect(captureForGuild).not.toHaveBeenCalled();
  });

  it("captures every scheduled event with the sweep's sync_id", async () => {
    getGuildConfig.mockReturnValue({
      posthogApiKey: "phc_x",
      enabledEvents: ["scheduled_event_synced"],
    });
    const syncedGuild = guild([scheduledEvent(), scheduledEvent({ id: "se2" })]);
    await syncGuildScheduledEvents(syncedGuild as never, "sync-1");
    expect(syncedGuild.scheduledEvents.fetch).toHaveBeenCalledWith({
      withUserCount: true,
    });
    expect(captureForGuild.mock.calls.map((call) => call[0].properties)).toEqual([
      expect.objectContaining({ scheduled_event_id: "se1", sync_id: "sync-1" }),
      expect.objectContaining({ scheduled_event_id: "se2", sync_id: "sync-1" }),
    ]);
    expect(captureForGuild.mock.calls[0][0].event).toBe("scheduled_event_synced");
  });
});
