/*
 * money.js
 * Shared money helpers. Every total in the application must pass through these
 * functions so rounding and formatting stay consistent (AGENTS.md rule 3.15).
 *
 * Internationalised: the symbol, number of decimal places (0 for yen/CFA, 2 for
 * most, 3 for dinars), thousands grouping, decimal mark and symbol position
 * (prefix like $12 or suffix like 12 kr) are all configurable from settings, so
 * the POS reads correctly in any country. Defaults stay GH₵, 2 decimals, prefix,
 * comma grouping — so existing behaviour and tests are unchanged until a
 * currency is chosen.
 *
 * Loaded as a plain script; attaches to the global GCK namespace.
 */
(function (global) {
  "use strict";

  var fmt = {
    symbol: "GH₵",
    decimals: 2,
    position: "prefix",   // "prefix" (₵12) or "suffix" (12 €)
    group: ",",           // thousands separator ("" to disable)
    decimal: ".",         // decimal mark
    space: false          // space between symbol and number
  };

  /**
   * Round a monetary value to the currency's decimal places (default 2).
   * Uses Number.EPSILON to avoid floating-point surprises (e.g. 1.005).
   * Pass an explicit `decimals` to override (used internally).
   */
  function roundMoney(value, decimals) {
    var d = (decimals == null) ? fmt.decimals : decimals;
    var factor = Math.pow(10, d);
    var amount = Number(value);
    if (!isFinite(amount)) { amount = 0; }
    return Math.round((amount + Number.EPSILON) * factor) / factor;
  }

  function groupInteger(intStr) {
    if (!fmt.group) { return intStr; }
    return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, fmt.group);
  }

  /** Format just the number part with grouping + the currency's decimals. */
  function formatNumber(value) {
    var d = fmt.decimals;
    var amount = roundMoney(value, d);
    var negative = amount < 0;
    var fixed = Math.abs(amount).toFixed(d);
    var parts = fixed.split(".");
    var body = groupInteger(parts[0]) + (parts.length > 1 ? fmt.decimal + parts[1] : "");
    return (negative ? "-" : "") + body;
  }

  /**
   * Format a value as a display price, e.g. "GH₵42.00", "₦1,250", "12,50 €".
   */
  function formatMoney(value) {
    var num = formatNumber(value);
    var gap = fmt.space ? " " : "";
    return fmt.position === "suffix" ? (num + gap + fmt.symbol) : (fmt.symbol + gap + num);
  }

  /** Back-compat: set only the symbol. */
  function setCurrencySymbol(symbol) {
    if (typeof symbol === "string" && symbol.length > 0) { fmt.symbol = symbol; }
  }

  /** Set any of the currency format options (from stored settings). */
  function setCurrencyFormat(opts) {
    if (!opts || typeof opts !== "object") { return; }
    if (typeof opts.symbol === "string" && opts.symbol.length > 0) { fmt.symbol = opts.symbol; }
    if (typeof opts.decimals === "number" && opts.decimals >= 0 && opts.decimals <= 4) { fmt.decimals = Math.floor(opts.decimals); }
    if (opts.position === "prefix" || opts.position === "suffix") { fmt.position = opts.position; }
    if (typeof opts.group === "string") { fmt.group = opts.group; }
    if (typeof opts.decimal === "string" && opts.decimal.length > 0) { fmt.decimal = opts.decimal; }
    if (typeof opts.space === "boolean") { fmt.space = opts.space; }
  }

  function getCurrencySymbol() { return fmt.symbol; }
  function getCurrencyDecimals() { return fmt.decimals; }
  function getCurrencyFormat() { return { symbol: fmt.symbol, decimals: fmt.decimals, position: fmt.position, group: fmt.group, decimal: fmt.decimal, space: fmt.space }; }

  global.GCK = global.GCK || {};
  global.GCK.money = {
    roundMoney: roundMoney,
    formatMoney: formatMoney,
    formatNumber: formatNumber,
    setCurrencySymbol: setCurrencySymbol,
    setCurrencyFormat: setCurrencyFormat,
    getCurrencySymbol: getCurrencySymbol,
    getCurrencyDecimals: getCurrencyDecimals,
    getCurrencyFormat: getCurrencyFormat
  };
})(window);
