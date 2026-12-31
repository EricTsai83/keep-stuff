// Lets several checkouts on one computer run their browser tests at once, each on ports of its own.
import { connect, createServer, type Server } from "node:net";

/** Tells the workers of Playwright and its web server, which are processes of their own. */
const NAME = "KEEPSTUFF_E2E_PORT";
const HERE = import.meta.dirname;
/** Where each run may have its ten ports. Below those that a system hands out by itself. */
const places = Array.from({ length: 50 }, (_, place) => 18_000 + place * 10);
/** The one that says who is there, for as long as the run goes on. */
const keeper = (first: number) => first + 9;

/** The first of five ports in a row for this run. */
export async function takePorts(): Promise<number> {
  const known = process.env[NAME];
  if (known) return Number(known);
  if ((await runs()).includes(HERE))
    throw new Error(
      "Browser tests run in this checkout already, and both would use the same build.",
    );
  for (const first of places) {
    // It ends with the process, however that ends.
    const held = await listen(keeper(first));
    if (!held) continue;
    if (await areFree(first)) {
      process.env[NAME] = `${first}`;
      return first;
    }
    held.close();
  }
  throw new Error(`No ports are free from ${places[0]} on.`);
}

/** The checkouts whose browser tests are running. */
export const runs = async () =>
  (await Promise.all(places.map((first) => ask(keeper(first))))).filter((name) => name !== "");

/** Something else may be there, or what is left of a run that was killed. */
async function areFree(first: number): Promise<boolean> {
  for (let port = first; port < first + 5; port++) {
    // Every Worker also has a port for its inspector. See `startWorker`.
    for (const one of [port, port + 1000]) {
      const server = await listen(one);
      if (!server) return false;
      await new Promise((resolve) => server.close(resolve));
    }
  }
  return true;
}

function listen(port: number): Promise<Server | null> {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.on("error", () => {}).end(HERE));
    server.on("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => resolve(server.unref()));
  });
}

function ask(port: number): Promise<string> {
  return new Promise((resolve) => {
    let name = "";
    const socket = connect(port, "127.0.0.1");
    socket.setTimeout(1000, () => socket.destroy());
    socket.on("data", (part) => {
      name += part;
    });
    socket.on("error", () => {});
    socket.on("close", () => resolve(name));
  });
}
