/*
 * currencies.js
 * Reference data for the currency + country pickers (Settings / first-run setup).
 * Lets an operator in any country pick their currency so prices, totals and
 * receipts format correctly — decimals (0 for yen/CFA, 2 for most, 3 for
 * dinars), symbol and whether the symbol sits before or after the number.
 *
 * Plain data only; attaches to the GCK namespace. "Custom" in the UI lets an
 * operator type any symbol/code not listed here.
 */
(function (global) {
  "use strict";

  // { code, name, symbol, decimals, position }  (position defaults to "prefix")
  var CURRENCIES = [
    // West & Central Africa
    { code: "GMD", name: "Gambian dalasi", symbol: "D", decimals: 2 },
    { code: "GHS", name: "Ghanaian cedi", symbol: "GH₵", decimals: 2 },
    { code: "NGN", name: "Nigerian naira", symbol: "₦", decimals: 2 },
    { code: "XOF", name: "West African CFA franc", symbol: "CFA", decimals: 0, position: "suffix" },
    { code: "XAF", name: "Central African CFA franc", symbol: "FCFA", decimals: 0, position: "suffix" },
    { code: "SLE", name: "Sierra Leonean leone", symbol: "Le", decimals: 2 },
    { code: "LRD", name: "Liberian dollar", symbol: "L$", decimals: 2 },
    { code: "GNF", name: "Guinean franc", symbol: "FG", decimals: 0, position: "suffix" },
    { code: "CVE", name: "Cape Verdean escudo", symbol: "$", decimals: 2 },
    // East, South & North Africa
    { code: "KES", name: "Kenyan shilling", symbol: "KSh", decimals: 2 },
    { code: "UGX", name: "Ugandan shilling", symbol: "USh", decimals: 0 },
    { code: "TZS", name: "Tanzanian shilling", symbol: "TSh", decimals: 2 },
    { code: "RWF", name: "Rwandan franc", symbol: "FRw", decimals: 0 },
    { code: "ETB", name: "Ethiopian birr", symbol: "Br", decimals: 2 },
    { code: "ZAR", name: "South African rand", symbol: "R", decimals: 2 },
    { code: "ZMW", name: "Zambian kwacha", symbol: "ZK", decimals: 2 },
    { code: "MWK", name: "Malawian kwacha", symbol: "MK", decimals: 2 },
    { code: "MZN", name: "Mozambican metical", symbol: "MT", decimals: 2 },
    { code: "BWP", name: "Botswana pula", symbol: "P", decimals: 2 },
    { code: "NAD", name: "Namibian dollar", symbol: "N$", decimals: 2 },
    { code: "MUR", name: "Mauritian rupee", symbol: "₨", decimals: 2 },
    { code: "EGP", name: "Egyptian pound", symbol: "E£", decimals: 2 },
    { code: "MAD", name: "Moroccan dirham", symbol: "DH", decimals: 2 },
    { code: "DZD", name: "Algerian dinar", symbol: "DA", decimals: 2 },
    { code: "TND", name: "Tunisian dinar", symbol: "DT", decimals: 3 },
    { code: "AOA", name: "Angolan kwanza", symbol: "Kz", decimals: 2 },
    { code: "CDF", name: "Congolese franc", symbol: "FC", decimals: 2 },
    // Americas
    { code: "USD", name: "US dollar", symbol: "$", decimals: 2 },
    { code: "CAD", name: "Canadian dollar", symbol: "C$", decimals: 2 },
    { code: "MXN", name: "Mexican peso", symbol: "$", decimals: 2 },
    { code: "BRL", name: "Brazilian real", symbol: "R$", decimals: 2 },
    { code: "ARS", name: "Argentine peso", symbol: "$", decimals: 2 },
    { code: "CLP", name: "Chilean peso", symbol: "$", decimals: 0 },
    { code: "COP", name: "Colombian peso", symbol: "$", decimals: 2 },
    // Europe
    { code: "EUR", name: "Euro", symbol: "€", decimals: 2, position: "suffix" },
    { code: "GBP", name: "Pound sterling", symbol: "£", decimals: 2 },
    { code: "CHF", name: "Swiss franc", symbol: "CHF", decimals: 2, position: "suffix" },
    { code: "SEK", name: "Swedish krona", symbol: "kr", decimals: 2, position: "suffix" },
    { code: "NOK", name: "Norwegian krone", symbol: "kr", decimals: 2, position: "suffix" },
    { code: "DKK", name: "Danish krone", symbol: "kr", decimals: 2, position: "suffix" },
    { code: "PLN", name: "Polish zloty", symbol: "zł", decimals: 2, position: "suffix" },
    { code: "RON", name: "Romanian leu", symbol: "lei", decimals: 2, position: "suffix" },
    { code: "TRY", name: "Turkish lira", symbol: "₺", decimals: 2 },
    { code: "RUB", name: "Russian ruble", symbol: "₽", decimals: 2, position: "suffix" },
    // Middle East
    { code: "AED", name: "UAE dirham", symbol: "AED", decimals: 2 },
    { code: "SAR", name: "Saudi riyal", symbol: "SR", decimals: 2 },
    { code: "QAR", name: "Qatari riyal", symbol: "QR", decimals: 2 },
    { code: "KWD", name: "Kuwaiti dinar", symbol: "KD", decimals: 3 },
    { code: "BHD", name: "Bahraini dinar", symbol: "BD", decimals: 3 },
    { code: "OMR", name: "Omani rial", symbol: "ر.ع.", decimals: 3 },
    { code: "JOD", name: "Jordanian dinar", symbol: "JD", decimals: 3 },
    { code: "ILS", name: "Israeli new shekel", symbol: "₪", decimals: 2 },
    // Asia & Pacific
    { code: "INR", name: "Indian rupee", symbol: "₹", decimals: 2 },
    { code: "PKR", name: "Pakistani rupee", symbol: "Rs", decimals: 2 },
    { code: "BDT", name: "Bangladeshi taka", symbol: "৳", decimals: 2 },
    { code: "CNY", name: "Chinese yuan", symbol: "¥", decimals: 2 },
    { code: "JPY", name: "Japanese yen", symbol: "¥", decimals: 0 },
    { code: "KRW", name: "South Korean won", symbol: "₩", decimals: 0 },
    { code: "IDR", name: "Indonesian rupiah", symbol: "Rp", decimals: 0 },
    { code: "MYR", name: "Malaysian ringgit", symbol: "RM", decimals: 2 },
    { code: "PHP", name: "Philippine peso", symbol: "₱", decimals: 2 },
    { code: "SGD", name: "Singapore dollar", symbol: "S$", decimals: 2 },
    { code: "THB", name: "Thai baht", symbol: "฿", decimals: 2 },
    { code: "VND", name: "Vietnamese dong", symbol: "₫", decimals: 0, position: "suffix" },
    { code: "AUD", name: "Australian dollar", symbol: "A$", decimals: 2 },
    { code: "NZD", name: "New Zealand dollar", symbol: "NZ$", decimals: 2 }
  ];

  // ISO-3166 countries (code = alpha-2). Names render in the picker; the code is
  // what the licence/purchase calls send. Comprehensive world list.
  var C = "Afghanistan AF|Albania AL|Algeria DZ|Angola AO|Argentina AR|Australia AU|Austria AT|Bahrain BH|Bangladesh BD|Belgium BE|Benin BJ|Botswana BW|Brazil BR|Bulgaria BG|Burkina Faso BF|Burundi BI|Cameroon CM|Canada CA|Cape Verde CV|Central African Republic CF|Chad TD|Chile CL|China CN|Colombia CO|Comoros KM|Congo (Brazzaville) CG|Congo (Kinshasa) CD|Côte d'Ivoire CI|Croatia HR|Czechia CZ|Denmark DK|Djibouti DJ|Egypt EG|Equatorial Guinea GQ|Eritrea ER|Eswatini SZ|Ethiopia ET|Finland FI|France FR|Gabon GA|Gambia GM|Germany DE|Ghana GH|Greece GR|Guinea GN|Guinea-Bissau GW|India IN|Indonesia ID|Iraq IQ|Ireland IE|Israel IL|Italy IT|Japan JP|Jordan JO|Kenya KE|Kuwait KW|Lebanon LB|Lesotho LS|Liberia LR|Libya LY|Madagascar MG|Malawi MW|Malaysia MY|Mali ML|Mauritania MR|Mauritius MU|Mexico MX|Morocco MA|Mozambique MZ|Namibia NA|Netherlands NL|New Zealand NZ|Niger NE|Nigeria NG|Norway NO|Oman OM|Pakistan PK|Philippines PH|Poland PL|Portugal PT|Qatar QA|Romania RO|Rwanda RW|Saudi Arabia SA|Senegal SN|Seychelles SC|Sierra Leone SL|Singapore SG|Somalia SO|South Africa ZA|South Korea KR|South Sudan SS|Spain ES|Sudan SD|Sweden SE|Switzerland CH|Tanzania TZ|Thailand TH|Togo TG|Tunisia TN|Turkey TR|Uganda UG|Ukraine UA|United Arab Emirates AE|United Kingdom GB|United States US|Vietnam VN|Zambia ZM|Zimbabwe ZW";
  var COUNTRIES = C.split("|").map(function (s) {
    var i = s.lastIndexOf(" ");
    return { name: s.slice(0, i), code: s.slice(i + 1) };
  });

  function findCurrency(code) {
    code = String(code || "").toUpperCase();
    for (var i = 0; i < CURRENCIES.length; i++) { if (CURRENCIES[i].code === code) { return CURRENCIES[i]; } }
    return null;
  }

  global.GCK = global.GCK || {};
  global.GCK.currencies = CURRENCIES;
  global.GCK.countries = COUNTRIES;
  global.GCK.findCurrency = findCurrency;
})(window);
