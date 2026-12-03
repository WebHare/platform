// @webhare/cli: Manage users

import YAML from "yaml";
import { CLIRuntimeError, runCli } from "@webhare/cli";
import { parseDuration } from "@webhare/std";
import { backendConfig } from "@webhare/services";
import { getPrimaryUserSchemaTag } from "@webhare/auth/src/support";
import { createPasswordResetLink, createUser, describeUser, disableSecondFactor, getPasswordResetSiteSettings, getUser, UserManagementError } from "@webhare/auth/src/users";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { readArgFile } from "@mod-platform/js/cli/cli-tools";

/** Report expected failures (eg an unknown user) without a stack trace */
async function asCLIError<T>(cb: () => Promise<T>): Promise<T> {
  try {
    return await cb();
  } catch (e) {
    if (e instanceof UserManagementError)
      throw new CLIRuntimeError(e.message);
    throw e;
  }
}

/** Open the schema containing the users, by default the primary user management schema */
async function openUserSchema(schema: string | undefined) {
  return wrd<WRDSchemaLike["system:usermgmt"]>(schema || await getPrimaryUserSchemaTag());
}

function printOutput(data: object, json: boolean) {
  //Temporal values become ISO strings in both formats
  const plain = JSON.parse(JSON.stringify(data));
  console.log(json ? JSON.stringify(plain, null, 2) : YAML.stringify(plain).trimEnd());
}

/** Read a password from stdin, stripping the newline 'echo' and most editors add */
async function readPasswordFromStdin(): Promise<string> {
  return (await (await readArgFile("-")).text()).replace(/\r?\n$/, "");
}

runCli({
  flags: {
    "j,json": { description: "Output in JSON format" }
  },
  options: {
    "s,schema": { description: "WRD schema containing the users (defaults to the primary user management schema)" },
  },
  subCommands: {
    get: {
      shortDescription: "Describe a user",
      arguments: [{ name: "<user>", description: "Login name, wrdId or wrdGuid" }],
      main: async ({ opts, args }) => {
        await asCLIError(async () => {
          const wrdSchema = await openUserSchema(opts.schema);
          printOutput(await describeUser(wrdSchema, await getUser(wrdSchema, args.user)), opts.json);
        });
      }
    },
    add: {
      shortDescription: "Create a user",
      description: `Create a user and describe it like 'wh user get' does. Without --unit the user is placed in the unit tagged WHUSER_DEFAULTUNIT, which is created (titled 'Users') if it doesn't exist yet. If the schema already has a unit 'Users' without that tag, specify --unit or tag that unit WHUSER_DEFAULTUNIT.

Without a password the user can't log in until a password is set, eg. using 'wh user reset-password'.`,
      flags: {
        "sysop": { description: "Grant the user system:sysop (with grant option)" },
        "password-stdin": { description: "Read the password from stdin" }
      },
      options: {
        "password": { description: "Initial password. Prefer --password-stdin, a password on the command line ends up in your shell history" },
        "unit": { description: "Unit to place the user in, by wrdTag or title" }
      },
      arguments: [{ name: "<login>", description: "Login name for the new user" }],
      main: async ({ opts, args }) => {
        if (opts.password !== undefined && opts.passwordStdin)
          throw new CLIRuntimeError("Specify either --password or --password-stdin, not both", { showHelp: true });

        const password = opts.passwordStdin ? await readPasswordFromStdin() : opts.password;
        if (password === "")
          throw new CLIRuntimeError("The password cannot be empty");

        await asCLIError(async () => {
          const wrdSchema = await openUserSchema(opts.schema);
          const userId = await createUser(wrdSchema, args.login, { password, unit: opts.unit, sysop: opts.sysop });
          printOutput(await describeUser(wrdSchema, userId), opts.json);
        });
      }
    },
    "disable-2fa": {
      shortDescription: "Disable a user's two-factor authentication",
      description: "Remove the user's two-factor authentication (TOTP) setup and backup codes, eg. when the user lost their authenticator. If the user's unit requires 2FA, they'll have to set it up again at the next login",
      arguments: [{ name: "<user>", description: "Login name, wrdId or wrdGuid" }],
      main: async ({ opts, args }) => {
        await asCLIError(async () => {
          const wrdSchema = await openUserSchema(opts.schema);
          const userId = await getUser(wrdSchema, args.user);
          await disableSecondFactor(wrdSchema, userId);
          printOutput(await describeUser(wrdSchema, userId), opts.json);
        });
      }
    },
    "reset-password": {
      shortDescription: "Create a password reset link for a user",
      description: `Create a link with which the user can set a new password, like 'Get reset link' in the user management application. The password itself isn't changed until the link is used.

The link points to the login page of the site at --url (or of the WebHare backend, by default) and expires after the passwordResetLifetime configured for that site (3 days if not set). Without --url, only the primary user management schema can be used.`,
      flags: {
        "with-code": { description: "Also require a separate verification code. Send it to the user through another channel than the link" }
      },
      options: {
        "url": { description: "URL of a page on the site that should handle the reset. Also selects the schema if --schema isn't given" },
        "expires": { description: "When the link expires, as an ISO 8601 duration (eg. PT4H or P7D)" }
      },
      arguments: [{ name: "<user>", description: "Login name, wrdId or wrdGuid" }],
      main: async ({ opts, args }) => {
        if (opts.expires !== undefined) {
          if (!opts.expires.trim())
            throw new CLIRuntimeError(`The duration passed to --expires cannot be empty, specify eg. PT4H or P7D`);
          let duration;
          try {
            duration = parseDuration(opts.expires);
          } catch {
            throw new CLIRuntimeError(`Invalid duration '${opts.expires}', specify eg. PT4H or P7D`);
          }
          if (duration.sign === "-")
            throw new CLIRuntimeError(`The duration '${opts.expires}' must be positive`);
        }

        await asCLIError(async () => {
          let schemaTag = opts.schema;
          let siteURL: string;
          if (opts.url) {
            //Use the schema the site logs in to. Check the URL before looking up the user, so URL problems are reported as such
            const settings = await getPasswordResetSiteSettings(opts.url);
            schemaTag ||= settings.wrdSchema ?? undefined;
            siteURL = opts.url;
          } else {
            const primarySchemaTag = await getPrimaryUserSchemaTag();
            if (schemaTag && schemaTag !== primarySchemaTag)
              throw new CLIRuntimeError(`Specify the URL of a page that uses WRD schema '${schemaTag}' for logins with --url`);
            if (!backendConfig.backendURL)
              throw new CLIRuntimeError(`This installation has no backend URL configured, specify the URL to reset the password at with --url`);
            siteURL = backendConfig.backendURL;
          }

          const wrdSchema = await openUserSchema(schemaTag);
          const userId = await getUser(wrdSchema, args.user);
          const result = await createPasswordResetLink(wrdSchema, userId, siteURL, { expires: opts.expires, withCode: opts.withCode });
          if (opts.json) {
            printOutput(result, true);
          } else {
            console.log(result.link);
            if (result.verifier)
              console.log(`Verification code: ${result.verifier}`);
          }
        });
      }
    }
  }
});
