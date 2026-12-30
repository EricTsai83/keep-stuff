import { FileX } from "lucide-react";
import { useEffect } from "react";
import { ButtonLink } from "../components/button-link.tsx";
import { Message } from "../components/message.tsx";
import { Shell } from "../components/shell.tsx";

export function Unknown() {
  useEffect(() => {
    document.title = "Page not found · KeepStuff";
  }, []);
  return (
    <Shell>
      <main className="grid min-h-0 flex-1 place-items-center overflow-auto pb-24">
        <Message icon={<FileX />} title="Page not found" text="There is nothing at this address.">
          <ButtonLink variant="outline" to="/">
            Open the library
          </ButtonLink>
        </Message>
      </main>
    </Shell>
  );
}
