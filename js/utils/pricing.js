/*
 * pricing.js
 * Shared pricing calculations. This is business logic only: no DOM, no storage.
 * These are the single source of truth for money math so no feature branch
 * duplicates a total (AGENTS.md rules 4.3 and 4.4).
 *
 * Formulas come from PROJECT-SPECIFICATION.md section 6.4:
 *   meal unit total = base portion price + sum(extra price x extra quantity)
 *   line total      = meal unit total x meal quantity
 */
(function (global) {
  "use strict";

  var money = global.GCK.money;

  /**
   * Total charge for the selected extras.
   * @param {Array} extras - items shaped like { unitPrice, quantity }.
   */
  function calculateExtrasTotal(extras) {
    var total = 0;
    var list = Array.isArray(extras) ? extras : [];
    for (var i = 0; i < list.length; i++) {
      var unitPrice = Number(list[i].unitPrice) || 0;
      var quantity = Number(list[i].quantity) || 0;
      total += unitPrice * quantity;
    }
    return money.roundMoney(total);
  }

  /**
   * Unit total for one configured meal (before meal quantity).
   * Included proteins add nothing unless the option carries an additionalPrice
   * (AGENTS.md rule 3.6).
   * @param {number} basePortionPrice
   * @param {object} protein - { additionalPrice } or null.
   * @param {Array} extras - list of { unitPrice, quantity }.
   */
  function calculateConfiguredMealTotal(basePortionPrice, protein, extras) {
    var base = Number(basePortionPrice) || 0;
    var proteinCharge = protein ? Number(protein.additionalPrice) || 0 : 0;
    var extrasCharge = calculateExtrasTotal(extras);
    return money.roundMoney(base + proteinCharge + extrasCharge);
  }

  /**
   * Line total for any cart item.
   * @param {number} unitTotal - price for a single unit.
   * @param {number} quantity - whole-number quantity.
   */
  function calculateLineTotal(unitTotal, quantity) {
    var unit = Number(unitTotal) || 0;
    var qty = Number(quantity) || 0;
    return money.roundMoney(unit * qty);
  }

  /**
   * Subtotal across all cart items. Each item is expected to already carry a
   * lineTotal; if it does not, fall back to unitTotal x quantity.
   */
  function calculateCartSubtotal(cartItems) {
    var subtotal = 0;
    var list = Array.isArray(cartItems) ? cartItems : [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var line = item.lineTotal;
      if (typeof line !== "number") {
        line = calculateLineTotal(item.unitTotal || item.unitPrice, item.quantity);
      }
      subtotal += Number(line) || 0;
    }
    return money.roundMoney(subtotal);
  }

  /**
   * Final sale total. Version 1 keeps discount at zero but the field is kept so
   * receipts stay compatible with the data model (DATABASE-DESIGN.md section 10).
   */
  function calculateSaleTotal(subtotal, discount) {
    var sub = Number(subtotal) || 0;
    var disc = Number(discount) || 0;
    return money.roundMoney(sub - disc);
  }

  /**
   * Customer change: amount paid minus the sale total.
   * PROJECT-SPECIFICATION.md section 8.
   */
  function calculateChange(amountPaid, saleTotal) {
    var paid = Number(amountPaid) || 0;
    var total = Number(saleTotal) || 0;
    return money.roundMoney(paid - total);
  }

  /**
   * Keep only usable tax components: something with a name and a positive rate.
   * Inactive components (active === false) are dropped.
   */
  function activeTaxComponents(components) {
    var list = Array.isArray(components) ? components : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || c.active === false) { continue; }
      var rate = Number(c.rate) || 0;
      if (rate <= 0) { continue; }
      out.push({ name: String(c.name || "Tax"), rate: rate });
    }
    return out;
  }

  /**
   * Break a goods subtotal into its tax components.
   *
   * Two modes, matching how African VAT is quoted in practice:
   *   - exclusive: the subtotal is tax-free and each component is added on top
   *     (base = subtotal, tax = subtotal x rate).
   *   - inclusive: the subtotal already contains the tax, so the taxable base is
   *     backed out (base = subtotal / (1 + totalRate)) and the tax is the
   *     difference. Ghana and Gambia both allow VAT-inclusive shelf prices.
   *
   * Ghana's 2026 VAT (VAT 15% + NHIL 2.5% + GETFund 2.5%, all on the same base)
   * is expressed as three components; Gambia is a single 15% component.
   *
   * Per-component amounts are rounded and the tax total is their sum, so the
   * printed lines always add up to the tax charged.
   *
   * @param {number} subtotal - goods subtotal (delivery fees are not taxed).
   * @param {Array} components - [{ name, rate }] where rate is a percentage.
   * @param {boolean} inclusive - true if the subtotal already includes the tax.
   * @returns {{ base:number, taxTotal:number, inclusive:boolean, lines:Array }}
   */
  function calculateTax(subtotal, components, inclusive) {
    var sub = Number(subtotal) || 0;
    var list = activeTaxComponents(components);
    var totalRate = 0;
    for (var i = 0; i < list.length; i++) { totalRate += list[i].rate; }
    if (totalRate <= 0 || sub <= 0) {
      return { base: money.roundMoney(sub), taxTotal: 0, inclusive: !!inclusive, lines: [] };
    }
    // rawBase is the untaxed value; for inclusive prices it is backed out of the
    // tax-inclusive subtotal. The tax total is rounded from the combined rate so
    // it is exact (e.g. 20% of GH25 = GH5.00, never GH5.01), then split across
    // the components with the last one absorbing any 1-pesewa rounding remainder.
    var rawBase = inclusive ? (sub / (1 + totalRate / 100)) : sub;
    var taxTotal = money.roundMoney(rawBase * (totalRate / 100));
    var lines = [];
    var allocated = 0;
    for (var j = 0; j < list.length; j++) {
      var amount;
      if (j < list.length - 1) {
        amount = money.roundMoney(rawBase * (list[j].rate / 100));
        allocated = money.roundMoney(allocated + amount);
      } else {
        amount = money.roundMoney(taxTotal - allocated); // last line closes the total
      }
      lines.push({ name: list[j].name, rate: list[j].rate, amount: amount });
    }
    var finalBase = inclusive ? money.roundMoney(sub - taxTotal) : money.roundMoney(sub);
    return { base: finalBase, taxTotal: taxTotal, inclusive: !!inclusive, lines: lines };
  }

  global.GCK = global.GCK || {};
  global.GCK.pricing = {
    calculateExtrasTotal: calculateExtrasTotal,
    calculateConfiguredMealTotal: calculateConfiguredMealTotal,
    calculateLineTotal: calculateLineTotal,
    calculateCartSubtotal: calculateCartSubtotal,
    calculateSaleTotal: calculateSaleTotal,
    calculateChange: calculateChange,
    activeTaxComponents: activeTaxComponents,
    calculateTax: calculateTax
  };
})(window);
