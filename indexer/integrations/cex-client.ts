// Real CEX market data for the indexer. Binance is the primary source for
// spot/futures ticks, funding, open interest and order book; liquidation
// events are consumed from Binance's public forceOrder stream.

import WebSocket from "ws";

const BINANCE_SPOT = "https://api.binance.com";
const BINANCE_FAPI = "https://fapi.binance.com";
const BINANCE_WS = "wss://fstream.binance.com/ws/!forceOrder!";

export interface CexExchange {
  id: string;
  name: string;
  status: string;
  spotVolume24hUsd: number;
  futuresVolume24hUsd: number;
  makerFee: number;
  takerFee: number;
  lastUpdate: number;
}

export interface CexPair {
  id: string;
  exchange: string;
  symbol: string;
  baseSymbol: string;
  quoteSymbol: string;
  pairType: string;
  priceUsd: number;
  priceChange24hPercent: number;
  volumeUsd24h: number;
  fundingRateLatest: number;
  openInterestUsd: number;
}

export interface CexLiquidation {
  id: string;
  exchange: string;
  symbol: string;
  side: "long" | "short";
  amountUsd: number;
  amount: number;
  leverage: number;
  price: number;
  timestamp: number;
  isWhaleLiquidation: boolean;
  whaleTier?: "tier1" | "tier2" | "tier3";
}

export interface CexFundingRate {
  symbol: string;
  fundingRate: number;
  fundingTime: number;
  nextFundingTime?: number;
}

export interface CexOpenInterest {
  symbol: string;
  openInterest: number;
}

export interface CexOrderbook {
  lastUpdateId: number;
  bids: Array<[string, string]>;
  asks: Array<[string, string]>;
}

interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
  openInterest?: string;
  lastFundingRate?: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

const num = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

function exchangeStatus(
  id: string,
  name: string,
  online: boolean,
  spotVolume24hUsd = 0,
  futuresVolume24hUsd = 0,
): CexExchange {
  return {
    id,
    name,
    status: online ? "online" : "offline",
    spotVolume24hUsd,
    futuresVolume24hUsd,
    makerFee: 0,
    takerFee: 0,
    lastUpdate: Date.now(),
  };
}

function sumVolume(rows: BinanceTicker[]): number {
  return rows.reduce((sum, row) => sum + num(row.quoteVolume), 0);
}

async function binanceSpotTickers(): Promise<BinanceTicker[]> {
  return fetchJson<BinanceTicker[]>(`${BINANCE_SPOT}/api/v3/ticker/24hr`);
}

async function binanceFuturesTickers(): Promise<BinanceTicker[]> {
  return fetchJson<BinanceTicker[]>(`${BINANCE_FAPI}/fapi/v1/ticker/24hr`);
}

function toPair(
  exchange: string,
  pairType: string,
  ticker: BinanceTicker,
): CexPair {
  const symbol = ticker.symbol;
  return {
    id: `${exchange}_${pairType}_${symbol}`,
    exchange,
    symbol,
    baseSymbol: symbol.replace(/USDT$/, ""),
    quoteSymbol: "USDT",
    pairType,
    priceUsd: num(ticker.lastPrice),
    priceChange24hPercent: num(ticker.priceChangePercent),
    volumeUsd24h: num(ticker.quoteVolume),
    fundingRateLatest: num((ticker as BinanceTicker & { lastFundingRate?: string }).lastFundingRate),
    openInterestUsd: (ticker as BinanceTicker & { openInterest?: string }).openInterest
      ? num((ticker as BinanceTicker & { openInterest?: string }).openInterest) * num(ticker.lastPrice)
      : 0,
  };
}

async function getBinancePairs(limit: number): Promise<CexPair[]> {
  const [spotResult, futuresResult] = await Promise.allSettled([
    binanceSpotTickers(),
    binanceFuturesTickers(),
  ]);

  const pairs: CexPair[] = [];
  if (spotResult.status === "fulfilled") {
    for (const ticker of spotResult.value) {
      if (ticker.symbol.endsWith("USDT")) {
        pairs.push(toPair("binance", "spot", ticker));
      }
    }
  }
  if (futuresResult.status === "fulfilled") {
    for (const ticker of futuresResult.value) {
      if (ticker.symbol.endsWith("USDT")) {
        pairs.push(toPair("binance", "perp", ticker));
      }
    }
  }

  return pairs
    .sort((a, b) => b.volumeUsd24h - a.volumeUsd24h)
    .slice(0, limit);
}

export const cexClient = {
  async getExchangeStatus(): Promise<Record<string, CexExchange>> {
    const [spotResult, futuresResult, bybitResult, okxResult, krakenResult, hyperliquidResult] =
      await Promise.allSettled([
        binanceSpotTickers(),
        binanceFuturesTickers(),
        fetchJson<unknown>("https://api.bybit.com/v5/market/time"),
        fetchJson<unknown>("https://www.okx.com/api/v5/public/time"),
        fetchJson<unknown>("https://api.kraken.com/0/public/Time"),
        fetchJson<unknown>("https://api.hyperliquid.xyz/info", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "meta" }),
        }),
      ]);

    const spotVolume = spotResult.status === "fulfilled" ? sumVolume(spotResult.value) : 0;
    const futuresVolume = futuresResult.status === "fulfilled" ? sumVolume(futuresResult.value) : 0;

    return {
      binance: exchangeStatus(
        "binance",
        "Binance",
        spotResult.status === "fulfilled" && futuresResult.status === "fulfilled",
        spotVolume,
        futuresVolume,
      ),
      bybit: exchangeStatus("bybit", "Bybit", bybitResult.status === "fulfilled"),
      okx: exchangeStatus("okx", "OKX", okxResult.status === "fulfilled"),
      kraken: exchangeStatus("kraken", "Kraken", krakenResult.status === "fulfilled"),
      hyperliquid: exchangeStatus(
        "hyperliquid",
        "Hyperliquid",
        hyperliquidResult.status === "fulfilled",
      ),
    };
  },

  async getPairs(limit = 100): Promise<CexPair[]> {
    return getBinancePairs(limit);
  },

  async getFundingRates(symbol = "BTCUSDT"): Promise<CexFundingRate[]> {
    const rows = await fetchJson<Array<{
      symbol: string;
      fundingTime: number;
      fundingRate: string;
    }>>(`${BINANCE_FAPI}/fapi/v1/fundingRate?symbol=${encodeURIComponent(symbol)}&limit=100`);

    return rows.map((row) => ({
      symbol: row.symbol,
      fundingRate: num(row.fundingRate),
      fundingTime: row.fundingTime,
    }));
  },

  async getOpenInterest(symbol = "BTCUSDT"): Promise<CexOpenInterest> {
    const row = await fetchJson<{ symbol: string; openInterest: string }>(
      `${BINANCE_FAPI}/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`,
    );
    return { symbol: row.symbol, openInterest: num(row.openInterest) };
  },

  async getOrderbook(symbol = "BTCUSDT", limit = 20): Promise<CexOrderbook> {
    const row = await fetchJson<{
      lastUpdateId: number;
      bids: Array<[string, string]>;
      asks: Array<[string, string]>;
    }>(`${BINANCE_SPOT}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`);
    return {
      lastUpdateId: row.lastUpdateId,
      bids: row.bids,
      asks: row.asks,
    };
  },

  getLiquidations(options: { hours?: number; minUsd?: number } = {}): CexLiquidation[] {
    const { hours = 24, minUsd = 100_000 } = options;
    ensureLiquidationStream();
    const cutoff = Date.now() - hours * 60 * 60 * 1000;
    return liquidationBuffer
      .filter((liquidation) => liquidation.timestamp >= cutoff && liquidation.amountUsd >= minUsd)
      .sort((a, b) => b.timestamp - a.timestamp);
  },
};

const liquidationBuffer: CexLiquidation[] = [];
let liquidationWs: WebSocket | null = null;
let liquidationReconnect: ReturnType<typeof setTimeout> | null = null;
let liquidationStarted = false;

export function ensureLiquidationStream(): void {
  if (liquidationStarted) return;
  liquidationStarted = true;

  const ws = new WebSocket(BINANCE_WS);
  liquidationWs = ws;

  ws.on("open", () => {
    console.log("[cex-client] liquidation stream connected");
  });

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (msg.e !== "forceOrder") return;
      // Binance forceOrder events include regular order cancels/replacements;
      // only liquidation rows are relevant to this feed.
      if (msg.o && msg.o !== "LIQUIDATION") return;

      const symbol = String(msg.s ?? "");
      const timestamp = Number(msg.T ?? 0);
      if (!symbol || !timestamp) return;

      const amountUsd = num(msg.a ?? 0);
      const amount = num(msg.q ?? 0);
      const price = num(msg.p ?? 0);
      if (!amountUsd) return;

      // Binance's BUY side closes a short; SELL closes a long.
      const side = msg.S === "BUY" ? "long" : "short";
      const isWhale = amountUsd >= 1_000_000;
      const liquidation: CexLiquidation = {
        id: `binance_${symbol}_${timestamp}_${msg.i ?? Math.random()}`,
        exchange: "binance",
        symbol,
        side,
        amountUsd,
        amount,
        leverage: 0,
        price,
        timestamp,
        isWhaleLiquidation: isWhale,
        whaleTier: isWhale ? "tier1" : amountUsd >= 100_000 ? "tier2" : "tier3",
      };

      liquidationBuffer.push(liquidation);
      if (liquidationBuffer.length > 1000) {
        liquidationBuffer.splice(0, liquidationBuffer.length - 1000);
      }
    } catch (err) {
      console.error("[cex-client] malformed liquidation event:", (err as Error).message);
    }
  });

  ws.on("error", (err) => {
    console.error("[cex-client] liquidation stream error:", err.message);
  });

  ws.on("close", () => {
    liquidationWs = null;
    if (liquidationStarted) {
      liquidationReconnect = setTimeout(() => {
        liquidationStarted = false;
        ensureLiquidationStream();
      }, 5_000);
    }
  });
}