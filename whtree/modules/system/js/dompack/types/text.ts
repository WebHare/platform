/** @deprecated Use encodeString(str, 'html') from \@webhare/std. Note that it also converts newlines to `<br>` */
export function encodeTextNode(str: string) {
  return str.split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;');
}
