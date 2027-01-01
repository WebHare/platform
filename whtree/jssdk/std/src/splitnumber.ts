/* The number representation shared by Money and the legacy finmath library. Not part of the public API */

export interface SplitNumber {
  num: number;
  decimals: number;
}

function stripUnneededDecimals(num: number, decimals: number) {
  //we have a maximum of 5 digits of external precision
  if (decimals > 5) {
    // math.round rounds toward positive infinity
    const isneg = num < 0;
    if (isneg)
      num = -num;

    while (decimals > 6) { //truncate excess digits
      num = Math.floor(num / 10);
      --decimals;
    }
    //round up if 6th decimal >= 5
    num = Math.round(num / 10);
    decimals = 5;

    if (isneg)
      num = -num;
  }

  //strip unneeded decimals
  while (decimals > 0 && !(num % 10)) {
    num /= 10;
    --decimals;
  }

  return { num, decimals };
}

/** Convert a money of any format to a split number object
    @param money - Either an integer number or string with a number
    @returns Split number object
*/
export function splitValue(money: string | number): SplitNumber {
  if (typeof money === 'number') {
    if (money !== Math.floor(money))
      throw new Error("Non-integer number passed");
    if (!Number.isSafeInteger(money))
      throw new Error(`The value ${money} is outside the safe value range`);
    return { num: money, decimals: 0 };
  }
  if (typeof money !== 'string')
    throw new Error("Number or string expected, got " + money);

  const split = money.match(/^(-)?([0-9]*)(\.([0-9]{0,5})([0-9]*))?$/);
  if (!split)
    throw new Error(`Illegal money value received: '${money}'`);

  const sign = split[1] === '-' ? -1 : 1;
  const decimals = split[3] ? split[4].length : 0;
  // If there are more than 5 decimals, round up (using halfExpand strategy)
  const num = sign * (parseInt(split[2] || "0") * Math.pow(10, decimals) + (parseInt((split[4] || '')) || 0) + (split[5]?.[0] >= '5' ? 1 : 0));
  if (!Number.isSafeInteger(num))
    throw new Error(`The value '${money}' is outside the safe value range`);

  return stripUnneededDecimals(num, decimals);
}

/** Convert split number into a string
    @param amount - Number to format
    @param decimalpoint - Decimal separator
    @param mindecimals - Minimum number of decimals
    @param thousandpoint - Thousands separator, if any
*/
export function toText(amount: SplitNumber, decimalpoint: string, mindecimals: number, thousandpoint = "") {
  if (!Number.isSafeInteger(amount.num))
    throw new Error("Result would overflow the safe value range");

  let { num, decimals } = stripUnneededDecimals(amount.num, amount.decimals);

  // Strip sign from number, may need to prefix it
  const isnegative = num < 0;
  if (isnegative)
    num = -num;

  let astext = String(num);

  // Ensure we have enough leading 0's to render the first integer digit
  if (astext.length <= decimals)
    astext = '00000000000000000000'.substring(0, decimals + 1 - astext.length) + astext;
  // make sure we have enough 0's to show mindecimals
  if (decimals < mindecimals) {
    astext += '00000000000000000000'.substring(0, mindecimals - decimals);
    decimals = mindecimals;
  }

  let beforepoint = astext.substring(0, astext.length - decimals);
  const afterpoint = astext.substring(astext.length - decimals);

  // Add thouands points if neeed
  if (thousandpoint)
    beforepoint = beforepoint.replaceAll(/\B(?=(\d{3})+(?!\d))/g, thousandpoint);

  return (isnegative ? "-" : "") + beforepoint + (afterpoint.length ? decimalpoint + afterpoint : "");
}
