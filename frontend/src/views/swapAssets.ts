import { StrKey } from "@stellar/stellar-sdk";

export interface SwapAsset {
  symbol: string;
  brokerId: string;
  contractId: string;
  name: string;
  domain: string;
  icon: string;
  decimals: number;
  issuer: string;
}

interface CuratedEntry {
  contract: string;
  code: string;
  issuer: string;
  name: string;
  domain: string;
  icon: string;
  decimals: number;
}

const CURATED_URL = "https://lobstr.co/api/v1/sep/assets/curated.json";
const CACHE_KEY = "tl_curated_assets";
const CACHE_TTL = 300_000;

const XLM: SwapAsset = {
  symbol: "XLM",
  brokerId: "XLM",
  contractId: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
  name: "Stellar Lumens",
  domain: "stellar.org",
  icon: "",
  decimals: 7,
  issuer: "",
};

const FALLBACK: SwapAsset[] = [
  XLM,
  {
    symbol: "USDC",
    brokerId: "USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    contractId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    name: "USD Coin",
    domain: "centre.io",
    icon: "",
    decimals: 7,
    issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  },
  {
    symbol: "EURC",
    brokerId: "EURC-GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2",
    contractId: "CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV",
    name: "Euro Coin",
    domain: "circle.com",
    icon: "",
    decimals: 7,
    issuer: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2",
  },
  {
    symbol: "AQUA",
    brokerId: "AQUA-GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
    contractId: "CAUIKL3IYGMERDRUN6YSCLWVAKIFG5Q4YJHUKM4S4NJZQIA3BAS6OJPK",
    name: "Aquarius",
    domain: "aqua.network",
    icon: "",
    decimals: 7,
    issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
  },
  {
    symbol: "BLND",
    brokerId: "BLND-GDJEHTBE6ZHUXSWFI642DCGLUOECLHPF3KSXHPXTSTJ7E3JF6MQ5EZYY",
    contractId: "",
    name: "Blend",
    domain: "blend.capital",
    icon: "",
    decimals: 7,
    issuer: "GDJEHTBE6ZHUXSWFI642DCGLUOECLHPF3KSXHPXTSTJ7E3JF6MQ5EZYY",
  },
  {
    symbol: "yXLM",
    brokerId: "yXLM-GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55",
    contractId: "",
    name: "yXLM",
    domain: "ultrastellar.com",
    icon: "",
    decimals: 7,
    issuer: "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55",
  },
  {
    symbol: "USDGLO",
    brokerId: "USDGLO-GBBS25EGYQPGEZCGCFBKG4OAGFXU6DSOQBGTHELLJT3HZXZJ34HWS6XV",
    contractId: "",
    name: "Global USD",
    domain: "glodollar.org",
    icon: "",
    decimals: 7,
    issuer: "GBBS25EGYQPGEZCGCFBKG4OAGFXU6DSOQBGTHELLJT3HZXZJ34HWS6XV",
  },
];

let cache: SwapAsset[] | null = null;
let cacheTime = 0;

export function hexToContractId(hex: string): string {
  try {
    return StrKey.encodeContract(Buffer.from(hex, "hex"));
  } catch {
    return "";
  }
}

async function fetchCurated(): Promise<SwapAsset[]> {
  const res = await fetch(CURATED_URL);
  if (!res.ok) throw new Error(`LOBSTR feed HTTP ${res.status}`);
  const entries: CuratedEntry[] = await res.json();
  const mapped = entries.map((e) => ({
    symbol: e.code,
    brokerId: `${e.code}-${e.issuer}`,
    contractId: hexToContractId(e.contract),
    name: e.name,
    domain: e.domain,
    icon: e.icon,
    decimals: e.decimals,
    issuer: e.issuer,
  }));
  return [XLM, ...mapped];
}

export async function getSwapAssets(): Promise<SwapAsset[]> {
  if (cache && Date.now() - cacheTime < CACHE_TTL) return cache;

  try {
    const stored = sessionStorage.getItem(CACHE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed.assets && parsed.time && Date.now() - parsed.time < CACHE_TTL) {
        cache = parsed.assets;
        cacheTime = parsed.time;
        return cache;
      }
    }
  } catch {}

  try {
    const assets = await fetchCurated();
    cache = assets;
    cacheTime = Date.now();
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ assets, time: cacheTime }));
    } catch {}
    return assets;
  } catch {
    cache = FALLBACK;
    cacheTime = Date.now();
    return FALLBACK;
  }
}
