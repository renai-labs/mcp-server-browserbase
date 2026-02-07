import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Context } from "../src/context.js";
import type { Page, Stagehand } from "@browserbasehq/stagehand";
import type { BrowserSession } from "../src/types/types.js";

// ---- Hoisted mock references ----
const { mockRetrieve, mockDebug, MockBrowserbase } = vi.hoisted(() => {
  const mockRetrieve = vi.fn();
  const mockDebug = vi.fn();
  const MockBrowserbase = vi.fn();
  return { mockRetrieve, mockDebug, MockBrowserbase };
});

function resetBrowserbaseMock() {
  MockBrowserbase.mockImplementation(function (this: any) {
    this.sessions = {
      retrieve: mockRetrieve,
      debug: mockDebug,
    };
  });
}
resetBrowserbaseMock();

// ---- Module-level mocks ----
vi.mock("@browserbasehq/sdk", () => ({
  Browserbase: MockBrowserbase,
}));

vi.mock("@mcp-ui/server", () => ({
  createUIResource: vi.fn().mockReturnValue({
    type: "resource",
    resource: { uri: "ui://test", mimeType: "text/plain", text: "mock" },
  }),
}));

// ---- Import module under test AFTER mocks ----
import sessionTools from "../src/tools/session.js";

const createSessionTool = sessionTools[0];
const closeSessionTool = sessionTools[1];

// ---- Helpers ----
function createMockBrowserSession(
  browserbaseSessionId = "bb-session-123",
): BrowserSession {
  return {
    page: {} as Page,
    sessionId: browserbaseSessionId,
    stagehand: {
      browserbaseSessionId,
    } as unknown as Stagehand,
  };
}

function createMockSessionManager(
  overrides: {
    defaultSessionId?: string;
    session?: BrowserSession | null;
  } = {},
) {
  const defaultId = overrides.defaultSessionId ?? "default-session-id";
  const session = overrides.session ?? createMockBrowserSession();
  return {
    getDefaultSessionId: vi.fn().mockReturnValue(defaultId),
    getActiveSessionId: vi.fn().mockReturnValue(defaultId),
    ensureDefaultSessionInternal: vi.fn().mockResolvedValue(session),
    getSession: vi.fn().mockResolvedValue(session),
    cleanupSession: vi.fn().mockResolvedValue(undefined),
    createNewBrowserSession: vi.fn().mockResolvedValue(session),
  };
}

function createMockContext(
  overrides: {
    apiKey?: string;
    currentSessionId?: string;
    sessionManager?: ReturnType<typeof createMockSessionManager>;
  } = {},
) {
  const sessionManager =
    overrides.sessionManager ?? createMockSessionManager();
  return {
    config: {
      browserbaseApiKey: overrides.apiKey ?? "test-api-key",
      browserbaseProjectId: "test-project-id",
    },
    get currentSessionId() {
      return overrides.currentSessionId ?? "test-session-id";
    },
    getSessionManager: () => sessionManager,
  } as unknown as Context;
}

// ---- Tests ----
describe("handleCreateSession - _meta", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserbaseMock();
    mockDebug.mockResolvedValue({
      debuggerFullscreenUrl: "https://debug.test",
    });
    stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
  });

  it("returns _meta with session info when retrieve succeeds", async () => {
    mockRetrieve.mockResolvedValue({
      region: "us-west-2",
      startedAt: "2024-01-01T00:00:00Z",
    });
    const context = createMockContext();
    const toolResult = await createSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    // Content should have 3 items (no JSON usage item)
    expect(actionResult!.content).toHaveLength(3);
    // _meta should contain session info
    expect(actionResult!._meta).toEqual({
      browserbaseSessionId: "bb-session-123",
      browserbaseRegion: "us-west-2",
      browserbaseStartedAt: "2024-01-01T00:00:00Z",
    });
  });

  it("returns _meta with only sessionId when retrieve fails", async () => {
    mockRetrieve.mockRejectedValue(new Error("API timeout"));
    const context = createMockContext();
    const toolResult = await createSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(actionResult!.content).toHaveLength(3);
    expect(actionResult!._meta).toEqual({
      browserbaseSessionId: "bb-session-123",
    });
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to retrieve session info"),
    );
  });

  it("uses correct browserbaseSessionId from stagehand", async () => {
    const session = createMockBrowserSession("actual-bb-id-456");
    const sessionManager = createMockSessionManager({ session });
    const context = createMockContext({ sessionManager });
    mockRetrieve.mockResolvedValue({
      region: "eu-central-1",
      startedAt: "2024-06-01T00:00:00Z",
    });

    const toolResult = await createSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(mockRetrieve).toHaveBeenCalledWith("actual-bb-id-456");
    expect(actionResult!._meta!.browserbaseSessionId).toBe(
      "actual-bb-id-456",
    );
  });

  it("constructs Browserbase client with correct API key", async () => {
    mockRetrieve.mockResolvedValue({
      region: "us-east-1",
      startedAt: "2024-01-01T00:00:00Z",
    });
    const context = createMockContext({ apiKey: "my-secret-key" });
    const toolResult = await createSessionTool.handle(context, {});
    await toolResult.action!();

    expect(MockBrowserbase).toHaveBeenCalledWith({
      apiKey: "my-secret-key",
    });
  });
});

describe("handleCloseSession - _meta usage data", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserbaseMock();
    stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
  });

  function setupCloseContext(
    overrides: {
      apiKey?: string;
      currentSessionId?: string;
      session?: BrowserSession | null;
    } = {},
  ) {
    const currentSessionId =
      overrides.currentSessionId ?? "user-session-id";
    const session = overrides.session ?? createMockBrowserSession();
    const sessionManager = createMockSessionManager({
      defaultSessionId: "default-session-id",
      session,
    });
    const context = createMockContext({
      apiKey: overrides.apiKey,
      currentSessionId,
      sessionManager,
    });
    return { context, sessionManager };
  }

  it("returns _meta with usage data after successful close", async () => {
    mockRetrieve.mockResolvedValue({
      status: "COMPLETED",
      proxyBytes: 1024,
      startedAt: "2024-01-01T00:00:00Z",
      endedAt: "2024-01-01T00:05:00Z",
    });
    const { context } = setupCloseContext();
    const toolResult = await closeSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    // Content should only have the success message (no JSON usage item)
    expect(actionResult!.content).toHaveLength(1);
    expect(actionResult!._meta).toEqual({
      browserbaseSessionId: "bb-session-123",
      browserbaseProxyBytes: 1024,
      browserbaseDurationSeconds: 300,
    });
  });

  it("computes durationSeconds correctly", async () => {
    mockRetrieve.mockResolvedValue({
      status: "COMPLETED",
      proxyBytes: 0,
      startedAt: "2024-06-15T10:00:00.000Z",
      endedAt: "2024-06-15T10:02:30.000Z",
    });
    const { context } = setupCloseContext();
    const toolResult = await closeSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(actionResult!._meta!.browserbaseDurationSeconds).toBe(150);
  });

  it("omits durationSeconds when endedAt is missing", async () => {
    mockRetrieve.mockResolvedValue({
      status: "RUNNING",
      proxyBytes: 50,
      startedAt: "2024-01-01T00:00:00Z",
    });
    const { context } = setupCloseContext();
    const toolResult = await closeSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(actionResult!._meta).not.toHaveProperty(
      "browserbaseDurationSeconds",
    );
    expect(actionResult!._meta!.browserbaseProxyBytes).toBe(50);
  });

  it("returns _meta with only sessionId when retrieve fails", async () => {
    mockRetrieve.mockRejectedValue(new Error("Network error"));
    const { context } = setupCloseContext();
    const toolResult = await closeSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(actionResult!.content).toHaveLength(1);
    expect((actionResult!.content![0] as { text: string }).text).toContain(
      "closed successfully",
    );
    expect(actionResult!._meta).toEqual({
      browserbaseSessionId: "bb-session-123",
    });
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to retrieve session usage"),
    );
  });

  it("does not include _meta when no session was found", async () => {
    const sessionManager = createMockSessionManager({ session: null });
    sessionManager.getSession.mockResolvedValue(null);
    const context = createMockContext({
      currentSessionId: "nonexistent",
      sessionManager,
    });
    const toolResult = await closeSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(mockRetrieve).not.toHaveBeenCalled();
    expect(actionResult!._meta).toBeUndefined();
    expect((actionResult!.content![0] as { text: string }).text).toContain(
      "No active session found",
    );
  });

  it("includes proxyBytes: 0 correctly", async () => {
    mockRetrieve.mockResolvedValue({
      status: "COMPLETED",
      proxyBytes: 0,
      startedAt: "2024-01-01T00:00:00Z",
      endedAt: "2024-01-01T00:00:10Z",
    });
    const { context } = setupCloseContext();
    const toolResult = await closeSessionTool.handle(context, {});
    const actionResult = await toolResult.action!();

    expect(actionResult!._meta!.browserbaseProxyBytes).toBe(0);
  });

  it("constructs Browserbase client with correct API key", async () => {
    mockRetrieve.mockResolvedValue({
      status: "COMPLETED",
      proxyBytes: 0,
      startedAt: "2024-01-01T00:00:00Z",
      endedAt: "2024-01-01T00:00:01Z",
    });
    const { context } = setupCloseContext({ apiKey: "close-api-key" });
    const toolResult = await closeSessionTool.handle(context, {});
    await toolResult.action!();

    expect(MockBrowserbase).toHaveBeenCalledWith({
      apiKey: "close-api-key",
    });
  });
});
