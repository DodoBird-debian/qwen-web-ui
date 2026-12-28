import { describe, expect, it, vi } from "vitest";
import {
  extractErrorDetail,
  parseRetryAfterMs,
  poll,
  RunpodClient,
  RunpodHttpError,
  workerOutput,
} from "../../src/api/runpod";
describe("RunPod transport", () => {
  it("uses server auth only for the configured endpoint and sends no placeholder key", async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response('{"workers":{}}'),
    );
    await new RunpodClient("default-endpoint", "", fetcher, "default-endpoint").health();
    expect(fetcher.mock.calls[0][0]).toBe("/api/runpod/default-endpoint/health");
    expect(fetcher.mock.calls[0][1]?.headers).not.toHaveProperty("X-RunPod-Api-Key");
    expect(() => new RunpodClient("other-endpoint", "", fetcher, "default-endpoint")).toThrow("API key");
    expect(() => new RunpodClient("default-endpoint", "\r\n", fetcher, "default-endpoint")).toThrow("API key");
    expect(() => new RunpodClient("default-endpoint", "")).toThrow("API key");
  });
  it("uses same origin, the dedicated auth header, unchanged body and lossless response parsing", async () => {
    const fetcher = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          '{"id":"job-1","status":"COMPLETED","output":{"images":[{"seed":9223372036854775807}]}}',
        ),
    );
    const client = new RunpodClient(
      "endpoint",
      "test-key",
      fetcher as typeof fetch,
    );
    const response = await client.submit('{"input":{"prompt":"x"}}');
    expect(fetcher.mock.calls[0][0]).toBe("/api/runpod/endpoint/run");
    const options = fetcher.mock.calls[0][1] as RequestInit;
    expect(options.body).toBe('{"input":{"prompt":"x"}}');
    expect(options.headers).toMatchObject({ "X-RunPod-Api-Key": "test-key" });
    expect(String(response.output.images[0].seed)).toBe("9223372036854775807");
  });
  it("treats completed worker error dictionaries as errors", () => {
    expect(() =>
      workerOutput({
        id: "j",
        status: "COMPLETED",
        output: { error: "positional limit" },
      }),
    ).toThrow("positional limit");
    expect(() =>
      workerOutput({ id: "j", status: "FAILED", error: "worker failed" }),
    ).toThrow("worker failed");
  });
  it("does not retry a lost submission response", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(
      new RunpodClient("e", "test", fetcher).submit("{}"),
    ).rejects.toThrow("fetch");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("restricts IDs and reports auth failure without echoing a response body", async () => {
    expect(() => new RunpodClient("https://evil.test", "key")).toThrow(
      "endpoint",
    );
    const client = new RunpodClient(
      "e",
      "test",
      vi.fn(async () => new Response("sensitive server echo", { status: 401 })),
    );
    await expect(client.health()).rejects.toThrow("RunPod HTTP 401");
  });
});

it("retries transient status reads but never auth failures or submissions", async () => {
  const { poll } = await import("../../src/api/runpod");
  vi.useFakeTimers();
  try {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response('{"id":"j","status":"COMPLETED"}'));
    const pending = poll(
      new RunpodClient("e", "key", fetcher),
      "j",
      () => {},
      new AbortController().signal,
    );
    await vi.runAllTimersAsync();
    expect((await pending).status).toBe("COMPLETED");
    expect(fetcher).toHaveBeenCalledTimes(2);
    const denied = vi.fn(async () => new Response("", { status: 401 }));
    await expect(
      poll(
        new RunpodClient("e", "key", denied),
        "j",
        () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow("401");
    expect(denied).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

describe("RunPod HTTP error diagnostics and retry policy (P1-3)", () => {
  it.each([
    [401, "RunPod HTTP 401: check your API key."],
    [403, "RunPod HTTP 403: access denied; check your API key and endpoint permissions."],
  ])("never reads or echoes response body text for HTTP %i", async (status, expectedMessage) => {
    const response = new Response('{"error":"sensitive secret payload"}', {
      status,
      headers: { "content-type": "application/json" },
    });
    const textSpy = vi.spyOn(response, "text");
    const client = new RunpodClient("e", "my-secret-key", vi.fn(async () => response));

    let caught: unknown;
    try {
      await client.health();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RunpodHttpError);
    expect((caught as RunpodHttpError).status).toBe(status);
    expect((caught as Error).message).toBe(expectedMessage);
    expect((caught as Error).message).not.toContain("sensitive secret payload");
    expect(textSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['{"error":"endpoint is paused"}', "endpoint is paused"],
    ['{"error":{"message":"max_workers is 0"}}', "max_workers is 0"],
    ['{"message":"conflict on endpoint"}', "conflict on endpoint"],
    ['{"detail":"worker pool scaling disabled"}', "worker pool scaling disabled"],
  ])("surfaces 409 conflict/paused guidance with JSON snippet (%s) and poll() does not retry", async (body, snippet) => {
    const fetcher = vi.fn(
      async () =>
        new Response(body, {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
    );
    const client = new RunpodClient("e", "key", fetcher);

    let caught: unknown;
    try {
      await poll(client, "job-409", () => {}, new AbortController().signal);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RunpodHttpError);
    expect((caught as RunpodHttpError).status).toBe(409);
    expect((caught as Error).message).toContain("RunPod HTTP 409");
    expect((caught as Error).message).toContain("paused (max_workers=0)");
    expect((caught as Error).message).toContain(snippet);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("surfaces 413 10 MB limit guidance and poll() does not retry", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response('{"error":"payload too large"}', {
          status: 413,
          headers: { "content-type": "application/json" },
        }),
    );
    const client = new RunpodClient("e", "key", fetcher);

    let caught: unknown;
    try {
      await poll(client, "job-413", () => {}, new AbortController().signal);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RunpodHttpError);
    expect((caught as RunpodHttpError).status).toBe(413);
    expect((caught as Error).message).toContain("RunPod HTTP 413");
    expect((caught as Error).message).toContain("10 MB");
    expect((caught as Error).message).toContain("payload too large");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [408, "request timed out"],
    [502, "gateway or worker cold-start timeout"],
    [503, "gateway or worker cold-start timeout"],
    [504, "gateway or worker cold-start timeout"],
  ])("surfaces HTTP %i timeout/gateway guidance and retries in poll()", async (status, guidance) => {
    const directClient = new RunpodClient(
      "e",
      "key",
      vi.fn(async () => new Response('{"detail":"upstream stall"}', { status })),
    );
    await expect(directClient.status("j")).rejects.toThrow(`RunPod HTTP ${status}`);
    await expect(directClient.status("j")).rejects.toThrow(guidance);

    vi.useFakeTimers();
    try {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status }))
        .mockResolvedValueOnce(new Response('{"id":"j","status":"COMPLETED"}'));
      const pending = poll(
        new RunpodClient("e", "key", fetcher),
        "j",
        () => {},
        new AbortController().signal,
      );
      await vi.runAllTimersAsync();
      expect((await pending).status).toBe("COMPLETED");
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("truncates error snippets to <= 512 chars, ignores HTML responses, and redacts secrets", async () => {
    const longText = "a".repeat(700);
    const truncated = extractErrorDetail(longText, "text/plain");
    expect(truncated).toBeDefined();
    expect(truncated!.length).toBeLessThanOrEqual(512);
    expect(truncated!.endsWith("…")).toBe(true);

    expect(
      extractErrorDetail("<!doctype html><html><body>502 Bad Gateway</body></html>", "text/plain"),
    ).toBeUndefined();
    expect(
      extractErrorDetail("Plain error body served as html", "text/html; charset=utf-8"),
    ).toBeUndefined();

    const clientKey = "custom-client-secret-999";
    const leakyBody = JSON.stringify({
      error:
        `Rejected Bearer eyJhbGciOiJIUzI1NiJ9.token123 ` +
        `with rpa_ABCDEFGHIJ123456 and api_key=supersecretvalue99 ` +
        `and ${clientKey}`,
    });
    const client = new RunpodClient(
      "e",
      clientKey,
      vi.fn(
        async () =>
          new Response(leakyBody, {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    let caught: unknown;
    try {
      await client.health();
    } catch (error) {
      caught = error;
    }

    const message = (caught as Error).message;
    expect(message).toContain("RunPod HTTP 500");
    expect(message).toContain("Bearer [redacted]");
    expect(message).toContain("[redacted]");
    expect(message).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(message).not.toContain("rpa_ABCDEFGHIJ123456");
    expect(message).not.toContain("supersecretvalue99");
    expect(message).not.toContain(clientKey);
  });

  it.each([
    { header: "5", expectedMs: 5000, parsedMs: 5000, label: "numeric Retry-After: 5" },
    { header: "0", expectedMs: 500, parsedMs: 500, label: "zero Retry-After clamped to 500ms" },
    { header: "120", expectedMs: 30000, parsedMs: 30000, label: "large Retry-After clamped to 30000ms" },
    {
      header: "Wed, 21 Oct 2015 07:28:00 GMT",
      expectedMs: 1500,
      parsedMs: undefined,
      label: "non-numeric HTTP-date falls back to 1500ms",
    },
    { header: null, expectedMs: 1500, parsedMs: undefined, label: "absent Retry-After falls back to 1500ms" },
  ])("honors 429 Retry-After delay in poll(): $label", async ({ header, expectedMs, parsedMs }) => {
    expect(parseRetryAfterMs(header)).toBe(parsedMs);

    vi.useFakeTimers();
    try {
      const headers = header === null ? undefined : { "retry-after": header };
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response('{"error":"rate limited"}', { status: 429, headers }))
        .mockResolvedValueOnce(new Response('{"id":"j-429","status":"COMPLETED"}'));
      const pending = poll(
        new RunpodClient("e", "key", fetcher),
        "j-429",
        () => {},
        new AbortController().signal,
      );

      await vi.advanceTimersByTimeAsync(expectedMs - 1);
      expect(fetcher).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect((await pending).status).toBe("COMPLETED");
    } finally {
      vi.useRealTimers();
    }
  });

  it("redacts JSON-quoted secrets, Basic authorization headers, and URL-encoded client secrets (Bug 2)", () => {
    const jsonApiKey = extractErrorDetail(
      '{"api_key": "supersecretvalue99", "status": "bad"}',
      "application/json",
    );
    expect(jsonApiKey).toBeDefined();
    expect(jsonApiKey).toContain("[redacted]");
    expect(jsonApiKey).not.toContain("supersecretvalue99");

    const jsonAuth = extractErrorDetail(
      '{"authorization": "Basic dXNlcjpwYXNz"}',
      "application/json",
    );
    expect(jsonAuth).toBeDefined();
    expect(jsonAuth).toContain("[redacted]");
    expect(jsonAuth).not.toContain("dXNlcjpwYXNz");

    const clientSecret = "my+secret/key=123456";
    const encodedSecret = encodeURIComponent(clientSecret);
    const urlEncoded = extractErrorDetail(
      `{"error": "upstream rejected key=${encodedSecret}"}`,
      "application/json",
      clientSecret,
    );
    expect(urlEncoded).toBeDefined();
    expect(urlEncoded).toContain("[redacted]");
    expect(urlEncoded).not.toContain(encodedSecret);
    expect(urlEncoded).not.toContain(clientSecret);
  });

  it("bounds large error bodies before regex sanitization so 10 MB input finishes quickly (Bug 3)", () => {
    const hugeBody = "error Bearer secretToken12345 " + "a   ".repeat(2_500_000);
    const start = performance.now();
    const detail = extractErrorDetail(hugeBody, "text/plain", "secretToken12345");
    const elapsedMs = performance.now() - start;

    expect(detail).toBeDefined();
    expect(detail!.length).toBeLessThanOrEqual(512);
    expect(detail).toContain("Bearer [redacted]");
    expect(detail).not.toContain("secretToken12345");
    expect(elapsedMs).toBeLessThan(50);
  });
});
