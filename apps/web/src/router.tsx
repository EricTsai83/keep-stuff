import { createRouter } from "@tanstack/react-router";
import { createIsomorphicFn, getGlobalStartContext } from "@tanstack/react-start";
import { routeTree } from "./routeTree.gen.ts";

/** Only the server writes scripts into the page. See server.ts. */
const getNonce = createIsomorphicFn().server(() => getGlobalStartContext()?.nonce);

export const getRouter = () =>
  createRouter({ routeTree, trailingSlash: "preserve", ssr: { nonce: getNonce() } });
