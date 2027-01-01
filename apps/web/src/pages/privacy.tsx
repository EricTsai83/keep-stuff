import { TRIAL } from "@keepstuff/core";
import type { ReactNode } from "react";
import { HOME } from "../addresses.ts";
import { AboutLink, PublicFrame } from "../components/public-frame.tsx";

/** Of this text. Everything in it is what the program does, so both change together. */
const CHANGED = { date: "2027-01-01", text: "1 January 2027" };
/** For how long Cloudflare can restore D1, and keeps what the Workers log, at most. */
const BACKUP_DAYS = 30;
const LOG_DAYS = 7;
const REMAINS_DAYS = Math.max(TRIAL.memoryDays, BACKUP_DAYS);

/**
 * What is stored about people. Everybody who hosts KeepStuff shows it too, so it names nobody, and
 * says nothing that only holds for one installation.
 */
export function Privacy() {
  return (
    <PublicFrame links={<AboutLink />}>
      <main className="px-5 pt-8 pb-20 text-base two:px-8 two:pt-12">
        <h1 className="text-[2.875rem] leading-none font-semibold tracking-[-0.05em] two:text-6xl two:leading-none">
          Privacy
        </h1>
        <p className="mt-5 max-w-[36rem] text-[1.0625rem] leading-[1.625rem] text-pretty text-muted-foreground">
          KeepStuff is open source, and made for you to host yourself. A trial here lasts{" "}
          {TRIAL.hours} hours. After that, what you made is deleted.
        </p>

        <Part title="Try it here, then host your own">
          <p>
            This is the owner’s own KeepStuff, and not a hosting service. While trials are open,
            others can use it for a day, only to find out whether KeepStuff is for them.
          </p>
          <p>
            It comes as is, and at your own risk. There is no support, and no promise that it works,
            stays open or keeps what you make.
          </p>
          <p>
            If you like it, <Out href={`${HOME}#host`}>host your own</Out>. Your pages and your data
            are then in your own Cloudflare account, and not here.
          </p>
        </Part>

        <Part title="What a trial stores">
          <p>
            From Google: your name, email address and account number, and the address of your
            picture. The email address and the number let you in. The name shows you which account
            you are using, and the owner who is trying KeepStuff.
          </p>
          <p>
            The picture is shown to you in the menu bar, and your browser gets it from Google. It is
            kept, like the name, also so that pages can say who made them if others than the owner
            can share theirs one day.
          </p>
          <p>
            What you make: your pages, a picture of each one for your library, and the tokens you
            create for your agent. Also when you signed in and how much you used, because a trial
            has limits.
          </p>
        </Part>

        <Part title="When it is deleted">
          <p>
            {TRIAL.hours} hours after you first sign in, nothing of yours can be opened any more.
            Your account, pages and files are deleted within the hour, or as soon as the site is
            open again if it is closed for maintenance.
          </p>
          <p>
            For up to {REMAINS_DAYS} days, two things remain: a code made from your Google account
            number, so that the same account can’t start over right away, and Cloudflare’s automatic
            backups of the database. Logs remain for up to {LOG_DAYS} days. They say what was
            changed and when, without your name, your email address or what is on your pages.
          </p>
          <p>
            If the owner lets you stay longer, all of it is kept until they delete your account.
          </p>
        </Part>

        <Part title="Who can see it">
          <p>
            The owner of this site sees your name, your email address and how much you use, and
            could open the database and your files. Don’t keep anything confidential here.
          </p>
          <p>
            Cloudflare hosts this site and sees the IP address of everyone who visits. Google knows
            that you signed in here. KeepStuff passes your data on to nobody else.
          </p>
          <p>
            <Out href="https://www.cloudflare.com/privacypolicy/">Cloudflare’s privacy policy</Out>
            {" · "}
            <Out href="https://policies.google.com/privacy">Google’s privacy policy</Out>
          </p>
        </Part>

        <Part title="If you only look around">
          <p>
            KeepStuff stores nothing about you, and has no ads or analytics. It sets cookies only to
            sign you in. Your browser remembers a few settings, such as dark mode, and Cloudflare
            may set a cookie to keep robots out.
          </p>
        </Part>

        <Part title="If you don’t want to wait">
          <p>You can delete your pages yourself at any time. The rest goes when your trial ends.</p>
        </Part>

        <p className="mt-12 text-sm text-muted-foreground">
          Last changed on <time dateTime={CHANGED.date}>{CHANGED.text}</time>
        </p>
      </main>
    </PublicFrame>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-12 grid gap-4 border-t border-foreground/20 pt-5 lg:mt-14 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-14 lg:pt-6">
    <h2 className="text-[1.375rem] leading-7 font-semibold tracking-[-0.03em] text-balance">
      {title}
    </h2>
    <div className="max-w-[42rem] space-y-4 leading-6 text-pretty text-muted-foreground">
      {children}
    </div>
  </section>
);

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} className="text-foreground underline underline-offset-3">
    {children}
  </a>
);
