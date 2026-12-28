import { SystemPanel } from "./settings/system-panel.tsx";
import { TokensPanel } from "./settings/tokens-panel.tsx";

export function SettingsPage() {
  return (
    <>
      <h1>設定</h1>
      <div className="panels">
        <TokensPanel />
        <SystemPanel />
      </div>
    </>
  );
}
