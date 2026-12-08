import * as dompack from '@webhare/dompack';
import * as $todd from "@mod-tollium/web/ui/js/support";
import * as menu from "@mod-tollium/web/ui/components/basecontrols/menu";
import * as toddImages from "@mod-tollium/js/icons";
import { getTid } from "@webhare/gettid";
import { runSimpleScreen } from '@mod-tollium/web/ui/js/dialogs/simplescreen';
import type { IndyShell } from '../shell';

/** An item in the user menu: one sent by the server (see GetUserMenu in applicationportal.whlib) or one added by the shell */
type UserMenuEntry = {
  name: string;
  title: string;
  icon: string;
  onSelect: () => void;
};

/** The user's avatar top right in the application tabs bar, with a menu for the user's personal settings and logging out */
export default class UserMenu {
  readonly shell: IndyShell;
  readonly node: HTMLButtonElement;
  private readonly avatar: HTMLImageElement;
  private readonly menunode: HTMLUListElement;

  constructor(shell: IndyShell, appbar: HTMLElement) {
    this.shell = shell;
    this.node =
      <button type="button" className="t-usermenu" id="t-usermenu" aria-haspopup="menu" aria-expanded="false"
        on={{
          // Prevent taking focus from the application when the avatar is clicked
          mousedown: (event: MouseEvent) => event.preventDefault(),
          click: (event: MouseEvent) => this.onClick(event),
          // The menu dispatches its events to the node it was opened at
          "wh:menu-closed": () => this.node.setAttribute("aria-expanded", "false")
        }}>
        {this.avatar = toddImages.createImage('tollium:users/user', 16, 16, 'w', { className: "t-usermenu__avatar" })}
      </button>;
    this.menunode = <ul className="t-usermenu__menu" />;

    appbar.append(this.node);
    window.addEventListener("tollium:settingschange", () => this.updateShellSettings());
    this.updateShellSettings();
  }

  private updateShellSettings() {
    const settings = this.shell.getCurrentSettings();
    // Not before the portal has told us who's logged in (not in the login app either), and not without any items
    this.node.hidden = !this.shell.isloggedin || !this.getEntries().length;

    const avatar = settings.isimpersonated ? 'tollium:users/managers' : settings.issysop ? 'tollium:users/manager' : 'tollium:users/user';
    toddImages.updateImage(this.avatar, avatar, 16, 16, 'w');
    this.node.classList.toggle("t-usermenu--impersonated", settings.isimpersonated);
    // When opened as another user, say so instead of only showing the user's name
    const description = settings.openinfo || settings.userdisplayname;
    this.node.title = description;
    this.node.dataset.userdisplayname = settings.userdisplayname; // for tests, see waitForUserDisplayName
    this.node.setAttribute("aria-label", `${getTid("tollium:shell.usermenu.title")}: ${description}`);
    // The application tabs need to make room for the avatar
    this.shell.applicationbar?._resize();
  }

  private getEntries(): UserMenuEntry[] {
    const entries: UserMenuEntry[] = (this.shell.getCurrentSettings().usermenu ?? []).map(item => ({
      name: item.name,
      title: item.title,
      icon: item.icon,
      onSelect: () => this.shell.executeInstruction(item.instr)
    }));

    // Logging out is only possible when logged in through wrdauth (and not eg. through basic authentication)
    if (document.documentElement.classList.contains("wh-wrdauth--isloggedin"))
      entries.push({ name: "logout", title: getTid("tollium:shell.usermenu.logout"), icon: "", onSelect: () => void this.runLogout() });

    return entries;
  }

  private onClick(event: MouseEvent) {
    dompack.stop(event);
    const settings = this.shell.getCurrentSettings();

    this.menunode.replaceChildren(
      <li className="disabled t-usermenu__user">
        {settings.openinfo ? <span className="t-usermenu__openinfo">{settings.openinfo}</span> : null}
        <span className="t-usermenu__username">{settings.userdisplayname}</span>
        {settings.userlogin && settings.userlogin !== settings.userdisplayname ? <span className="t-usermenu__userlogin">{settings.userlogin}</span> : null}
      </li>,
      <li className="divider" />,
      ...this.getEntries().map(entry =>
        <li data-usermenu-item={entry.name} onClick={() => entry.onSelect()}>
          {entry.icon ? toddImages.createImage(entry.icon, 16, 16, 'b', { className: "t-usermenu__itemicon" }) : null}
          {entry.title}
        </li>));

    menu.openAt(this.menunode, this.node, { direction: 'down', align: 'right' });
    this.node.setAttribute("aria-expanded", "true");
  }

  private async runLogout() {
    const app = $todd.getActiveApplication();
    if (app) {
      const response = await runSimpleScreen(app, {
        title: getTid("tollium:shell.logout.title"),
        text: getTid("tollium:shell.logout.surelogout"),
        buttons: [
          { name: 'yes', title: getTid("~yes") },
          { name: 'no', title: getTid("~no") }
        ]
      });
      if (response !== 'yes')
        return;
    }
    this.shell.doLogoff();
  }
}
