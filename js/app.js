/*
 * app.js
 * The user-interface layer. It gates the POS behind a PIN login, renders the
 * signed-in user and role-based navigation, and renders the header, category
 * bar, product tiles, and cart.
 *
 * This file must stay free of business logic and must never touch localStorage
 * directly (AGENTS.md architecture + storage rules). It goes through:
 *   GCK.money       -> formatting and rounding
 *   GCK.pricing     -> totals
 *   GCK.validation  -> input and stock checks
 *   GCK.storage     -> the single storage service
 *   GCK.auth        -> login validation, session, access control
 *
 * Feature screens share the same storage, pricing, validation, and access
 * services so historical receipts and current catalogue data stay separate.
 */
(function (global) {
  "use strict";

  var money = global.GCK.money;
  var pricing = global.GCK.pricing;
  var validation = global.GCK.validation;
  var storage = global.GCK.storage;
  var auth = global.GCK.auth;
  var reports = global.GCK.reports;
  var reportPdf = global.GCK.reportPdf;
  var inventoryReport = global.GCK.inventoryReport;
  var inventoryReportPdf = global.GCK.inventoryReportPdf;
  var salesHistory = global.GCK.salesHistory;
  var backupService = global.GCK.backup;
  var reprint = global.GCK.receiptReprint;
  var posCatalog = global.GCK.posCatalog;

  // In-memory view of catalogue data, loaded once from storage.
  var state = {
    settings: null,
    categories: [],
    menuItems: [],
    portions: [],
    inventoryProducts: [],
    extras: [],
    cart: [],
    activeCategoryId: "all",
    serviceMode: "takeaway", // "takeaway" or "dinein"
    tables: [],              // dine-in: [{ id, name, active }]
    tableOrders: [],         // dine-in: open tabs [{ tableId, tableName, items, ... }]
    activeTableId: null      // dine-in: the table whose tab is loaded into the cart
  };

  var currentUser = null; // session snapshot { id, name, role } or null
  var pinBuffer = ""; // digits entered on the login pad
  var failedPinAttempts = 0; // consecutive wrong PIN entries
  var pinLockUntil = 0; // timestamp until which the pad is locked
  var MAX_PIN_ATTEMPTS = 5;
  var PIN_LOCK_MS = 30000;
  var IDLE_LOGOUT_MS = 15 * 60 * 1000; // auto-logout an unattended till
  var idleTimer = null;
  var loginTimer = null; // debounces server-mode login (see serverAttemptLogin)
  var tablesRefreshTimer = null; // polls open tabs while the Tables screen is open
  var activeNavKey = "pos"; // only the POS screen exists at this stage

  var elements = {};
  var toastTimer = null;

  // --- Small UI helpers ----------------------------------------------------

  function getElements() {
    // Login view
    elements.loginView = document.getElementById("login-view");

    // First-run setup wizard
    elements.setupView = document.getElementById("setup-view");
    elements.setupLicense = document.getElementById("setup-license");
    elements.setupBusinessName = document.getElementById("setup-business-name");
    elements.setupPin = document.getElementById("setup-pin");
    elements.setupPinConfirm = document.getElementById("setup-pin-confirm");
    elements.setupCurrencyCode = document.getElementById("setup-currency-code");
    elements.setupCurrencySymbol = document.getElementById("setup-currency-symbol");
    elements.setupCurrency = document.getElementById("setup-currency");
    elements.setupCountry = document.getElementById("setup-country");
    elements.setupPhone = document.getElementById("setup-phone");
    elements.setupAddress = document.getElementById("setup-address");
    elements.setupLogoPreview = document.getElementById("setup-logo-preview");
    elements.setupLogoFile = document.getElementById("setup-logo-file");
    elements.setupLogoChoose = document.getElementById("setup-logo-choose");
    elements.setupLogoRemove = document.getElementById("setup-logo-remove");
    elements.setupError = document.getElementById("setup-error");
    elements.trialBanner = document.getElementById("trial-banner");
    elements.licenseGate = document.getElementById("license-gate");
    elements.lgKey = document.getElementById("lg-key");
    elements.lgActivate = document.getElementById("lg-activate");
    elements.lgMove = document.getElementById("lg-move");
    elements.lgError = document.getElementById("lg-error");
    elements.sfLicenseStatus = document.getElementById("sf-license-status");
    elements.sfLicenseRow = document.getElementById("sf-license-row");
    elements.sfLicenseKey = document.getElementById("sf-license-key");
    elements.sfLicenseActivate = document.getElementById("sf-license-activate");
    elements.sfLicenseMove = document.getElementById("sf-license-move");
    elements.lgBuy = document.getElementById("lg-buy");
    elements.sfLicenseBuy = document.getElementById("sf-license-buy");
    elements.purchaseModal = document.getElementById("purchase-modal");
    elements.purchaseOverlay = document.getElementById("purchase-overlay");
    elements.purchaseClose = document.getElementById("purchase-close");
    elements.purchaseEmail = document.getElementById("purchase-email");
    elements.purchaseName = document.getElementById("purchase-name");
    elements.purchasePhone = document.getElementById("purchase-phone");
    elements.purchasePay = document.getElementById("purchase-pay");
    elements.purchaseCheck = document.getElementById("purchase-check");
    elements.purchaseStatus = document.getElementById("purchase-status");
    elements.purchaseError = document.getElementById("purchase-error");
    elements.setupSubmit = document.getElementById("setup-submit");
    // Currency labels driven from settings
    elements.pfPriceLabel = document.getElementById("pf-price-label");
    elements.checkoutAmountLabel = document.getElementById("checkout-amount-label");
    elements.loginLogo = document.getElementById("login-logo");
    elements.loginBusiness = document.getElementById("login-business");
    elements.pinDots = document.getElementById("pin-dots");
    elements.pinPad = document.getElementById("pin-pad");
    elements.loginError = document.getElementById("login-error");

    // POS view
    elements.posView = document.getElementById("pos-view");
    elements.headerLogo = document.getElementById("header-logo");
    elements.businessName = document.getElementById("business-name");
    elements.userName = document.getElementById("user-name");
    elements.userRole = document.getElementById("user-role");
    elements.appNav = document.getElementById("app-nav");
    elements.logoutButton = document.getElementById("logout-button");
    elements.categoryBar = document.getElementById("category-bar");
    elements.productSearch = document.getElementById("product-search");
    elements.productGrid = document.getElementById("product-grid");
    elements.cartItems = document.getElementById("cart-items");
    elements.cartEmpty = document.getElementById("cart-empty");
    elements.cartSubtotal = document.getElementById("cart-subtotal");
    elements.cartTotal = document.getElementById("cart-total");
    elements.cartCount = document.getElementById("cart-count");
    elements.checkoutButton = document.getElementById("checkout-button");
    elements.cart = document.getElementById("cart");
    elements.tablesView = document.getElementById("tables-view");
    elements.tablesGrid = document.getElementById("tables-grid");
    elements.cartTableBanner = document.getElementById("cart-table-banner");
    elements.cartTableName = document.getElementById("cart-table-name");
    elements.cartTableBack = document.getElementById("cart-table-back");
    elements.posCta = document.getElementById("pos-cta");
    elements.posCtaCount = document.getElementById("pos-cta-count");
    elements.posCtaTotal = document.getElementById("pos-cta-total");
    elements.posCtaCheckout = document.getElementById("pos-cta-checkout");
    elements.toast = document.getElementById("toast");

    // Checkout modal
    elements.checkoutModal = document.getElementById("checkout-modal");
    elements.checkoutOverlay = document.getElementById("checkout-overlay");
    elements.checkoutClose = document.getElementById("checkout-close");
    elements.checkoutTotal = document.getElementById("checkout-total");
    elements.checkoutDeliveryFee = document.getElementById("checkout-delivery-fee");
    elements.checkoutSubtotalRow = document.getElementById("checkout-subtotal-row");
    elements.checkoutSubtotalLabel = document.getElementById("checkout-subtotal-label");
    elements.checkoutSubtotal = document.getElementById("checkout-subtotal");
    elements.checkoutTaxRows = document.getElementById("checkout-tax-rows");
    elements.checkoutDeliveryRow = document.getElementById("checkout-delivery-row");
    elements.checkoutDeliveryDisplay = document.getElementById("checkout-delivery-display");
    elements.payCash = document.getElementById("pay-cash");
    elements.payMomo = document.getElementById("pay-momo");
    elements.cashFields = document.getElementById("cash-fields");
    elements.quickCash = document.getElementById("quick-cash");
    elements.momoFields = document.getElementById("momo-fields");
    elements.checkoutAmount = document.getElementById("checkout-amount");
    elements.checkoutChange = document.getElementById("checkout-change");
    elements.checkoutMomoRef = document.getElementById("checkout-momo-ref");
    elements.checkoutError = document.getElementById("checkout-error");
    elements.checkoutCancel = document.getElementById("checkout-cancel");
    elements.checkoutComplete = document.getElementById("checkout-complete");

    // Receipt modal
    elements.receiptModal = document.getElementById("receipt-modal");
    elements.receiptOverlay = document.getElementById("receipt-overlay");
    elements.receiptClose = document.getElementById("receipt-close");
    elements.receiptContent = document.getElementById("receipt-content");
    elements.receiptDone = document.getElementById("receipt-done");
    elements.receiptPrint = document.getElementById("receipt-print");

    // Reprint receipt modal
    elements.reprintButton = document.getElementById("reprint-button");
    elements.reprintModal = document.getElementById("reprint-modal");
    elements.reprintOverlay = document.getElementById("reprint-overlay");
    elements.reprintClose = document.getElementById("reprint-close");
    elements.reprintSearch = document.getElementById("reprint-search");
    elements.reprintError = document.getElementById("reprint-error");
    elements.reprintRecent = document.getElementById("reprint-recent");
    elements.reprintRecentList = document.getElementById("reprint-recent-list");
    elements.reprintCancel = document.getElementById("reprint-cancel");
    elements.reprintFind = document.getElementById("reprint-find");

    // Meal configuration modal
    elements.mealModal = document.getElementById("meal-modal");
    elements.modalOverlay = document.getElementById("modal-overlay");
    elements.modalImage = document.getElementById("modal-image");
    elements.modalMealName = document.getElementById("modal-meal-name");
    elements.modalClose = document.getElementById("modal-close");
    elements.modalPortions = document.getElementById("modal-portions");
    elements.modalIncludedSection = document.getElementById("modal-included-section");
    elements.modalIncluded = document.getElementById("modal-included");
    elements.modalProteinSection = document.getElementById("modal-protein-section");
    elements.modalProteins = document.getElementById("modal-proteins");
    elements.modalExtrasSection = document.getElementById("modal-extras-section");
    elements.modalExtras = document.getElementById("modal-extras");
    elements.modalTotal = document.getElementById("modal-total");
    elements.modalSizeHint = document.getElementById("modal-size-hint");
    elements.modalError = document.getElementById("modal-error");
    elements.modalCancel = document.getElementById("modal-cancel");
    elements.modalAdd = document.getElementById("modal-add");

    // POS main area (toggled against the management screen)
    elements.appMain = document.getElementById("app-main");

    // Product & inventory management screen
    elements.manageView = document.getElementById("manage-view");
    elements.manageTitle = document.getElementById("manage-title");
    elements.manageAdd = document.getElementById("manage-add");
    elements.manageClose = document.getElementById("manage-close");
    elements.manageCategories = document.getElementById("manage-categories");
    // Category editor modal
    elements.categoryModal = document.getElementById("category-modal");
    elements.categoryOverlay = document.getElementById("category-overlay");
    elements.categoryClose = document.getElementById("category-close");
    elements.categoryEditorList = document.getElementById("category-editor-list");
    elements.categoryAdd = document.getElementById("category-add");
    elements.categoryError = document.getElementById("category-error");
    elements.categoryCancel = document.getElementById("category-cancel");
    elements.categorySave = document.getElementById("category-save");
    elements.sfDineinEnabled = document.getElementById("sf-dinein-enabled");
    elements.sfTablesActions = document.getElementById("sf-tables-actions");
    elements.sfTableCount = document.getElementById("sf-table-count");
    elements.sfTablesCount = document.getElementById("sf-tables-count");
    elements.tablesGenerate = document.getElementById("tables-generate");
    elements.tablesManage = document.getElementById("tables-manage");
    elements.tablesModal = document.getElementById("tables-modal");
    elements.sfTaxEnabled = document.getElementById("sf-tax-enabled");
    elements.sfTaxActions = document.getElementById("sf-tax-actions");
    elements.sfTaxPreset = document.getElementById("sf-tax-preset");
    elements.sfTaxInclusive = document.getElementById("sf-tax-inclusive");
    elements.sfTaxComponents = document.getElementById("sf-tax-components");
    elements.sfTaxAdd = document.getElementById("sf-tax-add");
    elements.sfTaxSummary = document.getElementById("sf-tax-summary");
    elements.tablesOverlay = document.getElementById("tables-overlay");
    elements.tablesClose = document.getElementById("tables-close");
    elements.tablesEditorList = document.getElementById("tables-editor-list");
    elements.tablesAdd = document.getElementById("tables-add");
    elements.tablesError = document.getElementById("tables-error");
    elements.tablesCancel = document.getElementById("tables-cancel");
    elements.tablesSave = document.getElementById("tables-save");
    elements.manageHint = document.getElementById("manage-hint");
    elements.manageList = document.getElementById("manage-list");
    elements.inventoryPrintFormat = document.getElementById("inventory-print-format");
    elements.inventoryPrintSize = document.getElementById("inventory-print-size");
    elements.inventoryPrint = document.getElementById("inventory-print");
    elements.inventoryExportPdf = document.getElementById("inventory-export-pdf");
    elements.inventoryReport = document.getElementById("inventory-report");
    elements.inventoryReportLogo = document.getElementById("inventory-report-logo");
    elements.inventoryReportBusiness = document.getElementById("inventory-report-business");
    elements.inventoryReportPhone = document.getElementById("inventory-report-phone");
    elements.inventoryReportAddress = document.getElementById("inventory-report-address");
    elements.inventoryReportGenerated = document.getElementById("inventory-report-generated");
    elements.inventoryReportContext = document.getElementById("inventory-report-context");
    elements.inventoryTotalProducts = document.getElementById("inventory-total-products");
    elements.inventoryTotalUnits = document.getElementById("inventory-total-units");
    elements.inventoryLowCount = document.getElementById("inventory-low-count");
    elements.inventoryOutCount = document.getElementById("inventory-out-count");
    elements.inventoryReportSearch = document.getElementById("inventory-report-search");
    elements.inventoryReportFilters = document.getElementById("inventory-report-filters");
    elements.inventoryReportTable = document.getElementById("inventory-report-table");

    elements.usersView = document.getElementById("users-view");
    elements.userList = document.getElementById("user-list");
    elements.userAdd = document.getElementById("user-add");
    elements.userModal = document.getElementById("user-modal");
    elements.userOverlay = document.getElementById("user-overlay");
    elements.userModalTitle = document.getElementById("user-modal-title");
    elements.userClose = document.getElementById("user-close");
    elements.userCancel = document.getElementById("user-cancel");
    elements.userSave = document.getElementById("user-save");
    elements.ufName = document.getElementById("uf-name");
    elements.ufPin = document.getElementById("uf-pin");
    elements.ufPinNote = document.getElementById("uf-pin-note");
    elements.ufRole = document.getElementById("uf-role");
    elements.ufActive = document.getElementById("uf-active");
    elements.userError = document.getElementById("user-error");

    elements.settingsView = document.getElementById("settings-view");
    elements.settingsForm = document.getElementById("settings-form");
    elements.sfBusinessName = document.getElementById("sf-business-name");
    elements.sfShortName = document.getElementById("sf-short-name");
    elements.sfLogoPreview = document.getElementById("sf-logo-preview");
    elements.sfLogoFile = document.getElementById("sf-logo-file");
    elements.sfLogoChoose = document.getElementById("sf-logo-choose");
    elements.sfLogoRemove = document.getElementById("sf-logo-remove");
    elements.sfPhone = document.getElementById("sf-phone");
    elements.sfAddress = document.getElementById("sf-address");
    elements.sfCurrencyCode = document.getElementById("sf-currency-code");
    elements.sfCurrencySymbol = document.getElementById("sf-currency-symbol");
    elements.sfCurrency = document.getElementById("sf-currency");
    elements.sfCountry = document.getElementById("sf-country");
    elements.sfReceiptPrefix = document.getElementById("sf-receipt-prefix");
    elements.sfReceiptFooter = document.getElementById("sf-receipt-footer");
    elements.sfReceiptExtraInfo = document.getElementById("sf-receipt-extra-info");
    elements.sfReceiptPaper = document.getElementById("sf-receipt-paper");
    elements.sfTheme = document.getElementById("sf-theme");
    elements.settingsError = document.getElementById("settings-error");
    elements.backupExport = document.getElementById("backup-export");
    elements.backupFile = document.getElementById("backup-file");
    elements.backupChoose = document.getElementById("backup-choose");
    elements.backupRestore = document.getElementById("backup-restore");
    elements.backupError = document.getElementById("backup-error");
    elements.backupPreview = document.getElementById("backup-preview");
    elements.backupBusiness = document.getElementById("backup-business");
    elements.backupDate = document.getElementById("backup-date");
    elements.backupUsers = document.getElementById("backup-users");
    elements.backupProducts = document.getElementById("backup-products");
    elements.backupSales = document.getElementById("backup-sales");
    elements.backupInventory = document.getElementById("backup-inventory");

    elements.reportsView = document.getElementById("reports-view");
    elements.reportsFromDate = document.getElementById("reports-from-date");
    elements.reportsToDate = document.getElementById("reports-to-date");
    elements.reportsFromNative = document.getElementById("reports-from-native");
    elements.reportsToNative = document.getElementById("reports-to-native");
    elements.reportsFromCalendar = document.getElementById("reports-from-calendar");
    elements.reportsToCalendar = document.getElementById("reports-to-calendar");
    elements.reportsApply = document.getElementById("reports-apply");
    elements.reportsPrint = document.getElementById("reports-print");
    elements.reportsExportPdf = document.getElementById("reports-export-pdf");
    elements.reportsPrintSize = document.getElementById("reports-print-size");
    elements.reportsError = document.getElementById("reports-error");
    elements.reportsPrintLogo = document.getElementById("reports-print-logo");
    elements.reportsBusinessName = document.getElementById("reports-business-name");
    elements.reportsBusinessPhone = document.getElementById("reports-business-phone");
    elements.reportsBusinessAddress = document.getElementById("reports-business-address");
    elements.reportsPeriodTitle = document.getElementById("reports-period-title");
    elements.reportsGenerated = document.getElementById("reports-generated");
    elements.reportsRevenue = document.getElementById("reports-revenue");
    elements.reportsCount = document.getElementById("reports-count");
    elements.reportsCash = document.getElementById("reports-cash");
    elements.reportsMomo = document.getElementById("reports-momo");
    elements.reportsBestSeller = document.getElementById("reports-best-seller");
    elements.reportsProducts = document.getElementById("reports-products");
    elements.reportsLowStock = document.getElementById("reports-low-stock");

    elements.taxView = document.getElementById("tax-view");
    elements.taxFromDate = document.getElementById("tax-from-date");
    elements.taxToDate = document.getElementById("tax-to-date");
    elements.taxFromNative = document.getElementById("tax-from-native");
    elements.taxToNative = document.getElementById("tax-to-native");
    elements.taxApply = document.getElementById("tax-apply");
    elements.taxPrint = document.getElementById("tax-print");
    elements.taxError = document.getElementById("tax-error");
    elements.taxDisabledNote = document.getElementById("tax-disabled-note");
    elements.taxPeriodTitle = document.getElementById("tax-period-title");
    elements.taxGenerated = document.getElementById("tax-generated");
    elements.taxBusinessName = document.getElementById("tax-business-name");
    elements.taxReportGross = document.getElementById("tax-report-gross");
    elements.taxReportBase = document.getElementById("tax-report-base");
    elements.taxReportTotal = document.getElementById("tax-report-total");
    elements.taxReportCount = document.getElementById("tax-report-count");
    elements.taxReportMode = document.getElementById("tax-report-mode");
    elements.taxReportBody = document.getElementById("tax-report-body");
    elements.taxReportEmpty = document.getElementById("tax-report-empty");

    elements.salesHistoryView = document.getElementById("sales-history-view");
    elements.salesHistorySearch = document.getElementById("sales-history-search");
    elements.salesHistoryFrom = document.getElementById("sales-history-from");
    elements.salesHistoryTo = document.getElementById("sales-history-to");
    elements.salesHistoryFromNative = document.getElementById("sales-history-from-native");
    elements.salesHistoryToNative = document.getElementById("sales-history-to-native");
    elements.salesHistoryFromCalendar = document.getElementById("sales-history-from-calendar");
    elements.salesHistoryToCalendar = document.getElementById("sales-history-to-calendar");
    elements.salesHistoryPayment = document.getElementById("sales-history-payment");
    elements.salesHistoryCashier = document.getElementById("sales-history-cashier");
    elements.salesHistoryReset = document.getElementById("sales-history-reset");
    elements.salesHistoryError = document.getElementById("sales-history-error");
    elements.salesHistoryCount = document.getElementById("sales-history-count");
    elements.salesHistoryTotal = document.getElementById("sales-history-total");
    elements.salesHistoryBody = document.getElementById("sales-history-body");
    elements.salesHistoryEmpty = document.getElementById("sales-history-empty");
    elements.salesHistoryPrevious = document.getElementById("sales-history-previous");
    elements.salesHistoryNext = document.getElementById("sales-history-next");
    elements.salesHistoryPage = document.getElementById("sales-history-page");

    // Product form modal
    elements.productModal = document.getElementById("product-modal");
    elements.productOverlay = document.getElementById("product-overlay");
    elements.productClose = document.getElementById("product-close");
    elements.productModalTitle = document.getElementById("product-modal-title");
    elements.pfName = document.getElementById("pf-name");
    elements.pfCategory = document.getElementById("pf-category");
    elements.pfType = document.getElementById("pf-type");
    elements.pfMealNote = document.getElementById("pf-meal-note");
    elements.pfPriceField = document.getElementById("pf-price-field");
    elements.pfPrice = document.getElementById("pf-price");
    elements.pfTrackField = document.getElementById("pf-track-field");
    elements.pfTrack = document.getElementById("pf-track");
    elements.pfStockField = document.getElementById("pf-stock-field");
    elements.pfStock = document.getElementById("pf-stock");
    elements.pfLowField = document.getElementById("pf-low-field");
    elements.pfLow = document.getElementById("pf-low");
    elements.pfActive = document.getElementById("pf-active");
    elements.pfPreview = document.getElementById("pf-preview");
    elements.pfFile = document.getElementById("pf-file");
    elements.pfChoose = document.getElementById("pf-choose");
    elements.pfRemove = document.getElementById("pf-remove");
    elements.pfError = document.getElementById("pf-error");
    elements.pfCancel = document.getElementById("pf-cancel");
    elements.pfSave = document.getElementById("pf-save");

    // Menu editor: packages (portions) + allowed extras (meals only)
    elements.pfPackagesSection = document.getElementById("pf-packages-section");
    elements.pfPackagesList = document.getElementById("pf-packages-list");
    elements.pfAddPackage = document.getElementById("pf-add-package");
    elements.pfExtrasSection = document.getElementById("pf-extras-section");
    elements.pfExtrasList = document.getElementById("pf-extras-list");
    elements.pfManageExtras = document.getElementById("pf-manage-extras");

    // Extras library modal
    elements.extrasModal = document.getElementById("extras-modal");
    elements.extrasOverlay = document.getElementById("extras-overlay");
    elements.extrasClose = document.getElementById("extras-close");
    elements.extrasEditorList = document.getElementById("extras-editor-list");
    elements.extrasAdd = document.getElementById("extras-add");
    elements.extrasError = document.getElementById("extras-error");
    elements.extrasCancel = document.getElementById("extras-cancel");
    elements.extrasSave = document.getElementById("extras-save");
  }

  /** Show a short, clear message (UI-GUIDELINES.md section 16). */
  function showToast(message) {
    elements.toast.textContent = message;
    elements.toast.hidden = false;
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(function () {
      elements.toast.hidden = true;
    }, 2500);
  }

  /** Create a unique id for a cart line (DATABASE-DESIGN.md section 17). */
  function createId(prefix) {
    return prefix + "-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
  }

  // --- Data loading --------------------------------------------------------

  function loadState() {
    state.settings = storage.getSettings();
    state.categories = storage.getCategories();
    state.menuItems = storage.getMenuItems();
    state.portions = storage.getPortions();
    state.inventoryProducts = storage.getInventoryProducts();
    state.extras = storage.getExtras();
    state.cart = storage.getCurrentCart();
    state.serviceMode = (state.settings && state.settings.serviceMode === "dinein") ? "dinein" : "takeaway";
    state.tables = storage.getTables();
    state.tableOrders = storage.getTableOrders();

    applyCurrency(state.settings);
  }

  // Apply the full currency format (symbol + decimals + position) from settings.
  // Older installs only stored a symbol; we fill decimals/position from the
  // currency code where we know it, else sensible defaults (2 dp, prefix).
  function applyCurrency(s) {
    s = s || {};
    var symbol = s.currencySymbol || money.getCurrencySymbol();
    var decimals = (typeof s.currencyDecimals === "number") ? s.currencyDecimals : null;
    var position = s.currencyPosition || null;
    if ((decimals === null || position === null) && global.GCK.findCurrency) {
      var c = global.GCK.findCurrency(s.currencyCode);
      if (c) {
        if (decimals === null) { decimals = c.decimals; }
        if (position === null) { position = c.position || "prefix"; }
      }
    }
    var pos = position || "prefix";
    money.setCurrencyFormat({ symbol: symbol, decimals: (decimals === null ? 2 : decimals), position: pos, space: pos === "suffix" });
  }

  // Fill the currency + country <select>s and keep the code/symbol inputs in
  // sync. Picking a currency fills code + symbol; "Custom" lets the operator
  // type any symbol. Called once at start-up.
  function initLocaleSelectors() {
    var currencies = (global.GCK.currencies || []);
    var countries = (global.GCK.countries || []);
    function fillCurrency(sel) {
      if (!sel || sel.options.length) { return; }
      sel.appendChild(new Option("Select currency…", ""));
      currencies.forEach(function (c) { sel.appendChild(new Option(c.code + " — " + c.name + " (" + c.symbol + ")", c.code)); });
      sel.appendChild(new Option("Custom…", "__custom"));
    }
    function fillCountry(sel) {
      if (!sel || sel.options.length) { return; }
      sel.appendChild(new Option("Select country…", ""));
      countries.forEach(function (c) { sel.appendChild(new Option(c.name, c.code)); });
    }
    function bindCurrency(sel, codeInput, symbolInput) {
      if (!sel) { return; }
      sel.addEventListener("change", function () {
        if (sel.value === "__custom" || sel.value === "") {
          if (symbolInput) { symbolInput.focus(); }
          return;
        }
        var c = global.GCK.findCurrency(sel.value);
        if (c) {
          if (codeInput) { codeInput.value = c.code; }
          if (symbolInput) { symbolInput.value = c.symbol; }
        }
      });
    }
    fillCurrency(elements.setupCurrency); fillCurrency(elements.sfCurrency);
    fillCountry(elements.setupCountry); fillCountry(elements.sfCountry);
    bindCurrency(elements.setupCurrency, elements.setupCurrencyCode, elements.setupCurrencySymbol);
    bindCurrency(elements.sfCurrency, elements.sfCurrencyCode, elements.sfCurrencySymbol);
  }

  // Derive the decimals/position/countryCode to store, from a currency code and
  // the chosen country select.
  function localeFieldsFor(currencyCode, countrySelect) {
    var c = global.GCK.findCurrency && global.GCK.findCurrency(currencyCode);
    return {
      currencyDecimals: c ? c.decimals : 2,
      currencyPosition: c ? (c.position || "prefix") : "prefix",
      countryCode: (countrySelect && countrySelect.value) || ""
    };
  }

  // Point the currency + country <select>s at the stored settings (used when
  // opening Settings). An unlisted currency shows as "Custom".
  function syncLocaleSelects(currencySel, countrySel, settings) {
    settings = settings || {};
    if (currencySel) {
      var known = global.GCK.findCurrency && global.GCK.findCurrency(settings.currencyCode);
      currencySel.value = known ? known.code : (settings.currencyCode ? "__custom" : "");
    }
    if (countrySel) { countrySel.value = settings.countryCode || ""; }
  }

  // --- Dine-in helpers -----------------------------------------------------

  function isDineIn() { return state.serviceMode === "dinein"; }

  function findTableOrder(tableId) {
    for (var i = 0; i < state.tableOrders.length; i++) {
      if (state.tableOrders[i].tableId === tableId) { return state.tableOrders[i]; }
    }
    return null;
  }

  function tableName(tableId) {
    for (var i = 0; i < state.tables.length; i++) {
      if (state.tables[i].id === tableId) { return state.tables[i].name; }
    }
    return "Table";
  }

  function cartTotalOf(items) {
    return (items || []).reduce(function (sum, item) { return sum + Number(item.lineTotal || 0); }, 0);
  }

  /**
   * Persist the current cart. In dine-in with an open table it is the table's
   * running tab (mirrored across devices); otherwise the per-device cart.
   */
  function persistCart() {
    if (isDineIn() && state.activeTableId) {
      var order = findTableOrder(state.activeTableId);
      if (validation.isCartEmpty(state.cart)) {
        // An emptied tab is removed so the table shows as free again.
        state.tableOrders = state.tableOrders.filter(function (o) { return o.tableId !== state.activeTableId; });
      } else if (order) {
        order.items = state.cart;
        order.updatedAt = new Date().toISOString();
      } else {
        state.tableOrders.push({
          tableId: state.activeTableId,
          tableName: tableName(state.activeTableId),
          items: state.cart,
          openedAt: new Date().toISOString(),
          openedBy: currentUser ? currentUser.name : "",
          updatedAt: new Date().toISOString()
        });
      }
      storage.saveTableOrders(state.tableOrders);
    } else {
      storage.saveCurrentCart(state.cart);
    }
  }

  /** Render the business name and logo (login + header) from settings only. */
  function applyBranding() {
    var settings = state.settings || {};
    var name = settings.businessName || "";
    elements.businessName.textContent = name;
    elements.loginBusiness.textContent = name;
    document.title = (name ? name + " · " : "") + "Point of Sale";
    renderLogo(elements.headerLogo, settings);
    renderLogo(elements.loginLogo, settings);
    applyTheme(settings.theme);
    applyCurrencyLabels();
  }

  // Colour theme: sets a data-theme attribute the stylesheet keys off. Unknown
  // or "warm" leaves the default (Kitchen Warm) tokens in place.
  var THEMES = { warm: 1, green: 1, slate: 1 };
  function applyTheme(theme) {
    var name = THEMES[theme] ? theme : "warm";
    if (name === "warm") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", name);
    }
  }

  /** Put the settings currency symbol into static labels/placeholders so no
   *  currency is hard-coded in the markup. */
  function applyCurrencyLabels() {
    var symbol = (state.settings && state.settings.currencySymbol) || money.getCurrencySymbol() || "";
    if (elements.pfPriceLabel) {
      elements.pfPriceLabel.textContent = symbol ? "Selling price (" + symbol + ")" : "Selling price";
    }
    if (elements.checkoutAmountLabel) {
      elements.checkoutAmountLabel.textContent = symbol ? "Amount received (" + symbol + ")" : "Amount received";
    }
    var zero = money.formatMoney(0);
    ["cart-subtotal", "cart-total", "modal-total", "checkout-total", "checkout-change",
     "reports-revenue", "reports-cash", "reports-momo", "sales-history-total"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.textContent = zero; }
    });
  }

  /**
   * Fill a brand-logo slot from settings: the logo image when set, otherwise a
   * short-name wordmark. Leaves the slot empty (hidden) if neither is available.
   */
  function renderLogo(element, settings) {
    if (!element) {
      return;
    }
    element.innerHTML = "";
    if (settings.logo) {
      var img = document.createElement("img");
      img.src = settings.logo;
      img.alt = (settings.businessName || "Business") + " logo";
      img.addEventListener("error", function () {
        element.textContent = settings.shortName || "";
      });
      element.appendChild(img);
    } else {
      element.textContent = settings.shortName || "";
    }
  }

  // --- Login (PIN pad) -----------------------------------------------------

  function bindAuthEvents() {
    // One delegated handler for the whole pad (event delegation, no per-key wiring).
    elements.pinPad.addEventListener("click", function (event) {
      var button = event.target.closest("button");
      if (!button) {
        return;
      }
      if (button.getAttribute("data-key")) {
        pressDigit(button.getAttribute("data-key"));
      } else if (button.getAttribute("data-action") === "clear") {
        clearPin();
      } else if (button.getAttribute("data-action") === "back") {
        backspacePin();
      }
    });

    elements.logoutButton.addEventListener("click", handleLogout);
  }

  // Cancel, Close, overlay click and Escape all dismiss the modal without
  // touching the cart. Only "Add to Cart" changes the cart.
  function bindModalEvents() {
    elements.modalAdd.addEventListener("click", addConfiguredMealToCart);
    elements.modalCancel.addEventListener("click", closeMealModal);
    elements.modalClose.addEventListener("click", closeMealModal);
    elements.modalOverlay.addEventListener("click", closeMealModal);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.mealModal.hidden) {
        closeMealModal();
      }
    });
  }

  function pinLockRemainingMs() {
    return Math.max(0, pinLockUntil - Date.now());
  }

  function pressDigit(digit) {
    if (pinLockRemainingMs() > 0) {
      setLoginError("Too many attempts. Try again in " + Math.ceil(pinLockRemainingMs() / 1000) + "s.");
      return;
    }
    if (pinBuffer.length >= auth.MAX_PIN_LENGTH) {
      return; // enforce the 6-digit maximum
    }
    pinBuffer += digit;
    setLoginError("");
    renderPinDots();
    attemptLogin();
  }

  function clearPin() {
    pinBuffer = "";
    setLoginError("");
    renderPinDots();
  }

  function backspacePin() {
    pinBuffer = pinBuffer.slice(0, -1);
    setLoginError("");
    renderPinDots();
  }

  /**
   * Render the masked PIN dots. At rest we show MIN_PIN_LENGTH dots (the usual
   * 4-digit PIN) rather than the 6-digit maximum, so the pad is not padded with
   * misleading empty circles. The row grows if a longer PIN is entered, up to
   * the maximum.
   */
  function renderPinDots() {
    elements.pinDots.innerHTML = "";
    var dotsToShow = Math.max(auth.MIN_PIN_LENGTH, pinBuffer.length);
    if (dotsToShow > auth.MAX_PIN_LENGTH) {
      dotsToShow = auth.MAX_PIN_LENGTH;
    }
    for (var i = 0; i < dotsToShow; i++) {
      var dot = document.createElement("span");
      dot.className = "pin-dot" + (i < pinBuffer.length ? " pin-dot--filled" : "");
      elements.pinDots.appendChild(dot);
    }
  }

  function setLoginError(message) {
    elements.loginError.textContent = message;
  }

  /**
   * Try to sign in with the digits entered so far. Because PINs are fixed-length
   * there is no separate Enter key: a correct PIN signs in as soon as it matches,
   * and a full-length wrong PIN shows an error and resets.
   */
  function attemptLogin() {
    // Server mode verifies the PIN against the server (hashed); local mode keeps
    // the instant per-digit local check.
    if (global.GCK.data && global.GCK.data.isServerMode()) {
      serverAttemptLogin();
      return;
    }
    var result = auth.login(pinBuffer); // persists the session only on success
    if (result.valid) {
      failedPinAttempts = 0;
      pinLockUntil = 0;
      currentUser = result.user;
      clearPin();
      showPos();
      showToast("Welcome, " + currentUser.name + ".");
    } else if (pinBuffer.length >= auth.MAX_PIN_LENGTH) {
      pinBuffer = "";
      renderPinDots();
      failedPinAttempts += 1;
      // After repeated wrong PINs, lock the pad briefly to slow guessing.
      if (failedPinAttempts >= MAX_PIN_ATTEMPTS) {
        failedPinAttempts = 0;
        pinLockUntil = Date.now() + PIN_LOCK_MS;
        setLoginError("Too many attempts. Locked for " + (PIN_LOCK_MS / 1000) + " seconds.");
      } else {
        setLoginError(result.message);
      }
    }
  }

  // Server-mode login. PINs are 4–6 digits, so instead of a network call per
  // keystroke, debounce: submit once the user pauses (or at the 6-digit max), so
  // a partial PIN is not sent — and counted as a failed attempt — mid-entry.
  function serverAttemptLogin() {
    if (loginTimer) { global.clearTimeout(loginTimer); loginTimer = null; }
    if (pinBuffer.length < auth.MIN_PIN_LENGTH) { return; }
    function submit() {
      loginTimer = null;
      global.GCK.data.login(pinBuffer).then(function (res) {
        if (res.ok) {
          failedPinAttempts = 0;
          pinLockUntil = 0;
          currentUser = res.user;
          storage.saveSession(res.user);
          clearPin();
          showPos();
          showToast("Welcome, " + currentUser.name + ".");
        } else {
          pinBuffer = "";
          renderPinDots();
          if (res.locked) {
            pinLockUntil = Date.now() + PIN_LOCK_MS;
            setLoginError("Too many attempts. Locked for " + (PIN_LOCK_MS / 1000) + " seconds.");
          } else {
            setLoginError(res.message || "Incorrect PIN. Try again.");
          }
        }
      });
    }
    if (pinBuffer.length >= auth.MAX_PIN_LENGTH) { submit(); }
    else { loginTimer = global.setTimeout(submit, 450); }
  }

  function handleLogout() {
    auth.logout();
    if (global.GCK.data && global.GCK.data.logout) { global.GCK.data.logout(); }
    currentUser = null;
    resetIdleTimer(); // clears the pending timer now that no one is signed in
    showLogin();
  }

  /**
   * Auto-logout after a period of no activity, so an unattended till does not
   * stay open. The cart persists in storage, so no in-progress sale is lost.
   */
  function resetIdleTimer() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (!currentUser) { return; }
    idleTimer = setTimeout(function () {
      if (currentUser) {
        handleLogout();
        showToast("Signed out after 15 minutes of inactivity.");
      }
    }, IDLE_LOGOUT_MS);
  }

  // --- View switching ------------------------------------------------------

  function showPos() {
    elements.loginView.hidden = true;
    elements.posView.hidden = false;
    renderUserArea();
    showSection(defaultNavKeyFor(currentUser));
    syncHeaderHeight();
    resetIdleTimer();
  }

  /** Measure the header so the desktop cart sidebar sits just below it. */
  function syncHeaderHeight() {
    var header = document.querySelector(".app-header");
    if (header && elements.posView && header.offsetHeight > 0) {
      elements.posView.style.setProperty("--header-height", header.offsetHeight + "px");
    }
  }

  /** The section a role lands on: its first accessible, mode-appropriate nav item. */
  function defaultNavKeyFor(user) {
    var keys = navKeysFor(user);
    return keys.length ? keys[0] : "pos";
  }

  // Nav keys a user can see. "Tables" only shows in dine-in. POS shows in both
  // modes — in dine-in it doubles as the over-the-counter / takeaway sale.
  function navKeysFor(user) {
    var nav = user ? auth.getAccessibleNav(user.role) : [];
    return nav.map(function (item) { return item.key; }).filter(function (key) {
      return key !== "tables" || isDineIn();
    });
  }

  /**
   * Switch the visible section. POS shows the sales grid + cart; Products and
   * Inventory show the management screen; each other key owns one page view.
   */
  function showSection(key) {
    if (!currentUser || !auth.canAccess(currentUser.role, key)) {
      showToast("You do not have access to that section.");
      key = isDineIn() ? "tables" : "pos";
    }
    activeNavKey = key;
    var isPos = (key === "pos");
    var isTables = (key === "tables");
    var isManage = (key === "products" || key === "inventory");
    // The desktop cart sidebar's width is only reserved on the POS screen.
    elements.posView.setAttribute("data-cart", isPos ? "on" : "off");
    elements.categoryBar.hidden = !isPos;
    elements.appMain.hidden = !isPos;
    elements.tablesView.hidden = !isTables;
    elements.manageView.hidden = !isManage;
    elements.usersView.hidden = key !== "users";
    elements.settingsView.hidden = key !== "settings";
    elements.reportsView.hidden = key !== "reports";
    elements.taxView.hidden = key !== "tax";
    elements.salesHistoryView.hidden = key !== "sales-history";
    // Live-refresh the Tables screen (server mode) so other devices' open tabs
    // appear within a few seconds; stop polling when leaving it.
    if (isTables && global.GCK.data && global.GCK.data.isServerMode()) {
      startTablesPoll();
    } else {
      stopTablesPoll();
    }

    if (isTables) {
      renderTables();
    } else if (isManage) {
      renderManageScreen(key);
    } else if (key === "users") {
      renderUsers();
    } else if (key === "settings") {
      renderSettings();
    } else if (key === "reports") {
      renderReports();
    } else if (key === "tax") {
      renderTaxReport();
    } else if (key === "sales-history") {
      renderSalesHistory();
    }
    renderNav();
  }

  // --- Dine-in: tables screen ---------------------------------------------

  function renderTables() {
    state.tables = storage.getTables();
    state.tableOrders = storage.getTableOrders();
    elements.tablesGrid.innerHTML = "";
    var active = state.tables.filter(function (t) { return t.active !== false; });
    if (active.length === 0) {
      var empty = document.createElement("p");
      empty.className = "tables-view__empty";
      empty.textContent = "No tables yet. An admin can add tables in Settings.";
      elements.tablesGrid.appendChild(empty);
      return;
    }
    active.forEach(function (table) {
      var order = findTableOrder(table.id);
      var occupied = !!order;
      var card = document.createElement("button");
      card.type = "button";
      card.className = "table-card" + (occupied ? " table-card--open" : "");
      // The inner "top" is the table surface; CSS draws chairs around it.
      var top = document.createElement("span");
      top.className = "table-card__top";
      var name = document.createElement("span");
      name.className = "table-card__name";
      name.textContent = table.name;
      var status = document.createElement("span");
      status.className = "table-card__status";
      status.textContent = occupied ? money.formatMoney(cartTotalOf(order.items)) : "Free";
      top.appendChild(name);
      top.appendChild(status);
      card.appendChild(top);
      card.addEventListener("click", function () { openTable(table.id); });
      elements.tablesGrid.appendChild(card);
    });
  }

  function openTable(tableId) {
    state.activeTableId = tableId;
    var order = findTableOrder(tableId);
    state.cart = order ? JSON.parse(JSON.stringify(order.items)) : [];
    showSection("pos");
    renderProducts();
    renderCart();
    showToast("Opened " + tableName(tableId) + ".");
  }

  // Leave the table without settling; its tab stays open on the server.
  function backToTables() {
    state.activeTableId = null;
    state.cart = [];
    renderCart();
    showSection("tables");
  }

  // POS as an over-the-counter / takeaway sale: no table, the per-device cart.
  function openCounterSale() {
    state.activeTableId = null;
    state.cart = storage.getCurrentCart();
    showSection("pos");
    renderProducts();
    renderCart();
  }

  function startTablesPoll() {
    if (tablesRefreshTimer) { return; }
    tablesRefreshTimer = global.setInterval(function () {
      global.GCK.data.refresh().then(function () {
        if (activeNavKey === "tables") { renderTables(); }
      });
    }, 5000);
  }
  function stopTablesPoll() {
    if (tablesRefreshTimer) { global.clearInterval(tablesRefreshTimer); tablesRefreshTimer = null; }
  }

  function showLogin() {
    elements.setupView.hidden = true;
    elements.posView.hidden = true;
    elements.loginView.hidden = false;
    // Refresh the brand mark so a configured logo shows on the login screen
    // (not just the short-name initials), including after a logo is added and
    // the user logs out mid-session.
    renderLogo(elements.loginLogo, state.settings || {});
    if (elements.loginBusiness) {
      elements.loginBusiness.textContent = (state.settings && state.settings.businessName) || "";
    }
    clearPin();
  }

  // --- Licensing / free trial ---------------------------------------------

  // Where this install stands: fully licensed (a valid key was entered), on a
  // 30-day trial, that trial expired, or unknown (pre-setup / legacy install).
  function currentLicenseState() {
    // Desktop/server mode: the server's signed anchor is authoritative and can't
    // be reset by editing local data. Fall back to "licensed" only when the
    // status is genuinely unknown, so we never lock a paying customer out.
    var data = global.GCK.data;
    if (data && data.isServerMode && data.isServerMode()) {
      var info = data.getLicense && data.getLicense();
      if (info && info.status) {
        return { status: info.status, daysLeft: info.daysLeft, tampered: !!info.tampered,
          licensedTo: info.licensedTo || null, edition: info.edition || null, lifetime: !!info.lifetime };
      }
      return { status: "licensed" };
    }
    // Local/browser mode: trial state lives in settings (softer, but this is not
    // the packaged product — the desktop app enforces it on the server).
    var s = state.settings || storage.getSettings() || {};
    var lic = global.GCK.license;
    if (!lic) { return { status: "licensed" }; }
    if (s.licenseKey && lic.isValid(s.licenseKey)) { return { status: "licensed" }; }
    if (s.trialStartedAt) {
      var t = lic.trialInfo(s.trialStartedAt, new Date().toISOString(), s.licenseLastSeen);
      return { status: t.expired ? "expired" : "trial", daysLeft: t.daysLeft, tampered: t.tampered };
    }
    return { status: "none" };
  }

  // Unified activation: server mode validates + stores the key server-side;
  // local mode writes it to settings. Resolves to { ok, message } so callers
  // can tell "wrong key" apart from "couldn't reach the server".
  function activateLicense(key) {
    var data = global.GCK.data;
    if (data && data.isServerMode && data.isServerMode() && data.activate) {
      return data.activate(key); // already { ok, message? }
    }
    var ok = activateLicenseKey(key);
    return global.Promise.resolve(ok ? { ok: true } : { ok: false, message: "That license key is not valid." });
  }

  // Self-service move of an existing licence to THIS PC (server mode only).
  function moveLicense(key) {
    var data = global.GCK.data;
    if (data && data.isServerMode && data.isServerMode() && data.move) { return data.move(key); }
    return global.Promise.resolve({ ok: false, message: "Moving a licence needs the desktop app." });
  }

  // --- Self-serve Mobile Money purchase (DISABLED until GamBot is live) ----
  // Flip CHOPCHOP_PURCHASE_ENABLED (or the constant below) to true once the
  // other session confirms the purchase endpoints are live on production.
  var PURCHASE_ENABLED = (global.CHOPCHOP_PURCHASE_ENABLED === true);
  var purchasePollTimer = null;

  function purchaseSupported() {
    var data = global.GCK.data;
    return PURCHASE_ENABLED && !!(data && data.isServerMode && data.isServerMode() && data.purchaseStart);
  }
  function showBuyButtons() {
    var show = purchaseSupported();
    if (elements.lgBuy) { elements.lgBuy.hidden = !show; }
    if (elements.sfLicenseBuy) { elements.sfLicenseBuy.hidden = !show; }
  }
  function openPaymentUrl(url) {
    if (global.chopchop && global.chopchop.openExternal) { global.chopchop.openExternal(url); }
    else { global.open(url, "_blank", "noopener"); }
  }
  function openPurchaseModal() {
    if (!purchaseSupported() || !elements.purchaseModal) { return; }
    elements.purchaseError.textContent = "";
    elements.purchaseStatus.textContent = "";
    elements.purchaseName.value = (state.settings && state.settings.businessName) || "";
    elements.purchasePhone.value = (state.settings && state.settings.phone) || "";
    if (elements.purchaseCheck) { elements.purchaseCheck.hidden = true; }
    elements.purchaseModal.hidden = false;
    elements.purchaseEmail.focus();
  }
  function closePurchaseModal() { if (elements.purchaseModal) { elements.purchaseModal.hidden = true; } stopPurchasePolling(); }
  function stopPurchasePolling() { if (purchasePollTimer) { global.clearInterval(purchasePollTimer); purchasePollTimer = null; } }

  function startPurchase() {
    var email = elements.purchaseEmail.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { elements.purchaseError.textContent = "Enter a valid email so we can send your key."; return; }
    elements.purchaseError.textContent = "";
    elements.purchaseStatus.textContent = "Starting…";
    elements.purchasePay.disabled = true;
    global.GCK.data.purchaseStart({ contactEmail: email, contactName: elements.purchaseName.value.trim(), contactPhone: elements.purchasePhone.value.trim() })
      .then(function (r) {
        elements.purchasePay.disabled = false;
        if (!r.ok) { elements.purchaseError.textContent = r.message || "Could not start the purchase."; elements.purchaseStatus.textContent = ""; return; }
        try { global.localStorage.setItem("gckpos.purchaseId", r.purchaseId); } catch (e) { /* ignore */ }
        openPaymentUrl(r.paymentUrl);
        elements.purchaseStatus.textContent = "Payment page opened in your browser. Pay " + (r.currency || "GMD") + " " + (r.amount || 5000) + " by Mobile Money — this unlocks automatically once it clears.";
        if (elements.purchaseCheck) { elements.purchaseCheck.hidden = false; }
        startPurchasePolling(r.purchaseId);
      });
  }
  function pollPurchaseOnce(purchaseId, quiet) {
    return global.GCK.data.purchaseStatus(purchaseId).then(function (r) {
      if (r.ok && r.status === "paid") {
        stopPurchasePolling();
        try { global.localStorage.removeItem("gckpos.purchaseId"); } catch (e) { /* ignore */ }
        showToast("Payment received — licence activated!");
        if (elements.purchaseModal) { elements.purchaseModal.hidden = true; }
        licenseUnlocked();
        return;
      }
      if (quiet) { return; }
      if (r.ok && r.status === "failed") { elements.purchaseStatus.textContent = "Payment not completed yet. If you've paid, tap “Check payment”."; }
      else if (r.ok) { elements.purchaseStatus.textContent = "Waiting for payment…"; }
      else { elements.purchaseError.textContent = r.message || ""; }
    });
  }
  function startPurchasePolling(purchaseId) {
    stopPurchasePolling();
    purchasePollTimer = global.setInterval(function () { pollPurchaseOnce(purchaseId, false); }, 5000);
  }
  function checkPaymentNow() {
    var id = null; try { id = global.localStorage.getItem("gckpos.purchaseId"); } catch (e) { /* ignore */ }
    if (!id) { elements.purchaseError.textContent = "No pending purchase found on this PC."; return; }
    elements.purchaseStatus.textContent = "Checking…";
    pollPurchaseOnce(id, false);
  }
  // On start-up, quietly resume a purchase left pending (e.g. app was closed
  // mid-payment), so it unlocks when the payment clears.
  function resumePendingPurchase() {
    if (!purchaseSupported()) { return; }
    var id = null; try { id = global.localStorage.getItem("gckpos.purchaseId"); } catch (e) { /* ignore */ }
    if (id) { pollPurchaseOnce(id, true); }
  }

  // Record that the app ran now, so the trial's clock-rollback check has a fresh
  // baseline. Only writes when the timestamp actually moves forward.
  function touchLicenseSeen() {
    var s = storage.getSettings();
    if (!s || !s.trialStartedAt) { return; }
    var now = new Date().toISOString();
    if (!s.licenseLastSeen || now > s.licenseLastSeen) {
      s.licenseLastSeen = now;
      storage.saveSettings(s);
      if (state.settings) { state.settings.licenseLastSeen = now; }
    }
  }

  function activateLicenseKey(key) {
    var lic = global.GCK.license;
    if (!lic || !lic.isValid(key)) { return false; }
    var s = storage.getSettings() || {};
    s.licenseKey = lic.normalize(key);
    storage.saveSettings(s);
    state.settings = storage.getSettings();
    return true;
  }

  function showLicenseGate() {
    elements.setupView.hidden = true;
    elements.loginView.hidden = true;
    elements.posView.hidden = true;
    if (elements.licenseGate) {
      elements.licenseGate.hidden = false;
      elements.lgError.textContent = "";
      elements.lgKey.value = "";
      showBuyButtons();
      elements.lgKey.focus();
    }
  }

  function licenseUnlocked() {
    // Server mode skipped the data load while locked; reload so the now-licensed
    // session hydrates and enters normally. Local mode already has its data.
    if (global.GCK.data && global.GCK.data.isServerMode && global.GCK.data.isServerMode()) {
      global.location.reload();
      return;
    }
    elements.licenseGate.hidden = true;
    showToast("Licence activated. Thank you!");
    enterApp();
  }

  function submitLicenseGate() {
    var key = elements.lgKey.value.trim();
    elements.lgError.textContent = "";
    if (elements.lgMove) { elements.lgMove.hidden = true; }
    activateLicense(key).then(function (res) {
      if (res && res.ok) { licenseUnlocked(); return; }
      elements.lgError.textContent = (res && res.message) || "That licence key is not valid. Check the key you were given.";
      // Key is valid but tied to another PC: offer the self-service move.
      if (res && res.move && elements.lgMove) { elements.lgMove.hidden = false; }
    });
  }

  function moveLicenseGate() {
    var key = elements.lgKey.value.trim();
    if (!key) { elements.lgError.textContent = "Enter your licence key first."; return; }
    elements.lgError.textContent = "Moving the licence to this PC…";
    moveLicense(key).then(function (res) {
      if (res && res.ok) { licenseUnlocked(); return; }
      elements.lgError.textContent = (res && res.message) || "Could not move the licence to this PC.";
    });
  }

  // The trial countdown bar, shown on the login and POS screens while a trial is
  // running so the operator always knows how long is left.
  function renderTrialBanner() {
    if (!elements.trialBanner) { return; }
    var st = currentLicenseState();
    if (st.status === "trial") {
      elements.trialBanner.hidden = false;
      elements.trialBanner.textContent = st.daysLeft <= 1
        ? "Free trial — last day. Enter your license key in Settings to keep using the app."
        : ("Free trial — " + st.daysLeft + " days left. Enter your license key in Settings to activate.");
    } else {
      elements.trialBanner.hidden = true;
    }
  }

  // --- First-run setup wizard ---------------------------------------------
  // Shown once, before any account exists. Collects branding + admin PIN and
  // seeds a small sample catalogue so a new business can start immediately.

  var setupLogo = "";

  function needsSetup() {
    var settings = storage.getSettings();
    var users = storage.getCashiers();
    return !settings || !Array.isArray(users) || users.length === 0;
  }

  function showSetup() {
    elements.loginView.hidden = true;
    elements.posView.hidden = true;
    elements.setupView.hidden = false;
    setSetupLogo("");
    elements.setupError.textContent = "";
    elements.setupBusinessName.focus();
  }

  function setSetupError(message) { elements.setupError.textContent = message; }

  function bindSetupEvents() {
    elements.setupSubmit.addEventListener("click", completeSetup);
    if (elements.lgActivate) { elements.lgActivate.addEventListener("click", submitLicenseGate); }
    if (elements.lgMove) { elements.lgMove.addEventListener("click", moveLicenseGate); }
    if (elements.lgBuy) { elements.lgBuy.addEventListener("click", openPurchaseModal); }
    if (elements.sfLicenseBuy) { elements.sfLicenseBuy.addEventListener("click", openPurchaseModal); }
    if (elements.purchasePay) { elements.purchasePay.addEventListener("click", startPurchase); }
    if (elements.purchaseCheck) { elements.purchaseCheck.addEventListener("click", checkPaymentNow); }
    if (elements.purchaseClose) { elements.purchaseClose.addEventListener("click", closePurchaseModal); }
    if (elements.purchaseOverlay) { elements.purchaseOverlay.addEventListener("click", closePurchaseModal); }
    if (elements.lgKey) {
      elements.lgKey.addEventListener("keydown", function (event) {
        if (event.key === "Enter") { submitLicenseGate(); }
      });
    }
    if (elements.sfLicenseActivate) {
      elements.sfLicenseActivate.addEventListener("click", function () {
        if (!isAdmin()) { showToast("Admin access is required."); return; }
        var key = elements.sfLicenseKey.value.trim();
        if (!key) { showToast("Enter your licence key."); return; }
        if (elements.sfLicenseMove) { elements.sfLicenseMove.hidden = true; }
        activateLicense(key).then(function (res) {
          if (!res || !res.ok) {
            showToast((res && res.message) || "That licence key is not valid.");
            if (res && res.move && elements.sfLicenseMove) { elements.sfLicenseMove.hidden = false; }
            return;
          }
          showToast("Licence activated. Thank you!");
          var d = global.GCK.data; if (d && d.refreshLicense) { d.refreshLicense().then(function () { renderLicenseSettings(); renderTrialBanner(); }); }
          else { renderLicenseSettings(); renderTrialBanner(); }
        });
      });
    }
    if (elements.sfLicenseMove) {
      elements.sfLicenseMove.addEventListener("click", function () {
        if (!isAdmin()) { showToast("Admin access is required."); return; }
        var key = elements.sfLicenseKey.value.trim();
        if (!key) { showToast("Enter your licence key first."); return; }
        showToast("Moving the licence to this PC…");
        moveLicense(key).then(function (res) {
          if (!res || !res.ok) { showToast((res && res.message) || "Could not move the licence."); return; }
          showToast("Licence moved to this PC.");
          var d = global.GCK.data; if (d && d.refreshLicense) { d.refreshLicense().then(function () { renderLicenseSettings(); renderTrialBanner(); }); }
          else { renderLicenseSettings(); renderTrialBanner(); }
        });
      });
    }
    var devToggle = document.getElementById("sf-devices-toggle");
    if (devToggle) {
      devToggle.addEventListener("change", function () {
        if (!global.chopchop || !global.chopchop.setPhoneAccess) { return; }
        if (!isAdmin()) { devToggle.checked = !devToggle.checked; showToast("Admin access is required."); return; }
        var want = devToggle.checked;
        var st = document.getElementById("sf-devices-status");
        if (st) { st.textContent = want ? "Turning on…" : "Turning off…"; }
        devToggle.disabled = true;
        global.chopchop.setPhoneAccess(want).then(function () {
          devToggle.disabled = false;
          renderDevices();
          showToast(want ? "Wi-Fi access is on. You may need to sign in again." : "Wi-Fi access is off.");
        }, function () {
          devToggle.disabled = false;
          renderDevices();
          showToast("Could not change Wi-Fi access.");
        });
      });
    }
    var devCopy = document.getElementById("sf-devices-copy");
    if (devCopy) {
      devCopy.addEventListener("click", function () {
        var inp = document.getElementById("sf-devices-link");
        if (!inp || !inp.value) { return; }
        inp.focus(); inp.select();
        var done = function () { showToast("Link copied."); };
        try {
          if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
            global.navigator.clipboard.writeText(inp.value).then(done, function () { try { global.document.execCommand("copy"); done(); } catch (e) { /* ignore */ } });
          } else { global.document.execCommand("copy"); done(); }
        } catch (e) { /* ignore */ }
      });
    }
    var devQr = document.getElementById("sf-devices-qr");
    if (devQr) {
      devQr.addEventListener("click", function () {
        if (global.chopchop && global.chopchop.showPhoneQR) { global.chopchop.showPhoneQR(); }
        else { showToast("QR is available in the desktop app."); }
      });
    }
    elements.setupLogoChoose.addEventListener("click", function () { elements.setupLogoFile.click(); });
    elements.setupLogoRemove.addEventListener("click", function () { setSetupLogo(""); });
    elements.setupLogoFile.addEventListener("change", function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = "";
      handleSetupLogo(file);
    });
    elements.setupPinConfirm.addEventListener("keydown", function (event) {
      if (event.key === "Enter") { event.preventDefault(); completeSetup(); }
    });
  }

  function setSetupLogo(value) {
    setupLogo = value || "";
    elements.setupLogoPreview.innerHTML = "";
    if (setupLogo) {
      var img = document.createElement("img");
      img.src = setupLogo;
      img.alt = "Logo preview";
      elements.setupLogoPreview.appendChild(img);
      elements.setupLogoChoose.textContent = "Replace logo";
      elements.setupLogoRemove.hidden = false;
    } else {
      var span = document.createElement("span");
      span.className = "image-picker__empty";
      span.textContent = "No logo";
      elements.setupLogoPreview.appendChild(span);
      elements.setupLogoChoose.textContent = "Choose logo";
      elements.setupLogoRemove.hidden = true;
    }
  }

  function handleSetupLogo(file) {
    if (!file) { return; }
    if (["image/jpeg", "image/png", "image/webp", "image/gif"].indexOf(file.type) === -1) {
      setSetupError("Unsupported image. Use JPG, PNG, WebP or GIF.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setSetupError("Logo is too large. Maximum size is 5 MB.");
      return;
    }
    setSetupError("");
    compressImage(file, function (error, dataUrl) {
      if (error) { setSetupError("Could not read that image. Try another file."); return; }
      setSetupLogo(dataUrl);
    });
  }

  function deriveShortName(name) {
    var words = String(name || "").split(/\s+/).filter(Boolean);
    var initials = words.map(function (w) { return w.charAt(0); }).join("").toUpperCase();
    return (initials || String(name || "").slice(0, 3).toUpperCase() || "POS").slice(0, 4);
  }

  function completeSetup() {
    var licenseKey = elements.setupLicense ? elements.setupLicense.value.trim() : "";
    var name = elements.setupBusinessName.value.trim();
    var pin = elements.setupPin.value.trim();
    var confirmPin = elements.setupPinConfirm.value.trim();
    var currencyCode = elements.setupCurrencyCode.value.trim();
    var currencySymbol = elements.setupCurrencySymbol.value.trim();

    // License gate: a key activates the app permanently; leaving it blank starts
    // a 30-day free trial. A typed-but-wrong key is rejected. All on-device, so
    // it works during installation with no internet.
    var licensed = false;
    if (licenseKey) {
      if (!global.GCK.license || !global.GCK.license.isValid(licenseKey)) {
        setSetupError("That license key is not valid. Leave it blank to start a 30-day free trial, or check the key provided with your installation.");
        if (elements.setupLicense) { elements.setupLicense.focus(); }
        return;
      }
      licensed = true;
    }
    if (!name) { setSetupError("Enter your restaurant / business name."); return; }
    if (!/^[0-9]{4,6}$/.test(pin)) { setSetupError("Admin PIN must be 4–6 digits."); return; }
    if (pin !== confirmPin) { setSetupError("The two PINs do not match."); return; }
    if (!currencySymbol) { setSetupError("Enter a currency symbol (e.g. GH₵, $, ₦)."); return; }

    var setupLocale = localeFieldsFor(currencyCode, elements.setupCountry);
    var shortName = deriveShortName(name);
    var settings = {
      businessName: name,
      shortName: shortName,
      logo: setupLogo || "",
      phone: elements.setupPhone.value.trim(),
      address: elements.setupAddress.value.trim(),
      currencyCode: currencyCode || currencySymbol,
      currencySymbol: currencySymbol,
      currencyDecimals: setupLocale.currencyDecimals,
      currencyPosition: setupLocale.currencyPosition,
      countryCode: setupLocale.countryCode || "GM",
      receiptPrefix: shortName,
      receiptFooterNote: "Thank you!",
      receiptExtraInfo: "",
      receiptPaperWidth: "80mm",
      dataVersion: 2,
      setupComplete: true,
      theme: "warm",
      // Licensed installs record the activating key (normalised, not secret).
      // Trial installs record when the 30-day clock started instead.
      licenseKey: licensed ? global.GCK.license.normalize(licenseKey) : "",
      trialStartedAt: licensed ? "" : new Date().toISOString(),
      licenseLastSeen: new Date().toISOString(),
      // New installs start as takeaway; dine-in is enabled later in Settings so
      // first-run stays simple and reliable.
      serviceMode: "takeaway"
    };

    var admin = { id: createId("user"), name: "Admin", pin: pin, role: "admin", active: true };

    // Server mode: create everything on the server in one first-run call (which
    // hashes the PIN and returns a session token), then hydrate and sign in.
    if (global.GCK.data && global.GCK.data.isServerMode()) {
      var sample = buildSampleCatalogue();
      elements.setupSubmit.disabled = true;
      global.GCK.data.setup({ settings: settings, admin: admin, categories: sample.categories, products: sample.products })
        .then(function (res) {
          elements.setupSubmit.disabled = false;
          if (!res.ok) { setSetupError(res.message || "Setup could not be saved. Please try again."); return; }
          global.GCK.data.refresh().then(function () {
            finishSetup(settings, res.user, name);
          });
        });
      return;
    }

    storage.saveSettings(settings);
    storage.saveCashiers([admin]);
    seedSampleCatalogue();
    storage.clearCurrentCart();
    auth.login(pin);
    finishSetup(settings, auth.getCurrentUser(), name);
  }

  // Build "Table 1..N" default tables (clamped to a sane range).
  function buildTables(count) {
    var n = Math.max(1, Math.min(200, parseInt(count, 10) || 1));
    var tables = [];
    for (var i = 1; i <= n; i++) {
      tables.push({ id: createId("table"), name: "Table " + i, active: true });
    }
    return tables;
  }

  // Shared tail of setup: load the new data, apply currency/branding, sign in.
  function finishSetup(settings, user, businessName) {
    loadState();
    applyCurrency(settings);
    applyBranding();
    renderCategories();
    renderProducts();
    renderCart();
    currentUser = user;
    if (user) { storage.saveSession(user); }
    elements.setupView.hidden = true;
    showPos();
    // Refresh the license cache so the banner reflects the choice just made
    // (key entered = licensed, blank = trial), then render it.
    var data = global.GCK.data;
    if (data && data.isServerMode && data.isServerMode() && data.refreshLicense) {
      data.refreshLicense().then(renderTrialBanner);
    } else {
      renderTrialBanner();
    }
    showToast("Setup complete. Welcome, " + businessName + "!");
  }

  /** Build one editable category + a few simple sample products (no writes). */
  function buildSampleCatalogue() {
    var categoryId = createId("cat");
    var defs = [
      { name: "Sample Meal", price: 25 },
      { name: "Bottled Water", price: 3 },
      { name: "Soft Drink", price: 10 }
    ];
    var products = defs.map(function (d) {
      return {
        id: createId("product"), name: d.name, categoryId: categoryId,
        productType: "simple", itemType: "inventory-product", image: "",
        sellingPrice: d.price, trackInventory: false,
        stockQuantity: null, lowStockLevel: null, active: true
      };
    });
    return {
      categories: [{ id: categoryId, name: "Sample Menu", displayOrder: 1, active: true }],
      products: products
    };
  }

  /** Seed one editable category + a few simple sample products (if empty). */
  function seedSampleCatalogue() {
    if (storage.getCategories().length > 0 || storage.getProducts().length > 0) { return; }
    var sample = buildSampleCatalogue();
    storage.saveCategories(sample.categories);
    sample.products.forEach(function (p) { storage.saveProduct(p); });
  }

  function renderUserArea() {
    if (!currentUser) {
      return;
    }
    elements.userName.textContent = currentUser.name;
    elements.userRole.textContent = currentUser.role; // CSS capitalises it
  }

  // --- Role-based navigation ----------------------------------------------

  /**
   * Render only the navigation items the current role may access
   * (cashier: POS; supervisor: POS, Products, Inventory, Sales History,
   * Reports; admin: all sections). This is the visible half of access control;
   * the allowed list itself lives in the auth service.
   */
  function renderNav() {
    elements.appNav.innerHTML = "";
    if (!currentUser) {
      return;
    }
    var allowed = navKeysFor(currentUser); // hides "tables" in takeaway mode
    var items = auth.getAccessibleNav(currentUser.role).filter(function (item) {
      return allowed.indexOf(item.key) !== -1;
    });
    for (var i = 0; i < items.length; i++) {
      elements.appNav.appendChild(buildNavItem(items[i]));
    }
  }

  function buildNavItem(item) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "app-nav__item";
    if (item.key === activeNavKey) {
      button.className += " app-nav__item--active";
    }
    button.textContent = item.label;
    button.addEventListener("click", function () {
      handleNavClick(item);
    });
    return button;
  }

  function handleNavClick(item) {
    if (item.key === "tables") {
      backToTables(); // show the tables list (clears any open table)
      return;
    }
    if (item.key === "pos") {
      openCounterSale(); // POS = over-the-counter/takeaway sale (no table)
      return;
    }
    if (item.key === "products" || item.key === "inventory" || item.key === "users" || item.key === "settings" || item.key === "reports" || item.key === "tax" || item.key === "sales-history") {
      // Nav is already role-filtered; this guard is defence in depth.
      if (currentUser && auth.canAccess(currentUser.role, item.key)) {
        showSection(item.key);
      } else {
        showToast("You do not have access to " + item.label + ".");
      }
      return;
    }
    // Defensive fallback for an unknown nav key; every real section is handled
    // above.
    showToast(item.label + " is not available.");
  }

  /** Lowest active portion price for a meal, used for the "From ..." label. */
  function getStartingPrice(menuItemId) {
    var lowest = null;
    for (var i = 0; i < state.portions.length; i++) {
      var portion = state.portions[i];
      if (portion.menuItemId === menuItemId && portion.active) {
        if (lowest === null || portion.price < lowest) {
          lowest = portion.price;
        }
      }
    }
    return lowest;
  }

  /**
   * Build one combined list of tiles from configured meals and inventory
   * products, filtered by the active category and active flag.
   */
  function getVisibleProducts() {
    return posCatalog.getVisibleProducts(
      state.menuItems,
      state.inventoryProducts,
      state.activeCategoryId,
      elements.productSearch.value
    );
  }

  // --- Rendering: categories ----------------------------------------------

  function renderCategories() {
    elements.categoryBar.innerHTML = "";

    var chips = [{ id: "all", name: "All" }, { id: "popular", name: "Popular" }];
    var sorted = state.categories.slice().sort(function (a, b) {
      return a.displayOrder - b.displayOrder;
    });
    for (var i = 0; i < sorted.length; i++) {
      if (sorted[i].active) {
        chips.push({ id: sorted[i].id, name: sorted[i].name });
      }
    }

    for (var j = 0; j < chips.length; j++) {
      elements.categoryBar.appendChild(buildCategoryChip(chips[j]));
    }
  }

  function buildCategoryChip(category) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "category-chip";
    if (category.id === state.activeCategoryId) {
      button.className += " category-chip--active";
    }
    button.textContent = category.name;
    button.setAttribute("aria-pressed", category.id === state.activeCategoryId ? "true" : "false");
    button.addEventListener("click", function () {
      state.activeCategoryId = category.id;
      renderCategories();
      renderProducts();
    });
    return button;
  }

  // --- Rendering: product tiles -------------------------------------------

  function renderProducts() {
    elements.productGrid.innerHTML = "";
    var products = getVisibleProducts();

    if (products.length === 0) {
      var empty = document.createElement("p");
      empty.className = "cart__empty";
      empty.textContent = elements.productSearch.value.trim()
        ? "No products match your search."
        : "No products in this category.";
      elements.productGrid.appendChild(empty);
      return;
    }

    for (var i = 0; i < products.length; i++) {
      elements.productGrid.appendChild(buildProductTile(products[i]));
    }
  }

  /**
   * Build the picture area for a product tile. If the product has an image path
   * and the file loads, the photo is shown; otherwise a labelled placeholder
   * appears so the owner knows a picture can be added there.
   */
  function buildImageArea(product) {
    var imageWrap = document.createElement("div");
    imageWrap.className = "product-tile__image";

    if (product.image) {
      var img = document.createElement("img");
      img.src = product.image;
      img.alt = product.name;
      img.addEventListener("error", function () {
        showImagePlaceholder(imageWrap);
      });
      imageWrap.appendChild(img);
    } else {
      showImagePlaceholder(imageWrap);
    }
    return imageWrap;
  }

  /** Replace an image area's contents with the "add photo" placeholder. */
  function showImagePlaceholder(imageWrap) {
    imageWrap.innerHTML =
      '<div class="product-tile__placeholder">' +
      '<span class="product-tile__placeholder-icon" aria-hidden="true">🖼️</span>' +
      '<span class="product-tile__placeholder-label">Add photo</span>' +
      "</div>";
  }

  function buildProductTile(product) {
    var tile = document.createElement("button");
    tile.type = "button";
    tile.className = "product-tile";

    // Every tile reserves a picture area. When no real photo is available yet,
    // a clear "add photo" placeholder is shown so the owner can add one later.
    var imageWrap = buildImageArea(product);

    var body = document.createElement("div");
    body.className = "product-tile__body";

    var name = document.createElement("span");
    name.className = "product-tile__name";
    name.textContent = product.name;

    var price = document.createElement("span");
    price.className = "product-tile__price";

    body.appendChild(name);
    body.appendChild(price);

    if (isConfiguredMeal(product)) {
      var startingPrice = getStartingPrice(product.id);
      price.textContent = startingPrice === null
        ? "—"
        : "From " + money.formatMoney(startingPrice);
    } else {
      // Simple product: fixed price, plus a stock line only when tracked.
      price.textContent = money.formatMoney(product.sellingPrice);

      if (tracksInventory(product)) {
        var stock = document.createElement("span");
        stock.className = "product-tile__stock";
        if (product.stockQuantity <= product.lowStockLevel) {
          stock.className += " product-tile__stock--low";
          stock.textContent = "Low stock: " + product.stockQuantity + " left";
        } else {
          stock.textContent = "In stock: " + product.stockQuantity;
        }
        body.appendChild(stock);
      }
    }

    tile.appendChild(imageWrap);
    if (product.popular) {
      var badge = document.createElement("span");
      badge.className = "product-tile__badge";
      badge.textContent = "Popular";
      tile.appendChild(badge);
    }
    tile.appendChild(body);
    tile.addEventListener("click", function () {
      handleProductClick(product);
    });
    return tile;
  }

  // --- Product interaction -------------------------------------------------

  function handleProductClick(product) {
    if (isConfiguredMeal(product)) {
      openMealModal(product);
      return;
    }
    addSimpleProductToCart(product);
  }

  // --- Lookups -------------------------------------------------------------

  function findInventoryProduct(productId) {
    for (var i = 0; i < state.inventoryProducts.length; i++) {
      if (state.inventoryProducts[i].id === productId) {
        return state.inventoryProducts[i];
      }
    }
    return null;
  }

  function findExtra(extraId) {
    for (var i = 0; i < state.extras.length; i++) {
      if (state.extras[i].id === extraId) {
        return state.extras[i];
      }
    }
    return null;
  }

  function getPortionsForMeal(menuItem) {
    var list = [];
    for (var i = 0; i < state.portions.length; i++) {
      var portion = state.portions[i];
      if (portion.menuItemId === menuItem.id && portion.active &&
          menuItem.portionIds.indexOf(portion.id) !== -1) {
        list.push(portion);
      }
    }
    return list;
  }

  // --- Product contract helpers -------------------------------------------
  // Read behaviour from the new productType / trackInventory fields, falling
  // back to the legacy itemType so older stored data still works.

  function isConfiguredMeal(product) {
    if (product.productType) {
      return product.productType === "configured-meal";
    }
    return product.itemType === "configured-meal";
  }

  /** Whether a product/cart line is inventory-tracked. Never uses category or name. */
  function tracksInventory(entity) {
    if (typeof entity.trackInventory === "boolean") {
      return entity.trackInventory;
    }
    return entity.itemType === "inventory-product";
  }

  // --- Meal configuration modal -------------------------------------------
  // Holds the in-progress configuration. Rebuilt each time the modal opens so
  // no state leaks between meals. Cancelling simply discards it.
  var mealConfig = null;
  var lastFocusedTile = null;

  function openMealModal(menuItem) {
    mealConfig = { menuItem: menuItem, portion: null, protein: null, extras: {} };
    lastFocusedTile = document.activeElement;

    elements.modalMealName.textContent = menuItem.name;
    renderModalImage(menuItem);
    renderModalPortions(menuItem);
    renderModalExtras(menuItem);

    // Included and protein sections appear once a portion is chosen.
    elements.modalIncludedSection.hidden = true;
    elements.modalProteinSection.hidden = true;
    setModalError("");
    updateModalTotal();

    elements.mealModal.hidden = false;
    elements.modalClose.focus();
  }

  function closeMealModal() {
    elements.mealModal.hidden = true;
    mealConfig = null;
    if (lastFocusedTile && typeof lastFocusedTile.focus === "function") {
      lastFocusedTile.focus();
    }
  }

  function renderModalImage(menuItem) {
    elements.modalImage.innerHTML = "";
    if (menuItem.image) {
      var img = document.createElement("img");
      img.src = menuItem.image;
      img.alt = menuItem.name;
      img.addEventListener("error", function () {
        elements.modalImage.innerHTML =
          '<span class="modal__image-placeholder" aria-hidden="true">🍽️</span>';
      });
      elements.modalImage.appendChild(img);
    } else {
      elements.modalImage.innerHTML =
        '<span class="modal__image-placeholder" aria-hidden="true">🍽️</span>';
    }
  }

  function renderModalPortions(menuItem) {
    elements.modalPortions.innerHTML = "";
    var portions = getPortionsForMeal(menuItem);
    for (var i = 0; i < portions.length; i++) {
      elements.modalPortions.appendChild(buildOptionCard(
        portions[i].name,
        portions[i].includedDescription || "",
        money.formatMoney(portions[i].price),
        makePortionSelectHandler(portions[i])
      ));
    }
  }

  function makePortionSelectHandler(portion) {
    return function (card) {
      mealConfig.portion = portion;
      mealConfig.protein = null; // reset protein when the portion changes
      highlightSelected(elements.modalPortions, card);

      elements.modalIncluded.textContent = portion.includedDescription || "—";
      elements.modalIncludedSection.hidden = false;

      renderModalProteins(portion);
      setModalError("");
      updateModalTotal();
    };
  }

  /** Show only the proteins allowed for the selected portion. */
  function renderModalProteins(portion) {
    elements.modalProteins.innerHTML = "";
    var allowed = portion.allowedProteinIds || [];
    if (allowed.length === 0) {
      elements.modalProteinSection.hidden = true;
      return;
    }
    var titleSuffix = portion.proteinRequired ? "" : " (optional)";
    elements.modalProteinSection.querySelector(".modal__section-title").textContent =
      "Choose a protein" + titleSuffix;

    for (var i = 0; i < allowed.length; i++) {
      var protein = findProtein(allowed[i]);
      if (!protein || !protein.active) {
        continue;
      }
      var priceLabel = protein.additionalPrice > 0
        ? "+ " + money.formatMoney(protein.additionalPrice)
        : "Included";
      elements.modalProteins.appendChild(buildOptionCard(
        protein.name, "", priceLabel, makeProteinSelectHandler(protein)
      ));
    }
    elements.modalProteinSection.hidden = false;
  }

  function findProtein(proteinId) {
    var proteins = storage.getProteins();
    for (var i = 0; i < proteins.length; i++) {
      if (proteins[i].id === proteinId) {
        return proteins[i];
      }
    }
    return null;
  }

  function makeProteinSelectHandler(protein) {
    return function (card) {
      mealConfig.protein = protein;
      highlightSelected(elements.modalProteins, card);
      setModalError("");
      updateModalTotal();
    };
  }

  function buildOptionCard(label, desc, priceLabel, onSelect) {
    var card = document.createElement("button");
    card.type = "button";
    card.className = "option-card";
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", "false");

    var info = document.createElement("span");
    var labelEl = document.createElement("span");
    labelEl.className = "option-card__label";
    labelEl.textContent = label;
    info.appendChild(labelEl);
    if (desc) {
      var descEl = document.createElement("span");
      descEl.className = "option-card__desc";
      descEl.textContent = desc;
      info.appendChild(document.createElement("br"));
      info.appendChild(descEl);
    }

    var priceEl = document.createElement("span");
    priceEl.className = "option-card__price";
    priceEl.textContent = priceLabel;

    card.appendChild(info);
    card.appendChild(priceEl);
    card.addEventListener("click", function () {
      onSelect(card);
    });
    return card;
  }

  function highlightSelected(container, selectedCard) {
    var cards = container.querySelectorAll(".option-card");
    for (var i = 0; i < cards.length; i++) {
      var isSel = cards[i] === selectedCard;
      cards[i].classList.toggle("option-card--selected", isSel);
      cards[i].setAttribute("aria-checked", isSel ? "true" : "false");
    }
  }

  /** Show only the extras allowed for this meal, each with +/- controls. */
  function renderModalExtras(menuItem) {
    elements.modalExtras.innerHTML = "";
    var allowed = menuItem.allowedExtraIds || [];
    if (allowed.length === 0) {
      elements.modalExtrasSection.hidden = true;
      return;
    }
    for (var i = 0; i < allowed.length; i++) {
      var extra = findExtra(allowed[i]);
      if (extra && extra.active) {
        elements.modalExtras.appendChild(buildExtraRow(extra));
      }
    }
    elements.modalExtrasSection.hidden = false;
  }

  function buildExtraRow(extra) {
    var row = document.createElement("div");
    row.className = "extra-row";

    var info = document.createElement("div");
    info.className = "extra-row__info";
    var name = document.createElement("span");
    name.className = "extra-row__name";
    name.textContent = extra.name;
    var price = document.createElement("span");
    price.className = "extra-row__price";
    price.textContent = money.formatMoney(extra.price) + " each";
    info.appendChild(name);
    info.appendChild(price);

    var stepper = document.createElement("div");
    stepper.className = "stepper";

    var minus = document.createElement("button");
    minus.type = "button";
    minus.className = "stepper__btn";
    minus.textContent = "−"; // minus sign
    minus.setAttribute("aria-label", "Remove one " + extra.name);

    var value = document.createElement("span");
    value.className = "stepper__value";
    value.setAttribute("aria-live", "polite");

    var plus = document.createElement("button");
    plus.type = "button";
    plus.className = "stepper__btn";
    plus.textContent = "+";
    plus.setAttribute("aria-label", "Add one " + extra.name);

    function refresh() {
      var qty = mealConfig.extras[extra.id] || 0;
      value.textContent = qty;
      minus.disabled = qty <= 0; // never negative
      plus.disabled = qty >= extra.maximumQuantity; // enforce maximum
    }

    minus.addEventListener("click", function () {
      changeExtraQty(extra, -1);
      refresh();
    });
    plus.addEventListener("click", function () {
      changeExtraQty(extra, 1);
      refresh();
    });

    stepper.appendChild(minus);
    stepper.appendChild(value);
    stepper.appendChild(plus);
    row.appendChild(info);
    row.appendChild(stepper);
    refresh();
    return row;
  }

  function changeExtraQty(extra, delta) {
    var current = mealConfig.extras[extra.id] || 0;
    var next = current + delta;
    if (next < 0) {
      next = 0; // prevent negative quantities
    }
    if (next > extra.maximumQuantity) {
      next = extra.maximumQuantity; // enforce maximum
    }
    mealConfig.extras[extra.id] = next;
    updateModalTotal();
  }

  /** Collect the chosen extras (quantity > 0) as pricing/snapshot rows. */
  function getSelectedExtras() {
    var list = [];
    for (var extraId in mealConfig.extras) {
      if (!mealConfig.extras.hasOwnProperty(extraId)) {
        continue;
      }
      var qty = mealConfig.extras[extraId];
      if (qty > 0) {
        var extra = findExtra(extraId);
        if (extra) {
          list.push({
            id: extra.id,
            name: extra.name,
            unitPrice: extra.price,
            quantity: qty,
            total: pricing.calculateLineTotal(extra.price, qty)
          });
        }
      }
    }
    return list;
  }

  /** Live unit total, always via the shared pricing helper (never inline). */
  function updateModalTotal() {
    var basePrice = mealConfig.portion ? mealConfig.portion.price : 0;
    var unitTotal = pricing.calculateConfiguredMealTotal(
      basePrice, mealConfig.protein, getSelectedExtras()
    );
    elements.modalTotal.textContent = money.formatMoney(unitTotal);
    // Nudge the cashier to pick a size while the price is still zero.
    if (elements.modalSizeHint) {
      elements.modalSizeHint.hidden = !!mealConfig.portion;
    }
  }

  function setModalError(message) {
    elements.modalError.textContent = message;
  }

  /** Validate the configuration and add it to the cart as a snapshot. */
  function addConfiguredMealToCart() {
    if (!mealConfig.portion) {
      setModalError("Please choose a size or package.");
      return;
    }
    if (mealConfig.portion.proteinRequired && !mealConfig.protein) {
      setModalError("Please select a protein.");
      return;
    }

    var basePrice = mealConfig.portion.price;
    var extras = getSelectedExtras();
    var unitTotal = pricing.calculateConfiguredMealTotal(basePrice, mealConfig.protein, extras);
    var quantity = 1;
    var lineTotal = pricing.calculateLineTotal(unitTotal, quantity);

    // Snapshot of the completed configuration (DATABASE-DESIGN.md section 9).
    var cartItem = {
      id: createId("cart"),
      itemType: "configured-meal",
      productId: mealConfig.menuItem.id,
      productName: mealConfig.menuItem.name,
      image: mealConfig.menuItem.image,
      portion: {
        id: mealConfig.portion.id,
        name: mealConfig.portion.name,
        basePrice: basePrice
      },
      includedContents: mealConfig.portion.includedDescription || "",
      protein: mealConfig.protein
        ? {
            id: mealConfig.protein.id,
            name: mealConfig.protein.name,
            additionalPrice: mealConfig.protein.additionalPrice
          }
        : null,
      extras: extras,
      unitTotal: unitTotal,
      quantity: quantity,
      lineTotal: lineTotal
    };
    state.cart.push(cartItem);

    // Each configuration is its own cart line (never merged with another).
    persistAndRenderCart(cartItem.id);
    var name = mealConfig.menuItem.name;
    closeMealModal();
    showToast(name + " added to cart.");
  }

  /**
   * Add an inventory product to the cart. Identical products combine into one
   * line. Quantity can never exceed available stock (validation layer).
   */
  function addSimpleProductToCart(product) {
    var existing = null;
    for (var i = 0; i < state.cart.length; i++) {
      if (state.cart[i].productId === product.id) {
        existing = state.cart[i];
        break;
      }
    }

    var requested = existing ? existing.quantity + 1 : 1;
    // Stock is enforced only when the product's inventory is tracked.
    if (tracksInventory(product)) {
      var stockCheck = validation.validateStockAvailable(product.stockQuantity, requested);
      if (!stockCheck.valid) {
        showToast(stockCheck.message);
        return;
      }
    }

    var changedItem;
    if (existing) {
      existing.quantity = requested;
      existing.lineTotal = pricing.calculateLineTotal(existing.unitPrice, existing.quantity);
      changedItem = existing;
    } else {
      changedItem = {
        id: createId("cart"),
        itemType: "inventory-product",
        productId: product.id,
        productName: product.name,
        image: product.image,
        unitPrice: product.sellingPrice,
        trackInventory: tracksInventory(product),
        quantity: 1,
        lineTotal: pricing.calculateLineTotal(product.sellingPrice, 1)
      };
      state.cart.push(changedItem);
    }

    persistAndRenderCart(changedItem.id);
    showToast(product.name + " added to cart.");
  }

  function removeCartItem(cartItemId) {
    state.cart = state.cart.filter(function (item) {
      return item.id !== cartItemId;
    });
    persistAndRenderCart();
  }

  /**
   * Increase or decrease a cart line's quantity by one. Dropping below 1 removes
   * the line. Inventory items are capped at their available stock.
   */
  function changeCartQuantity(item, delta) {
    var newQty = item.quantity + delta;
    if (newQty < 1) {
      removeCartItem(item.id);
      return;
    }
    if (tracksInventory(item)) {
      var product = findInventoryProduct(item.productId);
      if (product) {
        var check = validation.validateStockAvailable(product.stockQuantity, newQty);
        if (!check.valid) {
          showToast(check.message);
          return;
        }
      }
    }
    // Per-unit price is the meal unit total for meals, or the unit price.
    var unitPrice = (typeof item.unitTotal === "number") ? item.unitTotal : item.unitPrice;
    item.quantity = newQty;
    item.lineTotal = pricing.calculateLineTotal(unitPrice, newQty);
    persistAndRenderCart(item.id);
  }

  function bindPosEvents() {
    elements.productSearch.addEventListener("input", renderProducts);
    elements.cartTableBack.addEventListener("click", backToTables);
  }

  function persistAndRenderCart(highlightItemId) {
    persistCart();
    renderCart(highlightItemId);
  }

  // --- Rendering: cart -----------------------------------------------------

  function renderCart(highlightItemId) {
    elements.cartItems.innerHTML = "";

    var empty = validation.isCartEmpty(state.cart);
    elements.cartEmpty.hidden = !empty;

    for (var i = 0; i < state.cart.length; i++) {
      var line = buildCartLine(state.cart[i]);
      if (state.cart[i].id === highlightItemId) {
        line.className += " cart-item--highlight";
        global.setTimeout(function (highlightedLine) {
          highlightedLine.classList.remove("cart-item--highlight");
        }, 700, line);
      }
      elements.cartItems.appendChild(line);
    }

    var itemCount = state.cart.reduce(function (count, item) {
      return count + Number(item.quantity || 0);
    }, 0);
    elements.cartCount.textContent = itemCount;
    elements.cartCount.setAttribute("aria-label", itemCount + (itemCount === 1 ? " item" : " items"));

    var subtotal = pricing.calculateCartSubtotal(state.cart);
    var total = pricing.calculateSaleTotal(subtotal, 0);
    elements.cartSubtotal.textContent = money.formatMoney(subtotal);
    elements.cartTotal.textContent = money.formatMoney(total);
    elements.checkoutButton.disabled = empty; // no checkout with an empty cart

    // Dine-in: show which table this bill is for, and relabel the pay button.
    var dineTable = isDineIn() && state.activeTableId;
    if (elements.cartTableBanner) {
      elements.cartTableBanner.hidden = !dineTable;
      if (dineTable) { elements.cartTableName.textContent = tableName(state.activeTableId); }
    }
    elements.checkoutButton.textContent = dineTable ? "Settle bill" : "Checkout";

    // Mirror the total onto the mobile sticky checkout bar, and hide it while
    // the cart is empty (CSS keeps it hidden on desktop regardless).
    if (elements.posCta) {
      elements.posCta.hidden = empty;
      elements.posCtaCount.textContent = itemCount + (itemCount === 1 ? " item" : " items");
      elements.posCtaTotal.textContent = money.formatMoney(total);
    }
  }

  function buildCartLine(item) {
    var li = document.createElement("li");
    li.className = "cart-item";

    var topRow = document.createElement("div");
    topRow.className = "cart-item__row";

    var name = document.createElement("span");
    name.className = "cart-item__name";
    // Configured meals show the meal name plus the chosen portion/package.
    name.textContent = (isConfiguredMeal(item) && item.portion)
      ? item.productName + " — " + item.portion.name
      : item.productName;

    var lineTotal = document.createElement("span");
    lineTotal.className = "cart-item__line-total";
    lineTotal.textContent = money.formatMoney(item.lineTotal);

    topRow.appendChild(name);
    topRow.appendChild(lineTotal);
    li.appendChild(topRow);

    // Configuration details (protein, extras) for configured meals.
    if (isConfiguredMeal(item)) {
      if (item.protein) {
        li.appendChild(buildMetaLine("Protein: " + item.protein.name));
      }
      if (item.extras && item.extras.length) {
        var extrasText = item.extras.map(function (extra) {
          return extra.name + " × " + extra.quantity;
        }).join(", ");
        li.appendChild(buildMetaLine("Extras: " + extrasText));
      }
      li.appendChild(buildMetaLine(money.formatMoney(item.unitTotal) + " each"));
    } else {
      li.appendChild(buildMetaLine(money.formatMoney(item.unitPrice) + " each"));
    }

    // Quantity stepper + remove.
    var controls = document.createElement("div");
    controls.className = "cart-item__controls";

    var stepper = document.createElement("div");
    stepper.className = "cart-item__stepper";

    var minus = document.createElement("button");
    minus.type = "button";
    minus.className = "cart-item__step";
    minus.textContent = "−";
    minus.setAttribute("aria-label", "Reduce quantity");
    minus.addEventListener("click", function () {
      changeCartQuantity(item, -1);
    });

    var qty = document.createElement("span");
    qty.className = "cart-item__qty";
    qty.textContent = item.quantity;

    var plus = document.createElement("button");
    plus.type = "button";
    plus.className = "cart-item__step";
    plus.textContent = "+";
    plus.setAttribute("aria-label", "Increase quantity");
    plus.addEventListener("click", function () {
      changeCartQuantity(item, 1);
    });

    stepper.appendChild(minus);
    stepper.appendChild(qty);
    stepper.appendChild(plus);

    var removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "btn btn--danger";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", function () {
      removeCartItem(item.id);
    });

    controls.appendChild(stepper);
    controls.appendChild(removeButton);
    li.appendChild(controls);
    return li;
  }

  function buildMetaLine(text) {
    var meta = document.createElement("div");
    meta.className = "cart-item__meta";
    meta.textContent = text;
    return meta;
  }

  // --- Product & inventory management -------------------------------------
  // Access is enforced by nav filtering (Products/Inventory only appear for
  // supervisor + admin) and re-checked below. Cashiers can never reach these.

  var editingProductId = null;
  var formImage = ""; // current image (data URI or path); "" means none
  var inventoryFilter = "all";
  var currentInventorySummary = null;
  var currentInventoryProducts = [];

  function bindManageEvents() {
    elements.manageClose.addEventListener("click", closeManagementPage);
    elements.inventoryReportSearch.addEventListener("input", renderInventoryReportTable);
    elements.inventoryReportFilters.addEventListener("click", function (event) {
      var button = event.target.closest("[data-filter]");
      if (!button) { return; }
      inventoryFilter = button.getAttribute("data-filter");
      var buttons = elements.inventoryReportFilters.querySelectorAll("[data-filter]");
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].classList.toggle("inventory-filter--active", buttons[i] === button);
      }
      renderInventoryReportTable();
    });
    elements.inventoryPrint.addEventListener("click", function () {
      printInventoryReport(elements.inventoryPrintSize.value);
    });
    elements.inventoryExportPdf.addEventListener("click", downloadInventoryReportPdf);
    elements.manageAdd.addEventListener("click", function () {
      openProductForm(null);
    });
    elements.pfType.addEventListener("change", updateFormVisibility);
    elements.pfTrack.addEventListener("change", updateFormVisibility);
    elements.pfChoose.addEventListener("click", function () {
      elements.pfFile.click();
    });
    elements.pfFile.addEventListener("change", function (event) {
      var file = event.target.files && event.target.files[0];
      handleImageFile(file);
      event.target.value = ""; // allow re-picking the same file
    });
    elements.pfRemove.addEventListener("click", function () {
      setFormImage("");
    });
    elements.pfSave.addEventListener("click", saveProductForm);
    elements.pfCancel.addEventListener("click", closeProductForm);
    elements.productClose.addEventListener("click", closeProductForm);
    elements.productOverlay.addEventListener("click", closeProductForm);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.productModal.hidden && elements.extrasModal.hidden) {
        closeProductForm();
      }
    });

    // Menu editor: packages + extras library
    elements.pfAddPackage.addEventListener("click", function () {
      elements.pfPackagesList.appendChild(buildPackageRow(null));
      refreshPackagesEmpty();
    });
    elements.pfManageExtras.addEventListener("click", openExtrasEditor);
    elements.extrasAdd.addEventListener("click", function () {
      elements.extrasEditorList.appendChild(buildExtraEditRow(null));
    });
    elements.extrasSave.addEventListener("click", saveExtrasLibrary);
    elements.extrasCancel.addEventListener("click", closeExtrasEditor);
    elements.extrasClose.addEventListener("click", closeExtrasEditor);
    elements.extrasOverlay.addEventListener("click", closeExtrasEditor);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.extrasModal.hidden) {
        closeExtrasEditor();
      }
    });

    // Category editor
    elements.manageCategories.addEventListener("click", openCategoryEditor);
    elements.categoryAdd.addEventListener("click", function () {
      elements.categoryEditorList.appendChild(buildCategoryEditRow(null));
    });
    elements.categorySave.addEventListener("click", saveCategoryEditor);
    elements.categoryCancel.addEventListener("click", closeCategoryEditor);
    elements.categoryClose.addEventListener("click", closeCategoryEditor);
    elements.categoryOverlay.addEventListener("click", closeCategoryEditor);

    // Dine-in tables (settings + editor)
    elements.sfDineinEnabled.addEventListener("change", toggleDineIn);
    elements.tablesGenerate.addEventListener("click", generateTables);
    if (elements.sfTheme) {
      elements.sfTheme.addEventListener("change", function () {
        if (!isAdmin()) { elements.sfTheme.value = (state.settings && state.settings.theme) || "warm"; showToast("Admin access is required."); return; }
        var settings = storage.getSettings() || {};
        settings.theme = THEMES[elements.sfTheme.value] ? elements.sfTheme.value : "warm";
        storage.saveSettings(settings);
        state.settings = settings;
        applyTheme(settings.theme);
        showToast("Theme updated.");
      });
    }
    if (elements.sfTaxEnabled) { elements.sfTaxEnabled.addEventListener("change", toggleTax); }
    if (elements.sfTaxInclusive) { elements.sfTaxInclusive.addEventListener("change", saveTaxConfig); }
    if (elements.sfTaxPreset) { elements.sfTaxPreset.addEventListener("change", applyTaxPreset); }
    if (elements.sfTaxAdd) { elements.sfTaxAdd.addEventListener("click", addTaxComponent); }
    elements.tablesManage.addEventListener("click", openTablesEditor);
    elements.tablesAdd.addEventListener("click", function () {
      elements.tablesEditorList.appendChild(buildTableEditRow(null));
    });
    elements.tablesSave.addEventListener("click", saveTablesEditor);
    elements.tablesCancel.addEventListener("click", closeTablesEditor);
    elements.tablesClose.addEventListener("click", closeTablesEditor);
    elements.tablesOverlay.addEventListener("click", closeTablesEditor);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.tablesModal.hidden) { closeTablesEditor(); }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.categoryModal.hidden) {
        closeCategoryEditor();
      }
    });
  }

  function closeManagementPage() {
    if (!elements.productModal.hidden) {
      showToast("Close or cancel the product form first.");
      return;
    }
    showSection("pos");
  }

  function canManage() {
    return !!currentUser &&
      (auth.canAccess(currentUser.role, "products") ||
       auth.canAccess(currentUser.role, "inventory"));
  }

  function renderManageScreen(key) {
    var isInventory = (key === "inventory");
    elements.manageTitle.textContent = isInventory ? "Inventory & Stock" : "Products";
    elements.manageAdd.hidden = isInventory; // the stock view does not add products
    // Category management is Admin-only and only on the Products screen.
    elements.manageCategories.hidden = isInventory || !isAdmin();
    elements.inventoryPrintFormat.hidden = !isInventory;
    elements.inventoryPrint.hidden = !isInventory;
    elements.inventoryExportPdf.hidden = !isInventory;
    elements.inventoryReport.hidden = !isInventory;
    elements.manageHint.textContent = isInventory
      ? "Update stock for inventory-tracked products."
      : "Add or edit products. Configured meals are priced by their portions.";
    if (isInventory) { renderInventoryReport(); }
    renderManageList(key);
  }

  // --- Category editor (Admin only) ---------------------------------------

  function openCategoryEditor() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    setCategoryError("");
    renderCategoryEditor(storage.getCategories());
    elements.categoryModal.hidden = false;
  }

  function closeCategoryEditor() { elements.categoryModal.hidden = true; }
  function setCategoryError(message) { elements.categoryError.textContent = message; }

  function renderCategoryEditor(categories) {
    elements.categoryEditorList.innerHTML = "";
    var sorted = categories.slice().sort(function (a, b) {
      return (a.displayOrder || 0) - (b.displayOrder || 0);
    });
    for (var i = 0; i < sorted.length; i++) {
      elements.categoryEditorList.appendChild(buildCategoryEditRow(sorted[i]));
    }
  }

  function buildCategoryEditRow(category) {
    var row = document.createElement("div");
    row.className = "cat-edit-row";
    if (category && category.id) { row.setAttribute("data-category-id", category.id); }

    var name = document.createElement("input");
    name.className = "field__input cat-edit-row__name";
    name.type = "text";
    name.placeholder = "Category name";
    name.value = category ? (category.name || "") : "";

    var activeLabel = document.createElement("label");
    activeLabel.className = "cat-edit-row__active";
    var active = document.createElement("input");
    active.type = "checkbox";
    active.checked = category ? category.active !== false : true;
    activeLabel.appendChild(active);
    activeLabel.appendChild(document.createTextNode("Visible"));

    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn--danger cat-edit-row__remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", function () { row.remove(); });

    row.appendChild(name);
    row.appendChild(activeLabel);
    row.appendChild(remove);
    return row;
  }

  function saveCategoryEditor() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    var rows = elements.categoryEditorList.querySelectorAll(".cat-edit-row");
    var categories = [];
    var seen = {};
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var name = row.querySelector(".cat-edit-row__name").value.trim();
      if (!name) {
        setCategoryError("Every category needs a name (row " + (i + 1) + ").");
        return;
      }
      var key = name.toLowerCase();
      if (seen[key]) {
        setCategoryError("Duplicate category name: \"" + name + "\".");
        return;
      }
      seen[key] = true;
      categories.push({
        id: row.getAttribute("data-category-id") || createId("cat"),
        name: name,
        displayOrder: i + 1,
        active: row.querySelector(".cat-edit-row__active input").checked
      });
    }
    storage.saveCategories(categories);
    state.activeCategoryId = "all"; // a filtered category may have been removed
    reloadCatalogue();             // refresh chips + product-form dropdown
    closeCategoryEditor();
    showToast("Categories saved.");
  }

  // --- Dine-in tables: settings toggle + editor (admin) --------------------

  function refreshTablesSettings() {
    var enabled = isDineIn();
    if (elements.sfDineinEnabled) { elements.sfDineinEnabled.checked = enabled; }
    if (elements.sfTablesActions) { elements.sfTablesActions.hidden = !enabled; }
    var n = storage.getTables().filter(function (t) { return t.active !== false; }).length;
    if (elements.sfTableCount) { elements.sfTableCount.value = n > 0 ? n : 8; }
    if (elements.sfTablesCount) {
      elements.sfTablesCount.textContent = n > 0
        ? ("You have " + n + (n === 1 ? " table." : " tables. Change the number and Create to regenerate, or Rename/remove for custom names."))
        : "Set how many tables you have, then Create tables.";
    }
  }

  // Auto-generate Table 1..N from the number field (the quick way to lay out
  // tables). Custom names come from "Rename / remove tables".
  function generateTables() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    var count = Math.max(1, Math.min(200, parseInt(elements.sfTableCount.value, 10) || 0));
    if (!count) { showToast("Enter how many tables you have."); return; }
    if (storage.getTableOrders().length > 0) { showToast("Settle the open tables before changing the layout."); return; }
    var existing = storage.getTables();
    if (existing.length > 0 &&
        !global.confirm("Replace the current " + existing.length + " tables with " + count + " tables (Table 1–" + count + ")? Custom names will be lost.")) {
      return;
    }
    storage.saveTables(buildTables(count));
    state.tables = storage.getTables();
    refreshTablesSettings();
    showToast(count + (count === 1 ? " table" : " tables") + " ready.");
  }

  function toggleDineIn() {
    if (!isAdmin()) { elements.sfDineinEnabled.checked = isDineIn(); showToast("Admin access is required."); return; }
    var settings = storage.getSettings() || {};
    settings.serviceMode = elements.sfDineinEnabled.checked ? "dinein" : "takeaway";
    storage.saveSettings(settings);
    state.settings = settings;
    state.serviceMode = settings.serviceMode;
    refreshTablesSettings();
    renderNav();
    showToast(isDineIn() ? "Dine-in enabled." : "Dine-in turned off.");
  }

  // --- Tax settings (admin) -----------------------------------------------

  // Ready-made rates so an owner does not have to look them up. Ghana's 2026 VAT
  // is three levies charged on the same base (VAT 15% + NHIL 2.5% + GETFund
  // 2.5% = 20%); the single-line variant is the same 20% on one receipt line.
  var TAX_PRESETS = {
    "ghana-2026": { components: [{ name: "VAT", rate: 15 }, { name: "NHIL", rate: 2.5 }, { name: "GETFund", rate: 2.5 }] },
    "ghana-single": { components: [{ name: "VAT (incl. levies)", rate: 20 }] },
    "gambia": { components: [{ name: "VAT", rate: 15 }] },
    "nigeria": { components: [{ name: "VAT", rate: 7.5 }] },
    "kenya": { components: [{ name: "VAT", rate: 16 }] },
    "south-africa": { components: [{ name: "VAT", rate: 15 }] }
  };

  function renderTaxSettings() {
    var cfg = (state.settings && state.settings.tax) || {};
    if (elements.sfTaxEnabled) { elements.sfTaxEnabled.checked = !!cfg.enabled; }
    if (elements.sfTaxActions) { elements.sfTaxActions.hidden = !cfg.enabled; }
    if (elements.sfTaxInclusive) { elements.sfTaxInclusive.value = cfg.inclusive ? "inclusive" : "exclusive"; }
    if (elements.sfTaxPreset) { elements.sfTaxPreset.value = "custom"; }
    renderTaxComponentRows(Array.isArray(cfg.components) ? cfg.components : []);
    updateTaxSummary();
  }

  function renderTaxComponentRows(components) {
    var box = elements.sfTaxComponents;
    if (!box) { return; }
    box.innerHTML = "";
    if (components.length === 0) {
      box.appendChild(buildTaxComponentRow({ name: "", rate: "" }));
    } else {
      components.forEach(function (c) { box.appendChild(buildTaxComponentRow(c)); });
    }
  }

  function buildTaxComponentRow(component) {
    var row = document.createElement("div");
    row.className = "tax-comp-row";

    var name = document.createElement("input");
    name.type = "text";
    name.className = "field__input tax-comp__name";
    name.placeholder = "Tax name (e.g. VAT)";
    name.value = component.name || "";
    name.addEventListener("change", saveTaxConfig);

    var rateWrap = document.createElement("div");
    rateWrap.className = "tax-comp__rate-wrap";
    var rate = document.createElement("input");
    rate.type = "number";
    rate.className = "field__input tax-comp__rate";
    rate.min = "0";
    rate.step = "0.01";
    rate.placeholder = "0";
    rate.value = (component.rate === 0 || component.rate) ? String(component.rate) : "";
    rate.addEventListener("change", saveTaxConfig);
    var pct = document.createElement("span");
    pct.className = "tax-comp__pct";
    pct.textContent = "%";
    rateWrap.appendChild(rate);
    rateWrap.appendChild(pct);

    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn--danger btn--small tax-comp__remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", function () {
      row.parentNode.removeChild(row);
      saveTaxConfig();
    });

    row.appendChild(name);
    row.appendChild(rateWrap);
    row.appendChild(remove);
    return row;
  }

  function collectTaxConfig() {
    var rows = elements.sfTaxComponents ? elements.sfTaxComponents.querySelectorAll(".tax-comp-row") : [];
    var components = [];
    for (var i = 0; i < rows.length; i++) {
      var nm = rows[i].querySelector(".tax-comp__name");
      var rt = rows[i].querySelector(".tax-comp__rate");
      var name = nm ? nm.value.trim() : "";
      var rate = rt ? Number(rt.value) : 0;
      if (name && isFinite(rate) && rate > 0) {
        components.push({ name: name, rate: rate, active: true });
      }
    }
    return {
      enabled: !!(elements.sfTaxEnabled && elements.sfTaxEnabled.checked),
      inclusive: !!(elements.sfTaxInclusive && elements.sfTaxInclusive.value === "inclusive"),
      components: components
    };
  }

  function saveTaxConfig() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    var settings = storage.getSettings() || {};
    settings.tax = collectTaxConfig();
    if (!storage.saveSettings(settings)) { showToast("Could not save tax settings."); return; }
    state.settings = settings;
    if (elements.sfTaxActions) { elements.sfTaxActions.hidden = !settings.tax.enabled; }
    updateTaxSummary();
  }

  function applyTaxPreset() {
    if (!isAdmin()) { return; }
    var key = elements.sfTaxPreset ? elements.sfTaxPreset.value : "custom";
    var preset = TAX_PRESETS[key];
    if (!preset) { return; }
    if (elements.sfTaxInclusive) { elements.sfTaxInclusive.value = "exclusive"; }
    renderTaxComponentRows(preset.components.slice());
    saveTaxConfig();
    elements.sfTaxPreset.value = "custom";
  }

  function addTaxComponent() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    if (elements.sfTaxComponents) {
      elements.sfTaxComponents.appendChild(buildTaxComponentRow({ name: "", rate: "" }));
    }
  }

  function toggleTax() {
    if (!isAdmin()) { elements.sfTaxEnabled.checked = !!(state.settings && state.settings.tax && state.settings.tax.enabled); showToast("Admin access is required."); return; }
    saveTaxConfig();
    showToast(elements.sfTaxEnabled.checked ? "Tax enabled." : "Tax turned off.");
  }

  // A plain-language recap so the owner can see exactly what will be charged.
  function updateTaxSummary() {
    if (!elements.sfTaxSummary) { return; }
    var cfg = (state.settings && state.settings.tax) || {};
    if (!cfg.enabled) {
      elements.sfTaxSummary.textContent = "Tax is off. Sales are charged with no tax.";
      return;
    }
    var comps = pricing.activeTaxComponents(cfg.components);
    if (comps.length === 0) {
      elements.sfTaxSummary.textContent = "Tax is on but no rates are set. Add at least one tax with a rate above 0%.";
      return;
    }
    var total = 0;
    var parts = comps.map(function (c) { total += c.rate; return c.name + " " + formatRate(c.rate) + "%"; });
    elements.sfTaxSummary.textContent = parts.join(" + ") + " = " + formatRate(total) + "% " +
      (cfg.inclusive ? "(prices already include tax)" : "(added to the price)");
  }

  function openTablesEditor() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    setTablesError("");
    renderTablesEditor(storage.getTables());
    elements.tablesModal.hidden = false;
  }
  function closeTablesEditor() { elements.tablesModal.hidden = true; }
  function setTablesError(message) { elements.tablesError.textContent = message; }

  function renderTablesEditor(tables) {
    elements.tablesEditorList.innerHTML = "";
    tables.forEach(function (t) { elements.tablesEditorList.appendChild(buildTableEditRow(t)); });
    if (tables.length === 0) { elements.tablesEditorList.appendChild(buildTableEditRow(null)); }
  }

  function buildTableEditRow(table) {
    var row = document.createElement("div");
    row.className = "cat-edit-row";
    if (table && table.id) { row.setAttribute("data-table-id", table.id); }
    var name = document.createElement("input");
    name.className = "field__input cat-edit-row__name";
    name.type = "text";
    name.placeholder = "Table name";
    name.value = table ? (table.name || "") : "";
    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn--danger cat-edit-row__remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", function () {
      var id = row.getAttribute("data-table-id");
      if (id && findTableOrder(id)) {
        setTablesError("\"" + (name.value || "That table") + "\" has an open bill — settle it first.");
        return;
      }
      row.remove();
    });
    row.appendChild(name);
    row.appendChild(remove);
    return row;
  }

  function saveTablesEditor() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    var rows = elements.tablesEditorList.querySelectorAll(".cat-edit-row");
    var tables = [];
    var seen = {};
    for (var i = 0; i < rows.length; i++) {
      var nm = rows[i].querySelector(".cat-edit-row__name").value.trim();
      if (!nm) { setTablesError("Every table needs a name (row " + (i + 1) + ")."); return; }
      var key = nm.toLowerCase();
      if (seen[key]) { setTablesError("Duplicate table name: \"" + nm + "\"."); return; }
      seen[key] = true;
      tables.push({
        id: rows[i].getAttribute("data-table-id") || createId("table"),
        name: nm,
        active: true
      });
    }
    storage.saveTables(tables);
    state.tables = tables;
    closeTablesEditor();
    refreshTablesSettings();
    showToast("Tables saved.");
  }

  function renderInventoryReport() {
    if (!currentUser || !auth.canAccess(currentUser.role, "inventory")) {
      showToast("You do not have access to Inventory.");
      showSection("pos");
      return false;
    }
    currentInventorySummary = inventoryReport.getSummary();
    var settings = state.settings || {};
    renderLogo(elements.inventoryReportLogo, settings);
    elements.inventoryReportBusiness.textContent = settings.businessName || "Business Report";
    setReportBusinessDetail(elements.inventoryReportPhone, "Telephone", settings.phone);
    setReportBusinessDetail(elements.inventoryReportAddress, "Address", settings.address);
    elements.inventoryReportGenerated.textContent = "Generated: " + reports.formatDateTime(new Date());
    elements.inventoryTotalProducts.textContent = String(currentInventorySummary.totalProducts);
    elements.inventoryTotalUnits.textContent = String(currentInventorySummary.totalUnits);
    elements.inventoryLowCount.textContent = String(currentInventorySummary.lowStockCount);
    elements.inventoryOutCount.textContent = String(currentInventorySummary.outOfStockCount);
    renderInventoryReportTable();
    return true;
  }

  function renderInventoryReportTable() {
    if (!currentInventorySummary) { return; }
    var search = elements.inventoryReportSearch.value;
    currentInventoryProducts = inventoryReport.filterProducts(
      currentInventorySummary.products,
      inventoryFilter,
      search
    );
    var filterLabels = { all: "All products", low: "Low Stock", out: "Out of Stock" };
    var context = "Filter: " + filterLabels[inventoryFilter];
    if (search.trim()) { context += " | Search: " + search.trim(); }
    elements.inventoryReportContext.textContent = context;
    elements.inventoryReportTable.innerHTML = "";
    if (!currentInventoryProducts.length) {
      var emptyRow = document.createElement("tr");
      var emptyCell = document.createElement("td");
      emptyCell.colSpan = 4;
      emptyCell.className = "inventory-table__empty";
      emptyCell.textContent = "No inventory products match this filter.";
      emptyRow.appendChild(emptyCell);
      elements.inventoryReportTable.appendChild(emptyRow);
      return;
    }
    for (var i = 0; i < currentInventoryProducts.length; i++) {
      var product = currentInventoryProducts[i];
      var row = document.createElement("tr");
      appendInventoryCell(row, "Product name", product.name);
      appendInventoryCell(row, "Current stock", String(product.stockQuantity));
      appendInventoryCell(row, "Low-stock threshold", String(product.lowStockLevel));
      var statusCell = appendInventoryCell(row, "Status", inventoryStatusLabel(product.status));
      statusCell.firstChild.className = "inventory-status inventory-status--" + product.status;
      elements.inventoryReportTable.appendChild(row);
    }
  }

  function appendInventoryCell(row, label, value) {
    var cell = document.createElement("td");
    cell.setAttribute("data-label", label);
    var content = document.createElement("span");
    content.textContent = value;
    cell.appendChild(content);
    row.appendChild(cell);
    return cell;
  }

  function inventoryStatusLabel(status) {
    return status === "out" ? "Out of Stock" : status === "low" ? "Low Stock" : "In Stock";
  }

  function printInventoryReport(format) {
    if (!renderInventoryReport()) { return; }
    document.body.classList.add("printing-inventory");
    document.body.classList.add(format === "58mm" ? "inventory-print-58" :
      format === "a4" ? "inventory-print-a4" : "inventory-print-80");
    window.print();
  }

  function downloadInventoryReportPdf() {
    if (!renderInventoryReport() || !currentInventorySummary) { return; }
    var blob = inventoryReportPdf.createPdf(
      currentInventorySummary,
      currentInventoryProducts,
      state.settings || {},
      elements.inventoryReportGenerated.textContent,
      elements.inventoryReportContext.textContent
    );
    var downloadUrl = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = downloadUrl;
    link.download = "inventory-report.pdf";
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(downloadUrl); }, 1000);
    showToast("Inventory PDF downloaded.");
  }

  function renderManageList(key) {
    elements.manageList.innerHTML = "";
    var products = storage.getProducts();
    if (key === "inventory") {
      products = products.filter(function (p) { return tracksInventory(p); });
    }
    if (products.length === 0) {
      var empty = document.createElement("p");
      empty.className = "cart__empty";
      empty.textContent = "No products to show.";
      elements.manageList.appendChild(empty);
      return;
    }
    for (var i = 0; i < products.length; i++) {
      elements.manageList.appendChild(buildManageRow(products[i], key));
    }
  }

  function buildManageRow(product, key) {
    var row = document.createElement("div");
    row.className = "manage-row";

    var thumb = document.createElement("div");
    thumb.className = "manage-row__thumb";
    if (product.image) {
      var img = document.createElement("img");
      img.src = product.image;
      img.alt = product.name;
      img.addEventListener("error", function () { thumb.textContent = "🍽️"; });
      thumb.appendChild(img);
    } else {
      thumb.textContent = "🍽️";
    }

    var info = document.createElement("div");
    info.className = "manage-row__info";
    var name = document.createElement("div");
    name.className = "manage-row__name";
    name.textContent = product.name + (product.active === false ? " (inactive)" : "");
    var meta = document.createElement("div");
    meta.className = "manage-row__meta";
    if (isConfiguredMeal(product)) {
      meta.textContent = "Configured meal · priced by portions";
    } else {
      var text = "Simple · " + money.formatMoney(product.sellingPrice);
      if (tracksInventory(product)) {
        text += " · Stock: " + product.stockQuantity;
      }
      meta.textContent = text;
    }
    info.appendChild(name);
    info.appendChild(meta);

    var edit = document.createElement("button");
    edit.type = "button";
    edit.className = "btn btn--secondary";
    edit.textContent = (key === "inventory") ? "Update stock" : "Edit";
    edit.addEventListener("click", function () { openProductForm(product); });

    row.appendChild(thumb);
    row.appendChild(info);
    row.appendChild(edit);
    return row;
  }

  function findProductById(id) {
    var i;
    for (i = 0; i < state.menuItems.length; i++) {
      if (state.menuItems[i].id === id) { return state.menuItems[i]; }
    }
    for (i = 0; i < state.inventoryProducts.length; i++) {
      if (state.inventoryProducts[i].id === id) { return state.inventoryProducts[i]; }
    }
    return null;
  }

  // --- Product form --------------------------------------------------------

  function openProductForm(product) {
    if (!canManage()) {
      showToast("You do not have access to manage products.");
      return;
    }
    editingProductId = product ? product.id : null;
    populateCategoryOptions();
    elements.productModalTitle.textContent = product ? "Edit product" : "Add product";
    setFormError("");

    if (product) {
      elements.pfName.value = product.name || "";
      elements.pfCategory.value = product.categoryId || "";
      elements.pfType.value = isConfiguredMeal(product) ? "configured-meal" : "simple";
      elements.pfType.disabled = true; // type is fixed on edit (protects portions)
      elements.pfPrice.value = (typeof product.sellingPrice === "number") ? product.sellingPrice : "";
      elements.pfTrack.checked = tracksInventory(product);
      elements.pfStock.value = (product.stockQuantity == null) ? "" : product.stockQuantity;
      elements.pfLow.value = (product.lowStockLevel == null) ? "" : product.lowStockLevel;
      elements.pfActive.checked = product.active !== false;
      setFormImage(product.image || "");
    } else {
      elements.pfName.value = "";
      elements.pfCategory.selectedIndex = 0;
      elements.pfType.value = "simple";
      elements.pfType.disabled = false;
      elements.pfPrice.value = "";
      elements.pfTrack.checked = false;
      elements.pfStock.value = "";
      elements.pfLow.value = "";
      elements.pfActive.checked = true;
      setFormImage("");
    }
    renderPackages(product);
    renderExtrasChecklist(product ? (product.allowedExtraIds || []) : []);
    updateFormVisibility();
    elements.productModal.hidden = false;
    elements.pfName.focus();
  }

  function closeProductForm() {
    elements.productModal.hidden = true;
    editingProductId = null;
    formImage = "";
  }

  function populateCategoryOptions() {
    elements.pfCategory.innerHTML = "";
    var cats = state.categories.slice().sort(function (a, b) {
      return a.displayOrder - b.displayOrder;
    });
    for (var i = 0; i < cats.length; i++) {
      if (!cats[i].active) { continue; }
      var option = document.createElement("option");
      option.value = cats[i].id;
      option.textContent = cats[i].name;
      elements.pfCategory.appendChild(option);
    }
  }

  /** Show/hide price/stock (simple) vs packages/extras (meal) per type. */
  function updateFormVisibility() {
    var isMeal = elements.pfType.value === "configured-meal";
    // Configured meals: no selling price here, never inventory-tracked.
    elements.pfMealNote.hidden = !isMeal;
    elements.pfPriceField.hidden = isMeal;
    elements.pfTrackField.hidden = isMeal;
    // Packages + allowed extras only apply to configured meals.
    elements.pfPackagesSection.hidden = !isMeal;
    elements.pfExtrasSection.hidden = !isMeal;
    if (isMeal) {
      elements.pfTrack.checked = false;
    }
    var showStock = !isMeal && elements.pfTrack.checked;
    elements.pfStockField.hidden = !showStock;
    elements.pfLowField.hidden = !showStock;
  }

  function setFormError(message) {
    elements.pfError.textContent = message;
  }

  function saveProductForm() {
    if (!canManage()) {
      showToast("You do not have access to manage products.");
      return;
    }
    var name = elements.pfName.value.trim();
    if (!name) {
      setFormError("Enter a product name.");
      return;
    }
    var categoryId = elements.pfCategory.value;
    if (!categoryId) {
      setFormError("Choose a category.");
      return;
    }

    var type = elements.pfType.value;
    var isMeal = type === "configured-meal";
    var existing = editingProductId ? findProductById(editingProductId) : null;

    var product = {
      id: editingProductId || createId(isMeal ? "meal" : "product"),
      name: name,
      categoryId: categoryId,
      productType: type,
      itemType: isMeal ? "configured-meal" : "inventory-product", // legacy compat
      image: formImage,
      active: elements.pfActive.checked
    };

    var mealPortions = null;
    if (isMeal) {
      // Meals: never inventory; priced by their packages (portions) below.
      product.trackInventory = false;
      product.stockQuantity = null;
      product.lowStockLevel = null;
      if (existing && existing.description) { product.description = existing.description; }

      var collected = collectPackages(product.id);
      if (collected.error) {
        setFormError(collected.error);
        return;
      }
      mealPortions = collected.portions;
      product.portionIds = mealPortions.map(function (portion) { return portion.id; });
      product.allowedExtraIds = collectCheckedExtras();
    } else {
      if (!validation.isValidPrice(elements.pfPrice.value) || elements.pfPrice.value === "") {
        setFormError("Enter a valid selling price (a number, 0 or more).");
        return;
      }
      product.sellingPrice = money.roundMoney(Number(elements.pfPrice.value));

      var track = elements.pfTrack.checked;
      product.trackInventory = track;
      if (track) {
        if (!validation.isNonNegativeInteger(elements.pfStock.value)) {
          setFormError("Enter a valid stock quantity (whole number, 0 or more).");
          return;
        }
        if (!validation.isNonNegativeInteger(elements.pfLow.value)) {
          setFormError("Enter a valid low-stock level (whole number, 0 or more).");
          return;
        }
        product.stockQuantity = Number(elements.pfStock.value);
        product.lowStockLevel = Number(elements.pfLow.value);
      } else {
        product.stockQuantity = null;
        product.lowStockLevel = null;
      }
    }

    storage.saveProduct(product);
    if (isMeal) {
      persistMealPortions(product.id, mealPortions);
    }
    reloadCatalogue();          // refresh in-memory data + POS grid
    closeProductForm();
    renderManageScreen(activeNavKey); // refresh the management list
    showToast("Product saved.");
  }

  // --- Menu editor: packages (portions) ------------------------------------

  /** Render the meal's packages as editable rows (empty for a new meal). */
  function renderPackages(product) {
    elements.pfPackagesList.innerHTML = "";
    if (product && isConfiguredMeal(product)) {
      var portions = getPortionsForMeal(product);
      for (var i = 0; i < portions.length; i++) {
        elements.pfPackagesList.appendChild(buildPackageRow(portions[i]));
      }
    }
    refreshPackagesEmpty();
  }

  /** Show a friendly empty-state when a meal has no packages yet. */
  function refreshPackagesEmpty() {
    var hasRows = !!elements.pfPackagesList.querySelector(".pkg-row");
    var existing = elements.pfPackagesList.querySelector(".pkg-empty");
    if (!hasRows && !existing) {
      var hint = document.createElement("p");
      hint.className = "field__note pkg-empty";
      hint.textContent = "No packages yet — click “+ Add package” to add your first size.";
      elements.pfPackagesList.appendChild(hint);
    } else if (hasRows && existing) {
      existing.remove();
    }
  }

  function buildPackageRow(portion) {
    var row = document.createElement("div");
    row.className = "pkg-row";
    if (portion && portion.id) {
      row.setAttribute("data-portion-id", portion.id);
    }

    var grid = document.createElement("div");
    grid.className = "pkg-row__grid";
    var nameInput = document.createElement("input");
    nameInput.className = "field__input pkg-row__name";
    nameInput.type = "text";
    nameInput.placeholder = "Package name (e.g. Regular)";
    nameInput.value = portion ? (portion.name || "") : "";
    var priceInput = document.createElement("input");
    priceInput.className = "field__input pkg-row__price";
    priceInput.type = "number";
    priceInput.min = "0";
    priceInput.step = "0.01";
    priceInput.inputMode = "decimal";
    priceInput.placeholder = "Price";
    priceInput.value = portion && typeof portion.price === "number" ? portion.price : "";
    grid.appendChild(nameInput);
    grid.appendChild(priceInput);

    var included = document.createElement("input");
    included.className = "field__input pkg-row__included";
    included.type = "text";
    included.placeholder = "Included (e.g. 3 scoops, 1 protein)";
    included.value = portion ? (portion.includedDescription || "") : "";

    var foot = document.createElement("div");
    foot.className = "pkg-row__foot";
    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn--danger pkg-remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", function () { row.remove(); refreshPackagesEmpty(); });
    foot.appendChild(remove);

    row.appendChild(grid);
    row.appendChild(included);
    row.appendChild(foot);
    return row;
  }

  /** Read the package rows into portion objects, validating each. */
  function collectPackages(mealId) {
    var rows = elements.pfPackagesList.querySelectorAll(".pkg-row");
    var portions = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var name = row.querySelector(".pkg-row__name").value.trim();
      var priceValue = row.querySelector(".pkg-row__price").value;
      var included = row.querySelector(".pkg-row__included").value.trim();
      if (!name) {
        return { error: "Every package needs a name (package " + (i + 1) + ")." };
      }
      if (!validation.isValidPrice(priceValue) || priceValue === "") {
        return { error: "Enter a valid price for \"" + name + "\" (0 or more)." };
      }
      portions.push({
        id: row.getAttribute("data-portion-id") || createId("portion"),
        menuItemId: mealId,
        name: name,
        price: money.roundMoney(Number(priceValue)),
        includedDescription: included,
        proteinRequired: false,
        allowedProteinIds: [],
        active: true
      });
    }
    return { portions: portions };
  }

  /** Replace just this meal's portions in storage, keeping other meals' intact. */
  function persistMealPortions(mealId, portions) {
    var others = storage.getPortions().filter(function (portion) {
      return portion.menuItemId !== mealId;
    });
    storage.savePortions(others.concat(portions));
  }

  // --- Menu editor: allowed extras (per meal) ------------------------------

  function renderExtrasChecklist(selectedIds) {
    elements.pfExtrasList.innerHTML = "";
    var selected = {};
    (selectedIds || []).forEach(function (id) { selected[id] = true; });
    var extras = storage.getExtras();
    if (extras.length === 0) {
      var empty = document.createElement("p");
      empty.className = "field__note";
      empty.textContent = "No extras yet. Use \"Manage extras…\" to add some.";
      elements.pfExtrasList.appendChild(empty);
      return;
    }
    for (var i = 0; i < extras.length; i++) {
      elements.pfExtrasList.appendChild(buildExtraCheckbox(extras[i], !!selected[extras[i].id]));
    }
  }

  function buildExtraCheckbox(extra, checked) {
    var label = document.createElement("label");
    label.className = "extras-check";
    var input = document.createElement("input");
    input.type = "checkbox";
    input.value = extra.id;
    input.checked = checked;
    var text = document.createElement("span");
    text.textContent = extra.name + " (" + money.formatMoney(extra.price) + ")";
    label.appendChild(input);
    label.appendChild(text);
    return label;
  }

  function collectCheckedExtras() {
    var boxes = elements.pfExtrasList.querySelectorAll("input[type=checkbox]:checked");
    return Array.prototype.map.call(boxes, function (box) { return box.value; });
  }

  // --- Extras library modal (shared across meals) --------------------------

  function openExtrasEditor() {
    if (!canManage()) {
      showToast("You do not have access to manage extras.");
      return;
    }
    setExtrasError("");
    renderExtrasEditor(storage.getExtras());
    elements.extrasModal.hidden = false;
  }

  function closeExtrasEditor() {
    elements.extrasModal.hidden = true;
  }

  function setExtrasError(message) {
    elements.extrasError.textContent = message;
  }

  function renderExtrasEditor(extras) {
    elements.extrasEditorList.innerHTML = "";
    for (var i = 0; i < extras.length; i++) {
      elements.extrasEditorList.appendChild(buildExtraEditRow(extras[i]));
    }
  }

  function buildExtraEditRow(extra) {
    var row = document.createElement("div");
    row.className = "extra-edit-row";
    if (extra && extra.id) {
      row.setAttribute("data-extra-id", extra.id);
    }

    var name = document.createElement("input");
    name.className = "field__input extra-edit-row__name";
    name.type = "text";
    name.placeholder = "Extra name";
    name.value = extra ? (extra.name || "") : "";

    var price = document.createElement("input");
    price.className = "field__input extra-edit-row__price";
    price.type = "number";
    price.min = "0";
    price.step = "0.01";
    price.inputMode = "decimal";
    price.placeholder = "Price";
    price.value = extra && typeof extra.price === "number" ? extra.price : "";

    var max = document.createElement("input");
    max.className = "field__input extra-edit-row__max";
    max.type = "number";
    max.min = "1";
    max.step = "1";
    max.inputMode = "numeric";
    max.placeholder = "Max";
    max.value = extra && typeof extra.maximumQuantity === "number" ? extra.maximumQuantity : "";
    max.title = "Maximum quantity per order";

    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn--danger extra-edit-row__remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", function () { row.remove(); });

    row.appendChild(name);
    row.appendChild(price);
    row.appendChild(max);
    row.appendChild(remove);
    return row;
  }

  function saveExtrasLibrary() {
    if (!canManage()) {
      showToast("You do not have access to manage extras.");
      return;
    }
    var rows = elements.extrasEditorList.querySelectorAll(".extra-edit-row");
    var extras = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var name = row.querySelector(".extra-edit-row__name").value.trim();
      var priceValue = row.querySelector(".extra-edit-row__price").value;
      var maxValue = row.querySelector(".extra-edit-row__max").value;
      if (!name) {
        setExtrasError("Every extra needs a name (row " + (i + 1) + ").");
        return;
      }
      if (!validation.isValidPrice(priceValue) || priceValue === "") {
        setExtrasError("Enter a valid price for \"" + name + "\" (0 or more).");
        return;
      }
      if (!validation.isPositiveInteger(maxValue)) {
        setExtrasError("Enter a maximum quantity of 1 or more for \"" + name + "\".");
        return;
      }
      extras.push({
        id: row.getAttribute("data-extra-id") || createId("extra"),
        name: name,
        price: money.roundMoney(Number(priceValue)),
        maximumQuantity: Number(maxValue),
        active: true
      });
    }
    storage.saveExtras(extras);
    state.extras = extras;
    // Keep any ticks the user already made in the product form, then refresh.
    if (!elements.productModal.hidden) {
      renderExtrasChecklist(collectCheckedExtras());
    }
    closeExtrasEditor();
    showToast("Extras saved.");
  }

  /** Re-read the catalogue from storage and refresh POS rendering. */
  function reloadCatalogue() {
    state.categories = storage.getCategories();
    state.menuItems = storage.getMenuItems();
    state.portions = storage.getPortions();
    state.inventoryProducts = storage.getInventoryProducts();
    state.extras = storage.getExtras();
    renderCategories();
    renderProducts();
  }

  // --- Image upload (validate, compress, preview) --------------------------

  var MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
  var ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

  function setFormImage(value) {
    formImage = value || "";
    elements.pfPreview.innerHTML = "";
    if (formImage) {
      var img = document.createElement("img");
      img.src = formImage;
      img.alt = "Product image preview";
      elements.pfPreview.appendChild(img);
      elements.pfChoose.textContent = "Replace image";
      elements.pfRemove.hidden = false;
    } else {
      var span = document.createElement("span");
      span.className = "image-picker__empty";
      span.textContent = "No image";
      elements.pfPreview.appendChild(span);
      elements.pfChoose.textContent = "Choose image";
      elements.pfRemove.hidden = true;
    }
  }

  function handleImageFile(file) {
    if (!file) {
      return;
    }
    if (ALLOWED_IMAGE_TYPES.indexOf(file.type) === -1) {
      setFormError("Unsupported image type. Use JPG, PNG, WebP or GIF.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setFormError("Image is too large. Maximum size is 5 MB.");
      return;
    }
    setFormError("");
    compressImage(file, function (error, dataUrl) {
      if (error) {
        setFormError("Could not read that image. Please try another file.");
        return;
      }
      setFormImage(dataUrl);
    });
  }

  /**
   * Compress an image by scaling it to at most 600px on its longest side and
   * re-encoding as JPEG, so stored data URIs stay small.
   */
  function compressImage(file, callback) {
    var reader = new FileReader();
    reader.onload = function (event) {
      var img = new Image();
      img.onload = function () {
        var maxDim = 600;
        var w = img.width;
        var h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w >= h) {
            h = Math.round(h * (maxDim / w));
            w = maxDim;
          } else {
            w = Math.round(w * (maxDim / h));
            h = maxDim;
          }
        }
        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        try {
          callback(null, canvas.toDataURL("image/jpeg", 0.7));
        } catch (ex) {
          callback(ex);
        }
      };
      img.onerror = function () { callback(new Error("decode failed")); };
      img.src = event.target.result;
    };
    reader.onerror = function () { callback(new Error("read failed")); };
    reader.readAsDataURL(file);
  }

  // --- Daily reports ------------------------------------------------------

  var currentReportSummary = null;
  var currentReportPeriodTitle = "";

  function bindReportEvents() {
    var todayDisplay = reports.formatDateKey(reports.todayKey());
    elements.reportsFromDate.value = todayDisplay;
    elements.reportsToDate.value = todayDisplay;
    elements.reportsFromNative.value = reports.todayKey();
    elements.reportsToNative.value = reports.todayKey();
    elements.reportsApply.addEventListener("click", renderReports);
    elements.reportsPrint.addEventListener("click", function () {
      printReport(elements.reportsPrintSize.value);
    });
    elements.reportsExportPdf.addEventListener("click", function () {
      downloadReportPdf();
    });
    bindReportCalendar(elements.reportsFromCalendar, elements.reportsFromNative, elements.reportsFromDate);
    bindReportCalendar(elements.reportsToCalendar, elements.reportsToNative, elements.reportsToDate);
    elements.reportsFromDate.addEventListener("keydown", applyReportDatesOnEnter);
    elements.reportsToDate.addEventListener("keydown", applyReportDatesOnEnter);
    window.addEventListener("afterprint", clearReportPrintMode);
    bindTaxReportEvents();
  }

  function bindTaxReportEvents() {
    if (!elements.taxApply) { return; }
    elements.taxApply.addEventListener("click", renderTaxReport);
    if (elements.taxPrint) { elements.taxPrint.addEventListener("click", printTaxReport); }
    if (elements.taxFromNative) { elements.taxFromNative.addEventListener("change", renderTaxReport); }
    if (elements.taxToNative) { elements.taxToNative.addEventListener("change", renderTaxReport); }
  }

  function bindReportCalendar(button, nativeInput, displayInput) {
    button.addEventListener("click", function () {
      var currentKey = reports.displayDateToKey(displayInput.value);
      if (currentKey) { nativeInput.value = currentKey; }
      if (typeof nativeInput.showPicker === "function") {
        nativeInput.showPicker();
      } else {
        nativeInput.click();
      }
    });
    nativeInput.addEventListener("change", function () {
      if (nativeInput.value) {
        displayInput.value = reports.formatDateKey(nativeInput.value);
        renderReports();
      }
    });
  }

  function applyReportDatesOnEnter(event) {
    if (event.key === "Enter") { renderReports(); }
  }

  function renderReports() {
    if (!currentUser || !auth.canAccess(currentUser.role, "reports")) {
      showToast("You do not have access to Reports.");
      showSection("pos");
      return;
    }
    var fromDateKey = reports.displayDateToKey(elements.reportsFromDate.value);
    var toDateKey = reports.displayDateToKey(elements.reportsToDate.value);
    if (!fromDateKey || !toDateKey) {
      elements.reportsError.textContent = "Enter both dates as DD-MM-YYYY.";
      return false;
    }
    if (fromDateKey > toDateKey) {
      elements.reportsError.textContent = "From date cannot be later than To date.";
      return false;
    }
    elements.reportsError.textContent = "";
    var summary = reports.getSalesSummary(fromDateKey, toDateKey);
    var fromDisplay = reports.formatDateKey(fromDateKey);
    var toDisplay = reports.formatDateKey(toDateKey);
    elements.reportsFromDate.value = fromDisplay;
    elements.reportsToDate.value = toDisplay;
    elements.reportsFromNative.value = fromDateKey;
    elements.reportsToNative.value = toDateKey;
    elements.reportsPeriodTitle.textContent = fromDateKey === toDateKey
      ? "Daily Report — " + fromDisplay
      : "Report — " + fromDisplay + " to " + toDisplay;
    elements.reportsGenerated.textContent = "Generated: " + reports.formatDateTime(new Date());
    currentReportSummary = summary;
    currentReportPeriodTitle = elements.reportsPeriodTitle.textContent;
    renderReportBranding();

    elements.reportsRevenue.textContent = money.formatMoney(summary.totalRevenue);
    elements.reportsCount.textContent = String(summary.transactionCount);
    elements.reportsCash.textContent = money.formatMoney(summary.cashTotal);
    elements.reportsMomo.textContent = money.formatMoney(summary.momoTotal);
    elements.reportsBestSeller.textContent = summary.bestSeller
      ? summary.bestSeller.name + " · " + summary.bestSeller.quantity + " sold"
      : "No items sold.";

    renderReportRows(elements.reportsProducts, summary.productsSold, function (product) {
      return { label: product.name, value: product.quantity + " sold" };
    }, "No products or meals were sold in this period.");

    renderReportRows(elements.reportsLowStock, summary.lowStockProducts, function (product) {
      return {
        label: product.name || "Unnamed product",
        value: "Stock " + product.stockQuantity + " · Low at " + product.lowStockLevel
      };
    }, "No products are currently low in stock.");
    return true;
  }

  function renderReportBranding() {
    var settings = state.settings || {};
    renderLogo(elements.reportsPrintLogo, settings);
    elements.reportsBusinessName.textContent = settings.businessName || "Business Report";
    setReportBusinessDetail(elements.reportsBusinessPhone, "Telephone", settings.phone);
    setReportBusinessDetail(elements.reportsBusinessAddress, "Address", settings.address);
  }

  function setReportBusinessDetail(element, label, value) {
    element.hidden = !value;
    element.textContent = value ? label + ": " + value : "";
  }

  function printReport(format) {
    if (!renderReports()) { return; }
    document.body.classList.add("printing-report");
    document.body.classList.add(format === "58mm" ? "report-print-58" :
      format === "a4" ? "report-print-a4" : "report-print-80");
    window.print();
  }

  function downloadReportPdf() {
    if (!renderReports() || !currentReportSummary) { return; }
    var blob = reportPdf.createPdf(
      currentReportSummary,
      state.settings || {},
      currentReportPeriodTitle,
      elements.reportsGenerated.textContent,
      money.formatMoney
    );
    var downloadUrl = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = downloadUrl;
    link.download = "sales-report-" + currentReportSummary.fromDateKey + "-to-" + currentReportSummary.toDateKey + ".pdf";
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(downloadUrl); }, 1000);
    showToast("PDF report downloaded.");
  }

  function clearReportPrintMode() {
    document.body.classList.remove("printing-report", "report-print-58", "report-print-80", "report-print-a4");
    document.body.classList.remove("printing-inventory", "inventory-print-58", "inventory-print-80", "inventory-print-a4");
    document.body.classList.remove("printing-tax");
  }

  // --- Tax report (admin) --------------------------------------------------

  function taxIsoDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function setDefaultTaxDates() {
    if (elements.taxFromNative.value && elements.taxToNative.value) { return; }
    var now = new Date();
    var first = new Date(now.getFullYear(), now.getMonth(), 1);
    var fromKey = first.getFullYear() + "-" + pad2(first.getMonth() + 1) + "-01";
    var toKey = now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
    elements.taxFromNative.value = fromKey;
    elements.taxToNative.value = toKey;
    if (elements.taxFromDate) { elements.taxFromDate.value = fromKey; }
    if (elements.taxToDate) { elements.taxToDate.value = toKey; }
  }

  function renderTaxReport() {
    if (!currentUser || !auth.canAccess(currentUser.role, "tax")) {
      showToast("You do not have access to Tax.");
      showSection("pos");
      return;
    }
    setDefaultTaxDates();
    var cfg = (state.settings && state.settings.tax) || {};
    if (elements.taxDisabledNote) { elements.taxDisabledNote.hidden = !!cfg.enabled; }

    var fromKey = taxIsoDate(elements.taxFromNative.value);
    var toKey = taxIsoDate(elements.taxToNative.value);
    if (!fromKey || !toKey) { elements.taxError.textContent = "Choose both dates."; return; }
    if (fromKey > toKey) { elements.taxError.textContent = "From date cannot be later than To date."; return; }
    elements.taxError.textContent = "";

    var sales = storage.getSales().filter(function (s) {
      if (s.status && s.status !== "completed") { return false; }
      var day = String(s.createdAt || "").substring(0, 10);
      return day >= fromKey && day <= toKey;
    });

    var totalSales = 0;      // every completed sale total in the period
    var base = 0;            // taxable base (net of tax)
    var taxTotal = 0;        // tax collected
    var taxedCount = 0;      // number of taxed transactions
    var byComp = {};
    var order = [];
    var anyInclusive = false;
    var anyExclusive = false;

    sales.forEach(function (s) {
      totalSales = money.roundMoney(totalSales + (Number(s.total) || 0));
      var lines = Array.isArray(s.taxLines) ? s.taxLines : [];
      var stax = Number(s.taxTotal) || 0;
      if (lines.length === 0 || stax <= 0) { return; }
      taxedCount++;
      taxTotal = money.roundMoney(taxTotal + stax);
      base = money.roundMoney(base + (typeof s.taxableBase === "number" ? s.taxableBase : (Number(s.subtotal) || 0)));
      if (s.taxInclusive) { anyInclusive = true; } else { anyExclusive = true; }
      lines.forEach(function (l) {
        var key = l.name + "@" + l.rate;
        if (!byComp[key]) { byComp[key] = { name: l.name, rate: l.rate, amount: 0 }; order.push(key); }
        byComp[key].amount = money.roundMoney(byComp[key].amount + (Number(l.amount) || 0));
      });
    });

    var fromDisplay = taxDisplayDate(fromKey);
    var toDisplay = taxDisplayDate(toKey);
    elements.taxPeriodTitle.textContent = fromKey === toKey
      ? "Tax Report — " + fromDisplay
      : "Tax Report — " + fromDisplay + " to " + toDisplay;
    elements.taxGenerated.textContent = "Generated: " + formatDateTime(new Date());
    elements.taxBusinessName.textContent = (state.settings && state.settings.businessName) || "Tax Report";

    elements.taxReportGross.textContent = money.formatMoney(money.roundMoney(base + taxTotal));
    elements.taxReportBase.textContent = money.formatMoney(base);
    elements.taxReportTotal.textContent = money.formatMoney(taxTotal);
    elements.taxReportCount.textContent = taxedCount + (taxedCount === 1 ? " taxed sale" : " taxed sales") +
      " of " + sales.length + " (" + money.formatMoney(totalSales) + " total sales)";
    elements.taxReportMode.textContent = anyInclusive && anyExclusive ? "Mixed (inclusive & exclusive)"
      : anyInclusive ? "Tax-inclusive prices"
      : anyExclusive ? "Tax added to prices"
      : (cfg.inclusive ? "Tax-inclusive prices" : "Tax added to prices");

    var body = elements.taxReportBody;
    body.innerHTML = "";
    if (order.length === 0) {
      elements.taxReportEmpty.hidden = false;
    } else {
      elements.taxReportEmpty.hidden = true;
      order.forEach(function (key) {
        var c = byComp[key];
        var tr = document.createElement("tr");
        tr.appendChild(taxCell(c.name));
        tr.appendChild(taxCell(formatRate(c.rate) + "%"));
        tr.appendChild(taxCell(money.formatMoney(c.amount), "num"));
        body.appendChild(tr);
      });
      var totalRow = document.createElement("tr");
      totalRow.className = "tax-report__total-row";
      totalRow.appendChild(taxCell("Total tax due"));
      totalRow.appendChild(taxCell(""));
      totalRow.appendChild(taxCell(money.formatMoney(taxTotal), "num"));
      body.appendChild(totalRow);
    }
  }

  function taxCell(text, cls) {
    var td = document.createElement("td");
    if (cls === "num") { td.className = "tax-report__num"; }
    td.textContent = text;
    return td;
  }

  function taxDisplayDate(isoKey) {
    var parts = isoKey.split("-");
    if (parts.length !== 3) { return isoKey; }
    return parts[2] + "-" + parts[1] + "-" + parts[0];
  }

  function printTaxReport() {
    renderTaxReport();
    document.body.classList.add("printing-tax");
    window.print();
  }

  function renderReportRows(container, items, mapItem, emptyMessage) {
    container.innerHTML = "";
    if (!items.length) {
      var empty = document.createElement("p");
      empty.className = "report-panel__empty";
      empty.textContent = emptyMessage;
      container.appendChild(empty);
      return;
    }
    var list = document.createElement("ul");
    list.className = "report-list";
    for (var i = 0; i < items.length; i++) {
      var content = mapItem(items[i]);
      var row = document.createElement("li");
      row.className = "report-list__row";
      var label = document.createElement("span");
      label.textContent = content.label;
      var value = document.createElement("strong");
      value.textContent = content.value;
      row.appendChild(label);
      row.appendChild(value);
      list.appendChild(row);
    }
    container.appendChild(list);
  }

  // --- Admin users and settings ------------------------------------------

  var editingUserId = null;
  var settingsLogo = "";
  var selectedBackup = null;

  function isAdmin() {
    return !!currentUser && currentUser.role === "admin";
  }

  function bindAdminEvents() {
    elements.userAdd.addEventListener("click", function () { openUserForm(null); });
    elements.userSave.addEventListener("click", saveUserForm);
    elements.userCancel.addEventListener("click", closeUserForm);
    elements.userClose.addEventListener("click", closeUserForm);
    elements.userOverlay.addEventListener("click", closeUserForm);
    var pageCloseButtons = document.querySelectorAll(".page-close");
    for (var i = 0; i < pageCloseButtons.length; i++) {
      pageCloseButtons[i].addEventListener("click", function () { showSection("pos"); });
    }
    elements.settingsForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveSettingsForm();
    });
    elements.sfLogoChoose.addEventListener("click", function () { elements.sfLogoFile.click(); });
    elements.sfLogoRemove.addEventListener("click", function () { setSettingsLogo(""); });
    elements.sfShortName.addEventListener("input", function () {
      if (!settingsLogo) { setSettingsLogo(""); }
    });
    elements.sfLogoFile.addEventListener("change", function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = "";
      handleSettingsLogo(file);
    });
    elements.backupExport.addEventListener("click", exportPosBackup);
    elements.backupChoose.addEventListener("click", function () {
      if (!isAdmin()) { showToast("Admin access is required."); return; }
      elements.backupFile.click();
    });
    elements.backupFile.addEventListener("change", function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = "";
      selectBackupFile(file);
    });
    elements.backupRestore.addEventListener("click", restoreSelectedBackup);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.userModal.hidden) { closeUserForm(); }
    });
  }

  function renderUsers() {
    if (!isAdmin()) {
      showSection("pos");
      return;
    }
    var users = storage.getCashiers();
    elements.userList.innerHTML = "";
    for (var i = 0; i < users.length; i++) {
      elements.userList.appendChild(buildUserRow(users[i]));
    }
  }

  function buildUserRow(user) {
    var row = document.createElement("div");
    row.className = "manage-row";
    var info = document.createElement("div");
    info.className = "manage-row__info";
    var name = document.createElement("div");
    name.className = "manage-row__name";
    name.textContent = user.name;
    var meta = document.createElement("div");
    meta.className = "manage-row__meta";
    meta.textContent = titleCase(user.role) + " · PIN •••• · " + (user.active ? "Active" : "Inactive");
    info.appendChild(name);
    info.appendChild(meta);
    var actions = document.createElement("div");
    actions.className = "manage-row__actions";
    var edit = document.createElement("button");
    edit.type = "button";
    edit.className = "btn btn--secondary";
    edit.textContent = "Edit";
    edit.addEventListener("click", function () { openUserForm(user); });
    actions.appendChild(edit);
    // Delete is Admin-only (the Users page is already admin-gated).
    var del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn--danger";
    del.textContent = "Delete";
    del.addEventListener("click", function () { deleteUser(user); });
    actions.appendChild(del);
    row.appendChild(info);
    row.appendChild(actions);
    return row;
  }

  /** Delete a user (Admin only). Protects the signed-in admin and the last admin. */
  function deleteUser(user) {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    if (currentUser && user.id === currentUser.id) {
      showToast("You cannot delete your own account.");
      return;
    }
    var users = storage.getCashiers();
    if (user.role === "admin") {
      var otherActiveAdmins = users.filter(function (u) {
        return u.role === "admin" && u.id !== user.id && u.active !== false;
      });
      if (otherActiveAdmins.length === 0) {
        showToast("At least one active admin is required.");
        return;
      }
    }
    if (!window.confirm("Delete user \"" + user.name + "\"? This cannot be undone.")) {
      return;
    }
    var remaining = users.filter(function (u) { return u.id !== user.id; });
    if (!storage.saveCashiers(remaining)) {
      showToast("Could not delete the user.");
      return;
    }
    renderUsers();
    showToast("User deleted.");
  }

  function titleCase(value) {
    value = String(value || "");
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  function openUserForm(user) {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    editingUserId = user ? user.id : null;
    elements.userModalTitle.textContent = user ? "Edit user" : "Add user";
    elements.ufName.value = user ? user.name : "";
    elements.ufPin.value = "";
    elements.ufPinNote.textContent = user ? "Leave blank to keep the current PIN." : "Enter 4–6 digits.";
    elements.ufRole.value = user ? user.role : "cashier";
    elements.ufActive.checked = user ? user.active !== false : true;
    elements.userError.textContent = "";
    elements.userModal.hidden = false;
    elements.ufName.focus();
  }

  function closeUserForm() {
    elements.userModal.hidden = true;
    editingUserId = null;
  }

  function saveUserForm() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    var users = storage.getCashiers();
    var existing = null;
    for (var i = 0; i < users.length; i++) {
      if (users[i].id === editingUserId) { existing = users[i]; break; }
    }
    var name = elements.ufName.value.trim();
    var pin = elements.ufPin.value.trim();
    if (!name) { elements.userError.textContent = "Enter a name."; return; }
    // A new user needs a PIN; editing needs one only if the field was filled in
    // (blank = keep the current PIN).
    if ((!existing || pin) && !/^[0-9]{4,6}$/.test(pin)) {
      elements.userError.textContent = "PIN must contain 4–6 digits.";
      return;
    }
    // Duplicate-PIN check only works with readable local PINs (in server mode
    // PINs are hashed and never in the cache, so we cannot compare them here).
    if (pin) {
      for (var j = 0; j < users.length; j++) {
        if (users[j].id !== editingUserId && users[j].pin != null && String(users[j].pin) === pin) {
          elements.userError.textContent = "That PIN is already in use.";
          return;
        }
      }
    }
    if (existing && existing.id === currentUser.id && currentUser.role === "admin" && !elements.ufActive.checked) {
      elements.userError.textContent = "The currently logged-in admin cannot be deactivated.";
      return;
    }
    if (existing && existing.id === currentUser.id && elements.ufRole.value !== "admin") {
      elements.userError.textContent = "The currently logged-in admin cannot change their own role.";
      return;
    }
    var user = {
      id: editingUserId || createId("user"),
      name: name,
      role: elements.ufRole.value,
      active: elements.ufActive.checked
    };
    // Only send a PIN when one was typed. New PIN -> the server re-hashes it;
    // blank on edit -> the server keeps the existing hash. In local mode, keep
    // the existing plaintext PIN when editing without a change.
    if (pin) { user.pin = pin; }
    else if (existing && existing.pin != null) { user.pin = existing.pin; }
    if (!storage.saveCashier(user)) { elements.userError.textContent = "Could not save the user."; return; }
    closeUserForm();
    renderUsers();
    showToast("User saved.");
  }

  function renderSettings() {
    if (!isAdmin()) { showSection("pos"); return; }
    var settings = storage.getSettings() || {};
    elements.sfBusinessName.value = settings.businessName || "";
    elements.sfShortName.value = settings.shortName || "";
    elements.sfPhone.value = settings.phone || "";
    elements.sfAddress.value = settings.address || "";
    elements.sfCurrencyCode.value = settings.currencyCode || "";
    elements.sfCurrencySymbol.value = settings.currencySymbol || "";
    syncLocaleSelects(elements.sfCurrency, elements.sfCountry, settings);
    elements.sfReceiptPrefix.value = settings.receiptPrefix || "";
    elements.sfReceiptFooter.value = settings.receiptFooterNote || "Thank you!";
    elements.sfReceiptExtraInfo.value = settings.receiptExtraInfo || "";
    elements.sfReceiptPaper.value = settings.receiptPaperWidth === "58mm" ? "58mm" : "80mm";
    if (elements.sfTheme) { elements.sfTheme.value = THEMES[settings.theme] ? settings.theme : "warm"; }
    elements.settingsError.textContent = "";
    resetBackupSelection();
    setSettingsLogo(settings.logo || "");
    refreshTablesSettings();
    renderTaxSettings();
    renderLicenseSettings();
    renderDevices();
  }

  // Settings > Connect phones & other PCs: show the Wi-Fi link so staff can open
  // the till from their own phone or another PC. Desktop (server) mode only — in
  // a plain browser there is no server to share, so the card stays hidden.
  function renderDevices() {
    var card = document.getElementById("sf-devices-card");
    if (!card) { return; }
    var d = global.GCK.data;
    var canShare = !!(d && d.isServerMode && d.isServerMode() && d.networkInfo &&
      global.chopchop && global.chopchop.setPhoneAccess);
    if (!canShare) { card.hidden = true; return; }
    card.hidden = false;
    d.networkInfo().then(applyDevices);
  }

  function applyDevices(info) {
    var toggle = document.getElementById("sf-devices-toggle");
    var status = document.getElementById("sf-devices-status");
    var linkRow = document.getElementById("sf-devices-link-row");
    var linkInput = document.getElementById("sf-devices-link");
    var on = !!(info && info.lanEnabled);
    if (toggle) { toggle.checked = on; }
    var url = (on && info && info.address) ? ("http://" + info.address + ":" + global.location.port) : null;
    if (on && url) {
      if (status) { status.textContent = "On — other devices on this Wi-Fi can connect."; }
      if (linkInput) { linkInput.value = url; }
      if (linkRow) { linkRow.hidden = false; }
    } else if (on) {
      if (status) { status.textContent = "On, but no Wi-Fi address was found. Connect the till to Wi-Fi."; }
      if (linkRow) { linkRow.hidden = true; }
    } else {
      if (status) { status.textContent = "Off — only this PC can use the till."; }
      if (linkRow) { linkRow.hidden = true; }
    }
  }

  // Settings > License: show the current status and let a trial user activate a
  // key they were given after buying (converts the trial to a full license).
  function renderLicenseSettings() {
    if (!elements.sfLicenseStatus) { return; }
    var st = currentLicenseState();
    var msg;
    if (st.status === "licensed") {
      msg = "Licensed";
      if (st.edition) { msg += " — " + st.edition + (st.lifetime ? " (Lifetime)" : ""); }
      if (st.licensedTo) { msg += " · " + st.licensedTo; }
      msg += ". Thank you.";
    } else if (st.status === "trial") {
      msg = "Free trial — " + st.daysLeft + (st.daysLeft === 1 ? " day left." : " days left.");
    } else if (st.status === "expired") {
      msg = "Trial ended. Enter your Chop Chop POS licence key to keep using the app.";
    } else if (st.status === "revoked") {
      msg = "This licence has been revoked. Please contact support.";
    } else { msg = "No licence on file."; }
    elements.sfLicenseStatus.textContent = msg;
    // Show the key entry (activate) unless fully licensed. The Move button stays
    // hidden until an activation reports the key is bound to another PC.
    if (elements.sfLicenseRow) { elements.sfLicenseRow.hidden = (st.status === "licensed"); }
    if (elements.sfLicenseMove) { elements.sfLicenseMove.hidden = true; }
    if (elements.sfLicenseKey) { elements.sfLicenseKey.value = ""; }
    showBuyButtons();
  }

  function resetBackupSelection() {
    selectedBackup = null;
    elements.backupPreview.hidden = true;
    elements.backupRestore.disabled = true;
    elements.backupError.textContent = "";
  }

  function downloadBackupJson(json, filename) {
    var blob = new Blob([json], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    elements.backupError.textContent = "";
    showToast("Backup exported.");
  }

  function exportPosBackup() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    // Server mode: export the authoritative backup straight from the database.
    if (global.GCK.data && global.GCK.data.isServerMode()) {
      global.GCK.data.fetchServerBackup().then(function (result) {
        if (!result.ok) { elements.backupError.textContent = result.message; return; }
        downloadBackupJson(result.json, result.filename);
      });
      return;
    }
    var result = backupService.exportBackup(currentUser.role);
    if (!result.ok) { elements.backupError.textContent = result.message; return; }
    downloadBackupJson(result.json, result.filename);
  }

  function selectBackupFile(file) {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    resetBackupSelection();
    if (!file) { return; }
    if (!/\.json$/i.test(file.name)) {
      elements.backupError.textContent = "Choose a JSON backup file.";
      return;
    }
    // A real POS backup is well under this; reject oversized files up front so a
    // huge/malicious file cannot hang the app during read/parse.
    if (file.size > 15 * 1024 * 1024) {
      elements.backupError.textContent = "That file is too large to be a POS backup (max 15 MB).";
      return;
    }
    file.text().then(function (text) {
      var result = backupService.parseBackup(currentUser && currentUser.role, text);
      if (!result.ok) { elements.backupError.textContent = result.message; return; }
      selectedBackup = result.backup;
      elements.backupBusiness.textContent = result.preview.businessName;
      elements.backupDate.textContent = result.preview.backupDate;
      elements.backupUsers.textContent = result.preview.usersCount;
      elements.backupProducts.textContent = result.preview.productsCount;
      elements.backupSales.textContent = result.preview.salesCount;
      elements.backupInventory.textContent = result.preview.inventoryProductsCount;
      elements.backupPreview.hidden = false;
      elements.backupRestore.disabled = false;
    }).catch(function () {
      elements.backupError.textContent = "The selected backup file could not be read.";
    });
  }

  function restoreSelectedBackup() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    if (!selectedBackup) { elements.backupError.textContent = "Choose and validate a backup file first."; return; }
    var confirmed = global.confirm("Restore this backup? Current POS data will be replaced and you will be signed out.");
    if (!confirmed) { return; }
    elements.backupRestore.disabled = true;

    // Server mode: replace the shared database, then reload (which re-hydrates
    // the local cache from the server).
    if (global.GCK.data && global.GCK.data.isServerMode()) {
      global.GCK.data.restoreOnServer(selectedBackup).then(function (result) {
        if (!result.ok) {
          elements.backupRestore.disabled = false;
          elements.backupError.textContent = result.message;
          return;
        }
        storage.clearSession();
        showToast("Backup restored. Reloading POS...");
        global.setTimeout(function () { global.location.reload(); }, 400);
      });
      return;
    }

    var result = backupService.restoreBackup(currentUser.role, selectedBackup, true);
    if (!result.ok) {
      elements.backupRestore.disabled = false;
      elements.backupError.textContent = result.message;
      return;
    }
    showToast("Backup restored. Reloading POS...");
    global.setTimeout(function () { global.location.reload(); }, 400);
  }

  function setSettingsLogo(value) {
    settingsLogo = value || "";
    elements.sfLogoPreview.innerHTML = "";
    if (settingsLogo) {
      var img = document.createElement("img");
      img.src = settingsLogo;
      img.alt = "Business logo preview";
      elements.sfLogoPreview.appendChild(img);
      elements.sfLogoChoose.textContent = "Replace logo";
      elements.sfLogoRemove.hidden = false;
    } else {
      var fallback = document.createElement("span");
      fallback.className = "brand-logo brand-logo--lg";
      fallback.textContent = elements.sfShortName.value.trim() || "Logo";
      elements.sfLogoPreview.appendChild(fallback);
      elements.sfLogoChoose.textContent = "Choose logo";
      elements.sfLogoRemove.hidden = true;
    }
  }

  function handleSettingsLogo(file) {
    if (!file) { return; }
    if (ALLOWED_IMAGE_TYPES.indexOf(file.type) === -1 || file.size > MAX_IMAGE_BYTES) {
      elements.settingsError.textContent = "Choose a JPG, PNG, WebP or GIF up to 5 MB.";
      return;
    }
    compressImage(file, function (error, dataUrl) {
      if (error) { elements.settingsError.textContent = "Could not read that image."; return; }
      elements.settingsError.textContent = "";
      setSettingsLogo(dataUrl);
    });
  }

  function saveSettingsForm() {
    if (!isAdmin()) { showToast("Admin access is required."); return; }
    var businessName = elements.sfBusinessName.value.trim();
    var shortName = elements.sfShortName.value.trim();
    var currencyCode = elements.sfCurrencyCode.value.trim().toUpperCase();
    var currencySymbol = elements.sfCurrencySymbol.value.trim();
    var receiptPrefix = elements.sfReceiptPrefix.value.trim().toUpperCase();
    if (!businessName || !shortName || !currencyCode || !currencySymbol || !receiptPrefix) {
      elements.settingsError.textContent = "Complete all required business and currency fields.";
      return;
    }
    if (!/^[A-Z0-9]+$/.test(receiptPrefix)) {
      elements.settingsError.textContent = "Receipt prefix may use uppercase letters and numbers only.";
      return;
    }
    var oldSettings = storage.getSettings() || {};
    var sfLocale = localeFieldsFor(currencyCode, elements.sfCountry);
    var settings = {
      businessName: businessName,
      shortName: shortName,
      logo: settingsLogo,
      phone: elements.sfPhone.value.trim(),
      address: elements.sfAddress.value.trim(),
      currencyCode: currencyCode,
      currencySymbol: currencySymbol,
      currencyDecimals: sfLocale.currencyDecimals,
      currencyPosition: sfLocale.currencyPosition,
      countryCode: sfLocale.countryCode || oldSettings.countryCode || "GM",
      receiptPrefix: receiptPrefix,
      receiptFooterNote: elements.sfReceiptFooter.value.trim(),
      receiptExtraInfo: elements.sfReceiptExtraInfo.value.trim(),
      receiptPaperWidth: elements.sfReceiptPaper.value === "58mm" ? "58mm" : "80mm",
      theme: (elements.sfTheme && THEMES[elements.sfTheme.value]) ? elements.sfTheme.value : "warm",
      dataVersion: oldSettings.dataVersion || 2,
      // Preserve flags managed elsewhere (the dine-in toggle, tax config that has
      // its own controls, first-run marker).
      serviceMode: oldSettings.serviceMode === "dinein" ? "dinein" : "takeaway",
      tax: oldSettings.tax,
      licenseKey: oldSettings.licenseKey,
      trialStartedAt: oldSettings.trialStartedAt,
      licenseLastSeen: oldSettings.licenseLastSeen,
      setupComplete: oldSettings.setupComplete
    };
    if (!storage.saveSettings(settings)) { elements.settingsError.textContent = "Could not save settings."; return; }
    state.settings = settings;
    applyCurrency(settings);
    applyBranding();
    renderProducts();
    renderCart();
    renderSettings();
    showToast("Settings saved.");
  }

  // --- Sales history ------------------------------------------------------

  var SALES_HISTORY_PAGE_SIZE = 12;
  var salesHistoryPage = 1;

  function bindSalesHistoryEvents() {
    setDefaultSalesHistoryDates();
    var rerender = function () { salesHistoryPage = 1; renderSalesHistory(); };
    elements.salesHistorySearch.addEventListener("input", rerender);
    elements.salesHistoryFrom.addEventListener("change", rerender);
    elements.salesHistoryTo.addEventListener("change", rerender);
    elements.salesHistoryPayment.addEventListener("change", rerender);
    elements.salesHistoryCashier.addEventListener("change", rerender);
    elements.salesHistoryFrom.addEventListener("keydown", function (event) { if (event.key === "Enter") { rerender(); } });
    elements.salesHistoryTo.addEventListener("keydown", function (event) { if (event.key === "Enter") { rerender(); } });
    bindSalesHistoryCalendar(elements.salesHistoryFromCalendar, elements.salesHistoryFromNative, elements.salesHistoryFrom, rerender);
    bindSalesHistoryCalendar(elements.salesHistoryToCalendar, elements.salesHistoryToNative, elements.salesHistoryTo, rerender);
    elements.salesHistoryReset.addEventListener("click", function () {
      elements.salesHistorySearch.value = "";
      elements.salesHistoryFrom.value = "";
      elements.salesHistoryTo.value = "";
      elements.salesHistoryFromNative.value = "";
      elements.salesHistoryToNative.value = "";
      elements.salesHistoryPayment.value = "all";
      elements.salesHistoryCashier.value = "all";
      rerender();
    });
    elements.salesHistoryPrevious.addEventListener("click", function () {
      if (salesHistoryPage > 1) { salesHistoryPage--; renderSalesHistory(); }
    });
    elements.salesHistoryNext.addEventListener("click", function () {
      salesHistoryPage++;
      renderSalesHistory();
    });
  }

  function setDefaultSalesHistoryDates() {
    var today = new Date();
    var from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30);
    var fromKey = localDateKey(from);
    var toKey = localDateKey(today);
    elements.salesHistoryFrom.value = reports.formatDateKey(fromKey);
    elements.salesHistoryTo.value = reports.formatDateKey(toKey);
    elements.salesHistoryFromNative.value = fromKey;
    elements.salesHistoryToNative.value = toKey;
  }

  function bindSalesHistoryCalendar(button, nativeInput, displayInput, onChange) {
    button.addEventListener("click", function () {
      var currentKey = reports.displayDateToKey(displayInput.value);
      if (currentKey) { nativeInput.value = currentKey; }
      if (typeof nativeInput.showPicker === "function") { nativeInput.showPicker(); }
      else { nativeInput.click(); }
    });
    nativeInput.addEventListener("change", function () {
      if (nativeInput.value) {
        displayInput.value = reports.formatDateKey(nativeInput.value);
        onChange();
      }
    });
  }

  function localDateKey(date) {
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  function renderSalesHistoryCashiers(sales) {
    var selected = elements.salesHistoryCashier.value || "all";
    var names = [];
    for (var i = 0; i < sales.length; i++) {
      var name = sales[i].cashier && sales[i].cashier.name;
      if (name && names.indexOf(name) === -1) { names.push(name); }
    }
    names.sort();
    elements.salesHistoryCashier.innerHTML = "";
    var all = document.createElement("option");
    all.value = "all";
    all.textContent = "All cashiers";
    elements.salesHistoryCashier.appendChild(all);
    for (var j = 0; j < names.length; j++) {
      var option = document.createElement("option");
      option.value = names[j];
      option.textContent = names[j];
      elements.salesHistoryCashier.appendChild(option);
    }
    elements.salesHistoryCashier.value = names.indexOf(selected) !== -1 ? selected : "all";
  }

  function renderSalesHistory() {
    if (!currentUser || !auth.canAccess(currentUser.role, "sales-history")) {
      showToast("You do not have access to Sales History.");
      showSection("pos");
      return;
    }
    var fromText = elements.salesHistoryFrom.value.trim();
    var toText = elements.salesHistoryTo.value.trim();
    var fromDate = fromText ? reports.displayDateToKey(fromText) : "";
    var toDate = toText ? reports.displayDateToKey(toText) : "";
    if ((fromText && !fromDate) || (toText && !toDate)) {
      elements.salesHistoryError.textContent = "Enter dates as DD-MM-YYYY.";
      return;
    }
    if (fromDate && toDate && fromDate > toDate) {
      elements.salesHistoryError.textContent = "From date cannot be later than To date.";
      return;
    }
    elements.salesHistoryError.textContent = "";
    elements.salesHistoryFrom.value = fromDate ? reports.formatDateKey(fromDate) : "";
    elements.salesHistoryTo.value = toDate ? reports.formatDateKey(toDate) : "";
    elements.salesHistoryFromNative.value = fromDate;
    elements.salesHistoryToNative.value = toDate;
    var storedSales = storage.getSales();
    if (!Array.isArray(storedSales)) { storedSales = []; }
    renderSalesHistoryCashiers(storedSales.filter(function (sale) { return sale && sale.status === "completed"; }));
    var history = salesHistory.getHistory({
      query: elements.salesHistorySearch.value,
      fromDate: fromDate,
      toDate: toDate,
      cashier: elements.salesHistoryCashier.value,
      paymentMethod: elements.salesHistoryPayment.value
    });
    var pageCount = Math.max(1, Math.ceil(history.sales.length / SALES_HISTORY_PAGE_SIZE));
    if (salesHistoryPage > pageCount) { salesHistoryPage = pageCount; }
    var start = (salesHistoryPage - 1) * SALES_HISTORY_PAGE_SIZE;
    var pageSales = history.sales.slice(start, start + SALES_HISTORY_PAGE_SIZE);

    elements.salesHistoryCount.textContent = String(history.transactionCount);
    elements.salesHistoryTotal.textContent = money.formatMoney(history.totalRevenue);
    elements.salesHistoryBody.innerHTML = "";
    for (var i = 0; i < pageSales.length; i++) {
      elements.salesHistoryBody.appendChild(buildSalesHistoryRow(pageSales[i]));
    }
    elements.salesHistoryEmpty.hidden = history.sales.length !== 0;
    elements.salesHistoryPage.textContent = "Page " + salesHistoryPage + " of " + pageCount;
    elements.salesHistoryPrevious.disabled = salesHistoryPage <= 1;
    elements.salesHistoryNext.disabled = salesHistoryPage >= pageCount;
    elements.salesHistoryPrevious.parentElement.hidden = history.sales.length <= SALES_HISTORY_PAGE_SIZE;
  }

  function buildSalesHistoryRow(sale) {
    var row = document.createElement("tr");
    var items = Array.isArray(sale.items) ? sale.items : [];
    var unitCount = items.reduce(function (sum, item) { return sum + Number(item.quantity || 0); }, 0);
    appendHistoryCell(row, "Receipt", sale.receiptNumber || "—", "sales-history__receipt");
    appendHistoryCell(row, "Date & time", formatSalesHistoryDateTime(sale.createdAt));
    appendHistoryCell(row, "Cashier", (sale.cashier && sale.cashier.name) || "—");
    appendHistoryCell(row, "Payment", sale.payment && sale.payment.method === "momo" ? "MoMo" : "Cash");
    appendHistoryCell(row, "Items", unitCount + (unitCount === 1 ? " item" : " items"));
    appendHistoryCell(row, "Total", money.formatMoney(sale.total), "sales-history__total");
    var actionCell = document.createElement("td");
    actionCell.setAttribute("data-label", "Action");
    var view = document.createElement("button");
    view.type = "button";
    view.className = "btn btn--secondary";
    view.textContent = "View receipt";
    view.setAttribute("aria-label", "View receipt " + (sale.receiptNumber || ""));
    view.addEventListener("click", function () { showReceipt(sale, true); });
    actionCell.appendChild(view);
    row.appendChild(actionCell);
    return row;
  }

  function appendHistoryCell(row, label, value, className) {
    var cell = document.createElement("td");
    cell.setAttribute("data-label", label);
    cell.className = className || "";
    cell.textContent = value;
    row.appendChild(cell);
  }

  function formatSalesHistoryDateTime(iso) {
    try {
      var date = new Date(iso);
      if (isNaN(date.getTime())) { return "—"; }
      var day = String(date.getDate()).padStart(2, "0");
      var month = String(date.getMonth() + 1).padStart(2, "0");
      var hours = String(date.getHours()).padStart(2, "0");
      var minutes = String(date.getMinutes()).padStart(2, "0");
      return day + "-" + month + "-" + date.getFullYear() + " " + hours + ":" + minutes;
    } catch (error) {
      return "—";
    }
  }

  // --- Checkout (Cash / MoMo) ---------------------------------------------

  var checkoutMethod = "cash"; // "cash" | "momo"
  var isCompleting = false;    // guards against duplicate submission

  function bindCheckoutEvents() {
    elements.checkoutButton.addEventListener("click", openCheckout);
    if (elements.posCtaCheckout) {
      elements.posCtaCheckout.addEventListener("click", reviewCart);
    }
    elements.payCash.addEventListener("click", function () { selectMethod("cash"); });
    elements.payMomo.addEventListener("click", function () { selectMethod("momo"); });
    elements.checkoutAmount.addEventListener("input", updateChange);
    elements.checkoutDeliveryFee.addEventListener("input", renderCheckoutTotals);
    elements.checkoutComplete.addEventListener("click", completeCheckout);
    elements.checkoutCancel.addEventListener("click", closeCheckout);
    elements.checkoutClose.addEventListener("click", closeCheckout);
    elements.checkoutOverlay.addEventListener("click", closeCheckout);
    elements.receiptDone.addEventListener("click", closeReceipt);
    elements.receiptPrint.addEventListener("click", printReceipt);
    elements.receiptClose.addEventListener("click", closeReceipt);
    elements.receiptOverlay.addEventListener("click", closeReceipt);
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") { return; }
      if (!elements.checkoutModal.hidden) { closeCheckout(); }
      else if (!elements.receiptModal.hidden) { closeReceipt(); }
    });
  }

  // Optional delivery fee typed at checkout (0 when blank/invalid). Added to the
  // total for the sale where it applies; left blank for walk-in/dine-in.
  function deliveryFee() {
    var v = Number(elements.checkoutDeliveryFee.value);
    return (isFinite(v) && v > 0) ? money.roundMoney(v) : 0;
  }

  // Tax configuration in effect for a sale. Disabled -> no components, so
  // calculateTax returns a zero charge and the checkout looks exactly as before.
  function taxSettings() {
    var s = (state.settings && state.settings.tax) || {};
    return {
      enabled: !!s.enabled,
      inclusive: !!s.inclusive,
      components: (s.enabled && Array.isArray(s.components)) ? s.components : []
    };
  }

  // Tax breakdown for the current cart's goods subtotal (delivery is not taxed).
  function computeSaleTax(subtotal) {
    var t = taxSettings();
    return pricing.calculateTax(subtotal, t.components, t.inclusive);
  }

  // Trim a rate like 2.5 -> "2.5" and 15 -> "15" for display.
  function formatRate(rate) {
    return String(Math.round((Number(rate) || 0) * 100) / 100);
  }

  function currentSaleTotal() {
    var subtotal = pricing.calculateCartSubtotal(state.cart);
    var tax = computeSaleTax(subtotal);
    // Exclusive tax is added on top; inclusive tax already sits inside subtotal.
    var goodsAndTax = tax.inclusive ? subtotal : money.roundMoney(subtotal + tax.taxTotal);
    return money.roundMoney(goodsAndTax + deliveryFee());
  }

  // Show the items / tax / delivery breakdown whenever tax or a fee applies.
  function renderCheckoutTotals() {
    var subtotal = pricing.calculateCartSubtotal(state.cart);
    var tax = computeSaleTax(subtotal);
    var fee = deliveryFee();
    var hasTax = tax.lines.length > 0 && tax.taxTotal > 0;
    var hasFee = fee > 0;
    var showBreakdown = hasTax || hasFee;

    elements.checkoutSubtotalRow.hidden = !showBreakdown;
    elements.checkoutSubtotalLabel.textContent = tax.inclusive ? "Items (excl. tax)" : "Items";
    // Inclusive: the "Items" line is the net base so base + tax = the shelf price.
    elements.checkoutSubtotal.textContent = money.formatMoney(tax.inclusive ? tax.base : subtotal);

    var box = elements.checkoutTaxRows;
    box.innerHTML = "";
    box.hidden = !hasTax;
    tax.lines.forEach(function (line) {
      var row = document.createElement("div");
      row.className = "checkout__row checkout__row--tax";
      var label = document.createElement("span");
      label.textContent = line.name + " (" + formatRate(line.rate) + "%)" + (tax.inclusive ? " incl." : "");
      var value = document.createElement("span");
      value.textContent = money.formatMoney(line.amount);
      row.appendChild(label);
      row.appendChild(value);
      box.appendChild(row);
    });

    elements.checkoutDeliveryRow.hidden = !hasFee;
    elements.checkoutDeliveryDisplay.textContent = money.formatMoney(fee);
    elements.checkoutTotal.textContent = money.formatMoney(currentSaleTotal());
    renderQuickCash();
    if (checkoutMethod === "cash") { updateChange(); }
  }

  // Touch-friendly "cash tendered" chips: tap Exact or a note value instead of
  // typing on a till with no keyboard. Regenerated whenever the total changes.
  function renderQuickCash() {
    if (!elements.quickCash) { return; }
    var total = currentSaleTotal();
    elements.quickCash.innerHTML = "";
    if (!(total > 0)) { elements.quickCash.hidden = true; return; }
    elements.quickCash.hidden = false;
    var chips = [{ label: "Exact " + money.formatMoney(total), amount: total }];
    var steps = [5, 10, 20, 50, 100, 200];
    for (var i = 0; i < steps.length && chips.length < 5; i++) {
      var up = Math.ceil(total / steps[i]) * steps[i];
      if (up > total && !chips.some(function (c) { return c.amount === up; })) {
        chips.push({ label: money.formatMoney(up), amount: up });
      }
    }
    chips.forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "cash-chip";
      b.textContent = c.label;
      b.addEventListener("click", function () {
        elements.checkoutAmount.value = money.roundMoney(c.amount);
        updateChange();
      });
      elements.quickCash.appendChild(b);
    });
  }

  function openCheckout() {
    if (validation.isCartEmpty(state.cart)) {
      showToast("The cart is empty. Add an item before checkout.");
      return;
    }
    isCompleting = false;
    elements.checkoutComplete.disabled = false;
    elements.checkoutAmount.value = "";
    elements.checkoutMomoRef.value = "";
    elements.checkoutDeliveryFee.value = "";
    setCheckoutError("");
    selectMethod("cash");
    renderCheckoutTotals();
    elements.checkoutModal.hidden = false;
    elements.checkoutAmount.focus();
  }

  function closeCheckout() {
    elements.checkoutModal.hidden = true;
  }

  // The mobile sticky bar reviews the order before payment: the cart stacks
  // below the menu on phones, so scroll it into view and briefly highlight it
  // so the cashier confirms the items first. The cart's own Checkout button is
  // then the deliberate step that opens payment.
  function reviewCart() {
    if (validation.isCartEmpty(state.cart)) {
      showToast("The cart is empty. Add an item before checkout.");
      return;
    }
    if (!elements.cart) { return; }
    elements.cart.scrollIntoView({ behavior: "smooth", block: "start" });
    elements.cart.classList.add("cart--review");
    global.setTimeout(function () {
      elements.cart.classList.remove("cart--review");
    }, 900);
  }

  function selectMethod(method) {
    checkoutMethod = method;
    var isCash = (method === "cash");
    elements.payCash.classList.toggle("pay-method--active", isCash);
    elements.payMomo.classList.toggle("pay-method--active", !isCash);
    elements.payCash.setAttribute("aria-checked", isCash ? "true" : "false");
    elements.payMomo.setAttribute("aria-checked", !isCash ? "true" : "false");
    elements.cashFields.hidden = !isCash;
    elements.momoFields.hidden = isCash;
    setCheckoutError("");
    if (isCash) { updateChange(); }
  }

  /** Live change display (cash only). Never shows a negative change. */
  function updateChange() {
    var change = pricing.calculateChange(Number(elements.checkoutAmount.value), currentSaleTotal());
    elements.checkoutChange.textContent = money.formatMoney(change < 0 ? 0 : change);
  }

  function setCheckoutError(message) {
    elements.checkoutError.textContent = message;
  }

  function completeCheckout() {
    if (isCompleting) {
      return; // duplicate-submission guard
    }
    if (validation.isCartEmpty(state.cart)) {
      setCheckoutError("The cart is empty.");
      return;
    }

    var fee = deliveryFee();
    var total = currentSaleTotal();
    var payment;

    if (checkoutMethod === "cash") {
      // Requires amount received, rejects below total (shared validator), then
      // re-checks against the total INCLUDING any delivery fee.
      var check = validation.validateCheckout(state.cart, elements.checkoutAmount.value);
      if (!check.valid) {
        setCheckoutError(check.message);
        return;
      }
      var amountPaid = money.roundMoney(Number(elements.checkoutAmount.value));
      if (amountPaid < total) {
        setCheckoutError("Amount received is less than the total (with delivery fee).");
        return;
      }
      payment = {
        method: "cash",
        amountPaid: amountPaid,
        change: pricing.calculateChange(amountPaid, total) // shared pricing
      };
    } else {
      // MoMo: amount paid equals the total, no change, optional reference.
      payment = {
        method: "momo",
        amountPaid: total,
        change: 0,
        reference: elements.checkoutMomoRef.value.trim()
      };
    }

    // The sale is going through: lock out further clicks before any writes.
    isCompleting = true;
    elements.checkoutComplete.disabled = true;

    var saleSubtotal = pricing.calculateCartSubtotal(state.cart);
    var tax = computeSaleTax(saleSubtotal);
    var sale = {
      id: createId("sale"),
      receiptNumber: storage.generateReceiptNumber(),
      createdAt: new Date().toISOString(),
      cashier: currentUser ? { id: currentUser.id, name: currentUser.name } : null,
      items: JSON.parse(JSON.stringify(state.cart)), // snapshot of names/prices
      subtotal: saleSubtotal,
      discount: 0,
      deliveryFee: fee,
      // Tax snapshot: what was charged and how, so receipts and the tax report
      // stay accurate even if the tax settings change later.
      taxInclusive: tax.inclusive,
      taxTotal: tax.taxTotal,
      taxableBase: tax.base,
      taxLines: tax.lines,
      total: total,
      payment: payment,
      receiptSettings: storage.createReceiptSettingsSnapshot(state.settings),
      status: "completed"
    };
    // Dine-in: tag the sale with its table so the receipt/history show it.
    if (isDineIn() && state.activeTableId) {
      sale.table = { id: state.activeTableId, name: tableName(state.activeTableId) };
    }

    // Stock is only reduced here, inside a completed sale. The gateway runs the
    // local transaction in local mode, or the atomic /api/sales call in server
    // mode (where the server assigns the receipt number). Same handling either
    // way; the returned sale is authoritative for the receipt.
    completeSaleVia(sale);
  }

  function completeSaleVia(sale) {
    global.GCK.data.completeSale(sale).then(function (completion) {
      if (!completion.success) {
        isCompleting = false;
        elements.checkoutComplete.disabled = false;
        setCheckoutError(completion.message || "Could not save the sale safely. Please try again.");
        return;
      }
      var finalSale = completion.sale || sale;
      var settledTable = isDineIn() && state.activeTableId;

      // Dine-in settle: close the table's tab (remove it), free the table, and
      // return to the tables screen. Takeaway: fall back to the per-device cart.
      if (settledTable) {
        state.tableOrders = storage.getTableOrders().filter(function (o) { return o.tableId !== state.activeTableId; });
        storage.saveTableOrders(state.tableOrders);
        state.activeTableId = null;
        state.cart = [];
      } else {
        state.cart = storage.getCurrentCart();
      }
      state.inventoryProducts = storage.getInventoryProducts();
      renderProducts();
      renderCart();

      closeCheckout();
      showReceipt(finalSale);
      showToast("Sale completed. Receipt " + finalSale.receiptNumber + ".");
      if (settledTable) { showSection("tables"); }
    });
  }

  // --- Receipt -------------------------------------------------------------

  function showReceipt(sale, isHistorical) {
    renderReceipt(sale, isHistorical);
    elements.receiptModal.hidden = false;
    elements.receiptDone.focus();
  }

  function closeReceipt() {
    elements.receiptModal.hidden = true;
  }

  function printReceipt() {
    if (elements.receiptModal.hidden) { return; }
    window.print();
  }

  // --- Reprint receipt (cashier-safe) -------------------------------------
  // Looks up one past sale by receipt number or reference and reuses the
  // receipt renderer. Cashiers only reach their own sales (see the service);
  // this does not open Sales History or expose totals/reports.

  function bindReprintEvents() {
    elements.reprintButton.addEventListener("click", openReprint);
    elements.reprintFind.addEventListener("click", doReprintSearch);
    elements.reprintCancel.addEventListener("click", closeReprint);
    elements.reprintClose.addEventListener("click", closeReprint);
    elements.reprintOverlay.addEventListener("click", closeReprint);
    elements.reprintSearch.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        doReprintSearch();
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !elements.reprintModal.hidden) {
        closeReprint();
      }
    });
  }

  function openReprint() {
    elements.reprintSearch.value = "";
    setReprintError("");
    renderReprintRecent();
    elements.reprintModal.hidden = false;
    elements.reprintSearch.focus();
  }

  function closeReprint() {
    elements.reprintModal.hidden = true;
  }

  function setReprintError(message) {
    elements.reprintError.textContent = message;
  }

  function doReprintSearch() {
    var result = reprint.findSale(elements.reprintSearch.value, currentUser);
    if (result.status === "empty") {
      setReprintError("Enter a receipt number or reference.");
      return;
    }
    if (result.status === "not-found") {
      setReprintError("No receipt found for that number or reference.");
      return;
    }
    setReprintError("");
    closeReprint();
    showReceipt(result.sale, true); // reuse the existing receipt renderer
  }

  /**
   * Today's sales the current user may reprint (their own, for cashiers). This
   * is how a cashier finds a receipt when the customer did not keep the number:
   * pick it from today's list instead of typing.
   */
  function renderReprintRecent() {
    var recent = reprint.getRecentSales(currentUser, true, 8);
    elements.reprintRecent.hidden = false;
    elements.reprintRecentList.innerHTML = "";
    if (recent.length === 0) {
      var empty = document.createElement("p");
      empty.className = "reprint-recent__empty";
      empty.textContent = "No sales yet today.";
      elements.reprintRecentList.appendChild(empty);
      return;
    }
    for (var i = 0; i < recent.length; i++) {
      elements.reprintRecentList.appendChild(buildReprintRecentItem(recent[i]));
    }
  }

  function buildReprintRecentItem(sale) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "reprint-recent__item";

    var receipt = document.createElement("span");
    receipt.className = "reprint-recent__receipt";
    receipt.textContent = sale.receiptNumber || "(no number)";

    var time = document.createElement("span");
    time.className = "reprint-recent__time";
    time.textContent = formatSalesHistoryDateTime(sale.createdAt);

    button.appendChild(receipt);
    button.appendChild(time);
    button.addEventListener("click", function () {
      closeReprint();
      showReceipt(sale, true);
    });
    return button;
  }

  function renderReceipt(sale, isHistorical) {
    var settings = storage.getReceiptSettings(sale, state.settings);
    var container = elements.receiptContent;
    container.innerHTML = "";
    container.className = "receipt " + (settings.receiptPaperWidth === "58mm" ? "receipt--58mm" : "receipt--80mm");

    var brand = document.createElement("div");
    brand.className = "receipt__brand";
    var logo = document.createElement("span");
    logo.className = "brand-logo brand-logo--lg receipt__logo";
    renderLogo(logo, settings);
    brand.appendChild(logo);

    var business = document.createElement("h3");
    business.className = "receipt__business";
    business.textContent = settings.businessName || "Receipt";
    brand.appendChild(business);

    if (settings.phone) { brand.appendChild(receiptBusinessDetail("Telephone", settings.phone)); }
    if (settings.address) { brand.appendChild(receiptBusinessDetail("Address", settings.address)); }
    if (settings.receiptExtraInfo) {
      var extraInfo = document.createElement("p");
      extraInfo.className = "receipt__extra-info";
      extraInfo.textContent = settings.receiptExtraInfo;
      brand.appendChild(extraInfo);
    }
    container.appendChild(brand);

    var meta = document.createElement("div");
    meta.className = "receipt__meta";
    meta.appendChild(receiptMetaLine("Receipt", sale.receiptNumber));
    meta.appendChild(receiptMetaLine("Date", isHistorical ? formatSalesHistoryDateTime(sale.createdAt) : formatDateTime(sale.createdAt)));
    if (sale.cashier && sale.cashier.name) {
      meta.appendChild(receiptMetaLine("Cashier", sale.cashier.name));
    }
    container.appendChild(meta);

    var list = document.createElement("ul");
    list.className = "receipt__items";
    for (var i = 0; i < sale.items.length; i++) {
      list.appendChild(buildReceiptItem(sale.items[i]));
    }
    container.appendChild(list);

    var summary = document.createElement("section");
    summary.className = "receipt__summary";
    // Itemise the total whenever tax or a delivery fee applies, so the receipt
    // stands up as a tax document.
    var taxLines = Array.isArray(sale.taxLines) ? sale.taxLines : [];
    var receiptTaxTotal = Number(sale.taxTotal) || 0;
    var hasReceiptTax = taxLines.length > 0 && receiptTaxTotal > 0;
    var hasReceiptFee = sale.deliveryFee && sale.deliveryFee > 0;
    if (hasReceiptTax || hasReceiptFee) {
      var itemsLabel = sale.taxInclusive ? "Items (excl. tax)" : "Items";
      var itemsValue = sale.taxInclusive && typeof sale.taxableBase === "number" ? sale.taxableBase : sale.subtotal;
      summary.appendChild(receiptLine(itemsLabel, money.formatMoney(itemsValue)));
      for (var t = 0; t < taxLines.length; t++) {
        var tl = taxLines[t];
        var taxLabel = tl.name + " (" + formatRate(tl.rate) + "%)" + (sale.taxInclusive ? " incl." : "");
        summary.appendChild(receiptLine(taxLabel, money.formatMoney(tl.amount)));
      }
      if (hasReceiptFee) {
        summary.appendChild(receiptLine("Delivery fee", money.formatMoney(sale.deliveryFee)));
      }
    }
    summary.appendChild(receiptLine("Total", money.formatMoney(sale.total), "receipt__line--total"));
    if (hasReceiptTax && sale.taxInclusive) {
      summary.appendChild(receiptLine("Total includes tax of", money.formatMoney(receiptTaxTotal), "receipt__line--note"));
    }
    summary.appendChild(receiptLine("Payment method", sale.payment.method === "momo" ? "MoMo" : "Cash"));

    if (sale.payment.method === "cash") {
      summary.appendChild(receiptLine("Amount paid", money.formatMoney(sale.payment.amountPaid)));
      summary.appendChild(receiptLine("Change", money.formatMoney(sale.payment.change), "receipt__line--change"));
    } else if (sale.payment.reference) {
      summary.appendChild(receiptLine("MoMo reference", sale.payment.reference));
    }
    container.appendChild(summary);

    var thanks = document.createElement("p");
    thanks.className = "receipt__thanks";
    thanks.textContent = settings.receiptFooterNote || "Thank you!";
    container.appendChild(thanks);
  }

  function receiptBusinessDetail(label, value) {
    var detail = document.createElement("p");
    detail.className = "receipt__contact";
    var labelElement = document.createElement("strong");
    labelElement.textContent = label + ": ";
    detail.appendChild(labelElement);
    detail.appendChild(document.createTextNode(value));
    return detail;
  }

  function receiptMetaLine(label, value) {
    var row = document.createElement("div");
    row.className = "receipt__meta-line";
    var labelElement = document.createElement("span");
    labelElement.textContent = label;
    var valueElement = document.createElement("strong");
    valueElement.textContent = value;
    row.appendChild(labelElement);
    row.appendChild(valueElement);
    return row;
  }

  function buildReceiptItem(item) {
    var li = document.createElement("li");
    li.className = "receipt__item";

    var row = document.createElement("div");
    row.className = "receipt__item-row";
    var name = document.createElement("span");
    name.textContent = (isConfiguredMeal(item) && item.portion)
      ? item.productName + " — " + item.portion.name
      : item.productName;
    var lineTotal = document.createElement("span");
    lineTotal.textContent = money.formatMoney(item.lineTotal);
    row.appendChild(name);
    row.appendChild(lineTotal);
    li.appendChild(row);

    var details = [];
    var unit = (item.unitTotal != null) ? item.unitTotal : item.unitPrice;
    details.push("Qty " + item.quantity + " × " + money.formatMoney(unit));
    if (isConfiguredMeal(item)) {
      if (item.protein) { details.push("Protein: " + item.protein.name); }
      if (item.extras && item.extras.length) {
        details.push("Extras: " + item.extras.map(function (e) {
          return e.name + " × " + e.quantity;
        }).join(", "));
      }
    }
    var detail = document.createElement("div");
    detail.className = "receipt__item-detail";
    detail.textContent = details.join(" · ");
    li.appendChild(detail);
    return li;
  }

  function receiptLine(label, value, extraClass) {
    var row = document.createElement("div");
    row.className = "receipt__line" + (extraClass ? " " + extraClass : "");
    var labelEl = document.createElement("span");
    labelEl.textContent = label;
    var valueEl = document.createElement("span");
    valueEl.textContent = value;
    row.appendChild(labelEl);
    row.appendChild(valueEl);
    return row;
  }

  function formatDateTime(iso) {
    try {
      var date = new Date(iso);
      if (isNaN(date.getTime())) { return iso; }
      var day = String(date.getDate()).padStart(2, "0");
      var month = String(date.getMonth() + 1).padStart(2, "0");
      var year = date.getFullYear();
      var time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return day + "-" + month + "-" + year + " · " + time;
    } catch (error) {
      return iso;
    }
  }

  // --- Startup -------------------------------------------------------------

  function init() {
    getElements();
    initLocaleSelectors();
    bindAuthEvents();
    bindPosEvents();
    bindModalEvents();
    bindManageEvents();
    bindAdminEvents();
    bindReportEvents();
    bindSalesHistoryEvents();
    bindCheckoutEvents();
    bindReprintEvents();
    bindSetupEvents();
    ["pointerdown", "keydown"].forEach(function (evt) {
      document.addEventListener(evt, resetIdleTimer, { passive: true });
    });

    // Server mode only: when this device regains focus, quietly pull the latest
    // shared data into the local cache so history, reports and the next screen
    // reflect sales/stock changes made on other devices. Read screens re-read
    // the cache when opened, so no disruptive live re-render is needed here.
    if (global.GCK.data && global.GCK.data.isServerMode()) {
      global.addEventListener("focus", function () { global.GCK.data.refresh(); });
    }

    // First launch (no settings/users yet): run the setup wizard instead of
    // seeding a fixed menu, so any business can start with its own details.
    if (needsSetup()) {
      showSetup();
      return;
    }

    storage.seedInitialData(); // tops up any missing keys on an existing install
    loadState();
    applyBranding();

    // POS content can be rendered while hidden; it is revealed after login.
    renderCategories();
    renderProducts();
    renderCart();

    // Licensing gate: a lapsed trial (with no valid key) blocks the app until a
    // key is entered. Licensed and in-trial installs fall through to login.
    touchLicenseSeen();
    if (currentLicenseState().status === "expired") {
      showLicenseGate();
      return;
    }
    enterApp();
  }

  // Reveal the app after setup/licensing: restore a trusted session or show the
  // login pad, and refresh the trial banner.
  function enterApp() {
    // Restore a previous session if one exists. In server mode the session is
    // only trusted when the server token is still valid (checked at bootstrap);
    // otherwise fall back to the login pad so the PIN is re-verified server-side.
    currentUser = auth.getCurrentUser();
    var serverMode = global.GCK.data && global.GCK.data.isServerMode();
    if (currentUser && (!serverMode || global.GCK.data.isAuthenticated())) {
      showPos();
    } else {
      if (currentUser && serverMode) { storage.clearSession(); currentUser = null; }
      showLogin();
    }
    renderTrialBanner();
    resumePendingPurchase();
  }

  // Decide local vs server mode and prime the cache before the app renders.
  // bootstrap() always resolves, and falls back to local mode if anything goes
  // wrong, so the standalone app still starts even without the Phase 2 server.
  document.addEventListener("DOMContentLoaded", function () {
    if (global.GCK.data && global.GCK.data.bootstrap) {
      global.GCK.data.bootstrap().then(init, init);
    } else {
      init();
    }
  });

  // Exposed for manual testing in the browser console.
  global.GCK.app = { state: state };
})(window);
