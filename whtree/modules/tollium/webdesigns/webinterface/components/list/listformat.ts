/* Formats list cell values for display. These functions give the same results as the HareScript functions the list
   used to format its cells with on the server (tests/tollium/lists/test-listformat.ts compares them). They don't use
   the DOM, so they can also run on the server. */

/** Split a finite number into the digits and exponent of its shortest decimal notation (value = digits * 10^exponent) */
function getDecimalParts(value: number): { digits: bigint; exponent: number } {
  const [mantissa, exponent] = value.toExponential().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { digits: BigInt(whole + fraction), exponent: parseInt(exponent) - fraction.length };
}

/** Format a number with a fixed number of decimals, like HareScript's FormatFloat
 * @param value - The number to format
 * @param decimals - The number of decimals (0 to 20). The value is rounded half away from zero, based on its shortest
 *     decimal notation (so 1.005 with 2 decimals is 1.01, where toFixed gives 1.00)
 * @param decimalSeparator - The decimal separator to use
 */
export function formatFloat(value: number, decimals: number, decimalSeparator = "."): string {
  if (decimals < 0 || decimals > 20)
    decimals = 20;

  const negate = value < 0 || Object.is(value, -0);
  if (!Number.isFinite(value)) //HareScript formats these as the largest float
    value = Number.MAX_VALUE;

  let { digits, exponent } = getDecimalParts(Math.abs(value));
  while (-exponent > decimals) { //chop off the decimals we don't want, rounding at the last one
    if (-exponent === decimals + 1)
      digits += 5n;
    digits /= 10n;
    ++exponent;
  }

  let text = digits.toString() + "0".repeat(Math.max(exponent, 0));
  const havedecimals = Math.max(-exponent, 0);
  text = text.padStart(havedecimals + 1, "0"); //ensure a digit before the separator
  const whole = text.substring(0, text.length - havedecimals);
  const fraction = text.substring(text.length - havedecimals).padEnd(decimals, "0");
  return (negate ? "-" : "") + whole + (fraction ? decimalSeparator + fraction : "");
}

/** Format a money value, like HareScript's FormatMoney
 * @param value - The value in plain decimal notation, with up to 5 decimals (eg "-1234.5")
 * @param decimals - The minimum number of decimals (0 to 5)
 * @param decimalSeparator - The decimal separator to use
 * @param thousandSeparator - The separator for groups of three digits, empty for none
 * @param round - Round to exactly `decimals` decimals. If not set, all decimals the value has are shown
 */
export function formatMoney(value: string, decimals: number, decimalSeparator: string, thousandSeparator: string, round: boolean): string {
  if (decimals < 0 || decimals > 5)
    decimals = 5;

  const negate = value.startsWith("-");
  const [whole, fraction = ""] = (negate ? value.substring(1) : value).split(".");
  let primarypart = BigInt(whole);
  let decimalpart = parseInt(fraction.padEnd(5, "0").substring(0, 5));

  if (round && decimals < 5) {
    decimalpart += [50000, 5000, 500, 50, 5][decimals];
    decimalpart -= decimalpart % [100000, 10000, 1000, 100, 10][decimals];
    if (decimalpart >= 100000) {
      decimalpart -= 100000;
      ++primarypart;
    }
  }

  let primarystr = primarypart.toString();
  if (thousandSeparator)
    primarystr = primarystr.replace(/\B(?=(\d{3})+$)/g, thousandSeparator);

  let decimalstr = decimalpart.toString().padStart(5, "0");
  if (round) {
    decimalstr = decimalstr.substring(0, decimals);
  } else {
    while (decimalstr.endsWith("0") && decimalstr.length > decimals)
      decimalstr = decimalstr.substring(0, decimalstr.length - 1);
  }
  return (negate ? "-" : "") + primarystr + (decimalstr ? decimalSeparator + decimalstr : "");
}

/** Format the size of a file, like the HareScript Tollium user's FormatFileSize
 * @param size - The size in bytes
 * @param decimals - The number of decimals. With 0 decimals the size is rounded up
 * @param decimalSeparator - The decimal separator to use
 * @param showBytes - Show sizes below 1 kB in bytes instead of in kB
 */
export function formatFileSize(size: number, decimals: number, decimalSeparator: string, showBytes: boolean): string {
  let unit, unitsize;
  if (size >= 1073741824)
    [unit, unitsize] = ["GB", 1073741824];
  else if (size >= 1048576)
    [unit, unitsize] = ["MB", 1048576];
  else if (!showBytes || size >= 1024)
    [unit, unitsize] = ["kB", 1024];
  else
    return size + " bytes";

  const showsize = decimals === 0 ? Math.ceil(size / unitsize) : size / unitsize;
  return formatFloat(showsize, decimals, decimals > 0 && decimalSeparator ? decimalSeparator : ".") + " " + unit;
}
