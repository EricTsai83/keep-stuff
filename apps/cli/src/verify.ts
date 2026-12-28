import { type PublishResult, sha256Hex, type VersionContent, versionsUrl } from "@keepstuff/core";
import { CliError } from "./errors.ts";

/** Confirms that readers of a shared item really get the version that was just published. */
export async function verifyPublished(result: PublishResult, content: VersionContent) {
  const { shareUrl, versionUrl, version } = result;
  if (!shareUrl || !versionUrl) return; // Private: there is nothing a reader could open.

  const entry = content.files.find((file) => file.kind === "site" && file.path === "index.html");
  const fail = (reason: string) =>
    new CliError("VERIFY_FAILED", `Published, but ${reason}. Run the same command again`, {
      ...result,
    });
  try {
    const [page, versions] = await Promise.all([
      fetch(versionUrl, { cache: "no-store" }),
      fetch(versionsUrl(shareUrl), { cache: "no-store" }),
    ]);
    if (!page.ok || !versions.ok) throw fail(`the page answers HTTP ${page.status}`);
    const hash = await sha256Hex(new Uint8Array(await page.arrayBuffer()));
    if (hash !== entry?.sha256) throw fail("the page shows different content");
    const { latestVersion } = (await versions.json()) as { latestVersion: number };
    if (latestVersion < version) throw fail("the share link still shows an older version");
  } catch (error) {
    throw error instanceof CliError ? error : fail(`the page could not be reached (${error})`);
  }
}
