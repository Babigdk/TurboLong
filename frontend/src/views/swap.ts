import "./swap.css";
import { el, on, Button, Tooltip } from "../ui";
import { estimateSwap } from "@stellar-broker/client";
import { aquariusBestRate } from "../aquarius";
import { fetchAssetBalance } from "../blend";
import { getState } from "../app/state";
import { signAndSubmitClassic } from "../app/wallet";
import { toast, txShow, txStep, txHide } from "../app/chrome";
import { t } from "../i18n";
import { getSwapAssets, hexToContractId } from "./swapAssets";
import type { SwapAsset } from "./swapAssets";

const tx = (key: string, fallback: string) => {
  const v = t(key);
  return v === key ? fallback : v;
};

const SWAP_EXECUTE_ENABLED = false;
const SLIPPAGE_CHIPS = ["0.1", "0.5", "1.0"];
const CUSTOM_CHIP = "Custom";

type QuoteResult = Awaited<ReturnType<typeof estimateSwap>>;

interface SwapUiState {
  sell: string;
  buy: string;
  amount: string;
  slipPct: string;
  customSlip: string;
  quote: QuoteResult | null;
}

export async function swapScreen(): Promise<HTMLElement> {
  const root = el("div", { class: "tl-swap" });
  const assets = await getSwapAssets();

  const defaultSell = "XLM";
  const defaultBuy = assets.find((a) => a.symbol === "USDC")?.brokerId ?? assets[1]?.brokerId ?? assets[0].brokerId;

  const ui: SwapUiState = {
    sell: defaultSell,
    buy: defaultBuy,
    amount: "",
    slipPct: "0.5",
    customSlip: "",
    quote: null,
  };

  root.replaceChildren(renderCard(ui, root, assets));
  return root;
}

function assetFor(brokerId: string, assets: SwapAsset[]): SwapAsset | undefined {
  return assets.find((a) => a.brokerId === brokerId);
}

function symbolFor(brokerId: string, assets: SwapAsset[]): string {
  return assetFor(brokerId, assets)?.symbol ?? brokerId;
}

function contractFor(brokerId: string, assets: SwapAsset[]): string {
  return assetFor(brokerId, assets)?.contractId ?? "";
}

function renderCard(ui: SwapUiState, root: HTMLElement, assets: SwapAsset[]): HTMLElement {
  const slip = () => Number.parseFloat(ui.slipPct) / 100;

  const receiveEl = el("div", { class: "tl-swap__receive tl-swap__receive--ph" }, ["0.0"]);
  const sellBalEl = el("span", { class: "tl-swap__bal" }, ["—"]);
  const well = el("div", { class: "tl-swap__well", style: "display:none" });
  const slipChips: HTMLButtonElement[] = [];
  const customChipIdx = SLIPPAGE_CHIPS.length;

  let quoteTimer: ReturnType<typeof setTimeout> | null = null;
  let aqSeq = 0;

  const amountInput = el("input", {
    class: "tl-input__field",
    type: "text",
    inputmode: "decimal",
    placeholder: "0.0",
    value: ui.amount,
  }) as HTMLInputElement;
  const amountField = el("div", { class: "tl-input" }, [amountInput]);

  const actionBtn = Button({
    variant: "primary",
    size: "lg",
    fullWidth: true,
    disabled: true,
    children: [tx("swap.getQuote", "Get Quote")],
    onClick: () => void onAction(),
  });

  // ── Asset pills ────────────────────────────────────────────────────────────
  function onSellChange(a: SwapAsset) {
    ui.sell = a.brokerId;
    ui.quote = null;
    updatePillContent(sellPill, a);
    void refreshBalance();
    scheduleQuote();
  }
  function onBuyChange(a: SwapAsset) {
    ui.buy = a.brokerId;
    ui.quote = null;
    updatePillContent(buyPill, a);
    scheduleQuote();
  }

  const sellPill = createPill(assetFor(ui.sell, assets) ?? assets[0], () =>
    openAssetPicker(assets, ui.sell, onSellChange),
  );
  const buyPill = createPill(assetFor(ui.buy, assets) ?? assets[1] ?? assets[0], () =>
    openAssetPicker(assets, ui.buy, onBuyChange),
  );

  // ── Reverse ─────────────────────────────────────────────────────────────────
  const reverseBtn = el(
    "button",
    { class: "tl-swap__reverse", type: "button", title: tx("swap.reverse", "Reverse pair"), "aria-label": tx("swap.reverse", "Reverse pair") },
    ["⇅"],
  ) as HTMLButtonElement;
  on(reverseBtn, "click", () => {
    const tmp = ui.sell;
    ui.sell = ui.buy;
    ui.buy = tmp;
    updatePillContent(sellPill, assetFor(ui.sell, assets) ?? assets[0]);
    updatePillContent(buyPill, assetFor(ui.buy, assets) ?? assets[1] ?? assets[0]);
    ui.quote = null;
    void refreshBalance();
    scheduleQuote();
  });

  // ── Amount input ─────────────────────────────────────────────────────────────
  on(amountInput, "input", () => {
    const cleaned = amountInput.value.replace(/[^\d.]/g, "");
    if (cleaned !== amountInput.value) amountInput.value = cleaned;
    ui.amount = cleaned;
    ui.quote = null;
    scheduleQuote();
  });

  // ── Slippage ─────────────────────────────────────────────────────────────────
  const customSlipInput = el("input", {
    class: "tl-swap__slip-custom-input",
    type: "text",
    inputmode: "decimal",
    placeholder: "0.0",
  }) as HTMLInputElement;

  const customSlipWrap = el("div", { class: "tl-swap__slip-custom", style: "display:none" }, [
    customSlipInput,
    el("span", { class: "tl-swap__slip-custom-pct" }, ["%"]),
  ]);

  const slipWarn = el("div", { class: "tl-swap__slip-warn", style: "display:none" }, [
    "⚠ High slippage. Your transaction may be frontrun.",
  ]);

  const isCustomSelected = !SLIPPAGE_CHIPS.includes(ui.slipPct);

  for (let i = 0; i <= SLIPPAGE_CHIPS.length; i++) {
    const isCustom = i === SLIPPAGE_CHIPS.length;
    const label = isCustom ? CUSTOM_CHIP : `${SLIPPAGE_CHIPS[i]}%`;
    const chipActive = isCustom ? isCustomSelected : SLIPPAGE_CHIPS[i] === ui.slipPct;

    const chip = el(
      "button",
      { class: `tl-swap__chip${chipActive ? " is-active" : ""}`, type: "button" },
      [label],
    ) as HTMLButtonElement;

    on(chip, "click", () => {
      if (isCustom) {
        customSlipWrap.style.display = "";
        customSlipInput.focus();
        if (ui.customSlip) {
          customSlipInput.value = ui.customSlip;
          ui.slipPct = ui.customSlip;
        }
        slipChips.forEach((c) => c.classList.toggle("is-active", c === chip));
        validateCustomSlip();
      } else {
        customSlipWrap.style.display = "none";
        slipWarn.style.display = "none";
        ui.slipPct = SLIPPAGE_CHIPS[i];
        slipChips.forEach((c) => c.classList.toggle("is-active", c === chip));
        updateWellSlip();
        ui.quote = null;
        scheduleQuote();
      }
    });

    slipChips.push(chip);
  }

  function validateCustomSlip() {
    const raw = customSlipInput.value;
    const cleaned = raw.replace(/[^\d.]/g, "");
    if (cleaned !== raw) customSlipInput.value = cleaned;
    const val = Number.parseFloat(cleaned);
    if (!Number.isNaN(val) && val > 0 && val <= 50) {
      ui.slipPct = cleaned;
      ui.customSlip = cleaned;
      slipWarn.style.display = val > 5 ? "" : "none";
      ui.quote = null;
      scheduleQuote();
    }
    updateWellSlip();
  }

  on(customSlipInput, "input", validateCustomSlip);

  // ── Quote well rows ──────────────────────────────────────────────────────────
  const rateVal = el("span", { class: "tl-swap__qrow-v" }, ["—"]);
  const dexVal = el("span", { class: "tl-swap__qrow-v" }, ["—"]);
  const advVal = el("span", { class: "tl-swap__qrow-v tl-swap__qrow-v--good" }, ["—"]);
  const slipVal = el("span", { class: "tl-swap__qrow-v" }, [`${ui.slipPct}%`]);

  well.replaceChildren(
    qrow(tx("swap.rate", "Rate"), "The effective price you get for this swap via the best routed path.", rateVal),
    qrow("DEX Rate", "For comparison: the direct quote on the Stellar DEX (Aquarius), without broker routing.", dexVal, true),
    qrow(tx("swap.brokerAdvantage", "Broker advantage"), "How much better the broker\u2019s routed rate is versus a direct DEX trade.", advVal),
    qrow(tx("swap.slippage", "Slippage tolerance"), "The maximum price movement you\u2019ll accept before the swap fails. Lower is stricter but more likely to revert in volatile markets.", slipVal, true),
  );

  function updateWellSlip() {
    slipVal.textContent = `${ui.slipPct}%`;
  }

  // ── Balance ──────────────────────────────────────────────────────────────────
  async function refreshBalance() {
    const addr = getState().userAddress;
    const cid = contractFor(ui.sell, assets);
    if (!addr || !cid) {
      sellBalEl.textContent = "\u2014";
      return;
    }
    try {
      const bal = await fetchAssetBalance(addr, cid);
      sellBalEl.textContent = `${bal.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${symbolFor(ui.sell, assets)}`;
    } catch {
      sellBalEl.textContent = "\u2014";
    }
  }

  // ── Button state machine ─────────────────────────────────────────────────────
  function updateButton() {
    const hasAmount = !!ui.amount && Number.parseFloat(ui.amount) > 0;
    const samePair = ui.sell === ui.buy;
    if (samePair) {
      setBtn(tx("swap.selectDifferent", "Select a different pair"), true);
    } else if (!hasAmount) {
      setBtn(tx("swap.enterAmount", "Enter an amount"), true);
    } else if (ui.quote && ui.quote.status === "success") {
      if (!getState().userAddress) {
        setBtn(tx("nav.connect", "Connect Wallet"), true);
      } else {
        setBtn(
          SWAP_EXECUTE_ENABLED ? tx("swap.execute", "Swap") : tx("swap.comingSoon", "Execution coming soon"),
          !SWAP_EXECUTE_ENABLED,
        );
      }
    } else {
      setBtn(tx("swap.getQuote", "Get Quote"), false);
    }
  }
  function setBtn(label: string, disabled: boolean) {
    actionBtn.textContent = label;
    actionBtn.disabled = disabled;
  }

  // ── Quote fetch ──────────────────────────────────────────────────────────────
  function scheduleQuote() {
    updateButton();
    if (quoteTimer) clearTimeout(quoteTimer);
    quoteTimer = setTimeout(() => void fetchQuote(), 500);
  }

  async function fetchQuote() {
    const { sell, buy, amount } = ui;
    if (!amount || Number.parseFloat(amount) <= 0 || sell === buy) {
      ui.quote = null;
      hideWell();
      setReceive("0.0", true);
      updateButton();
      return;
    }
    try {
      const quote = await estimateSwap({
        sellingAsset: sell,
        buyingAsset: buy,
        sellingAmount: amount,
        slippageTolerance: slip(),
      });
      if (ui.sell !== sell || ui.buy !== buy || ui.amount !== amount) return;
      ui.quote = quote;

      if (quote.status === "success" && quote.estimatedBuyingAmount) {
        const sellNum = Number.parseFloat(amount);
        const buyNum = Number.parseFloat(quote.estimatedBuyingAmount);
        const sellSym = symbolFor(sell, assets);
        const buySym = symbolFor(buy, assets);

        setReceive(buyNum.toLocaleString("en-US", { maximumFractionDigits: 4 }), false);
        rateVal.textContent = `1 ${sellSym} \u2248 ${(buyNum / sellNum).toLocaleString("en-US", { maximumFractionDigits: 6 })} ${buySym}`;
        advVal.textContent = quote.profit && Number.parseFloat(quote.profit) > 0
          ? `+${Number.parseFloat(quote.profit).toLocaleString("en-US", { maximumFractionDigits: 4 })} ${buySym}`
          : "\u2014";
        showWell();
        void compareDexRate(sell, buy, sellNum, buySym);
      } else {
        ui.quote = null;
        setReceive(quote.status === "unfeasible" ? "No route" : "\u2014", true);
        hideWell();
      }
    } catch (e) {
      if (ui.sell !== sell || ui.buy !== buy || ui.amount !== amount) return;
      ui.quote = null;
      setReceive("Quote unavailable", true);
      hideWell();
      console.warn("Swap quote:", e instanceof Error ? e.message : String(e));
    }
    updateButton();
  }

  // ── DEX comparison ───────────────────────────────────────────────────────────
  async function compareDexRate(sellBrokerId: string, buyBrokerId: string, sellNum: number, buySym: string) {
    const seq = ++aqSeq;
    const sellC = contractFor(sellBrokerId, assets);
    const buyC = contractFor(buyBrokerId, assets);
    if (!sellC || !buyC) {
      if (seq === aqSeq) {
        dexVal.textContent = tx("common.na", "N/A");
        dexVal.title = "No DEX route for this pair";
      }
      return;
    }
    const amountStroops = BigInt(Math.round(sellNum * 1e7));
    const aq = await aquariusBestRate(sellC, buyC, amountStroops);
    if (seq !== aqSeq) return;
    if (!aq) {
      dexVal.textContent = tx("common.unavailable", "unavailable");
      dexVal.removeAttribute("title");
      return;
    }
    const aqOut = Number(aq.amountOut) / 1e7;
    dexVal.textContent = `${aqOut.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${buySym}`;
    dexVal.removeAttribute("title");
  }

  // ── Receive / well helpers ───────────────────────────────────────────────────
  function setReceive(text: string, placeholder: boolean) {
    receiveEl.textContent = text;
    receiveEl.classList.toggle("tl-swap__receive--ph", placeholder);
  }
  function showWell() {
    well.style.display = "";
  }
  function hideWell() {
    well.style.display = "none";
  }

  // ── Primary action ────────────────────────────────────────────────────────────
  async function onAction() {
    if (!ui.quote || ui.quote.status !== "success") {
      if (quoteTimer) clearTimeout(quoteTimer);
      await fetchQuote();
      return;
    }
    await executeSwap();
  }

  // ── Execute (TODO) ────────────────────────────────────────────────────────────
  async function executeSwap() {
    if (!SWAP_EXECUTE_ENABLED) {
      toast(tx("swap.comingSoon", "Swap execution is coming soon."), "info");
      return;
    }
    const addr = getState().userAddress;
    if (!addr || !ui.quote || ui.quote.status !== "success") return;

    const steps = [
      tx("tx.build", "Build"),
      tx("tx.sign", "Sign"),
      tx("tx.submit", "Submit"),
      tx("tx.confirmed", "Confirmed"),
    ];
    txShow(steps);
    try {
      txStep(0);
      const xdr = "";
      if (!xdr) throw new Error("Swap execution not yet implemented");

      txStep(1);
      const hash = await signAndSubmitClassic(xdr, `Swap ${symbolFor(ui.sell, assets)} \u2192 ${symbolFor(ui.buy, assets)}`);
      txStep(steps.length);
      toast(tx("swap.done", "Swap submitted."), "success", hash);
      txHide();
      void refreshBalance();
    } catch (e) {
      txStep(steps.length - 1, true);
      toast(e instanceof Error ? e.message : String(e), "error");
      txHide();
    }
  }

  // ── Layout ────────────────────────────────────────────────────────────────────
  const card = el("div", { class: "tl-swap__card" }, [
    el("div", { class: "tl-swap__head" }, [
      el("h2", { class: "tl-swap__title" }, [tx("swap.title", "Swap")]),
      el("span", { class: "tl-swap__via" }, [
        tx("swap.via", "via Stellar Broker"),
        Tooltip({
          text: "Swaps route through Stellar Broker, which aggregates the best path across Stellar DEXes (including Aquarius) for the best execution.",
        }),
      ]),
    ]),

    el("div", { class: "tl-swap__label-row" }, [
      el("label", { class: "tl-swap__label" }, [tx("swap.youSell", "You sell")]),
      sellBalEl,
    ]),
    el("div", { class: "tl-swap__row" }, [amountField, sellPill]),

    el("div", { class: "tl-swap__reverse-wrap" }, [reverseBtn]),

    el("label", { class: "tl-swap__label" }, [tx("swap.youReceive", "You receive (estimated)")]),
    el("div", { class: "tl-swap__row" }, [receiveEl, buyPill]),

    well,

    el("div", { class: "tl-swap__slip" }, [
      el("span", { class: "tl-swap__slip-label" }, [tx("swap.slippageShort", "Slippage")]),
      ...slipChips,
      customSlipWrap,
    ]),
    slipWarn,

    actionBtn,

    el("p", { class: "tl-swap__foot" }, [
      "Swaps are executed through ",
      el("strong", {}, ["Stellar Broker"]),
      " for best-route aggregation across Stellar DEXes.",
    ]),
  ]);

  void refreshBalance();
  updateButton();
  if (isCustomSelected && ui.customSlip) {
    customSlipInput.value = ui.customSlip;
  }

  return el("div", { class: "tl-swap__wrap" }, [card]);
}

// ── Asset pill helpers ─────────────────────────────────────────────────────────
function createPill(asset: SwapAsset, onClick: () => void): HTMLButtonElement {
  const pill = el("button", { class: "tl-swap__pill", type: "button" }) as HTMLButtonElement;
  on(pill, "click", onClick);
  updatePillContent(pill, asset);
  return pill;
}

function updatePillContent(pill: HTMLButtonElement, asset: SwapAsset): void {
  const children: Array<HTMLElement | string> = [];

  if (asset.icon) {
    const img = el("img", {
      class: "tl-swap__pill-logo",
      src: asset.icon,
      alt: "",
      loading: "lazy",
    }) as HTMLImageElement;
    img.addEventListener("error", () => {
      if (img.parentNode) {
        const avatar = el("span", { class: "tl-swap__pill-avatar" }, [asset.symbol.charAt(0)]);
        img.replaceWith(avatar);
      }
    });
    children.push(img);
  } else {
    children.push(el("span", { class: "tl-swap__pill-avatar" }, [asset.symbol.charAt(0)]));
  }

  children.push(el("span", { class: "tl-swap__pill-code" }, [asset.symbol]));

  pill.replaceChildren(...children);
}

// ── Searchable asset picker modal ──────────────────────────────────────────────
function openAssetPicker(
  assets: SwapAsset[],
  currentBrokerId: string,
  onSelect: (asset: SwapAsset) => void,
): void {
  const overlay = el("div", { class: "tl-swap__picker" });

  const searchInput = el("input", {
    class: "tl-swap__picker-search",
    type: "text",
    placeholder: "Search by code, name, domain, or contract ID",
    autofocus: "",
  }) as HTMLInputElement;

  const closeBtn = el("button", { class: "tl-swap__picker-close", type: "button" }, ["\u2715"]);

  const head = el("div", { class: "tl-swap__picker-head" }, [searchInput, closeBtn]);
  const listEl = el("div", { class: "tl-swap__picker-list" });
  const emptyEl = el("div", { class: "tl-swap__picker-empty", style: "display:none" }, [
    "No assets found",
  ]);

  overlay.append(head, listEl, emptyEl);

  let currentFilter = "";

  function renderList() {
    const q = currentFilter.toLowerCase().trim();
    let filtered: SwapAsset[];

    if (!q) {
      filtered = assets;
    } else {
      const queries = [q];
      if (/^[0-9a-f]{64}$/i.test(q)) {
        try {
          queries.push(hexToContractId(q).toLowerCase());
        } catch {}
      }
      filtered = assets.filter((a) =>
        queries.some(
          (query) =>
            a.symbol.toLowerCase().includes(query) ||
            a.name.toLowerCase().includes(query) ||
            a.domain.toLowerCase().includes(query) ||
            a.contractId.toLowerCase().includes(query),
        ),
      );
    }

    listEl.replaceChildren(
      ...filtered.map((a) =>
        createPickerItem(a, a.brokerId === currentBrokerId, () => {
          onSelect(a);
          close();
        }),
      ),
    );
    emptyEl.style.display = filtered.length === 0 ? "" : "none";
  }

  on(searchInput, "input", () => {
    currentFilter = searchInput.value;
    renderList();
  });

  on(closeBtn, "click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  function close() {
    overlay.remove();
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  const obs = new MutationObserver(() => {
    if (!overlay.isConnected) {
      document.removeEventListener("keydown", onKey);
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  renderList();
  document.body.appendChild(overlay);
}

function createPickerItem(
  asset: SwapAsset,
  isSelected: boolean,
  onClick: () => void,
): HTMLElement {
  const children: Array<HTMLElement | string> = [];

  if (asset.icon) {
    const img = el("img", {
      class: "tl-swap__picker-item-logo",
      src: asset.icon,
      alt: "",
      loading: "lazy",
    }) as HTMLImageElement;
    img.addEventListener("error", () => {
      if (img.parentNode) {
        const avatar = el("span", { class: "tl-swap__picker-item-avatar" }, [asset.symbol.charAt(0)]);
        img.replaceWith(avatar);
      }
    });
    children.push(img);
  } else {
    children.push(el("span", { class: "tl-swap__picker-item-avatar" }, [asset.symbol.charAt(0)]));
  }

  children.push(
    el("div", { class: "tl-swap__picker-item-info" }, [
      el("div", { class: "tl-swap__picker-item-code" }, [asset.symbol]),
      el("div", { class: "tl-swap__picker-item-name" }, [asset.name]),
      asset.domain ? el("div", { class: "tl-swap__picker-item-domain" }, [asset.domain]) : null,
    ]),
  );

  const item = el(
    "button",
    { class: `tl-swap__picker-item${isSelected ? " is-selected" : ""}`, type: "button" },
    children,
  );
  on(item, "click", onClick);
  return item;
}

// ── Quote-well row ──────────────────────────────────────────────────────────────
function qrow(label: string, tip: string, valueEl: HTMLElement, dim = false): HTMLElement {
  return el("div", { class: `tl-swap__qrow${dim ? " tl-swap__qrow--dim" : ""}` }, [
    el("span", { class: "tl-swap__qrow-k" }, [label, Tooltip({ text: tip })]),
    valueEl,
  ]);
}
