import { createRouter } from "@tanstack/react-router";
import { createIsomorphicFn, getGlobalStartContext } from "@tanstack/react-start";
import { listenBeforeRouter } from "./before-router.ts";
import { NotFound, Unavailable } from "./pages/problems.tsx";
import { routeTree } from "./routeTree.gen.ts";

/** Only the server writes scripts into the page. See server.ts. */
const getNonce = createIsomorphicFn().server(() => getGlobalStartContext()?.nonce);

/** See back.ts. On the server nobody goes back. */
const prepareSteps = createIsomorphicFn().client(listenBeforeRouter);

/**
 * Plain words. The router's own way puts a number that is meant as text into quotes. What is there
 * twice counts as it does in the content Worker: the first one.
 */
const parseSearch = (search: string) => {
  const given = new URLSearchParams(search);
  return Object.fromEntries([...given.keys()].map((name) => [name, given.get(name)]));
};
const stringifySearch = (search: Record<string, unknown>) => {
  const given = Object.entries(search).filter(([, value]) => value !== undefined);
  const text = new URLSearchParams(given.map(([name, value]) => [name, String(value)])).toString();
  return text && `?${text}`;
};

export const getRouter = () => {
  prepareSteps();
  return createRouter({
    routeTree,
    trailingSlash: "preserve",
    // For all of the page. The library around an unknown address has no place for it.
    notFoundMode: "root",
    parseSearch,
    stringifySearch,
    ssr: { nonce: getNonce() },
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: () => <Unavailable outage="unavailable" />,
  });
};
