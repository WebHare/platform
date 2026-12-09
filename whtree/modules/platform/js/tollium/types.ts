export type MenuAppGroup = {
  title: string;
  apps: Array<{
    icon: string;
    instr: AppLaunchInstruction;
    link: string;
    title: string;
    shortcut?: TolliumKeyboardShortcut;
  }>;
} & ({ editinstr?: never } | { editinstr: AppLaunchInstruction; edittitle: string });

export type AppLaunchInstruction = {
  type: "appmessage";
  app: string;
  target: unknown;
  message: unknown;
  reuse_instance: "always" | "whennotbusy" | "never";
  inbackground: boolean;
};

type WindowOpenInstruction = {
  type: "windowopen";
  link: string;
};

type ResetImageCacheInstruction = {
  type: "shell:resetimagecache";
};

export interface TolliumKeyboardShortcut {
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  keystr: string;
}

export type NewsItem = {
  title: string;
  creationdate: string;
  html: string;
};

export type ShellInstruction = AppLaunchInstruction | WindowOpenInstruction | ResetImageCacheInstruction;

/** An item in the user menu (opened from the user's avatar top right) as sent by the server. The shell adds its own
 * items (eg. 'Log out') to the ones sent by the server */
export type UserMenuItem = {
  /** Identifies the item, eg. for tests */
  name: string;
  title: string;
  /** Icon to show in front of the title, if any */
  icon: string;
  instr: ShellInstruction;
};
