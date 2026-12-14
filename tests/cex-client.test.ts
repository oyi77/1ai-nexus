import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cexClient,
  parseLiquidationMessage,
} from "../indexer/integrations/cex-client";

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response;
}

function mockFetch(routes: Record<string, unknown>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      for (const [needle, payload] of Object.entries(routes)) {
        if (url.includes(needle)) return jsonResponse(payload);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CEX multi-venue pairs", () => {
  it("merges Binance, Bybit and OKX USDT pairs by volume", async () => {
    mockFetch({
      "api/v3/ticker/24hr": [
        {
          symbol: "BTCUSDT",
          lastPrice: "100000",
          priceChangePercent: "1.5",
          quoteVolume: "1000",
        },
      ],
      "fapi/v1/ticker/24hr": [
        {
          symbol: "BTCUSDT",
          lastPrice: "101000",
          priceChangePercent: "2",
          quoteVolume: "2000",
        },
      ],
      "api.bybit.com/v5/market/tickers": {
        result: {
          list: [
            {
              symbol: "ETHUSDT",
              lastPrice: "3000",
              turnover24h: "500",
              price24hPcnt: "0.01",
            },
          ],
        },
      },
      "www.okx.com/api/v5/market/tickers": {
        code: "0",
        data: [
          {
            instId: "BTC-USDT-SWAP",
            last: "102000",
            volCcy24h: "3000",
          },
        ],
      },
    });

    const pairs = await cexClient.getPairs(10);
    const exchanges = new Set(pairs.map((pair) => pair.exchange));
    expect(exchanges).toEqual(new Set(["binance", "bybit", "okx"]));
    expect(pairs.filter((pair) => pair.exchange === "binance")).toHaveLength(2);

    const bybit = pairs.find((pair) => pair.exchange === "bybit");
    expect(bybit?.symbol).toBe("ETHUSDT");
    expect(bybit?.volumeUsd24h).toBe(500);

    const okx = pairs.find((pair) => pair.exchange === "okx");
    expect(okx?.symbol).toBe("BTCUSDT");
    expect(okx?.volumeUsd24h).toBe(3000);
  });

  it("does not fail the full pair fetch when one venue is offline", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api/v3/ticker/24hr")) {
        return jsonResponse([
          {
            symbol: "BTCUSDT",
            lastPrice: "100000",
            priceChangePercent: "1",
            quoteVolume: "1000",
          },
        ]);
      }
      if (url.includes("fapi/v1/ticker/24hr")) {
        return jsonResponse([
          {
            symbol: "BTCUSDT",
            lastPrice: "101000",
            priceChangePercent: "2",
            quoteVolume: "2000",
          },
        ]);
      }
      if (url.includes("api.bybit.com/v5/market/tickers")) {
        throw new Error("Bybit offline");
      }
      if (url.includes("www.okx.com/api/v5/market/tickers")) {
        return jsonResponse({
          code: "0",
          data: [
            {
              instId: "BTC-USDT-SWAP",
              last: "102000",
              volCcy24h: "3000",
            },
          ],
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const pairs = await cexClient.getPairs(10);
    expect(pairs.map((pair) => pair.exchange)).toEqual(
      expect.arrayContaining(["binance", "okx"]),
    );
  });
});

describe("Binance liquidation parsing", () => {
  it("parses a liquidation forceOrder event and assigns a whale tier", () => {
    const event = parseLiquidationMessage({
      e: "forceOrder",
      o: "LIQUIDATION",
      s: "BTCUSDT",
      T: 1_700_000_000_000,
      a: "150000",
      q: "1",
      p: "50000",
      S: "BUY",
      i: "abc",
    });

    expect(event).toMatchObject({
      exchange: "binance",
      symbol: "BTCUSDT",
      side: "long",
      amountUsd: 150_000,
      amount: 1,
      price: 50_000,
      timestamp: 1_700_000_000_000,
      isWhaleLiquidation: false,
      whaleTier: "tier2",
    });
  });

  it("marks $1M+ liquidations as tier1", () => {
    const event = parseLiquidationMessage({
      e: "forceOrder",
      o: "LIQUIDATION",
      s: "ETHUSDT",
      T: 1_700_000_000_000,
      a: "1500000",
      q: "10",
      p: "3000",
      S: "SELL",
      i: "def",
    });

    expect(event?.side).toBe("short");
    expect(event?.isWhaleLiquidation).toBe(true);
    expect(event?.whaleTier).toBe("tier1");
  });

  it("ignores cancels, non-forceOrder messages and zero-value liquidations", () => {
    const base = {
      e: "forceOrder",
      o: "LIQUIDATION",
      s: "BTCUSDT",
      T: 1_700_000_000_000,
      a: "150000",
      q: "1",
      p: "50000",
      S: "BUY",
    };

    expect(parseLiquidationMessage({ ...base, o: "CANCEL" })).toBeNull();
    expect(parseLiquidationMessage({ e: "trade", o: "LIQUIDATION" })).toBeNull();
    expect(parseLiquidationMessage({ ...base, a: "0" })).toBeNull();
  });
});
