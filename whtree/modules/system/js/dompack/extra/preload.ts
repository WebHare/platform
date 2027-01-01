import { loadCSS, loadImage, loadScript, waitForLinkNode } from "@webhare/dompack/src/preload";

/** @deprecated Use \@webhare/dompack loadImage */
export async function promiseImage(imgsrc: string) {
  const node = await loadImage(imgsrc);
  return { node, src: node.src, width: node.naturalWidth, height: node.naturalHeight };
}

/** @deprecated Use \@webhare/dompack loadScript */
export async function promiseScript(scriptsrc: string) {
  const node = await loadScript(scriptsrc);
  return { node, src: node.src };
}

/** @deprecated Use \@webhare/dompack loadCSS */
export async function promiseCSS(src: string): Promise<void> {
  await loadCSS(src);
}

/** @deprecated Use \@webhare/dompack loadCSS */
export async function promiseNewLinkNode(element: HTMLLinkElement): Promise<void> {
  await waitForLinkNode(element);
}
