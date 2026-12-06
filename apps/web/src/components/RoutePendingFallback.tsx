import { Center } from "@astryxdesign/core/Center";

export function RoutePendingFallback() {
  return (
    <Center axis="both" minHeight="100dvh" width="100%">
      <img
        src="/vexel-logo.svg"
        alt=""
        role="img"
        aria-label="Loading Vexel workspace"
        width={64}
        height={64}
        data-vexel-logo-pulse=""
      />
    </Center>
  );
}
