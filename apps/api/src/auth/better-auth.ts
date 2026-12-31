import { type BetterAuthOptions, betterAuth } from "better-auth";
import { SIGN_IN_PAGE, SIGN_IN_PATH } from "./paths.ts";

export type SignInSettings = {
  readonly database: D1Database;
  readonly origin: string;
  readonly secret: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Whether the person with this address may come in. */
  readonly admits: (email: string) => boolean;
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
  admits,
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
        // Who it is, and nothing about them.
        disableDefaultScope: true,
        scope: ["openid", "email"],
        includeGrantedScopes: false,
        // Whoever was refused with one account can choose another.
        prompt: "select_account",
        // Google knows people by a number and may give them a new address. Without this, the old one
        // would stay here, and nobody with it is the owner any more.
        overrideUserInfoOnSignIn: true,
        mapProfileToUser: () => ({ name: "", image: undefined }),
      },
    },
    user: {
      // Asked at every sign-in, before anything about a person is kept.
      validateUserInfo: ({ user }) =>
        user.emailVerified && user.email && admits(user.email)
          ? undefined
          : { error: "not_allowed" },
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
          before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }),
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
