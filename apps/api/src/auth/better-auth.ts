import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { SIGN_IN_PAGE, SIGN_IN_PATH } from "./paths.ts";

export type SignInSettings = {
  readonly database: D1Database;
  readonly origin: string;
  readonly secret: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Why this person may not come in, or null. Google knows them by the ID. */
  readonly refuses: (email: string, googleId: string) => Promise<string | null>;
  /** The same once more, right before they are signed in. */
  readonly begins: (userId: string) => Promise<string | null>;
};

const SESSION_SECONDS = 30 * 24 * 60 * 60;

/** Better Auth, for Google and nothing else. Only google.ts asks it, and only for what it lists. */
export const signInWith = (settings: SignInSettings) => betterAuth(optionsFor(settings));

export function optionsFor({
  database,
  origin,
  secret,
  clientId,
  clientSecret,
  refuses,
  begins,
}: SignInSettings) {
  const isSecure = origin.startsWith("https:");
  return {
    baseURL: origin,
    basePath: SIGN_IN_PATH,
    secret,
    database,
    telemetry: { enabled: false },
    // It counts in memory, which every copy of a Worker has for itself.
    rateLimit: { enabled: false },
    logger: {
      // What comes with a message may contain an address or a token.
      log: (level, message) => console[level]({ event: "sign_in", message }),
    },
    onAPIError: { errorURL: SIGN_IN_PAGE },
    socialProviders: {
      google: {
        clientId,
        clientSecret,
        // Who it is, what they are called, and what they look like.
        disableDefaultScope: true,
        scope: ["openid", "email", "profile"],
        includeGrantedScopes: false,
        // Whoever was refused with one account can choose another.
        prompt: "select_account",
        // Google knows people by a number and may give them a new address. Without this, the old one
        // would stay here, and nobody with it is the owner any more. The name follows Google as well,
        // so one that somebody chooses here will need a place of its own.
        overrideUserInfoOnSignIn: true,
        // Of the picture only its address at Google is kept. Nothing shows it yet: the policies of the
        // pages let none load from there. Both are for saying who made a page, once others can share.
        mapProfileToUser: ({ name, picture }) => ({ name: name ?? "", image: picture }),
      },
    },
    user: {
      // Asked at every sign-in, before anything about a person is kept.
      validateUserInfo: async ({ user, source }) => {
        const googleId = source.oauth?.profile?.sub;
        const isKnown = user.emailVerified && user.email && typeof googleId === "string";
        const error = isKnown ? await refuses(user.email as string, googleId) : "not_allowed";
        return error === null ? undefined : { error };
      },
    },
    session: {
      expiresIn: SESSION_SECONDS,
      // Looking at a page then never writes, and the cookie ends with the session.
      disableSessionRefresh: true,
    },
    account: {
      // The way to Google and back is kept in the browser, so strangers cannot fill the database.
      storeStateStrategy: "cookie",
      updateAccountOnSignIn: false,
    },
    databaseHooks: {
      // KeepStuff asks Google for nothing afterwards, so it keeps no key to anyone's account.
      account: { create: { before: async (account) => ({ data: { ...account, ...NO_TOKENS } }) } },
      session: {
        create: {
          before: async (session) => {
            const code = await begins(session.userId);
            // Leads back to the page for signing in, which says why.
            if (code) throw new APIError("FORBIDDEN", { code, message: code });
            return { data: { ...session, ipAddress: null, userAgent: null } };
          },
        },
      },
    },
    advanced: {
      // Otherwise every request reads the structure of the whole database first. A test does it.
      database: { validateSchema: false },
      ipAddress: { disableIpTracking: true },
      // A browser takes cookies with this name from this host alone, not from the one next to it
      // that shows what authors made. Better Auth would put its own prefix before it.
      useSecureCookies: false,
      cookiePrefix: isSecure ? "__Host-keepstuff" : "keepstuff",
      defaultCookieAttributes: { secure: isSecure },
    },
  } satisfies BetterAuthOptions;
}

const NO_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};
