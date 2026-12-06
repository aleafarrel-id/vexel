import { Center } from "@astryxdesign/core/Center";

export function RoutePendingFallback() {
  return (
    <Center axis="both" minHeight="100dvh" width="100%" aria-busy="true">
      <output data-vexel-sr-only="" aria-live="polite">
        Loading Vexel workspace
      </output>
      <img
        src="/vexel-logo.svg"
        alt=""
        aria-hidden="true"
        width={64}
        height={64}
        data-vexel-logo-pulse=""
      />
    </Center>
  );
}
