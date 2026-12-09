import * as dompack from '@webhare/dompack';
import * as test from "@mod-system/js/wh/testframework";
import { escapeRegExp, throwError } from '@webhare/std';
import type { ApplicationBase } from '@mod-tollium/web/ui/js/application';
import type { ObjFrame } from '@mod-tollium/webdesigns/webinterface/components/frame/frame';
import type { } from "@mod-tollium/js/internal/debuginterface";
import type ObjList from '@mod-tollium/webdesigns/webinterface/components/list/list';

function isStringOrRegexpMatch(intext: string, pattern: string | RegExp) {
  if (typeof pattern === 'string')
    return intext === pattern;
  if (pattern instanceof RegExp)
    return Boolean(intext.match(pattern));
  throw new Error(`Not sure how to match against '${pattern}'`);
}

class AppProxy {
  app: ApplicationBase;
  /** @deprecated Use test.getWin() / test.getDoc() / test.qS(A) */
  get win() {
    return test.getWin();
  }
  constructor(toddapp: ApplicationBase) {
    this.app = toddapp;
  }
  getNumOpenScreens() {
    return this.app.screenstack.length;
  }
  getScreenBySeqnr(idx: number) {
    if (idx < 0 || idx >= this.app.screenstack.length)
      throw new Error("Invalid screen index requested");
    return new ScreenProxy(this, idx);
  }
  getActiveScreen() {
    if (!this.app.screenstack.length)
      throw new Error("No screens open");
    return new ScreenProxy(this, this.app.screenstack.length - 1);
  }
  isBusy() {
    return this.app.isBusy();
  }
}

class ScreenProxy {
  win: ObjFrame;
  appproxy: AppProxy;
  idx: number;

  constructor(appproxy: AppProxy, idx: number) {
    this.appproxy = appproxy;
    this.idx = idx;
    this.win = appproxy.app.screenstack[idx];
    if (!this.win)
      throw new Error("No window #" + idx);
  }

  getParent() {
    return new ScreenProxy(this.appproxy, this.idx - 1);
  }

  /** Return the <li> node for a specific menu item
      @param levels - Full path to the menu item (parts of the menu names)
  */
  getMenu(levels: string[], options?: { allowMissing?: boolean; autoClickHamburger?: boolean }): HTMLElement;
  getMenu(levels: string[], options?: { allowMissing: true; autoClickHamburger?: boolean }): HTMLElement | null;

  getMenu(levels: string[], { allowMissing = false, autoClickHamburger = true } = {}): HTMLElement | null {
    let curitem: HTMLElement | null = null;
    if (autoClickHamburger) {
      // test clicking the hamburger menu
      const hamburger_img = this.win.node.querySelector(`t-toolbar .t-toolbar-buttongroup__right button.ismenubutton img[data-toddimg="tollium:actions/menu|24|24|w,b"]`);
      if (hamburger_img) {
        test.click(hamburger_img.closest(`button`)!);
        curitem = this.win.node.ownerDocument.querySelectorAll<HTMLElement>('.wh-menulist:popover-open')[0];
      }
    }
    if (levels)
      for (let i = 0; curitem && i < levels.length; ++i) {
        if (curitem.nodeName === 'LI') {
          // Move to the item first, maybe we're in auto-select mode
          void test.sendMouseGesture([{ el: curitem }]);

          // If not selected yet, click the menu item to open it
          if (!curitem.classList.contains('selected'))
            test.click(curitem);

          // Get the relevant detached menu
          curitem = curitem.querySelector<HTMLElement>(":scope > ul.wh-menulist:popover-open");
          if (!curitem)
            throw new Error('Could not find detached menu');
        }

        // Find the li with the requested text
        curitem = dompack.qSA(curitem, 'li').filter(li => li.textContent?.includes(levels[i]))[0];
      }

    if (!curitem)
      if (allowMissing)
        return null;
      else
        throw new Error("Could not find menu item '" + levels.join(" > ") + "'");

    return curitem;
  }
  getText(compname: string) {
    const el = this.getToddElement(compname);
    if (!el)
      throw new Error("No such component '" + compname + "'");

    //ADDME support more node types than just <text>
    return el.textContent;
  }
  getValue(compname: string) {
    const el = this.getToddElement(compname);
    if (!el)
      throw new Error("No such component '" + compname + "'");

    //ADDME support more node types than just <checkbox> and <pulldown>
    if (el.classList.contains("t-checkbox"))
      return el.checked;
    if (el.nodeName.toLowerCase() === "t-textedit")
      return el.querySelector('input').value;
    if (el.nodeName.toLowerCase() === "t-textarea")
      return el.querySelector('textarea').value;
    throw new Error("component not yet supported by getInputValue (classes: " + el.className + ")");
  }
  getListRow(listname: string, pattern: string | RegExp) { //simply reget it for every test, as list may rerender at unspecifide times
    const list = this.getToddElement(listname);
    if (!list)
      throw new Error("No such list '" + listname + "'");

    const rows = list.querySelectorAll('.listrow');
    for (let i = 0; i < rows.length; ++i) {
      const row = rows[i];
      for (let j = 0; j < row.childNodes.length; ++j) {
        const cell = row.childNodes[j];
        if (isStringOrRegexpMatch(cell.textContent, pattern)) //direct text check
          return rows[i];

        const textintree = cell.querySelectorAll('span')[1];
        if (textintree && isStringOrRegexpMatch(textintree.textContent, pattern)) //check inside the node next to a tree expand span
          return rows[i];
      }
    }
    return null;
  }
  qS<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    if (!this.win)
      return null;
    return this.win.node.querySelector<T>(selector);
  }
  qSA<T extends HTMLElement = HTMLElement>(selector: string): T[] {
    if (!this.win)
      return [];
    return Array.from(this.win.node.querySelectorAll<T>(selector));
  }
  qR<T extends HTMLElement = HTMLElement>(selector: string): T {
    if (!this.win)
      throw new Error("No window");
    return dompack.qR<T>(this.win.node, selector);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- for backwards compatibility with existing tests, keep it at 'any'. without this we'd have 1217 more TS errors to fix
  getToddElement(toddname: string): any {
    const candidates = this.qSA('*[data-name]');

    let regex = new RegExp("^" + escapeRegExp(toddname).replace('\\*', '.*') + "$");
    let match = candidates.filter(node => node.dataset.name?.match(regex));
    if (!match.length) {
      regex = new RegExp(":" + escapeRegExp(toddname).replace('\\*', '.*') + "$");
      match = candidates.filter(node => node.dataset.name?.match(regex));
    }
    if (!match.length) {
      //look for pulldowns, they have an odd name
      const pulldown = this.qS(`select[data-name*=':${toddname}$']`);
      if (pulldown)
        return pulldown;
    }
    if (match.length > 1)
      throw new Error("Multiple matches for name '" + toddname + "'");
    return match.length === 1 ? match[0] : null;
  }
  getNode() {
    return this.win ? this.win.node : null;
  }
  clickCloser() {
    const closer = this.win.node.querySelector('.closewindow');
    if (!closer)
      throw new Error("Screen '" + this.win.screenname + "' has no close window");

    test.click(closer);
  }

  getFrameTitle() {
    return this.win.node.querySelector(".windowheader .title")?.textContent || '';
  }
}

function $screen() {
  return getCurrentApp().getActiveScreen();
}

function getCurrentApp() {
  const app = test.getWin().$tollium?.getActiveApplication();
  if (!app)
    throw new Error("No active tollium application");
  return new AppProxy(app);
}
function getCurrentScreen() {
  return getCurrentApp().getActiveScreen();
}
function getMenu(levels: string[], { allowMissing = false, autoClickHamburger = true } = {}) {
  return getCurrentScreen().getMenu(levels, { allowMissing, autoClickHamburger });
}
function compByName(toddname: string) {
  return getCurrentScreen().getToddElement(toddname);
}
export function compByTitle(title: string) {
  const elts = getCurrentScreen().qSA('t-text.label,button').filter(label => (label.textContent === (title + ":") || label.textContent === title));
  if (elts.length === 0)
    throw new Error(`No component with title '${title}'`);
  if (elts.length > 1)
    throw new Error(`Multiple components with title '${title}'`);
  if (elts[0].nodeName.toLowerCase() === "button")
    return elts[0];
  return compByName(elts[0].dataset.labelfor || elts[0].getAttribute("for") || throwError("Unable to derive component name from label"));
}
function getTestScreen(testscreen: string) {
  const baseurl = test.getTestSiteRoot() + 'testsuiteportal/?app=webhare_testsuite:runscreen(' + encodeURIComponent(testscreen) + ')&' + getTolliumDebugVariables();
  return baseurl;
}
function getCompTestPage(componentname: string, params?: Record<string, unknown>) {
  const baseurl = test.getTestSiteRoot() + 'testsuiteportal/?app=webhare_testsuite:anycomponent(' + encodeURIComponent(componentname) + ',' + encodeURIComponent(JSON.stringify(params || null)).replace(/,/g, '%2C') + ')&' + getTolliumDebugVariables();
  return baseurl;
}
function getTolliumButton(toddbuttontitle: string) {
  return test.qSA("button").filter(button => button.textContent.includes(toddbuttontitle))[0];
}
function clickTolliumButton(toddbuttontitle: string) {
  const button = getTolliumButton(toddbuttontitle);
  if (!button)
    throw new Error(`No button titled '${toddbuttontitle}'`);
  test.click(button);
}
function getTolliumLabel(toddlabel: string) {
  return test.qSA('t-text').filter(text => text.textContent?.includes(toddlabel))[0];
}
function clickTolliumLabel(toddlabel: string) {
  const label = getTolliumLabel(toddlabel);
  if (!label)
    throw new Error("No label titled '" + toddlabel + "'");
  test.click(label);
}

async function selectListRow(listname: string, textinrow: string, options: { rightclick?: boolean; doubleclick?: boolean; waits?: test.TestWaitItem[] } = {}) {
  const el = await test.wait(() => {
    let selector = 'div.wh-ui-listview';
    if (listname)
      selector += '[data-name$=":' + listname + '"]';
    selector += ' div.listrow';

    const rows = getCurrentScreen().qSA(selector);
    return rows.filter(node => node.textContent.includes(textinrow))[0];
  });

  if (!el) {
    throw new Error("Cannot find row with text '" + textinrow + "'");
  }
  console.log(el);


  const button = options && options.rightclick ? 2 : 0;
  if (options && options.doubleclick)
    await test.sendMouseGesture([{ el: el, down: button }, { up: button }, { el: el, down: button }, { up: button }]);
  else
    await test.sendMouseGesture([{ el: el, down: button }, { up: button }]);

  if (options && options.waits) {
    for (const waitstep of options.waits)
      await test.wait(waitstep);
  } else {
    await test.waitForUI({ optional: true }); //there may be UI interaction..
  }
}

export function testSelectListRow(listname: string, textinrow: string, options?: { name?: string; rightclick?: boolean; doubleclick?: boolean; waits?: test.TestWaitItem[] }) {
  return {
    name: options?.name || `Click list row from ${listname} with text '${textinrow}'`,
    test: () => selectListRow(listname, textinrow, options)
  };
}

function getTolliumHost() {
  return test.getTestSiteRoot() + 'testsuiteportal/';
}

function getTolliumDebugVariables() {
  let addurl = '';
  try {
    const parenturi = new URL(window.parent.location.href);
    if (parenturi.searchParams.get('debug'))
      addurl += '&debug=' + parenturi.searchParams.get('debug');
    if (parenturi.searchParams.get('wh-debug'))
      addurl += '&wh-debug=' + parenturi.searchParams.get('wh-debug');
    if (parenturi.searchParams.get('transport'))
      addurl += '&transport=' + encodeURIComponent(parenturi.searchParams.get('transport')!);
    if (parenturi.hash)
      addurl += parenturi.hash;
  } catch (e) {
  }
  return addurl;
}

function setTodd(name: string, value: string | number | boolean) {
  const toddel = getCurrentScreen().getToddElement(name);
  if (!toddel)
    throw new Error(`Can't find toddElement '${name}'`);

  const textedit = toddel.matches('input') ? toddel : toddel.querySelector('input,textarea');
  if (textedit) {
    test.fill(textedit, value);
    return;
  }

  if (toddel.matches('select')) {
    test.fill(toddel, value);
    return;
  }

  throw new Error(`Don't know how to set toddElement '${toddel}'`);
}

function clickToddButton(buttonlabel: string) {
  const elt = getCurrentScreen().qSA('button').filter(button => button.textContent.includes(buttonlabel))[0];
  if (!elt)
    throw new Error("Cannot find button with text '" + buttonlabel + "'");
  test.click(elt);
}

function clickToddToolbarButton(buttonlabel: string, submenulabel?: string) {
  const elt = getCurrentScreen().qSA('t-toolbar button').filter(button => button.textContent.includes(buttonlabel))[0];
  if (!elt)
    throw new Error("Cannot find toolbar button with text '" + buttonlabel + "'");
  test.click(elt);
  if (submenulabel) {
    const elts = test.qSA('.wh-menulist:popover-open li').filter(li => li.textContent.includes(submenulabel));
    if (!elts.length)
      throw new Error("Cannot find toolbar button menu item with text '" + submenulabel + "'");
    test.click(elts[0]);
  }
}

function getOpenSelectList() {
  return test.qSA('div').filter(node => Array.from(node.classList).some(name => name.match(/__items--open$/)))[0];
}
function getSelectListVisibleItems() {
  return test.qSA('.t-selectlist__items .t-selectlist__item').filter(node => test.canClick(node));
}

export function getListRowData(listrow: HTMLElement): Record<string, unknown> {
  if (!listrow.classList.contains(".wh-list__row")) {
    const thelistrow = listrow.closest<HTMLElement>(".wh-list__row");
    if (!thelistrow) {
      console.error("cannot find listrow for element", listrow);
      throw new Error("No list row found");
    }

    listrow = thelistrow;
  }

  const rownum = parseInt(listrow.dataset.row || '');

  const listel = listrow.closest(".wh-list");
  const list = listel?.propTodd as ObjList | undefined;
  if (!list)
    throw new Error("Cannot find list component");

  const rowdata = list.flatrows[rownum];
  const result: Record<string, unknown> = {};
  for (const col of list.datacolumns)
    result[col.name] = rowdata[col.dataidx];

  return result;
}

/** Wait for the shell to show the logged in user, and return the user's name as shown in the user menu (the avatar top right) */
export async function waitForUserDisplayName(): Promise<string> {
  return (await test.waitForElement("#t-usermenu:not([hidden])")).dataset.userdisplayname ?? "";
}

/** Open the user menu (the avatar top right) and select an item
 * @param name - Name of the item, eg 'personalsettings' or 'logout'
 */
export async function runUserMenuItem(name: string) {
  test.click(await test.waitForElement("#t-usermenu:not([hidden])"));
  test.click(await test.waitForElement(`li[data-usermenu-item="${name}"]`));
}

export async function runTolliumLogout({ expectLang = "" } = {}) {
  await runUserMenuItem("logout");
  await test.waitForUI();
  clickToddButton(expectLang === "nl" ? 'Ja' : 'Yes');

  await test.wait('load');
  await test.waitForUI();
}

export * from "@mod-system/js/wh/testframework";

export { clickToddButton };
export { clickToddToolbarButton };
export { compByName };
export { getCompTestPage };
export { getCurrentApp };
export { getCurrentScreen };
export { getMenu };
export { getTestScreen };
export { getTolliumDebugVariables };
export { getTolliumHost };
export { setTodd };
export { $screen };
export { getOpenSelectList };
export { getSelectListVisibleItems };
export { getTolliumButton };
export { clickTolliumButton };
export { selectListRow };
export { getTolliumLabel };
export { clickTolliumLabel };

export type { ScreenProxy };
